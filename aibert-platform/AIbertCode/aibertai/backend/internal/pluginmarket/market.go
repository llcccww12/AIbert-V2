// Package pluginmarket serves the deployment's curated desktop plugin releases.
package pluginmarket

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"aibertai.local/backend/internal/web"
	"github.com/go-chi/chi/v5"
)

const (
	schemaVersion   = 2
	objectPath      = "/api/public/v1/plugin-object"
	maxCatalogBytes = 4 << 20
	maxArchiveBytes = 128 << 20
	timestamp       = "2006-01-02T15:04:05.000Z"
)

var resourceID = regexp.MustCompile("^c[a-z0-9]{24}$")
var ghostID = regexp.MustCompile("^[a-z0-9][a-z0-9-]{0,31}$")

type release struct {
	ID          string          `json:"id"`
	Version     string          `json:"version"`
	SHA256      string          `json:"sha256"`
	SizeBytes   int64           `json:"sizeBytes"`
	PublishedAt string          `json:"publishedAt"`
	Manifest    json.RawMessage `json:"manifest,omitempty"`
}

type plugin struct {
	Enabled        bool    `json:"enabled"`
	ID             string  `json:"id"`
	GhostID        string  `json:"ghostId"`
	Name           string  `json:"name"`
	Description    *string `json:"description"`
	Author         *string `json:"author"`
	PublisherKind  string  `json:"publisherKind"`
	Scope          string  `json:"scope"`
	Namespace      *string `json:"namespace"`
	OrganizationID *string `json:"organizationId"`
	DefaultInstall bool    `json:"defaultInstall"`
	CurrentRelease release `json:"currentRelease"`
}

type market struct {
	dir    string
	origin string
	key    [32]byte
}

func Register(router, admin chi.Router, dir, origin string, authorize func(http.Handler) http.Handler) error {
	if dir == "" {
		return nil
	}
	m := &market{dir: dir, origin: origin}
	if _, err := rand.Read(m.key[:]); err != nil {
		return err
	}
	router.With(authorize).Get("/api/plugins", m.list)
	router.With(authorize).Get("/api/plugins/{id}", m.detail)
	router.With(authorize).Get("/api/plugins/{id}/releases/{release}/download", m.download)
	router.Get(objectPath, m.object)
	admin.Get("/plugin-market", m.adminList)
	admin.Patch("/plugin-market/{id}/enabled", m.adminEnabled)
	return nil
}

func (m *market) catalog() ([]plugin, string, error) {
	root, err := os.OpenRoot(m.dir)
	if err != nil {
		return nil, "", err
	}
	defer root.Close()
	file, err := root.Open("catalog.json")
	if errors.Is(err, os.ErrNotExist) {
		return []plugin{}, "empty", nil
	}
	if err != nil {
		return nil, "", err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxCatalogBytes+1))
	if err != nil {
		return nil, "", err
	}
	var plugins []plugin
	if len(data) > maxCatalogBytes || json.Unmarshal(data, &plugins) != nil || plugins == nil {
		return nil, "", errors.New("invalid plugin catalog")
	}
	seen := make(map[string]bool, len(plugins))
	revision := sha256.New()
	revision.Write(data)
	for i := range plugins {
		p := &plugins[i]
		r := p.CurrentRelease
		var manifest struct {
			ID          string  `json:"id"`
			Name        string  `json:"name"`
			Version     string  `json:"version"`
			Description *string `json:"description"`
			Author      *string `json:"author"`
		}
		hash, err := hex.DecodeString(r.SHA256)
		if !resourceID.MatchString(p.ID) || seen[p.ID] || !ghostID.MatchString(p.GhostID) ||
			err != nil || len(hash) != sha256.Size || strings.ToLower(r.SHA256) != r.SHA256 ||
			r.ID != r.SHA256 || r.SizeBytes <= 0 || r.SizeBytes > maxArchiveBytes ||
			json.Unmarshal(r.Manifest, &manifest) != nil || manifest.ID != p.GhostID ||
			manifest.Version != r.Version || manifest.Name == "" || r.Version == "" {
			return nil, "", errors.New("invalid plugin release")
		}
		if _, err := time.Parse(timestamp, r.PublishedAt); err != nil {
			return nil, "", err
		}
		_, err = root.Lstat(p.ID + ".disabled")
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, "", err
		}
		p.Enabled = errors.Is(err, os.ErrNotExist)
		if !p.Enabled {
			revision.Write([]byte(p.ID))
		}
		seen[p.ID] = true
		p.Name, p.Description, p.Author = manifest.Name, manifest.Description, manifest.Author
		p.Scope, p.PublisherKind = "public", "official"
		p.Namespace, p.OrganizationID, p.DefaultInstall = nil, nil, false
	}
	slices.SortFunc(plugins, func(a, b plugin) int { return strings.Compare(a.ID, b.ID) })
	return plugins, hex.EncodeToString(revision.Sum(nil)), nil
}

func marketError(w http.ResponseWriter, r *http.Request, status int, code string) {
	web.JSON(r.Context(), w, status, map[string]any{"error": web.Body(r.Context(), code, http.StatusText(status))})
}

func (m *market) list(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	plugins, revision, err := m.catalog()
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	q := r.URL.Query()
	var cursor any
	offset, limit := 0, 100
	if size := q.Get("limit"); size != "" {
		limit, err = strconv.Atoi(size)
		if err != nil || limit < 1 || limit > 100 {
			marketError(w, r, http.StatusBadRequest, "INVALID_PARAMS")
			return
		}
	}
	if value := q.Get("cursor"); value != "" {
		version, index, ok := strings.Cut(value, ":")
		if !ok || revision != version {
			marketError(w, r, http.StatusConflict, "PLUGIN_LIST_CHANGED")
			return
		}
		offset, err = strconv.Atoi(index)
		if err != nil || offset < 0 {
			marketError(w, r, http.StatusBadRequest, "INVALID_PARAMS")
			return
		}
	}
	filtered := make([]plugin, 0, min(limit, len(plugins)))
	search := strings.ToLower(strings.TrimSpace(q.Get("query")))
	if scope := q.Get("scope"); scope == "" || scope == "all" || scope == "public" {
		count := 0
		for _, p := range plugins {
			description := ""
			if p.Description != nil {
				description = *p.Description
			}
			if !p.Enabled || !strings.Contains(strings.ToLower(p.Name+" "+p.GhostID+" "+description), search) {
				continue
			}
			count++
			if count <= offset {
				continue
			}
			if len(filtered) == limit {
				cursor = revision + ":" + strconv.Itoa(offset+limit)
				break
			}
			p.CurrentRelease.Manifest = nil
			filtered = append(filtered, p)
		}
	}
	web.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"schemaVersion": schemaVersion, "plugins": filtered, "nextCursor": cursor, "currentOrganization": nil,
	})
}

func (m *market) find(w http.ResponseWriter, r *http.Request) (plugin, bool) {
	w.Header().Set("Cache-Control", "no-store")
	plugins, _, err := m.catalog()
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return plugin{}, false
	}
	id := chi.URLParam(r, "id")
	for _, p := range plugins {
		if p.ID == id && p.Enabled {
			return p, true
		}
	}
	web.NotFound(w, r)
	return plugin{}, false
}

func (m *market) detail(w http.ResponseWriter, r *http.Request) {
	if p, ok := m.find(w, r); ok {
		web.JSON(r.Context(), w, http.StatusOK, map[string]any{"schemaVersion": schemaVersion, "plugin": p})
	}
}

func (m *market) signature(values ...string) string {
	mac := hmac.New(sha256.New, m.key[:])
	mac.Write([]byte(strings.Join(values, "\n")))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (m *market) download(w http.ResponseWriter, r *http.Request) {
	p, ok := m.find(w, r)
	if !ok {
		return
	}
	asset := p.CurrentRelease
	if chi.URLParam(r, "release") != asset.ID {
		web.NotFound(w, r)
		return
	}
	deadline := time.Now().UTC().Add(5 * time.Minute).Truncate(time.Second)
	exp := strconv.FormatInt(deadline.Unix(), 10)
	q := url.Values{"plugin": {p.ID}, "sha256": {asset.SHA256}, "exp": {exp}, "sig": {m.signature(p.ID, asset.SHA256, exp)}}
	web.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"pluginId": p.ID, "ghostId": p.GhostID, "namespace": nil, "releaseId": asset.ID,
		"sha256": asset.SHA256, "sizeBytes": asset.SizeBytes, "expiresAt": deadline.Format(timestamp),
		"url": strings.TrimRight(m.origin, "/") + objectPath + "?" + q.Encode(),
	})
}

func (m *market) object(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	q := r.URL.Query()
	id, digest, exp := q.Get("plugin"), q.Get("sha256"), q.Get("exp")
	decoded, err := hex.DecodeString(digest)
	until, timeErr := strconv.ParseInt(exp, 10, 64)
	if !resourceID.MatchString(id) || err != nil || len(decoded) != sha256.Size || timeErr != nil ||
		until <= time.Now().Unix() || !hmac.Equal([]byte(m.signature(id, digest, exp)), []byte(q.Get("sig"))) {
		web.NotFound(w, r)
		return
	}
	plugins, _, err := m.catalog()
	if err != nil || !slices.ContainsFunc(plugins, func(p plugin) bool {
		return p.ID == id && p.Enabled && p.CurrentRelease.SHA256 == digest
	}) {
		web.NotFound(w, r)
		return
	}
	root, err := os.OpenRoot(m.dir)
	if err != nil {
		web.NotFound(w, r)
		return
	}
	defer root.Close()
	name := digest + ".cindy"
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxArchiveBytes {
		web.NotFound(w, r)
		return
	}
	file, err := root.Open(name)
	if err != nil {
		web.NotFound(w, r)
		return
	}
	defer file.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, name, info.ModTime(), file)
}
