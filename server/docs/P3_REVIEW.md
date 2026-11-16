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
