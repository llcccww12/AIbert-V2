package pluginmarket

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path"
	"regexp"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	maxManifestBytes = 256 << 10
	maxExpandedBytes = 256 << 20
	maxZIPEntries    = 2048
)

var (
	errPluginPackage = errors.New("invalid plugin archive or manifest")
	ghostSegment     = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,63}$`)
	reservedName     = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)`)
	booleanPowers    = []string{"notify", "badge", "confirm", "form", "fs", "library", "deviceSync", "sessionContext", "pick", "workspace", "iosSimulator", "liveScreen", "mail"}
)

type packageManifest struct {
	SchemaVersion  int
	ID             string
	Name           string
	Version        string
	Author         *string
	Description    *string
	ReleaseNotes   *string
	Namespace      *string
	Kind           *string
	Entry          string
	Icon           *string
	MinHostVersion *string
	Network        struct{ Secrets []struct{ Source string } }
}

type inspectedPackage struct {
	packageManifest
	manifest    json.RawMessage
	icon        *icon
	iconBytes   []byte
	sha256      string
	size        int64
	permissions []string
}

func inspectPackage(file interface {
	io.ReaderAt
	io.Reader
}, size int64) (inspectedPackage, error) {
	var result inspectedPackage
	if size <= 0 || size > maxArchiveBytes {
		return result, errPluginPackage
	}
	archive, err := zip.NewReader(file, size)
	if err != nil || len(archive.File) > maxZIPEntries {
		return result, errPluginPackage
	}
	files := make(map[string]*zip.File, len(archive.File))
	var expanded uint64
	for _, entry := range archive.File {
		name := strings.TrimSuffix(entry.Name, "/")
		key := strings.ToLower(name)
		if name == "" || path.Clean(name) != name || path.IsAbs(name) || name == ".." || strings.HasPrefix(name, "../") ||
			strings.ContainsAny(name, "\\\x00:") || files[key] != nil || (!entry.Mode().IsRegular() && !entry.Mode().IsDir()) ||
			entry.UncompressedSize64 > maxExpandedBytes-expanded {
			return result, errPluginPackage
		}
		files[key] = entry
		expanded += entry.UncompressedSize64
	}
	manifest, err := readPackageEntry(files["ghost.json"], "ghost.json", maxManifestBytes)
	var declarations map[string]json.RawMessage
	if err != nil || !utf8.Valid(manifest) || json.Unmarshal(manifest, &declarations) != nil ||
		!result.packageManifest.read(declarations) || !result.packageManifest.valid() {
		return result, errPluginPackage
	}
	entry := files[strings.ToLower(result.Entry)]
	if entry == nil || entry.Name != result.Entry || !entry.Mode().IsRegular() {
		return result, errPluginPackage
	}
	// The delivery protocol requires public scope and the manifest namespace to agree.
	declarations["namespace"] = json.RawMessage("null")
	result.manifest, err = json.Marshal(declarations)
	if err != nil {
		return result, err
	}
	result.permissions = packagePermissions(declarations)
	if result.Icon != nil {
		image, err := readPackageEntry(files[strings.ToLower(*result.Icon)], *result.Icon, maxIconBytes)
		mime := http.DetectContentType(image)
		if err != nil || mime != packageIconType(*result.Icon) {
			return result, errPluginPackage
		}
		digest := sha256.Sum256(image)
		result.icon = &icon{SHA256: hex.EncodeToString(digest[:]), SizeBytes: int64(len(image)), MIMEType: mime}
		result.iconBytes = image
	}
	hash := sha256.New()
	if count, err := io.Copy(hash, io.LimitReader(file, size+1)); err != nil || count != size {
		return result, errPluginPackage
	}
	result.sha256, result.size = hex.EncodeToString(hash.Sum(nil)), size
	return result, nil
}

func (m *packageManifest) read(declarations map[string]json.RawMessage) bool {
	// Match the JavaScript parser's case-sensitive field lookup.
	for key, target := range map[string]any{
		"schemaVersion": &m.SchemaVersion, "id": &m.ID, "name": &m.Name, "version": &m.Version, "entry": &m.Entry,
		"namespace": &m.Namespace, "author": &m.Author, "description": &m.Description, "releaseNotes": &m.ReleaseNotes,
		"kind": &m.Kind, "icon": &m.Icon, "minHostVersion": &m.MinHostVersion, "network": &m.Network,
	} {
		if value := declarations[key]; value != nil && ((string(value) == "null" && key != "namespace") || json.Unmarshal(value, target) != nil) {
			return false
		}
	}
	if value := declarations["minCindyVersion"]; value != nil {
		var legacyMinimum string
		if string(value) == "null" || json.Unmarshal(value, &legacyMinimum) != nil ||
			(m.MinHostVersion != nil && *m.MinHostVersion != legacyMinimum) {
			return false
		}
		m.MinHostVersion = &legacyMinimum
	}
	if m.SchemaVersion == 3 {
		if m.MinHostVersion == nil || declarations["slots"] != nil {
			return false
		}
		for _, name := range booleanPowers {
			if value := declarations[name]; value != nil && string(value) != "true" {
				return false
			}
		}
	}
	return true
}

func (m packageManifest) valid() bool {
	if (m.SchemaVersion != 2 && m.SchemaVersion != 3) || !ghostID.MatchString(m.ID) || reservedName.MatchString(m.ID) ||
		!validText(m.Name, 64) || !validText(m.Version, 32) || !safeGhostPath(m.Entry) || m.Namespace != nil ||
		(m.Kind != nil && *m.Kind != "chip") || (m.Author != nil && !validText(*m.Author, 64)) ||
		(m.Description != nil && !validText(*m.Description, 300)) ||
		(m.Icon != nil && (!safeGhostPath(*m.Icon) || packageIconType(*m.Icon) == "")) ||
		(m.MinHostVersion != nil && parseVersion(*m.MinHostVersion) == nil) {
		return false
	}
	for _, secret := range m.Network.Secrets {
		if secret.Source == "oidc-token" {
			return false
		}
	}
	return true
}

func validText(value string, length int) bool {
	return strings.TrimSpace(value) != "" && len(utf16.Encode([]rune(value))) <= length
}

func safeGhostPath(value string) bool {
	if len(value) > 256 {
		return false
	}
	for _, segment := range strings.Split(value, "/") {
		if !ghostSegment.MatchString(segment) || reservedName.MatchString(segment) {
			return false
		}
	}
	return true
}

func readPackageEntry(file *zip.File, name string, limit int64) ([]byte, error) {
	if file == nil || file.Name != name || !file.Mode().IsRegular() || file.UncompressedSize64 == 0 || file.UncompressedSize64 > uint64(limit) {
		return nil, errPluginPackage
	}
	reader, err := file.Open()
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	data, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if err != nil || uint64(len(data)) != file.UncompressedSize64 {
		return nil, errPluginPackage
	}
	return data, nil
}

func packageIconType(name string) string {
	switch strings.ToLower(path.Ext(name)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	default:
		return ""
	}
}

func packagePermissions(declarations map[string]json.RawMessage) []string {
	permissions := []string{}
	for _, name := range append([]string{"agent", "card", "harnesses", "mcpApps", "network", "node", "panel", "preview", "skill", "subscribe", "systemPrompt", "tools"}, booleanPowers...) {
		if content := string(declarations[name]); content != "" && content != "null" && content != "false" {
			permissions = append(permissions, name)
		}
	}
	if declarations["cindy"] != nil || declarations["model"] != nil {
		permissions = append(permissions, "hostCapabilities")
	}
	return permissions
}
