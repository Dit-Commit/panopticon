-- +goose Up
CREATE EXTENSION IF NOT EXISTS pgcrypto;  -- gen_random_uuid()

-- ---------------------------------------------------------------- employees
CREATE TABLE IF NOT EXISTS employees (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name         TEXT        NOT NULL,
    email        TEXT        NOT NULL UNIQUE CHECK (email LIKE ('%@%')),
    department   TEXT        NOT NULL,
    os_username  TEXT        UNIQUE,
    risk_score   SMALLINT    NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- agents
CREATE TABLE IF NOT EXISTS agents (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id    UUID REFERENCES employees(id) ON DELETE CASCADE,
    hostname       TEXT        NOT NULL,
    os             TEXT        NOT NULL CHECK (os IN ('windows', 'macos', 'linux')),
    os_version     TEXT,
    agent_version  TEXT        NOT NULL,
    os_user        TEXT,
    token_hash     TEXT        NOT NULL UNIQUE,            -- hex SHA-256 of the bearer token, never the token
    hash_key       BYTEA,                                  -- proposal: HMAC key for content_hash
    status         TEXT        NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'degraded')),
    last_seen      TIMESTAMPTZ,
    registered_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- ai_tools
CREATE TABLE IF NOT EXISTS ai_tools (
    name         TEXT PRIMARY KEY,                         
    domains      TEXT[]  NOT NULL DEFAULT '{}',
    risk_rating  INTEGER    NOT NULL CHECK (risk_rating BETWEEN 0 AND 100),
    sanctioned   BOOLEAN NOT NULL DEFAULT false            -- sanctioned tools score 0 tool points
);

-- ingest maps a domain to its tool with: WHERE domain = ANY(domains)
CREATE INDEX IF NOT EXISTS ai_tools_domains_gin ON ai_tools USING GIN (domains);

-- ---------------------------------------------------------------- events
CREATE TABLE IF NOT EXISTS events (
    event_id          UUID PRIMARY KEY,         
    agent_id          UUID        NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    employee_id       UUID        REFERENCES employees(id) ON DELETE SET NULL,
    occurred_at       TIMESTAMPTZ NOT NULL,
    received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    event_type        TEXT        NOT NULL CHECK (event_type IN ('ai_access', 'dlp_match', 'upload', 'local_ai_exposed')),
    ai_tool           TEXT,                                -- soft link to ai_tools.name, no FK on purpose
    domain            TEXT,
    process           TEXT,                                -- nullable (macOS without root)
    action_taken      TEXT        NOT NULL CHECK (action_taken IN ('logged', 'warned', 'redacted', 'blocked','still_pending')),
    dlp_matches       JSONB       NOT NULL DEFAULT '[]'::jsonb,   -- [{"category":"iban","count":1}]
    redacted_snippet  VARCHAR(160),
    content_hash      TEXT,
    policy_version    BIGINT,
    severity          TEXT        NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    risk_score        SMALLINT    NOT NULL CHECK (risk_score BETWEEN 0 AND 100),
    CONSTRAINT dlp_matches_is_array CHECK (jsonb_typeof(dlp_matches) = 'array')
);

CREATE INDEX IF NOT EXISTS events_occurred_idx          ON events (occurred_at DESC);
CREATE INDEX IF NOT EXISTS events_severity_occurred_idx ON events (severity, occurred_at DESC);
CREATE INDEX IF NOT EXISTS events_employee_occurred_idx ON events (employee_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS events_agent_idx             ON events (agent_id);
CREATE INDEX IF NOT EXISTS events_dlp_matches_gin       ON events USING GIN (dlp_matches jsonb_path_ops);

-- ---------------------------------------------------------------- alerts
CREATE TABLE IF NOT EXISTS alerts (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id     UUID        NOT NULL UNIQUE REFERENCES events(event_id) ON DELETE CASCADE,  -- 1:1
    status       TEXT        NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed', 'dismissed')),
    severity     TEXT        NOT NULL CHECK (severity IN ('high', 'critical')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    reviewed_by  TEXT,
    reviewed_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS alerts_status_severity_idx ON alerts (status, severity);

-- ---------------------------------------------------------------- policies
-- One global counter: every save takes nextval, so versions only go up across all scopes.
CREATE SEQUENCE IF NOT EXISTS policy_version_seq;

CREATE TABLE IF NOT EXISTS policies (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scope             TEXT   NOT NULL CHECK (scope IN ('default', 'department', 'employee')),
    scope_id          TEXT,                                -- NULL for default, dept name, or employee uuid
    mode              TEXT,                                -- NULL = inherit from a less specific scope
    fail_mode         TEXT,
    allowed_ai_tools  TEXT[],
    blocked_ai_tools  TEXT[],
    dlp_categories    TEXT[],
    version           BIGINT NOT NULL DEFAULT nextval('policy_version_seq'),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT policies_mode_chk      CHECK (mode IS NULL OR mode IN ('monitor', 'warn', 'redact', 'block')),
    CONSTRAINT policies_fail_mode_chk CHECK (fail_mode IS NULL OR fail_mode IN ('open', 'closed')),
    CONSTRAINT policies_scope_id_chk  CHECK ((scope = 'default') = (scope_id IS NULL)),
    -- the default policy must define every field, so resolution always has a fallback
    CONSTRAINT policies_default_full  CHECK (scope <> 'default' OR (mode IS NOT NULL AND fail_mode IS NOT NULL
                                             AND allowed_ai_tools IS NOT NULL AND blocked_ai_tools IS NOT NULL
                                             AND dlp_categories IS NOT NULL)),
    CONSTRAINT policies_one_per_scope UNIQUE NULLS NOT DISTINCT (scope, scope_id)
);

COMMIT;

-- +goose Down
DROP TABLE IF EXISTS policies;
DROP SEQUENCE IF EXISTS policy_version_seq;
DROP TABLE IF EXISTS alerts;
DROP TABLE IF EXISTS events;
DROP TABLE IF EXISTS ai_tools;
DROP TABLE IF EXISTS agents;
DROP TABLE IF EXISTS employees;
