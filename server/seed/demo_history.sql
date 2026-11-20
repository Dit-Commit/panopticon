-- Demo history seed: about 60 days of older sample events for the same 50 fake employees as
-- demo.sql, so the dashboard's charts are not empty (E176, T78). Runs after demo.sql, only when
-- SEED_DEMO=true. Everything is synthetic, with the same rules as demo.sql: masked snippets only,
-- example.com emails, random() seeded (setseed 0.43) so a fresh database gets the same data.
--
--   * Safe use: every employee gets 5 to 25 Microsoft Copilot visits 15 to 60 days ago
--     (logged, low, 10), on weekdays 08:00-19:00 Athens time, a few evenings.
--   * Risky use: 30 employees (6 in each of the five departments) paste sensitive data into
--     unapproved AI tools between 1 and 60 days ago. Each has 20 to 30 dlp_match events, 1 to 4
--     uploads and 1 to 4 ai_access events: about 900 sensitive attempts in all, so about 20 per
--     weekday (17 in the oldest 2 weeks, 23 in the newest 2: roughly +40%, see the trend note in
--     the loop). Weekends stay quiet (a weekend date is kept with probability 0.1, about 2 a day).
--       The first 10 are the original profiles, the other 20 are new:
--       netemployee7   Finance      IBAN, email             ChatGPT, Claude
--       netemployee18  Engineering  API keys, source code   DeepSeek, ChatGPT, Cursor
--       netemployee29  HR           AFM, AMKA, email        ChatGPT, Claude
--       netemployee41  Sales        card numbers, email     Gemini, Perplexity
--       netemployee14  Legal        AFM, email              Claude, ChatGPT
--       netemployee24  Legal        email, IBAN             Perplexity, Gemini
--       netemployee22  HR           AMKA, AFM               ChatGPT, Gemini
--       netemployee36  Engineering  source code, API keys   Cursor, DeepSeek, ChatGPT
--       netemployee45  Finance      IBAN, card numbers      ChatGPT, DeepSeek
--       netemployee33  Sales        card numbers, email     Claude, Perplexity
--       netemployee5, 15, 25, 35 (Finance), 6, 21, 31, 46 (Engineering), 2, 12, 37, 47 (HR),
--       3, 13, 28, 43 (Sales), 4, 19, 39, 49 (Legal): profiles of the same kind, see the arrays.
--   * action_taken on dlp_match: about 40% blocked, 20% redacted, 40% warned.
--   * EDR history: 8 Linux laptops (NET-LIN-0xx; employees 6, 18, 21, 31, 36, 46 Engineering,
--     7 Finance, 29 HR) get an EDR sensor registered 60 days ago. About 150 EDR events on weekdays
--     (2 to 5 a day, a few more recently): 62% agent_detected (Claude Code, Codex, Aider), 24%
--     taint_flow (sensitive source by label, then an AI endpoint), 14% local_model (GGUF), plus
--     3 canary_touch in all. All 'logged'. agent_detected 45 or 55, taint_flow 70, canary_touch 60,
--     local_model 10 (see the EDR block for the scoring). Their alerts are handled like the rest.
--   * One alert per high/critical event. Alerts older than 7 days, and 9 in 10 of the last
--     7 days, are reviewed (most) or dismissed (some), a few hours after creation, by
--     "sample analyst"; about 10 stay open.
-- Scores follow the scoring proposal, as in demo.sql: base(event_type) + tool points
-- + max(data weight) + 5 x extra categories. Tool points: ChatGPT, DeepSeek and Cursor 30 (high);
-- Claude, Gemini and Perplexity 20 (medium). Weights: api_key and credit_card 45, afm and amka 40,
-- iban 35, source_code 30, email 10. Severity: 0-24 low, 25-49 medium, 50-74 high, 75+ critical.
-- Nothing is older than 60 days (retention is 90).
-- Idempotent: skipped if demo.sql did not run, or if any seeded employee already has an event
-- older than 15 days (demo.sql's own events are at most 14 days old).

DO $$
DECLARE
    risky_n  INT[]  := ARRAY[7, 18, 29, 41, 14, 24, 22, 36, 45, 33,
                             5, 15, 25, 35, 6, 21, 31, 46, 2, 12,
                             37, 47, 3, 13, 28, 43, 4, 19, 39, 49];
    risky_tl TEXT[] := ARRAY['ChatGPT,Claude', 'DeepSeek,ChatGPT,Cursor', 'ChatGPT,Claude',
                             'Gemini,Perplexity', 'Claude,ChatGPT', 'Perplexity,Gemini',
                             'ChatGPT,Gemini', 'Cursor,DeepSeek,ChatGPT', 'ChatGPT,DeepSeek',
                             'Claude,Perplexity',
                             'ChatGPT,Gemini', 'Claude,DeepSeek', 'ChatGPT,Perplexity', 'Gemini,Claude',
                             'ChatGPT,Cursor', 'Cursor,Claude', 'DeepSeek,Gemini', 'ChatGPT,Claude',
                             'Claude,ChatGPT', 'Gemini,ChatGPT',
                             'ChatGPT,DeepSeek', 'Perplexity,ChatGPT', 'Gemini,Claude', 'ChatGPT,Perplexity',
                             'Claude,Gemini', 'ChatGPT,Claude', 'Perplexity,DeepSeek', 'Gemini,ChatGPT',
                             'ChatGPT,Claude', 'Claude,Perplexity'];
    risky_ct TEXT[] := ARRAY['iban,email', 'api_key,source_code', 'afm,amka,email',
                             'credit_card,email', 'afm,email', 'email,iban',
                             'amka,afm', 'source_code,api_key', 'iban,credit_card',
                             'credit_card,email',
                             'iban,email', 'credit_card,iban', 'email,iban', 'iban,credit_card',
                             'api_key,source_code', 'source_code,api_key', 'api_key,source_code', 'source_code,api_key',
                             'afm,amka,email', 'amka,email',
                             'afm,amka', 'amka,afm,email', 'credit_card,email', 'credit_card,email',
                             'email,credit_card', 'email,afm',
                             'afm,email', 'email,iban', 'afm,email,iban', 'email,afm'];
    files    TEXT[] := ARRAY['payments_service.zip', 'customers_q3.xlsx', 'payroll_2026.csv',
                             'contract_draft.docx', 'orders_export.csv'];
    i INT; j INT; p INT; d INT; h INT; mi INT; n_safe INT; n_dlp INT; n_up INT; n_ai INT;
    tools TEXT[]; cats TEXT[];
    emp UUID; ag UUID; os_name TEXT;
    kind TEXT; etype TEXT; tool TEXT; dom TEXT; proc TEXT; act TEXT; cat TEXT; cat2 TEXT;
    snip TEXT; matches JSONB; upl JSONB; sev TEXT; sc INT; tp INT; w INT; w2 INT; vr INT;
    t TIMESTAMPTZ; r DOUBLE PRECISION; ev UUID; rec TIMESTAMPTZ; fname TEXT;
    -- EDR history
    edr_n INT[] := ARRAY[6, 18, 21, 31, 36, 46, 7, 29];   -- employees with a Linux laptop and an EDR sensor
    edr_emps UUID[]; edr_ags UUID[]; cdays INT[] := ARRAY[]::INT[];
    ident TEXT; tl2 TEXT; chain TEXT[]; evid JSONB; b1 NUMERIC; b2 NUMERIC;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM employees WHERE os_username = 'netemployee1') THEN
        RAISE NOTICE 'demo seed not applied, skipping history';
        RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM events ev JOIN employees e ON e.id = ev.employee_id
               WHERE e.os_username LIKE 'netemployee%' AND ev.occurred_at < now() - interval '15 days') THEN
        RAISE NOTICE 'history seed already applied, skipping';
        RETURN;
    END IF;

    PERFORM setseed(0.43);

    FOR i IN 1..50 LOOP
        SELECT e.id, a.id, a.os INTO emp, ag, os_name
        FROM employees e JOIN agents a ON a.employee_id = e.id
        WHERE e.email = 'netemployee' || i || '@example.com';
        IF NOT FOUND THEN CONTINUE; END IF;

        n_safe := 5 + floor(random() * 21)::INT;          -- 5 to 25 Copilot visits
        p := array_position(risky_n, i);                   -- NULL for the 20 safe-only employees
        n_dlp := 0; n_up := 0; n_ai := 0;
        IF p IS NOT NULL THEN
            tools := string_to_array(risky_tl[p], ',');
            cats  := string_to_array(risky_ct[p], ',');
            n_dlp := 20 + floor(random() * 11)::INT;       -- 20 to 30 per person, about 750 in all
            n_up  := 1 + floor(random() * 4)::INT;         -- 1 to 4 uploads, about 75 in all
            n_ai  := 1 + floor(random() * 4)::INT;         -- 1 to 4 plain visits, about 75 in all
        END IF;

        FOR j IN 1..(n_safe + n_dlp + n_up + n_ai) LOOP
            kind := CASE WHEN j <= n_safe THEN 'safe'
                         WHEN j <= n_safe + n_dlp THEN 'dlp'
                         WHEN j <= n_safe + n_dlp + n_up THEN 'upload'
                         ELSE 'access' END;

            -- How many days ago. Safe use: 15 to 60, uniform. Risky use: draw d uniform from 1 to 60,
            -- then keep it with probability 1 - d/170 (otherwise draw again). Older days are kept less
            -- often, so the density falls linearly with age: the newest 2 weeks (d 1-14, kept about
            -- 0.96 on average) get 0.96 / 0.69 = about 1.4 times the events of the oldest 2 weeks
            -- (d 47-60, kept about 0.69 on average): +40%. Weekdays mostly (a weekend date is kept
            -- with probability 0.1).
            LOOP
                IF kind = 'safe' THEN d := 15 + floor(random() * 46)::INT;
                ELSE d := 1 + floor(random() * 60)::INT; END IF;
                EXIT WHEN (extract(isodow FROM date_trunc('day', now() AT TIME ZONE 'Europe/Athens') - d * interval '1 day') < 6
                           OR random() < 0.1)
                          AND (kind = 'safe' OR random() < 1 - d::DOUBLE PRECISION / 170);
            END LOOP;
            -- working hours 08:00-18:59, about one in eight in the evening 19:00-21:59
            IF random() < 0.12 THEN h := 19 + floor(random() * 3)::INT;
            ELSE h := 8 + floor(random() * 11)::INT; END IF;
            mi := floor(random() * 60)::INT;
            t := (date_trunc('day', now() AT TIME ZONE 'Europe/Athens') - d * interval '1 day'
                  + h * interval '1 hour' + mi * interval '1 minute') AT TIME ZONE 'Europe/Athens';
            rec := t + interval '3 seconds';

            proc := CASE os_name WHEN 'windows' THEN 'chrome.exe' WHEN 'macos' THEN 'Safari' ELSE 'firefox' END;
            snip := NULL; matches := '[]'::JSONB; upl := NULL; act := 'logged'; etype := 'ai_access';

            IF kind = 'safe' THEN
                tool := 'Microsoft Copilot'; tp := 0; sc := 10;
                proc := CASE os_name WHEN 'windows' THEN 'msedge.exe' WHEN 'macos' THEN 'Safari' ELSE 'firefox' END;
            ELSE
                tool := tools[1 + floor(random() * array_length(tools, 1))::INT];
                tp := CASE WHEN tool IN ('ChatGPT', 'DeepSeek', 'Cursor') THEN 30 ELSE 20 END;
                IF kind = 'access' THEN
                    sc := 10 + tp;
                ELSIF kind = 'upload' THEN
                    etype := 'upload'; act := 'warned'; sc := 15 + tp;
                    fname := files[1 + floor(random() * array_length(files, 1))::INT];
                    upl := jsonb_build_object('file_name', fname,
                                              'size_bytes', 20000 + floor(random() * 900000)::INT,
                                              'scanned', false);
                ELSE
                    etype := 'dlp_match';
                    r := random();
                    act := CASE WHEN r < 0.4 THEN 'blocked' WHEN r < 0.6 THEN 'redacted' ELSE 'warned' END;
                    cat := cats[1 + floor(random() * array_length(cats, 1))::INT];
                    vr := floor(random() * 2)::INT;
                    snip := CASE cat
                        WHEN 'iban' THEN CASE vr
                            WHEN 0 THEN 'Στείλε υπενθύμιση στον προμηθευτή: η πληρωμή πάει στο GR16 **** **** ' || lpad(floor(random() * 10000)::INT::TEXT, 4, '0')
                            ELSE 'Reconcile the transfer to GR16 **** **** ' || lpad(floor(random() * 10000)::INT::TEXT, 4, '0') || ' for the Q' || (1 + floor(random() * 4)::INT) || ' report' END
                        WHEN 'credit_card' THEN CASE vr
                            WHEN 0 THEN 'Ο πελάτης πλήρωσε με **** **** **** ' || lpad(floor(random() * 10000)::INT::TEXT, 4, '0') || ', γράψε απάντηση για την επιστροφή'
                            ELSE 'Is card **** **** **** ' || lpad(floor(random() * 10000)::INT::TEXT, 4, '0') || ' valid? The customer says the charge failed' END
                        WHEN 'afm' THEN CASE vr
                            WHEN 0 THEN 'Συμπλήρωσε τη σύμβαση για τον πελάτη με ΑΦΜ *******' || lpad(floor(random() * 100)::INT::TEXT, 2, '0')
                            ELSE 'Draft a letter to the contractor, tax number *******' || lpad(floor(random() * 100)::INT::TEXT, 2, '0') END
                        WHEN 'amka' THEN CASE vr
                            WHEN 0 THEN 'Λίστα άδειας ασθενείας: ΑΜΚΑ *********' || lpad(floor(random() * 100)::INT::TEXT, 2, '0')
                            ELSE 'Summarise the benefits claim for social security number *********' || lpad(floor(random() * 100)::INT::TEXT, 2, '0') END
                        WHEN 'api_key' THEN CASE vr
                            WHEN 0 THEN 'Γιατί αποτυγχάνει αυτό; client = OpenAI(api_key="sk-****…' || substr(md5(random()::TEXT), 1, 4) || '")'
                            ELSE 'Why does this 401? token = "AKIA****…' || upper(substr(md5(random()::TEXT), 1, 4)) || '"' END
                        WHEN 'source_code' THEN CASE vr
                            WHEN 0 THEN 'func handleRefund(ctx context.Context) error { [+' || (10 + floor(random() * 90)::INT) || ' lines]'
                            ELSE 'class PaymentService: def settle(self, batch): [+' || (10 + floor(random() * 90)::INT) || ' lines]' END
                        ELSE 'Στείλε την απάντηση στον c***@example.com και ενημέρωσε τον e***@example.com' END;
                    w := CASE cat WHEN 'api_key' THEN 45 WHEN 'credit_card' THEN 45 WHEN 'afm' THEN 40
                                  WHEN 'amka' THEN 40 WHEN 'iban' THEN 35 WHEN 'source_code' THEN 30 ELSE 10 END;
                    matches := jsonb_build_array(jsonb_build_object('category', cat, 'count', 1 + floor(random() * 2)::INT));
                    sc := tp + w;
                    -- one in four also contains an email address (a second category adds 5)
                    IF cat <> 'email' AND random() < 0.25 THEN
                        matches := matches || jsonb_build_array(jsonb_build_object('category', 'email', 'count', 1));
                        snip := left(snip, 130) || ' · e***@example.com';
                        sc := sc + 5;
                    END IF;
                END IF;
            END IF;

            sev := CASE WHEN sc >= 75 THEN 'critical' WHEN sc >= 50 THEN 'high'
                        WHEN sc >= 25 THEN 'medium' ELSE 'low' END;
            ev := gen_random_uuid();

            INSERT INTO events (event_id, agent_id, employee_id, occurred_at, received_at, event_type,
                                ai_tool, domain, process, action_taken, dlp_matches, redacted_snippet,
                                content_hash, policy_version, upload, severity, risk_score, is_demo)
            SELECT ev, ag, emp, t, rec, etype, tool, tl.domains[1], proc, act, matches, left(snip, 160),
                   -- synthetic hash: keyed with a fixed demo string, not the deployment HASH_KEY
                   CASE WHEN snip IS NULL THEN NULL
                        ELSE 'hmac:' || encode(hmac(convert_to(snip, 'UTF8'),
                                                    convert_to('panopticon-demo-seed', 'UTF8'), 'sha256'), 'hex') END,
                   1, upl, sev, sc,
                   TRUE   -- sample history: hidden when demo data is off (migration 013)
            FROM ai_tools tl WHERE tl.name = tool;
            IF NOT FOUND THEN CONTINUE; END IF;           -- tool missing from the catalog: no event

            -- one alert per high/critical event, as the ingest pipeline would do. An analyst
            -- handled them a few hours later: all older than 7 days, and 9 in 10 of the last
            -- week, so about 10 stay open (plus demo.sql's) and the Inbox looks like a team
            -- that keeps up (Marios, Fri 20). 0.1 is ours, picked for the demo.
            IF sev IN ('high', 'critical') THEN
                r := random();
                IF rec < now() - interval '7 days' OR random() >= 0.1 THEN
                    INSERT INTO alerts (event_id, severity, created_at, status, reviewed_by, reviewed_at)
                    VALUES (ev, sev, rec,
                            CASE WHEN r < 0.75 THEN 'reviewed' ELSE 'dismissed' END,
                            'sample analyst',
                            rec + (1 + random() * 5) * interval '1 hour');
                ELSE
                    INSERT INTO alerts (event_id, severity, created_at) VALUES (ev, sev, rec);
                END IF;
            END IF;
        END LOOP;
    END LOOP;

    -- ------------------------------------------------------------------ EDR history
    -- Linux EDR sensor (kind 'edr') on 8 employees' Linux laptops, and about 150 older EDR events
    -- (2 to 5 per weekday, a few more in the newest weeks), so the EDR widgets have history.
    -- action_taken is always 'logged' (EDR v1 only logs). Same rules as above: synthetic, is_demo.
    -- Scores as the server computes them (scoring.go): base(type) + tool points, where the base is
    -- agent_detected 25, taint_flow 40, canary_touch 60, local_model 10. ai_tool is a catalog name:
    -- 'Claude Code' (medium, 20), 'Anthropic API' / 'OpenAI API' (high, 30). local_model and
    -- canary_touch name no tool (0). So: agent_detected 45 (medium) or 55 (high), taint_flow 70
    -- (high), canary_touch 60 (high), local_model 10 (low). Alerts as above.
    FOR i IN 1..array_length(edr_n, 1) LOOP
        INSERT INTO agents (kind, employee_id, hostname, os, os_version, agent_version, os_user,
                            token_hash, status, last_seen, registered_at, policy_version, demo_status, is_demo)
        SELECT 'edr', e.id, 'NET-LIN-' || lpad(edr_n[i]::TEXT, 3, '0'), 'linux', 'Ubuntu 24.04',
               '0.1.0', e.os_username,
               encode(sha256(gen_random_bytes(32)), 'hex'),          -- random, token discarded
               'ok', now() - random() * interval '30 seconds', now() - interval '60 days',
               (SELECT version FROM policies WHERE scope = 'default'),
               -- 'online': the demo keepalive (jobs/demo.go) refreshes last_seen like the other demo
               -- sensors. Without it, an EDR sensor sharing a hostname with an online demo agent
               -- (NET-LIN-007, NET-LIN-031) gets a sensor_silent high alert 10 minutes after start.
               'online', TRUE
        FROM employees e WHERE e.email = 'netemployee' || edr_n[i] || '@example.com'
        ON CONFLICT DO NOTHING;   -- (kind, hostname, os_user) is the key; naming it clashes with the variable "kind"
        SELECT e.id, a.id INTO emp, ag
        FROM employees e JOIN agents a ON a.employee_id = e.id AND a.kind = 'edr'
        WHERE e.email = 'netemployee' || edr_n[i] || '@example.com';
        edr_emps[i] := emp; edr_ags[i] := ag;
    END LOOP;

    -- 3 canary touches in the whole period: on the weekday on or before these days ago
    FOREACH p IN ARRAY ARRAY[46, 27, 9] LOOP
        WHILE extract(isodow FROM date_trunc('day', now() AT TIME ZONE 'Europe/Athens') - p * interval '1 day') >= 6 LOOP
            p := p - 1;
        END LOOP;
        cdays := cdays || p;
    END LOOP;

    FOR d IN 1..60 LOOP
        IF extract(isodow FROM date_trunc('day', now() AT TIME ZONE 'Europe/Athens') - d * interval '1 day') >= 6 THEN
            CONTINUE;                                        -- EDR events on weekdays only
        END IF;
        -- 2 to 4 events, plus one more with a probability that falls from 0.6 (newest) to 0: mild upward trend
        n_ai := 2 + floor(random() * 3)::INT + CASE WHEN random() < 0.6 * (60 - d) / 60.0 THEN 1 ELSE 0 END;
        FOR j IN 0..n_ai LOOP
            IF j = 0 AND NOT (d = ANY(cdays)) THEN CONTINUE; END IF;   -- j = 0 is the canary slot
            p := 1 + floor(random() * array_length(edr_n, 1))::INT;
            emp := edr_emps[p]; ag := edr_ags[p];
            IF random() < 0.12 THEN h := 19 + floor(random() * 3)::INT;
            ELSE h := 8 + floor(random() * 11)::INT; END IF;
            mi := floor(random() * 60)::INT;
            t := (date_trunc('day', now() AT TIME ZONE 'Europe/Athens') - d * interval '1 day'
                  + h * interval '1 hour' + mi * interval '1 minute') AT TIME ZONE 'Europe/Athens';
            rec := t + interval '3 seconds';

            -- which terminal agent: Claude Code 50%, Codex 25%, Aider 25%
            r := random();
            IF r < 0.5 THEN ident := 'node:claude'; proc := 'claude'; tool := 'Claude Code';
                            dom := 'api.anthropic.com'; tl2 := 'Anthropic API';
            ELSIF r < 0.75 THEN ident := 'node:codex'; proc := 'codex'; tool := 'OpenAI API';
                            dom := 'api.openai.com'; tl2 := 'OpenAI API';
            ELSE ident := 'python3:aider'; proc := 'aider'; tool := 'Anthropic API';
                            dom := 'api.anthropic.com'; tl2 := 'Anthropic API';
            END IF;
            chain := ARRAY['gnome-terminal-server', 'bash', ident];
            b1 := round((7 + random() * 3)::NUMERIC, 1);          -- agent_loop: 7 to 10 bits
            b2 := round((3.5 + random() * 2.5)::NUMERIC, 1);      -- lineage: 3.5 to 6 bits, total above 10
            ev := gen_random_uuid();

            IF j = 0 THEN
                etype := 'canary_touch'; tool := NULL; dom := NULL; sc := 60;
                chain := array_append(chain, 'cat');
                evid := jsonb_build_array(
                    jsonb_build_object('detector', 'canary', 'bits', 20,
                        'detail', (ARRAY['aws_credentials_backup', 'ssh_key_backup', 'vpn_passwords'])[1 + floor(random() * 3)::INT]
                                  || ' decoy opened by ' || ident),
                    jsonb_build_object('detector', 'lineage', 'bits', b2,
                        'detail', 'rare spawn: ' || ident || ' -> cat'));
            ELSE
                r := random();
                IF r < 0.62 THEN
                    etype := 'agent_detected'; dom := NULL; sc := 25 + CASE WHEN tool = 'Claude Code' THEN 20 ELSE 30 END;
                    evid := jsonb_build_array(
                        jsonb_build_object('detector', 'agent_loop', 'bits', b1,
                            'detail', (6 + floor(random() * 10)::INT) || ' ask-act turns in 60 s, CUSUM alarm'),
                        jsonb_build_object('detector', 'lineage', 'bits', b2,
                            'detail', 'rare spawn: ' || ident || ' -> sh'));
                    IF random() < 0.3 THEN
                        evid := evid || jsonb_build_array(jsonb_build_object('detector', 'taint', 'bits', 2.0,
                            'detail', 'customer export read before the AI call'));
                    END IF;
                ELSIF r < 0.86 THEN
                    etype := 'taint_flow'; tool := tl2; sc := 70; chain := array_append(chain, 'cat');
                    evid := jsonb_build_array(
                        jsonb_build_object('detector', 'taint', 'bits', round((10 + random() * 4)::NUMERIC, 1),
                            'detail', (ARRAY['customer export', 'customer export', 'env file', 'cloud credentials', 'ssh key'])[1 + floor(random() * 5)::INT]
                                      || ' -> ' || dom),
                        jsonb_build_object('detector', 'agent_loop', 'bits', b1,
                            'detail', (6 + floor(random() * 10)::INT) || ' ask-act turns in 60 s, CUSUM alarm'));
                ELSE
                    etype := 'local_model'; tool := NULL; dom := NULL; sc := 10;
                    ident := (ARRAY['llama-server', 'ollama', 'python3:llama_cpp'])[1 + floor(random() * 3)::INT];
                    proc := split_part(ident, ':', 1);
                    chain := ARRAY['gnome-terminal-server', 'bash', ident];
                    evid := jsonb_build_array(
                        jsonb_build_object('detector', 'model_load', 'bits', 10, 'detail', 'gguf model opened (magic bytes)'));
                END IF;
            END IF;

            sev := CASE WHEN sc >= 75 THEN 'critical' WHEN sc >= 50 THEN 'high'
                        WHEN sc >= 25 THEN 'medium' ELSE 'low' END;
            INSERT INTO events (event_id, agent_id, employee_id, occurred_at, received_at, event_type,
                                ai_tool, domain, process, action_taken, policy_version,
                                process_chain, evidence, severity, risk_score, is_demo)
            VALUES (ev, ag, emp, t, rec, etype, tool, dom, proc, 'logged', 1,
                    chain, evid, sev, sc, TRUE);

            IF sev IN ('high', 'critical') THEN
                r := random();
                IF rec < now() - interval '7 days' OR random() >= 0.1 THEN
                    INSERT INTO alerts (event_id, severity, created_at, status, reviewed_by, reviewed_at)
                    VALUES (ev, sev, rec,
                            CASE WHEN r < 0.75 THEN 'reviewed' ELSE 'dismissed' END,
                            'sample analyst',
                            rec + (1 + random() * 5) * interval '1 hour');
                ELSE
                    INSERT INTO alerts (event_id, severity, created_at) VALUES (ev, sev, rec);
                END IF;
            END IF;
        END LOOP;
    END LOOP;

    -- employee risk, same formula as demo.sql: 0.6 x highest score (30 d)
    -- + 0.4 x min(100, 5 x high/critical events (30 d))
    UPDATE employees e
    SET risk_score = r2.score
    FROM (
        SELECT employee_id,
               round(0.6 * max(risk_score)
                     + 0.4 * least(100, 5 * count(*) FILTER (WHERE severity IN ('high', 'critical'))))::SMALLINT AS score
        FROM events
        WHERE occurred_at > now() - interval '30 days'
        GROUP BY employee_id
    ) r2
    WHERE e.id = r2.employee_id;
END $$;
