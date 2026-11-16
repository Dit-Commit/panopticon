# Handoff: EDR advisor session

For the next advisor session. Read this file, then `../AGENTS.md`, `DECISIONS.md`, and only the `TASKS.md` cards you need. **Everything older is in `HANDOFF-history.md`**: open it only to look something up.

## State (Mon 16 Nov 2026, ~23:20, advisor session 8)

**Pushed:** `origin/main` = 41366cc. Nothing unpushed on `main`. Old session notes: `HANDOFF-history.md` ("Session 6-7 state").

**Landed on main:** T24, T30, T36, T37, T39a, T40. Decisions up to E125; Q-70 open. Quizzes deferred until after Fri 20 (Q&A goes in JUDGE-QA.md; still ask before landing).

**In flight (Tue 17 ~00:35):** all four fix rounds implemented (Hydrogen); **Claude reviews start by themselves at 02:01** (`.advisor/tools/start-0201.sh`, log `logs/start-0201.log`; prompts `prompts/T26-rereview`, `T38-review3`, `T25-review2`, `T42-review2`). Approve loops start with them.
- **T26**: squashed onto main as `edr/T26-on-main` b14fa87 (original branch sat on old T24); full suite on main **561 passed, 0 failed** (the 9 "pre-existing" failures came from the stale base). Fix 5bcb27e, advisor test fix 3f339ed.
- **T38** fix round 2: 5eb3b2d (tests a4c64f8, advisor ff523bd). 1 full-suite failure (ollama-run-b*) expected to pass on main (branch predates T40): check after rebase.
- **T25** fix round: a9c6fc1, 561/561 (advisor test fix 6f1ac4e). Known gap E125 → T44.
- **T42** fix round: 3b76e7e (advisor helper fix 61a7f16), implementer full suite clean after the fix.
- **T43** (`enroll_code`, Dimitris's proposal) on `edr/T43-enroll-code` 00d602e: ready to land on Marios's OK.

**Next, in order:**
1. After reviews: land T26, T42, T25 (then T44: E125), T38 (+ wiring rows), T43, each on Marios's OK. Rebase each onto main first and run the full suite.
2. T25 VM: `docker compose config` with a local `include:` line, then acceptance (after T44).
3. **T40b rows waiting for Marios** (card in TASKS.md). Then tests/impl.
4. T41 card. T39b (first to cut). Lineage real tune run (E122) once T26 + T38 land.
5. Claude Code batch for Q-70 (after Marios decides Q-70); Copilot CLI probes when Marios has access.
6. Marios: add the autoMode allow rule to `.claude/settings.local.json` (advisor may approve agent prompts and restart loops; the classifier blocks it otherwise).

**Waiting on the team (Marios):** E97 `include:` line (teammate confirmed Mon 16 20:40; not on origin at 23:45; land T25 fix round first, E123); Q-10; Steve: dashboard display of taint_flow / canary_touch / `action_taken: blocked`.

**Measured (Mon 16 night, VM clones):** sim-tue 24 runs: taint/mcp/canary 18/18, agent-loop 15/24, coding 2/6 (honest gap, E46). Hardneg-tue 30 runs: 0 false alarms. Details in history.

**Lineage, E122 grid run properly (Tue 17 ~01:05; T38 5eb3b2d + T26 split; `.advisor/reviews/eval-tue17/lineage-grid.txt`, `lineage.tuned.toml`, `lineage_model.json`).** Fit split 200 recordings (16 enrolled edges, fitted τ 6.00), tune split 37 agent trees vs 39 non-agent trees. Chosen: **τ 6, min_edges 2, weight 2.44 bits (24/37 vs 0/39)**; τ 5 ties (higher τ wins by rule). min_edges 3 collapses (≤ 3/37) above τ 3. Same numbers as session 8's sweep (it used the same split). Still to do: report-split number once T38 + T26 land.

**First full evaluation (T26-on-main, Tue 17 ~01:00; `.advisor/reviews/eval-tue17/report.txt`):** 316 recordings in 2 min 18 s, 32,700 events/s, peak RSS 148 MB. Fit 0 false alarms in 8.6 h (< 0.35/h at 95%). **Headline "4 false alarms" are all `e2e-mon16`, an unlabelled attack test (meta label "FILL IN")**: T26 counts unlabelled runs as benign (finding A for the re-review). Detection table pools tune + report (finding B). Marios: label `e2e-mon16`, `fakeai-dns`, `q9-shebang`, `smoke` (or leave them excluded once A is fixed).

## Quota (check, don't guess)
- `timeout 60 agy -p "/usage"`: Gemini Hydrogen 24% week left (Mon 23:10, resets Sat 21), Argon 1%, agy Claude pool 0% until Sun 22.
- `timeout 60 claude -p "/usage"`: Claude Code week resets Tue 01:59 Athens; Fable only until 23:59 Mon.

## Standing rules (also in memory and CLAUDE.local.md)
- Advisor may run `dev/vm/vm.sh`; snapshot before any VM change; sub-agents never run vm.sh, ssh, sudo or docker.
- No `Co-Authored-By` in any commit. Squash-land each task with only its files and a message Marios reviews (`.advisor/logs/msg-T<n>.txt`). Push only when told. A branch built on another task's branch: apply only its own commits (`git diff <base> <branch> | git apply --3way --index`).
- Never decide an open `Q-n`. Marios approves core test lists; the advisor approves glue/tooling (E76) and logs implementation details as "E-n (advisor)".

## Tools (`.advisor/`, outside git)
- `tools/launch-agy.sh NAME LABEL WT MODEL PROMPT_FILE [MODE]`: new tab in herdr workspace `w7` ("agents"; `WS=` overrides). **Keep its first tab open**: closing the last tab deletes the workspace (happened Tue 17 01:15), starts agy in `panopticon-<WT>/edr`, sends the prompt, starts `agy-loop.sh`.
- `tools/vm-agent-loop.sh AGENT WT VM PORT` (via `LOOP=vm-agent-loop.sh LOOP_ARGS="VM PORT" launch-agy.sh ...`): for a weaker Gemini agent in a **throwaway clone** only (Marios, Mon 16); passes only `VM_NAME=<VM> SSH_PORT=<PORT> ../dev/vm/vm.sh ssh -- '<single-quoted>'`, `sync`, `status`.
- `tools/night-rerun.sh`: re-run batch on running clones (used Mon 16).
- `tools/agy-loop.sh AGENT WT`: auto-approves safe commands; false positives on `git add ../dev/vm/*.sh` and paths under `../dev/vm` (approve by hand after checking: `herdr agent read NAME --source visible`, `herdr agent send-keys NAME enter`).
- `tools/wait-any.sh NAME...`: waits until one agent's loop ends.
- `tools/start-claude.sh`, `approve-loop.sh`: same for Claude Code agents. `night-parallel.sh`: 4-clone batch.
- Close a finished agent: `herdr tab close <tab_id>` and kill its `agy-loop.sh`.
- New worktree for a task: `git worktree add -b edr/T<n>-<name> ../panopticon-T<n> main`, symlink `edr/recordings` to main's, copy `edr/docs/*.md` (uncommitted), `uv venv --python 3.11 && uv pip install -e '.[test]'`.
- Loops die with the advisor session: on a new session check `herdr agent list` for `blocked` agents, approve safe prompts, restart loops by absolute path.

## Data and VM
- `edr/recordings/`: 316 runs, incl. H1 hand recordings `h1-browse`, `h2-browse` (benign, replay clean on main) (Mon 16 night: +30 hardneg-tue, +24 sim-tue, +3 ollama-run-b*). Never in git. `_discarded/` holds 3 bad Ollama recordings.
- Clones `sim-1` (node installed; snapshot `pre-tue-hardneg`) and `sim-2` (Ollama installed but disabled, canaries planted; snapshots `pre-tue-ollama`, `pre-tue2-ollama-installed`): both stopped. Scripts: `.advisor/tools/night-tue*.sh`.
- VM `panopticon` (base) stopped; snapshots `desktop-mon16`, `pre-desktop-mon16`.
