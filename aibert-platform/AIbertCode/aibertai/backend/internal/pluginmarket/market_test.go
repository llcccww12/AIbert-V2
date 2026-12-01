package pluginmarket

import (
	"crypto/sha256"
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
	bytes := []byte("approved release bytes")
	hash := sha256.Sum256(bytes)
	digest := hex.EncodeToString(hash[:])
	approved := plugin{ID: id, GhostID: "release-check", CurrentRelease: release{
		ID: digest, Version: "1.0.0", SHA256: digest, SizeBytes: int64(len(bytes)),
		PublishedAt: time.Now().UTC().Format(timestamp),
		Manifest:    json.RawMessage(`{"id":"release-check","name":"Release Check","version":"1.0.0"}`),
	}}
	catalog, err := json.Marshal([]plugin{approved})
	if err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string][]byte{"catalog.json": catalog, digest + ".cindy": bytes} {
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
	}); err != nil {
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
	request("/api/plugins?query=release-check", true, http.StatusOK)
	request("/api/plugins/"+id, true, http.StatusOK)
	response := request("/api/plugins/"+id+"/releases/"+digest+"/download", true, http.StatusOK)
	var grant struct{ URL string }
	if err := json.Unmarshal(response.Body.Bytes(), &grant); err != nil {
		t.Fatal(err)
	}
	ticket, err := url.Parse(grant.URL)
	if err != nil || ticket.Scheme != "https" || ticket.Host != "aibert.example" {
		t.Fatal("delivery URL must use configured origin")
	}
	if object := request(ticket.RequestURI(), false, http.StatusOK); object.Body.String() != string(bytes) {
		t.Fatal("delivery bytes differ from approved release")
	}
	request("/plugin-market", true, http.StatusOK)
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
	setEnabled("true")
	request("/api/plugins/"+id, true, http.StatusOK)

	query := ticket.Query()
	query.Del("sig")
	ticket.RawQuery = query.Encode()
	request(ticket.RequestURI(), false, http.StatusNotFound)
}
