package groupmaterial

import (
	"context"
	"errors"
	"net/http"
	"uuid"

	"aibertai.local/backend/internal/groupmaterial/sqlc"
	"aibertai.local/backend/internal/resource"
	"aibertai.local/backend/internal/web"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

func (s *Service) registerWorkspace(routes chi.Router) {
	const tasks = "/conversations/{id}/workspace/tasks"
	const files = "/conversations/{id}/workspace/files"
	api := web.Routes(routes).WithBodyLimit(48 * 1024)
	routes.Get(tasks, s.listTasksHTTP)
	api.Post(tasks, s.createTask)
	api.Bind(http.MethodPatch, tasks+"/{taskId}", http.StatusOK, s.editTask)
	api.Bind(http.MethodPatch, tasks+"/{taskId}/status", http.StatusOK, s.moveTask)
	api.Bind(http.MethodDelete, tasks+"/{taskId}", http.StatusOK, s.deleteTask)
	if s.storage != nil {
		routes.Get(files, s.listFiles)
		routes.Post(files, s.uploadFile)
		routes.Get(files+"/{fileId}", s.downloadFile)
		api.Bind(http.MethodDelete, files+"/{fileId}", http.StatusOK, s.deleteFile)
	}
}

func workspaceCursor(raw string) (string, error) {
	if raw == "" {
		return uuid.Max().String(), nil
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		return "", resource.Invalid("项目空间的分页游标无效")
	}
	return id.String(), nil
}

var readOnlyWorkspace = &web.Error{Status: 409, Code: "workspace_archived", Message: "已归档的群聊只能查看项目空间"}

func workspaceMissing(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return notFound
	}
	return err
}

// A shared snapshot ties catalog reads to active group membership.
func (s *Service) readWorkspace(ctx context.Context, group scope, fn func(*sqlc.Queries, sqlc.WorkspaceAccessRow) error) error {
	return pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		q := sqlc.New(tx)
		access, err := q.WorkspaceAccess(ctx, sqlc.WorkspaceAccessParams{GroupID: group.group, UserID: group.user})
		if err != nil {
			return workspaceMissing(err)
		}
		return fn(q, access)
	})
}

func (s *Service) writeWorkspace(ctx context.Context, group scope, ownerRequired bool, fn func(*sqlc.Queries, bool) error) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := sqlc.New(tx)
		if _, err := q.LockWorkspaceGroup(ctx, sqlc.LockWorkspaceGroupParams{GroupID: group.group, UserID: group.user}); err != nil {
			return workspaceMissing(err)
		}
		// Membership may have changed while this transaction waited for the group lock.
		access, err := q.WorkspaceAccess(ctx, sqlc.WorkspaceAccessParams{GroupID: group.group, UserID: group.user})
		if err != nil {
			return workspaceMissing(err)
		}
		if access.Archived {
			return readOnlyWorkspace
		}
		if ownerRequired && !access.IsOwner {
			return workspaceOwnerOnly
		}
		return fn(q, access.IsOwner)
	})
}

var workspaceOwnerOnly = &web.Error{Status: 403, Code: "forbidden", Message: "只有群主可以管理此项目空间"}
