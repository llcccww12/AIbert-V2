package pluginmarket

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"aibertai.local/backend/internal/web"
	"github.com/go-chi/chi/v5"
)

var upstreamBuiltIn = regexp.MustCompile(`(?i)^AIbert\s*内置的\s*|^AIbert(?:'s)?\s+built-in\s+`)
var productCopy = strings.NewReplacer("在 AIbertAI 中", "在工作台中", "在 AIbertAI 里", "在工作台中", " in AIbertAI ", " in the workspace ")

var adminCopyToken = regexp.MustCompile(
	"`[^`]*`|[A-Za-z][A-Za-z0-9+.-]*://[^\\s<>\"']+|" +
		`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|[A-Za-z0-9_]+(?:[./\-][A-Za-z0-9_]+)+|[A-Za-z0-9_]+`,
)

func adminProductCopy(value string) string {
	return adminCopyToken.ReplaceAllStringFunc(value, func(token string) string {
		switch token {
		case "AIbertAI":
			return "AIbert"
		default:
			return token
		}
	})
}

func adminDescription(description *string) *string {
	if description == nil {
		return nil
	}
	return new(adminProductCopy(productCopy.Replace(upstreamBuiltIn.ReplaceAllString(*description, ""))))
}

func (m *market) adminList(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	plugins, _, err := m.catalog()
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	for i := range plugins {
		plugin := &plugins[i]
		plugin.Name = adminProductCopy(plugin.Name)
		plugin.Description = adminDescription(plugin.Description)
		plugin.CurrentRelease.Manifest = nil
		plugin.CurrentRelease.Icon = nil
	}
	web.JSON(r.Context(), w, http.StatusOK, map[string]any{"plugins": plugins})
}

func (m *market) adminEnabled(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Enabled *bool `json:"enabled"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&input) != nil || input.Enabled == nil {
		marketError(w, r, http.StatusBadRequest, "INVALID_PARAMS")
		return
	}
	root, err := os.OpenRoot(m.dir)
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	defer root.Close()
	unlock, err := lockCatalog(root)
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	defer unlock()
	plugins, _, err := m.catalog()
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	id := chi.URLParam(r, "id")
	if !slices.ContainsFunc(plugins, func(p plugin) bool { return p.ID == id }) {
		web.NotFound(w, r)
		return
	}
	if err := setEnabled(root, id, *input.Enabled); err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *market) adminBatch(w http.ResponseWriter, r *http.Request) {
	if !sameMarketOrigin(r.Header.Get("Origin"), m.origin) {
		marketError(w, r, http.StatusForbidden, "INVALID_ORIGIN")
		return
	}
	var input struct {
		Operation string   `json:"operation"`
		IDs       []string `json:"ids"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxCatalogBytes)).Decode(&input) != nil || len(input.IDs) == 0 ||
		(input.Operation != "publish" && input.Operation != "unpublish" && input.Operation != "delete") {
		marketError(w, r, http.StatusBadRequest, "INVALID_PARAMS")
		return
	}
	selected := make(map[string]bool, len(input.IDs))
	for _, id := range input.IDs {
		if !resourceID.MatchString(id) || selected[id] {
			marketError(w, r, http.StatusBadRequest, "INVALID_PARAMS")
			return
		}
		selected[id] = true
	}
	root, err := os.OpenRoot(m.dir)
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	defer root.Close()
	unlock, err := lockCatalog(root)
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	defer unlock()
	items, _, err := m.catalog()
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	found := 0
	for _, item := range items {
		if selected[item.ID] {
			found++
		}
	}
	if found != len(selected) {
		web.NotFound(w, r)
		return
	}
	updated := make([]string, 0, len(selected))
	if input.Operation == "delete" {
		// Catalog membership gates downloads and icons. Digest-addressed objects may
		// still be shared with other listings, so leave them in storage.
		remaining := slices.DeleteFunc(items, func(item plugin) bool { return selected[item.ID] })
		stage, err := os.CreateTemp(m.dir, ".batch-")
		if err == nil {
			name := filepath.Base(stage.Name())
			defer root.Remove(name)
			err = stage.Close()
			if err == nil {
				err = writeCatalog(root, name, remaining)
			}
		}
		if err != nil {
			marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
			return
		}
		updated = input.IDs
	} else {
		for _, id := range input.IDs {
			if setEnabled(root, id, input.Operation == "publish") == nil {
				updated = append(updated, id)
			}
		}
	}
	web.JSON(r.Context(), w, http.StatusOK, map[string]any{"updatedIds": updated})
}

func setEnabled(root *os.Root, id string, enabled bool) error {
	marker := id + ".disabled"
	if enabled {
		err := root.Remove(marker)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	file, err := root.OpenFile(marker, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if errors.Is(err, os.ErrExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return file.Close()
}
