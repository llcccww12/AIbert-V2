CREATE TABLE project_chat_materials (
    id uuid PRIMARY KEY,
    group_id uuid NOT NULL REFERENCES project_chat_groups (id) ON DELETE CASCADE,
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
    body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 24000),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX project_chat_materials_group_page_idx ON project_chat_materials (group_id, id DESC);
