CREATE TABLE project_chat_tasks (
    id uuid PRIMARY KEY,
    group_id uuid NOT NULL REFERENCES project_chat_groups(id) ON DELETE CASCADE,
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
    description text NOT NULL DEFAULT '' CHECK (octet_length(description) <= 6000),
    assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
    status text NOT NULL CHECK (status IN ('todo', 'doing', 'done')),
    due_date date,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_chat_tasks_group_idx ON project_chat_tasks(group_id, id DESC);
CREATE INDEX project_chat_tasks_assignee_idx ON project_chat_tasks(group_id, assignee_id, id DESC);

CREATE TABLE project_chat_files (
    id uuid PRIMARY KEY,
    group_id uuid NOT NULL REFERENCES project_chat_groups(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 255),
    size_bytes bigint NOT NULL CHECK (size_bytes > 0),
    uploaded_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_chat_files_group_idx ON project_chat_files(group_id, id DESC);
CREATE INDEX project_chat_messages_group_created_idx ON project_chat_messages(group_id, created_at, seq);
