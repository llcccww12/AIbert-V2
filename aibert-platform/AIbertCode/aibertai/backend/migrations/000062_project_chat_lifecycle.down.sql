DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM project_chat_groups WHERE created_by <> owner_id OR dissolved_at IS NOT NULL) THEN
        RAISE EXCEPTION 'Cannot remove project chat lifecycle after groups have been transferred or dissolved';
    END IF;
END
$$;

ALTER TABLE project_chat_groups
    DROP CONSTRAINT project_chat_groups_dissolved_is_archived,
    DROP COLUMN dissolved_at,
    DROP COLUMN created_by,
    ADD UNIQUE (owner_id, operation_id);
