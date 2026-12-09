package pluginmarket

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
)

func TestCatalogAndScopedDownload(t *testing.T) {
	dir := t.TempDir()
	const origin = "https://aibert.example"
	const id = "c000000000000000000000001"
	archive := []byte("approved release bytes")
	hash := sha256.Sum256(archive)
	digest := hex.EncodeToString(hash[:])
	picture, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3uQAAAAASUVORK5CYII=")
	if err != nil {
		t.Fatal(err)
	}
	iconHash := sha256.Sum256(picture)
	iconDigest := hex.EncodeToString(iconHash[:])
	approved := plugin{ID: id, GhostID: "release-check", CurrentRelease: release{
		ID: digest, Version: "1.0.0", SHA256: digest, SizeBytes: int64(len(archive)),
		PublishedAt: time.Now().UTC().Format(timestamp),
		Manifest:    json.RawMessage(`{"id":"release-check","name":"Release Check","version":"1.0.0","author":"Original Author","description":"AIbert 内置的 Release Check"}`),
		Icon:        &icon{SHA256: iconDigest, MIMEType: "image/png", SizeBytes: int64(len(picture))},
	}}
	const secondID = "c000000000000000000000002"
	const retainedID = "c000000000000000000000003"
	second, retained := approved, approved
	second.ID, retained.ID = secondID, retainedID
	catalog, err := json.Marshal([]plugin{approved, second, retained})
	if err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string][]byte{"catalog.json": catalog, digest + ".aibert": archive, iconDigest + ".icon": picture} {
		if err := os.WriteFile(filepath.Join(dir, name), content, 0600); err != nil {
			t.Fatal(err)
		}
	}
	router := chi.NewRouter()
	if err := Register(router, router, dir, origin, func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer isolated-test" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			next.ServeHTTP(w, r)
		})
	}, nil); err != nil {
		t.Fatal(err)
	}
	request := func(path string, authenticated bool, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(http.MethodGet, path, nil)
		if authenticated {
			r.Header.Set("Authorization", "Bearer isolated-test")
		}
		res := httptest.NewRecorder()
		router.ServeHTTP(res, r)
		if res.Code != want {
			t.Fatalf("unexpected response status %d, want %d", res.Code, want)
		}
		return res
	}
	request("/api/plugins", false, http.StatusUnauthorized)
	request("/api/plugins/recommendations", false, http.StatusUnauthorized)
	list := request("/api/plugins?query=release-check", true, http.StatusOK)
	var listedView struct{ Plugins []plugin }
	if err := json.Unmarshal(list.Body.Bytes(), &listedView); err != nil || len(listedView.Plugins) != 3 || listedView.Plugins[0].CurrentRelease.Icon == nil {
		t.Fatalf("expected a catalog list icon: %s", list.Body)
	}
	detail := request("/api/plugins/"+id, true, http.StatusOK)
	var detailView struct{ Plugin plugin }
	if err := json.Unmarshal(detail.Body.Bytes(), &detailView); err != nil ||
		detailView.Plugin.Description == nil || *detailView.Plugin.Description != "AIbert 内置的 Release Check" {
		t.Fatal("desktop delivery metadata must match the original manifest")
	}
	image := detailView.Plugin.CurrentRelease.Icon
	if image == nil || image.SHA256 != iconDigest || image.SizeBytes != int64(len(picture)) || image.MIMEType != "image/png" {
		t.Fatal("detail image metadata must describe the package icon")
	}
	imageTicket, err := url.Parse(image.URL)
	if err != nil || imageTicket.Scheme != "https" || imageTicket.Host != "aibert.example" || imageTicket.Path != objectPath {
		t.Fatal("image must use the configured object origin")
	}
	if result := request(imageTicket.RequestURI(), false, http.StatusOK); !bytes.Equal(result.Body.Bytes(), picture) || result.Header().Get("Content-Type") != "image/png" {
		t.Fatal("image delivery must return the exact package icon with its raster MIME type")
	}
	badImage := *imageTicket
	badQuery := imageTicket.Query()
	badQuery.Set("mime", "image/gif")
	badImage.RawQuery = badQuery.Encode()
	request(badImage.RequestURI(), false, http.StatusNotFound)
	badQuery.Del("kind")
	badImage.RawQuery = badQuery.Encode()
	request(badImage.RequestURI(), false, http.StatusNotFound)
	recommendations := request("/api/plugins/recommendations?publishers=public&usage=none", true, http.StatusOK)
	var pool struct {
		Plugins                []plugin
		WindowStart, WindowEnd time.Time
	}
	if err := json.Unmarshal(recommendations.Body.Bytes(), &pool); err != nil || len(pool.Plugins) != 3 ||
		pool.Plugins[0].CurrentRelease.Icon == nil || pool.Plugins[0].CurrentRelease.Manifest != nil ||
		pool.WindowEnd.Sub(pool.WindowStart) != 24*time.Hour {
		t.Fatalf("invalid recommendation pool: %s", recommendations.Body)
	}
	response := request("/api/plugins/"+id+"/releases/"+digest+"/download", true, http.StatusOK)
	var grant struct{ URL string }
	if err := json.Unmarshal(response.Body.Bytes(), &grant); err != nil {
		t.Fatal(err)
	}
	ticket, err := url.Parse(grant.URL)
	if err != nil || ticket.Scheme != "https" || ticket.Host != "aibert.example" {
		t.Fatal("delivery URL must use configured origin")
	}
	if object := request(ticket.RequestURI(), false, http.StatusOK); !bytes.Equal(object.Body.Bytes(), archive) {
		t.Fatal("delivery bytes differ from approved release")
	}
	listing := request("/plugin-market", true, http.StatusOK)
	var catalogView struct{ Plugins []plugin }
	if err := json.Unmarshal(listing.Body.Bytes(), &catalogView); err != nil || len(catalogView.Plugins) != 3 {
		t.Fatalf("invalid management catalog: %s", listing.Body)
	}
	listed := catalogView.Plugins[0]
	if listed.Description == nil || *listed.Description != "Release Check" || listed.Author == nil || *listed.Author != "Original Author" {
		t.Fatal("catalog copy must remove the previous platform prefix and preserve authorship")
	}
	setEnabled := func(enabled string) {
		r := httptest.NewRequest(http.MethodPatch, "/plugin-market/"+id+"/enabled", strings.NewReader(`{"enabled":`+enabled+"}"))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != http.StatusNoContent {
			t.Fatalf("set enabled: %d %s", w.Code, w.Body)
		}
	}
	setEnabled("false")
	if body := request("/api/plugins", true, http.StatusOK).Body.String(); strings.Contains(body, id) {
		t.Fatalf("disabled plugin listed: %s", body)
	}
	request("/api/plugins/"+id, true, http.StatusNotFound)
	request(ticket.RequestURI(), false, http.StatusNotFound)
	request(imageTicket.RequestURI(), false, http.StatusNotFound)
	if body := request("/api/plugins/recommendations", true, http.StatusOK).Body.String(); strings.Contains(body, id) {
		t.Fatalf("disabled plugin recommended: %s", body)
	}
	setEnabled("true")
	request("/api/plugins/"+id, true, http.StatusOK)
	unsigned := *ticket
	query := unsigned.Query()
	query.Del("sig")
	unsigned.RawQuery = query.Encode()
	request(unsigned.RequestURI(), false, http.StatusNotFound)

	// Integration coverage for the admin batch endpoint and member delivery: the
	// existing single-entry status test cannot catch a stale batch or deletion of
	// two listings that share the same stored release with a retained listing.
	batch := func(requestOrigin, payload string, want int) {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, "/plugin-market/batch", strings.NewReader(payload))
		r.Header.Set("Origin", requestOrigin)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("batch response: %d %s", w.Code, w.Body)
		}
		if want == http.StatusOK && !strings.Contains(w.Body.String(), `"updatedIds":["`+id+`","`+secondID+`"]`) {
			t.Fatalf("batch result must report both selections: %s", w.Body)
		}
	}
	batch(origin, `{"operation":"delete","ids":["`+id+`","c000000000000000000000009"]}`, http.StatusNotFound)
	request(ticket.RequestURI(), false, http.StatusOK)
	selection := `["` + id + `","` + secondID + `"]`
	batch("https://other.example", `{"operation":"delete","ids":`+selection+`}`, http.StatusForbidden)
	batch(origin, `{"operation":"unpublish","ids":`+selection+`}`, http.StatusOK)
	request("/api/plugins/"+secondID, true, http.StatusNotFound)
	request("/api/plugins/"+retainedID, true, http.StatusOK)
	batch(origin, `{"operation":"publish","ids":`+selection+`}`, http.StatusOK)
	request("/api/plugins/"+secondID, true, http.StatusOK)
	batch(origin, `{"operation":"delete","ids":`+selection+`}`, http.StatusOK)
	request(ticket.RequestURI(), false, http.StatusNotFound)
	request(imageTicket.RequestURI(), false, http.StatusNotFound)
	listing = request("/plugin-market", true, http.StatusOK)
	if err := json.Unmarshal(listing.Body.Bytes(), &catalogView); err != nil || len(catalogView.Plugins) != 1 || catalogView.Plugins[0].ID != retainedID {
		t.Fatalf("batch deletion must retain only the unselected listing: %s", listing.Body)
	}
	if content, err := os.ReadFile(filepath.Join(dir, digest+".aibert")); err != nil || !bytes.Equal(content, archive) {
		t.Fatal("batch deletion must preserve release bytes shared with the retained listing")
	}
}
