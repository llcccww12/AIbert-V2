package pluginmarket

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/rootgroup"
	"aibertai.local/backend/internal/web"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

var groupID = regexp.MustCompile(`^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)
var invalidGroups = errors.New("invalid plugin authorization groups")

type groupQuery interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

// A department grant includes its active descendants, as for enterprise skills.
func (m *market) visibleCatalog(r *http.Request) ([]plugin, string, error) {
	items, revision, err := m.catalog()
	if err != nil || !slices.ContainsFunc(items, func(p plugin) bool { return p.Enabled && len(p.AuthorizedGroups) > 0 }) {
		return items, revision, err
	}
	ids, err := m.memberGroups(r)
	if err != nil {
		return nil, "", err
	}
	allowed := make(map[string]bool, len(ids))
	for _, id := range ids {
		allowed[id] = true
	}
	items = slices.DeleteFunc(items, func(p plugin) bool {
		return len(p.AuthorizedGroups) != 0 && !slices.ContainsFunc(p.AuthorizedGroups, func(id string) bool {
			return allowed[id]
		})
	})
	// Revocation invalidates cursors previously issued to this membership.
	slices.Sort(ids)
	key := sha256.Sum256([]byte(revision + "\x00" + strings.Join(ids, "\x00")))
	return items, hex.EncodeToString(key[:]), nil
}

func (m *market) memberGroups(r *http.Request) ([]string, error) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok || m.groups == nil {
		return nil, errors.New("plugin access context unavailable")
	}
	rows, err := m.groups.Query(r.Context(), `
		WITH RECURSIVE member_groups AS (
			SELECT g.id, g.parent_id FROM group_users gu JOIN groups g ON g.id = gu.group_id
			WHERE gu.user_id = $1 AND gu.removed_at IS NULL AND g.deleted_at IS NULL
			UNION
			SELECT g.id, g.parent_id FROM groups g JOIN member_groups mg ON mg.parent_id = g.id
			WHERE g.deleted_at IS NULL
		)
		SELECT id::text FROM member_groups`, user.ID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

type authorizationInput struct {
	GroupIDs []string `json:"groupIds"`
}

func (m *market) verifiedGroups(ctx context.Context, input authorizationInput) ([]string, error) {
	ids := input.GroupIDs
	if len(ids) == 0 || len(ids) > 100 {
		return nil, invalidGroups
	}
	for _, id := range ids {
		if !groupID.MatchString(id) {
			return nil, invalidGroups
		}
	}
	slices.Sort(ids)
	ids = slices.Compact(ids)
	if slices.Contains(ids, rootgroup.ID) {
		if len(ids) != 1 {
			return nil, invalidGroups
		}
		return nil, nil
	}
	if m.groups == nil {
		return nil, errors.New("department directory unavailable")
	}
	var count int
	err := m.groups.QueryRow(ctx, `SELECT count(*) FROM groups WHERE deleted_at IS NULL AND id = ANY($1::uuid[])`, ids).Scan(&count)
	if err == nil && count != len(ids) {
		return nil, invalidGroups
	}
	return ids, err
}

func (m *market) authorization(w http.ResponseWriter, r *http.Request, input authorizationInput) ([]string, bool) {
	ids, err := m.verifiedGroups(r.Context(), input)
	if errors.Is(err, invalidGroups) {
		marketError(w, r, http.StatusBadRequest, "INVALID_PLUGIN_AUTHORIZATION")
	} else if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
	}
	return ids, err == nil
}

func (m *market) adminAuthorization(w http.ResponseWriter, r *http.Request) {
	if !sameMarketOrigin(r.Header.Get("Origin"), m.origin) {
		marketError(w, r, http.StatusForbidden, "INVALID_ORIGIN")
		return
	}
	var input authorizationInput
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&input) != nil {
		marketError(w, r, http.StatusBadRequest, "INVALID_PLUGIN_AUTHORIZATION")
		return
	}
	ids, ok := m.authorization(w, r, input)
	if !ok {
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
	items, _, err := m.catalog()
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	index := slices.IndexFunc(items, func(p plugin) bool { return p.ID == chi.URLParam(r, "id") })
	if index < 0 {
		web.NotFound(w, r)
		return
	}
	items[index].AuthorizedGroups = ids
	stage, err := os.CreateTemp(m.dir, ".authorization-")
	if err == nil {
		name := filepath.Base(stage.Name())
		defer root.Remove(name)
		err = stage.Close()
		if err == nil {
			err = writeCatalog(root, name, items)
		}
	}
	if err != nil {
		marketError(w, r, http.StatusServiceUnavailable, "PLUGIN_CATALOG_UNAVAILABLE")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
