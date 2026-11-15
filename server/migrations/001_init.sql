-- Schema v1. Field names and enums follow contract/schemas. Applied by the server at startup
-- (internal/db), inside one transaction, so this file has no BEGIN/COMMIT.
-- No table holds raw sensitive content, and the HMAC hash_key is never stored here.

CREATE EXTENSION IF NOT EXISTS pgcrypto;  -- gen_random_uuid(), hmac() for the demo seed

-- ---------------------------------------------------------------- employees
CREATE TABLE employees (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name         TEXT        NOT NULL,
    email        TEXT        NOT NULL UNIQUE CHECK (email LIKE '%@%'),
    department   TEXT        NOT NULL,
    os_username  TEXT        NOT NULL UNIQUE,
    risk_score   SMALLINT    NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX employees_department_idx ON employees (department);

-- ---------------------------------------------------------------- agents
-- One row per sensor: desktop agent, browser extension, demo agent or EDR sensor.
CREATE TABLE agents (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind            TEXT        NOT NULL CHECK (kind IN ('agent', 'extension', 'demo', 'edr')),
    browser         TEXT        CHECK (browser IN ('chrome', 'edge')),
    employee_id     UUID        REFERENCES employees(id) ON DELETE SET NULL,
    hostname        TEXT        NOT NULL,
    os              TEXT        NOT NULL CHECK (os IN ('windows', 'macos', 'linux')),
    os_version      TEXT        NOT NULL DEFAULT '',
    agent_version   TEXT        NOT NULL,
    os_user         TEXT        NOT NULL,
    token_hash      TEXT        NOT NULL UNIQUE,      -- hex SHA-256 of the bearer token, never the token
    status          TEXT        NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'degraded')),
    detail          TEXT,                             -- reason when degraded, from the heartbeat
    queue_depth     INTEGER,
    policy_version  BIGINT,                           -- version last served to this sensor
    last_seen       TIMESTAMPTZ,
    registered_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT agents_browser_only_extension CHECK (browser IS NULL OR kind = 'extension'),
    -- contract: re-registering with the same hostname and os_user keeps the agent_id.
    -- kind is part of the key so an agent and an EDR sensor on one laptop stay separate.
    CONSTRAINT agents_identity_uniq UNIQUE (kind, hostname, os_user)
);

CREATE INDEX agents_employee_idx ON agents (employee_id);

-- ---------------------------------------------------------------- ai_tools
CREATE TABLE ai_tools (
    name         TEXT PRIMARY KEY,
    domains      TEXT[]      NOT NULL DEFAULT '{}',
    risk_rating  TEXT        NOT NULL CHECK (risk_rating IN ('low', 'medium', 'high')),
    sanctioned   BOOLEAN     NOT NULL DEFAULT false,   -- sanctioned tools score 0 tool points
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- domain → tool lookup: WHERE $1 = ANY(domains)
CREATE INDEX ai_tools_domains_gin ON ai_tools USING GIN (domains);

-- ---------------------------------------------------------------- events
CREATE TABLE events (
    event_id          UUID PRIMARY KEY,                -- from the sensor; duplicates are dropped
    seq               BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,  -- live feed: ?after_seq=
    agent_id          UUID        NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    employee_id       UUID        REFERENCES employees(id) ON DELETE SET NULL,
    occurred_at       TIMESTAMPTZ NOT NULL,
    received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    event_type        TEXT        NOT NULL CHECK (event_type IN (
                          'ai_access', 'dlp_match', 'upload', 'local_ai_exposed',
                          'agent_detected', 'taint_flow', 'canary_touch', 'local_model')),
    ai_tool           TEXT,                            -- soft link to ai_tools.name, no FK on purpose
    domain            TEXT,
    process           TEXT,                            -- null when the OS won't tell
    action_taken      TEXT        NOT NULL CHECK (action_taken IN ('logged', 'warned', 'redacted', 'blocked')),
    dlp_matches       JSONB       NOT NULL DEFAULT '[]'::jsonb,   -- [{"category":"iban","count":1}]
    redacted_snippet  VARCHAR(160),
    content_hash      TEXT        CHECK (content_hash ~ '^hmac:[0-9a-f]{64}$'),
    policy_version    BIGINT      NOT NULL,
    upload            JSONB,                           -- event_type upload
    local_ai          JSONB,                           -- event_type local_ai_exposed
    process_chain     TEXT[],                          -- EDR events
    evidence          JSONB,                           -- EDR events, at most 8 items
    severity          TEXT        NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    risk_score        SMALLINT    NOT NULL CHECK (risk_score BETWEEN 0 AND 100),
    CONSTRAINT events_dlp_matches_is_array CHECK (jsonb_typeof(dlp_matches) = 'array')
);

CREATE INDEX events_occurred_idx          ON events (occurred_at DESC);
CREATE INDEX events_severity_occurred_idx ON events (severity, occurred_at DESC);
CREATE INDEX events_employee_occurred_idx ON events (employee_id, occurred_at DESC);
CREATE INDEX events_agent_idx             ON events (agent_id);
CREATE INDEX events_ai_tool_idx           ON events (ai_tool, occurred_at DESC);
CREATE INDEX events_dlp_matches_gin       ON events USING GIN (dlp_matches jsonb_path_ops);

-- ---------------------------------------------------------------- alerts
-- One alert per high or critical event, created in the ingest transaction.
CREATE TABLE alerts (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id     UUID        NOT NULL UNIQUE REFERENCES events(event_id) ON DELETE CASCADE,
    status       TEXT        NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed', 'dismissed')),
    severity     TEXT        NOT NULL CHECK (severity IN ('high', 'critical')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    reviewed_by  TEXT,                                 -- free text until there is a login (D4)
    reviewed_at  TIMESTAMPTZ,
    note         VARCHAR(1000)
);

CREATE INDEX alerts_status_severity_idx ON alerts (status, severity, created_at DESC);

-- ---------------------------------------------------------------- policies
-- One global counter: every save takes nextval, so versions only go up across all scopes.
-- A sensor's policy_version is the highest version among the scopes that apply to it.
CREATE SEQUENCE policy_version_seq;

CREATE TABLE policies (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scope                 TEXT   NOT NULL CHECK (scope IN ('default', 'department', 'employee')),
    scope_id              TEXT,                        -- NULL for default, dept name, or employee uuid
    mode                  TEXT   CHECK (mode IN ('monitor', 'warn', 'redact', 'block')),  -- NULL = inherit
    fail_mode             TEXT   CHECK (fail_mode IN ('open', 'closed')),
    allowed_ai_tools      TEXT[],
    blocked_ai_tools      TEXT[],
    dlp_categories        TEXT[],
    coach_message         VARCHAR(280),
    approved_alternative  TEXT,                        -- OPEN in the contract; null = none / inherit
    version               BIGINT NOT NULL DEFAULT nextval('policy_version_seq'),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT policies_scope_id_chk CHECK ((scope = 'default') = (scope_id IS NULL)),
    -- the default policy defines every field, so resolution always has a fallback
    CONSTRAINT policies_default_full CHECK (scope <> 'default' OR (
        mode IS NOT NULL AND fail_mode IS NOT NULL AND allowed_ai_tools IS NOT NULL
        AND blocked_ai_tools IS NOT NULL AND dlp_categories IS NOT NULL AND coach_message IS NOT NULL)),
    CONSTRAINT policies_one_per_scope UNIQUE NULLS NOT DISTINCT (scope, scope_id)
);
