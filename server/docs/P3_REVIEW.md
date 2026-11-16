# P3 hardening: review notes (Mon 16 Nov)

Branch `server/p3-hardening`, merged to `main`. This file records what was decided for each P3
item, the options we didn't take, and how it was checked, so reviewers and teammates don't
have to piece it together from the code. The short list of decisions is also in
`server/TODO.md` → "Decisions made".

| Item | Commit | Code | Tests |
|---|---|---|---|
| `HASH_KEY` into `.env` | `88ab0de` | `.env.example`, `docker-compose.yaml` | `podman compose config` (manual) |
| Rate limit on `POST /api/events` | `04d5ce1` | `internal/ratelimit`, `internal/api/events.go` | `tests/ratelimit_test.go`, `TestIngestRateLimitIs429` |
| Nightly job | `3f34fa6` | `internal/jobs`, `main.go` | `tests/jobs_test.go` |
| Alert webhook (contract) | `fac8ec9` | `contract/schemas/alert-webhook.schema.json`, `openapi.yaml` `webhooks:` | `contract/validate.py` |
| Alert webhook (server) | `7fa3d38` | `internal/webhook`, `internal/api/events.go` | `tests/webhook_test.go` |

---

## 1. `HASH_KEY` and settings in `.env`

**Decision.** Compose loads `.env.example` (in git), then `.env` (git-ignored) on top of it if it
exists:

```yaml
env_file:
  - path: .env.example
  - path: .env
    required: false
```

`.env.example` holds a public demo `HASH_KEY` (the same value compose used before, so existing
databases and enrolled sensors keep matching hashes), plus `SEED_DEMO`, the webhook settings and
the rate limits.

**Why.** P4 is "fresh clone, `docker compose up --build` on a clean VM": that has to work with no
setup step. A real deployment copies the file to `.env` and sets its own key.

**Options not taken.**
- Fail when `.env` is missing (`${HASH_KEY:?…}`): every deployment would get its own key, but a
  fresh clone fails until someone reads the README.
- Generate a key on first start: the most convenient, but adds an init script and makes compose
  more complicated.

**Trade-off to know.** Anyone who doesn't create `.env` runs with a published key, so content
hashes (`hmac:`) and webhook pseudonyms can be recomputed by anyone. Acceptable for the demo; the
README (P4) must say "copy to `.env` and change `HASH_KEY`" for anything real.

**Note.** Changing `HASH_KEY` on a running deployment makes old content hashes and pseudonyms
unmatchable with new ones. Sensors pick up the new key at their next register.

---

## 2. Per-agent rate limit on `POST /api/events`

**Decision.** Two token buckets per agent, and a batch must fit both:

| Bucket | Rate | Burst | Env |
|---|---|---|---|
| requests | 60 / min | 20 | `RATE_LIMIT_REQUESTS_PER_MIN`, `RATE_LIMIT_REQUESTS_BURST` |
| events | 1,500 / min | 1,000 | `RATE_LIMIT_EVENTS_PER_MIN`, `RATE_LIMIT_EVENTS_BURST` |

Over either one: the whole batch gets **429** `{"error": …}` with a **`Retry-After`** header (whole
seconds until the batch would fit). Nothing from the batch is stored. The contract already lists
429 for this route.

**Why these numbers.** A healthy agent sends about one batch every 5 s (the outbox's `BATCH_WAIT`),
roughly 2% of the budget. After an outage, the agent can send a 1,000-event backlog at once, then
1,500 events a minute.

**Details reviewers should check.**
- **A refused batch takes nothing** from either bucket (both reservations are cancelled). Without
  that, retries that can't pass the events bucket would also drain the requests bucket and lock
  the agent out longer. Covered by `TestRateLimitRefusalTakesNoTokens`.
- The check runs **after** the batch is decoded and its size checked (1–50), so a malformed body
  is a 400 and doesn't count. Garbage bodies still cost a decode, capped by `maxBody` (1 MiB).
- The limit is keyed by the **agent id from the bearer token**, so it applies only to authenticated
  sensors. Unauthenticated floods are stopped by `SensorAuth` (401), not by this limit.
- `Validate` refuses an events burst below 50, because a full contract batch could then never pass.
- State is **in memory**. A restart resets every bucket to full, which is fine for a flood guard.
  An agent's entry is dropped once it has been idle long enough for both its buckets to be full
  again, so the map can't grow without bound.

**What the sensors do.** The agent's outbox already treats 429 as retryable: it keeps the batch and
backs off from 5 s up to 300 s. It doesn't read `Retry-After`, so nothing is lost; it may just wait
longer than needed. The extension and the EDR sensor should do the same. To confirm with Steve and
Marios.

**Options not taken.**
- Count requests only: simpler, but a 50-event batch costs the same as a 1-event batch.
- Count events only: fairer, but doesn't stop a flood of tiny requests.
- Write the bucket ourselves: no dependency, but `golang.org/x/time/rate` is the Go team's
  standard implementation and accepts an explicit time, so tests still use a fake clock. **New
  dependency: `golang.org/x/time` v0.16.0.**

---

## 3. Nightly job: retention (D9) and risk recompute

**Decision.** `internal/jobs`, started by `main` in a goroutine. It runs **once at startup**, then
every night at **03:00 Europe/Athens** (`NextRun` builds the time from the local calendar date, so
DST changes still give 03:00). One round = retention, then risk recompute. Errors are logged and
the next round tries again.

### Retention

`alerts.event_id` has `ON DELETE CASCADE`, so deleting an event deletes its alert. A plain
"events older than 90 days" would have removed alerts long before their 180 days, open ones
included. So, in one transaction:

1. Delete **reviewed and dismissed** alerts whose `reviewed_at` is more than **180 days** old.
2. Delete events older than **90 days** that **have no alert** (including events whose alert step 1
   just removed).

Result:

| Event | Kept? |
|---|---|
| no alert, ≤ 90 days old | yes |
| no alert, > 90 days old | deleted |
| open (`new`) alert, any age | **yes, forever**: an analyst still has to look at it |
| closed alert, reviewed ≤ 180 days ago | yes |
| closed alert, reviewed > 180 days ago | alert deleted, then the event if it is > 90 days old |

**Options not taken.**
- Open alerts also expire after 180 days: nothing would stay forever, but an alert nobody looked at
  could disappear silently.
- A plain 90-day delete: simple, but it loses the 180-day rule for alerts.

**For the README privacy section:** open alerts are kept until reviewed. That's a storage-limitation
point to state openly (GDPR art. 5(1)(e)).

### Risk recompute

`employees.risk_score` used to change only at ingest, so an employee who stopped triggering events
kept their score forever. The nightly round recomputes every employee from the last 30 days
(`scoring.EmployeeRisk`), and updates only the rows that changed. Ingest now calls the same
`jobs.UpdateEmployeeRisk`, so there is one copy of that query.

**Behaviour change.** Ingest used SQL `now()` (the transaction start) for the 30-day window; it now
uses the handler's `time.Now()`. These are milliseconds apart.

**Options not taken.**
- 03:00 only, not at startup: after a restart, scores could be a day stale.
- Every hour: risk decay would show sooner, but retention would run 24 times a day for no gain.

---

## 4. Alert webhook

### Contract first

The body is a new outbound format, so it went into `contract/` (rule 1) before any server code:
`schemas/alert-webhook.schema.json`, `examples/alert-webhook.json` (checked by `validate.py`, 28/28),
and a `webhooks: alertCreated` entry in `openapi.yaml` (OpenAPI 3.1). No sensor or dashboard
change is needed. The dashboard's generated `types.ts` was not regenerated (no `node_modules`
here). Steve can regenerate it whenever; nothing in it changes for the existing paths.

### Body

Generic JSON for a SIEM, plus a `text` line that Slack and Teams incoming webhooks show as is:

```json
{"alert_id": "…", "event_id": "…", "severity": "critical", "risk_score": 80,
 "event_type": "dlp_match", "action_taken": "blocked", "ai_tool": "ChatGPT",
 "dlp_matches": [{"category": "iban", "count": 1}], "employee": "emp-3f2a",
 "department": "Finance", "occurred_at": "2026-11-16T09:41:07Z",
 "text": "Panopticon: CRITICAL alert (risk 80): dlp_match on ChatGPT, iban ×1, blocked. emp-3f2a, Finance."}
```

**Never sent:** name, email, OS user, hostname, the masked snippet, the content hash. The
architecture doc allows the masked snippet; we left it out anyway, so the receiver (often a chat
channel) never sees even a partial value. `TestIngestPostsNewAlertsToTheWebhook` checks for each of
these.

### Pseudonym

`employee` = `"emp-"` + the first 4 hex characters of HMAC-SHA256(`HASH_KEY` bytes, employee id).
This is the architecture doc's proposal for D4. **D4 is still open**: if the team picks this
scheme for the dashboard, reuse `webhook.Pseudonym` (or move it to its own package). If it picks
another, the webhook should switch too, so both show the same name.

**Known limits.**
- 4 hex characters = 65,536 values. Two employees in a large company can share a pseudonym. Fine
  for a demo-sized company; widen it if D4 adopts the scheme.
- With the public demo `HASH_KEY` (section 1), anyone can recompute pseudonyms from employee ids.
  A real deployment must set its own key.

### Delivery

- Sent **after the ingest transaction commits**, so the alert exists when the receiver hears about
  it, and **in the background**, so a slow receiver never delays the sensor's response.
- **3 tries**, 1 s and then 4 s apart, 5 s timeout each. Any 2xx is delivered. After the third
  failure it gives up and logs it. Nothing is queued on disk, so alerts raised while the receiver
  is down are not resent later. They are still on the dashboard's Alerts page.
- A server restart while a delivery is in flight loses that delivery.
- Duplicates (resent events) create no alert, so no webhook.

### Authentication

Optional `ALERT_WEBHOOK_SECRET`. If set, the header
`X-Panopticon-Signature: sha256=<hex HMAC-SHA256(secret, raw body)>` (like GitHub webhooks). The
secret never goes over the wire, and the receiver can tell whether the body was changed. There is
no timestamp in the signature, so a captured request could be replayed; the receiver can drop
repeated `alert_id`s.

**Options not taken.** A plain secret header (the secret on the wire), or none (the URL is the
secret, as with Slack).

### Logging

The server never logs the webhook URL (Slack-style URLs are secrets) or the body. Failures log
the alert id plus an HTTP status or an error type. Startup logs only `alert webhook: on`.
`ALERT_WEBHOOK_URL` must be an absolute http(s) URL, or the server refuses to start.

---

## How it was checked

- **93 tests** in `server/tests/` (75 before, 18 new), all passing against Postgres, and with
  `-race`.
- **Deliberate bugs**: removing the token refund in the limiter, and making retention ignore
  alerts. Each failed its tests.
- **Live container** with a temporary `.env` (requests burst 3) and a local receiver:
  - batches 1–3 → 200; batches 4–5 → 429, `Retry-After: 10`;
  - the 3 alerts reached the receiver, all with valid signatures;
  - the nightly round ran at startup (`retention deleted 0 …`, `risk recompute changed 0 …`).
  The test `.env` was removed afterwards; without it the server logs no `alert webhook: on`.

## Open, for the team

- **Steve / Marios:** the extension and the EDR sensor should treat 429 like a network error
  (keep the batch, back off). Reading `Retry-After` is optional.
- **Steve:** regenerate `dashboard/src/api/types.ts` when convenient (only `webhooks` added).
- **Everyone:** compose now reads `.env.example` / `.env`. To use a webhook or your own key,
  `cp .env.example .env` and edit.
- **D4:** confirm or replace the `emp-xxxx` pseudonym (section 4).
- **README (P4):** `.env` setup, the open-alerts-are-kept retention rule, and the webhook format.

---

# Part 2 (Mon 16 Nov, evening): branch `server/p3-tools-and-catalog`

Every item went **contract first** (schema + example + `validate.py`, a row in `contract/README.md`),
then the server, with tests. Contract JSON that is hand-formatted was edited as text, so each diff
shows only the change.

| Item | Contract | Server | Migration | Tests |
|---|---|---|---|---|
| Computed tool rating | `49abafd` | `70cd077` | 004 | `TestRateTool`, `TestAIToolsListAndUpdate`, `TestCatalogRatingsMatchAttributes` |
| 104-tool catalog | none | `fcd0665` | 005 | `TestCatalogDomainsDontOverlap` |
| `account` | `a44c69c` | `8f13b32` | 006 | `TestAccountToolPoints`, `TestAccountScoringFilterAndBreakdown` |
| Shadow AI | `95d726a` | `86ad4de` | none | `TestAIToolsListShadowAI` |
| Silent sensors | `dba6949` | `9cc3c6a` | 007 | `TestSilentSensors` |
| Login, pseudonyms, reveal (D4) | `614d57b` | (this commit) | none | `tests/auth_test.go` |

## 5. Tool rating computed from attributes

**Decision.** `ai_tools` gets `trains_on_data`, `data_region` (`eea`/`us`/`cn`/`other`) and
`retention_days`. `scoring.RateTool`: trains on your data +15, outside the EEA +10, retention
over 30 days +5; 0 = low, 5–15 = medium, 20+ = high. `rating_reasons` lists each attribute that
added points. **`risk_rating` is no longer settable**: the PATCH takes the attributes.

- **Unknown counts as the risky answer** (null → the points). The doc only says this for
  retention; we applied it to all three, like an unknown tool scoring as high risk.
- Sanctioning doesn't change the rating; it makes the tool's points 0, as before.
- The stored `risk_rating` column is recomputed on every PATCH (ingest scores with it), and the
  API recomputes it on every read, so the rating and its reasons can't disagree.
- The 7 original tools got attribute values that **reproduce the ratings agreed on Sun 15**, so
  no score changed. They are first-pass assumptions; review them on the AI tools page.

**Breaking for the dashboard:** the AI tools page's rating dropdown sends `risk_rating`, which
now gets a 400. Steve: replace it with the three attribute fields and show `rating_reasons`.

## 6. Catalog of 104 tools

**Decision.** Migration 005 adds 97 tools: chat assistants, developer APIs (`api.openai.com`,
`api.anthropic.com`, …), coding, writing, research, meetings, slides, media, audio.

- **Only AI-specific hostnames.** Every domain goes into each sensor's `ai_tool_domains`, so the
  agent's proxy watches it. Tools whose AI sits inside a general app (Notion, Canva, Grammarly,
  Replit) are left out, so the proxy never intercepts the whole app. They show up as shadow AI
  when a sensor names them.
- **Attributes unreviewed:** `trains_on_data` and `retention_days` are NULL. `data_region` is set
  only for clear cases (`cn` for Chinese vendors, `eea` for EU vendors). So every new tool rates
  **high**: the same 30 tool points an unknown tool already scored, so no event score changes.
- Only Microsoft Copilot is sanctioned.
- A generator checked, and `TestCatalogDomainsDontOverlap` keeps checking, that no domain repeats
  or nests inside another tool's. It caught `api.perplexity.ai` under `perplexity.ai`.

**Agent team:** `ai_tool_domains` grows from 9 to about 110 hostnames.

## 7. `account` on events

**Decision.** An optional `account` (`corporate`/`personal`/`anonymous`/`unknown`, or null) on
events. Scoring per the doc replaces the tool's points: corporate 0, personal max(tool, 20),
anonymous 30; unknown or absent keeps the tool's points. `?account=` filters events, CSV and the
breakdown, and `by=account` breaks down by it (events without an account are left out).

- Example: an IBAN pasted into sanctioned Copilot scores 35 (medium), but 55 (high, so it
  alerts) from a personal account.
- **Not done:** the policy's `accounts` block (`require_corporate`, `company_email_domains`, …):
  that's sensor behaviour for the agent and extension teams.

## 8. Shadow AI in the inventory

**Decision.** `GET /api/ai-tools` also lists tools that sensors reported but that match no catalog
tool **by name or by domain** (the same rule scoring uses), with `in_catalog: false`, the domains
seen, all attributes unknown (so high), and usage counts. They can't be PATCHed (404).

**Follow-up if wanted:** `POST /api/ai-tools` to add a shadow tool to the catalog (not in the contract).

## 9. Silent sensors

**Decision.** Every minute (`jobs.EveryMinute`):
- an **extension** quiet for 10 min while the **same employee's** desktop agent heartbeated in the
  last 5 min, or
- an **EDR sensor** quiet for 10 min while the desktop agent **on the same host** is online

gets one server-side `sensor_silent` event (base 50 → a high alert, posted to the webhook too).
The event's `agent_id` and `source` are the silent sensor's.

- **One event per silence:** `agents.silent_since` is set when it's reported and cleared by the
  sensor's next heartbeat or events. A long silence doesn't create an event a minute.
- An idle extension on a laptop whose agent is also offline isn't reported (the laptop is
  probably off).
- Sensors can't send `sensor_silent` (rejected at ingest). Dashboard filters accept it.
- The demo seed has only desktop agents, so the seed never triggers it.

## 10. Dashboard login, pseudonyms and reveal (D4)

**Decision.** The architecture doc's proposal, behind **`DASHBOARD_LOGIN` (off by default)** so
today's dashboard keeps working until it has a login page.

- Users in `.env`: `DASHBOARD_USERS='name:role:bcrypt-hash,…'` (single quotes: compose expands `$`).
  `go run ./cmd/hashpw` makes a hash. `.env.example` has two **public demo accounts**
  (`analyst`/`analyst-demo`, `reviewer`/`reviewer-demo`). Change them for anything real.
  **New dependency: `golang.org/x/crypto`** (bcrypt).
- `POST /api/login` → `panopticon_session` cookie: HttpOnly, SameSite=Strict, Path `/api`, 12 h,
  Secure only over HTTPS (the demo is plain HTTP). `POST /api/logout`. `GET /api/session` says
  whether login is on and who is signed in. The dashboard should call it first.
- Every dashboard route needs the cookie (401). Health, login and the sensor API don't.
- **Pseudonyms everywhere, for both roles:** stored events (`employee_name`), alerts, endpoints,
  employees (`name` = `emp-xxxx`, `email`/`os_username` null), employee detail, CSV, breakdown by
  employee. **Name search is off** while pseudonyms are on (events `q` no longer matches names;
  employees `q` matches the pseudonym only), because a name search would tell who is who.
- `POST /api/employees/{id}/reveal`: reviewers only (403 for analysts). Each reveal is logged as
  `reveal: reviewer "<user>" revealed employee <id> (<pseudonym>)`, never with the name.
- With login on, `reviewed_by` on alerts is the signed-in user; the body can't claim someone else.

**Security details reviewers should check.**
- Sessions are random 32-byte tokens kept **in memory**: a restart signs everyone out. The session
  secret is **not** derived from `HASH_KEY`, because every sensor receives `HASH_KEY` at register
  and could then forge sessions.
- Wrong password and unknown user give the same 401 and take the same time (bcrypt against a
  dummy hash).
- 5 failed attempts per username, then one per 12 s (429). Unknown usernames are counted too, so
  a 429 doesn't reveal which usernames exist. The map is pruned so random usernames can't grow it
  without bound.
- Not covered: hostnames (`FIN-LAPTOP-07`) and masked snippets can still hint at who someone is.

**Needs Steve:** a login page, 401 handling, and a Reveal button for reviewers. Until then keep
`DASHBOARD_LOGIN=off`.

## How part 2 was checked

- **104 tests**, all passing, also with `-race`.
- Mutation checks, each failing its test: shadow AI without the domain rule; silent sensors
  without the "already reported" check; stored events without pseudonyms; event search still
  matching names.
- Live container with `DASHBOARD_LOGIN=on` (temporary `.env`, removed after): 401 without a
  cookie; the demo reviewer signs in through nginx on :3000 (so the bcrypt hashes survive
  compose); employees show as `emp-xxxx` with null email; reveal returns the name and writes the
  audit line. With login off again, the dashboard page sweep is clean.

---

# After P3: MCP servers and tier-2 categories (branch `server/mcp-servers`)

## 11. `mcp_server` events

The agent team added `mcp_server` and the `mcp` object to the contract (`ecd75db`), and the DB team
added migration 003. Until this change the server rejected every MCP event (`unknown field "mcp"`).

- **Validation:** `client` 1–64, `name` 1–128, `transport` stdio/http/sse, `target` ≤253 (may be
  empty). Unknown keys inside `mcp` (e.g. `args`, `env`) are rejected, so arguments and environment
  values can't slip in. `mcp` on any other event type is rejected: the database forbids it, and a
  constraint error would otherwise fail the whole batch.
- **Scoring: base 10, and no tool points.** The event's `ai_tool` is the MCP *client* that has the
  server configured (the example's "Claude Desktop" isn't in the catalog and would add 30), not
  where data went. The doc's +20 (server not in `allowed_mcp_servers`) and +20 (secret in its config)
  need a policy field and a flag on `mcp` that the contract doesn't have yet: agent team.
- Stored events and the CSV include `mcp` (CSV column after `evidence`).

## 12. `person_name` and `phone`

Weight 10 each (architecture doc). **+10 once** when `person_name` appears with `afm`, `amka`,
`iban` or `credit_card` in the same event: a name next to an account or ID number says whose it
is. On top of the usual +5 per extra category. Example: name + IBAN into ChatGPT =
30 + 35 + 5 + 10 = 80 (critical).

## 13. `GET /api/mcp-servers`

Contract first (`mcp_server` in dashboard.schema.json, example, openapi). One row per
client + name + transport + target, built from `mcp_server` events (so it follows retention), with
the number of employees and devices that have it and first/last seen. Most widespread first, at most
500. Filters: `employee_id`, `client`. No names in it, so nothing to pseudonymize.

**Needs Steve:** an "MCP servers" page or section, and `person_name`/`phone` in the Policies page's
"Data to protect".

---

# D3 and the MCP scoring rules (branch `server/d3-and-mcp-rules`)

## 14. D3: enrollment code

- `ENROLL_CODE` in `.env` (8–128 characters; empty = off, the demo default). When set, register
  needs `enroll_code` in the body (contract, optional field); missing or wrong → 401.
- Compared in constant time, on SHA-256 digests so the lengths don't leak. Never logged.
- Wrong codes are limited **per client IP** (nginx's `X-Real-IP`; the server's own port is
  published on localhost only): 5 at once, then one every 12 s, then 429. The limiter is the one
  dashboard login uses, now shared as `ratelimit.Attempts`.
- It guards **new** registrations only. Sensors that already have a token keep working.

## 15. MCP scoring, now as the architecture doc says

**Correction:** section 11 said the doc scores `mcp_server` without the client's tool risk. It
doesn't: the doc says base 10 + the client's tool risk + 20 (not allowed) + 20 (secret in config).
That is what the server does now.

- `allowed_mcp_servers` is a policy field (default, department, employee; null = inherit). The
  default starts empty, so every server scores +20 until someone allows it. An entry matches the
  server's config name (`filesystem`) or its `target` (URL host or command). The doc proposes
  package names, but the contract's `mcp` object has none.
- `PUT /api/policies/{id}` may leave `allowed_mcp_servers` out (it keeps its value), so the
  dashboard's existing Policies page keeps saving. The default policy can't set it to null.
- `secret_in_config` (optional on `mcp`): +20. The agent sets it when tier 1 finds an api_key in
  the server's config entry.
- So that the client's risk is real rather than "unknown = 30", migration 008 adds the AI clients
  the agent scans: **Claude Desktop** and **Claude Code** (Claude's attributes: medium) and
  **VS Code** (unreviewed: high). Cursor and Windsurf were already there.
- **Side effect:** "Claude Code" events are now rated as Claude Code (medium, 20) instead of by
  domain as "Anthropic API" (high, 30). The contract's taint example scores 60 instead of 70
  (still high).

## 16. MCP scoring aligned with the agent team (T24, A94–A97), and Mock AI (T25, A102)

The agent team approved their own design for the MCP +20s the same evening, and the server
follows it (I reviewed their contract draft, `contract/mcp-allowed-and-secret`):

- **The agent decides**, and sends two optional booleans on `mcp`: `allowed` (false = not in the
  policy's list) and `has_secret`. The server adds +20 for `allowed: false` and +20 for
  `has_secret: true`; a missing flag adds nothing. Reason: their list holds **package names**, which
  are in the command's arguments, and those never leave the laptop (A73). Section 15's server-side
  matching on `mcp.name`/`mcp.target` and the `secret_in_config` field are gone.
- `allowed_mcp_servers` is optional in the policy: **null or missing = the company keeps no list**
  (the agent then leaves `allowed` out). Migration 009 turns 008's empty default list into "no list".
  Lists are unique, at most 200 entries.
- One addition to their draft, flagged to them: a `PUT` that leaves `allowed_mcp_servers` out keeps
  the current list, so a Policies page that doesn't edit it can't wipe it.
- The client's tool points stay (the doc's scoring table), with Claude Desktop, Claude Code and
  VS Code in the catalog (008).
- **Mock AI** (`mock-ai`) is a catalog tool (009), so the demo agent's proxy watches traffic-gen's
  prompts to the mock-ai container (agent T25, A102). Unreviewed, so high.

## 17. DEMO ONLY: seeded laptops kept looking online; the demo workstation's block policy

**Why.** The seed's 50 fake laptops have no running sensor (their tokens are thrown away), so 90 s
after `compose up` every one showed offline (Overview: 0 / 51). The agent team's T25 brings one
real sensor (`demo-linux-01`) and leaves the rest to the server.

**Decision (team lead): simulate, and say so.**
- Migration 010 adds `agents.demo_status` (`online` / `offline`, NULL for every real sensor) and
  marks already-seeded databases by the seed's hostname pattern. The seed sets it for new ones:
  45 `online`, 5 `offline` (offline on purpose, as before).
- Only with `SEED_DEMO=true`, `jobs.RunDemoKeepalive` moves `last_seen` to now every 30 s for
  `demo_status = 'online'`. Nothing else: no events, alerts, scores or employee risk.
- **Labelled:** those rows' `detail` reads "demo seed: status simulated" (or "offline on purpose"),
  and the Endpoints API returns it even while they're online, so the page shows it under the
  status. The server logs "demo keepalive: on ... simulated" at start. README and `.env.example`
  say `SEED_DEMO` is demo-only.
- **Never a real sensor:** the job only touches marked rows, and a real register into a seeded row
  (same hostname and OS user) clears the mark.

**A105 (agent T25).** traffic-gen counts a prompt as caught only on a 403, so the seed adds the
employee "Demo Workstation" (OS user `demo`, department "Demo") with an employee override: mode
`block`, the six tier-1 categories. Everyone else keeps the default (warn). The agent team sets
`USER=demo` on `agent-headless` (`getpass.getuser()` reads `USER` first), so the container
registers as that employee.
