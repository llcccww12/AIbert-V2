package videogen

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/netip"
	"net/url"
	"strings"

	"aibertai.local/backend/internal/resource"
	"aibertai.local/backend/internal/videogen/sqlc"
	"github.com/jackc/pgx/v5"
)

func (s *Service) WithPublicURL(base string) *Service {
	s.publicURL = ""
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return s
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if ip, err := netip.ParseAddr(host); err == nil {
		if !externalIP(ip) {
			return s
		}
	} else if !strings.Contains(host, ".") || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") {
		return s
	}
	s.publicURL = strings.TrimRight(u.String(), "/")
	return s
}

func videoDownloadTokenHash(token string) string {
	digest := sha256.Sum256([]byte(token))
	return hex.EncodeToString(digest[:])
}

func (s *Service) OpenReferenceVideo(ctx context.Context, token string) (io.ReadCloser, int64, error) {
	if len(token) < 20 || len(token) > 128 {
		return nil, 0, resource.NotFound
	}
	hash := videoDownloadTokenHash(token)
	row, err := sqlc.New(s.pool).VideoInputDownload(ctx, &hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, 0, resource.NotFound
	}
	if err != nil {
		return nil, 0, err
	}
	body, err := s.storage.Get(ctx, row.ObjectKey)
	return body, row.ByteSize, err
}
