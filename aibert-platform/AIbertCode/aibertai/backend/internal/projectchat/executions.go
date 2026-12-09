package projectchat

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/projectchat/sqlc"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

var staleExecutor = apiError{http.StatusConflict, "STALE_EXECUTOR"}

type executionView struct {
	ID             string    `json:"id"`
	GroupID        string    `json:"conversation_id"`
	SourceID       string    `json:"source_message_id"`
	BotID          string    `json:"bot_id"`
	RequesterID    string    `json:"requester_id"`
	ContextSeq     string    `json:"context_seq"`
	Epoch          int       `json:"epoch"`
	Status         string    `json:"status"`
	AccessMode     string    `json:"access_mode"`
	AccessRevision int32     `json:"access_revision"`
	FailureCode    string    `json:"failure_code,omitempty"`
	FailureReason  string    `json:"failure_reason,omitempty"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
}

func executionFromRow(e sqlc.ProjectChatExecution, expired bool) executionView {
	value := executionView{ID: e.ID, GroupID: e.GroupID, SourceID: e.SourceMessageID, BotID: e.BotID,
		RequesterID: e.RequesterID, ContextSeq: strconv.FormatInt(e.ContextSeq, 10), Epoch: 1,
		Status: e.Status, AccessMode: "chat", AccessRevision: e.AccessRevision, CreatedAt: e.CreatedAt, UpdatedAt: e.UpdatedAt}
	if e.ClaimOperation == nil {
		value.Epoch = 0
	}
	if expired && (e.Status == "queued" || e.Status == "running") {
		value.Status, value.FailureCode, value.UpdatedAt = "failed", "RUNTIME_TIMEOUT", e.Deadline
		if e.Status == "queued" {
			value.FailureReason = "unclaimed_timeout"
		}
	} else if e.Status == "failed" {
		value.FailureCode = "RUNTIME_ERROR"
	}
	return value
}

func (s *service) setBotAccess(r *http.Request, user identity.User) (any, error) {
	if err := requestActor(r, user); err != nil {
		return nil, err
	}
	var body struct {
		ActorId, Access, OperationId string
		ExpectedRevision             int32
	}
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	if !uuidPattern.MatchString(body.ActorId) || !operationPattern.MatchString(body.OperationId) || body.ExpectedRevision < 1 ||
		(body.Access != "none" && body.Access != "chat") {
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
	if g.Archived {
		return nil, archived
	}
	owned, err := q.IsActorOwner(ctx, sqlc.IsActorOwnerParams{ID: body.ActorId, OwnerID: user.ID})
	if err != nil {
		return nil, err
	}
	if !owned {
		return nil, forbidden
	}
	updated, err := q.SetBotAccess(ctx, sqlc.SetBotAccessParams{GroupID: g.ID, BotID: body.ActorId, Access: body.Access, Revision: body.ExpectedRevision})
	if err != nil {
		return nil, err
	}
	if updated == 0 {
		return nil, conflict
	}
	if err := q.CancelGroupExecutions(ctx, sqlc.CancelGroupExecutionsParams{GroupID: g.ID, BotID: &body.ActorId}); err != nil {
		return nil, err
	}
	return map[string]bool{"ok": true}, s.commitRoomChange(ctx, tx, q, g.ID, g.Sequence+1)
}

func (s *service) executionAvailability(r *http.Request, user identity.User) (any, error) {
	if err := requestActor(r, user); err != nil {
		return nil, err
	}
	var body struct{ BotIds []string }
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	if len(body.BotIds) < 1 || len(body.BotIds) > 128 {
		return nil, invalid
	}
	for _, id := range body.BotIds {
		if !uuidPattern.MatchString(id) {
			return nil, invalid
		}
	}
	rows, err := s.queries.ExecutionAvailability(r.Context(), sqlc.ExecutionAvailabilityParams{OwnerID: user.ID, BotIds: body.BotIds})
	if err != nil {
		return nil, err
	}
	type item struct {
		ID      string `json:"botId"`
		Enabled bool   `json:"enabled"`
		Pending bool   `json:"pending"`
	}
	owned := make(map[string]bool, len(rows))
	for _, row := range rows {
		owned[row.ID] = row.Pending
	}
	items := make([]item, 0, len(body.BotIds))
	for _, id := range body.BotIds {
		pending, enabled := owned[strings.ToLower(id)]
		items = append(items, item{ID: id, Enabled: enabled, Pending: pending})
	}
	return map[string]any{"items": items}, nil
}

func (s *service) claimExecution(r *http.Request, user identity.User) (any, error) {
	botID := r.Header.Get("X-Chat-Actor")
	var body struct {
		OperationId, ExecutorId string
		AccessPolicyVersion     int
		ExecutionId             *string
	}
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	if !uuidPattern.MatchString(botID) || !operationPattern.MatchString(body.OperationId) || !operationPattern.MatchString(body.ExecutorId) ||
		body.AccessPolicyVersion != 1 || (body.ExecutionId != nil && !uuidPattern.MatchString(*body.ExecutionId)) {
		return nil, invalid
	}
	ctx := r.Context()
	owned, err := s.queries.IsActorOwner(ctx, sqlc.IsActorOwnerParams{ID: botID, OwnerID: user.ID})
	if err != nil {
		return nil, err
	}
	if !owned {
		return nil, forbidden
	}
	empty := map[string]any{"execution": nil}
	found, err := s.queries.FindExecutionToClaim(ctx, sqlc.FindExecutionToClaimParams{
		BotID: botID, OwnerID: user.ID, OperationID: body.OperationId, ExecutionID: body.ExecutionId,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return empty, nil
	}
	if err != nil {
		return nil, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	q := s.queries.WithTx(tx)
	candidate := found.ProjectChatExecution
	g, err := roomFor(ctx, q, candidate.GroupID, user.ID, true)
	if errors.Is(err, notFound) {
		return empty, nil
	}
	if err != nil {
		return nil, err
	}
	row, err := q.GetExecution(ctx, sqlc.GetExecutionParams{GroupID: g.ID, ID: candidate.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		return empty, nil
	}
	if err != nil {
		return nil, err
	}
	principal, _ := identity.PrincipalFromContext(ctx)
	e := row.ProjectChatExecution
	if !row.Authorized || row.Expired || row.OwnerID != user.ID ||
		(body.ExecutionId != nil && !strings.EqualFold(e.ID, *body.ExecutionId)) {
		return empty, nil
	}
	if e.Status == "running" && sameValue(e.ClaimOperation, body.OperationId) &&
		sameValue(e.ExecutorID, body.ExecutorId) && sameValue(e.ExecutorGrantID, principal.GrantID) {
		return map[string]any{"execution": executionFromRow(e, false)}, nil
	}
	e, err = q.ClaimExecution(ctx, sqlc.ClaimExecutionParams{ID: e.ID, OwnerID: user.ID,
		OperationID: &body.OperationId, ExecutorID: &body.ExecutorId, GrantID: &principal.GrantID})
	if errors.Is(err, pgx.ErrNoRows) {
		return empty, nil
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{"execution": executionFromRow(e, false)}, s.commitRoomChange(ctx, tx, q, g.ID, g.Sequence+1)
}

func sameValue(value *string, expected string) bool { return value != nil && *value == expected }

func (s *service) executions(failuresOnly bool) func(*http.Request, identity.User) (any, error) {
	return func(r *http.Request, user identity.User) (any, error) {
		ids := []string{}
		if raw := r.URL.Query().Get("sourceIds"); raw != "" {
			ids = strings.Split(raw, ",")
			if len(ids) > 100 {
				return nil, invalid
			}
			for _, id := range ids {
				if !uuidPattern.MatchString(id) {
					return nil, invalid
				}
			}
		}
		ctx := r.Context()
		tx, err := s.readTx(ctx)
		if err != nil {
			return nil, err
		}
		defer tx.Rollback(ctx)
		q := s.queries.WithTx(tx)
		if _, err := roomFor(ctx, q, roomID(r), user.ID, false); err != nil {
			return nil, err
		}
		rows, err := q.ListExecutions(ctx, sqlc.ListExecutionsParams{GroupID: roomID(r), FailuresOnly: failuresOnly, SourceIds: ids})
		if err != nil {
			return nil, err
		}
		out := make([]executionView, 0, len(rows))
		for _, row := range rows {
			out = append(out, executionFromRow(row.ProjectChatExecution, row.Expired))
		}
		return out, nil
	}
}

func (s *service) executionAction(control bool) func(*http.Request, identity.User) (any, error) {
	return func(r *http.Request, user identity.User) (any, error) {
		id := chi.URLParam(r, "execution")
		var body struct {
			Action, OperationId, ExecutorId string
			Epoch                           int
			Content                         []contentBlock
		}
		if err := decode(r, &body); err != nil {
			return nil, err
		}
		if !uuidPattern.MatchString(id) || !operationPattern.MatchString(body.OperationId) {
			return nil, invalid
		}
		status := "cancelled"
		if control {
			if err := requestActor(r, user); err != nil {
				return nil, err
			}
			if body.Action != "stop" {
				return nil, invalid
			}
			if epoch := r.URL.Query().Get("runEpoch"); epoch != "" && epoch != "1" {
				return nil, staleExecutor
			}
		} else {
			if body.Epoch != 1 || !operationPattern.MatchString(body.ExecutorId) {
				return nil, staleExecutor
			}
			switch body.Action {
			case "heartbeat", "cancel":
			case "complete":
				status = "completed"
			case "fail":
				status = "failed"
			default:
				return nil, invalid
			}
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
		row, err := q.GetExecution(ctx, sqlc.GetExecutionParams{GroupID: g.ID, ID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, staleExecutor
		}
		if err != nil {
			return nil, err
		}
		e := row.ProjectChatExecution
		ok := map[string]bool{"ok": true}
		if control {
			if user.ID != row.OwnerID {
				return nil, forbidden
			}
			if e.Status != "queued" && e.Status != "running" {
				return ok, nil
			}
		} else {
			principal, _ := identity.PrincipalFromContext(ctx)
			if r.Header.Get("X-Chat-Actor") != e.BotID || row.OwnerID != user.ID {
				return nil, forbidden
			}
			if !sameValue(e.ExecutorID, body.ExecutorId) || !sameValue(e.ExecutorGrantID, principal.GrantID) {
				return nil, staleExecutor
			}
			if e.Status == status && sameValue(e.TerminalOperation, body.OperationId) && body.Action != "heartbeat" {
				return ok, nil
			}
			if e.Status != "running" || row.Expired || !row.Authorized {
				return nil, staleExecutor
			}
			if body.Action == "heartbeat" {
				n, err := q.RenewExecution(ctx, e.ID)
				if err != nil {
					return nil, err
				}
				if n == 0 {
					return nil, staleExecutor
				}
				return ok, tx.Commit(ctx)
			}
		}
		if status == "completed" && len(body.Content) > 0 {
			if err := saveExecutionReply(ctx, q, row, g.Sequence+1, body.Content); err != nil {
				return nil, err
			}
		}
		if err := q.SettleExecution(ctx, sqlc.SettleExecutionParams{ID: e.ID, Status: status, TerminalOperation: &body.OperationId}); err != nil {
			return nil, err
		}
		return ok, s.commitRoomChange(ctx, tx, q, g.ID, g.Sequence+1)
	}
}

func saveExecutionReply(ctx context.Context, q *sqlc.Queries, row sqlc.GetExecutionRow, sequence int64, input []contentBlock) error {
	e := row.ProjectChatExecution
	if len(input) > 16 {
		return invalid
	}
	source, err := messageByID(ctx, q, e.GroupID, e.SourceMessageID)
	if err != nil {
		return err
	}
	blocks := make([]contentBlock, 0, len(input))
	words := 0
	for _, block := range input {
		switch {
		case block.Type == "text":
			words += utf8.RuneCountInString(block.Text)
			blocks = append(blocks, contentBlock{Type: "text", Text: block.Text})
		case block.Type == "card" && block.Namespace == "aibert.quote":
			quote, err := quoteBlock(ctx, q, e.GroupID, block)
			if err != nil {
				return err
			}
			blocks = append(blocks, quote)
		case block.Type == "card" && block.Namespace == "aibert.work-record":
			// The desktop's process locator contains private local task and device identifiers.
		default:
			return invalid
		}
	}
	if words < 1 || words > 16000 {
		return invalid
	}
	raw, err := json.Marshal(blocks)
	if err != nil {
		return err
	}
	_, err = q.CreateMessage(ctx, sqlc.CreateMessageParams{GroupID: e.GroupID, AuthorID: row.OwnerID, BotAuthorID: &e.BotID,
		AuthorName: row.BotName, OperationID: "~execution:" + e.ID, Seq: sequence, Content: raw, Mentions: []string{}, ThreadRootID: source.ThreadRootID})
	return err
}
