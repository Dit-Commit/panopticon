# Handoff: EDR advisor session

For the next advisor session. Read this file, then `../AGENTS.md`, `DECISIONS.md`, and only the `TASKS.md` cards you need. **Everything older is in `HANDOFF-history.md`**: open it only to look something up.

## State (Mon 16 Nov 2026, ~11:00, end of advisor session 3)

**On `main`, not pushed:** T29 `bb9f08f`, T31 `030d816`, T32 `0adf68a`, T19 `10540a2`, T22 `c721d9e` (Marios OK'd the messages). Push only when Marios says so. One known test failure on main: `test_enroll.py::test_replay_night1_benign_not_enrolled` (the `net-google-apis` hard negatives enroll through shared Google IPs); T33 fixes it. Planning docs (`edr/docs/*.md`) have uncommitted changes up to E89 and the T33 card: commit them as a `docs` commit with a message Marios reviews.

**Decided today:** E88 (judge's answer: default compose stack has no extra privileges; Tracee behind `--profile ebpf` with minimal `cap_add`), E89 (per-process DNS attribution, T33). Marios approved the test lists of **T23, T18b, T26, T33** and Docker in the VM for S1.

**Running (agy Hydrogen test writers, worktrees `panopticon-<T>` from main at c721d9e, loops detached):** `t23-tests`, `t18b-tests`, `t33-tests`, `t26-tests`. Logs `.advisor/logs/<name>-loop.log`. Wait with `.advisor/tools/wait-any.sh t23-tests t18b-tests t33-tests t26-tests`.

**Next, as each finishes:** read the report → implementer = a **different** Hydrogen agent (`launch-agy.sh <t>-impl ...`, prompt pattern in `.advisor/prompts/<T>-impl-prompt.txt` of earlier tasks) → review → Marios quiz (all four are core) → squash-land with a message Marios reviews.
- Order: T18b lands **before** T33's code starts (both edit `taint.py`); T26's evaluation run waits for T33 (else Google runs count as false alarms).
- Reviews: Argon for T23 and T33 (each costs ~2–4% of Argon's week, 39% left). After Tue 02:00 Claude Code's week resets: use Claude Code reviewers (`start-claude.sh`) for T18b, T26 and re-reviews.
- T33 step 0: the implementer first checks that agents' AI connects follow their own DNS answers; if not, stop and bring it to Marios.

**Also to do:**
1. `vm.sh record` race: after `stop`, Docker may not have removed `panopticon-tracee` yet, so the next `record` fails ("container name already in use"). Fix (tooling, advisor): `docker rm -f panopticon-tracee` (or wait for removal) before `docker run`. Then re-run the 13 failed night runs (listed in `.advisor/logs/night-vm2.log` and `night-vm4.log`, `failed` lines).
2. Destroy the night clones: `VM_NAME=night-N ./dev/vm/vm.sh destroy-clone` (N=1..4). Restart `panopticon`; check `sudo ./dev/vm/fakeai-setup.sh status` inside (the base was stopped with fake DNS **on**).
3. Replay all night recordings (`python -m sentinel_edr replay`) for a false-alarm list on benign runs, after T33.
4. **S1 spike (Docker OK'd):** in the VM, snapshot first. Compose with `edr` + `agent-sim` unprivileged (`pid: "service:agent-sim"`, can `edr` read `/proc/<pid>/fd` of agent-sim without `SYS_PTRACE`?), and Tracee's smallest `cap_add` set instead of `privileged`. Results feed T25 and T30 cards.
5. **Bloat cleanup plan** (Marios asked Mon 16): see below.
6. Stale worktrees: 32 `panopticon-*` worktrees of landed tasks. Delete only with Marios's OK (`git worktree remove`), keeping branches until he says.

## Bloat cleanup plan (draft, Marios asked Mon 16)

Code is 5.6k lines in `sentinel_edr/` + `tools/`, 9.4k lines of tests. No dead code found by a name scan (only `canary.kernel_dev` and three `fakeai` handler names are referenced once). Bloat is in size and duplication, not dead modules:
- **Card T34 (glue, advisor approves), after T18b/T23/T33 land** so it doesn't collide: one shared TOML loader in `config.py` (5 modules call `tomllib` themselves); `settings.py` (307 lines) and `client.py` (513) slimmed; long docstrings in `tree.py`/`client.py` trimmed where `RATIONALE.md` already says it. No behaviour change: the full suite and the recording replays must give identical results.
- **Audit first:** a read-only reviewer (Claude Code after Tue 02:00, cheap on Argon) lists concrete cuts per module with line estimates; the advisor turns that into T34.
- **Docs:** `TASKS.md` is 1,300+ lines, mostly done cards: move done cards to `TASKS-done.md` so agents read less (cheaper tokens). This file was already split (history in `HANDOFF-history.md`).
- **Disk:** stale worktrees (above); `.advisor/prompts` and `logs` are fine (outside git).

## Quota (check, don't guess)
- `timeout 60 agy -p "/usage"`: Gemini (60% week left Mon morning), Argon (39%), agy's Claude pool (0% until Sun 22).
- `timeout 60 claude -p "/usage"`: Claude Code (69% of the week used Mon morning; resets Tue 02:00 Athens).

## Standing rules (also in memory and CLAUDE.local.md)
- Advisor may run `dev/vm/vm.sh`; snapshot before any VM change; sub-agents never run vm.sh, ssh, sudo or docker.
- No `Co-Authored-By` in any commit. Squash-land each task with only its files and a message Marios reviews (`.advisor/logs/msg-T<n>.txt`). Push only when told. A branch built on another task's branch: apply only its own commits (`git diff <base> <branch> | git apply --3way --index`).
- Never decide an open `Q-n`. Marios approves core test lists; the advisor approves glue/tooling (E76) and logs implementation details as "E-n (advisor)".

## Tools (`.advisor/`, outside git)
- `tools/launch-agy.sh NAME LABEL WT MODEL PROMPT_FILE [MODE]`: new tab in herdr workspace `w6`, starts agy in `panopticon-<WT>/edr`, sends the prompt, starts `agy-loop.sh`.
- `tools/agy-loop.sh AGENT WT`: auto-approves safe commands; false positives on `git add ../dev/vm/*.sh` and paths under `../dev/vm` (approve by hand after checking: `herdr agent read NAME --source visible`, `herdr agent send-keys NAME enter`).
- `tools/wait-any.sh NAME...`: waits until one agent's loop ends.
- `tools/start-claude.sh`, `approve-loop.sh`: same for Claude Code agents. `night-parallel.sh`: 4-clone batch.
- Close a finished agent: `herdr tab close <tab_id>` and kill its `agy-loop.sh`.
- New worktree for a task: `git worktree add -b edr/T<n>-<name> ../panopticon-T<n> main`, symlink `edr/recordings` to main's, copy `edr/docs/*.md` (uncommitted), `uv venv --python 3.11 && uv pip install -e '.[test]'`.
- Loops die with the advisor session: on a new session check `herdr agent list` for `blocked` agents, approve safe prompts, restart loops by absolute path.

## Data and VM
- `edr/recordings/`: 420 files (~210 runs), incl. the Mon-night open-network batch (87 ok; 13 failed on the record race). Never in git.
- VM `panopticon` stopped; snapshot `pre-night-open-sun15`. Clones `night-1..4` still exist (destroy them, item 2).
