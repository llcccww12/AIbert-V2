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

// downloads uses the same per-platform publication pointer as the updater.
func downloads(dir string) map[string]string {
	links := map[string]string{}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return links
	}
	defer root.Close()
	for platform, key := range map[string]string{
		"darwin-arm64": "macos_arm64", "darwin-x64": "macos_x64", "win32-x64": "windows",
	} {
		name := "manifest-" + platform + ".json"
		if stat, err := root.Lstat(name); err != nil || !stat.Mode().IsRegular() {
			continue
		}
		file, err := root.Open(name)
		if err != nil {
			continue
		}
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
		file.Close()
		asset := manifest.App.Installer
		parent := "releases/" + platform + "/" + manifest.App.Version + "/"
		leaf, ok := strings.CutPrefix(asset.File, parent)
		if err != nil || !ok || !fs.ValidPath(asset.File) || manifest.App.Version == "" ||
			strings.ContainsAny(manifest.App.Version, "/\\%?#") ||
			!strings.HasPrefix(leaf, "aibert-") || strings.ContainsAny(leaf, "/\\%?#") ||
			strings.HasSuffix(leaf, "-hotfix.zip") || asset.Size <= 0 {
			continue
		}
		if stat, err := root.Lstat(asset.File); err == nil && stat.Mode().IsRegular() && stat.Size() == asset.Size {
			links[key] = prefix + asset.File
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
