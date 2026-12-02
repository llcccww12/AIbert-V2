package pluginmarket

import (
	"bytes"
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
	"path"
	"slices"
	"strings"
	"time"

	"aibertai.local/backend/internal/web"
)

func (m *market) adminPreview(w http.ResponseWriter, r *http.Request) {
	m.adminPackage(w, r, false)
}

func (m *market) adminPublish(w http.ResponseWriter, r *http.Request) {
	m.adminPackage(w, r, true)
}

func (m *market) adminPackage(w http.ResponseWriter, r *http.Request, publish bool) {
	w.Header().Set("Cache-Control", "no-store")
	if !sameMarketOrigin(r.Header.Get("Origin"), m.origin) {
		marketError(w, r, http.StatusForbidden, "INVALID_ORIGIN")
		return
	}
	select {
	case m.uploads <- struct{}{}:
		defer func() { <-m.uploads }()
	default:
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxArchiveBytes+(1<<20))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			marketError(w, r, http.StatusRequestEntityTooLarge, "PLUGIN_PACKAGE_TOO_LARGE")
		} else {
			marketError(w, r, http.StatusBadRequest, "PLUGIN_PACKAGE_INVALID")
		}
		return
	}
	defer r.MultipartForm.RemoveAll()
	if len(r.MultipartForm.File["package"]) != 1 {
		marketError(w, r, http.StatusBadRequest, "PLUGIN_PACKAGE_INVALID")
		return
	}
	file, header, err := r.FormFile("package")
	if err != nil {
		marketError(w, r, http.StatusBadRequest, "PLUGIN_PACKAGE_INVALID")
		return
	}
	defer file.Close()
	if header.Size > maxArchiveBytes {
		marketError(w, r, http.StatusRequestEntityTooLarge, "PLUGIN_PACKAGE_TOO_LARGE")
		return
	}
	if extension := strings.ToLower(path.Ext(header.Filename)); extension != ".aibert" && extension != ".cindy" {
		marketError(w, r, http.StatusBadRequest, "PLUGIN_PACKAGE_INVALID")
		return
	}
	pkg, err := inspectPackage(file, header.Size)
	if err != nil || (publish && r.FormValue("sha256") != pkg.sha256) {
		marketError(w, r, http.StatusBadRequest, "PLUGIN_PACKAGE_INVALID")
		return
	}
	if publish {
		m.savePackage(w, r, pkg, file)
		return
	}
	plugins, _, err := m.catalog()
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	var existingID *string
	departmentOnly := false
	if index := slices.IndexFunc(plugins, func(p plugin) bool { return p.GhostID == pkg.ID }); index != -1 {
		existingID = &plugins[index].ID
		departmentOnly = len(plugins[index].AuthorizedGroups) > 0
	}
	preview := map[string]any{
		"ghostId": pkg.ID, "name": adminProductCopy(pkg.Name), "version": pkg.Version, "description": adminDescription(pkg.Description),
		"author": pkg.Author, "releaseNotes": pkg.ReleaseNotes, "sha256": pkg.sha256, "sizeBytes": pkg.size,
		"permissions": pkg.permissions, "existingPluginId": existingID, "departmentOnly": departmentOnly,
	}
	if pkg.icon != nil {
		preview["iconDataUrl"] = "data:" + pkg.icon.MIMEType + ";base64," + base64.StdEncoding.EncodeToString(pkg.iconBytes)
		preview["iconSha256"] = pkg.icon.SHA256
	}
	web.JSON(r.Context(), w, http.StatusOK, preview)
}

func sameMarketOrigin(origin, publicURL string) bool {
	actual, err := url.Parse(origin)
	if err != nil || actual.Host == "" || actual.User != nil || actual.Path != "" || actual.ForceQuery || actual.RawQuery != "" || actual.Fragment != "" {
		return false
	}
	expected, err := url.Parse(publicURL)
	if err != nil || !strings.EqualFold(actual.Scheme, expected.Scheme) || !strings.EqualFold(actual.Hostname(), expected.Hostname()) {
		return false
	}
	effectivePort := func(u *url.URL) string {
		if port := u.Port(); port != "" {
			return port
		}
		if u.Scheme == "https" {
			return "443"
		}
		return "80"
	}
	return effectivePort(actual) == effectivePort(expected)
}

func (m *market) savePackage(w http.ResponseWriter, r *http.Request, pkg inspectedPackage, file io.ReadSeeker) {
	root, err := os.OpenRoot(m.dir)
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	defer root.Close()
	// Serialize the read-modify-publish transaction with the existing CLI publisher.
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
	var id [12]byte
	if _, err := rand.Read(id[:]); err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	stage := ".publish-" + hex.EncodeToString(id[:])
	item := plugin{ID: "c" + hex.EncodeToString(id[:]), GhostID: pkg.ID, Name: pkg.Name, Description: pkg.Description,
		Author: pkg.Author, PublisherKind: "official", Scope: "public", Enabled: true,
		CurrentRelease: release{ID: pkg.sha256, SHA256: pkg.sha256, SizeBytes: pkg.size, Version: pkg.Version,
			PublishedAt: time.Now().UTC().Format(timestamp), Manifest: pkg.manifest, Icon: pkg.icon},
	}
	scope := r.FormValue("authorization")
	if scope != "" {
		var input authorizationInput
		if err := json.Unmarshal([]byte(scope), &input); err != nil {
			marketError(w, r, http.StatusBadRequest, "INVALID_PLUGIN_AUTHORIZATION")
			return
		}
		groups, ok := m.authorization(w, r, input)
		if !ok {
			return
		}
		item.AuthorizedGroups = groups
	}
	index := slices.IndexFunc(plugins, func(p plugin) bool { return p.GhostID == pkg.ID })
	if index != -1 {
		if slices.ContainsFunc(plugins[index+1:], func(p plugin) bool { return p.GhostID == pkg.ID }) {
			marketError(w, r, http.StatusConflict, "PLUGIN_GHOST_ID_CONFLICT")
			return
		}
		previous := plugins[index]
		if scope != "" && !slices.Equal(item.AuthorizedGroups, previous.AuthorizedGroups) {
			marketError(w, r, http.StatusConflict, "PLUGIN_AUTHORIZATION_CHANGED")
			return
		}
		item.ID, item.Enabled = previous.ID, previous.Enabled
		item.AuthorizedGroups = previous.AuthorizedGroups
		item.PublisherKind, item.DisplayAuthor, item.RecommendationRank = previous.PublisherKind, previous.DisplayAuthor, previous.RecommendationRank
		old := previous.CurrentRelease
		if old.SHA256 == pkg.sha256 {
			item.CurrentRelease.PublishedAt = old.PublishedAt
		} else {
			comparison, comparable := compareVersions(pkg.Version, old.Version)
			if pkg.Version == old.Version || (comparable && comparison == 0) {
				marketError(w, r, http.StatusConflict, "PUBLISH_VERSION_EXISTS")
				return
			}
			if (comparable && comparison < 0) || (parseVersion(old.Version) != nil && parseVersion(pkg.Version) == nil) {
				marketError(w, r, http.StatusConflict, "PUBLISH_VERSION_DOWNGRADE")
				return
			}
		}
		plugins[index] = item
	} else {
		plugins = append(plugins, item)
	}
	if err := publishPackage(root, stage, pkg, file, plugins); err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	web.JSON(r.Context(), w, http.StatusCreated, map[string]any{
		"id": item.ID, "ghostId": item.GhostID, "name": item.Name, "version": item.CurrentRelease.Version, "enabled": item.Enabled,
	})
}

func lockCatalog(root *os.Root) (func(), error) {
	const name = ".publish-lock"
	lock, err := root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return nil, err
	}
	if err := lock.Close(); err != nil {
		root.Remove(name)
		return nil, err
	}
	return func() { root.Remove(name) }, nil
}

func writeCatalog(root *os.Root, stage string, plugins []plugin) error {
	catalog, err := json.Marshal(plugins)
	if err != nil {
		return err
	}
	if len(catalog) > maxCatalogBytes {
		return errors.New("plugin catalog exceeds storage limit")
	}
	if err := root.WriteFile(stage, catalog, 0600); err != nil {
		return err
	}
	return root.Rename(stage, "catalog.json")
}

func publishPackage(root *os.Root, stage string, pkg inspectedPackage, file io.ReadSeeker, plugins []plugin) error {
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	defer root.Remove(stage)
	if err := storeObject(root, stage, pkg.sha256+".cindy", pkg.sha256, pkg.size, file); err != nil {
		return err
	}
	if pkg.icon != nil {
		if err := storeObject(root, stage, pkg.icon.SHA256+".icon", pkg.icon.SHA256, pkg.icon.SizeBytes, bytes.NewReader(pkg.iconBytes)); err != nil {
			return err
		}
	}
	return writeCatalog(root, stage, plugins)
}

func storeObject(root *os.Root, stage, name, digest string, size int64, contents io.Reader) error {
	file, err := root.OpenFile(stage, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	count, copyErr := io.Copy(file, io.LimitReader(contents, size+1))
	if err := errors.Join(copyErr, file.Close()); err != nil {
		return err
	}
	if count != size {
		return errPluginPackage
	}
	if err := root.Link(stage, name); err != nil {
		if !errors.Is(err, os.ErrExist) {
			return err
		}
		info, err := root.Lstat(name)
		if err != nil || !info.Mode().IsRegular() || info.Size() != size {
			return errPluginPackage
		}
		existing, err := root.Open(name)
		if err != nil {
			return err
		}
		hash := sha256.New()
		count, copyErr := io.Copy(hash, io.LimitReader(existing, size+1))
		if err := errors.Join(copyErr, existing.Close()); err != nil {
			return err
		}
		if count != size || hex.EncodeToString(hash.Sum(nil)) != digest {
			return errPluginPackage
		}
	}
	return root.Remove(stage)
}
