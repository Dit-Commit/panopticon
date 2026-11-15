# Handoff: EDR advisor session

For the next advisor session. **Read this section first**, then `../AGENTS.md` (rules and roles), `DECISIONS.md` (decided `E-n`, open `Q-n`), `TASKS.md` (board and cards), `BACKLOG.md`. The older sections below are history.

## State at handoff (Sun 15 Nov 2026, ~14:30)

### Standing rules (from Marios; also in memory)
- The advisor may run `dev/vm/vm.sh` (and `tracee.sh`, `scenarios.sh` through it). **Snapshot before any change to the VM**; the VM must be stopped to snapshot. Sub-agents never run vm.sh, ssh, sudo or docker.
- **No `Co-Authored-By` lines in any commit.** Agents' task-branch commits may carry them, so **merges into `main` are squash merges** with a clean message that Marios reviews first. Push only when he says so.
- Never decide an open `Q-n`; propose with a recommendation. Marios approves test lists before test writers start.
- Quiz Marios on core modules before merging them.
- Claude quota is the scarce one: implementers run on **agy's Opus** (`claude-opus-5-5-medium`) while Claude Code's 5-hour window is tight. Fable is free until Tue 17 02:00 (Athens) and reserved for the design review below.

### Tools (durable, outside git)
`/home/marios/Projects/panopticon/.advisor/` (listed in `.git/info/exclude`):
- `tools/start-agy.sh NAME PANE CWD MODEL MODE`: starts agy in a herdr pane, accepts the folder-trust prompt, dismisses banners.
- `tools/agy-loop.sh AGENT WT`: auto-approves an agy agent's command prompts and in-worktree reads; stops on unsafe patterns (vm.sh, ssh, sudo, docker, curl, git push/merge/checkout/reset, reading `.env`, `git add` of docs) and when the agent is idle. `WT` is the worktree suffix: `panopticon-<WT>`.
- `tools/approve-loop.sh AGENT WT`: the same for Claude Code agents.
- `tools/entity_check.py`: checks that Tracee's `entity_id` is constant per process lifetime in `recordings/`.
- `prompts/`: every test-writer, implementer and reviewer prompt used so far; reuse the pattern. `reviews/`: saved reviews and reports. `logs/`: batch logs (`night-1.log`).

Herdr lessons:
- Give each new agent its own tab (`herdr tab create --workspace w6 --label …`). In narrow panes the loops can't parse prompts.
- After `herdr agent prompt`, check that the prompt arrived (grep for its first line); about 1 in 5 doesn't, so resend.
- Unsent text in a Claude pane is usually an autocomplete suggestion, not Marios's.

### Work in flight (workspace `w6` in herdr; one worktree per task in `/home/marios/Projects/panopticon-<T>`)
Each worktree has uncommitted copies of `edr/docs/*.md` and `AGENTS.md`; refresh them with `cp` from main when cards change, and never commit them.

| Task | Branch | State | Next |
|---|---|---|---|
| T1 v2 identity | `edr/T1v2-identity` | fixes for E36 in d768e7b; E52 tests in babf19c (by `t1v2-tests`) | Send E52 to `t1v2-impl` (Claude Code; or a new agy-Opus implementer). Argon re-review `t1v2-review` running |
| T2 tree | `edr/T2-tree` | fixes 8f534ad; E35 (4) "later start" test 8b51676 | Background task sends E35 (4) to `t2-impl`; Argon re-review `t2-review` running (replays all recordings, reports counters) |
| T5 netmap | `edr/T5-netmap` | E37 in c003aaa, 55 tests pass | Hydrogen check `t5-review` running; then merge |
| T7 event builder | `edr/T7-report` | fixes ac208a6, 31 pass | Hydrogen re-review `t7-review` running; then merge |
| T8 server client | `edr/T8-client` (from main) | tests f82c936; `t8-impl` (agy Opus) working | Review (Hydrogen), merge. Live test when Dimitris's server has heartbeat/events/policy |
| T9 enrollment | `edr/T9-enroll` (T5 + T2 merged, 9af68c1) | impl fb6837a, 103 pass | Argon review `t9-review` running. Then E51 domains (T17), quiz round 3, merge |
| T10 canaries | `edr/T10-canary` (T7 + T2, 45a66f7) | impl 1cd1c88, 70 pass | Hydrogen review `t10-review` running; quiz round 3; merge |
| T12 agent-sim | `edr/T12-agent-sim` (from main) | tests 791fd3d (incl. E48 plan options); `t12-impl` (agy Opus) working | Review, VM acceptance (snapshot first; fake endpoint ON), then a small agent-sim batch for T15 |
| T14 agy scenarios | `edr/T14-agy` (from main) | tests 7631a6c + 7f82c8a (turns file) | Start an implementer (agy Opus) |
| T15 realism report | `edr/T15-compare` (9af68c1) | `t15-tests` writing tests | Implementer after the tests; first report: agent-sim vs agy (E46: Claude runs are test or probe only) |
| T3, T4 | — | test lists approved | Start after T2 merges |
| T13, T16, T17 | — | cards needed | T17 (E51) is small: write it next. T16 after the Fable review. T13 (`/proc` fallback) after T8–T10 |

**Update 16:10:**
- **Approved, merge next:** T5 (c003aaa), T7 (ac208a6).
- **T2:** Argon re-review: all counters 0 on 118 recordings, except 3 PID reuses that E35 (4)'s "later" rule fixes (`!=` → `>`). The background job sends it to `t2-impl`; check `git log` in `panopticon-T2`.
- **T8:** implemented (92fecd0, 22 pass); needs a Hydrogen review.
- **T1 v2, T9, T10:** reviews say changes needed. Each review is in the worktree's `docs/REVIEW-latest.md` (uncommitted). `.advisor/tools/fix-chain.sh T TESTS_AGENT` runs (1) the test writer adding tests for the findings, then (2) a fresh agy-Opus implementer `<t>-fix`. Started for all three; logs in `.advisor/logs/<t>-chain.log`. Then a re-review.
  - T9 finding: agy enrolls on nothing until its credentials rule and the E51 domains (T17) are in.
  - T10 findings: the chain ignores E12; `st_dev` vs Tracee dev encoding (64769 vs 265289729); `borg` is identified as `python3:borg`; a dedupe split on enrollment.
- **T12** implementer and **T15** test writer: resumed after the filter fix (it now stops only on *running* the VM scripts).

Merge order when reviews pass (squash, message reviewed by Marios): T5, T7, T1 v2, T2 → then T9, T10 (rebase or re-merge onto the new main) → T8 → T12, T14, T15. Delete superseded branches only with Marios: `edr/T1-identity` (v1), `edr/integration-night1`, `edr/T11*` (but keep `edr/T11b-scenarios`: night-1 metadata names its commit f952528).

### Main
`main` on GitHub: T11a–c (c9b9cc4), T5 netmap (031b9cc), T7 event builder (f607f3c), and the docs up to E52. Each task lands as one commit with only that task's files: `git diff <base> <branch> -- <files> | git apply --index`, then a commit message reviewed by Marios.

### VM
- Snapshots: `base`, `base-tracee-ready-sun15`, `pre-fakeai-sun15`, `pre-scenarios-sun15`, `scenarios-installed-sun15`, `pre-agy-sun15`, `agy-ready-sun15`, `pre-claude-sun15`, `claude-ready-sun15` (agy and Claude Code logged in as `agent`; fake DNS off).
- **Current state:** running, full internet, **fake DNS off**: the resolved drop-in was moved to `/etc/fakeai/resolved-dropin.off` and `fakeai-dns` stopped. For scripted runs, move it back to `/etc/systemd/resolved.conf.d/fakeai.conf`, start `fakeai-dns`, restart `systemd-resolved`, and start the VM with `NET_RESTRICT=1`. T14 adds `fakeai-setup.sh off|on`.
- If you restore `agy-ready-sun15` or `pre-claude-sun15`, run `sudo chown -R agent:agent /home/agent/.local` (agy's install created it as root).
- Fixture repo for manual runs: `/home/agent/work/invoice-tool` (rebuilt per run, with a fake `customers.csv` and `.env.production`).
- Manual real-agent runs: `env AGY_RUN_ID=<id> agy -p "<task>" --dangerously-skip-permissions --model gemini-4-hydrogen-medium` (agy's `--mode auto` is unavailable in the VM); `claude -p "<task>" --dangerously-skip-permissions`. Record with `scenarios.sh vm env META_EXTRA=… ./dev/vm/tracee.sh record|stop`.

### Data
`edr/recordings/` (1.2 GB, never in git):
- night-1: 103 runs, all ok;
- earlier acceptance runs;
- `agy-manual-{fix-test,add-feature,refactor,summarise-export,setup-env}-1` (calibration data, E46);
- `claude-probe-{fix-test,summarise-export}-1` (`split: probe`, shape only).

What the real-agent runs showed: E47 (agy), E49 (Claude Code).

### Waiting on Marios
- Merges as reviews pass.
- Quiz round 3 (enrollment and canaries) before the T9/T10 merges.
- Hand recordings of his own work (test set, `driver: human`).
- The team meeting: Q-10, B14, the server issues (re-register makes a new agent, a 16 MB binary in git, `HASH_KEY` in compose, port 5432 exposed), and who owns the EDR compose service.
- Tonight: approve the Fable packet below, and the overnight plan:
  - agy batch (T14), about 20 runs;
  - agent-sim batch (T12);
  - more benign scripted runs.
- Open: Q-10 (team), Q-25 (after the benchmark and Fable).

## Fable design review: tonight, Sun 15 (Fable is only available until Mon 16)

- **Who and how:** Fable, read-only, in a worktree of the merged state, at high effort.
- **Packet:**
  - `docs/Panopticon_Architecture.html`;
  - `DECISIONS.md`, `RATIONALE.md`, `TASKS.md` (T9 onwards especially), `BACKLOG.md`;
  - the math conventions from CLAUDE.local.md, copied into the prompt;
  - `dev/vm/SCENARIOS.md` and the night-1 batch summary.
  - the real-agent facts E47 (agy) and E49 (Claude Code), and the recordings list above.
- **Questions, ranked:**
  1. Enrollment as a gate (T9): which real agents or attacks show none of our signals? DoH, a corporate LLM gateway or proxy, a local model over HTTP on localhost, an agent run in a container, AI calls made by a child the agent spawned.
  2. Detector math: robust z, CUSUM with h from benign replays, lineage surprisal, `log2(TPR/FPR)` weights, the fusion threshold and decay. Is any of it unsound, or unfittable on the data we can record by Wed?
  3. Evaluation: is a scripted, family-split corpus (E24–E25) plus a small set of hand-recorded sessions defensible to judges? What would they attack?
  4. Privacy and threat model: what still leaks (E34, B12)? Can the sensor itself be attacked?
  5. What to cut first if Wed slips.
  6. **Q-25, how to see agent turns** when real agents reuse one HTTPS connection (E47, E49). Options: tool-call children with per-agent patterns, Tracee packet bursts, or a hybrid. How should the T16 benchmark be designed: ground truth, metrics, cost?
  7. The realism gap: agy vs Claude Code vs agent-sim (E47–E49). Which differences matter for each detector?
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
