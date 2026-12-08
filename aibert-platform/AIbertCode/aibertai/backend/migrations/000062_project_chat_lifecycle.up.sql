ALTER TABLE project_chat_groups ADD COLUMN created_by uuid REFERENCES users (id);
UPDATE project_chat_groups SET created_by = owner_id;
ALTER TABLE project_chat_groups
    ALTER COLUMN created_by SET NOT NULL,
    DROP CONSTRAINT project_chat_groups_owner_id_operation_id_key,
    ADD UNIQUE (created_by, operation_id),
    ADD COLUMN dissolved_at timestamptz,
    ADD CONSTRAINT project_chat_groups_dissolved_is_archived CHECK (dissolved_at IS NULL OR archived);
