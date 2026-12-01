package session

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"regexp"

	"aibertai.local/backend/internal/audit"
	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/resource"
	"aibertai.local/backend/internal/rootgroup"
	"aibertai.local/backend/internal/session/sqlc"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

func (s *Service) sharedTaskAccess(w http.ResponseWriter, r *http.Request) {
	user, err := agentUser(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	id := chi.URLParam(r, "id")
	memberID := r.URL.Query().Get("member_id")
	if memberID == "" {
		memberID = user.ID
	}
	if !validUUID(id) || !validUUID(memberID) {
		resource.Fail(r.Context(), w, invalidSession("会话或成员 ID 无效"))
		return
	}
	var db sqlc.DBTX = s.pool
	if r.Method == http.MethodPost {
		principal, _ := identity.PrincipalFromContext(r.Context())
		if principal.Purpose != "user" || principal.ClientID != "monkeyai-desktop" {
			resource.Fail(r.Context(), w, sessionFailure(http.StatusForbidden, "permission_denied", "共享任务只能由桌面宿主的交互式授权核验"))
			return
		}
		if s.hosts == nil {
			resource.Fail(r.Context(), w, sessionFailure(http.StatusServiceUnavailable, "authorization_state_unavailable", "宿主认证暂不可用"))
			return
		}
		machine, err := reportingMachine(r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		tx, err := s.begin(r.Context())
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		defer rollback(r.Context(), tx)
		verified, err := s.hosts.AuthenticateSharedTaskHost(r.Context(), tx, principal, machine)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		row, err := readSession(r.Context(), tx, id, false)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			resource.Fail(r.Context(), w, err)
			return
		}
		if !verified || err != nil || row.OwnerUserID != user.ID || row.DeviceID == nil || *row.DeviceID != machine {
			w.Header().Set("Cache-Control", "no-store")
			resource.JSON(r.Context(), w, http.StatusOK, resource.Object{"allowed": false})
			return
		}
		db = tx
	}
	access, err := sqlc.New(db).SharedTaskAccess(r.Context(), sqlc.SharedTaskAccessParams{
		RootGroupID: rootgroup.ID, UserID: memberID, SessionID: id, CallerID: user.ID,
	})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	resource.JSON(r.Context(), w, http.StatusOK, resource.Object{
		"allowed": err == nil && (memberID == access.OwnerID || access.SameGroup || access.ExplicitlyGranted),
	})
}

func (s *Service) readSharedTaskGrants(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if !validUUID(id) {
		resource.Fail(r.Context(), w, invalidSession("会话 ID 无效"))
		return
	}
	row, err := readSession(r.Context(), s.pool, id, false)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && (row.PurgedAt != nil || row.DeletedAt != nil || row.ClientDeletedAt != nil) {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	list, err := sqlc.New(s.pool).ListSharedTaskGrants(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	items := make([]resource.Object, 0, len(list))
	for _, item := range list {
		items = append(items, resource.Object{"user_id": item.UserID, "name": item.Name, "created_at": item.CreatedAt})
	}
	w.Header().Set("Cache-Control", "no-store")
	resource.JSON(r.Context(), w, http.StatusOK, resource.Object{
		"items": items, "shareable": row.HostVerified && !row.Placeholder,
	})
}

func (s *Service) changeSharedTaskGrant(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	operator, err := agentUser(r)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	id, memberID := chi.URLParam(r, "id"), chi.URLParam(r, "memberID")
	if !validUUID(id) || !validUUID(memberID) {
		resource.Fail(ctx, w, invalidSession("会话或成员 ID 无效"))
		return
	}
	tx, err := s.begin(ctx)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	defer rollback(ctx, tx)
	row, err := readSession(ctx, tx, id, true)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && (row.PurgedAt != nil || row.DeletedAt != nil || row.ClientDeletedAt != nil) {
		resource.Fail(ctx, w, resource.NotFound)
		return
	}
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	q := sqlc.New(tx)
	var action string
	var changed int64
	if r.Method == http.MethodDelete {
		action = "session.shared_task.revoke"
		changed, err = q.RevokeSharedTask(ctx, sqlc.RevokeSharedTaskParams{SessionID: id, UserID: memberID})
	} else {
		if row.OwnerUserID == memberID {
			resource.Fail(ctx, w, invalidSession("会话发起人已有权限"))
			return
		}
		_, err = q.SharedTaskAccess(ctx, sqlc.SharedTaskAccessParams{
			RootGroupID: rootgroup.ID, UserID: memberID, SessionID: id, CallerID: row.OwnerUserID,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			resource.Fail(ctx, w, sessionFailure(http.StatusConflict, "shared_task_unavailable", "会话或成员无法接受共享授权"))
			return
		}
		if err == nil {
			action = "session.shared_task.grant"
			changed, err = q.GrantSharedTask(ctx, sqlc.GrantSharedTaskParams{SessionID: id, UserID: memberID, AdminID: operator.ID})
		}
	}
	if err == nil && changed > 0 {
		err = audit.Write(ctx, tx, audit.Event{
			ActorID: operator.ID, Action: action, Category: "security", TargetType: "session", TargetID: id,
			Params: map[string]any{"member_id": memberID},
		})
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

var relayTaskID = regexp.MustCompile("^[a-zA-Z0-9_-]{1,128}$")

func (s *Service) AuthorizeRelaySharedTask(ctx context.Context, localID, owner, device, guest string) (bool, error) {
	if !relayTaskID.MatchString(localID) || !validUUID(owner) || !validUUID(device) || !validUUID(guest) {
		return false, nil
	}
	id := localID
	if !validUUID(id) {
		digest := sha256.Sum256([]byte("aibert-task\x00" + device + "\x00" + localID))
		digest[6] = digest[6]&0x0f | 0x80
		digest[8] = digest[8]&0x3f | 0x80
		h := hex.EncodeToString(digest[:16])
		id = h[:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
	}
	row, err := readSession(ctx, s.pool, id, false)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if row.DeviceID == nil || *row.DeviceID != device || row.OwnerUserID != owner {
		return false, nil
	}
	access, err := sqlc.New(s.pool).SharedTaskAccess(ctx, sqlc.SharedTaskAccessParams{
		RootGroupID: rootgroup.ID, UserID: guest, SessionID: id, CallerID: owner,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return err == nil && (access.OwnerID == guest || access.SameGroup || access.ExplicitlyGranted), err
}
