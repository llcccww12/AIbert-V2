package desktoprelease

import (
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"aibertai.local/backend/internal/web"
	"github.com/go-chi/chi/v5"
)

const prefix = "/api/public/v1/desktop-releases/"

var desktopReleasePlatforms = []struct{ id, downloadKey string }{
	{"darwin-arm64", "macos_arm64"},
	{"darwin-x64", "macos_x64"},
	{"win32-x64", "windows"},
}

type installerPublication struct {
	version string
	file    string
}

func isDesktopReleasePlatform(id string) bool {
	for _, platform := range desktopReleasePlatforms {
		if platform.id == id {
			return true
		}
	}
	return false
}

func publishedInstaller(dir string, platform string) (installerPublication, bool) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return installerPublication{}, false
	}
	defer root.Close()
	name := "manifest-" + platform + ".json"
	if stat, err := root.Lstat(name); err != nil || !stat.Mode().IsRegular() {
		return installerPublication{}, false
	}
	file, err := root.Open(name)
	if err != nil {
		return installerPublication{}, false
	}
	defer file.Close()
	var manifest struct {
		App struct {
			Version   string
			Installer struct {
				File string
				Size int64
			}
		}
	}
	err = json.NewDecoder(io.LimitReader(file, 128<<10)).Decode(&manifest)
	asset := manifest.App.Installer
	parent := "releases/" + platform + "/" + manifest.App.Version + "/"
	leaf, ok := strings.CutPrefix(asset.File, parent)
	if err != nil || !ok || !fs.ValidPath(asset.File) || manifest.App.Version == "" ||
		strings.ContainsAny(manifest.App.Version, "/\\\\%?#") ||
		!strings.HasPrefix(leaf, "aibert-") || strings.ContainsAny(leaf, "/\\\\%?#") ||
		strings.HasSuffix(leaf, "-hotfix.zip") || asset.Size <= 0 {
		return installerPublication{}, false
	}
	info, err := root.Lstat(asset.File)
	if err != nil || !info.Mode().IsRegular() || info.Size() != asset.Size {
		return installerPublication{}, false
	}
	return installerPublication{version: manifest.App.Version, file: asset.File}, true
}

// downloads uses the same per-platform publication pointer as the updater.
func downloads(dir string) map[string]string {
	links := map[string]string{}
	if dir == "" {
		return links
	}
	for _, platform := range desktopReleasePlatforms {
		if installer, ok := publishedInstaller(dir, platform.id); ok {
			links[platform.downloadKey] = prefix + installer.file
		}
	}
	return links
}

// Register serves the public release files from a dedicated directory when configured.
func Register(router chi.Router, dir string) {
	if dir == "" {
		return
	}
	router.Get(prefix+"downloads.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(downloads(dir))
	})
	handler := func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, prefix)
		if !fs.ValidPath(name) || strings.HasPrefix(name, ".") ||
			strings.Contains(name, "/.") || strings.Contains(name, "\\") {
			web.NotFound(w, r)
			return
		}
		root, err := os.OpenRoot(dir)
		if err != nil {
			web.NotFound(w, r)
			return
		}
		defer root.Close()
		filePath := filepath.FromSlash(name)
		info, err := root.Lstat(filePath)
		if err != nil || !info.Mode().IsRegular() {
			web.NotFound(w, r)
			return
		}
		file, err := root.Open(filePath)
		if err != nil {
			web.NotFound(w, r)
			return
		}
		defer file.Close()
		info, err = file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			web.NotFound(w, r)
			return
		}

		contentType := "application/octet-stream"
		if strings.EqualFold(filepath.Ext(info.Name()), ".json") {
			contentType = "application/json"
		}
		w.Header().Set("Content-Type", contentType)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeContent(w, r, info.Name(), info.ModTime(), file)
	}
	router.Get(prefix+"*", handler)
	router.Head(prefix+"*", handler)
}
