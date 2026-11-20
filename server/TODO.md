# Server TODO

Schedule: `docs/Panopticon_Architecture.html` → Build plan. API shapes: `contract/`.
`[x]` done and verified · `[~]` in progress · `[ ]` not started. Add new work at the bottom of the right phase,
and a line to the progress log when something lands. **An item is done only with its tests in `server/tests/`**;
the `→ tests/...` note on each line says where they live.

Where the plan says we should be: **Sat 14** migrations, register, heartbeat, ingest ·
**Sun 15** scoring, alerts, policy resolver · **Mon 16** first end-to-end run (agent + extension → dashboard).

## Status (end of Mon 16 Nov)

- **Server: everything planned through P4's docs is done and on `main`** (P0–P3, MCP, D3, D4 behind a
  flag, demo keepalive, README server section, fresh-clone script). Every path in `contract/openapi.yaml` exists.
- **Tests:** 114 in `server/tests/`, all passing, also with `-race`. `scripts/fresh-clone-check.sh`: 18/18
  under podman on a fresh clone, demo services included.
- **Full demo stack verified under podman:** `demo-linux-01` (agent T25) registers as Demo Workstation, its
  proxy blocks card/IBAN/API-key prompts to Mock AI (traffic-gen: 5 tp, 6 tn, 0 fp/fn after 11 prompts),
  events and alerts reach the dashboard; 45 seeded laptops shown online, labelled as simulated.

### Waiting on others (nothing server-side blocks them)

| Who | What | Where |
|---|---|---|
| **Steve** | **AI tools rating dropdown is broken on `main`** (sends `risk_rating`, now a 400): switch to the three attributes + `rating_reasons`. Then the rest of his list (account, shadow AI, MCP page, `person_name`/`phone`, allow list, login page) | `dashboard/docs/REVIEW_2026-11-16.md`; `npm run types` first |
| **Evgenii (agent)** | T26: our `agent/d3-enroll-code` adopted (A108). T24 agent part (`allowed`/`has_secret`) ready. Replace the compose mount of `contract/examples` with a proper fix in `agent/Dockerfile` | `agent/docs/TASKS.md` |
| **Marios (EDR)** | review `edr/d3-enroll-code` (noted in `edr/docs/HANDOFF.md` as a task to card) | branch |
| **DB team** | `docs/DATABASE.md` (compose points to it, missing); migration 003's comment lists `mcp` fields that aren't in the contract | `docs/SERVER_CHANGES_2026-11-16.md` |
| **Everyone, Thu** | `scripts/fresh-clone-check.sh` on a clean Linux VM with Docker | P4 |
| **Evgenii (agent)** | clipctl: how a local CLI may call `:8897` (403 today, A67), and privacy sign-off on reading every copy | "clipctl" below |

### Decisions still to take together
- When to set `ENROLL_CODE` (after the sensors send it) and `DASHBOARD_LOGIN=on` (after the login page).
- `SEED_DEMO` stays `true` for the judges' demo; `false` for anything real (README).

## Progress log

| Date | What landed | Verified by |
|---|---|---|
| Fri 20 | Search across alphabets: `search_fold()` also writes Greek in Latin letters (ELOT 743, migration 015), so "maria" finds "Μαρία" and "αφμ" finds "afm"; same cases as the dashboard's `fold()` | `TEST_DATABASE_URL` suite all pass (`TestSearchFoldMatchesDashboard`, Latin queries for a Greek employee and the reverse); 200k-row scan 0.35-0.66 s vs 0.05 s for ILIKE (PL/pgSQL beat an inlined SQL version, 0.7-1.2 s) |
| Fri 20 | Accent-insensitive search: `search_fold()` (lower + `unaccent` + ς→σ, migration 014) for `/api/events` and `/api/employees` `q`, replacing `ILIKE`; "μαρια"/"ΜΑΡΙΑ" find "Μαρία" | `TEST_DATABASE_URL` suite all pass (Greek employee + accented event queries in `api_dashboard_test.go`); with `ILIKE` put back those tests fail |
| Sun 15 | P0: server-owned migrations, contract schema, seed, register to contract, health | `podman compose up --build`; 5/5 Go tests incl. DB tests (`TEST_DATABASE_URL`); restart = 0 migrations, seed skipped |
| Sun 15 | P1: scoring, policy resolver, sensor auth, heartbeat, policy GET, events ingest + alerts + employee risk | 25 Go tests (16 pure, 9 DB); the agent team's real `Sync`/outbox/DLP code against the container: register → policy → Finance set to block → re-pull → IBAN+card event scored 80 critical with alert, no raw value stored |
| Sun 15 | Tests moved to `server/tests/` (40 tests: 24 pure, 16 DB); validation moved to `internal/contract`, catalog lookup to `scoring.Lookup` | all pass; a deliberate scoring bug (unknown tool 30→20) fails 4 tests across unit and HTTP levels |
| Mon 16 | Compose: `agent-headless` gets `USER=demo` (A105) and a read-only mount of `contract/examples` (it crash-looped without it) | full stack under podman after `down -v`: `demo-linux-01` online as Demo Workstation (policy block), traffic-gen 5 tp / 6 tn / 0 fp / 0 fn, 5 blocked events with alerts and masked snippets |
| Mon 16 | DEMO ONLY keepalive for the seed's laptops (`demo_status`, migration 010, labelled "demo seed: status simulated"); Demo Workstation employee with a block policy (A105) | 114 tests; live: 45 online labelled, 5 offline on purpose, a real sensor untouched, Overview 45/51 |
| Mon 16 | MCP scoring aligned with the agent team's T24 (`allowed`, `has_secret`; list optional), Mock AI in the catalog (migration 009, A102) | 112 tests; contract identical to their draft but for "PUT keeps the list" |
| Mon 16 | P4 docs: README server section, `scripts/fresh-clone-check.sh`, team changes doc | fresh-clone check 15/15 under podman (no cache, no `.env`) |
| Mon 16 | D3 enrollment code; MCP scoring per the doc (allow list in the policy, secret flag, client tool risk; Claude Desktop/Code, VS Code in the catalog) | 111 tests, all pass with `-race` |
| Mon 16 | MCP: `mcp_server` events stored and scored, `person_name`/`phone` weights + name bonus, `GET /api/mcp-servers` | 106 tests (2 new, several extended); live container accepts the contract's `mcp_server` example (rejected before) and lists it in the inventory |
| Mon 16 | P3 part 2 (contract first for each): computed tool ratings, 104-tool catalog, account, shadow AI, silent sensors, dashboard login + pseudonyms + reveal | 104 tests (11 new), all pass with `-race`; mutation checks (shadow domain rule, silent dedupe, event pseudonyms, name search) each fail their test; live container with `DASHBOARD_LOGIN=on`: 401 without cookie, demo reviewer signs in through nginx, employees as `emp-xxxx`, reveal returns the name and logs it |
| Mon 16 | P3 part 1: `.env.example`, per-agent rate limit, nightly job (retention + risk decay), alert webhook (contract + server) | 93 tests (18 new); deliberate bugs (no token refund on refusal, retention ignoring alerts) fail their tests; live container: 4th batch over a burst of 3 → 429 `Retry-After: 10`, 3 alerts reached a local receiver with valid signatures, nightly job ran at startup |
| Mon 16 | P2: all 18 dashboard routes (overview, events + live feed + CSV, alerts, endpoints, policies CRUD, employees, departments, AI tools, analytics) | 75 tests (35 new); 3 deliberate bugs (no version bump on delete, CSV formulas not escaped, `to` defaulting to now) each fail their tests; live container against seed data: "which teams" = Finance 3, Engineering 2, HR 2, Sales 1 |
| Thu 19 | GDPR fixes on `server/gdpr-retention-audit`: open alerts dismissed after 180 days (#10), container log rotation (#10), `audit_log` table for reveals, 2-year retention (#11, migration 012), startup privacy warnings for real deployments (#5), owner-only backups with `--keep-days` (#14); README retention table and deployment checklist | `TEST_DATABASE_URL` suite all pass; reveal test fails with the audit insert removed; `db-backup.sh` run against a live db |

## P0 · Database works (step 0) · done Sun 15, merged

- [x] Server applies embedded migrations at startup (`schema_migrations` table); no initdb mount
- [x] Schema matches the contract: `agents.kind/browser/os_user/detail/policy_version`, `events.seq`,
      EDR event types + `process_chain/evidence/upload/local_ai`, `afm`/`amka`, risk_rating low/medium/high,
      `policies.coach_message/approved_alternative`, `alerts.note`; no `hash_key` column in PostgreSQL
- [x] Reference data (tool catalog + default policy) loaded by migration 002
- [x] Demo seed loaded when `SEED_DEMO=true`, once
- [x] `/api/health` returns `{status, db, version}` and checks the DB
- [x] Register stores kind/browser/os_user, re-register of same (kind, hostname, os_user) keeps agent_id,
      returns the effective policy_version for the employee
- [x] `server/server` binary out of git
- [x] Test harness: `internal/dbtest` gives each test a fresh migrated DB (skips without `TEST_DATABASE_URL`)
- [x] Commit P0 on a branch (e.g. `server/db-bootstrap`) and merge
- [x] Tell the other teams: root `docker-compose.yaml` changed (no initdb mount, `pgdata` volume,
      `SEED_DEMO`); reset an old DB with `down -v`
- [x] IDE shows false "go.mod not found" errors when the repo root is open: add a root `go.work`
      (`go work init ./server`) or open `server/` as the workspace

## P1 · Sensor API · done Sun 15, merged Mon 16

- [x] `POST /api/agents/register` (done in P0; open to anyone until D3 is decided)
- [x] Bearer auth middleware (`api/auth.go`) → `tests/api_sensor_test.go`: SHA-256 token lookup, 401 `{"error"}`; path agent_id must match token
      (lookup by hash makes a separate constant-time compare unnecessary; see the comment there)
- [x] `POST /api/agents/{id}/heartbeat`: status, detail, queue_depth, last_seen → `{policy_version, server_time}` → `tests/api_sensor_test.go`
- [x] Policy resolver (`internal/policy`): default → department → employee, field by field, null = inherit;
      `ai_tool_domains` from `ai_tools`; `heartbeat_seconds` 30. Pure function → `tests/policy_test.go`
- [x] `GET /api/agents/{id}/policy`: effective policy (contract `policy#effective`), records `agents.policy_version` → `tests/api_sensor_test.go`
- [x] Scoring (`internal/scoring`): pure, table-driven tests from the Go server section
      (ai_access 10 / upload 15 / dlp_match 0 / agent_detected 25 / taint_flow 40 / canary_touch 60 / local_model 10;
      tool sanctioned 0 / low 10 / medium 20 / high 30; data weights; +5 per extra category; severity bands) → `tests/scoring_test.go`
- [x] `POST /api/events`: strict validation (unknown fields rejected, conditional required fields from
      `agent-event.schema.json`, ≤50 per batch, ≤24 h in the future), enrich → score → insert ON CONFLICT DO NOTHING
      → alert for high/critical, one transaction; response `{accepted, duplicates, rejected[]}`
      → `tests/contract_test.go` (validation), `tests/api_sensor_test.go` (ingest)
- [x] After ingest: `agents.last_seen`, recompute `employees.risk_score` → `tests/api_sensor_test.go`
- [x] Contract check in Go tests: contract examples go through the handlers; responses have the examples' keys

## Decisions made (Sun 15)

- Unknown tool (named, not in the catalog) scores 30 tool points, like high risk. `ai_tool: null` scores 0.
- `local_ai_exposed` base score 30 (not in the design's table).
- A tool is found by name first, then by domain (exact or subdomain).
- Token for agent A on agent B's path → 401 (the contract defines no 403 for sensor routes).
- Bad batch shape (not an array, 0 or >50 events) → 400; one bad event → `rejected[]`, the rest are stored.
- Error messages never repeat a field's value (snippets must not reach logs or responses).

Mon 16 (P2):
- Events sort by `occurred_at` newest first, `seq` breaking ties; the cursor carries both. Sorting by
  `seq` (arrival) would scramble the seed's history on the Logs page.
- `GET /api/events` applies `to` only when sent. A default of "now" would hide events from a sensor
  whose clock runs fast, so they'd never reach the live feed. Analytics still defaults `to` to now.
- Deleting an override, or changing an AI tool, gives the default policy the next version, so the
  version every sensor sees goes up and they re-pull. (A delete alone would lower it: no re-pull.)
- `sanctioned=false` means "a named tool that isn't sanctioned", tools outside the catalog included.
- Day buckets and "today" start at 00:00 Europe/Athens (D8); hour buckets are UTC hours (same instants).
- Breakdown leaves out rows with no value for the dimension (no tool, unknown employee): their key
  couldn't filter Logs. `by=dlp_category` counts events, not matches.
- CSV export: UTF-8 BOM so Excel shows Greek; cells starting with `= + - @` get a leading `'`
  (CSV/formula injection: snippets are text the employee typed).
- Creating an override needs the department to have employees, or the employee to exist (400 otherwise).

Mon 16 (P3, agreed with the team lead; details and rejected options in `server/docs/P3_REVIEW.md`):
- Rate limit counts both requests (60/min, burst 20) and events (1,500/min, burst 1,000) per agent; a
  refused batch takes nothing from either bucket. In memory: a restart resets it.
- `.env.example` holds a public demo `HASH_KEY` so a fresh clone works without `.env`; `.env` overrides it.
- Retention keeps every event that has an alert. Closed alerts go 180 d after `reviewed_at`, then their
  event with the 90-day rule. Open alerts are never deleted.
- Nightly job runs at startup and at 03:00 Athens.
- Webhook body: generic JSON plus a `text` line for Slack/Teams. Employee pseudonym = `emp-` + 4 hex of
  HMAC(`HASH_KEY`, employee id) (architecture doc proposal; D4 may reuse it). Signed with HMAC when a
  secret is set. Hostname, OS user, name, email and snippets never go out.

## P2 · Dashboard API · done Mon 16, merged

Pure logic: `internal/dashboard` (filters, cursors, SQL WHERE, buckets, endpoint status, CSV) → `tests/dashboard_test.go`;
request bodies: `internal/contract/dashboard.go` → `tests/contract_dashboard_test.go`. HTTP → `tests/api_dashboard_test.go`.

- [x] `GET /api/agents` (endpoint: online/degraded/offline from 90 s) → `TestEndpointsStatus`
- [x] `GET /api/overview` ("today" = Europe/Athens, D8) → `TestOverview`
- [x] `GET /api/events`: live feed `?after_seq=`, filters, cursor paging; `GET /api/events/{id}`
      → `TestEventsPagingAndLiveFeed`, `TestEventsFilters`, `TestEventsShowAFastClockInTheLiveFeed`, `TestGetEvent`
- [x] `GET /api/alerts`, `PATCH /api/alerts/{id}` → `TestAlertsReviewReopenAndPaging`
- [x] `GET /api/policies`, `POST /api/policies`, `PUT /api/policies/{id}` (expected_version → 409), `DELETE`
      → `TestPoliciesCreateUpdateDelete`
- [x] `GET /api/employees`, `GET /api/employees/{id}`, `GET /api/departments` → `TestEmployeesDepartmentsAndDetail`
- [x] `GET /api/ai-tools`, `PATCH /api/ai-tools/{name}` (bumps policy version) → `TestAIToolsListAndUpdate`
- [x] `GET /api/analytics/timeseries`, `GET /api/analytics/breakdown` (incl. the "which teams" query)
      → `TestTimeseries`, `TestBreakdown`
- [x] `GET /api/export/events.csv` (max 50,000 rows) → `TestExportCSV`
- [x] Every response has the contract examples' keys, on seed data → `TestDashboardShapesMatchTheContractOnSeedData`
- [x] Tell Steve: real server is ready; differences from the mocks are the Mon 16 decisions above

## P3 · Hardening and proposals (Wed 18)

- [x] Rate limit per agent on `/api/events` (429 + `Retry-After`): two token buckets per agent, requests
      (60/min, burst 20) and events (1,500/min, burst 1,000), `RATE_LIMIT_*` env; in memory
      (`internal/ratelimit`, golang.org/x/time/rate) → `tests/ratelimit_test.go`, `TestIngestRateLimitIs429`
- [x] Nightly job (`internal/jobs`), at startup and 03:00 Athens: retention (D9) deletes reviewed/dismissed
      alerts 180 d after `reviewed_at`, then events older than 90 d with no alert; open alerts and
      their events stay → `tests/jobs_test.go`
- [x] Alert webhook (`ALERT_WEBHOOK_URL`, 3 tries, pseudonymized): contract first
      (`contract/schemas/alert-webhook.schema.json` + example + `webhooks:` in openapi.yaml); posted after commit,
      in the background; optional `ALERT_WEBHOOK_SECRET` signs the body (`X-Panopticon-Signature: sha256=…`)
      → `tests/webhook_test.go`
- [x] Larger AI tool catalog: 104 tools (migration 005). AI-specific hostnames only; attributes unreviewed
      (NULL → high) except region for clear cn/eea vendors; only Copilot sanctioned
      → `TestCatalogDomainsDontOverlap`, `TestCatalogRatingsMatchAttributes`. **Tell the agent team:** the
      policy's `ai_tool_domains` grows from 9 to ~110 domains, incl. API hosts (`api.openai.com`, `api.anthropic.com`)
- [x] `HASH_KEY` out of `docker-compose.yaml` into `.env` / `.env.example` (rules: secrets only via .env).
      Compose loads `.env.example` (public demo key, so a fresh clone works) then `.env` on top if present
      → checked with `podman compose config`, with and without `.env`
- [x] `employees.risk_score` only changes at ingest, so it never decays as events age past 30 days:
      recomputed for every employee in the nightly job (ingest shares `jobs.UpdateEmployeeRisk`)
      → `TestRecomputeRiskDecaysOldEvents`
- [x] Demo seed: agents had no `policy_version`, so Endpoints showed "—" for every seeded sensor; now the
      default policy's version → `TestDemoSeedLoadsOnceAndMatchesSchema`
- [x] Demo data, DEMO ONLY: `agents.demo_status` (migration 010) marks the seed's laptops; with `SEED_DEMO=true`
      `jobs.DemoKeepalive` refreshes the 45 "online" ones every 30 s, the 5 "offline" ones stay offline; the
      Endpoints page shows "demo seed: status simulated". No events or scores; real sensors untouched; a real
      register into a seeded row stops it → `TestDemoKeepalive`. The real live sensor is agent T25's `demo-linux-01`
- [x] A105 (agent T25): seed employee "Demo Workstation" (os_user `demo`, department Demo) with a block override for
      the six tier-1 categories, so traffic-gen's 403s count → `TestDemoWorkstationPolicyBlocks`.
      **Agent team:** set `USER=demo` on `agent-headless` (getpass reads it)
- [x] Shadow AI in the inventory: GET /api/ai-tools also lists tools seen in events that match no catalog
      tool by name or domain (`in_catalog: false`, rated high, not PATCHable) → `TestAIToolsListShadowAI`.
      Follow-up if wanted: POST /api/ai-tools to add a shadow tool to the catalog (not in the contract)
- [x] `account` on events (contract first; migration 006): scoring corporate 0 / personal max(tool, 20) /
      anonymous 30 in place of tool risk; `?account=` on events/CSV/breakdown, `by=account`
      → `TestAccountToolPoints`, `TestParseEvent`, `TestAccountScoringFilterAndBreakdown`
- [x] Dashboard login (D4, contract first): `DASHBOARD_LOGIN=on|off` (off by default), `DASHBOARD_USERS`
      (bcrypt, `cmd/hashpw`), analyst/reviewer, HttpOnly SameSite=Strict session cookie on every dashboard route,
      pseudonyms everywhere (events, alerts, endpoints, employees, CSV, breakdown; name search off),
      `POST /api/employees/{id}/reveal` reviewers only and logged, `reviewed_by` from the session
      → `tests/auth_test.go`. **Needs Steve:** login page, 401 handling, Reveal button (`GET /api/session` first)
- [x] From the build plan (Wed 18): tool attributes and computed rating (contract first; migration 004,
      `scoring.RateTool`, PATCH sets attributes, `risk_rating` read-only, `rating_reasons`). The domain map was
      already built from the catalog (P1) → `TestRateTool`, `TestAIToolsListAndUpdate`, `TestCatalogRatingsMatchAttributes`
- [x] Tell the team: written up per team in `docs/SERVER_CHANGES_2026-11-16.md` (post the link in the chat).
      Covers the items below and the MCP/DB notes
- [x] ~~Tell the team (P3 part 2):~~ AI tool PATCH takes attributes not `risk_rating` (Steve's dropdown 400s until
      changed); `in_catalog`, `account`, `sensor_silent`, login endpoints in the contract; agent team: bigger
      `ai_tool_domains`, optional `account` on events. Details: `server/docs/P3_REVIEW.md` part 2
- [x] ~~Tell the team: new `contract/` webhook schema~~ (outbound only, no client changes); compose now reads
      `.env.example` / `.env`; sensors may get 429 + `Retry-After` on `/api/events` (the agent's outbox already retries)
- [x] Silent sensors (contract first; migration 007): every minute, an extension quiet 10 min while the
      employee's agent heartbeats, or an EDR sensor quiet while its host's agent is up → one server-side
      `sensor_silent` event (base 50, high alert, webhook) per silence (`agents.silent_since`, cleared on
      heartbeat/ingest); sensors can't send it → `TestSilentSensors`, `TestParseEvent`
- [x] D3 enrollment code (contract first): optional `ENROLL_CODE`; register needs `enroll_code` when set (401),
      constant-time compare, wrong codes limited per client IP (`ratelimit.Attempts`, shared with login)
      → `TestRegisterEnrollmentCode`, `TestAttempts`
- [~] Sensors send `enroll_code`: `agent/d3-enroll-code` adopted by the agent team as T26 (A108);
      `edr/d3-enroll-code` waiting for Marios. The extension isn't in the repo yet

## MCP servers and tier-2 categories (Mon 16, after P3)

- [x] Accept `mcp_server` events (contract `ecd75db`, DB migration 003 by the DB team): `mcp` validated (client,
      name, transport, target; never args/env), only on `mcp_server`, stored and returned in events and CSV.
      Scored on its own: base 10, no tool points (the AI tool is the MCP client) → `TestParseMCPServerEvent`, `TestScore`
- [x] `person_name`, `phone`: weight 10 each; +10 once when a name comes with afm, amka, iban or credit_card → `TestScore`
- [~] `address`, `codename`, `confidential_doc` accepted in events and policies (in the contract since the agent's T55–T57; the agent's tier 3 sends `codename`, T73). Proposed weights, **to confirm**: confidential_doc 40, codename 30, address 10. Dashboard Policies and Logs list them. Branch `server/accept-agent-categories` by the agent team's advisor, for Dimitris to review → `TestParseEvent` (contract_test), `TestScore`
- [x] `GET /api/mcp-servers` (contract first): deduplicated by client + name + transport + target, employee and
      device counts, first/last seen; `?employee_id=`, `?client=` → `TestMCPServerEventsAndInventory`
- [x] MCP scoring as in the doc, aligned with the agent team's T24 (A94–A97; migrations 008, 009): base 10 + the
      client's tool points + 20 when `mcp.allowed` is false + 20 when `mcp.has_secret` is true (the agent decides
      both). `allowed_mcp_servers` is an optional policy field (null = no list; PUT keeps it when left out). AI clients Claude Desktop, Claude Code (medium), VS Code (unreviewed)
      added to the catalog → `TestMCPPoints`, `TestMCPScoringAllowListAndSecret`, `TestPolicyAllowedMCPServersInheritAndOverride`
- [x] (agent team, T24) the agent sets `allowed`/`has_secret`; my earlier `secret_in_config` draft is dropped
- [x] "Mock AI" (domain `mock-ai`) in the catalog for the demo services (agent T25, A102; migration 009)
      → `TestMockAIInSensorDomainMap`
- [x] (in the team doc) Tell the DB team: migration 003's comment lists `mcp` fields (command, package, env names, secret flag)
      that aren't in the contract (client, name, transport, target). Harmless (JSONB), but misleading.

## P4 · Ship (Thu 19)

- [x] `scripts/fresh-clone-check.sh`: clone, build with no cache and no `.env`, 15 checks (health, dashboard,
      seed, sensor round trip, scoring, CSV, no secrets in logs). 15/15 under podman on Mon 16
- [x] Re-run `scripts/fresh-clone-check.sh` locally: now also checks the demo services (`demo-linux-01` online as
      Demo Workstation, traffic-gen's prompts blocked). 18/18 under podman on Mon 16, fresh clone of `main`
- [ ] Run it on a clean Linux VM with Docker (Thu)
- [x] Server README (`server/README.md`; the root README links to it): run, settings, endpoints, scoring table,
      privacy and retention, jobs

## clipctl · clipboard checker (to ship; added Tue 17)

A Go CLI in `clipctl/` (own module, not part of the server) that watches the system clipboard and asks the
desktop agent's local scan API (`127.0.0.1:8897`, `POST /scan`, `agent/panopticon_agent/localscan.py`)
whether the copied text holds sensitive data. No detection of its own: the agent's DLP and policy decide.
What it adds over today: the extension checks pastes into AI sites (`extension/content.js`) and the proxy checks
what is sent to AI domains; nothing checks text at copy time. Code done (below); waits on the two decisions.

**Blocked on Evgenii (agent):**
- [x] Access to `:8897`: done Wed 18 (agent T59, A133): the agent runs with `--local-clients`; checked live Thu 19.
      Was: the agent answers 403 unless `Origin: chrome-extension://<allowed id>` (A67), so clipctl
      can't call it. Needs a decision on how a local CLI is allowed in. Faking the extension's Origin would work
      but defeats A67. Note for that talk: A67 stops web pages, not local programs, which can set any Origin
- [ ] Privacy sign-off: clipctl reads every copy (passwords, private messages, things that never reach an AI
      tool), a bigger step than checking only what goes to AI tools. Decide what may be read, what is
      shown, and whether anything is reported to the server (today: nothing; no contract event for it)

**Code (`clipctl/`):**
- [x] `internal/scan`: `Client.Scan` posts `{"text": ...}`, returns matches; non-200 is a `*StatusError` naming the
      status; text never in errors or logs; 30 s timeout → `clipctl/internal/scan/scan_test.go`
- [x] `internal/clip`: `New`, `Read`, `Watch` over `golang.design/x/clipboard` v0.11 (cgo + X11; Wayland via XWayland).
      Thin wrapper, no unit tests (needs a display); checked by hand with `wl-copy`
- [x] `main.go`: `check` (exit 0 clean or empty / 1 found / 2 error) and `watch`; prints categories and counts only
      → `clipctl/main_test.go` (fake clipboard and agent; every test checks the text never reaches the output)
- [x] Texts over 1 MiB (the agent's limit, 413): not sent, "not checked" message, exit 2 → `TestScanTooLargeIsNotSent`
- [x] Agent not running, 403 or no policy yet (503): clear message, `watch` keeps going
      → `TestCheckAgentErrors`, `TestWatchReportsFindingsAndSurvivesErrors`
- [ ] Use the clipboard's `Sensitive` flag (set by password managers): skip those copies or report them
- [ ] Packaging and start on login (systemd user unit / LaunchAgent), next to the agent's install
- [x] README (`clipctl/README.md`): what it does, what it reads, how to run it
