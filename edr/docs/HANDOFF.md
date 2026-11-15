# Handoff: setting up the EDR team workflow

For the next agent (the advisor session). Marios is switching to **herdr** to run several agents side by side. Work through this list top to bottom, tick items off (`- [x]`), and add to it as you learn things. Keep it current; it is the shared picture of where the work stands.

Read first: `../AGENTS.md` (rules and roles), `DECISIONS.md` (decided `E-n`, open `Q-n`), `TASKS.md` (board and cards), `BACKLOG.md` (later). All planning files are in `edr/docs/`.

## Morning report for Marios (night of Sat 14 → Sun 15)

**Night-1 batch:** RESULT PENDING (filled in when the batch ends).

### What got done overnight
- **T11b (scenario library)** is on `edr/T11b-scenarios`:
  - 0fa3c3c: tests (Hydrogen).
  - f952528: implementation (Opus): `lib.sh`, `pacing.conf`, 12 scenarios, `night-1.toml`, `post-install.sh --scenarios`, and a SCENARIOS.md section.
  - Tests: 50 passed, 2 skipped.
  - Hydrogen review: approve, no blockers. The 5 LATER items are below.
  - The branch is based on `edr/integration-night1` (T11a + T11c), so merging it brings all three in. Merge order is your call: T11a, T11c, then T11b, or the integration branch in one go.
- **VM:**
  - New snapshots: `pre-scenarios-sun15` (before the install) and `scenarios-installed-sun15` (after `post-install.sh --scenarios`).
  - Installed: git 2.43, make 4.3, gcc 13, pytest 7.4.4, node 18.19, npm 9.2.
- **Acceptance** (3 runs, all ok, about 1.4 min per run including recording start and stop):
  - `python-watch-tests-s9001` (benign): no AI DNS lookups, no AI connections, no `.gguf` opened.
  - `python-chat-session-s9002`: `python3` itself resolves `api.openai.com` and connects to `127.10.0.1`.
  - `model-load-gguf-s9003`: opens the `.gguf` file.
  - So the night-1 estimate of 5.2 h was too high; the batch should take about 2.5 h.

### Needs you
1. **Approve or answer:**
   - T1 v2 card + Q-14.
   - T12 card + Q-15.
   - T11b provisional details (TASKS.md).
   - Q-13 (a free local-model agent).
   - **Q-16, new:** family names are shared across classes. I recommend (a): split on (class, family) and keep the names. The T11b pane has an unsent draft, "Go with (b): rename families…"; I did not send it. If you want (b), send it. Renaming only changes metadata, so the night-1 recordings stay usable either way.
2. **Q-10 with the team** (API domains in the contract).
3. **Commit the planning docs on main** (DECISIONS, TASKS, BACKLOG, HANDOFF, AGENTS.md; all uncommitted). Every run's meta.json says `runner_commit: f952528…-dirty`. The "-dirty" comes only from those uncommitted doc copies; the scenario code is exactly f952528.
4. **Small things:**
   - `dev/vm/post-install.sh` is mode 644 in git, so I ran it with `sudo bash`. Add `chmod +x` when you commit.
   - The T1 v1 branch is superseded by the T1 v2 card.

### T11b review: LATER items, none affect night 1
- `SEED=08`, a seed with a leading zero, would be read as invalid octal in `lib.sh`. Fix with `10#$SEED`. night-1 has no such seeds.
- `pause KIND`: `KIND` is not validated before the indirect expansion `${!var}`. Only literal values from our own scripts reach it, so it is not exploitable.
- `direct-scripts.sh` logs a harmless extra `cd bin` / `cd ..` pair.
- SCENARIOS.md step 3 lists the run order backwards.
- The target fraction (2/3) and the 10 s hard-end margin are written inline in `lib.sh` instead of in `pacing.conf`. This is minor for R4.

The implementer also flagged two test quirks, worth giving the test writer:
- The path check reports line numbers off.
- A header-like comment line (`# user: …`) counts as a second header key.

## Fable design review: tonight, Sun 15 (Fable is only available until Mon 16)

- **Who and how:** Fable, read-only, in a worktree of the merged state, at high effort.
- **Packet:**
  - `docs/Panopticon_Architecture.html`;
  - `DECISIONS.md`, `RATIONALE.md`, `TASKS.md` (T9 onwards especially), `BACKLOG.md`;
  - the math conventions from CLAUDE.local.md, copied into the prompt;
  - `dev/vm/SCENARIOS.md` and the night-1 batch summary.
- **Questions, ranked:**
  1. Enrollment as a gate (T9): which real agents or attacks show none of our signals? DoH, a corporate LLM gateway or proxy, a local model over HTTP on localhost, an agent run in a container, AI calls made by a child the agent spawned.
  2. Detector math: robust z, CUSUM with h from benign replays, lineage surprisal, `log2(TPR/FPR)` weights, the fusion threshold and decay. Is any of it unsound, or unfittable on the data we can record by Wed?
  3. Evaluation: is a scripted, family-split corpus (E24–E25) plus a small set of hand-recorded sessions defensible to judges? What would they attack?
  4. Privacy and threat model: what still leaks (E34, B12)? Can the sensor itself be attacked?
  5. What to cut first if Wed slips.
- **Output:** a ranked list of findings, each with a concrete change, put into DECISIONS as Q-n for Marios.

## 0. Where things stood (Sat 14 Nov 2026, historical)

- Marios is the **owner**: reviewer and architect. He approves test lists, decides OPEN questions, and merges. He no longer writes code by hand.
- The advisor session writes task cards, proposes decisions, reviews diffs, and quizzes Marios on core modules before merge (he must explain them to judges).
- **Done and committed:** VM + Tracee 0.24.1 recorder (`dev/vm/tracee.sh`, `dev/vm/TRACEE.md`), `sentinel_edr/events.py` (the internal event type), `sentinel_edr/reader.py`, `tests/test_reader.py`, `tests/factories.py`, `pyproject.toml`. 11 tests pass on Python 3.11 (`edr/.venv`, made with uv).
- **Not committed yet:** `AGENTS.md`, `CLAUDE.md`, `DECISIONS.md`, `TASKS.md`, this file. Marios commits himself.
- **Recordings:** only `edr/recordings/smoke.ndjson` (20 s; its `label` is still unfilled). `benign-01` is not recorded yet.
- **Nothing in `tree.py` exists yet.** T1–T4 are blocked on decisions T-1 to T-9.

## 1. Set up herdr

Checked against herdr 0.9.5 on Marios's laptop (`herdr --skill`, `herdr <group> --help`) on Sat 14 Nov.

- [x] How herdr works (verified):
  - **Layout:** workspace (`w1`) → tab (`w1:t1`) → pane (`w1:p1`). IDs are opaque; read them from the JSON each command returns.
  - **Starting an agent:** `herdr agent start <name> --kind <claude|agy|copilot|...> --pane <id> [-- <agent args>]`. The pane must already exist and sit at a shell prompt; `agent start` never creates panes. Make one with `herdr pane split --current --direction right --cwd <dir> --no-focus`.
  - **Working directory:** each pane has a `--cwd`. A worktree workspace gets the worktree as its cwd.
  - **Context files:** herdr does NOT pass context files. Each agent tool loads its own (Claude: `CLAUDE.md`, which imports `AGENTS.md`). For anything else, the first prompt says "Read edr/AGENTS.md first".
  - **Driving agents:** `herdr agent prompt <name> "<text>" --wait` (waits until idle/done/blocked), `herdr agent read <name> --source recent-unwrapped --lines 200`, `herdr agent wait <name> --until blocked`. States: `idle`, `working`, `blocked` (approval or question UI), `done`, `unknown`.
  - **Notifying Marios:** `herdr notification show`.
  - **Status hooks installed** (`herdr integration status`): claude, copilot, antigravity-cli. Not installed: codex, gemini CLI.
- [ ] Give each parallel agent its **own git worktree** on its task branch (`edr/T<n>-<name>`, see `AGENTS.md`), so they don't edit the same checkout.
      With herdr: `herdr worktree create --branch edr/T1-identity --base main --no-focus` (creates the worktree and a workspace for it). Plain git also works: `git worktree add ../panopticon-T1 -b edr/T1-identity`.
  - **Worktrees only contain committed files.** Commit `edr/AGENTS.md`, `edr/CLAUDE.md` and `edr/docs/` before the first worktree, or agents won't see the rules.
  - **Per-worktree setup** (gitignored, so not copied): `cd <wt>/edr && uv venv --python 3.11 && uv pip install -e '.[test]'`, and `ln -s /home/marios/Projects/panopticon/edr/recordings <wt>/edr/recordings`. Without the symlink, recording-based tests skip silently.
- [ ] Make sure every agent loads `edr/AGENTS.md`:
  - Claude Code: `edr/CLAUDE.md` already imports it.
  - Codex reads `AGENTS.md` by itself (not installed here).
  - **The Gemini CLI is not installed.** The Gemini-based agent here is **Antigravity CLI (`agy`, herdr kind `agy`)**, config in `~/.gemini/antigravity-cli/`.
  - [x] **Verified Sat 14:** agy started in `edr/` loads `edr/AGENTS.md` by itself (quoted the first "Running things" rule verbatim with no tool use). Start agy agents with cwd `<worktree>/edr`.
  - Copilot CLI (`copilot`) is also installed and hooked into herdr (models unchecked).
  - **Quota check, free:** `agy -p "/usage"` prints remaining weekly and 5-hour limits without starting a turn. Three pools: Gemini models, Gemini 4 Argon (own weekly cap), and "Claude and GPT models" inside agy (separate from Claude Code's own plan). Claude Code's own usage: Marios runs `/usage`.
  - agy models (Sat 14): Gemini 4 Hydrogen (low–xhigh, newest, the default), Gemini 4 Argon (low–high; agy's `pro` subagent), Gemini 3.8 Flash, Claude Opus/Sonnet 5.5, GPT-OSS 120B. Which of Hydrogen and Argon is stronger is **unverified**.
- [ ] Agents other than this advisor don't see `CLAUDE.local.md`, which is personal and not in git. Check that `AGENTS.md` holds everything they need, and copy over any missing rule (never personal details).
- [ ] Permissions per agent:
  - **No agent** may run `sudo`, `docker`, `ssh` or `dev/vm/vm.sh`, read keys or `.env` files, push, or merge.
  - **Test writers** may edit only `edr/tests/`.
  - **Implementers** may edit only the files on their card.

  Set this in each tool's own permission config where it has one.
- [ ] Decide the line-up and write it here. A suggested start:

  **Line-up (Marios, Sat 14).** Budgets on Sat 14 ~23:30: Claude Code 25% of the week used (resets **Mon 17 01:59** Athens, so Tue–Thu get a full week), Fable 0%; agy Gemini and agy Claude pools 100% (reset Sat 21); Argon has a small separate cap.

  | Role | Model | Notes |
  |---|---|---|
  | Advisor | Claude Opus 5.5 (Claude Code) | Drives the panes via herdr; final review and quiz before every merge |
  | Test writer | Gemini 4 Hydrogen (high), agy | The tests are the spec |
  | Implementer | **Claude Opus 5.5** (Claude Code) | Marios: Opus is the strongest coder. If the Claude Code 5-hour window runs out, use Opus 5.5 inside agy (separate pool) |
  | Reviewer, core modules (`tree`, `stats/`, detectors, `fusion`) | Gemini 4 Argon (high), agy | Argon's quota is small: core only |
  | Reviewer, everything else | Gemini 4 Hydrogen (high), agy, a **fresh** agent (not the task's test writer) | |
  | Escalation | Fable 5.2 | Design questions where advisor and Marios are stuck |

  Check budgets before starting a batch: `agy -p "/usage"` and `claude -p "/usage"` (both free). At most 3 tasks in flight: the limit is Marios's review time, not panes.

  Swap the models per task, so whoever reviews didn't write the code.
- [ ] Do a dry run on **T1** (`identity()`, small and pure) before running anything in parallel. Check every step of the loop in `AGENTS.md`:
  - The tests fail first.
  - The implementer leaves the tests alone.
  - The report and review follow their templates.
  - Marios can merge in under 15 minutes.

### T1 dry run: lessons (Sat 14–Sun 15)

- Worked: Hydrogen test writer (exact rows, failing first, asked 3 good questions), Opus implementer (34 pass, report on template), Hydrogen reviewer (found ~30 real misnamings, checked by running them). Hydrogen is strong enough for both roles on small tasks.
- **agy trust prompt** appears for every new worktree path: the advisor answers it (same repo).
- **agy `--mode plan` (read-only reviewer) asks before every shell command**, including multi-line `python -c` scripts. The advisor has to read each one (zoom the pane; `ctrl+g` expands; scroll with `herdr pane send-text <pane> $'\e[6~'`). Slow. Fix before T2: an agy permission allowlist for read-only commands, if agy has one (unchecked).
- **Claude implementer:** `--allowedTools` patterns don't match compound commands (`a && b | tail`), so it blocks once or twice. Acceptable.
- **Decisions made after a worktree was created are not in it.** Paste them into the prompt, or commit docs to main and rebase the task branch before the next agent starts.
- Marios typed answers into an agent's pane directly. Answers that change behaviour must go through a decision + test rows first, or the code gets untested behaviour.

## 2. Unblock the board (needs Marios)

- [x] Sat 14: Marios decided T-1–T-5, T-8, T-10 (now E11–E18). T-5 changed to a `pid → live ProcKey` map (E15).
- [ ] **Review E16 (prune rule, was T-6) before Wed 18.** Marios accepted it as a rough first draft only; revisit the 60 s grace period and the "no live descendants" rule with real recordings.
- [x] Sat 14: T-7 decided as E19 (keep the 16 nearest the process). Open decisions renamed `Q-n`; planning files moved to `edr/docs/`; `BACKLOG.md` started.
- [x] Sat 14: Marios approved the test lists for T1 (with the three new rows), T2, T3, T4.
- [ ] Q-9 waits for T0.

- [x] Marios decides T-1 to T-8 in `DECISIONS.md`. Move them to "Decided" with a one-line reason each.
- [x] Marios approves the T1 test list in `TASKS.md`.
- [ ] T0: Marios records `benign-01` by hand (shell, git, Python, a `#!` script, **no AI tools**) and `agent-claude-01` (`claude` run as the `agent` user).
  - Fill in `label` and `notes` in both session files, and in `smoke.meta.json`.
  - Then answer Q-9: what `pathname`/`argv` look like for a directly run `#!` script. Check with Python, not jq.
- [x] Write cards for T2–T4 once T-1 to T-7 are decided. The design notes from the previous session are in `DECISIONS.md` (open table) and summarized here:
  - The tree tracks every process.
  - Its functions: `apply`, `get`, `node_for`, `ancestors`, `descendants`, `chain(max_len=16)`, `prune(now_ns, grace_ns)`.
  - It does NOT do DNS mapping or enrollment.

## 3. Automate recordings: **approved Sun 15 as E24–E26; cards T11a–c in TASKS.md.** The notes below are the original proposal, kept for history.

Agreed principle: **no AI decides anything during a benign recording.** Scripts may drive benign sessions; LLMs may not.

- [ ] Ask Marios to approve T11 and to decide the scenario list (what counts as normal developer work is his decision).
- [ ] Card for a scenario runner. One laptop command should:
  1. Record.
  2. Run the scenario script in the VM. Benign scenarios run as `dev`; AI scenarios run as `agent`, with `NET_RESTRICT=1` when using mock-ai.
  3. Stop and fetch.
  4. Write session fields automatically.
- [ ] Replace the single `label` with facts: `driver` (human / script / ai), `ai_agent`, `exfil`, `scenario`, `scenario_family`. This touches `dev/vm/tracee.sh` and `TRACEE.md`.
- [ ] Scripted benign sessions:
  - Shuffle command order, add random pauses, vary tools.
  - Include hard negatives: watch-mode tests, `pip install`, loops, language servers.
- [ ] Evaluation:
  - Split 60/20/20 by **scenario family**, not just by session.
  - Measure false alarms on **human-driven** sessions too.

## 4. Before Sunday (team, outside `edr/`)

- [ ] Ask Dimitris whether the Go server accepts requests yet. Last time it was checked, `server/main.go` didn't start listening. T8 (server client) depends on it.
- [x] The EDR contract additions are **already on `main`** (commit `b5d955d`, "modified contract to add EDR section"): `edr` sensor kind, the four event types, `process_chain` (max 16) and `evidence` (max 8), plus `examples/register-request.edr.json`. So T7 (event builder) is not blocked on the contract. Marios: check it is the version you wanted.
- [ ] Tell Dimitris (server) and Steve (dashboard) about the EDR contract additions:
  - `edr` sensor kind.
  - Event types `agent_detected` / `taint_flow` / `canary_touch` / `local_model`, with base scores 25 / 40 / 60 / 10.
  - The fields `process_chain` and `evidence`.
- [ ] Open contract questions for Marios:
  - Should `bits` have `minimum: 0`?
  - Is a cap of 16 on `process_chain` right?
  - Should an EDR event be added to `examples/events-page.json` for the dashboard's mock data?

## 5. Habits that keep quality up

- [x] **Advisor: edit planning files with the Edit tool or find-and-replace, never by slicing strings, and diff against the last commit afterwards.** On Sat 14–Sun 15 an insert written as `s[:i] + new` (without `+ s[i:]`) silently deleted the Open section of DECISIONS.md, and a later replace on the missing text failed without an error. Restored Sun 15.

- [ ] Every task's report has a "what it does" section Marios could say to a judge, plus a table of constants with sources.
- [ ] Before merging `tree.py`, `stats/`, `detectors/` or `fusion.py`: the advisor quizzes Marios on the parts a judge would ask about.
- [ ] Math in `stats/` and `detectors/` is checked against the conventions in Marios's notes:
  - Robust z: `1.4826·MAD`, clip at about 4.
  - CUSUM: `k = δ/2`, with `h` set by replaying benign recordings.
  - Lineage: max or mean bits per hop, not the sum.

  Also test it on real recordings, not only on the card's tests.
- [ ] Keep tasks small (one module each), so review stays real and doesn't become rubber-stamping.
- [ ] Update `TASKS.md` statuses and this file at the end of every working session.

## Schedule

| Day | Goal |
|---|---|
| Sat 14 | VM + Tracee ✅, reader ✅, process tree (T1–T4), `benign-01` |
| Sun 15 | Enrollment, canaries, register and send events to the server |
| Mon 16 | Taint-lite end to end: a terminal agent reading the fake customer file gives `taint_flow` |
| Tue 17 | Agent-loop CUSUM and lineage, fitted on recordings |
| Wed 18 | Fusion, `agent-sim`, evaluation run |
| Thu 19 | Fresh-clone test with and without eBPF, fixes, freeze (evening) |

If behind schedule, cut in this order: TLS capture, the freeze response, then lineage. Never cut canaries or taint.
