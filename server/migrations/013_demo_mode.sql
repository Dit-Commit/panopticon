-- Live runtime toggle for hiding sample-organisation and demo-sensor data without wiping Postgres.
-- Default show_demo = 'true' so a fresh clone shows the full demo environment out of the box.
CREATE TABLE IF NOT EXISTS app_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

INSERT INTO app_settings (key, value) VALUES ('show_demo', 'true')
ON CONFLICT (key) DO NOTHING;

ALTER TABLE employees ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE agents    ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE events    ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ai_tools  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

-- Backfill existing demo/sample-organisation rows idempotently.
UPDATE employees
SET is_demo = TRUE
WHERE os_username LIKE 'netemployee%'
   OR lower(coalesce(os_username, '')) = 'demo'
   OR lower(department) = 'demo';

UPDATE agents
SET is_demo = TRUE
WHERE demo_status IS NOT NULL
   OR kind = 'demo'
   OR lower(hostname) LIKE 'demo%'
   OR lower(hostname) LIKE '%agent-sim%'
   OR lower(os_user) = 'demo'
   OR employee_id IN (SELECT id FROM employees WHERE is_demo);

UPDATE events
SET is_demo = TRUE
WHERE agent_id IN (SELECT id FROM agents WHERE is_demo)
   OR employee_id IN (SELECT id FROM employees WHERE is_demo);

UPDATE ai_tools
SET is_demo = TRUE
WHERE name IN ('Mock AI', 'Demo Writing Assistant', 'Demo Translator')
   OR domains && ARRAY['mock-ai', 'demo-writer', 'demo-translate'];

CREATE INDEX IF NOT EXISTS idx_events_real_occurred
    ON events (occurred_at DESC, seq DESC)
    WHERE NOT is_demo;
