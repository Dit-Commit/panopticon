# Panopticon

**See and control what your company sends to AI tools: from the browser, the network and the
AI agents running on employees' machines.**

Employees paste customer IBANs, card numbers, Greek tax and social security numbers (ΑΦΜ, ΑΜΚΑ),
API keys and confidential documents into ChatGPT, Claude, Gemini or DeepSeek, and coding agents
read files and send them to AI services on their own. The company usually cannot see any of it.

Panopticon puts three sensors on the endpoint and a server with a dashboard in the middle:

- a **browser extension** that checks a paste or a file before it leaves the page,
- a **desktop agent (network DLP)** that checks every request to an AI site, from any browser or
  command-line tool, and logs, warns, redacts or blocks it according to company policy (when it
  redacts, it puts your real values back into the AI's answer, so the AI never sees them),
- an **EDR sensor** (Linux) that spots autonomous AI agents by what their processes do, and catches
  sensitive files flowing to AI endpoints and decoy (canary) files being touched,
- a **server and dashboard** where security analysts see risk-scored events and alerts, set
  policy per company, department or employee, and get an inventory of the AI tools in use.

The data itself never leaves the laptop: sensors send only the category, a count, a masked
snippet (`*******42`) and a keyed hash.

## Quick start

Needs Docker with Compose (Linux, or Docker Desktop / Colima on macOS / Windows).

```bash
git clone <this repo> && cd panopticon
docker compose up --build
```

Then open **http://127.0.0.1:3000** and click **Explore as analyst** on the sign-in screen (or sign in
as `analyst` / `analyst-demo`; `reviewer` / `reviewer-demo` can also reveal names). These are public demo
accounts. Analysts see employees as pseudonyms; a reviewer can reveal one, and every reveal is logged.
For a real deployment set your own `DASHBOARD_USERS` and build the dashboard with `VITE_DEMO_LOGIN=off`;
`DASHBOARD_LOGIN=off` in `.env` turns the login off. Use `127.0.0.1`, not `localhost`:
some Docker setups on macOS publish ports on IPv4 only.

### A 5-minute tour

1. **Dashboard, http://127.0.0.1:3000** (sign in with **Explore as analyst**). Overview shows live events: `traffic-gen` sends clean and
   sensitive prompts through the real desktop agent about once every 40 s, and the EDR watches a
   scripted AI coding agent. A first-visit tour and the **How it works** buttons explain each page.
2. **Try page, http://127.0.0.1:3200.** Click a sample (card, IBAN, ΑΦΜ, Greek name, ...) or type
   your own text, or drop a PDF / Word / image file, and **Send to the AI**. It goes through the real desktop
   agent in its container to a fake AI site. The page says **blocked**, **redacted**, **passed** or
   **clean**, and which data it found.
3. **Change the policy on the same page** (Settings, right): set the mode to **Redact**, tick
   **Person name** (under "Presidio, tier 2"), **Save**, wait for "Applied by the agent" (up to ~30 s), and send
   `Write to John Smith at john@example.com` again. You see **What the AI saw**
   (`[REDACTED:person_name_1] at [REDACTED:email_1]`) and **Answer you got back**, with the real
   values put back by the agent: the AI never saw them. Tick **Project names and codenames**
   too and send the **Project name** sample: tier 3 (GLiNER) finds "Bluefin" from the context alone
   and the AI sees `[CODENAME_1]`. **Reset to demo default** puts it back.
4. **All samples in one command:** `scripts/try-all.sh` sends 15 published test values (English
   and Greek) through the agent and prints the result of each.
   One value of your own: `scripts/try.sh "my card is 4111 1111 1111 1111"` or `scripts/try.sh -f file.pdf`.
5. **Back on the dashboard**, open **Logs** (filter on laptop `demo-linux-01`) or **Alerts**: each try
   is an event with the category, a masked snippet and a risk score, never the text itself.

**Or in your own browser** (Chrome / Edge): open **http://127.0.0.1:3000/extension**, download the
extension, load it (Developer mode → Load unpacked), reload the page and click **Connect this
browser**. Then paste one of the test values from that page into ChatGPT or Claude: the extension
warns, masks or blocks it, and the event appears on the dashboard. The dashboard's first-visit tour
and its **How it works** panels explain each page.

A fresh clone needs no setup: Compose reads `.env.example`, which holds public demo values only.
**The first build takes about 8 minutes and about 5 GB of downloads** (measured Fri 20 Nov on a
Mac with Colima, starting from an empty Docker: about 5½ minutes to build, 2 to start and check).
Most of it is the desktop agent's image (4.4 GB: OCR, the tier-2 Presidio models and the tier-3
GLiNER model with CPU-only PyTorch). Later starts take seconds.

**What you see**

| On the dashboard | Where it comes from | Real or demo? |
|---|---|---|
| 50 employees, 14 days of history, 4 risky employees | `server/seed/demo.sql`, loaded once (`SEED_DEMO=true`) | Synthetic data, labelled "demo seed: status simulated" |
| Live events from `demo-linux-01` (network DLP) | The **real desktop agent** in a container; `traffic-gen` sends labelled prompts (clean and sensitive) through it to a fake AI site every 5 s | Real detection and blocking, scripted input |
| Live events from `demo-linux-01` (EDR) | The **real EDR sensor** watching `agent-sim`, a scripted AI coding agent | Real detection, scripted behaviour |
| Your own tries from http://127.0.0.1:3200 (`demo-linux-01`) | The **real desktop agent**, your text | Real detection, real input |
| One taint finding from `edr-replay-demo` | A recorded Claude agent session replayed through the EDR once | Real detection, recorded input |

Useful commands:

```bash
docker compose ps                                  # 13 services; edr-replay exits after one run, as intended
docker compose stop traffic-gen agent-sim          # quiet the scripted traffic
docker compose down                                # stop
docker compose down -v                             # stop and wipe the database
scripts/try-all.sh                                 # 15 test values through the real agent, one line each
scripts/fresh-clone-check.sh                       # clone, build with no cache, start and run 20 checks
```

Full testing guide for macOS and Linux (the stack, the agent on a real laptop, the extension,
real AI sites, troubleshooting): **[`docs/TESTING.md`](docs/TESTING.md)**.

## Architecture

```
 Employee laptop                                                    Server (Docker)
 ┌───────────────────────────────────────────────┐
 │ Browser ── extension (paste / file check) ────┼──┐
 │    │                                          │  │
 │    │ PAC: AI hosts only                       │  │   events          ┌──────────────┐
 │    ▼                                          │  ├─────────────────▶ │  Go server   │
 │ Desktop agent (network DLP, 127.0.0.1)        │  │   (masked,        │  scoring,    │──▶ PostgreSQL 16
 │  proxy → extract → DLP → policy → event queue ┼──┤    batched)       │  policy,     │
 │    ▲                                          │  │                   │  alerts      │──▶ alert webhook
 │ curl / Python / Node (CA + proxy variables)   │  │ ◀──────────────── └──────┬───────┘
 │                                               │  │  policy,                 │ /api/
 │ EDR sensor (Linux): processes, files, network ┼──┘  hash key                ▼
 │  → agent loop, taint flow, canary touch       │                    Dashboard (React, nginx :3000)
 └───────────────────────────────────────────────┘                    analysts and reviewers
```

- **One contract** ([`contract/`](contract/)): OpenAPI plus JSON Schemas for every request and
  event, checked in CI. Sensors send strictly (unknown fields are rejected).
- **One address**: nginx on `:3000` serves the dashboard and forwards `/api/` to the server.
  Sensors and the dashboard use the same URL.
- **Policy flows down, events flow up.** Sensors pull the effective policy on heartbeat (changes
  apply within ~30 s, no restart); events queue on disk and are sent in batches, so nothing is lost
  while the server is down.

## Components

| Folder | What it is | Main features | Docs |
|---|---|---|---|
| [`agent/`](agent/) | **Network DLP**: desktop agent (Python, mitmproxy) for macOS, Linux and Windows | Decrypts AI hosts only; reads chat text and uploaded files (PDF, Office, images with OCR); tier-1 detection with checksums (card, IBAN, ΑΦΜ, ΑΜΚΑ, API keys, email, codenames, confidential-document fingerprints) tier-2 (names, phones, addresses via Presidio) and tier-3 (project names, codenames, companies, passwords from context via GLiNER); log / warn / redact (numbered placeholders, real values put back in the answer) / block; company-vs-personal account control; finds exposed local AI servers and risky MCP servers; one-command `install` / `uninstall` | [`agent/README.md`](agent/README.md) |
| [`extension/`](extension/) | Browser extension (Chrome / Edge, Manifest V3, no build step) | Checks pastes, typed prompts and files on AI sites before they are sent; banner with the policy's decision; masked events | [`extension/README.md`](extension/README.md) |
| [`edr/`](edr/) | **Sentinel EDR** sensor for Linux (Python, standard library; Tracee eBPF or `/proc`) | Detects autonomous AI agents (statistical agent-loop detector), taint flows from sensitive files to AI endpoints, canary-file access, local model loads; optional freeze of a misbehaving agent; held-out evaluation with confidence intervals | [`edr/README.md`](edr/README.md) |
| [`server/`](server/) | Go API + PostgreSQL | Risk scoring per event and per employee; alerts with review workflow; policy inheritance (default → department → employee); AI tool catalog with risk ratings; silent-sensor detection; pseudonymised views and logged reveals; signed alert webhook; retention | [`server/README.md`](server/README.md) |
| [`dashboard/`](dashboard/) | React + Vite + Tailwind | Overview with live feed, Alerts queue, Logs with filters and CSV export, Policies, Endpoints, Analytics, AI tools, Employees; light / dark; works on a phone | [`dashboard/README.md`](dashboard/README.md) |
| [`contract/`](contract/) | API and event contract | OpenAPI, JSON Schemas, examples, `validate.py` | [`contract/README.md`](contract/README.md) |
| [`clipctl/`](clipctl/) | Clipboard checker (Go CLI) | Checks copied text with the desktop agent's local DLP; prints categories only | [`clipctl/README.md`](clipctl/README.md) |
| [`redteam/`](redteam/) | Red-team harness for the DLP | ~490 obfuscated variants, every failure kept as a regression test | [below](#red-team) |
| [`demo/`](demo/) | Demo services | `mock-ai` (fake AI site we wrote), `traffic-gen` (labelled prompts) | [`agent/README.md`](agent/README.md#in-docker-the-demo) |

## How well it works

Honest numbers, measured on our own synthetic data; the details are in each component's README.

**Network DLP (desktop agent)**
- **Red team, 486 disguised values** (`redteam/run.py`, Fri 20 Nov): **12.3% get through**
  (61.7% on Tue 17 Nov). Nothing gets through with dashes, zero-width characters, fullwidth or
  look-alike letters, Base64, URL-encoding, JSON or code blocks. What still gets through: a value
  split across lines with words in between (all 40 cases), and API keys typed one character at a
  time with spaces (`s k - a n t ...`). Of 759 attacks recorded over all rounds, 207 still get
  through, the same split-line and spread-key families.
- **Recall per category** (red team): IBAN, card, ΑΦΜ / ΑΜΚΑ 92%, API keys 75%.
- **False positives:** tier 1 (checksums) flagged 0 of 200 everyday English and Greek texts
  (`agent/eval/fp_check.py`); tier 2 (Presidio) flagged 11 of 200, mostly capitalised words read as
  names. Tier 3 (GLiNER) found the secret in 9 of 12 secret prompts with no false marks on 12
  harmless ones, a small first sample.
- **Live, through Docker:** 0.4 to 0.7 s per prompt with all three tiers.
- **Resource use:** the agent alone is about 55 MB of RAM; the optional AI models bring it to
  about 0.5 GB (tier 2) or 1.9 GB (tier 3). Which tiers to use where, and how to make it lighter:
  [`agent/README.md`](agent/README.md#resource-use-and-how-to-choose-the-tiers).

**EDR** (held-out sessions, scored once, ship rule fixed before scoring; [`edr/README.md`](edr/README.md#results-held-out-scored-once-see-the-e159-exposure-note-below))
- Codex agent runs detected 28 of 30; Claude Haiku 30 of 30; Codex told to avoid detection, 23 of 23.
- **0 false alarms** in about 15 host-hours of developer desktops and VS Code.
- Misses: aider with a local model (0 of 10, the model runs outside the agent's process tree);
  scripts that call an AI in a fixed loop alarm (17 of 24), because from outside they look like an agent.

## Security and privacy

- **No raw content reaches the server.** Only categories, counts, masked snippets and HMAC hashes
  (keyed with a server secret the sensors receive at registration).
- **Secrets stay out of git.** `.env` is git-ignored; `.env.example` contains only clearly labelled
  public demo values. For a real deployment: `cp .env.example .env` and set your own `HASH_KEY`
  (`openssl rand -hex 32`), database password and dashboard users. Sensor tokens are stored hashed
  on the server and in the OS keyring on the laptop; dashboard passwords as bcrypt.
- **Containers:** official `postgres:16` for the database, every other image built from this repo.
  Only port 3000 is published, plus the try page on `127.0.0.1:3200`. The EDR runs unprivileged by default (no root, no added
  capabilities); the eBPF mode is opt-in (`EDR_TRACEE_WAIT_S=15 docker compose --profile ebpf up --build`).
- **All data is synthetic:** published test values (card `4111 1111 1111 1111`), `example.com`
  emails, generated demo employees, and a fake AI site. No real personal data.
- **GDPR and EU AI Act:** where Panopticon stands (data minimisation, retention, rights, the
  AI Act's high-risk employment category) and what a company must do before using it on real
  employees: [`docs/COMPLIANCE.md`](docs/COMPLIANCE.md).

## Tests

```bash
(cd agent && python3 -m venv .venv && .venv/bin/pip install -e '.[test]' && .venv/bin/python -m pytest -q)
(cd edr && uv venv --python 3.11 && uv pip install -e '.[test]' && uv run --no-sync pytest)
(cd server && go test ./tests/)
(cd dashboard && npm ci && npx vitest run)
(cd extension && node --test tests/)
python3 contract/validate.py
python3 redteam/run.py --regress
```

Details per component in its README and in [`docs/TESTING.md`](docs/TESTING.md). The design
document is [`docs/Panopticon_Architecture.html`](docs/Panopticon_Architecture.html).

## Red team

`redteam/` attacks the DLP with ~490 synthetic variants (12 bypass techniques: spaces, zero-width,
fullwidth, Greek homoglyphs, Base64, URL-encoding, split lines, ...), judges each one with a
deterministic oracle (miss / leak / false positive) and keeps every failure in `regression.jsonl`.
Python 3.11+, standard library only, no network.

```bash
python3 redteam/run.py                 # full run against agent/panopticon_agent/dlp, writes redteam/report.md
python3 redteam/run.py --regress       # re-run every recorded past failure (see "How well it works" for what still gets through)
python3 redteam/run.py --round "label" # also append a line to redteam/rounds.md
```

See `redteam/README.md` for the fix loop.

## AI used, and how we worked

- **Inside the product**, all local (no prompt is sent to a cloud AI to be checked):
  regex + checksums (tier 1), Microsoft Presidio with spaCy (tier 2, names, phones,
  addresses), GLiNER `urchade/gliner_multi_pii-v1` (tier 3, project names, codenames,
  companies, passwords from context), Tesseract OCR for images and scanned PDFs.
- **To build it**: Claude (Claude Code) as the advisor, Claude Opus 5.5 writing the code,
  Gemini writing the tests and reviewing, each step approved by a human. Test-first, one
  agent per role, a different model reviews.

Details, the models we tested and rejected, and the full workflow:
[`docs/AI_AND_WORKFLOW.md`](docs/AI_AND_WORKFLOW.md).
