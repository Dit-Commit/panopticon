# Working on the desktop agent (`agent/`): rules for AI agents

Read this whole file before you change anything in `agent/`. It applies to every AI agent (Claude, Gemini or any other) and to every task.

A note on words: "the Panopticon agent" or "the desktop agent" is the product in this folder. "AI agent" or just "agent" in the roles below means you, the coding assistant.

## What this is

The Panopticon desktop agent runs on an employee's machine and watches what goes to AI tools over the network. It routes only AI domains through a local proxy, scans request bodies for sensitive data, applies the company policy and reports events to the server. Pipeline:

```
PAC server (:8898) → mitmproxy addon (:8899) → extract text → DLP scan → policy decide → event builder → SQLite queue → sync → server
```

Next to the pipeline: the local scan API for the browser extension (`:8897`), the tray notifier, the local AI and MCP scanners, process lookup, and the OS setup (`osconf/`).

The full design lives in `docs/Panopticon_Architecture.html`. What goes over the wire is defined in `contract/`.

| Module | Job | State |
|---|---|---|
| `policy.py` | `decide()`: log / warn / redact / block from the effective policy | working, tested |
| `redact.py`, `unredact.py` | Numbered placeholders out (`[REDACTED:email_1]`, `[CODENAME_1]`), real values back into the AI's answer (T72) | working, tested |
| `dlp/` | Tier 1: regex candidates + checksum validators (card, IBAN, ΑΦΜ, ΑΜΚΑ with context words, api_key, email); codenames from the policy (`keywords.py`, T55); document fingerprints (`fingerprint.py`, T56). Tier 2: Presidio (names, phones, addresses next to a street pattern, T57). Tier 3: GLiNER (project names, codenames, company names, passwords from context, T73) | working, tested (T2a, T2b, T18, T28, T29, T32, T55, T57, T73) |
| `pac.py` | Builds and serves `proxy.pac` from the policy's AI domains | working, tested |
| `proxy_addon.py` | mitmproxy hooks: `http_connect`, `request`, `websocket_message` (T44); `allow_hosts` from the policy | logs, warns, redacts and blocks; sends events (T6b, T7b, T22a, T23, T30, T44) |
| `events.py`, `outbox.py`, `sync.py` | Build contract events, queue them, talk to the server | working, tested |
| `localscan.py`, `tray.py`, `proc.py`, `local_ai.py`, `mcp_scan.py`, `extract/`, `osconf/`, `dev_addon.py`, `__main__.py` | See each module's docstring | working, tested; `osconf/` run for real on macOS and Ubuntu 24.04 (Thu 19 Nov), not yet on Windows |

## Who does what

| Role | Who | Does | Never does |
|---|---|---|---|
| **Owner** | Evgenii | Makes architecture decisions, approves test lists, reviews and merges | |
| **Advisor** | One Claude session working with Evgenii | Writes task cards, proposes decisions with trade-offs, walks Evgenii through every change, asks him for each architecture decision | Merges, makes an architecture decision alone |
| **Test writer** | Any agent | Writes tests for one task from its card | Writes the implementation for that task |
| **Implementer** | Any agent, **not** that task's test writer | Makes that task's tests pass | Edits that task's tests, decides open questions |
| **Reviewer** | An agent from a **different model** than the implementer when possible | Checks the diff against the card and this file | Rewrites the code itself |

The test writer and the implementer must be different agents, so the tests check the card, not the code. When one model wrote the code, the other model reviews it.

## The loop for every task

1. **Card.** The advisor adds the task to `docs/TASKS.md`. A card states the goal, the files the task may touch, the interface, the decisions it relies on (from `docs/DECISIONS.md`), and a **test list**: one line per test, with the name and the expected behaviour.
2. **Approval.** Evgenii approves the test list. Nothing gets written before that.
3. **Tests.** The test writer writes exactly the approved tests and runs them. They must **fail**, normally with `ImportError` or `AttributeError`. A test that passes before the code exists tests nothing.
4. **Code.** The implementer makes the tests pass. If a test looks wrong, **stop and report**; don't edit it.
5. **Review.** The reviewer reads the diff and writes the review (template below).
6. **Walkthrough.** The agent that did the work runs through it with Evgenii in plain words: what it changed, file by file, why it did it that way, and what it did not do. Short, in the order the code runs, with `file:line` pointers. Evgenii's questions get answered before anything moves on.
7. **Merge.** Evgenii merges.

**Architecture decisions are Evgenii's. Ask him; don't decide.** Before you write code, ask about anything that shapes the design: how modules split and talk to each other, a function's interface, data formats, what is stored and where, a new dependency, threading, error and failure behaviour, anything touching privacy. Ask the question with the options, the trade-off of each in one line, and your recommendation, then wait for the answer. Record the answer in `docs/DECISIONS.md` as a new `A-n`.

**Stop and ask whenever you would have to make a choice** that `docs/DECISIONS.md` doesn't cover, or one still open there (numbered `Q-n`). Write it as a question at the bottom of your report, with the options and your recommendation. Don't pick one quietly and build on it.

## Branches and files

- Planning files live in `agent/docs/`: `TASKS.md` (board and cards), `DECISIONS.md` (decided `A-n`, open `Q-n`), `BACKLOG.md` (later improvements; not work to do now).
- One task = one branch, named `agent/T<n>-<short-name>`, e.g. `agent/T2-event-builder`. AI agents running at the same time each use their own git worktree.
- You may commit to your task branch. **Never commit to `main`, never push, never merge.**
- Only edit the files your card lists. The test writer edits only the test files on the card.
- `policy.decide()` and the policy dict it reads are the boundary between scanning and acting. Changing its signature or its rule order needs a decision from Evgenii.
- Outside `agent/` everything is read-only. That includes `contract/`, `server/`, `edr/` and `dashboard/`, which belong to other teammates. A contract change goes through the contract's own process (`contract/README.md`, rule 1), and only Evgenii starts it.

## Hard rules

**Running things**
- Never run `sudo`, `docker` or `ssh`.
- Never change the machine's network setup: no `networksetup`, `gsettings`, `security add-trusted-cert`, `certutil`, no setting `HTTPS_PROXY` outside a test's own process. Code in `osconf/` is written and unit-tested with the commands mocked; only Evgenii runs it for real.
- Never start `mitmdump`, the PAC server or the local scan API as a long-running process. Test their logic through functions. Evgenii does the live runs.
- Never read `~/.mitmproxy/` (the CA private key), SSH keys, `.env` files or tokens.

**Data and privacy**
- Raw content never leaves the machine. No prompt text, request body, file content or matched value goes into an event, a log line, the queue or an error message. Events carry only what the contract allows: the category counts, a `redacted_snippet` (every match masked, at most 40 characters of context each side) and a `content_hash` (`hmac:<hex>`, keyed with the `hash_key` from register).
- Only AI domains are decrypted. Nothing may widen that: the list comes from `policy["ai_tool_domains"]` and nowhere else.
- Every listener binds to `127.0.0.1`, never `0.0.0.0`. Ports are fixed: `8897` local scan API, `8898` PAC, `8899` proxy.
- Test data uses published test values only (e.g. card `4111111111111111`). Never a real card, IBAN, AFM, AMKA or API key, and never anything copied from a real captured request. One exception, A148: the demo's traffic-gen generates random checksum-valid values that never leave the Compose network.

**Code**
- Python 3.12 or newer (`pyproject.toml`; Q-4: `mitmproxy>=12` needs 3.12). Don't use syntax or stdlib features newer than 3.12.
- Runtime dependencies today: `mitmproxy`, `psutil`, `pypdf`, `pypdfium2`, `Pillow`, `pystray`; the optional `tier2` extra adds Presidio and spaCy with two models (A79); the optional `tier3` extra adds GLiNER (with torch and transformers, T73). Adding any dependency needs Evgenii's approval.
- Events sent to the server must validate against `contract/schemas/agent-event.schema.json` (use `jsonschema` in tests). Enum values (`action_taken`, `dlp_category`, `event_type`) come from `contract/schemas/common.schema.json`; don't invent new ones.
- Sensor payloads are strict: an unknown field is rejected by the server. Don't add fields the schema doesn't have.

**Accuracy**
- Every constant, regex, checksum rule and claim about mitmproxy, PAC or OS behaviour gets a comment saying where it comes from and how sure you are. If you are guessing, write "unverified".
- What mitmproxy actually does beats what its documentation says. If you rely on hook order or on a field of `flow`, say how it was checked.
- A DLP detector needs both sides tested: values it must find and look-alikes it must not (phone numbers, order numbers, a card with a wrong check digit).

## Code conventions

**Shape**
- Type hints everywhere.
- Pure functions where possible, like `decide()` and `build_pac()`: easier to test and easier to explain. Keep I/O (sockets, files, mitmproxy `flow` objects) in a thin layer around them.
- The policy is a plain dict shaped like `contract/examples/policy-effective.json`. Pass it in as an argument; don't read a global from inside a helper.
- `logging`, not `print`, inside `panopticon_agent/`.
- Small modules with one job each.

**Docstrings and comments**
- Every module docstring says what the module does and, where it isn't obvious, **why it is built this way**.
- Evgenii must be able to explain every line to judges, so prefer the plain version over the clever one. A short comment on each non-obvious step, in the style already in `policy.py` and `dlp/validators.py`.

**Tests**
- Load the policy from `contract/examples/policy-effective.json` as `tests/test_policy.py` does, and copy it (`dict(POLICY)`) before changing a field.
- One behaviour per test, and a name that says it (`test_category_not_in_policy_is_ignored`).
- Test only through public functions.
- No test opens a real network connection or needs the proxy running.

## Commands (from `agent/`)

```bash
python3 -m venv .venv && .venv/bin/pip install -e '.[test]'  # once; add '.[tier2]' for Presidio
.venv/bin/python -m pytest                                    # all tests
.venv/bin/python -m pytest tests/test_dlp.py -x               # one file, stop at first failure
```

## Report template (implementer and test writer)

```markdown
## T<n>: <name>
**Branch:** agent/T<n>-...
**Files changed:** ...
**Tests:** <passed>/<total>, Python version (paste the last line of pytest)

### What it does
3–5 sentences that Evgenii could say to a judge.

### Walkthrough
What changed, file by file, in the order the code runs, and why. This is what you run through with Evgenii.

### Constants and claims
| What | Value | Source | Sure? |

### Choices I had to make
Anything not covered by docs/DECISIONS.md. Should be empty; if not, explain.

### Questions for Evgenii
Options and your recommendation.
```

## Review template (reviewer)

```markdown
## Review of T<n>
**Verdict:** approve / changes needed
1. Does the code match the card and docs/DECISIONS.md? Where not?
2. Bugs and edge cases the tests miss (each one: input → wrong result).
3. Rules from AGENTS.md that are broken (check privacy first: can raw content reach an event or a log?).
4. Anything Evgenii would struggle to explain.
```
