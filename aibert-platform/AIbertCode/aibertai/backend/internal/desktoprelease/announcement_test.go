package desktoprelease

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"aibertai.local/backend/internal/setting"
	"github.com/go-chi/chi/v5"
)

type memoryAnnouncement struct {
	record setting.Record
}

func (s *memoryAnnouncement) Get(_ context.Context, key string) (setting.Record, error) {
	if s.record.Key != key {
		return setting.Record{}, setting.ErrNotFound
	}
	return s.record, nil
}

func (s *memoryAnnouncement) Put(_ context.Context, record setting.Record) (setting.Record, error) {
	s.record = record
	return record, nil
}

// Real admin/public routes and release files, with only persistence faked.
// The catalog tests never round-trip a reminder or cover withdrawals and platform skew.
func TestDesktopUpdateAnnouncement(t *testing.T) {
	dir := t.TempDir()
	store := &memoryAnnouncement{}
	router := chi.NewRouter()
	admin := chi.NewRouter()
	// The application mounts this router behind RequireAdmin.
	router.Mount("/api/admin/v1", admin)
	Register(router, dir)
	RegisterAnnouncements(router, admin, dir, store)
	writeRelease := func(platform, version string) string {
		t.Helper()
		file := fmt.Sprintf("releases/%s/%s/aibert-%s.zip", platform, version, version)
		name := filepath.Join(dir, file)
		if err := os.MkdirAll(filepath.Dir(name), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(name, []byte("abc"), 0600); err != nil {
			t.Fatal(err)
		}
		manifest := fmt.Sprintf(`{"app":{"version":%q,"installer":{"file":%q,"size":3}}}`, version, file)
		if err := os.WriteFile(filepath.Join(dir, "manifest-"+platform+".json"), []byte(manifest), 0600); err != nil {
			t.Fatal(err)
		}
		return name
	}
	adminPath := "/api/admin/v1/desktop-update-announcement"
	request := func(method, path, body string, status int) []byte {
		t.Helper()
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(method, path, strings.NewReader(body)))
		if response.Code != status {
			t.Fatalf("%s %s returned %d, want %d: %s", method, path, response.Code, status, response.Body)
		}
		return response.Body.Bytes()
	}
	assertVisible := func(platform, version string) {
		t.Helper()
		var got announcement
		if err := json.Unmarshal(request(http.MethodGet, prefix+"announcement.json?platform="+platform, "", 200), &got); err != nil {
			t.Fatal(err)
		}
		if got.Version != version {
			t.Fatalf("%s sees %q, want %q", platform, got.Version, version)
		}
	}

	macFile := writeRelease("darwin-arm64", "1.2.3")
	writeRelease("win32-x64", "1.2.2")
	assertVisible("darwin-arm64", "")
	request(http.MethodPut, adminPath, `{"version":"1.2.4"}`, 409)
	request(http.MethodPut, adminPath, `{"version":null}`, 400)
	request(http.MethodPut, adminPath, `{"version":"1.2.3"}`, 200)
	assertVisible("darwin-arm64", "1.2.3")
	assertVisible("win32-x64", "")
	assertVisible("darwin-x64", "")
	assertVisible("unsupported", "")
	if err := os.Remove(macFile); err != nil {
		t.Fatal(err)
	}
	assertVisible("darwin-arm64", "")
	writeRelease("win32-x64", "1.2.3")
	assertVisible("win32-x64", "1.2.3")
	request(http.MethodPut, adminPath, `{"version":""}`, 200)
	assertVisible("win32-x64", "")
}
