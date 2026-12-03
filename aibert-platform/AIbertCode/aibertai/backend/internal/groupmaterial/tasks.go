package groupmaterial

import (
	"context"
	"net/http"
	"strings"
	"time"
	"uuid"

	"aibertai.local/backend/internal/groupmaterial/sqlc"
	"aibertai.local/backend/internal/resource"
	"aibertai.local/backend/internal/web"
	"github.com/jackc/pgx/v5/pgtype"
)

const maxTaskDescription = 6000

type taskFields struct {
	Title       string  `json:"title"`
	Description string  `json:"description"`
	AssigneeID  *string `json:"assigneeId"`
	Status      string  `json:"status"`
	DueDate     string  `json:"dueDate"`
}

type workspaceTask struct {
	taskFields
	ID        string    `json:"id"`
	Revision  int64     `json:"revision"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type taskPage struct {
	Tasks      []workspaceTask `json:"tasks"`
	CanManage  bool            `json:"canManage"`
	Archived   bool            `json:"archived"`
	NextCursor string          `json:"nextCursor,omitempty"`
}

type taskEdit struct {
	taskFields
	revisionInput
}

type taskMove struct {
	revisionInput
	Status string `json:"status"`
}

func asTask(row sqlc.ProjectChatTask) workspaceTask {
	dueDate := ""
	if row.DueDate.Valid {
		dueDate = row.DueDate.Time.Format(time.DateOnly)
	}
	return workspaceTask{
		ID: row.ID, Revision: row.Revision, UpdatedAt: row.UpdatedAt,
		taskFields: taskFields{Title: row.Title, Description: row.Description, AssigneeID: row.AssigneeID, Status: row.Status, DueDate: dueDate},
	}
}

func (s *Service) listTasks(ctx context.Context, r *http.Request) (taskPage, error) {
	group, err := requestScope(ctx)
	if err != nil {
		return taskPage{}, err
	}
	cursor, err := workspaceCursor(r.URL.Query().Get("before"))
	if err != nil {
		return taskPage{}, err
	}
	filter := r.URL.Query().Get("assignee")
	var assignee *string
	switch filter {
	case "mine":
		assignee = &group.user
	case "", "unassigned":
	default:
		return taskPage{}, resource.Invalid("任务负责人筛选无效")
	}
	result := taskPage{Tasks: []workspaceTask{}}
	err = s.readWorkspace(ctx, group, func(q *sqlc.Queries, access sqlc.WorkspaceAccessRow) error {
		rows, err := q.ListWorkspaceTasks(ctx, sqlc.ListWorkspaceTasksParams{GroupID: group.group, BeforeID: cursor, FilterAssignee: filter != "", AssigneeID: assignee, PageLimit: pageSize + 1})
		if err != nil {
			return err
		}
		if len(rows) > pageSize {
			rows = rows[:pageSize]
			result.NextCursor = rows[pageSize-1].ID
		}
		result.Archived, result.CanManage = access.Archived, access.IsOwner && !access.Archived
		for _, row := range rows {
			result.Tasks = append(result.Tasks, asTask(row))
		}
		return nil
	})
	return result, err
}

func validTaskStatus(status string) bool {
	return status == "todo" || status == "doing" || status == "done"
}

func (f *taskFields) validate() (pgtype.Date, error) {
	f.Title = strings.TrimSpace(f.Title)
	if !validTitle(f.Title) || len(f.Description) > maxTaskDescription ||
		strings.ContainsRune(f.Description, 0) || !validTaskStatus(f.Status) {
		return pgtype.Date{}, resource.Invalid("任务标题、说明或状态无效")
	}
	if f.AssigneeID != nil {
		id, err := uuid.Parse(*f.AssigneeID)
		if err != nil {
			return pgtype.Date{}, resource.Invalid("任务负责人无效")
		}
		idString := id.String()
		f.AssigneeID = &idString
	}
	if f.DueDate == "" {
		return pgtype.Date{}, nil
	}
	value, err := time.Parse(time.DateOnly, f.DueDate)
	if err != nil {
		return pgtype.Date{}, resource.Invalid("任务截止日期无效")
	}
	return pgtype.Date{Time: value, Valid: true}, nil
}

func validateAssignee(ctx context.Context, q *sqlc.Queries, group scope, id *string) error {
	if id == nil {
		return nil
	}
	ok, err := q.ValidWorkspaceAssignee(ctx, sqlc.ValidWorkspaceAssigneeParams{GroupID: group.group, UserID: *id})
	if err != nil {
		return err
	}
	if !ok {
		return resource.Invalid("负责人必须是当前群成员")
	}
	return nil
}

func (s *Service) createTask(ctx context.Context, input taskFields) (workspaceTask, error) {
	return s.saveTask(ctx, input, "", 0)
}

func (s *Service) editTask(ctx context.Context, input taskEdit) (workspaceTask, error) {
	id, err := projectItemID(ctx, "taskId")
	if err != nil {
		return workspaceTask{}, err
	}
	return s.saveTask(ctx, input.taskFields, id, input.ExpectedRevision)
}

func (s *Service) saveTask(ctx context.Context, input taskFields, id string, revision int64) (workspaceTask, error) {
	group, err := requestScope(ctx)
	if err != nil {
		return workspaceTask{}, err
	}
	due, err := input.validate()
	if err != nil {
		return workspaceTask{}, err
	}
	var row sqlc.ProjectChatTask
	err = s.writeWorkspace(ctx, group, true, func(q *sqlc.Queries, _ bool) error {
		if err := validateAssignee(ctx, q, group, input.AssigneeID); err != nil {
			return err
		}
		if id == "" {
			var err error
			row, err = q.InsertWorkspaceTask(ctx, sqlc.InsertWorkspaceTaskParams{
				ID: uuid.NewV7().String(), GroupID: group.group, Title: input.Title, Description: input.Description,
				AssigneeID: input.AssigneeID, Status: input.Status, DueDate: due,
			})
			return err
		}
		current, err := getTask(ctx, q, group.group, id)
		if err != nil {
			return err
		}
		if revision != current.Revision {
			return staleVersion
		}
		row, err = q.UpdateWorkspaceTask(ctx, sqlc.UpdateWorkspaceTaskParams{
			ID: id, GroupID: group.group, Title: input.Title, Description: input.Description,
			AssigneeID: input.AssigneeID, Status: input.Status, DueDate: due,
		})
		return err
	})
	return asTask(row), err
}

func getTask(ctx context.Context, q *sqlc.Queries, group, id string) (sqlc.ProjectChatTask, error) {
	row, err := q.GetWorkspaceTask(ctx, sqlc.GetWorkspaceTaskParams{GroupID: group, ID: id})
	return row, workspaceMissing(err)
}

func (s *Service) changeTask(ctx context.Context, ownerOnly bool, revision int64, change func(*sqlc.Queries, scope, sqlc.ProjectChatTask) error) error {
	group, err := requestScope(ctx)
	if err != nil {
		return err
	}
	id, err := projectItemID(ctx, "taskId")
	if err != nil {
		return err
	}
	return s.writeWorkspace(ctx, group, ownerOnly, func(q *sqlc.Queries, owner bool) error {
		row, err := getTask(ctx, q, group.group, id)
		if err != nil {
			return err
		}
		if !owner && (row.AssigneeID == nil || *row.AssigneeID != group.user) {
			return workspaceOwnerOnly
		}
		if row.Revision != revision {
			return staleVersion
		}
		return change(q, group, row)
	})
}

func (s *Service) moveTask(ctx context.Context, input taskMove) (workspaceTask, error) {
	if !validTaskStatus(input.Status) {
		return workspaceTask{}, resource.Invalid("任务状态无效")
	}
	var updated sqlc.ProjectChatTask
	err := s.changeTask(ctx, false, input.ExpectedRevision, func(q *sqlc.Queries, group scope, current sqlc.ProjectChatTask) error {
		var err error
		updated, err = q.MoveWorkspaceTask(ctx, sqlc.MoveWorkspaceTaskParams{GroupID: group.group, ID: current.ID, Status: input.Status})
		return err
	})
	return asTask(updated), err
}

func (s *Service) deleteTask(ctx context.Context, input revisionInput) (map[string]bool, error) {
	err := s.changeTask(ctx, true, input.ExpectedRevision, func(q *sqlc.Queries, group scope, current sqlc.ProjectChatTask) error {
		return q.DeleteWorkspaceTask(ctx, sqlc.DeleteWorkspaceTaskParams{GroupID: group.group, ID: current.ID})
	})
	return map[string]bool{"deleted": err == nil}, err
}

func (s *Service) listTasksHTTP(w http.ResponseWriter, r *http.Request) {
	result, err := s.listTasks(r.Context(), r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	web.JSON(r.Context(), w, http.StatusOK, result)
}
