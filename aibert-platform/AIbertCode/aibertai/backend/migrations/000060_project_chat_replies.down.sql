DO $$ BEGIN
    IF EXISTS (SELECT FROM project_chat_messages WHERE bot_author_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Removing bot attribution would present stored companion replies as human messages';
    END IF;
END $$;

DROP VIEW project_chat_execution_authority;
DROP TABLE project_chat_executions;
ALTER TABLE project_chat_messages DROP COLUMN bot_author_id;
ALTER TABLE project_chat_group_actors DROP COLUMN access_revision, DROP COLUMN guest_access;
