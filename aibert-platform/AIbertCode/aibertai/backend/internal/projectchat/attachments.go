package projectchat

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
	"uuid"

	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/projectchat/sqlc"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

const maxAttachmentBytes = 25 * 1024 * 1024
const maxMessageAttachments = 20

type attachmentStorage interface {
	Put(context.Context, string, []byte, string) error
	Get(context.Context, string) (io.ReadCloser, error)
	Delete(context.Context, string) error
}

var (
	invalidAttachment  = apiError{http.StatusBadRequest, "INVALID_ATTACHMENT"}
	attachmentTooLarge = apiError{http.StatusRequestEntityTooLarge, "ATTACHMENT_TOO_LARGE"}
	attachmentMissing  = apiError{http.StatusNotFound, "MEDIA_NOT_FOUND"}
	attachmentConflict = apiError{http.StatusConflict, "OPERATION_CONFLICT"}
)

func attachmentKey(groupID, id string) string {
	return "project-chat/message-media/" + groupID + "/" + id
}

func (s *service) uploadAttachment(w http.ResponseWriter, r *http.Request) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		replyError(w, apiError{http.StatusUnauthorized, "AUTH_REQUIRED"})
		return
	}
	id, err := s.readAttachmentUpload(w, r, user)
	if err != nil {
		replyError(w, err)
		return
	}
	reply(w, http.StatusOK, map[string]string{"id": id})
}

func (s *service) readAttachmentUpload(w http.ResponseWriter, r *http.Request, user identity.User) (string, error) {
	ctx := r.Context()
	g, err := roomFor(ctx, s.queries, roomID(r), user.ID, false)
	if err != nil {
		return "", err
	}
	if g.Archived {
		return "", archived
	}
	op := r.Header.Get("X-Chat-Operation")
	name, err := url.PathUnescape(r.Header.Get("X-Project-Filename"))
	if err != nil || !operationPattern.MatchString(op) || !utf8.ValidString(name) ||
		strings.TrimSpace(name) == "" || name == "." || name == ".." ||
		utf8.RuneCountInString(name) > 255 || strings.ContainsAny(name, "/\\\x00\r\n") {
		return "", invalidAttachment
	}
	if r.ContentLength > maxAttachmentBytes {
		return "", attachmentTooLarge
	}
	select {
	case s.uploads <- struct{}{}:
		defer func() { <-s.uploads }()
	default:
		w.Header().Set("Retry-After", "2")
		return "", apiError{http.StatusTooManyRequests, "MEDIA_UPLOAD_BUSY"}
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxAttachmentBytes))
	var over *http.MaxBytesError
	if errors.As(err, &over) {
		return "", attachmentTooLarge
	}
	if err != nil {
		return "", err
	}
	if len(body) == 0 {
		return "", invalidAttachment
	}
	return s.storeAttachment(ctx, g.ID, user.ID, op, name, body)
}

func (s *service) storeAttachment(ctx context.Context, groupID, userID, op, name string, body []byte) (string, error) {
	hash := sha256.Sum256(body)
	digest := hex.EncodeToString(hash[:])
	find := sqlc.FindAttachmentUploadParams{GroupID: groupID, UploadedBy: userID, OperationID: op}
	lookup := func(ctx context.Context, q *sqlc.Queries) (string, error) {
		row, err := q.FindAttachmentUpload(ctx, find)
		if err == nil && (row.Sha256 != digest || row.Name != name) {
			return "", attachmentConflict
		}
		return row.ID, err
	}
	if id, err := lookup(ctx, s.queries); !errors.Is(err, pgx.ErrNoRows) {
		return id, err
	}

	id := uuid.NewV7().String()
	key := attachmentKey(groupID, id)
	// The client supplies a filename, but only sniffed raster images get image metadata.
	fileType := http.DetectContentType(body)
	if !strings.HasPrefix(fileType, "image/") {
		fileType = "application/octet-stream"
	}
	committed := false
	defer func() {
		if committed {
			return
		}
		// A lost commit response may still have published this exact receipt.
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		row, err := s.queries.FindAttachmentUpload(cleanup, find)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && row.ID != id) {
			_ = s.storage.Delete(cleanup, key)
		}
	}()
	if err := s.storage.Put(ctx, key, body, "application/octet-stream"); err != nil {
		return "", err
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)
	q := s.queries.WithTx(tx)
	g, err := roomFor(ctx, q, groupID, userID, true)
	if err != nil {
		return "", err
	}
	if g.Archived {
		return "", archived
	}
	if existing, err := lookup(ctx, q); !errors.Is(err, pgx.ErrNoRows) {
		return existing, err
	}
	if err := q.InsertAttachment(ctx, sqlc.InsertAttachmentParams{
		ID: id, GroupID: groupID, UploadedBy: userID, OperationID: op,
		Name: name, MimeType: fileType, SizeBytes: int64(len(body)), Sha256: digest,
	}); err != nil {
		return "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", err
	}
	committed = true
	return id, nil
}

func (s *service) publishedAttachment(r *http.Request, user identity.User) (sqlc.GetPublishedAttachmentRow, error) {
	groupID, id := roomID(r), chi.URLParam(r, "media")
	if !uuidPattern.MatchString(groupID) || !uuidPattern.MatchString(id) {
		return sqlc.GetPublishedAttachmentRow{}, attachmentMissing
	}
	row, err := s.queries.GetPublishedAttachment(r.Context(), sqlc.GetPublishedAttachmentParams{
		GroupID: groupID, ID: id, UserID: user.ID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return row, attachmentMissing
	}
	return row, err
}

func (s *service) attachmentMetadata(r *http.Request, user identity.User) (any, error) {
	row, err := s.publishedAttachment(r, user)
	if err != nil {
		return nil, err
	}
	return map[string]any{"name": row.Name, "type": row.MimeType, "size": row.SizeBytes}, nil
}

func (s *service) downloadAttachment(w http.ResponseWriter, r *http.Request) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		replyError(w, apiError{http.StatusUnauthorized, "AUTH_REQUIRED"})
		return
	}
	row, err := s.publishedAttachment(r, user)
	if err != nil {
		replyError(w, err)
		return
	}
	body, err := s.storage.Get(r.Context(), attachmentKey(strings.ToLower(roomID(r)), strings.ToLower(chi.URLParam(r, "media"))))
	if err != nil {
		replyError(w, err)
		return
	}
	defer body.Close()
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Length", strconv.FormatInt(row.SizeBytes, 10))
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": row.Name}))
	_, _ = io.CopyN(w, body, row.SizeBytes)
}
