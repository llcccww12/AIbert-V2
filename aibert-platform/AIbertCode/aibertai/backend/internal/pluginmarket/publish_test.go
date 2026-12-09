package pluginmarket

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

// Exercise the file preview and publication routes together. Replacing a file
// after review or replacing an installed release would otherwise be invisible.
func TestPublishReviewedArchive(t *testing.T) {
	const origin = "https://aibert.example"
	dir := t.TempDir()
	router, admin := chi.NewRouter(), chi.NewRouter()
	admin.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("X-Test-Role") != "admin" {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			next.ServeHTTP(w, r)
		})
	})
	if err := Register(router, admin, dir, origin, func(next http.Handler) http.Handler { return next }, nil); err != nil {
		t.Fatal(err)
	}
	router.Mount("/api/admin/v1", admin)
	request := func(content []byte, digest, endpoint, role, requestOrigin string, status int, filenameOverride ...string) *httptest.ResponseRecorder {
		t.Helper()
		var body bytes.Buffer
		fields := multipart.NewWriter(&body)
		filename := "reviewed.aibert"
		if len(filenameOverride) > 0 {
			filename = filenameOverride[0]
		}
		file, err := fields.CreateFormFile("package", filename)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write(content); err != nil {
			t.Fatal(err)
		}
		if err := fields.WriteField("sha256", digest); err != nil {
			t.Fatal(err)
		}
		if err := fields.Close(); err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(http.MethodPost, "/api/admin/v1/plugin-market"+endpoint, &body)
		r.Header.Set("Content-Type", fields.FormDataContentType())
		r.Header.Set("Origin", requestOrigin)
		r.Header.Set("X-Test-Role", role)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s: got %d, want %d: %s", endpoint, w.Code, status, w.Body)
		}
		return w
	}
	archive := func(version, source string, includeIcon ...bool) ([]byte, string) {
		t.Helper()
		var buf bytes.Buffer
		zipWriter := zip.NewWriter(&buf)
		entries := map[string]string{
			"main.js": source,
			"ghost.json": `{"schemaVersion":3,"minAIbertVersion":"0.1.64","id":"example-tool","name":"Example Tool","version":"` + version +
				`","description":"AIbert 内置的 Example Tool for AIbertAI (aibert-github, AIbert.begin, https://aibert.local/AIbertAI)","author":"Original Vendor","entry":"main.js","releaseNotes":"Latest improvements"}`,
		}
		if len(includeIcon) != 0 && includeIcon[0] {
			picture, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3uQAAAAASUVORK5CYII=")
			if err != nil {
				t.Fatal(err)
			}
			entries["icon.png"] = string(picture)
			entries["ghost.json"] = strings.TrimSuffix(entries["ghost.json"], "}") + `,"icon":"icon.png"}`
		}
		for name, text := range entries {
			file, err := zipWriter.Create(name)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = file.Write([]byte(text)); err != nil {
				t.Fatal(err)
			}
		}
		if err := zipWriter.Close(); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(buf.Bytes())
		return buf.Bytes(), hex.EncodeToString(sum[:])
	}
	content, digest := archive("1.0.0", "export default {}")
	request(content, digest, "", "member", origin, http.StatusForbidden)
	request(content, digest, "", "admin", "https://other.example", http.StatusForbidden)
	request([]byte("not an archive"), "", "/preview", "admin", origin, http.StatusBadRequest)
	request(content, "", "/preview", "admin", origin, http.StatusBadRequest, "reviewed.zip")
	preview := request(content, "", "/preview", "admin", origin, http.StatusOK)
	var reviewed struct {
		GhostID, Name, Author, Description, Version, ReleaseNotes, SHA256 string
		IconDataURL, IconSHA256                                           string
		SizeBytes                                                         int
	}
	if err := json.Unmarshal(preview.Body.Bytes(), &reviewed); err != nil || reviewed.GhostID != "example-tool" ||
		reviewed.Name != "Example Tool" || reviewed.Description != "Example Tool for AIbert (aibert-github, AIbert.begin, https://aibert.local/AIbertAI)" || reviewed.Author != "Original Vendor" ||
		reviewed.Version != "1.0.0" || reviewed.ReleaseNotes != "Latest improvements" ||
		reviewed.SHA256 != digest || reviewed.SizeBytes != len(content) {
		t.Fatalf("preview must be derived from the submitted package: %s", preview.Body)
	}
	if reviewed.IconDataURL != "" || reviewed.IconSHA256 != "" {
		t.Fatal("preview must leave the icon empty when the package has no image")
	}
	withIcon, _ := archive("1.0.0", "export default {}", true)
	iconPreview := request(withIcon, "", "/preview", "admin", origin, http.StatusOK)
	var reviewedIcon struct{ IconDataURL, IconSHA256 string }
	if err := json.Unmarshal(iconPreview.Body.Bytes(), &reviewedIcon); err != nil {
		t.Fatal(err)
	}
	mime, encoded, ok := strings.Cut(reviewedIcon.IconDataURL, ";base64,")
	image, err := base64.StdEncoding.DecodeString(encoded)
	imageHash := sha256.Sum256(image)
	if !ok || mime != "data:image/png" || err != nil || len(image) == 0 || reviewedIcon.IconSHA256 != hex.EncodeToString(imageHash[:]) {
		t.Fatalf("preview must return the validated icon from the submitted archive")
	}

	request(content, "other-digest", "", "admin", origin, http.StatusBadRequest)
	if _, err := os.Stat(filepath.Join(dir, "catalog.json")); !os.IsNotExist(err) {
		t.Fatal("preview or a mismatched digest must not publish anything")
	}
	released := request(content, digest, "", "admin", origin, http.StatusCreated)
	var result struct {
		ID      string
		Enabled bool
	}
	if err := json.Unmarshal(released.Body.Bytes(), &result); err != nil || !resourceID.MatchString(result.ID) || !result.Enabled {
		t.Fatalf("invalid result: %s", released.Body)
	}
	if stored, err := os.ReadFile(filepath.Join(dir, digest+".aibert")); err != nil || !bytes.Equal(stored, content) {
		t.Fatal("publication must store the original package bytes")
	}
	if retry := request(content, digest, "", "admin", origin, http.StatusCreated); !bytes.Equal(retry.Body.Bytes(), released.Body.Bytes()) {
		t.Fatal("repeating the publication must retain the resource ID")
	}
	changed, changedDigest := archive("1.0.0", "export default { changed: true }")
	if conflict := request(changed, changedDigest, "", "admin", origin, http.StatusConflict); !strings.Contains(conflict.Body.String(), "PUBLISH_VERSION_EXISTS") {
		t.Fatal("different package bytes cannot overwrite a published version")
	}
	if err := os.WriteFile(filepath.Join(dir, result.ID+".disabled"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	update, updateDigest := archive("1.10.0", "export default {}")
	updated := request(update, updateDigest, "", "admin", origin, http.StatusCreated)
	var updatedResult struct {
		ID      string
		Enabled bool
	}
	if err := json.Unmarshal(updated.Body.Bytes(), &updatedResult); err != nil || updatedResult.ID != result.ID || updatedResult.Enabled {
		t.Fatalf("publishing an update must keep resource ID and upper state: %s", updated.Body)
	}
	older, olderDigest := archive("1.9.0", "export default {}")
	if conflict := request(older, olderDigest, "", "admin", origin, http.StatusConflict); !strings.Contains(conflict.Body.String(), "PUBLISH_VERSION_DOWNGRADE") {
		t.Fatal("publishing old versions must not lower the active version")
	}
}
