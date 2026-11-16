-- mcp_server events (contract T16 / agent A84): the desktop agent reports MCP servers found in AI
-- clients' config files. The event carries an "mcp" object: names, transport, command, package,
-- URL host, env variable NAMES and a secret_in_config flag. Never values or arguments.
-- Applied by the server at startup in one transaction, so no BEGIN/COMMIT here.
-- The server's validation (internal/contract) still has to accept mcp_server: Go team.

ALTER TABLE events DROP CONSTRAINT events_event_type_check;
ALTER TABLE events ADD CONSTRAINT events_event_type_check CHECK (event_type IN (
    'ai_access', 'dlp_match', 'upload', 'local_ai_exposed', 'mcp_server',
    'agent_detected', 'taint_flow', 'canary_touch', 'local_model'));

ALTER TABLE events ADD COLUMN mcp JSONB;                    -- event_type mcp_server only
ALTER TABLE events ADD CONSTRAINT events_mcp_only_for_mcp_server
    CHECK (mcp IS NULL OR (event_type = 'mcp_server' AND jsonb_typeof(mcp) = 'object'));
