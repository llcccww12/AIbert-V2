-- name: ListPage :many
SELECT (g.owner_id = sqlc.arg(user_id))::boolean AS can_manage,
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

-- name: LockGroupOwner :one
SELECT (g.owner_id = sqlc.arg(user_id))::boolean AS can_manage
FROM project_chat_groups g
JOIN project_chat_members m ON m.group_id = g.id AND m.user_id = sqlc.arg(user_id)
JOIN users u ON u.id = m.user_id AND u.status = 'active' AND u.deleted_at IS NULL
WHERE g.id = sqlc.arg(group_id)
FOR UPDATE OF g;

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
