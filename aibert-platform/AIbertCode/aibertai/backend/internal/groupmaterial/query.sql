-- name: ListPage :many
SELECT (g.owner_id = sqlc.arg(user_id) AND NOT g.archived)::boolean AS can_manage,
       coalesce(p.id::text, '')::text AS material_id,
       coalesce(p.title, '')::text AS title,
       coalesce(p.revision, 0)::bigint AS revision,
       coalesce(p.updated_at, 'epoch'::timestamptz)::timestamptz AS updated_at
FROM project_chat_groups g
JOIN project_chat_members m ON m.group_id = g.id AND m.user_id = sqlc.arg(user_id)
JOIN users u ON u.id = m.user_id AND u.status = 'active' AND u.deleted_at IS NULL
LEFT JOIN LATERAL (
    SELECT id, title, revision, updated_at FROM project_chat_materials
    WHERE group_id = g.id AND id < sqlc.arg(before_id)::uuid
    ORDER BY id DESC LIMIT sqlc.arg(page_limit)
) p ON true
WHERE g.id = sqlc.arg(group_id)
ORDER BY p.id DESC;

-- name: GetMaterial :one
SELECT p.id, p.group_id, p.title, p.body, p.revision, p.updated_at
FROM project_chat_groups g
JOIN project_chat_members m ON m.group_id = g.id AND m.user_id = sqlc.arg(user_id)
JOIN users u ON u.id = m.user_id AND u.status = 'active' AND u.deleted_at IS NULL
JOIN project_chat_materials p ON p.group_id = g.id
WHERE g.id = sqlc.arg(group_id) AND p.id = sqlc.arg(material_id);

-- name: CreateMaterial :one
INSERT INTO project_chat_materials (id, group_id, title, body)
VALUES (sqlc.arg(material_id), sqlc.arg(group_id), sqlc.arg(title), sqlc.arg(body))
RETURNING *;

-- name: GetRevision :one
SELECT revision FROM project_chat_materials WHERE group_id = sqlc.arg(group_id) AND id = sqlc.arg(material_id);

-- name: UpdateMaterial :one
UPDATE project_chat_materials SET title = sqlc.arg(title), body = sqlc.arg(body), revision = revision + 1, updated_at = now()
WHERE group_id = sqlc.arg(group_id) AND id = sqlc.arg(material_id)
RETURNING *;

-- name: DeleteMaterial :exec
DELETE FROM project_chat_materials WHERE group_id = sqlc.arg(group_id) AND id = sqlc.arg(material_id);

-- name: WorkspaceAccess :one
SELECT (g.owner_id = m.user_id)::boolean AS is_owner, g.archived
FROM project_chat_groups g
JOIN project_chat_members m ON m.group_id = g.id
JOIN users u ON u.id = m.user_id AND u.status = 'active' AND u.deleted_at IS NULL
WHERE g.id = sqlc.arg(group_id) AND m.user_id = sqlc.arg(user_id);

-- name: LockWorkspaceGroup :one
SELECT g.id
FROM project_chat_groups g
JOIN project_chat_members m ON m.group_id = g.id
JOIN users u ON u.id = m.user_id AND u.status = 'active' AND u.deleted_at IS NULL
WHERE g.id = sqlc.arg(group_id) AND m.user_id = sqlc.arg(user_id)
FOR UPDATE OF g;

-- name: ValidWorkspaceAssignee :one
SELECT EXISTS (
    SELECT FROM project_chat_members m
    JOIN users u ON u.id = m.user_id AND u.status = 'active' AND u.deleted_at IS NULL
    WHERE m.group_id = sqlc.arg(group_id) AND m.user_id = sqlc.arg(user_id)
)::boolean;

-- name: ListWorkspaceTasks :many
SELECT * FROM project_chat_tasks
WHERE group_id = sqlc.arg(group_id) AND id < sqlc.arg(before_id)::uuid
  AND (NOT sqlc.arg(filter_assignee)::boolean OR assignee_id IS NOT DISTINCT FROM sqlc.narg(assignee_id)::uuid)
ORDER BY id DESC LIMIT sqlc.arg(page_limit);

-- name: GetWorkspaceTask :one
SELECT * FROM project_chat_tasks WHERE group_id = $1 AND id = $2;

-- name: InsertWorkspaceTask :one
INSERT INTO project_chat_tasks (id, group_id, title, description, assignee_id, status, due_date)
VALUES (sqlc.arg(id), sqlc.arg(group_id), sqlc.arg(title), sqlc.arg(description), sqlc.narg(assignee_id), sqlc.arg(status), sqlc.narg(due_date))
RETURNING *;

-- name: UpdateWorkspaceTask :one
UPDATE project_chat_tasks SET title = sqlc.arg(title), description = sqlc.arg(description),
    assignee_id = sqlc.narg(assignee_id), status = sqlc.arg(status), due_date = sqlc.narg(due_date),
    revision = revision + 1, updated_at = now()
WHERE group_id = sqlc.arg(group_id) AND id = sqlc.arg(id) RETURNING *;

-- name: MoveWorkspaceTask :one
UPDATE project_chat_tasks SET status = sqlc.arg(status), revision = revision + 1, updated_at = now()
WHERE group_id = sqlc.arg(group_id) AND id = sqlc.arg(id) RETURNING *;

-- name: DeleteWorkspaceTask :exec
DELETE FROM project_chat_tasks WHERE group_id = $1 AND id = $2;

-- name: ListWorkspaceFiles :many
SELECT * FROM project_chat_files
WHERE group_id = sqlc.arg(group_id) AND id < sqlc.arg(before_id)::uuid
ORDER BY id DESC LIMIT sqlc.arg(page_limit);

-- name: GetWorkspaceFile :one
SELECT * FROM project_chat_files WHERE group_id = $1 AND id = $2;

-- name: InsertWorkspaceFile :one
INSERT INTO project_chat_files (id, group_id, name, size_bytes, uploaded_by)
VALUES ($1, $2, $3, $4, $5) RETURNING *;

-- name: DeleteWorkspaceFile :exec
DELETE FROM project_chat_files WHERE group_id = $1 AND id = $2;
