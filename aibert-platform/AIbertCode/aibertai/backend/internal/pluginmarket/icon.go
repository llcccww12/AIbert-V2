package pluginmarket

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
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
	// The signed ticket identifies the asset. Check revocation without reading the
	// full catalog for every image fetched by the client.
	if _, err := root.Lstat(id + ".disabled"); !errors.Is(err, os.ErrNotExist) {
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
