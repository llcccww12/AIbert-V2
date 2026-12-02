package pluginmarket

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"aibertai.local/backend/internal/web"
)

type icon struct {
	SHA256    string `json:"sha256"`
	SizeBytes int64  `json:"sizeBytes"`
	MIMEType  string `json:"mimeType"`
	URL       string `json:"url,omitempty"`
	ExpiresAt string `json:"expiresAt,omitempty"`
}

func (i icon) valid() bool {
	digest, err := hex.DecodeString(i.SHA256)
	return err == nil && len(digest) == sha256.Size && strings.ToLower(i.SHA256) == i.SHA256 &&
		i.SizeBytes > 0 && i.SizeBytes <= maxIconBytes && allowedIconType(i.MIMEType)
}

func allowedIconType(mimeType string) bool {
	switch mimeType {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
		return true
	default:
		return false
	}
}

func (m *market) withIcon(p plugin, deadline time.Time) plugin {
	if len(p.AuthorizedGroups) > 0 {
		p.AuthorizedGroups = nil
		p.CurrentRelease.Icon = nil
		return p
	}
	if p.CurrentRelease.Icon == nil {
		return p
	}
	asset := *p.CurrentRelease.Icon
	exp := strconv.FormatInt(deadline.Unix(), 10)
	q := url.Values{"kind": {"icon"}, "plugin": {p.ID}, "sha256": {asset.SHA256}, "mime": {asset.MIMEType}, "exp": {exp},
		"sig": {m.signature("icon", p.ID, asset.SHA256, asset.MIMEType, exp)}}
	asset.URL = strings.TrimRight(m.origin, "/") + objectPath + "?" + q.Encode()
	asset.ExpiresAt = deadline.Format(timestamp)
	p.CurrentRelease.Icon = &asset
	return p
}

func (m *market) serveIcon(w http.ResponseWriter, r *http.Request, id, digest, mimeType string) {
	root, err := os.OpenRoot(m.dir)
	if err != nil {
		web.NotFound(w, r)
		return
	}
	defer root.Close()
	// A previously issued icon ticket must stop working if its plugin becomes
	// department-only. Read only the policy fields without scanning other assets.
	if _, err := root.Lstat(id + ".disabled"); !errors.Is(err, os.ErrNotExist) || !publicIcon(root, id, digest) {
		web.NotFound(w, r)
		return
	}
	name := digest + ".icon"
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxIconBytes {
		web.NotFound(w, r)
		return
	}
	file, err := root.Open(name)
	if err != nil {
		web.NotFound(w, r)
		return
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxIconBytes+1))
	if err != nil || int64(len(data)) != info.Size() {
		web.NotFound(w, r)
		return
	}
	hash := sha256.Sum256(data)
	if http.DetectContentType(data) != mimeType || hex.EncodeToString(hash[:]) != digest {
		web.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", mimeType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Write(data)
}

func publicIcon(root *os.Root, id, digest string) bool {
	file, err := root.Open("catalog.json")
	if err != nil {
		return false
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || info.Size() > maxCatalogBytes {
		return false
	}
	type entry struct {
		ID               string   `json:"id"`
		AuthorizedGroups []string `json:"authorizedGroupIds"`
		CurrentRelease   struct {
			Icon *icon `json:"icon"`
		} `json:"currentRelease"`
	}
	var rows []entry
	if json.NewDecoder(io.LimitReader(file, maxCatalogBytes)).Decode(&rows) != nil {
		return false
	}
	return slices.ContainsFunc(rows, func(row entry) bool {
		return row.ID == id && len(row.AuthorizedGroups) == 0 &&
			row.CurrentRelease.Icon != nil && row.CurrentRelease.Icon.SHA256 == digest
	})
}
