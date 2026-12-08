package projectchat

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/projectchat/sqlc"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type service struct {
	db              *pgxpool.Pool
	queries         *sqlc.Queries
	validCredential func(context.Context, identity.AccessCredential) (bool, error)
	signals         *signals
	storage         attachmentStorage
	uploads         chan struct{}
}

func Register(router chi.Router, pool *pgxpool.Pool, authorize func(http.Handler) http.Handler, validCredential func(context.Context, identity.AccessCredential) (bool, error), storage attachmentStorage) {
	s := &service{db: pool, queries: sqlc.New(pool), validCredential: validCredential, signals: newSignals(), storage: storage, uploads: make(chan struct{}, 4)}
	router.Group(func(r chi.Router) {
		r.Use(authorize)
		r.Get("/ws", s.socket)
		r.Get("/me", respond(s.me))
		r.Post("/profile/refresh", respond(s.me))
		r.Get("/actors", respond(s.actors))
		r.Post("/actors", respond(s.putActor))
		r.Patch("/actors/{actor}", respond(s.renameActor))
		r.Post("/actors/{actor}/profile", respond(s.renameActor))
		r.Post("/executions/availability", respond(s.executionAvailability))
		r.Post("/executions/claim", respond(s.claimExecution))
		r.Get("/changes", respond(s.changes))
		r.Get("/conversations", respond(s.groups))
		r.Post("/conversations", respond(s.createGroup))
		r.Post("/invite-links/preview", respond(s.previewInvite))
		r.Post("/invite-links/accept", respond(s.acceptInvite))
		r.Route("/conversations/{group}", func(r chi.Router) {
			r.Patch("/", respond(s.updateGroup))
			r.Get("/snapshot", respond(s.snapshot))
			r.Get("/members", respond(s.members))
			r.Get("/invite-candidates", respond(s.inviteCandidates))
			r.Post("/members", respond(s.changeMember))
			r.Post("/transfer", respond(s.transferOwnership))
			r.Post("/dissolve", respond(s.dissolveGroup))
			r.Post("/bot-access", respond(s.setBotAccess))
			r.Get("/executions", respond(s.executions(false)))
			r.Get("/execution-failures", respond(s.executions(true)))
			r.Post("/executions/{execution}", respond(s.executionAction(false)))
			r.Post("/executions/{execution}/control", respond(s.executionAction(true)))
			r.Get("/plans", respond(s.emptyRoomCollection))
			r.Get("/messages", respond(s.messages))
			r.Post("/messages", respond(s.sendMessage))
			r.Get("/messages/{message}", respond(s.message))
			if storage != nil {
				r.Post("/media", s.uploadAttachment)
				r.Get("/media/{media}", respond(s.attachmentMetadata))
				r.Get("/media/{media}/content", s.downloadAttachment)
			}
			r.Post("/read", respond(s.markRead))
			r.Post("/invite-links", respond(s.createInvite))
			r.Post("/invite-links/revoke", respond(s.revokeInvite))
		})
	})
}

type apiError struct {
	status int
	code   string
}

func (e apiError) Error() string { return e.code }

var (
	invalid   = apiError{http.StatusBadRequest, "INVALID_INPUT"}
	notFound  = apiError{http.StatusNotFound, "CONVERSATION_NOT_FOUND"}
	forbidden = apiError{http.StatusForbidden, "ROLE_REQUIRED"}
	conflict  = apiError{http.StatusConflict, "REVISION_CONFLICT"}
	archived  = apiError{http.StatusConflict, "CONVERSATION_ARCHIVED"}
	dissolved = apiError{http.StatusConflict, "CONVERSATION_DISSOLVED"}
	badInvite = apiError{http.StatusNotFound, "INVITATION_NOT_FOUND"}
)

func respond(action func(*http.Request, identity.User) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, ok := identity.UserFromContext(r.Context())
		if !ok {
			reply(w, http.StatusUnauthorized, map[string]any{"error": map[string]string{"code": "AUTH_REQUIRED"}})
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 128*1024)
		value, err := action(r, user)
		if err != nil {
			replyError(w, err)
			return
		}
		reply(w, http.StatusOK, value)
	}
}

func replyError(w http.ResponseWriter, err error) {
	var e apiError
	if !errors.As(err, &e) {
		e = apiError{http.StatusInternalServerError, "REQUEST_FAILED"}
	}
	reply(w, e.status, map[string]any{"error": map[string]string{"code": e.code}})
}

func reply(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func decode(r *http.Request, target any) error {
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(target); err != nil {
		return invalid
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return invalid
	}
	return nil
}

var uuidPattern = regexp.MustCompile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
var operationPattern = regexp.MustCompile("^[A-Za-z0-9_.:-]{8,160}$")
var tokenPattern = regexp.MustCompile("^[A-Za-z0-9_-]{43}$")

func limit(r *http.Request) (int, error) {
	raw := r.URL.Query().Get("limit")
	if raw == "" {
		return 100, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > 100 {
		return 0, invalid
	}
	return n, nil
}

func roomID(r *http.Request) string { return chi.URLParam(r, "group") }

func invitationToken() (string, error) {
	var bytes [32]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(bytes[:]), nil
}

func (s *service) readTx(ctx context.Context) (pgx.Tx, error) {
	return s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
}

func requestActor(r *http.Request, user identity.User) error {
	if actor := strings.TrimSpace(r.Header.Get("X-Chat-Actor")); actor != "" && actor != user.ID {
		return forbidden
	}
	return nil
}
