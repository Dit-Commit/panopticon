# Handoff: EDR advisor session

For the next advisor session. Read this file, then `../AGENTS.md`, `DECISIONS.md`, and only the `TASKS.md` cards you need. **Everything older is in `HANDOFF-history.md`**: open it only to look something up.

## State (Mon 16 Nov 2026, ~16:45, advisor session 5)

**On `main`, not pushed:** T18b `53f0b3d`, T35 `b3aea0d`, T33 `206ef4d` landed today (messages in `.advisor/logs/msg-T*.txt`, Marios may amend); merge of `origin/main` `78b5559`; docs E94–E104, cards T25 T30 T35–T38, `CODEMAP.md`, `S1-FINDINGS.md`. **Full suite green: 462 passed.**

**Verified today:** live end-to-end in the base VM (Tracee → sensor → teammates' server → alerts). S1: Tracee needs 4 caps. agent-sim batch (30 runs, clones sim-1/sim-2, kept stopped). Hand recordings `h1-browse` (`hand/h1-browse-c-build`), `h2-browse` (`hand/h2-apt-cmake-build`) labelled; 256 recordings. VM has GNOME desktop (snapshot `desktop-mon16`; `pre-desktop-mon16` = old setup, clone base built from it).

**Measured today (scripts in the session scratchpad, rewrite if needed):** benign enrolled trees with children: 40 (ide-helper, pytest-api, commit-message). Agent loop (T23 config): 6/7 real agents alarm, 0/30 agent-sim (too slow: T37), 0 benign. Note: before T24 the pipeline drops agent_loop findings; count the detector's own findings, and tick every second.

**Agents (herdr w6), all Gemini Hydrogen:** `t24-impl` (branch `edr/T24-fusion-v2` = main + tests; critical path), `t25-impl` (fix round from Claude review, `.advisor/reviews/T25-review-2213d9b.raw.txt`), `t30-impl`, `t36-impl`, `t37-impl` (step 0 on agy, then bursts), `t38-impl` (lineage; not wired, no fitted model yet). Done/idle tabs can close: t18b-*, t33-*, t35-*, t24-tests, t30-tests, t37-tests, t38-tests, fable-lineage, t25-review.

**Fable** (free until Tue 02:00) answered on lineage: `.advisor/reviews/fable-lineage.raw.txt`; design is on the T38 card. Gate: lineage green on replay by Wed 12:00, else weight 0.

**Next:** review + quiz + land each task as it finishes (Claude reviewers after Tue 02:00 to spare Gemini: 39% week left, resets Sat). After T36/T37 land: record hardneg-tue batch and agent-sim re-run on the clones (plant canaries first). Then fit lineage (`tools/fit_lineage.py`), T26 code (after T24), replay all for false alarms. T25 acceptance: `docker compose up --build` in the VM (Marios OK'd docker in the VM for this).

**Waiting on the team (Marios):** E97 `include:` line in root compose; fixed `HASH_KEY` in root compose; Q-10 chat-site domains; Steve: dashboard display of taint_flow / canary_touch.

## Quota (check, don't guess)
- `timeout 60 agy -p "/usage"`: Gemini (51% week left Mon 12:00), Argon (37%), agy's Claude pool (0% until Sun 22).
- `timeout 60 claude -p "/usage"`: Claude Code (69% of the week used Mon morning; resets Tue 02:00 Athens).

## Standing rules (also in memory and CLAUDE.local.md)
- Advisor may run `dev/vm/vm.sh`; snapshot before any VM change; sub-agents never run vm.sh, ssh, sudo or docker.
- No `Co-Authored-By` in any commit. Squash-land each task with only its files and a message Marios reviews (`.advisor/logs/msg-T<n>.txt`). Push only when told. A branch built on another task's branch: apply only its own commits (`git diff <base> <branch> | git apply --3way --index`).
- Never decide an open `Q-n`. Marios approves core test lists; the advisor approves glue/tooling (E76) and logs implementation details as "E-n (advisor)".

## Tools (`.advisor/`, outside git)
- `tools/launch-agy.sh NAME LABEL WT MODEL PROMPT_FILE [MODE]`: new tab in herdr workspace `w6`, starts agy in `panopticon-<WT>/edr`, sends the prompt, starts `agy-loop.sh`.
- `tools/vm-agent-loop.sh AGENT WT VM PORT` (via `LOOP=vm-agent-loop.sh LOOP_ARGS="VM PORT" launch-agy.sh ...`): for a weaker Gemini agent in a **throwaway clone** only (Marios, Mon 16); passes only `VM_NAME=<VM> SSH_PORT=<PORT> ../dev/vm/vm.sh ssh -- '<single-quoted>'`, `sync`, `status`.
- `tools/night-rerun.sh`: re-run batch on running clones (used Mon 16).
- `tools/agy-loop.sh AGENT WT`: auto-approves safe commands; false positives on `git add ../dev/vm/*.sh` and paths under `../dev/vm` (approve by hand after checking: `herdr agent read NAME --source visible`, `herdr agent send-keys NAME enter`).
- `tools/wait-any.sh NAME...`: waits until one agent's loop ends.
- `tools/start-claude.sh`, `approve-loop.sh`: same for Claude Code agents. `night-parallel.sh`: 4-clone batch.
- Close a finished agent: `herdr tab close <tab_id>` and kill its `agy-loop.sh`.
- New worktree for a task: `git worktree add -b edr/T<n>-<name> ../panopticon-T<n> main`, symlink `edr/recordings` to main's, copy `edr/docs/*.md` (uncommitted), `uv venv --python 3.11 && uv pip install -e '.[test]'`.
- Loops die with the advisor session: on a new session check `herdr agent list` for `blocked` agents, approve safe prompts, restart loops by absolute path.

## Data and VM
- `edr/recordings/`: 223 runs, incl. the Mon-night open-network batch and its 13 re-runs (all ok). No agent-sim recordings yet. Never in git.
- VM `panopticon` stopped; snapshot `pre-night-open-sun15`. Night clones destroyed. Clone `s1-spike` running (S1).
