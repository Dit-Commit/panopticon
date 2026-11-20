# Panopticon network DLP: the desktop agent

<!-- nav -->
[Overview](../README.md) · **Desktop agent** · [Extension](../extension/README.md) · [EDR](../edr/README.md) · [Server](../server/README.md) · [Dashboard](../dashboard/README.md) · [Contract](../contract/README.md) · [Testing](../docs/TESTING.md) · [All docs](../README.md#documentation-map)

Employees paste customer data, card numbers, Greek tax IDs and API keys into ChatGPT, Claude
or Gemini every day. The company never sees this happen. The desktop agent sits on each laptop,
between the browser (and command-line tools) and the AI sites. It reads what is about to be
sent, finds sensitive data, and does what the company policy says: log it, warn the employee,
redact the values, or block the request. The server and the dashboard learn **that** it
happened (category, count, a masked snippet), never the data itself.

It is one Python process (`python -m panopticon_agent`), standard ports on `127.0.0.1` only,
no admin rights needed. In the Docker demo it runs as the `agent-headless` container
(laptop name `demo-linux-01`).

- How to test it on macOS and Linux, step by step: [`../docs/TESTING.md`](../docs/TESTING.md)
- Contract with the server (events, policy, API): [`../contract/`](../contract/)
- Every design decision with its reason: [`docs/DECISIONS.md`](docs/DECISIONS.md); every task
  with its test list: [`docs/TASKS.md`](docs/TASKS.md); how the code is written:
  [`AGENTS.md`](AGENTS.md)

## Features

**Sees AI traffic, and only AI traffic**
- A PAC file sends only AI hosts (from the policy: ChatGPT, Claude, Gemini, Copilot,
  DeepSeek, ...) to the local proxy. Everything else goes direct and is never decrypted.
- Works for browsers (Chrome, Safari, Edge, Firefox) and for command-line tools
  (`curl`, Python `requests`/`urllib`, Node) through `install`.
- Reads chat text, JSON, form bodies (including Gemini's JSON-inside-a-form) and
  uploaded files: PDF (text and scanned, with OCR), DOCX, XLSX, PPTX, images (OCR,
  English and Greek), plain text and CSV.
- Names the program that sent the request (`Google Chrome`, `curl`, `Code Helper`).

**Finds sensitive data (three tiers)**

| Tier | What | How |
|---|---|---|
| 1 | Card numbers, IBANs, Greek AFM and AMKA, API keys (`sk-`, `AKIA`, `ghp_`, `github_pat_`, `xox*`, `AIza`, and unknown keys by entropy next to "key"/"secret"), emails | Regex + checksum (Luhn, mod-97, AFM check digit, AMKA date + Luhn). AFM/AMKA need a context word nearby (Greek or English). Values split by spaces, dashes or zero-width characters are still found. |
| 1 | Company codenames (policy `keywords`) | Whole-word, case- and accent-insensitive |
| 1 | Passages copied from confidential documents | Fingerprints: the admin hashes the documents on their own machine (`python -m panopticon_agent.fingerprint`); only hashes reach the server. The server's endpoints for uploading and handing out fingerprint sets are not built yet, so the agent can't receive a set through the server today |
| 2 (optional) | Person names, phone numbers, addresses (English and Greek) | Microsoft Presidio + spaCy models; if not installed, tier 1 runs alone |
| 3 (optional) | Project names, internal codenames, company names, passwords, found from the context ("Project Bluefin", "έργο Ωκεανός") with no list typed in beforehand | GLiNER (`urchade/gliner_multi_pii-v1`, multilingual, runs on the laptop's CPU), last 2,000 characters of a prompt, score at least 0.7; reported as `codename` (passwords as `api_key`) |

**Acts on the policy**
- `log`: let it through, record it. `warn`: let it through, desktop notice to the
  employee. `redact`: replace each value with a numbered placeholder (`[REDACTED:email_1]`,
  `[CODENAME_1]`) before it leaves, then put the real values back into the AI's answer
  (**unredact**): the AI never sees them, the employee reads a normal answer. The
  placeholder list lives only in that request's memory.
  `block`: answer `403` with the company's coach message. Through the local scan API, an
  image comes back with the matched words painted black.
- Allowed / blocked AI tools, per-category rules and `fail_mode` (`open` or `closed`:
  what happens when a scan fails) come from the server, per company, department or
  employee. A changed policy reaches the agent within one heartbeat, no restart.
- Company vs personal accounts: sets the providers' tenant-restriction headers so only
  the company's tenant can sign in.

**Watches the laptop's AI setup** (every 5 minutes)
- Local model servers (Ollama and similar) listening on the network instead of
  `127.0.0.1`.
- MCP servers configured in Claude Desktop, Claude Code, Cursor, VS Code and Windsurf,
  flagged when not on the allowed list or when their config holds a secret.

**Employee side**
- Tray icon with status and the last action; OS notifications that name the tool and
  the data categories, never a value.
- Local scan API (`127.0.0.1:8897`) for local programs: `clipctl` uses it today
  (`--local-clients`). A browser extension can be allowed with `--extension-id`, but the
  current extension scans in the page itself and does not call it yet.

**Reliable and private**
- Events wait in an on-disk queue (SQLite) and are sent in batches with backoff, so
  nothing is lost when the server or the network is down.
- The server gets the category, a count, a masked snippet (`*******42`) and a keyed
  hash. Never the prompt, never a full value, never a file.
- The agent token is kept in the OS keyring when there is one (macOS Keychain, Linux
  `secret-tool`). The data folder is private (mode 0700). Optional enrollment code.
- `install` writes down every setting it changes before changing it, and `uninstall`
  puts back exactly those, even after a crash halfway.

## Architecture

<p align="center"><img src="../docs/assets/diagrams/agent-pipeline.svg" alt="Desktop agent: one process with a PAC server, a mitmproxy proxy for AI hosts and a local scan API for the extension; requests are extracted, scanned by three DLP tiers and decided by policy (pass, warn, redact or block); masked events go through a SQLite outbox and sync to the server, which sends policy and the hash key back" width="100%"></p>

<details><summary>Text version</summary>

```
   Browser / curl / Python / Node                       Browser extension
        │  (system PAC: AI hosts only)                         │ paste, file
        ▼                                                      ▼
 ┌──────────────────────── panopticon_agent (one process) ─────────────────────────┐
 │  PAC server :8898 ──▶ mitmproxy :8899 ─────────────────▶ local scan API :8897   │
 │                         │                                    │                   │
 │                         ▼                                    │                   │
 │   extract (body, files, OCR) ──▶ dlp.scan (tiers 1, 2, 3)  ◀┘                    │
 │                         │                                                        │
 │                         ▼                                                        │
 │   policy.decide ──▶ pass / warn / redact / 403 ──▶ tray + OS notice              │
 │                     redact: AI's answer ──▶ unredact (real values back)          │
 │                         │                                                        │
 │                         ▼                                                        │
 │   events (masked snippet + keyed hash) ──▶ outbox (SQLite) ──▶ sync ─────────────┼──▶ Server :3000
 │                                                                  ▲ policy, key   │    (Go + Postgres)
 │   scanner every 5 min: exposed local AI, MCP servers ────────────┘               │         │
 └──────────────────────────────────────────────────────────────────────────────────┘         ▼
                                                                                          Dashboard
```

</details>

| Part | File | Job |
|---|---|---|
| Entry point | `__main__.py` | Starts everything in one process: tray (main thread), proxy thread, sync loop, PAC server, local scan API, scanner loop. One stop path for Quit, Ctrl-C and SIGTERM. |
| PAC | `pac.py` | `proxy.pac` built from the current policy's AI domains on every request |
| Proxy | `proxy_addon.py` | mitmproxy addon: extract → scan → decide → act → notify → event |
| Extraction | `extract/body.py`, `extract/files.py`, `extract/image_redact.py` | Text out of request bodies, multipart uploads, documents and images |
| Detection | `dlp/__init__.py`, `dlp/validators.py`, `dlp/keywords.py`, `dlp/tier2.py`, `dlp/tier3.py`, `fingerprint.py` | The three tiers above |
| Decision | `policy.py`, `redact.py`, `unredact.py`, `tenants.py` | log / warn / redact / block; numbered placeholders out, real values back into the answer; tenant headers |
| Events | `events.py`, `outbox.py`, `sync.py` | Contract-shaped events, the disk queue, register / heartbeat / policy pull / batch upload |
| Laptop scans | `local_ai.py`, `mcp_scan.py`, `proc.py` | Exposed model servers, MCP configs, which program sent a request |
| Employee UI | `tray.py`, `localscan.py` | Tray icon and notices; the local scan API |
| OS setup | `osconf/` (`macos.py`, `linux.py`, `windows.py`, `firefox.py`, `bundle.py`, `service.py`) | `install` / `uninstall`: PAC URL, CA trust, CA bundle and proxy variables for CLI tools, Firefox, start at login |

Events the agent sends (`contract/schemas/agent-event.schema.json`): `ai_access`,
`dlp_match`, `upload`, `local_ai_exposed`, `mcp_server`.

How it is built: pure functions for every decision, I/O in thin layers that tests replace
with fakes. No test touches the network, the OS settings or a real proxy.

## Run it

### In Docker (the demo)

From the repository root, `docker compose up --build` starts the agent as
`agent-headless`, a fake AI site (`mock-ai`) and `traffic-gen`, which sends prompts
through the agent's proxy all the time and logs precision and recall. Each pass is the 14
labelled prompts of `demo/traffic-gen/prompts.jsonl` plus 20 generated ones with fresh,
checksum-valid values (`TRAFFIC_GEN_RANDOM=0` turns the generated ones off; A148: they never
leave the Compose network). The laptop
`demo-linux-01` shows up on the dashboard at `http://127.0.0.1:3000` with live events.
The container runs all three tiers, with Tesseract OCR for English and Greek. The agent
image includes CPU-only PyTorch and the GLiNER model (downloaded once at build time, never at
run time), so the first `docker compose up --build` takes several minutes and the image is a
few GB.

To test it with your own text or files, with nothing installed on the laptop: the "Try it"
page at `http://127.0.0.1:3200` (`demo/try/`) or `scripts/try.sh "text"` / `scripts/try.sh -f FILE`
send it through this same agent and show `blocked`, `redacted`, `passed` or `clean` with the
categories found. A redacted try shows both sides of unredact: "What the AI saw" (placeholders)
and "Answer you got back" (your values restored). `scripts/try-all.sh` sends 15 published test
values (English and Greek, every detector) through the agent in one go and prints one line each. Details: [`../docs/TESTING.md`](../docs/TESTING.md#try-your-own-text-no-install).

### On a laptop (macOS, Linux; Windows code exists but is not tested on a real machine)

Python 3.12+:

```bash
cd agent
python3 -m venv .venv
.venv/bin/pip install -e '.[test]'      # tier 1
.venv/bin/pip install -e '.[tier2]'     # optional: names, phones, addresses (large download)
.venv/bin/pip install -e '.[tier3]'     # optional: projects, codenames, companies, passwords (GLiNER + torch, ~2 GB)

# run it (no system setting is changed)
.venv/bin/python -m panopticon_agent run --server http://127.0.0.1:3000

# once: point the system and CLI tools at the agent and trust its CA (no sudo)
.venv/bin/python -m panopticon_agent install            # --service: also start at login
# undo exactly what install changed
.venv/bin/python -m panopticon_agent uninstall
```

On Linux, `install` needs `certutil` (`sudo apt install libnss3-tools`). The full
walkthrough, including the browser extension, Firefox and troubleshooting, is in
[`../docs/TESTING.md`](../docs/TESTING.md).

| Option | What |
|---|---|
| `--server URL` | The Panopticon server (the dashboard address, e.g. `http://127.0.0.1:3000`) |
| `--data-dir DIR` | State and queue folder (default: `~/Library/Application Support/Panopticon`, `%LOCALAPPDATA%`, or `$XDG_DATA_HOME`) |
| `--extension-id ID` | Browser extension allowed to call the local scan API (repeatable) |
| `--local-clients` | Let local programs other than the extension use the scan API |
| `--code-dir DIR` | Where to look for per-project MCP configs (repeatable) |
| `--no-mcp-events` | Log MCP changes as counts only, don't send them |
| `--fallback-policy FILE` | Policy to use until the server sends one |
| `--upstream-ca FILE` | Docker demo only: trust the fake AI site's certificate |
| `--no-unredact` | Keep the placeholders in the AI's answer (default: put the values back) |
| `--no-tier3` | Don't load GLiNER even when it is installed |
| `--service` | With `install`: run the agent at login |
| `PANOPTICON_ENROLL_CODE` | Environment variable: enrollment code, if the server requires one |

## Tests

```bash
cd agent && .venv/bin/python -m pytest -q          # about 1,100 tests, about 30 seconds
PANOPTICON_TEST_SLOWDOWN=3 .venv/bin/python -m pytest -q   # on a busy machine (CI uses 3)
python3 ../redteam/run.py                            # ~490 obfuscated attacks on the DLP
```

Measure the detectors yourself:

```bash
cd agent && .venv/bin/python -m eval.fp_check     # false alarms on 224 texts (200 everyday EN/GR, 24 tricky look-alikes), per tier
python3 ../redteam/run.py                         # 486 disguised values: what gets through, per technique
```

## How well it works

Measured Fri 20 Nov on synthetic data (no real personal data anywhere).

| Check | Result |
|---|---|
| Red team: 486 disguised values, 12 techniques | **0% get through** (0 of 486) (61.7% on Tue 17 Nov). 0% with dashes, zero-width characters, fullwidth or look-alike letters, Base64, URL-encoding, JSON, code blocks; API keys with spaces between chunks now caught (T76) |
| What still gets through | none of the 486 (T78 added values split across lines, spread keys, number words, keycap emoji, table cells, hex); of 759 attacks that once got through, 732 are now blocked and 27 still get through: reversed values, digits mixed with letters, values spread across sentences |
| Recall per category (red team) | 100% for IBAN, card, ΑΦΜ / ΑΜΚΑ and API keys |
| False alarms, tier 1, on 200 everyday English and Greek texts plus 24 tricky look-alikes (`eval/fp_check.py`) | **0 / 224**: checksums make a random number almost never a card, IBAN or ID |
| False alarms, tier 2 (Presidio) | 11 / 200: 9 "names" (3 are real public figures, the rest capitalised words such as "Banana", "Santorini"), 2 fictional toll-free numbers |
| Tier 3 (GLiNER), first sample | the secret found in 9 of 12 secret prompts (English and Greek), no false marks on 12 harmless ones |
| Speed, live in Docker, all three tiers | 0.4 to 0.7 s per prompt; tier 3 about 0.25 s of that on a laptop CPU |

These are our own test sets, used while building the detectors, so they are not a held-out score.

Every task was built test-first: a card with a test list, tests written by one AI agent,
code by another, review by a third, and a human approval at each step
([`AGENTS.md`](AGENTS.md), [`docs/TASKS.md`](docs/TASKS.md)).

## Resource use, and how to choose the tiers

The agent itself is small. Almost all of its memory and download size is the optional AI models,
and each tier can be left out.

**Measured Fri 20 Nov** (Docker on a Mac with Colima, Python 3.12, the demo image):

| What is loaded | RAM | Extra download | What it adds |
|---|---|---|---|
| Agent + tier 1 (proxy, regex, checksums, files, OCR) | **~55 MB** | (base image) | Cards, IBANs, ΑΦΜ, ΑΜΚΑ, API keys, emails, codenames from the policy list, document fingerprints |
| + tier 2 (Presidio, spaCy English and Greek, small models) | **~510 MB** | a few hundred MB | Person names, phone numbers, addresses |
| + tier 3 (GLiNER, 300M parameters, full precision, CPU-only PyTorch) | **~1.9 GB** (briefly more while loading) | ~2.5 GB | Project names, codenames, company names and passwords found from context, with no list typed in |

- **CPU:** about 0.3% when idle. Per prompt, tier 1 takes milliseconds; tiers 2 and 3 together
  make a prompt take 0.4 to 0.7 s end to end in Docker (tier 3 about 0.25 s of that, and it reads at
  most 2,000 characters per prompt, so long prompts don't cost more).
- **Image:** the demo's agent image is 4.4 GB, most of it PyTorch and the GLiNER model. The whole
  Compose stack uses about 2.1 GB of RAM, of which the agent is about 1.85 GB; every other service
  uses 10 to 80 MB.
- **Start-up:** the agent loads the installed tiers before it opens its proxy: tier 2 takes a few
  seconds, tier 3 about 10 to 40 seconds (measured in Docker). Until then AI sites can't be reached
  through it, so on a laptop the proxy is ready shortly after login. A tier that fails to load is
  skipped and the agent starts with the others.

### Which tiers to use

| Situation | Recommendation |
|---|---|
| Any laptop, most companies | **Tier 1 alone.** 55 MB, no model downloads, near-zero false alarms (0 of 224 texts). Covers what a regulator asks about first: card, IBAN, tax and social security numbers, keys |
| Personal data protection (names, phones, addresses) | **Add tier 2** (`pip install -e '.[tier2]'`). About 0.5 GB of RAM; expect some false names on capitalised words (11 of 200 everyday texts), so start in `warn` or `redact` mode rather than `block` |
| Company secrets with no fixed shape (project names, partners on a customer list) | **Add tier 3** (`.[tier3]`) on machines with 8 GB of RAM or more. Keep `codename` in the policy only for the departments that need it. `--no-tier3` turns it off even when installed |
| Small or shared machines, VDI | Tier 1, or tiers 1 and 2. Don't install tier 3 |
| Docker / Colima | Give the VM at least 4 GB (5 GB is comfortable for the whole stack); with less, tier 3 can be killed while loading, and the agent goes on with tiers 1 and 2 |

### Usage tips

- **`redact` beats `block` for adoption:** the AI never sees the values and the employee still gets
  a normal answer (unredact), so people have less reason to go around the tool.
- **Start with `warn`** for a week, look at the Logs page, then tighten. The try page on `:3200`
  shows what each setting does before anyone is blocked.
- **`fail_mode closed`** blocks a prompt the agent can't read (too big, unknown encoding). Use it for
  high-risk departments; `open` elsewhere, so a scan problem never stops someone's work.

### Making it lighter (planned)

1. **Load tier 3 only when the policy uses `codename`.** Most laptops would then stay at ~0.5 GB.
2. **An 8-bit ONNX version of GLiNER:** about 0.3 to 0.4 GB instead of 1.4 GB, and usually faster;
   needs an accuracy re-check, especially in Greek.
3. **A light image without tier 3** for the demo: about 2 GB less to download, a shorter first build.
4. **Run tiers 2 and 3 on a company server instead of every laptop** (laptops keep tier 1, ~55 MB):
   [`docs/proposals/server-side-ml.md`](../docs/proposals/server-side-ml.md). It means prompt text
   leaves the laptop to the company's own service, so it is a proposal with its privacy rules spelled out.

A rewrite in another language (Rust, Go) would help the proxy and tier 1, which are already small
and fast; the models run in optimised C++ either way, so it would not change the numbers above much.

## Limits (honest list)

- Only traffic that goes through the PAC or the proxy variables is seen; a program that
  ignores both, or pins its certificates, is not.
- Windows `install` is written and unit-tested but has not been run on a real Windows
  machine.
- Tiers 2 and 3 are language models: slower than tier 1 (tier 3 about 0.25 s for a
  2,000-character prompt on a laptop CPU) and they can flag ordinary words. Tier 3 reads
  only the last 2,000 characters of a prompt.
- Unredact works on whole answers and on streamed (SSE) answers, including a placeholder
  cut across pieces; which keys real AI sites use in their streams is still to be checked
  live. A placeholder cut across two WebSocket messages stays as it is.
- The server accepts the `codename` category since Fri 20 Nov, so a policy can switch on
  tier-3 project names and codenames; its risk weight on the server is a proposal still to
  be confirmed. Tier-3 passwords are reported as `api_key`.
- Known leftovers are tracked in [`docs/BACKLOG.md`](docs/BACKLOG.md).
