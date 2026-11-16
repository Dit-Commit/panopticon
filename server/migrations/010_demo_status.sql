-- DEMO ONLY. Marks the fake laptops of seed/demo.sql so a server job can keep their status
-- looking alive (jobs.DemoKeepalive, runs only with SEED_DEMO=true). Nothing talks to the server
-- for them: their tokens are thrown away at seed time.
--   'online'  : last_seen is refreshed every 30 s by the server (simulated);
--   'offline' : left alone (the seed's 5 laptops that are offline on purpose).
-- NULL for every real sensor. A real register into a seeded row clears it (api/register.go).
ALTER TABLE agents ADD COLUMN demo_status TEXT CHECK (demo_status IN ('online', 'offline'));

-- Databases seeded before this migration: the seed's laptops are NET-<OS>-<NNN> with os_user
-- netemployee<N>; every 10th was seeded offline. No effect on a database without the demo seed.
UPDATE agents
SET demo_status = CASE WHEN right(hostname, 3)::int % 10 = 0 THEN 'offline' ELSE 'online' END,
    detail      = CASE WHEN right(hostname, 3)::int % 10 = 0 THEN 'demo seed: offline on purpose'
                       ELSE 'demo seed: status simulated' END
WHERE hostname ~ '^NET-[A-Z]{3}-[0-9]{3}$' AND os_user LIKE 'netemployee%';
