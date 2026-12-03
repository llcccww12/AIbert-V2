ALTER TABLE project_chat_group_actors
    ADD COLUMN guest_access text NOT NULL DEFAULT 'none' CHECK (guest_access IN ('none', 'chat')),
    ADD COLUMN access_revision integer NOT NULL DEFAULT 1;

ALTER TABLE project_chat_messages ADD COLUMN bot_author_id uuid REFERENCES project_chat_actors (id);

CREATE TABLE project_chat_executions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id uuid NOT NULL,
    source_message_id uuid NOT NULL,
    bot_id uuid NOT NULL,
    requester_id uuid NOT NULL,
    context_seq bigint NOT NULL,
    access_revision integer NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
    claim_operation text,
    executor_id text,
    executor_grant_id uuid,
    terminal_operation text,
    deadline timestamptz NOT NULL DEFAULT now() + interval '1 hour',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (group_id, source_message_id, bot_id),
    FOREIGN KEY (group_id, source_message_id) REFERENCES project_chat_messages (group_id, id) ON DELETE CASCADE,
    FOREIGN KEY (group_id, bot_id) REFERENCES project_chat_group_actors (group_id, actor_id) ON DELETE CASCADE,
    FOREIGN KEY (group_id, requester_id) REFERENCES project_chat_members (group_id, user_id) ON DELETE CASCADE
);

CREATE INDEX project_chat_executions_queue_idx ON project_chat_executions (bot_id, deadline) WHERE status = 'queued';
CREATE UNIQUE INDEX project_chat_executions_claim_idx ON project_chat_executions (bot_id, claim_operation) WHERE claim_operation IS NOT NULL;
CREATE INDEX project_chat_executions_room_idx ON project_chat_executions (group_id, context_seq DESC, id);

CREATE VIEW project_chat_execution_authority AS
SELECT e.id, a.owner_id
FROM project_chat_executions e
JOIN project_chat_groups g ON g.id = e.group_id AND NOT g.archived
JOIN project_chat_group_actors ga ON ga.group_id = e.group_id AND ga.actor_id = e.bot_id
    AND ga.access_revision = e.access_revision
JOIN project_chat_actors a ON a.id = e.bot_id
JOIN project_chat_members owner ON owner.group_id = e.group_id AND owner.user_id = a.owner_id
JOIN users u ON u.id = a.owner_id AND u.status = 'active' AND u.deleted_at IS NULL
JOIN users requester ON requester.id = e.requester_id AND requester.status = 'active' AND requester.deleted_at IS NULL
WHERE e.requester_id = a.owner_id OR ga.guest_access = 'chat';
