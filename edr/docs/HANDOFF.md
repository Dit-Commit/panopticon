# Handoff: EDR advisor session

For the next advisor session. Read this file, then `../AGENTS.md`, `DECISIONS.md` (up to **E131**), and only the `TASKS.md` cards you need. **Everything older is in `HANDOFF-history.md`** (sessions 9-10 archived at its end): open it only to look something up.

## Update 16:25 (read first)
VM results: **edr CPU/memory** (`.advisor/reviews/perf-main/`, judge-like main, 45 min each, laptop running 4 VMs): default edr CPU mean 0.21% p95 0.75% max 0.96%, RSS 22 MiB; ebpf edr mean 4.2% p95 12.3% max 19.1%, RSS 24-26 MiB; tracee mean 6.4% p95 11.5%, RSS 211-233 MiB. ebpf sent >= 100 events in 44 min (API limit=100 capped the count); default 4 canary_touch. **Copilot batch 3**: 30 ok (now 93 Copilot runs). Still running: soak-2 (base VM, ~21:30) + hardneg-tue2 (sim-2), `vm-queue3.sh`.

## Update 14:05
**14:05:** pushed origin/main 28ef4cd (merged team). VM: T39b branch regression (policy monitor) PASSED: default canary +92 s, ebpf taint x2 + agent_detected x2 + canary. Copilot batch 2: 30 runs ok (seeds 3112-3816+, `copilot-tue2.sh`), recordings fetched + labelled runner=copilot-v0 (now 63 Copilot runs). sim-1 stopped; Copilot cleanup still pending (revoke OAuth, roll back to pre-copilot).

## Update 13:41
All agents idle, results waiting: **T39b review (Gemini): approve** → rebase on main, full suite, VM ebpf + policy block, land. **T26 final review (Opus): code approve, "changes needed before any slide" (data/labelling findings 1-3)** in `../panopticon-T26/edr/docs/REVIEW-latest.md`. **T49 review (Gemini): changes needed** (`../panopticon-T49/edr/docs/REVIEW-latest.md`; impl f1f530e). **T47-C report** ready: `../panopticon-T47/scratch/T47-C-report.md`. VM queue PASSED (main as pushed: default canary +92 s, ebpf taint x2 + agent_detected; T42: default canary, ebpf taint). **T42+T44 landed c729e7c** (test_pipeline.py conflict with T40b: kept both); full suite on main running/ran in background (check). Local main 6 ahead of origin; push on Marios's word.

## State (Tue 17 Nov 2026, ~13:20, advisor session 12; Claude 5-h window ~90%, resets 15:40)

**Git:** `origin/main` = fa01480 (pushed 12:58: merge of origin + root `include: edr/compose.yaml` line, which Marios OK'd). Local `main` ahead: 0ace78d (E134, B26), 71faaf9 (**T40b landed**). Landed this session: T48 c0cc6ff, T38 b474abe (detector not wired yet), T40b. Recordings `_night-claude-v0/` and `_copilot-v0/` moved back to `recordings/` (57 files). Full suite on main before T40b: 607 passed, 7 skipped.

**Decided this session:** E132 (Q-70 B: Haiku odd seed tune / even report, Sonnet report), E133 (Q-10: policy domains = taint destinations only; card T50), E134 (T39b Q3: no freeze until a policy is read; backlog B26). Rows approved: T26 f2 (+E132 row), T40b f2, T49 (B23).

**VM queue running** (`.advisor/tools/vm-queue.sh`, background): `accept-main.sh` now takes `BR=` and `TAG=` (logs `.advisor/reviews/accept-<TAG>/run.log`); runs main (TAG main-pushed) then `edr/T42-canary-manifest` (TAG T42f2). Snapshot `pre-main-accept` on `compose-test`.

**Tooling fixed (Marios: loops were stuck):** approve/agy loops ignore fake homes (`/home/agent|dev|user`) and allow read-only reads of main's `edr/docs`, `edr/config`, `.advisor/reviews`; `rearm-approve.sh` handles Claude + agy and doesn't restart on an identical stopped screen; `launch-agy.sh` starts a rearm; **`watch-agents.sh`** (run in background) exits when an agent is blocked >= 45 s or idle >= 60 s: re-arm it after each wake. `rev-on-commit.sh WT BASE NAME LABEL PROMPT` launches a Gemini reviewer when a branch moves. Never `pkill -f`/`pgrep -f | kill` with a pattern that is in your own command line (killed the advisor shell twice). Gemini 4 Hydrogen (agy) is the default for new roles (Gemini weekly ~20% at 12:20, Argon spent).

## Agents (herdr w7)

| Agent | Worktree | Doing | Next |
|---|---|---|---|
| `t39b-rev` (Gemini) | T39b | reviewing 607f7a2 (+ 526e974 demo toml/README, 3d7d6b6 test-setup fixes) | if approve: rebase T39b on main (gets T48 → the 2 late_events recording tests pass), full suite, VM `--profile ebpf` with policy `block` (needs a script: set policy mode via API), also default stack once (canary blamed on PID 1 → expect `logged`) → land |
| `t26f2-rev` (Opus) | T26 | FINAL review (Marios asked Opus) of e729751 incl. real-recording split table | land T26 → rerun evaluation → numbers to Marios before any slide |
| `t49-impl` (Sonnet) | T49 | tools/behav_enroll.py (B23); reviewer `t49-rev` (Gemini) starts on commit | advisor runs the experiment on recordings → report to Marios |
| `t47c` (Opus) | T47 | second opinion on default stack: measured runs incl. canary + freeze target | `scratch/T47-C-report.md` → Marios decides T47 |

T42 + T44: Gemini review **approve** (95928f5); waiting on the VM queue's T42f2 run → land. Docs: README draft in `../panopticon-DOCS/scratch/README-draft.md` (merge with T51 after T42); JUDGE-QA.md additions copied into main's (private, never commit: memory).

## Waiting on Marios
1. T47 choice after T47-C's report. 2. B23 numbers when T49 runs. 3. T26 evaluation numbers. 4. Push main when he says (local main ahead of origin).

## Queued
T50 (policy domains, after T39b), T51 (glue, after T42), T38 wiring rows + `lineage.toml` from the E122 grid, T46, B25 (behavioural enrollment live, off by default, only if B23 is good).

## Standing rules (also in memory and CLAUDE.local.md)
- Advisor may run `dev/vm/vm.sh`; snapshot before any VM change; sub-agents never run vm.sh, ssh, sudo or docker.
- No `Co-Authored-By` in any commit. Squash-land each task with only its files and a message in `.advisor/logs/msg-T<n>.txt`. Push only when told. Branch on another task's branch: apply only its own commits.
- Never decide an open `Q-n`. Marios approves core test lists; the advisor approves glue/tooling (E76).
- Quizzes deferred until after Fri 20 (Q&A in JUDGE-QA.md).

## Tools (`.advisor/`, outside git)
- `tools/start-claude.sh NAME LABEL CWD MODEL` (+ `herdr agent prompt NAME "$(cat prompts/X)"`, then `approve-loop.sh NAME WT` and `rearm-approve.sh NAME WT STOPFILE`). `launch-agy.sh` for agy.
- `approve-loop.sh` stops on paths outside the worktree: put inputs the agent needs into the worktree (e.g. `../scratch/`).
- `accept-main.sh` (judge-like clone of `BR`, default + ebpf, on `compose-test`), `copilot-probe.sh`, `copilot-tue.sh`, `night-claude.sh`, `wait-any.sh`.
- New worktree: `git worktree add -b edr/T<n>-<name> ../panopticon-T<n> main`, symlink `edr/recordings` to main's, `uv venv --python 3.11 && uv pip install -e '.[test]'` (main's venv now needs `pyyaml`: done).

## Data and VMs
- `recordings/`: top level as before; `_night-claude-v0/` (24 Claude runs) and `_copilot-v0/` (33 Copilot runs) kept out until T48 lands; `_discarded/` 3 bad Ollama runs.
- `sim-1` (SSH 2241): stopped; Copilot logged in as `agent`; snapshots `pre-tue-hardneg`, `pre-claude-night`, `pre-copilot`.
- `compose-test` (SSH 2231, MEM=6G): stopped; snapshots `pre-t45-accept`, `pre-main-accept`.
- `sim-2` (Ollama), base `panopticon` (13 snapshots; 1, 9, 13 worth keeping if space is needed): stopped.
