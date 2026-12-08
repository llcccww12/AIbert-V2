CREATE TABLE project_chat_attachments (
    id uuid PRIMARY KEY,
    group_id uuid NOT NULL REFERENCES project_chat_groups (id) ON DELETE CASCADE,
    uploaded_by uuid NOT NULL REFERENCES users (id),
    operation_id text NOT NULL,
    name text NOT NULL,
    mime_type text NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 26214400),
    sha256 text NOT NULL,
    message_id uuid,
    UNIQUE (group_id, uploaded_by, operation_id),
    FOREIGN KEY (group_id, message_id) REFERENCES project_chat_messages (group_id, id) ON DELETE CASCADE
);

CREATE INDEX project_chat_attachments_message_idx ON project_chat_attachments (group_id, message_id);
