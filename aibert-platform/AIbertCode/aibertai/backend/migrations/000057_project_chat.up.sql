CREATE TABLE project_chat_groups (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES users (id),
    operation_id text NOT NULL,
    name text NOT NULL,
    topic text NOT NULL DEFAULT '',
    description text NOT NULL DEFAULT '',
    response_mode text NOT NULL DEFAULT 'mentioned' CHECK (response_mode IN ('all', 'mentioned')),
    speaking_mode text NOT NULL DEFAULT 'auto' CHECK (speaking_mode IN ('auto', 'sequential')),
    archived boolean NOT NULL DEFAULT false,
    revision integer NOT NULL DEFAULT 1,
    head bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id, operation_id)
);

CREATE TABLE project_chat_members (
    group_id uuid NOT NULL REFERENCES project_chat_groups (id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('owner', 'member')),
    read_seq bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, user_id)
);

CREATE INDEX project_chat_members_user_idx ON project_chat_members (user_id, group_id);

CREATE TABLE project_chat_actors (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    external_id text NOT NULL,
    name text NOT NULL,
    UNIQUE (owner_id, external_id)
);

CREATE TABLE project_chat_group_actors (
    group_id uuid NOT NULL REFERENCES project_chat_groups (id) ON DELETE CASCADE,
    actor_id uuid NOT NULL REFERENCES project_chat_actors (id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, actor_id)
);

CREATE TABLE project_chat_messages (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    group_id uuid NOT NULL REFERENCES project_chat_groups (id) ON DELETE CASCADE,
    author_id uuid NOT NULL REFERENCES users (id),
    author_name text NOT NULL,
    operation_id text NOT NULL,
    seq bigint NOT NULL,
    content jsonb NOT NULL,
    mentions text[] NOT NULL DEFAULT '{}',
    thread_root_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, seq),
    UNIQUE (group_id, id),
    UNIQUE (group_id, author_id, operation_id),
    FOREIGN KEY (group_id, thread_root_id) REFERENCES project_chat_messages (group_id, id)
);

CREATE INDEX project_chat_messages_thread_idx ON project_chat_messages (group_id, thread_root_id, seq DESC);

CREATE TABLE project_chat_invites (
    token text PRIMARY KEY,
    group_id uuid NOT NULL REFERENCES project_chat_groups (id) ON DELETE CASCADE,
    issuer_id uuid NOT NULL REFERENCES users (id),
    operation_id text NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
    revoked_at timestamptz,
    UNIQUE (group_id, issuer_id, operation_id)
);
