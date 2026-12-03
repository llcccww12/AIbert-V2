package projectchat

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/projectchat/sqlc"
	"github.com/jackc/pgx/v5"
)

type invitation struct {
	Token       string    `json:"token,omitempty"`
	GroupID     string    `json:"groupId,omitempty"`
	Name        string    `json:"name,omitempty"`
	InviterName string    `json:"inviterName,omitempty"`
	ExpiresAt   time.Time `json:"expiresAt"`
	Reusable    bool      `json:"reusable"`
}

const inviteCandidatePageSize = 40

func (s *service) inviteCandidates(r *http.Request, user identity.User) (any, error) {
	query := r.URL.Query()
	search := strings.TrimSpace(query.Get("q"))
	if utf8.RuneCountInString(search) > 120 {
		return nil, invalid
	}
	var afterID *string
	if after := query.Get("after"); after != "" {
		if !uuidPattern.MatchString(after) {
			return nil, invalid
		}
		afterID = &after
	}

	ctx := r.Context()
	room, err := roomFor(ctx, s.queries, roomID(r), user.ID, false)
	if err != nil {
		return nil, err
	}
	if room.OwnerID != user.ID {
		return nil, forbidden
	}
	if room.Archived {
		return nil, archived
	}

	var employeeID *string
	if uuidPattern.MatchString(search) {
		employeeID = &search
	}
	rows, err := s.queries.ListInviteCandidates(ctx, sqlc.ListInviteCandidatesParams{
		GroupID: room.ID, Search: search, EmployeeID: employeeID, AfterID: afterID, PageSize: inviteCandidatePageSize + 1,
	})
	if err != nil {
		return nil, err
	}
	var nextCursor string
	if len(rows) > inviteCandidatePageSize {
		rows = rows[:inviteCandidatePageSize]
		nextCursor = rows[len(rows)-1].ID
	}
	type employee struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	employees := make([]employee, 0, len(rows))
	for _, row := range rows {
		employees = append(employees, employee{ID: row.ID, Name: row.Name})
	}
	return map[string]any{"employees": employees, "nextCursor": nextCursor}, nil
}

func (s *service) createInvite(r *http.Request, user identity.User) (any, error) {
	if err := requestActor(r, user); err != nil {
		return nil, err
	}
	var body struct{ OperationId string }
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	if !operationPattern.MatchString(body.OperationId) {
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
	if g.Archived {
		return nil, archived
	}
	token, err := invitationToken()
	if err != nil {
		return nil, err
	}
	row, err := q.CreateInvite(ctx, sqlc.CreateInviteParams{Token: token, GroupID: g.ID, IssuerID: user.ID, OperationID: body.OperationId})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, badInvite
	}
	if err != nil {
		return nil, err
	}
	return invitation{Token: row.Token, ExpiresAt: row.ExpiresAt, Reusable: true}, tx.Commit(ctx)
}

func readInvite(ctx context.Context, q *sqlc.Queries, token string) (invitation, error) {
	if !tokenPattern.MatchString(token) {
		return invitation{}, invalid
	}
	row, err := q.ReadInvite(ctx, token)
	if errors.Is(err, pgx.ErrNoRows) {
		return invitation{}, badInvite
	}
	return invitation{GroupID: row.GroupID, Name: row.Name, InviterName: row.InviterName, ExpiresAt: row.ExpiresAt, Reusable: true}, err
}

func (s *service) previewInvite(r *http.Request, user identity.User) (any, error) {
	var body struct{ Token string }
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	ctx := r.Context()
	tx, err := s.readTx(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	q := s.queries.WithTx(tx)
	invite, err := readInvite(ctx, q, body.Token)
	if err != nil {
		return nil, err
	}
	joined, err := q.HasGroupMember(ctx, sqlc.HasGroupMemberParams{GroupID: invite.GroupID, UserID: user.ID})
	if err != nil {
		return nil, err
	}
	return struct {
		invitation
		Joined bool `json:"joined"`
	}{invite, joined}, nil
}

func (s *service) acceptInvite(r *http.Request, user identity.User) (any, error) {
	var body struct{ Token, OperationId string }
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	if !operationPattern.MatchString(body.OperationId) {
		return nil, invalid
	}
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	q := s.queries.WithTx(tx)
	invite, err := readInvite(ctx, q, body.Token)
	if err != nil {
		return nil, err
	}
	groupID, err := q.LockGroup(ctx, invite.GroupID)
	if err != nil {
		return nil, err
	}
	if _, err = readInvite(ctx, q, body.Token); err != nil {
		return nil, err
	}
	value, err := q.JoinGroup(ctx, sqlc.JoinGroupParams{GroupID: groupID, UserID: user.ID})
	if err != nil {
		return nil, err
	}
	if value > 0 {
		if err = q.BumpGroupRevision(ctx, groupID); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	if value > 0 {
		s.signals.wake("actor:" + user.ID)
		s.signals.wake("conversation:" + groupID)
	}
	return map[string]string{"groupId": groupID}, nil
}

func (s *service) revokeInvite(r *http.Request, user identity.User) (any, error) {
	if err := requestActor(r, user); err != nil {
		return nil, err
	}
	var body struct{ Token, OperationId string }
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	if !operationPattern.MatchString(body.OperationId) || !tokenPattern.MatchString(body.Token) {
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
	revoked, err := q.RevokeInvite(ctx, sqlc.RevokeInviteParams{Token: body.Token, GroupID: g.ID})
	if err != nil {
		return nil, err
	}
	if revoked != 1 {
		return nil, badInvite
	}
	return map[string]bool{"revoked": true}, tx.Commit(ctx)
}
