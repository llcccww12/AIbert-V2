DO $$
BEGIN
    IF EXISTS (SELECT FROM project_chat_groups) THEN
        RAISE EXCEPTION 'cannot roll back migration 57 while project chat groups exist';
    END IF;
END $$;

DROP TABLE project_chat_invites;
DROP TABLE project_chat_messages;
DROP TABLE project_chat_group_actors;
DROP TABLE project_chat_actors;
DROP TABLE project_chat_members;
DROP TABLE project_chat_groups;
