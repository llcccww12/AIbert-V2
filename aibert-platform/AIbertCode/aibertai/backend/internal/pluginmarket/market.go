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
	maxIconBytes    = 512 << 10
	ticketLifetime  = 5 * time.Minute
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
	Icon        *icon           `json:"icon,omitempty"`
}

type plugin struct {
	Enabled            bool     `json:"enabled"`
	ID                 string   `json:"id"`
	GhostID            string   `json:"ghostId"`
	Name               string   `json:"name"`
	Description        *string  `json:"description"`
	Author             *string  `json:"author"`
	DisplayAuthor      *string  `json:"displayAuthor,omitempty"`
	PublisherKind      string   `json:"publisherKind"`
	RecommendationRank int      `json:"recommendationRank,omitempty"`
	Scope              string   `json:"scope"`
	Namespace          *string  `json:"namespace"`
	OrganizationID     *string  `json:"organizationId"`
	DefaultInstall     bool     `json:"defaultInstall"`
	AuthorizedGroups   []string `json:"authorizedGroupIds,omitempty"`
	CurrentRelease     release  `json:"currentRelease"`
}

type market struct {
	dir     string
	origin  string
	key     [32]byte
	uploads chan struct{}
	groups  groupQuery
}

func Register(router, admin chi.Router, dir, origin string, authorize func(http.Handler) http.Handler, groups groupQuery) error {
	if dir == "" {
		return nil
	}
	m := &market{dir: dir, origin: origin, uploads: make(chan struct{}, 2), groups: groups}
	if _, err := rand.Read(m.key[:]); err != nil {
		return err
	}
	router.With(authorize).Get("/api/plugins", m.list)
	router.With(authorize).Get("/api/plugins/catalog", m.catalogPage)
	router.With(authorize).Get("/api/plugins/recommendations", m.recommendations)
	router.With(authorize).Get("/api/plugins/{id}", m.detail)
	router.With(authorize).Get("/api/plugins/{id}/releases/{release}/download", m.download)
	memberObject := authorize(http.HandlerFunc(m.object))
	router.Get(objectPath, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Query().Get("kind") {
		case "department", "department-icon":
			memberObject.ServeHTTP(w, r)
		default:
			m.object(w, r)
		}
	})
	admin.Get("/plugin-market", m.adminList)
	admin.Post("/plugin-market/preview", m.adminPreview)
	admin.Post("/plugin-market/batch", m.adminBatch)
	admin.Post("/plugin-market", m.adminPublish)
	admin.Patch("/plugin-market/{id}/enabled", m.adminEnabled)
	admin.Patch("/plugin-market/{id}/authorization", m.adminAuthorization)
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
		p.Scope = "public"
		if p.PublisherKind != "personal" {
			p.PublisherKind = "official"
		}
		p.Namespace, p.OrganizationID, p.DefaultInstall = nil, nil, false
		for _, id := range p.AuthorizedGroups {
			if !groupID.MatchString(id) {
				return nil, "", errors.New("invalid plugin authorization")
			}
		}
		if p.CurrentRelease.Icon != nil && !p.CurrentRelease.Icon.valid() {
			p.CurrentRelease.Icon = nil
		}
	}
	slices.SortFunc(plugins, func(a, b plugin) int { return strings.Compare(a.ID, b.ID) })
	return plugins, hex.EncodeToString(revision.Sum(nil)), nil
}

func marketError(w http.ResponseWriter, r *http.Request, status int, code string) {
	web.JSON(r.Context(), w, status, map[string]any{"error": web.Body(r.Context(), code, http.StatusText(status))})
}

func (m *market) list(w http.ResponseWriter, r *http.Request) {
	m.writeCatalogPage(w, r, false)
}

func (m *market) catalogPage(w http.ResponseWriter, r *http.Request) {
	m.writeCatalogPage(w, r, true)
}

func (m *market) writeCatalogPage(w http.ResponseWriter, r *http.Request, paged bool) {
	w.Header().Set("Cache-Control", "no-store")
	plugins, revision, err := m.visibleCatalog(r)
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	q := r.URL.Query()
	scope, search := q.Get("scope"), strings.ToLower(strings.TrimSpace(q.Get("query")))
	sort := ""
	if paged {
		sort = q.Get("sort")
		switch sort {
		case "", "default", "updated":
			sort = "updated"
			slices.SortStableFunc(plugins, func(a, b plugin) int {
				return strings.Compare(b.CurrentRelease.PublishedAt, a.CurrentRelease.PublishedAt)
			})
		case "name":
			slices.SortStableFunc(plugins, func(a, b plugin) int {
				return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
			})
		default:
			marketError(w, r, http.StatusBadRequest, "INVALID_PARAMS")
			return
		}
		key := sha256.Sum256([]byte(strings.Join([]string{revision, sort, scope, search}, "\x00")))
		revision = hex.EncodeToString(key[:])
	}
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
	type catalogRow struct {
		plugin
		SortValue string `json:"sortValue,omitempty"`
	}
	matching := slices.DeleteFunc(plugins, func(p plugin) bool {
		description := ""
		if p.Description != nil {
			description = *p.Description
		}
		return !p.Enabled || !strings.Contains(strings.ToLower(p.Name+" "+p.GhostID+" "+description), search)
	})
	count := len(matching)
	communityCount := 0
	for _, p := range matching {
		if p.PublisherKind == "personal" {
			communityCount++
		}
	}
	if scope != "" && scope != "all" && scope != "public" {
		matching = nil
	}
	page := matching[min(offset, len(matching)):]
	if len(page) > limit {
		cursor = revision + ":" + strconv.Itoa(offset+limit)
		page = page[:limit]
	}
	rows := make([]catalogRow, 0, len(page))
	deadline := time.Now().UTC().Add(ticketLifetime).Truncate(time.Second)
	for _, p := range page {
		p.CurrentRelease.Manifest = nil
		row := catalogRow{plugin: m.withIcon(p, deadline)}
		if sort == "updated" {
			row.SortValue = p.CurrentRelease.PublishedAt
		}
		rows = append(rows, row)
	}
	response := map[string]any{
		"schemaVersion": schemaVersion, "plugins": rows, "nextCursor": cursor, "currentOrganization": nil,
	}
	if paged {
		response["counts"] = nil
		if q.Get("counts") != "false" {
			response["counts"] = map[string]int{"all": count, "public": count, "official": count - communityCount, "community": communityCount, "organization": 0, "personal": 0}
		}
		updatedLabel, nameLabel := "最近更新", "名称"
		if web.Locale(r.Context()) == "en-US" {
			updatedLabel, nameLabel = "Recently updated", "Name"
		}
		response["sort"] = sort
		response["sorts"] = []map[string]any{
			{"key": "updated", "label": updatedLabel, "metric": map[string]string{"kind": "date", "label": updatedLabel}},
			{"key": "name", "label": nameLabel},
		}
	}
	web.JSON(r.Context(), w, http.StatusOK, response)
}

func (m *market) recommendations(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	publishers := r.URL.Query().Get("publishers")
	if publishers != "" && publishers != "official" && publishers != "public" {
		marketError(w, r, http.StatusBadRequest, "INVALID_PARAMS")
		return
	}
	plugins, _, err := m.visibleCatalog(r)
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	plugins = slices.DeleteFunc(plugins, func(p plugin) bool {
		return !p.Enabled || (publishers != "public" && p.PublisherKind != "official")
	})
	now := time.Now().UTC()
	start := now.Truncate(24 * time.Hour)
	deadline := now.Add(ticketLifetime).Truncate(time.Second)
	const poolSize = 12
	selected := make([]plugin, 0, min(poolSize, len(plugins)))
	if slices.ContainsFunc(plugins, func(p plugin) bool { return p.RecommendationRank > 0 }) {
		slices.SortStableFunc(plugins, func(a, b plugin) int {
			if a.RecommendationRank == b.RecommendationRank {
				return 0
			}
			if a.RecommendationRank == 0 {
				return 1
			}
			if b.RecommendationRank == 0 {
				return -1
			}
			return a.RecommendationRank - b.RecommendationRank
		})
	} else if len(plugins) > poolSize {
		// Rotate through the approved catalog without collecting user activity.
		offset := int(start.Unix()/86400) % len(plugins)
		plugins = append(plugins[offset:], plugins[:offset]...)
	}
	for _, p := range plugins[:min(poolSize, len(plugins))] {
		p.CurrentRelease.Manifest = nil
		selected = append(selected, m.withIcon(p, deadline))
	}
	web.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"schemaVersion": schemaVersion, "plugins": selected, "currentOrganization": nil,
		"windowStart": start.Format(timestamp), "windowEnd": start.Add(24 * time.Hour).Format(timestamp),
	})
}

func (m *market) find(w http.ResponseWriter, r *http.Request) (plugin, bool) {
	w.Header().Set("Cache-Control", "no-store")
	plugins, _, err := m.visibleCatalog(r)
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
		deadline := time.Now().UTC().Add(ticketLifetime).Truncate(time.Second)
		response := map[string]any{"schemaVersion": schemaVersion, "plugin": m.withIcon(p, deadline)}
		if r.URL.Query().Get("includeUpdates") == "true" {
			var manifest struct {
				ReleaseNotes string `json:"releaseNotes"`
			}
			if json.Unmarshal(p.CurrentRelease.Manifest, &manifest) == nil && strings.TrimSpace(manifest.ReleaseNotes) != "" {
				response["updates"] = []map[string]string{{
					"version": p.CurrentRelease.Version, "publishedAt": p.CurrentRelease.PublishedAt, "releaseNotes": manifest.ReleaseNotes,
				}}
			}
		}
		web.JSON(r.Context(), w, http.StatusOK, response)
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
	deadline := time.Now().UTC().Add(ticketLifetime).Truncate(time.Second)
	exp := strconv.FormatInt(deadline.Unix(), 10)
	q := url.Values{"plugin": {p.ID}, "sha256": {asset.SHA256}, "exp": {exp}, "sig": {m.signature(p.ID, asset.SHA256, exp)}}
	if len(p.AuthorizedGroups) > 0 {
		q.Set("kind", "department")
		q.Set("sig", m.signature("department", p.ID, asset.SHA256, exp))
	}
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
	if !resourceID.MatchString(id) || err != nil || len(decoded) != sha256.Size || timeErr != nil || until <= time.Now().Unix() {
		web.NotFound(w, r)
		return
	}
	kind := q.Get("kind")
	if kind == "icon" || kind == "department-icon" {
		mimeType := q.Get("mime")
		if !allowedIconType(mimeType) || !hmac.Equal([]byte(m.signature(kind, id, digest, mimeType, exp)), []byte(q.Get("sig"))) {
			web.NotFound(w, r)
			return
		}
		m.serveIcon(w, r, id, digest, mimeType, kind == "department-icon")
		return
	}
	scoped := kind == "department"
	signature := m.signature(id, digest, exp)
	if scoped {
		signature = m.signature("department", id, digest, exp)
	}
	if (!scoped && kind != "") || !hmac.Equal([]byte(signature), []byte(q.Get("sig"))) {
		web.NotFound(w, r)
		return
	}
	load := func() ([]plugin, string, error) { return m.catalog() }
	if scoped {
		load = func() ([]plugin, string, error) { return m.visibleCatalog(r) }
	}
	plugins, _, err := load()
	if err != nil || !slices.ContainsFunc(plugins, func(p plugin) bool {
		return p.ID == id && p.Enabled && (len(p.AuthorizedGroups) > 0) == scoped && p.CurrentRelease.SHA256 == digest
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
	name := digest + ".aibert"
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
