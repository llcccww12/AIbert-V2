package groupmaterial

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
	"uuid"

	"aibertai.local/backend/internal/groupmaterial/sqlc"
	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/resource"
	"aibertai.local/backend/internal/web"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	maxTitle = 120
	maxBody  = 24000
	pageSize = 100
)

type Service struct {
	pool    *pgxpool.Pool
	storage workspaceStorage
	uploads chan struct{}
}

func (s *Service) WithWorkspaceStorage(storage workspaceStorage) *Service {
	s.storage = storage
	s.uploads = make(chan struct{}, 4)
	return s
}

func NewService(pool *pgxpool.Pool) *Service { return &Service{pool: pool} }

type summary struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	Revision  int64     `json:"revision"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type material struct {
	summary
	Body string `json:"body"`
}

type page struct {
	Materials  []summary `json:"materials"`
	CanManage  bool      `json:"canManage"`
	NextCursor string    `json:"nextCursor,omitempty"`
}

type changes struct {
	Title string `json:"title"`
	Body  string `json:"body"`
}

type edit struct {
	changes
	ExpectedRevision int64 `json:"expectedRevision"`
}

var (
	notFound     = &web.Error{Status: 404, Code: "not_found", Message: "群聊或项目材料不存在"}
	staleVersion = &web.Error{Status: 409, Code: "revision_conflict", Message: "材料已更新，请刷新后重试"}
)

func (s *Service) RegisterAgent(router chi.Router) {
	const collection = "/conversations/{id}/materials"
	const item = collection + "/{materialId}"
	router.Group(func(routes chi.Router) {
		routes.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Cache-Control", "private, no-store")
				next.ServeHTTP(w, r)
			})
		})
		routes.Get(collection, s.list)
		api := web.Routes(routes).WithBodyLimit(6*maxBody + 4096)
		api.Get(item, s.get)
		api.Post(collection, s.create)
		api.Bind(http.MethodPatch, item, http.StatusOK, s.update)
		api.Bind(http.MethodDelete, item, http.StatusOK, s.delete)
		s.registerWorkspace(routes)
	})
}

type scope struct{ group, user string }

func requestScope(ctx context.Context) (scope, error) {
	user, ok := identity.UserFromContext(ctx)
	if !ok {
		return scope{}, &web.Error{Status: 401, Code: "unauthorized", Message: "请先登录"}
	}
	group, err := uuid.Parse(chi.RouteContext(ctx).URLParam("id"))
	if err != nil {
		return scope{}, notFound
	}
	return scope{group.String(), user.ID}, nil
}

func projectItemID(ctx context.Context, parameter string) (string, error) {
	id, err := uuid.Parse(chi.RouteContext(ctx).URLParam(parameter))
	if err != nil {
		return "", notFound
	}
	return id.String(), nil
}

func (s *Service) list(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	group, err := requestScope(ctx)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	before := uuid.Max().String()
	if value := r.URL.Query().Get("before"); value != "" {
		cursor, err := uuid.Parse(value)
		if err != nil {
			resource.Fail(ctx, w, resource.Invalid("材料分页游标无效"))
			return
		}
		before = cursor.String()
	}
	result, err := s.page(ctx, group, before)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	web.JSON(ctx, w, http.StatusOK, result)
}

func (s *Service) page(ctx context.Context, group scope, before string) (page, error) {
	rows, err := sqlc.New(s.pool).ListPage(ctx, sqlc.ListPageParams{
		GroupID: group.group, UserID: group.user, BeforeID: before, PageLimit: pageSize + 1,
	})
	if err != nil {
		return page{}, err
	}
	if len(rows) == 0 {
		return page{}, notFound
	}
	result := page{Materials: []summary{}, CanManage: rows[0].CanManage}
	for _, row := range rows {
		if row.MaterialID != "" {
			result.Materials = append(result.Materials, summary{row.MaterialID, row.Title, row.Revision, row.UpdatedAt})
		}
	}
	if len(result.Materials) > pageSize {
		result.Materials = result.Materials[:pageSize]
		result.NextCursor = result.Materials[pageSize-1].ID
	}
	return result, nil
}

type itemResult struct {
	Material material `json:"material"`
}

func asMaterial(row sqlc.ProjectChatMaterial) itemResult {
	return itemResult{Material: material{summary{row.ID, row.Title, row.Revision, row.UpdatedAt}, row.Body}}
}

func (s *Service) get(ctx context.Context) (itemResult, error) {
	group, err := requestScope(ctx)
	if err != nil {
		return itemResult{}, err
	}
	id, err := projectItemID(ctx, "materialId")
	if err != nil {
		return itemResult{}, err
	}
	row, err := sqlc.New(s.pool).GetMaterial(ctx, sqlc.GetMaterialParams{GroupID: group.group, UserID: group.user, MaterialID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		err = notFound
	}
	return asMaterial(row), err
}

func validTitle(title string) bool {
	return title != "" && utf8.RuneCountInString(title) <= maxTitle && !strings.ContainsAny(title, "\x00\r\n")
}

func validChanges(input *changes) error {
	input.Title = strings.TrimSpace(input.Title)
	if !validTitle(input.Title) ||
		strings.TrimSpace(input.Body) == "" || len(input.Body) > maxBody || strings.ContainsRune(input.Body, 0) {
		return resource.Invalid("材料需要有效的标题和正文，标题最多 120 字，正文最多 24000 字节")
	}
	return nil
}

// Serialize writes with group role changes. Only the authenticated owner of the
// target group can enter the transaction callback that writes project content.
func (s *Service) asOwner(ctx context.Context, group scope, fn func(*sqlc.Queries) error) error {
	return s.writeWorkspace(ctx, group, true, func(q *sqlc.Queries, _ bool) error { return fn(q) })
}

func (s *Service) create(ctx context.Context, input changes) (itemResult, error) {
	group, err := requestScope(ctx)
	if err != nil {
		return itemResult{}, err
	}
	if err := validChanges(&input); err != nil {
		return itemResult{}, err
	}
	var row sqlc.ProjectChatMaterial
	err = s.asOwner(ctx, group, func(q *sqlc.Queries) error {
		var err error
		row, err = q.CreateMaterial(ctx, sqlc.CreateMaterialParams{
			MaterialID: uuid.NewV7().String(), GroupID: group.group, Title: input.Title, Body: input.Body,
		})
		return err
	})
	return asMaterial(row), err
}

type revisionInput struct {
	ExpectedRevision int64 `json:"expectedRevision"`
}

func (s *Service) changeExisting(ctx context.Context, expected int64, fn func(*sqlc.Queries, string, string) error) error {
	group, err := requestScope(ctx)
	if err != nil {
		return err
	}
	id, err := projectItemID(ctx, "materialId")
	if err != nil {
		return err
	}
	if expected < 1 {
		return resource.Invalid("材料版本无效")
	}
	return s.asOwner(ctx, group, func(q *sqlc.Queries) error {
		current, err := q.GetRevision(ctx, sqlc.GetRevisionParams{GroupID: group.group, MaterialID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return notFound
		}
		if err != nil {
			return err
		}
		if current != expected {
			return staleVersion
		}
		return fn(q, group.group, id)
	})
}

func (s *Service) update(ctx context.Context, input edit) (itemResult, error) {
	if err := validChanges(&input.changes); err != nil {
		return itemResult{}, err
	}
	var row sqlc.ProjectChatMaterial
	err := s.changeExisting(ctx, input.ExpectedRevision, func(q *sqlc.Queries, group, id string) error {
		var err error
		row, err = q.UpdateMaterial(ctx, sqlc.UpdateMaterialParams{GroupID: group, MaterialID: id, Title: input.Title, Body: input.Body})
		return err
	})
	return asMaterial(row), err
}

func (s *Service) delete(ctx context.Context, input revisionInput) (map[string]bool, error) {
	err := s.changeExisting(ctx, input.ExpectedRevision, func(q *sqlc.Queries, group, id string) error {
		return q.DeleteMaterial(ctx, sqlc.DeleteMaterialParams{GroupID: group, MaterialID: id})
	})
	return map[string]bool{"deleted": err == nil}, err
}
