package projectchat

import (
	"errors"
	"net/http"
	"time"

	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/projectchat/sqlc"
	"github.com/jackc/pgx/v5"
)

func (s *service) transferOwnership(r *http.Request, user identity.User) (any, error) {
	if err := requestActor(r, user); err != nil {
		return nil, err
	}
	var body struct {
		ActorID, OperationID string
		ExpectedRevision     int
	}
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	if !uuidPattern.MatchString(body.ActorID) || !operationPattern.MatchString(body.OperationID) || body.ExpectedRevision < 1 {
		return nil, invalid
	}
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	q := s.queries.WithTx(tx)
	g, err := roomFor(ctx, q, roomID(r), user.ID, true)
	if err != nil {
		return nil, err
	}
	if g.OwnerID != user.ID {
		return nil, forbidden
	}
	if g.DissolvedAt != nil {
		return nil, dissolved
	}
	if g.Archived {
		return nil, archived
	}
	if g.Revision != body.ExpectedRevision {
		return nil, conflict
	}
	recipient, err := q.FindOwnershipRecipient(ctx, sqlc.FindOwnershipRecipientParams{GroupID: g.ID, UserID: body.ActorID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apiError{http.StatusBadRequest, "MEMBER_UNAVAILABLE"}
	}
	if err != nil {
		return nil, err
	}
	if err := q.TransferMemberOwnership(ctx, sqlc.TransferMemberOwnershipParams{GroupID: g.ID, RecipientID: recipient}); err != nil {
		return nil, err
	}
	if err := q.TransferGroupOwnership(ctx, sqlc.TransferGroupOwnershipParams{ID: g.ID, OwnerID: recipient}); err != nil {
		return nil, err
	}
	if err := q.RevokeGroupInvites(ctx, g.ID); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.signals.wake("conversation:" + g.ID)
	return map[string]bool{"ok": true}, nil
}

type dissolution struct {
	Revision    int        `json:"revision"`
	DissolvedAt *time.Time `json:"dissolvedAt"`
	DissolvedBy string     `json:"dissolvedBy"`
}

func (s *service) dissolveGroup(r *http.Request, user identity.User) (any, error) {
	if err := requestActor(r, user); err != nil {
		return nil, err
	}
	var body struct {
		OperationID      string
		ExpectedRevision int
	}
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	if !operationPattern.MatchString(body.OperationID) || body.ExpectedRevision < 1 {
		return nil, invalid
	}
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	q := s.queries.WithTx(tx)
	g, err := roomFor(ctx, q, roomID(r), user.ID, true)
	if err != nil {
		return nil, err
	}
	if g.OwnerID != user.ID {
		return nil, forbidden
	}
	if g.DissolvedAt != nil {
		return dissolution{g.Revision, g.DissolvedAt, g.OwnerID}, nil
	}
	if g.Revision != body.ExpectedRevision {
		return nil, conflict
	}
	result, err := q.DissolveGroup(ctx, g.ID)
	if err != nil {
		return nil, err
	}
	if err := q.CancelGroupExecutions(ctx, sqlc.CancelGroupExecutionsParams{GroupID: g.ID}); err != nil {
		return nil, err
	}
	if err := q.RevokeGroupInvites(ctx, g.ID); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.signals.wake("conversation:" + g.ID)
	return dissolution{int(result.Revision), result.DissolvedAt, g.OwnerID}, nil
}
