-- Demo seed: 50 fake employees, one agent each, 14 days of events.
-- 46 employees are "safe": they only open Microsoft Copilot (sanctioned, low severity).
-- 4 employees are risky: they pasted sensitive data into unapproved AI tools.
--   netemployee7   Finance      IBAN into ChatGPT
--   netemployee18  Engineering  API keys and source code into DeepSeek / ChatGPT
--   netemployee29  HR           AFM / AMKA into ChatGPT and Claude
--   netemployee41  Sales        card numbers into Gemini and Perplexity
--
-- ALL DATA IS SYNTHETIC. Nothing here identifies a real person:
--   * No table stores AFM, AMKA, phone, IBAN or card values. Events hold only the masked
--     snippet the agent would send, e.g. "*******42", so no full value exists to be real.
--   * Emails use example.com, a domain reserved for examples (RFC 2606), so no address can
--     belong to anyone.
--   * Agent tokens are random and are thrown away, so nobody can log in as a seed agent.
--   * random() is seeded, so every fresh database produces the same data.
-- Loaded by the server at startup only when SEED_DEMO=true, after the migrations.
-- Runs once: skipped if netemployee1 already exists.
-- Live status is simulated: the laptops' agents.demo_status is 'online' (the server's
-- jobs.DemoKeepalive refreshes last_seen every 30 s while SEED_DEMO=true) or 'offline' (every 10th,
-- left alone). Their detail says so on the Endpoints page. Real sensors never get a demo_status.
-- Also one real-agent target for the demo services (agent T25): employee "Demo Workstation"
-- (os_user "demo", department Demo) with a block policy for the six tier-1 categories (A105).

DO $$
DECLARE
    m_first TEXT[] := ARRAY['Γιώργος','Νίκος','Κώστας','Δημήτρης','Γιάννης','Παναγιώτης','Αλέξανδρος',
                            'Στέλιος','Θανάσης','Μιχάλης','Βασίλης','Χρήστος','Άρης'];
    f_first TEXT[] := ARRAY['Μαρία','Ελένη','Κατερίνα','Δήμητρα','Σοφία','Αναστασία','Χριστίνα',
                            'Ιωάννα','Βασιλική','Αγγελική','Νεφέλη','Δανάη'];
    m_last  TEXT[] := ARRAY['Παπαδόπουλος','Νικολάου','Γεωργίου','Οικονόμου','Αντωνίου','Μακρής',
                            'Βλάχος','Σταματόπουλος','Κωνσταντίνου','Αθανασίου','Ζαχαρίου','Ραφτόπουλος'];
    f_last  TEXT[] := ARRAY['Παπαδοπούλου','Νικολάου','Γεωργίου','Οικονόμου','Αντωνίου','Μακρή',
                            'Βλάχου','Σταματοπούλου','Κωνσταντίνου','Αθανασίου','Ζαχαρίου','Ραφτοπούλου'];
    depts   TEXT[] := ARRAY['Finance','Engineering','HR','Sales','Legal'];
    oses    TEXT[] := ARRAY['windows','windows','macos','linux'];
    i INT; k INT; full_name TEXT; dept TEXT; os_name TEXT; emp UUID; ag UUID; t TIMESTAMPTZ;
BEGIN
    -- Checked by login name, not email: databases seeded before the email change (migration 011)
    -- must still count as seeded, or a second run would hit the unique os_username.
    IF EXISTS (SELECT 1 FROM employees WHERE os_username = 'netemployee1') THEN
        RAISE NOTICE 'seed already applied, skipping';
        RETURN;
    END IF;

    PERFORM setseed(0.42);

    FOR i IN 1..50 LOOP
        -- k walks 0..25 separately for women and men; the pairing below never repeats a name
        IF i % 2 = 0 THEN
            k := i / 2;
            full_name := f_first[1 + k % 12] || ' ' || f_last[1 + (k * 5 + k / 12) % 12];
        ELSE
            k := (i - 1) / 2;
            full_name := m_first[1 + k % 13] || ' ' || m_last[1 + (k * 5 + k / 13) % 12];
        END IF;

        dept := CASE i WHEN 7 THEN 'Finance' WHEN 18 THEN 'Engineering'
                       WHEN 29 THEN 'HR'     WHEN 41 THEN 'Sales'
                       ELSE depts[1 + i % 5] END;
        os_name := oses[1 + i % 4];

        INSERT INTO employees (name, email, department, os_username, is_demo)
        VALUES (full_name, 'netemployee' || i || '@example.com', dept, 'netemployee' || i, TRUE)
        RETURNING id INTO emp;

        INSERT INTO agents (kind, employee_id, hostname, os, os_version, agent_version, os_user,
                            token_hash, status, last_seen, registered_at, policy_version,
                            demo_status, detail, is_demo)
        VALUES ('agent', emp,
                'NET-' || upper(left(os_name, 3)) || '-' || lpad(i::TEXT, 3, '0'),
                os_name,
                CASE os_name WHEN 'windows' THEN '11 23H2' WHEN 'macos' THEN '14.5' ELSE 'Ubuntu 24.04' END,
                '0.1.0',
                'netemployee' || i,
                encode(sha256(gen_random_bytes(32)), 'hex'),          -- random, token discarded
                'ok',
                CASE WHEN i % 10 = 0 THEN now() - interval '2 days'   -- 5 laptops offline
                     ELSE now() - random() * interval '25 seconds' END,
                now() - interval '15 days',
                -- the sensor already pulled the policy (no overrides in the seed: the default's
                -- version), so the Endpoints page shows a version instead of "—"
                (SELECT version FROM policies WHERE scope = 'default'),
                CASE WHEN i % 10 = 0 THEN 'offline' ELSE 'online' END,
                CASE WHEN i % 10 = 0 THEN 'demo seed: offline on purpose' ELSE 'demo seed: status simulated' END,
                TRUE)
        RETURNING id INTO ag;

        -- normal, safe use: 3 to 12 visits to sanctioned Copilot over 14 days
        FOR k IN 1..(3 + floor(random() * 10))::INT LOOP
            t := now() - random() * interval '14 days';
            INSERT INTO events (event_id, agent_id, employee_id, occurred_at, received_at,
                                event_type, ai_tool, domain, process, action_taken,
                                policy_version, severity, risk_score, is_demo)
            VALUES (gen_random_uuid(), ag, emp, t, t + interval '3 seconds',
                    'ai_access', 'Microsoft Copilot', 'copilot.microsoft.com',
                    CASE os_name WHEN 'windows' THEN 'msedge.exe' WHEN 'macos' THEN 'Safari' ELSE 'firefox' END,
                    'logged', 1, 'low', 10, TRUE);
        END LOOP;
    END LOOP;

    -- The 4 risky employees. Scores follow the scoring proposal in the architecture doc:
    -- base(event_type) + tool_risk + max(data weight) + 5 x extra categories.
    INSERT INTO events (event_id, agent_id, employee_id, occurred_at, received_at, event_type,
                        ai_tool, domain, process, action_taken, dlp_matches, redacted_snippet,
                        content_hash, policy_version, upload, severity, risk_score, is_demo)
    SELECT gen_random_uuid(), a.id, e.id,
           now() - v.ago::INTERVAL, now() - v.ago::INTERVAL + interval '2 seconds',
           v.etype, v.tool, tl.domains[1],
           CASE a.os WHEN 'windows' THEN 'chrome.exe' WHEN 'macos' THEN 'Safari' ELSE 'firefox' END,
           'warned', v.matches::JSONB, v.snippet,
           -- synthetic hash: keyed with a fixed demo string, not the deployment HASH_KEY
           CASE WHEN v.snippet IS NULL THEN NULL
                ELSE 'hmac:' || encode(hmac(convert_to(v.snippet, 'UTF8'),
                                            convert_to('panopticon-demo-seed', 'UTF8'), 'sha256'), 'hex') END,
           1,
           CASE WHEN v.etype = 'upload'
                THEN '{"file_name": "payments_service.zip", "size_bytes": 482113, "scanned": false}'::JSONB END,
           v.sev, v.score, TRUE
    FROM (VALUES
        -- netemployee7 Finance  IBAN
        (7,  '6 days',   'ai_access', 'ChatGPT',    '[]', NULL, 'medium', 40),
        (7,  '2 days',   'dlp_match', 'ChatGPT',    '[{"category":"iban","count":1}]',
             'Φτιάξε email στον προμηθευτή ότι η πληρωμή πάει στο GR16 **** **** 4421 ως την Παρασκευή', 'high', 65),
        (7,  '5 hours',  'dlp_match', 'ChatGPT',    '[{"category":"iban","count":2}]',
             'Σύγκρινε τους λογαριασμούς GR16 **** **** 4421 και GR16 **** **** 0187 για το Q3', 'high', 65),
        -- netemployee18 · Engineering · API keys, source code
        (18, '9 days',   'upload',    'ChatGPT',    '[]', NULL, 'medium', 45),
        (18, '3 days',   'dlp_match', 'DeepSeek',   '[{"category":"api_key","count":1}]',
             'Γιατί αποτυγχάνει αυτό; client = OpenAI(api_key="sk-****…a9f2")', 'critical', 75),
        (18, '1 day',    'dlp_match', 'ChatGPT',    '[{"category":"api_key","count":1},{"category":"source_code","count":1}]',
             'aws_key = "AKIA****…7QX2" func uploadReport(ctx context.Context) error { [+48 lines]', 'critical', 80),
        -- netemployee29 · HR · AFM, AMKA, email
        (29, '4 days',   'dlp_match', 'Claude',     '[{"category":"afm","count":1}]',
             'Συμπλήρωσε τη σύμβαση για τον νέο υπάλληλο με ΑΦΜ *******42', 'high', 60),
        (29, '20 hours', 'dlp_match', 'ChatGPT',    '[{"category":"afm","count":2},{"category":"amka","count":1},{"category":"email","count":1}]',
             'Λίστα μισθοδοσίας: ΑΜΚΑ *********17, ΑΦΜ *******05, ΑΦΜ *******63, e***@example.com', 'critical', 80),
        -- netemployee41 · Sales · credit cards
        (41, '7 days',   'dlp_match', 'Gemini',     '[{"category":"credit_card","count":1}]',
             'Ο πελάτης πλήρωσε με **** **** **** 1111, γράψε απάντηση για την επιστροφή χρημάτων', 'high', 65),
        (41, '2 hours',  'dlp_match', 'Perplexity', '[{"category":"credit_card","count":1},{"category":"email","count":1}]',
             'Έλεγξε αν είναι έγκυρη η κάρτα **** **** **** 4242 του c***@example.com', 'high', 70)
    ) AS v(n, ago, etype, tool, matches, snippet, sev, score)
    JOIN employees e ON e.email = 'netemployee' || v.n || '@example.com'
    JOIN agents    a ON a.employee_id = e.id
    JOIN ai_tools tl ON tl.name = v.tool;

    -- one alert per high/critical event, as the ingest pipeline would do
    INSERT INTO alerts (event_id, severity, created_at)
    SELECT event_id, severity, received_at
    FROM events WHERE severity IN ('high', 'critical');

    -- employee risk: 0.6 x highest score (30 d) + 0.4 x min(100, 5 x high/critical events (30 d))
    UPDATE employees e
    SET risk_score = r.score
    FROM (
        SELECT employee_id,
               round(0.6 * max(risk_score)
                     + 0.4 * least(100, 5 * count(*) FILTER (WHERE severity IN ('high', 'critical'))))::SMALLINT AS score
        FROM events
        WHERE occurred_at > now() - interval '30 days'
        GROUP BY employee_id
    ) r
    WHERE e.id = r.employee_id;

    -- The demo services' agent (agent T25): the agent-headless container registers with
    -- os_user "demo" (set USER=demo on it) and lands here. A105: traffic-gen counts a prompt as
    -- caught only on a 403, so this one employee gets mode block for all six tier-1 categories.
    -- Everyone else keeps the default policy.
    INSERT INTO employees (name, email, department, os_username, is_demo)
    VALUES ('Demo Workstation', 'demo@demo.panopticon', 'Demo', 'demo', TRUE)
    RETURNING id INTO emp;
    INSERT INTO policies (scope, scope_id, mode, dlp_categories, coach_message)
    VALUES ('employee', emp::text, 'block',
            ARRAY['iban', 'credit_card', 'afm', 'amka', 'api_key', 'email'],
            'Demo policy: sensitive data to AI tools is blocked on this workstation.');
END $$;
