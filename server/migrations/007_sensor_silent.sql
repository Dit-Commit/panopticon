-- sensor_silent events (contract common.schema.json#/$defs/event_type): created by the server's
-- silent-sensor job, never sent by sensors. agents.silent_since marks a sensor already reported
-- silent, so one silence gives one event; heartbeat and ingest clear it.

ALTER TABLE events DROP CONSTRAINT events_event_type_check;
ALTER TABLE events ADD CONSTRAINT events_event_type_check CHECK (event_type IN (
    'ai_access', 'dlp_match', 'upload', 'local_ai_exposed', 'mcp_server',
    'agent_detected', 'taint_flow', 'canary_touch', 'local_model', 'sensor_silent'));

ALTER TABLE agents ADD COLUMN silent_since TIMESTAMPTZ;
