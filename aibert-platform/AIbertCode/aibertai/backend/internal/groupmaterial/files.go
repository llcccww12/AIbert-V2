package groupmaterial

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
	"uuid"

	"aibertai.local/backend/internal/groupmaterial/sqlc"
	"aibertai.local/backend/internal/resource"
	"aibertai.local/backend/internal/web"
	"github.com/jackc/pgx/v5"
)

const (
	maxUploadBytes = 25 * 1024 * 1024
	fileMime       = "application/octet-stream"
)

type workspaceStorage interface {
	Put(context.Context, string, []byte, string) error
	Get(context.Context, string) (io.ReadCloser, error)
	Delete(context.Context, string) error
}

type workspaceFile struct {
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	SizeBytes  int64     `json:"sizeBytes"`
	UploadedBy *string   `json:"uploadedBy"`
	CreatedAt  time.Time `json:"createdAt"`
}

func asFile(row sqlc.ProjectChatFile) workspaceFile {
	return workspaceFile{ID: row.ID, Name: row.Name, SizeBytes: row.SizeBytes, UploadedBy: row.UploadedBy, CreatedAt: row.CreatedAt}
}

func fileKey(groupID, fileID string) string {
	return "project-chat/files/" + groupID + "/" + fileID
}

func (s *Service) listFiles(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	group, err := requestScope(ctx)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	cursor, err := workspaceCursor(r.URL.Query().Get("before"))
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	result := struct {
		Files          []workspaceFile `json:"files"`
		CanManage      bool            `json:"canManage"`
		NextCursor     string          `json:"nextCursor,omitempty"`
		MaxUploadBytes int64           `json:"maxUploadBytes"`
	}{Files: []workspaceFile{}, MaxUploadBytes: maxUploadBytes}
	err = s.readWorkspace(ctx, group, func(q *sqlc.Queries, access sqlc.WorkspaceAccessRow) error {
		rows, err := q.ListWorkspaceFiles(ctx, sqlc.ListWorkspaceFilesParams{GroupID: group.group, BeforeID: cursor, PageLimit: pageSize + 1})
		if err != nil {
			return err
		}
		if len(rows) > pageSize {
			rows = rows[:pageSize]
			result.NextCursor = rows[pageSize-1].ID
		}
		result.CanManage = access.IsOwner && !access.Archived
		for _, row := range rows {
			result.Files = append(result.Files, asFile(row))
		}
		return nil
	})
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	web.JSON(ctx, w, http.StatusOK, result)
}

var fileTooLarge = &web.Error{Status: 413, Code: "file_too_large", Message: "项目文件超过上传大小限制"}
var uploadsBusy = &web.Error{Status: 429, Code: "workspace_uploads_busy", Message: "项目文件上传繁忙，请稍后重试"}

func (s *Service) uploadFile(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	file, err := s.readUpload(w, r)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	web.JSON(ctx, w, http.StatusCreated, file)
}

func (s *Service) readUpload(w http.ResponseWriter, r *http.Request) (workspaceFile, error) {
	ctx := r.Context()
	group, err := requestScope(ctx)
	if err != nil {
		return workspaceFile{}, err
	}
	access, err := sqlc.New(s.pool).WorkspaceAccess(ctx, sqlc.WorkspaceAccessParams{GroupID: group.group, UserID: group.user})
	if err != nil {
		return workspaceFile{}, workspaceMissing(err)
	}
	if !access.IsOwner {
		return workspaceFile{}, workspaceOwnerOnly
	}
	if access.Archived {
		return workspaceFile{}, readOnlyWorkspace
	}
	name, err := url.PathUnescape(r.Header.Get("X-Project-Filename"))
	if err != nil || !utf8.ValidString(name) || strings.TrimSpace(name) == "" || name == "." || name == ".." ||
		utf8.RuneCountInString(name) > 255 || strings.ContainsAny(name, "/\\\x00\r\n") {
		return workspaceFile{}, resource.Invalid("项目文件名无效")
	}
	if r.ContentLength > maxUploadBytes {
		return workspaceFile{}, fileTooLarge
	}
	select {
	case s.uploads <- struct{}{}:
		defer func() { <-s.uploads }()
	default:
		return workspaceFile{}, uploadsBusy
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxUploadBytes))
	var over *http.MaxBytesError
	if errors.As(err, &over) {
		return workspaceFile{}, fileTooLarge
	}
	if err != nil {
		return workspaceFile{}, err
	}
	if len(body) == 0 {
		return workspaceFile{}, resource.Invalid("项目文件为空")
	}
	return s.storeFile(ctx, group, name, body)
}

func (s *Service) storeFile(ctx context.Context, group scope, name string, body []byte) (workspaceFile, error) {
	id := uuid.NewV7().String()
	key := fileKey(group.group, id)
	if err := s.storage.Put(ctx, key, body, fileMime); err != nil {
		return workspaceFile{}, err
	}
	var row sqlc.ProjectChatFile
	err := s.writeWorkspace(ctx, group, true, func(q *sqlc.Queries, _ bool) error {
		var err error
		row, err = q.InsertWorkspaceFile(ctx, sqlc.InsertWorkspaceFileParams{
			ID: id, GroupID: group.group, Name: name, SizeBytes: int64(len(body)), UploadedBy: &group.user,
		})
		return err
	})
	if err != nil {
		// Verify an ambiguous commit before removing its staged object.
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_, lookupErr := sqlc.New(s.pool).GetWorkspaceFile(cleanup, sqlc.GetWorkspaceFileParams{GroupID: group.group, ID: id})
		if errors.Is(lookupErr, pgx.ErrNoRows) {
			if cleanupErr := s.storage.Delete(cleanup, key); cleanupErr != nil {
				slog.WarnContext(cleanup, "project file cleanup failed", "file_id", id, "error", cleanupErr)
			}
		}
	}
	return asFile(row), err
}

func (s *Service) downloadFile(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	group, id, err := fileScope(ctx)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	var row sqlc.ProjectChatFile
	err = s.readWorkspace(ctx, group, func(q *sqlc.Queries, _ sqlc.WorkspaceAccessRow) error {
		var err error
		row, err = q.GetWorkspaceFile(ctx, sqlc.GetWorkspaceFileParams{GroupID: group.group, ID: id})
		return workspaceMissing(err)
	})
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	reader, err := s.storage.Get(ctx, fileKey(group.group, id))
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	defer reader.Close()
	w.Header().Set("Content-Type", fileMime)
	w.Header().Set("Content-Length", strconv.FormatInt(row.SizeBytes, 10))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": row.Name}))
	if _, err := io.CopyN(w, reader, row.SizeBytes); err != nil && ctx.Err() == nil {
		slog.WarnContext(ctx, "project file download interrupted", "file_id", id, "error", err)
	}
}

func fileScope(ctx context.Context) (scope, string, error) {
	group, err := requestScope(ctx)
	if err != nil {
		return group, "", err
	}
	id, err := projectItemID(ctx, "fileId")
	return group, id, err
}

func (s *Service) deleteFile(ctx context.Context, _ struct{}) (map[string]bool, error) {
	group, id, err := fileScope(ctx)
	if err != nil {
		return nil, err
	}
	// After storage has deleted the object, a disconnected client must not
	// interrupt the catalog commit. Keep this cleanup bounded.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	err = s.writeWorkspace(ctx, group, true, func(q *sqlc.Queries, _ bool) error {
		_, err := q.GetWorkspaceFile(ctx, sqlc.GetWorkspaceFileParams{GroupID: group.group, ID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		removeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if err := s.storage.Delete(removeCtx, fileKey(group.group, id)); err != nil {
			return err
		}
		return q.DeleteWorkspaceFile(ctx, sqlc.DeleteWorkspaceFileParams{GroupID: group.group, ID: id})
	})
	return map[string]bool{"deleted": err == nil}, err
}
