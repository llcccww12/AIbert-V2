package desktoprelease

import (
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"aibertai.local/backend/internal/web"
	"github.com/go-chi/chi/v5"
)

const prefix = "/api/public/v1/desktop-releases/"

// Register serves the public release files from a dedicated directory when configured.
func Register(router chi.Router, dir string) {
	if dir == "" {
		return
	}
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
