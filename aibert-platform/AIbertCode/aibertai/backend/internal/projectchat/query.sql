-- name: ListActors :many
SELECT id, external_id, name
FROM project_chat_actors WHERE owner_id = $1 ORDER BY id;

-- name: SaveActor :one
INSERT INTO project_chat_actors (owner_id, external_id, name) VALUES ($1, $2, $3)
ON CONFLICT (owner_id, external_id) DO UPDATE SET name = excluded.name
RETURNING id;

-- name: RenameActor :execrows
UPDATE project_chat_actors SET name = $3 WHERE id = $1 AND owner_id = $2;

-- name: FindJoinedGroup :one
SELECT g.* FROM project_chat_groups g
JOIN project_chat_members m ON m.group_id = g.id
WHERE g.id = $1 AND m.user_id = $2;

-- name: LockJoinedGroup :one
SELECT g.id FROM project_chat_groups g
JOIN project_chat_members m ON m.group_id = g.id
WHERE g.id = $1 AND m.user_id = $2
FOR UPDATE OF g;

-- name: ListJoinedGroups :many
SELECT g.* FROM project_chat_groups g
JOIN project_chat_members m ON m.group_id = g.id
WHERE m.user_id = $1 AND (sqlc.narg(after_id)::uuid IS NULL OR g.id > sqlc.narg(after_id)::uuid)
ORDER BY g.id LIMIT sqlc.arg(page_size);

-- name: CreateGroup :one
INSERT INTO project_chat_groups (owner_id, created_by, operation_id, name) VALUES ($1, $1, $2, $3)
ON CONFLICT (created_by, operation_id) DO NOTHING
RETURNING id;

-- name: FindGroupByOperation :one
SELECT id FROM project_chat_groups WHERE created_by = $1 AND operation_id = $2;

-- name: AddGroupOwner :exec
INSERT INTO project_chat_members (group_id, user_id, role) VALUES ($1, $2, 'owner');

-- name: AddOwnedGroupActor :execrows
INSERT INTO project_chat_group_actors (group_id, actor_id)
SELECT sqlc.arg(group_id)::uuid, id FROM project_chat_actors
WHERE id = sqlc.arg(actor_id)::uuid AND owner_id = sqlc.arg(owner_id)::uuid;

-- name: ListGroupMembers :many
SELECT u.id, 'human'::text AS kind, u.name, m.role, u.id::text AS owner_actor_id, ''::text AS owner_name,
       'none'::text AS guest_access, 1::integer AS access_revision
FROM project_chat_members m JOIN users u ON u.id = m.user_id
WHERE m.group_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL
UNION ALL
SELECT a.id, 'bot'::text, a.name, 'member'::text, u.id::text, u.name, ga.guest_access, ga.access_revision
FROM project_chat_group_actors ga
JOIN project_chat_actors a ON a.id = ga.actor_id
JOIN users u ON u.id = a.owner_id
JOIN project_chat_members m ON m.group_id = ga.group_id AND m.user_id = u.id
WHERE ga.group_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL
ORDER BY 2 DESC, 3, 1;

-- name: ListInviteCandidates :many
SELECT u.id, u.name
FROM users u
WHERE u.status = 'active' AND u.deleted_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM project_chat_members m WHERE m.group_id = sqlc.arg(group_id)::uuid AND m.user_id = u.id
  )
  AND CASE WHEN sqlc.narg(employee_id)::uuid IS NOT NULL THEN u.id = sqlc.narg(employee_id)::uuid
    ELSE strpos(lower(u.name), lower(sqlc.arg(search)::text)) > 0 END
  AND (sqlc.narg(after_id)::uuid IS NULL OR (u.name, u.id) > (
    SELECT c.name, c.id FROM users c WHERE c.id = sqlc.narg(after_id)::uuid
  ))
ORDER BY u.name, u.id
LIMIT sqlc.arg(page_size);

-- name: AddActiveEmployee :one
WITH employee AS (
  SELECT id FROM users WHERE id = sqlc.arg(user_id)::uuid
    AND status = 'active' AND deleted_at IS NULL FOR SHARE
), joined AS (
  INSERT INTO project_chat_members (group_id, user_id, role)
  SELECT sqlc.arg(group_id)::uuid, id, 'member' FROM employee
  ON CONFLICT DO NOTHING RETURNING user_id
)
SELECT EXISTS(SELECT 1 FROM employee) AS eligible, EXISTS(SELECT 1 FROM joined) AS added;

-- name: UpdateGroup :exec
UPDATE project_chat_groups
SET name = coalesce(sqlc.narg(name)::text, name), topic = coalesce(sqlc.narg(topic)::text, topic),
    description = coalesce(sqlc.narg(description)::text, description),
    response_mode = coalesce(sqlc.narg(response_mode)::text, response_mode),
    speaking_mode = coalesce(sqlc.narg(speaking_mode)::text, speaking_mode),
    archived = coalesce(sqlc.narg(archived)::boolean, archived),
    revision = revision + 1, head = head + 1, updated_at = now()
WHERE id = sqlc.arg(id);

-- name: AddGroupActor :exec
INSERT INTO project_chat_group_actors (group_id, actor_id) VALUES ($1, $2)
ON CONFLICT DO NOTHING;

-- name: IsActorOwner :one
SELECT EXISTS(SELECT FROM project_chat_actors WHERE id = $1 AND owner_id = $2);

-- name: RemoveGroupMember :execrows
DELETE FROM project_chat_members WHERE group_id = $1 AND user_id = $2 AND role = 'member';

-- name: RemoveGroupActorsByOwner :exec
DELETE FROM project_chat_group_actors ga USING project_chat_actors a
WHERE ga.group_id = $1 AND ga.actor_id = a.id AND a.owner_id = $2;

-- name: RemoveGroupActor :exec
DELETE FROM project_chat_group_actors WHERE group_id = $1 AND actor_id = $2;

-- name: BumpGroupRevision :exec
UPDATE project_chat_groups SET head = head + 1, revision = revision + 1, updated_at = now() WHERE id = $1;

-- name: GetMessage :one
SELECT sqlc.embed(m), (SELECT count(*) FROM project_chat_messages replies
                     WHERE replies.group_id = m.group_id AND replies.thread_root_id = m.id)::bigint AS reply_count
FROM project_chat_messages m WHERE m.group_id = $1 AND m.id = $2;

-- name: ListMessages :many
SELECT sqlc.embed(m), (SELECT count(*) FROM project_chat_messages replies
                     WHERE replies.group_id = m.group_id AND replies.thread_root_id = m.id)::bigint AS reply_count
FROM project_chat_messages m
WHERE m.group_id = sqlc.arg(group_id)
  AND (sqlc.arg(include_all)::boolean OR m.thread_root_id IS NOT DISTINCT FROM sqlc.narg(root_id)::uuid)
  AND (sqlc.narg(after_seq)::bigint IS NULL OR m.seq > sqlc.narg(after_seq)::bigint)
  AND (sqlc.narg(before_seq)::bigint IS NULL OR m.seq < sqlc.narg(before_seq)::bigint)
  AND (sqlc.narg(from_time)::timestamptz IS NULL OR m.created_at >= sqlc.narg(from_time)::timestamptz)
  AND (sqlc.narg(until_time)::timestamptz IS NULL OR m.created_at < sqlc.narg(until_time)::timestamptz)
ORDER BY m.seq DESC LIMIT sqlc.arg(page_size);

-- name: ListMessageChanges :many
SELECT sqlc.embed(m), (SELECT count(*) FROM project_chat_messages replies
                     WHERE replies.group_id = m.group_id AND replies.thread_root_id = m.id)::bigint AS reply_count
FROM project_chat_messages m
WHERE m.group_id = sqlc.arg(group_id) AND m.seq > sqlc.arg(after_seq)
ORDER BY m.seq LIMIT sqlc.arg(page_size);

-- name: GetRead :one
SELECT read_seq FROM project_chat_members WHERE group_id = $1 AND user_id = $2;

-- name: FindMessageByOperation :one
SELECT id FROM project_chat_messages WHERE group_id = $1 AND author_id = $2 AND operation_id = $3;

-- name: CreateMessage :one
INSERT INTO project_chat_messages (group_id, author_id, author_name, operation_id, seq, content, mentions, thread_root_id, bot_author_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id;

-- name: SetGroupHead :exec
UPDATE project_chat_groups SET head = $2, updated_at = now() WHERE id = $1;

-- name: MarkRead :one
UPDATE project_chat_members m SET read_seq = greatest(m.read_seq, least(g.head, sqlc.arg(read_seq)::bigint))
FROM project_chat_groups g WHERE m.group_id = g.id AND g.id = sqlc.arg(group_id) AND m.user_id = sqlc.arg(user_id)
RETURNING m.read_seq;

-- name: CreateInvite :one
INSERT INTO project_chat_invites (token, group_id, issuer_id, operation_id) VALUES ($1, $2, $3, $4)
ON CONFLICT (group_id, issuer_id, operation_id) DO UPDATE SET operation_id = excluded.operation_id
WHERE project_chat_invites.revoked_at IS NULL AND project_chat_invites.expires_at > now()
RETURNING token, expires_at;

-- name: ReadInvite :one
SELECT g.id AS group_id, g.name, u.name AS inviter_name, i.expires_at
FROM project_chat_invites i
JOIN project_chat_groups g ON g.id = i.group_id
JOIN users u ON u.id = i.issuer_id
WHERE i.token = $1 AND NOT g.archived AND g.owner_id = i.issuer_id AND i.revoked_at IS NULL AND i.expires_at > now()
  AND u.status = 'active' AND u.deleted_at IS NULL;

-- name: HasGroupMember :one
SELECT EXISTS(SELECT FROM project_chat_members WHERE group_id = $1 AND user_id = $2);

-- name: LockGroup :one
SELECT id FROM project_chat_groups WHERE id = $1 FOR UPDATE;

-- name: JoinGroup :execrows
INSERT INTO project_chat_members (group_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING;

-- name: RevokeInvite :execrows
UPDATE project_chat_invites SET revoked_at = coalesce(revoked_at, now()) WHERE token = $1 AND group_id = $2;

-- name: ListGroupHeads :many
SELECT m.group_id, g.head
FROM project_chat_members m JOIN project_chat_groups g ON g.id = m.group_id
WHERE m.user_id = sqlc.arg(user_id) AND m.group_id::text = ANY(sqlc.arg(group_ids)::text[]);

-- name: ActorMembershipDigest :one
SELECT md5(coalesce(string_agg(group_id::text, ',' ORDER BY group_id), ''))::text
FROM project_chat_members WHERE user_id = $1;

-- name: SetBotAccess :execrows
UPDATE project_chat_group_actors
SET guest_access = sqlc.arg(access), access_revision = access_revision + 1
WHERE group_id = sqlc.arg(group_id) AND actor_id = sqlc.arg(bot_id) AND access_revision = sqlc.arg(revision);

-- name: CancelGroupExecutions :exec
UPDATE project_chat_executions SET status = 'cancelled', updated_at = now()
WHERE group_id = sqlc.arg(group_id) AND status IN ('queued', 'running')
AND (sqlc.narg(bot_id)::uuid IS NULL OR bot_id = sqlc.narg(bot_id)::uuid);

-- name: QueueMentionedExecutions :exec
INSERT INTO project_chat_executions (group_id, source_message_id, bot_id, requester_id, context_seq, access_revision)
SELECT ga.group_id, sqlc.arg(message_id)::uuid, ga.actor_id, sqlc.arg(requester_id)::uuid, sqlc.arg(context_seq)::bigint, ga.access_revision
FROM project_chat_group_actors ga
JOIN project_chat_actors a ON a.id = ga.actor_id
JOIN project_chat_members owner ON owner.group_id = ga.group_id AND owner.user_id = a.owner_id
JOIN users u ON u.id = a.owner_id AND u.status = 'active' AND u.deleted_at IS NULL
WHERE ga.group_id = sqlc.arg(group_id)::uuid AND ga.actor_id = ANY(sqlc.arg(mentions)::uuid[])
AND (a.owner_id = sqlc.arg(requester_id)::uuid OR ga.guest_access = 'chat');

-- name: ExecutionAvailability :many
SELECT a.id, EXISTS (
    SELECT FROM project_chat_executions e JOIN project_chat_execution_authority auth ON auth.id = e.id
    WHERE e.bot_id = a.id AND e.status = 'queued' AND e.deadline > now()
) AS pending
FROM project_chat_actors a WHERE a.owner_id = sqlc.arg(owner_id) AND a.id = ANY(sqlc.arg(bot_ids)::uuid[]);

-- name: FindExecutionToClaim :one
SELECT sqlc.embed(e) FROM project_chat_executions e
WHERE e.bot_id = sqlc.arg(bot_id)
AND (e.claim_operation = sqlc.arg(operation_id)::text OR (
    e.status = 'queued' AND e.deadline > now()
    AND (sqlc.narg(execution_id)::uuid IS NULL OR e.id = sqlc.narg(execution_id)::uuid)
    AND EXISTS (SELECT FROM project_chat_execution_authority auth WHERE auth.id = e.id AND auth.owner_id = sqlc.arg(owner_id))
))
ORDER BY (e.claim_operation IS NOT DISTINCT FROM sqlc.arg(operation_id)::text) DESC, e.deadline, e.id LIMIT 1;

-- name: ClaimExecution :one
UPDATE project_chat_executions e
SET status = 'running', claim_operation = sqlc.arg(operation_id), executor_id = sqlc.arg(executor_id),
    executor_grant_id = sqlc.arg(grant_id), deadline = statement_timestamp() + interval '60 seconds', updated_at = now()
WHERE e.id = sqlc.arg(id) AND e.status = 'queued' AND e.deadline > statement_timestamp()
AND EXISTS (SELECT FROM project_chat_execution_authority auth WHERE auth.id = e.id AND auth.owner_id = sqlc.arg(owner_id))
RETURNING e.*;

-- name: GetExecution :one
SELECT sqlc.embed(e), a.owner_id, a.name AS bot_name,
       EXISTS (SELECT FROM project_chat_execution_authority auth WHERE auth.id = e.id) AS authorized,
       (e.deadline <= statement_timestamp()) AS expired
FROM project_chat_executions e JOIN project_chat_actors a ON a.id = e.bot_id
WHERE e.group_id = $1 AND e.id = $2;

-- name: RenewExecution :execrows
UPDATE project_chat_executions SET deadline = statement_timestamp() + interval '60 seconds'
WHERE id = $1 AND deadline > statement_timestamp();

-- name: SettleExecution :exec
UPDATE project_chat_executions SET status = $2, terminal_operation = $3, updated_at = now() WHERE id = $1;

-- name: ListExecutions :many
SELECT sqlc.embed(e), (e.deadline <= now()) AS expired
FROM project_chat_executions e WHERE e.group_id = sqlc.arg(group_id)
AND (NOT sqlc.arg(failures_only)::boolean OR e.status = 'failed' OR (e.status IN ('queued', 'running') AND e.deadline <= now()))
AND (cardinality(sqlc.arg(source_ids)::uuid[]) = 0 OR e.source_message_id = ANY(sqlc.arg(source_ids)::uuid[]))
ORDER BY e.context_seq DESC, e.id LIMIT 500;

-- name: FindAttachmentUpload :one
SELECT * FROM project_chat_attachments
WHERE group_id = $1 AND uploaded_by = $2 AND operation_id = $3;

-- name: InsertAttachment :exec
INSERT INTO project_chat_attachments (id, group_id, uploaded_by, operation_id, name, mime_type, size_bytes, sha256)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8);

-- name: GetPendingAttachments :many
SELECT id, name FROM project_chat_attachments
WHERE group_id = $1 AND uploaded_by = $2 AND message_id IS NULL AND id = ANY(sqlc.arg(ids)::uuid[]);

-- name: BindAttachments :exec
UPDATE project_chat_attachments SET message_id = sqlc.arg(bound_message_id)::uuid
WHERE group_id = $1 AND uploaded_by = $2 AND message_id IS NULL AND id = ANY(sqlc.arg(ids)::uuid[]);

-- name: GetPublishedAttachment :one
SELECT a.name, a.mime_type, a.size_bytes
FROM project_chat_attachments a
JOIN project_chat_members m ON m.group_id = a.group_id
WHERE a.group_id = $1 AND a.id = $2 AND m.user_id = $3 AND a.message_id IS NOT NULL;

-- name: FindOwnershipRecipient :one
SELECT m.user_id FROM project_chat_members m
JOIN users u ON u.id = m.user_id
WHERE m.group_id = $1 AND m.user_id = $2 AND m.role = 'member'
  AND u.status = 'active' AND u.deleted_at IS NULL
FOR SHARE OF u;

-- name: TransferMemberOwnership :exec
UPDATE project_chat_members SET role = CASE WHEN user_id = sqlc.arg(recipient_id)::uuid THEN 'owner' ELSE 'member' END
WHERE group_id = $1 AND (role = 'owner' OR user_id = sqlc.arg(recipient_id)::uuid);

-- name: TransferGroupOwnership :exec
UPDATE project_chat_groups SET owner_id = $2, revision = revision + 1, head = head + 1, updated_at = now()
WHERE id = $1;

-- name: DissolveGroup :one
UPDATE project_chat_groups SET archived = true, dissolved_at = now(), revision = revision + 1,
    head = head + 1, updated_at = now()
WHERE id = $1
RETURNING revision, dissolved_at;

-- name: RevokeGroupInvites :exec
UPDATE project_chat_invites SET revoked_at = now() WHERE group_id = $1 AND revoked_at IS NULL;
