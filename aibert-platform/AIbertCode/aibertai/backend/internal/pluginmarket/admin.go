package pluginmarket

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"

	"aibertai.local/backend/internal/web"
	"github.com/go-chi/chi/v5"
)

var upstreamBuiltIn = regexp.MustCompile(`(?i)^Cindy\s*内置的\s*|^Cindy(?:'s)?\s+built-in\s+`)
var productCopy = strings.NewReplacer("在 Cindy 中", "在工作台中", "在 Cindy 里", "在工作台中", " in Cindy ", " in the workspace ")

var adminCopyToken = regexp.MustCompile(
	"`[^`]*`|[A-Za-z][A-Za-z0-9+.-]*://[^\\s<>\"']+|" +
		`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|[A-Za-z0-9_]+(?:[./\-][A-Za-z0-9_]+)+|[A-Za-z0-9_]+`,
)

func adminProductCopy(value string) string {
	return adminCopyToken.ReplaceAllStringFunc(value, func(token string) string {
		switch token {
		case "Cindy", "CINDY", "AIbertAI":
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
	root, err := os.OpenRoot(m.dir)
	if err == nil {
		defer root.Close()
		err = setEnabled(root, id, *input.Enabled)
	}
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	w.WriteHeader(http.StatusNoContent)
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
