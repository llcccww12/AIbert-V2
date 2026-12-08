package projectchat

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/projectchat/sqlc"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type signals struct {
	mu        sync.Mutex
	listeners map[string]map[chan string]struct{}
}

func newSignals() *signals { return &signals{listeners: map[string]map[chan string]struct{}{}} }
func (s *signals) subscribe(scope string, stream chan string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.listeners[scope] == nil {
		s.listeners[scope] = map[chan string]struct{}{}
	}
	s.listeners[scope][stream] = struct{}{}
}
func (s *signals) unsubscribe(scope string, stream chan string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.listeners[scope], stream)
	if len(s.listeners[scope]) == 0 {
		delete(s.listeners, scope)
	}
}
func (s *signals) wake(scope string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for stream := range s.listeners[scope] {
		select {
		case stream <- scope:
		default:
		}
	}
}

type change struct {
	Type     string `json:"type"`
	EntityID string `json:"entityId"`
	Data     any    `json:"data,omitempty"`
}

type changeBatch struct {
	Type    string   `json:"type,omitempty"`
	Scope   string   `json:"scope,omitempty"`
	Cursor  string   `json:"cursor"`
	Changes []change `json:"changes"`
	HasMore bool     `json:"hasMore"`
}

var cursorAhead = apiError{http.StatusConflict, "CURSOR_AHEAD"}
var resetRequired = apiError{http.StatusConflict, "RESET_REQUIRED"}

func (s *service) roomChanges(ctx context.Context, id, userID string, after int64, n int) (changeBatch, error) {
	tx, err := s.readTx(ctx)
	if err != nil {
		return changeBatch{}, err
	}
	defer tx.Rollback(ctx)
	q := s.queries.WithTx(tx)
	g, err := roomFor(ctx, q, id, userID, false)
	if err != nil {
		return changeBatch{}, err
	}
	if after > g.Sequence {
		return changeBatch{}, cursorAhead
	}
	batch := changeBatch{Type: "changes", Scope: "conversation:" + id, Cursor: g.Head, Changes: []change{}}
	if after == g.Sequence {
		return batch, nil
	}
	rows, err := q.ListMessageChanges(ctx, sqlc.ListMessageChangesParams{GroupID: g.ID, AfterSeq: after, PageSize: int32(n + 1)})
	if err != nil {
		return changeBatch{}, err
	}
	if len(rows) > n {
		batch.HasMore = true
		rows = rows[:n]
		batch.Cursor = strconv.FormatInt(rows[n-1].ProjectChatMessage.Seq, 10)
	}
	for _, row := range rows {
		m, err := messageFromRow(row.ProjectChatMessage, row.ReplyCount)
		if err != nil {
			return changeBatch{}, err
		}
		batch.Changes = append(batch.Changes, change{Type: "message.created", EntityID: m.ID, Data: struct {
			Message message `json:"message"`
		}{Message: m}})
	}
	// Gaps in the sequence are metadata changes, e.g. joins and renames.
	end, _ := strconv.ParseInt(batch.Cursor, 10, 64)
	if end-after > int64(len(rows)) {
		updated := change{Type: "conversation.updated", EntityID: g.ID}
		if g.DissolvedAt != nil && end == g.Sequence {
			updated.Data = map[string]any{"dissolvedAt": g.DissolvedAt}
		}
		batch.Changes = append(batch.Changes, updated)
	}
	return batch, nil
}

func (s *service) changes(r *http.Request, user identity.User) (any, error) {
	query := r.URL.Query()
	scope, ok := strings.CutPrefix(query.Get("scope"), "conversation:")
	if !ok || !uuidPattern.MatchString(scope) {
		return nil, invalid
	}
	after, err := seqValue(query.Get("after"))
	if err != nil || after == nil {
		return nil, invalid
	}
	n, err := limit(r)
	if err != nil {
		return nil, err
	}
	return s.roomChanges(r.Context(), scope, user.ID, *after, n)
}

type clientFrame struct {
	Type  string `json:"type"`
	Scope string `json:"scope"`
	After string `json:"after"`
}

func (s *service) roomHeads(ctx context.Context, userID string, roomIDs []string) (map[string]int64, error) {
	rows, err := s.queries.ListGroupHeads(ctx, sqlc.ListGroupHeadsParams{UserID: userID, GroupIds: roomIDs})
	if err != nil {
		return nil, err
	}
	heads := make(map[string]int64, len(rows))
	for _, row := range rows {
		heads[row.GroupID] = row.Head
	}
	return heads, nil
}

func (s *service) socket(w http.ResponseWriter, r *http.Request) {
	user, ok := identity.UserFromContext(r.Context())
	cred, valid := identity.CredentialFromContext(r.Context())
	if !ok || !valid || s.validCredential == nil {
		reply(w, http.StatusUnauthorized, map[string]any{"error": map[string]string{"code": "AUTH_REQUIRED"}})
		return
	}
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(2048)
	ctx, cancel := context.WithDeadline(r.Context(), cred.ExpiresAt)
	defer cancel()
	handshake, stop := context.WithTimeout(ctx, 5*time.Second)
	var first clientFrame
	err = wsjson.Read(handshake, conn, &first)
	stop()
	if err != nil || first.Type != "auth" {
		return
	}
	send := func(v any) error {
		writeCtx, done := context.WithTimeout(ctx, 5*time.Second)
		defer done()
		return wsjson.Write(writeCtx, conn, v)
	}
	if send(map[string]string{"type": "ready"}) != nil {
		return
	}
	frames := make(chan clientFrame)
	go func() {
		defer close(frames)
		for {
			var frame clientFrame
			if wsjson.Read(ctx, conn, &frame) != nil {
				return
			}
			select {
			case frames <- frame:
			case <-ctx.Done():
				return
			}
		}
	}()
	updates := make(chan string, 16)
	watched := map[string]int64{}
	defer func() {
		for key := range watched {
			s.signals.unsubscribe(key, updates)
		}
	}()
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	actorScope := "actor:" + user.ID
	var digest string
	validate := func() bool {
		verifyCtx, done := context.WithTimeout(ctx, 5*time.Second)
		defer done()
		alive, err := s.validCredential(verifyCtx, cred)
		return alive && err == nil
	}
	reportRoomError := func(scope string, e apiError) error {
		return send(map[string]any{"type": "scope_error", "scope": scope, "error": map[string]string{"code": e.code}})
	}
	flush := func(scope string) error {
		after, ok := watched[scope]
		if !ok {
			return nil
		}
		if scope == actorScope {
			next, err := s.queries.ActorMembershipDigest(ctx, user.ID)
			if err != nil {
				return err
			}
			if digest != "" && next != digest {
				if after == math.MaxInt64 {
					after = 0
				}
				after++
				watched[scope] = after
				if err := send(changeBatch{Type: "changes", Scope: scope, Cursor: strconv.FormatInt(after, 10), Changes: []change{}}); err != nil {
					return err
				}
			}
			digest = next
			return nil
		}
		id := strings.TrimPrefix(scope, "conversation:")
		batch, err := s.roomChanges(ctx, id, user.ID, after, 100)
		if err != nil {
			var e apiError
			if !errors.As(err, &e) {
				return err
			}
			s.signals.unsubscribe(scope, updates)
			delete(watched, scope)
			if e == cursorAhead {
				e = resetRequired
			}
			return reportRoomError(scope, e)
		}
		if batch.HasMore {
			s.signals.unsubscribe(scope, updates)
			delete(watched, scope)
			return reportRoomError(scope, resetRequired)
		}
		cursor, _ := strconv.ParseInt(batch.Cursor, 10, 64)
		if cursor == after {
			return nil
		}
		watched[scope] = cursor
		return send(batch)
	}
	for {
		select {
		case <-ctx.Done():
			return
		case frame, ok := <-frames:
			if !ok {
				return
			}
			if frame.Type != "subscribe" {
				continue
			}
			room, conversation := strings.CutPrefix(frame.Scope, "conversation:")
			if frame.Scope != actorScope && (!conversation || !uuidPattern.MatchString(room)) {
				return
			}
			after, err := seqValue(frame.After)
			if err != nil || after == nil || !validate() {
				return
			}
			if _, known := watched[frame.Scope]; !known && len(watched) >= 512 {
				return
			}
			watched[frame.Scope] = *after
			s.signals.subscribe(frame.Scope, updates)
			if flush(frame.Scope) != nil {
				return
			}
		case scope := <-updates:
			if !validate() || flush(scope) != nil {
				return
			}
		case <-ticker.C:
			if !validate() {
				return
			}
			if flush(actorScope) != nil {
				return
			}
			ids := make([]string, 0, len(watched))
			for scope := range watched {
				if id, ok := strings.CutPrefix(scope, "conversation:"); ok {
					ids = append(ids, id)
				}
			}
			if len(ids) == 0 {
				continue
			}
			heads, err := s.roomHeads(ctx, user.ID, ids)
			if err != nil {
				return
			}
			for _, id := range ids {
				scope := "conversation:" + id
				if head, ok := heads[id]; (!ok || head != watched[scope]) && flush(scope) != nil {
					return
				}
			}
		}
	}
}
