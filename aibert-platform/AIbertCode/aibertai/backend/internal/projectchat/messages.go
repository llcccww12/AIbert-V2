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

type contentBlock struct {
	Type           string         `json:"type"`
	Text           string         `json:"text,omitempty"`
	MediaID        string         `json:"mediaId,omitempty"`
	Caption        string         `json:"caption,omitempty"`
	Namespace      string         `json:"namespace,omitempty"`
	SchemaRevision int            `json:"schemaRevision,omitempty"`
	Fallback       string         `json:"fallback,omitempty"`
	Data           map[string]any `json:"data,omitempty"`
}
type message struct {
	ID           string         `json:"id"`
	Sequence     string         `json:"seq"`
	AuthorID     string         `json:"authorId"`
	Author       messageAuthor  `json:"author"`
	Content      []contentBlock `json:"content"`
	Mentions     []string       `json:"mentions"`
	Origin       string         `json:"origin"`
	CreatedAt    time.Time      `json:"createdAt"`
	Deleted      bool           `json:"deleted"`
	ThreadRootID *string        `json:"threadRootId"`
	ReplyCount   int            `json:"replyCount"`
}
type messageAuthor struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
}

var messageNotFound = apiError{http.StatusNotFound, "MESSAGE_NOT_FOUND"}

func messageFromRow(row sqlc.ProjectChatMessage, replyCount int64) (message, error) {
	value := message{
		ID: row.ID, Sequence: strconv.FormatInt(row.Seq, 10), AuthorID: row.AuthorID,
		Author: messageAuthor{Kind: "human", Name: row.AuthorName}, Mentions: row.Mentions,
		Origin: "user", CreatedAt: row.CreatedAt, ThreadRootID: row.ThreadRootID, ReplyCount: int(replyCount),
	}
	if row.BotAuthorID != nil {
		value.AuthorID, value.Author.Kind, value.Origin = *row.BotAuthorID, "bot", "bot"
	}
	err := json.Unmarshal(row.Content, &value.Content)
	return value, err
}

func messageByID(ctx context.Context, q *sqlc.Queries, groupID, id string) (message, error) {
	if !uuidPattern.MatchString(id) {
		return message{}, messageNotFound
	}
	row, err := q.GetMessage(ctx, sqlc.GetMessageParams{GroupID: groupID, ID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return message{}, messageNotFound
	}
	if err != nil {
		return message{}, err
	}
	return messageFromRow(row.ProjectChatMessage, row.ReplyCount)
}

func pageMessages(ctx context.Context, q *sqlc.Queries, groupID string, n int, root *string, all bool, after, before *int64, from, until *time.Time) ([]message, error) {
	rows, err := q.ListMessages(ctx, sqlc.ListMessagesParams{
		GroupID: groupID, IncludeAll: all, RootID: root, AfterSeq: after, BeforeSeq: before, FromTime: from, UntilTime: until, PageSize: int32(n),
	})
	if err != nil {
		return nil, err
	}
	out := make([]message, 0, len(rows))
	for _, row := range rows {
		value, err := messageFromRow(row.ProjectChatMessage, row.ReplyCount)
		if err != nil {
			return nil, err
		}
		out = append(out, value)
	}
	return out, nil
}

func seqValue(raw string) (*int64, error) {
	if raw == "" {
		return nil, nil
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n < 0 {
		return nil, invalid
	}
	return &n, nil
}

func (s *service) snapshot(r *http.Request, user identity.User) (any, error) {
	ctx := r.Context()
	tx, err := s.readTx(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	q := s.queries.WithTx(tx)
	g, err := roomFor(ctx, q, roomID(r), user.ID, false)
	if err != nil {
		return nil, err
	}
	members, err := readMembers(ctx, q, g.ID)
	if err != nil {
		return nil, err
	}
	messages, err := pageMessages(ctx, q, g.ID, 100, nil, false, nil, nil, nil, nil)
	if err != nil {
		return nil, err
	}
	read, err := q.GetRead(ctx, sqlc.GetReadParams{GroupID: g.ID, UserID: user.ID})
	if err != nil {
		return nil, err
	}
	return map[string]any{"room": g, "members": members, "messages": messages, "cursor": g.Head,
		"reads": []map[string]any{{"thread_key": "main", "read_seq": strconv.FormatInt(read, 10), "following": false, "muted": false}}}, nil
}

func (s *service) messages(r *http.Request, user identity.User) (any, error) {
	n, err := limit(r)
	if err != nil {
		return nil, err
	}
	var root *string
	query := r.URL.Query()
	if raw := query.Get("threadRootId"); raw != "" {
		if !uuidPattern.MatchString(raw) {
			return nil, invalid
		}
		root = &raw
	}
	after, err := seqValue(query.Get("after"))
	if err != nil {
		return nil, err
	}
	before, err := seqValue(query.Get("before"))
	if err != nil {
		return nil, err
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
	var from, until *time.Time
	if query.Has("from") || query.Has("until") {
		first, firstErr := time.Parse(time.RFC3339Nano, query.Get("from"))
		last, lastErr := time.Parse(time.RFC3339Nano, query.Get("until"))
		if firstErr != nil || lastErr != nil || !first.Before(last) || last.Sub(first) > 31*24*time.Hour {
			return nil, invalid
		}
		from, until = &first, &last
	}
	return pageMessages(ctx, q, roomID(r), n, root, query.Get("all") == "true", after, before, from, until)
}

func (s *service) message(r *http.Request, user identity.User) (any, error) {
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
	return messageByID(ctx, q, roomID(r), chi.URLParam(r, "message"))
}

func quoteBlock(ctx context.Context, q *sqlc.Queries, groupID string, b contentBlock) (contentBlock, error) {
	id, ok := b.Data["messageId"].(string)
	if !ok || b.SchemaRevision != 1 {
		return contentBlock{}, invalid
	}
	original, err := messageByID(ctx, q, groupID, id)
	if err != nil {
		return contentBlock{}, err
	}
	var words []string
	var attachmentName *string
	attachmentCount := 0
	for _, part := range original.Content {
		switch part.Type {
		case "text":
			words = append(words, strings.Fields(part.Text)...)
		case "media":
			if attachmentCount == 0 {
				attachmentName = &part.Caption
			}
			attachmentCount++
		}
	}
	excerpt := []rune(strings.Join(words, " "))
	if len(excerpt) > 280 {
		excerpt = append(excerpt[:279], '…')
	}
	name := []rune(strings.TrimSpace(original.Author.Name))
	if len(name) > 200 {
		name = append(name[:199], '…')
	}
	kind := "user"
	if original.Author.Kind == "bot" {
		kind = "bot"
	}
	return contentBlock{Type: "card", Namespace: "aibert.quote", SchemaRevision: 1, Fallback: "> " + string(name) + ": " + string(excerpt),
		Data: map[string]any{"messageId": original.ID, "authorName": string(name), "authorKind": kind, "excerpt": string(excerpt),
			"attachmentCount": attachmentCount, "attachmentName": attachmentName, "seq": original.Sequence}}, nil
}

func (s *service) sendMessage(r *http.Request, user identity.User) (any, error) {
	if err := requestActor(r, user); err != nil {
		return nil, err
	}
	var body struct {
		OperationId  string
		Content      []contentBlock
		Mentions     []string
		ThreadRootId *string
	}
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	if !operationPattern.MatchString(body.OperationId) || len(body.Content) == 0 || len(body.Content) > maxMessageAttachments+2 || len(body.Mentions) > 100 {
		return nil, invalid
	}
	n := 0
	var attachments []string
	for _, b := range body.Content {
		switch {
		case b.Type == "text":
			n += utf8.RuneCountInString(b.Text)
		case b.Type == "card" && b.Namespace == "aibert.quote":
		case b.Type == "media" && s.storage != nil && uuidPattern.MatchString(b.MediaID):
			attachments = append(attachments, strings.ToLower(b.MediaID))
		default:
			return nil, invalid
		}
	}
	if len(attachments) > maxMessageAttachments || len(body.Content)-len(attachments) > 16 ||
		(n < 1 && len(attachments) == 0) || n > 8000 {
		return nil, invalid
	}
	for _, mention := range body.Mentions {
		if !uuidPattern.MatchString(mention) {
			return nil, invalid
		}
	}
	if body.Mentions == nil {
		body.Mentions = []string{}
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
	id, err := q.FindMessageByOperation(ctx, sqlc.FindMessageByOperationParams{GroupID: g.ID, AuthorID: user.ID, OperationID: body.OperationId})
	if err == nil {
		return map[string]string{"id": id}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if g.Archived {
		return nil, archived
	}
	if body.ThreadRootId != nil {
		root, err := messageByID(ctx, q, g.ID, *body.ThreadRootId)
		if err != nil {
			return nil, err
		}
		if root.ThreadRootID != nil {
			return nil, invalid
		}
	}
	names := make(map[string]string, len(attachments))
	if len(attachments) > 0 {
		rows, err := q.GetPendingAttachments(ctx, sqlc.GetPendingAttachmentsParams{GroupID: g.ID, UploadedBy: user.ID, Ids: attachments})
		if err != nil {
			return nil, err
		}
		if len(rows) != len(attachments) {
			return nil, invalidAttachment
		}
		for _, row := range rows {
			names[row.ID] = row.Name
		}
	}
	for i, b := range body.Content {
		switch b.Type {
		case "text":
			body.Content[i] = contentBlock{Type: "text", Text: b.Text}
		case "media":
			mediaID := strings.ToLower(b.MediaID)
			body.Content[i] = contentBlock{Type: "media", MediaID: mediaID, Caption: names[mediaID]}
		default:
			value, err := quoteBlock(ctx, q, g.ID, b)
			if err != nil {
				return nil, err
			}
			body.Content[i] = value
		}
	}
	raw, err := json.Marshal(body.Content)
	if err != nil {
		return nil, err
	}
	g.Sequence++
	id, err = q.CreateMessage(ctx, sqlc.CreateMessageParams{
		GroupID: g.ID, AuthorID: user.ID, AuthorName: user.Name, OperationID: body.OperationId,
		Seq: g.Sequence, Content: raw, Mentions: body.Mentions, ThreadRootID: body.ThreadRootId,
	})
	if err != nil {
		return nil, err
	}
	if len(attachments) > 0 {
		if err := q.BindAttachments(ctx, sqlc.BindAttachmentsParams{
			GroupID: g.ID, UploadedBy: user.ID, Ids: attachments, BoundMessageID: id,
		}); err != nil {
			return nil, err
		}
	}
	if len(body.Mentions) > 0 {
		if err := q.QueueMentionedExecutions(ctx, sqlc.QueueMentionedExecutionsParams{
			GroupID: g.ID, MessageID: id, RequesterID: user.ID, ContextSeq: g.Sequence, Mentions: body.Mentions,
		}); err != nil {
			return nil, err
		}
	}
	if err := s.commitRoomChange(ctx, tx, q, g.ID, g.Sequence); err != nil {
		return nil, err
	}
	return map[string]string{"id": id}, nil
}

// Publish only committed changes. A sequence without a message is an existing
// conversation.updated event used for metadata such as execution status.
func (s *service) commitRoomChange(ctx context.Context, tx pgx.Tx, q *sqlc.Queries, id string, sequence int64) error {
	if err := q.SetGroupHead(ctx, sqlc.SetGroupHeadParams{ID: id, Head: sequence}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.signals.wake("conversation:" + id)
	return nil
}

func (s *service) markRead(r *http.Request, user identity.User) (any, error) {
	if err := requestActor(r, user); err != nil {
		return nil, err
	}
	var body struct {
		ReadSeq      string
		ThreadRootId *string
	}
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	n, err := seqValue(body.ReadSeq)
	if err != nil || n == nil || body.ThreadRootId != nil {
		return nil, invalid
	}
	id := roomID(r)
	if !uuidPattern.MatchString(id) {
		return nil, notFound
	}
	actual, err := s.queries.MarkRead(r.Context(), sqlc.MarkReadParams{GroupID: id, UserID: user.ID, ReadSeq: *n})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, notFound
	}
	return map[string]any{"readSeq": strconv.FormatInt(actual, 10), "threadRootId": nil, "following": false, "muted": false}, err
}
