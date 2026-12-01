package desktoprelease

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/go-chi/chi/v5"
)

// Exercise the public route with real files, including HEAD and Range for
// the desktop downloader and directory confinement without a running backend.
func TestReleaseFiles(t *testing.T) {
	dir := t.TempDir()
	noticeDir := filepath.Join(dir, "notice", "darwin-arm64")
	if err := os.MkdirAll(noticeDir, 0700); err != nil {
		t.Fatal(err)
	}
	for path, data := range map[string]string{
		filepath.Join(dir, "AIbert.zip"):             "release payload",
		filepath.Join(noticeDir, "index.json"):       `["1.2.3"]`,
		filepath.Join(dir, ".desktop-release-token"): "hidden file",
	} {
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	outside := filepath.Join(t.TempDir(), "outside.zip")
	if err := os.WriteFile(outside, []byte("outside"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "linked.zip")); err != nil {
		t.Fatal(err)
	}

	router := chi.NewRouter()
	Register(router, dir)
	for _, tc := range []struct {
		name, method, file, rangeHeader, body, contentRange string
		status                                              int
	}{
		{name: "download", method: "GET", file: "AIbert.zip", body: "release payload", status: 200},
		{name: "notes", method: "GET", file: "notice/darwin-arm64/index.json", body: `["1.2.3"]`, status: 200},
		{name: "metadata", method: "HEAD", file: "AIbert.zip", status: 200},
		{name: "resume", method: "GET", file: "AIbert.zip", rangeHeader: "bytes=8-", body: "payload", contentRange: "bytes 8-14/15", status: 206},
		{name: "invalid range", method: "GET", file: "AIbert.zip", rangeHeader: "bytes=15-", status: 416},
		{name: "missing", method: "GET", file: "missing.zip", status: 404},
		{name: "directory", method: "GET", file: "notice", status: 404},
		{name: "outside", method: "GET", file: "linked.zip", status: 404},
		{name: "hidden", method: "GET", file: ".desktop-release-token", status: 404},
		{name: "write", method: "POST", file: "AIbert.zip", status: 405},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, prefix+tc.file, nil)
			req.Header.Set("Range", tc.rangeHeader)
			res := httptest.NewRecorder()
			router.ServeHTTP(res, req)
			if res.Code != tc.status {
				t.Fatalf("status = %d, want %d", res.Code, tc.status)
			}
			if res.Code < 400 && res.Body.String() != tc.body {
				t.Fatalf("body = %q, want %q", res.Body.String(), tc.body)
			}
			if tc.contentRange != "" && res.Header().Get("Content-Range") != tc.contentRange {
				t.Fatalf("Content-Range = %q, want %q", res.Header().Get("Content-Range"), tc.contentRange)
			}
			if tc.method == http.MethodHead && res.Header().Get("Content-Length") != "15" {
				t.Fatalf("Content-Length = %q, want 15", res.Header().Get("Content-Length"))
			}
		})
	}
}

func TestReleaseFeedDisabledWithoutDirectory(t *testing.T) {
	router := chi.NewRouter()
	Register(router, "")
	res := httptest.NewRecorder()
	router.ServeHTTP(res, httptest.NewRequest(http.MethodGet, prefix+"manifest-darwin-arm64.json", nil))
	if res.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", res.Code)
	}
}

func TestDownloadCatalogUsesPublishedInstaller(t *testing.T) {
	dir := t.TempDir()
	file := "releases/darwin-arm64/1.2.3/aibert-1.2.3-arm64.zip"
	if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, file)), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, file), []byte("abc"), 0600); err != nil {
		t.Fatal(err)
	}
	manifest := `{"app":{"version":"1.2.3","installer":{"file":"` + file + `","size":3}}}`
	if err := os.WriteFile(filepath.Join(dir, "manifest-darwin-arm64.json"), []byte(manifest), 0600); err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	Register(router, dir)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, prefix+"downloads.json", nil))
	if want := "{\"macos_arm64\":\"" + prefix + file + "\"}\n"; response.Code != 200 || response.Body.String() != want {
		t.Fatalf("status = %d, response = %s", response.Code, response.Body.String())
	}
}
