# Handoff: EDR advisor session

For the next advisor session. Read this file, then `../AGENTS.md`, `DECISIONS.md`, and only the `TASKS.md` cards you need. **Everything older is in `HANDOFF-history.md`**: open it only to look something up.

## State (Mon 16 Nov 2026, ~12:00, end of advisor session 4)

**On `main`, not pushed** (push only when Marios says): everything from session 3, plus `b84b96a` tooling (record race fix, re-run batches, agent-sim families), `df2783f` docs (E90–E93, T24 card, RATIONALE math, TASKS-done split), `1d0f7ca` **T23 landed** (Argon approved; Marios quizzed; answers in `JUDGE-QA.md`, which is in `.git/info/exclude`: private, never commit). Known failure on main: `test_enroll.py::test_replay_night1_benign_not_enrolled` (T33 fixes it); otherwise 435 pass.

**Decided this session:** E90 (T26 details), E91 (T23 details), E92 (T18b: `TaintWatch(ai_destination_for=...)`), E93 (T24 fusion: agent_loop + taint + canary count, 10 bits, half-life 10 min, once per root). Marios approved the T24 test list.

**Agents (herdr workspace w6; check `herdr agent list`):**
- `t18b-impl` done: `29bf438` on `edr/T18b-taint-followups` (no questions; 422 pass + the known failure). Branch also has 849714c (tests follow E92) and docs files committed by mistake: land **only** `taint.py`, `sensitive.toml`, `pipeline.py`, `tests/test_taint.py` (`git diff c721d9e edr/T18b-taint-followups -- <files> | git apply --3way --index`).
- `t24-tests` done: `776273d` on `edr/T24-fusion` (branched from T23's 55dd9e8). **Two questions for Marios:** (1) `local_model` bits: writer recommends `[local_model_bits]` in `fusion.toml`, value 10 (judgement), with a default so the 3-arg `FusionConfig` still works; (2) the 4-half-life drop is strict `age > 4·half_life` (card wording). Both look fine to the advisor.
- `s1-spike` (Hydrogen-medium) still running experiment C in clone `s1-spike` (port 2235), guarded by `vm-agent-loop.sh` (loop pid in `pgrep -af vm-agent-loop`). Writes `../panopticon-S1/spike/s1/FINDINGS.md`. Early result: Tracee runs with **4 capabilities** (SYSLOG needed for "symbol not found"); exp A: AppArmor unconfined, Yama ptrace_scope=0 in the VM.
- `t18b-tests` idle (can close once T18b lands).

**Next, in order:**
1. Get Marios's answers to the two T24 questions (send to `t24-tests` only if a test changes).
2. **T18b:** review (small diff; Claude Code reviewer after Tue 02:00 via `start-claude.sh`, or the advisor), Marios quiz (dedupe bug, `**/` regex, canonical domain, `forget`), squash-land with a message he reviews. Then **T33 code** (`launch-agy.sh t33-impl ... T33 gemini-4-hydrogen-high`; step 0 already done: E89 holds, 0 agent cases in 7 real-agent recordings) → Argon review → quiz → land.
3. **T24 code** after T33 lands (pipeline.py order: T18b → T33 → T24 → T26). Ask the T24 implementer to add the shared detector factory (`default_detectors(config_dir)`) and wire it into `run`/`replay` (E90 (4); Argon noted T23 isn't wired anywhere yet).
4. **T26 code** after T24 (needs the factory, `root_of`, E54 fix in `find_scenario_root`).
5. **S1:** when `FINDINGS.md` is in, read it, write the **T25** (compose) and **T30** (degraded sources) cards; then destroy the clone (`VM_NAME=s1-spike ./dev/vm/vm.sh stop` + `destroy-clone`) and close the tab.
6. Replay all recordings (223 runs now, incl. the 13 re-runs) for a false-alarm list after T33 + T24.
7. Bloat audit (plan: HANDOFF-history.md, "Session 3 state"; Claude Code reviewer after Tue 02:00) → card T34; stale worktrees (`git worktree list`) only with Marios's OK.
8. Base VM `panopticon` is stopped; fake DNS was left **on**. Check with `fakeai-setup.sh status` next time it starts.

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
