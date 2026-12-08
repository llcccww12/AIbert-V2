package projectchat

import (
	"context"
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

type actor struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	ExternalID string `json:"externalId"`
	Name       string `json:"name"`
}
type room struct {
	ID           string     `json:"id"`
	OwnerID      string     `json:"-"`
	Sequence     int64      `json:"-"`
	Name         string     `json:"name"`
	Topic        string     `json:"topic"`
	Description  string     `json:"description"`
	ResponseMode string     `json:"response_mode"`
	SpeakingMode string     `json:"speaking_mode"`
	Archived     bool       `json:"archived"`
	DissolvedAt  *time.Time `json:"dissolved_at,omitempty"`
	Revision     int        `json:"revision"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
	Head         string     `json:"head"`
	Kind         string     `json:"kind"`
	State        string     `json:"state"`
}
type member struct {
	ID             string  `json:"id"`
	Kind           string  `json:"kind"`
	Name           string  `json:"name"`
	DisplayName    string  `json:"displayName"`
	State          string  `json:"state"`
	Role           string  `json:"role"`
	Avatar         *string `json:"avatar"`
	Nickname       *string `json:"nickname"`
	OwnerActorID   string  `json:"ownerActorId"`
	OwnerName      string  `json:"ownerName"`
	GuestAccess    string  `json:"guestAccess"`
	AccessRevision int     `json:"accessRevision"`
}

func (s *service) me(r *http.Request, user identity.User) (any, error) {
	principal, _ := identity.PrincipalFromContext(r.Context())
	capabilities := map[string]int{
		"projectMaterials": 1, "projectWorkspace": 1, "projectInvitations": 1, "independentReplies": 1,
		"projectCompanionReplies": 1, "workAvailabilityVersion": 1,
		"groupLifecycleVersion": 1, "projectOwnershipTransfer": 1,
	}
	if s.storage != nil {
		capabilities["projectAttachments"] = 1
	}
	return map[string]any{"actor": actor{user.ID, "human", user.ID, user.Name},
		"deviceId": principal.MachineID, "capabilities": capabilities}, nil
}

func (s *service) actors(r *http.Request, user identity.User) (any, error) {
	rows, err := s.queries.ListActors(r.Context(), user.ID)
	if err != nil {
		return nil, err
	}
	out := make([]actor, 0, len(rows))
	for _, row := range rows {
		out = append(out, actor{ID: row.ID, Kind: "bot", ExternalID: row.ExternalID, Name: row.Name})
	}
	return out, nil
}

func (s *service) putActor(r *http.Request, user identity.User) (any, error) {
	var body struct {
		Kind        string
		ExternalId  string
		Name        string
		OperationId string
	}
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	body.Name = strings.TrimSpace(body.Name)
	if body.Kind != "bot" || len(body.ExternalId) < 1 || len(body.ExternalId) > 200 || len(body.Name) < 1 || utf8.RuneCountInString(body.Name) > 120 || !operationPattern.MatchString(body.OperationId) {
		return nil, invalid
	}
	result := actor{Kind: "bot", ExternalID: body.ExternalId, Name: body.Name}
	id, err := s.queries.SaveActor(r.Context(), sqlc.SaveActorParams{OwnerID: user.ID, ExternalID: body.ExternalId, Name: body.Name})
	result.ID = id
	return result, err
}

func (s *service) renameActor(r *http.Request, user identity.User) (any, error) {
	id := chi.URLParam(r, "actor")
	var body struct{ Name string }
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(body.Name)
	if !uuidPattern.MatchString(id) || name == "" || utf8.RuneCountInString(name) > 120 {
		return nil, invalid
	}
	result, err := s.queries.RenameActor(r.Context(), sqlc.RenameActorParams{ID: id, OwnerID: user.ID, Name: name})
	if err != nil {
		return nil, err
	}
	if result == 0 {
		return nil, notFound
	}
	return map[string]bool{"ok": true}, nil
}

func roomFromRow(row sqlc.ProjectChatGroup) room {
	return room{
		ID: row.ID, OwnerID: row.OwnerID, Sequence: row.Head, Head: strconv.FormatInt(row.Head, 10),
		Name: row.Name, Topic: row.Topic, Description: row.Description, ResponseMode: row.ResponseMode,
		SpeakingMode: row.SpeakingMode, Archived: row.Archived, DissolvedAt: row.DissolvedAt, Revision: int(row.Revision),
		CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt, Kind: "group", State: "joined",
	}
}

func roomFor(ctx context.Context, q *sqlc.Queries, id, user string, lock bool) (room, error) {
	if !uuidPattern.MatchString(id) {
		return room{}, notFound
	}
	if lock {
		// Check membership again after acquiring the lock so concurrent removal
		// cannot authorize the caller using a snapshot from before the removal.
		if _, err := q.LockJoinedGroup(ctx, sqlc.LockJoinedGroupParams{ID: id, UserID: user}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return room{}, notFound
			}
			return room{}, err
		}
	}
	row, err := q.FindJoinedGroup(ctx, sqlc.FindJoinedGroupParams{ID: id, UserID: user})
	if errors.Is(err, pgx.ErrNoRows) {
		return room{}, notFound
	}
	return roomFromRow(row), err
}

func (s *service) groups(r *http.Request, user identity.User) (any, error) {
	n, err := limit(r)
	if err != nil {
		return nil, err
	}
	var after *string
	if raw := r.URL.Query().Get("after"); raw != "" {
		if !uuidPattern.MatchString(raw) {
			return nil, invalid
		}
		after = &raw
	}
	rows, err := s.queries.ListJoinedGroups(r.Context(), sqlc.ListJoinedGroupsParams{UserID: user.ID, AfterID: after, PageSize: int32(n)})
	if err != nil {
		return nil, err
	}
	out := make([]room, 0, len(rows))
	for _, row := range rows {
		out = append(out, roomFromRow(row))
	}
	return out, nil
}

func (s *service) createGroup(r *http.Request, user identity.User) (any, error) {
	var body struct {
		Name         string
		Kind         string
		OperationId  string
		Participants []string
	}
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	body.Name = strings.TrimSpace(body.Name)
	if body.Name == "" || utf8.RuneCountInString(body.Name) > 120 || body.Kind != "group" || !operationPattern.MatchString(body.OperationId) || len(body.Participants) > 6 {
		return nil, invalid
	}
	seen := map[string]bool{}
	for _, part := range body.Participants {
		if !uuidPattern.MatchString(part) || seen[part] {
			return nil, invalid
		}
		seen[part] = true
	}
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	q := s.queries.WithTx(tx)
	id, err := q.CreateGroup(ctx, sqlc.CreateGroupParams{OwnerID: user.ID, OperationID: body.OperationId, Name: body.Name})
	if errors.Is(err, pgx.ErrNoRows) {
		id, err = q.FindGroupByOperation(ctx, sqlc.FindGroupByOperationParams{CreatedBy: user.ID, OperationID: body.OperationId})
		return map[string]string{"id": id}, err
	}
	if err != nil {
		return nil, err
	}
	if err = q.AddGroupOwner(ctx, sqlc.AddGroupOwnerParams{GroupID: id, UserID: user.ID}); err != nil {
		return nil, err
	}
	for _, part := range body.Participants {
		inserted, err := q.AddOwnedGroupActor(ctx, sqlc.AddOwnedGroupActorParams{GroupID: id, ActorID: part, OwnerID: user.ID})
		if err != nil {
			return nil, err
		}
		if inserted != 1 {
			return nil, apiError{http.StatusBadRequest, "MEMBER_UNAVAILABLE"}
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.signals.wake("actor:" + user.ID)
	return map[string]string{"id": id}, nil
}

func readMembers(ctx context.Context, q *sqlc.Queries, id string) ([]member, error) {
	rows, err := q.ListGroupMembers(ctx, id)
	if err != nil {
		return nil, err
	}
	out := make([]member, 0, len(rows))
	for _, row := range rows {
		out = append(out, member{
			ID: row.ID, Kind: row.Kind, Name: row.Name, DisplayName: row.Name, State: "joined", Role: row.Role,
			OwnerActorID: row.OwnerActorID, OwnerName: row.OwnerName, GuestAccess: row.GuestAccess, AccessRevision: int(row.AccessRevision),
		})
	}
	return out, nil
}

func (s *service) members(r *http.Request, user identity.User) (any, error) {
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
	return readMembers(ctx, q, roomID(r))
}

func (s *service) emptyRoomCollection(r *http.Request, user identity.User) (any, error) {
	_, err := roomFor(r.Context(), s.queries, roomID(r), user.ID, false)
	return []any{}, err
}

func (s *service) updateGroup(r *http.Request, user identity.User) (any, error) {
	if err := requestActor(r, user); err != nil {
		return nil, err
	}
	var body struct {
		Name, Topic, Description, ResponseMode, SpeakingMode *string
		Archived                                             *bool
		ExpectedRevision                                     int
	}
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	if body.Name != nil {
		name := strings.TrimSpace(*body.Name)
		if name == "" || utf8.RuneCountInString(name) > 120 {
			return nil, invalid
		}
		body.Name = &name
	}
	if body.Topic != nil && utf8.RuneCountInString(*body.Topic) > 250 || body.Description != nil && utf8.RuneCountInString(*body.Description) > 2000 {
		return nil, invalid
	}
	if body.ResponseMode != nil && *body.ResponseMode != "all" && *body.ResponseMode != "mentioned" || body.SpeakingMode != nil && *body.SpeakingMode != "auto" && *body.SpeakingMode != "sequential" {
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
	if body.ExpectedRevision != g.Revision {
		return nil, conflict
	}
	if err = q.UpdateGroup(ctx, sqlc.UpdateGroupParams{
		ID: g.ID, Name: body.Name, Topic: body.Topic, Description: body.Description,
		ResponseMode: body.ResponseMode, SpeakingMode: body.SpeakingMode, Archived: body.Archived,
	}); err != nil {
		return nil, err
	}
	if body.Archived != nil && *body.Archived {
		if err := q.CancelGroupExecutions(ctx, sqlc.CancelGroupExecutionsParams{GroupID: g.ID}); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.signals.wake("conversation:" + g.ID)
	return map[string]bool{"ok": true}, nil
}

func (s *service) changeMember(r *http.Request, user identity.User) (any, error) {
	var body struct {
		ActorId string
		Action  string
	}
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	if !uuidPattern.MatchString(body.ActorId) {
		return nil, invalid
	}
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	q := s.queries.WithTx(tx)
	room, err := roomFor(ctx, q, roomID(r), user.ID, true)
	if err != nil {
		return nil, err
	}
	if room.Archived {
		return nil, archived
	}
	var memberID string
	switch body.Action {
	case "addEmployee":
		if err := requestActor(r, user); err != nil {
			return nil, err
		}
		if room.OwnerID != user.ID {
			return nil, forbidden
		}
		result, err := q.AddActiveEmployee(ctx, sqlc.AddActiveEmployeeParams{GroupID: room.ID, UserID: body.ActorId})
		if err != nil {
			return nil, err
		}
		if !result.Eligible {
			return nil, notFound
		}
		if !result.Added {
			return map[string]bool{"ok": true}, nil
		}
		memberID = body.ActorId
	case "invite":
		if err := requestActor(r, user); err != nil {
			return nil, err
		}
		exists, ownerErr := q.IsActorOwner(ctx, sqlc.IsActorOwnerParams{ID: body.ActorId, OwnerID: user.ID})
		if ownerErr != nil {
			return nil, ownerErr
		}
		if !exists {
			return nil, forbidden
		}
		err = q.AddGroupActor(ctx, sqlc.AddGroupActorParams{GroupID: room.ID, ActorID: body.ActorId})
	case "leave", "remove":
		if body.ActorId == room.OwnerID {
			return nil, forbidden
		}
		if body.Action == "remove" {
			if err := requestActor(r, user); err != nil {
				return nil, err
			}
			if room.OwnerID != user.ID {
				return nil, forbidden
			}
		}
		if body.Action == "leave" && body.ActorId != user.ID {
			owned, err := q.IsActorOwner(ctx, sqlc.IsActorOwnerParams{ID: body.ActorId, OwnerID: user.ID})
			if err != nil {
				return nil, err
			}
			if !owned {
				return nil, forbidden
			}
		}
		result, execErr := q.RemoveGroupMember(ctx, sqlc.RemoveGroupMemberParams{GroupID: room.ID, UserID: body.ActorId})
		if execErr != nil {
			return nil, execErr
		}
		if result > 0 {
			memberID = body.ActorId
			err = q.RemoveGroupActorsByOwner(ctx, sqlc.RemoveGroupActorsByOwnerParams{GroupID: room.ID, OwnerID: body.ActorId})
		} else {
			err = q.RemoveGroupActor(ctx, sqlc.RemoveGroupActorParams{GroupID: room.ID, ActorID: body.ActorId})
		}
	default:
		return nil, invalid
	}
	if err != nil {
		return nil, err
	}
	if err = q.BumpGroupRevision(ctx, room.ID); err != nil {
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.signals.wake("conversation:" + room.ID)
	if memberID != "" {
		s.signals.wake("actor:" + memberID)
	}
	return map[string]bool{"ok": true}, nil
}
