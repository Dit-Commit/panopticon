# Handoff: EDR advisor session

For the next advisor session. Read this file, then `../AGENTS.md`, `DECISIONS.md`, and only the `TASKS.md` cards you need. **Everything older is in `HANDOFF-history.md`**: open it only to look something up.

## State (Mon 16 Nov 2026, ~14:00, advisor session 5)

**On `main`, not pushed:** session 4 work + `78b5559` merge of `origin/main` (teammates' server P1/P2, dashboard; no conflicts) + `f206f71`, `8978180` docs (E94–E101, T25/T30 cards, `docs/S1-FINDINGS.md`). Known failure: `test_enroll.py::test_replay_night1_benign_not_enrolled` (T33 fixes it).

**End-to-end verified Mon 16 (base VM, snapshot `pre-e2e-mon16`):** Tracee → `run --source tracee` following a regular file → teammates' server (`docker compose up --build` in the VM) → `taint_flow` ×2 (agent-sim taint/canary scenarios) and `canary_touch` (`cat ~/Documents/vpn-passwords.txt`), severity high, alerts created. ~600 ev/s, 0 late/dropped, 29 MB RSS. Recording `~/recordings/e2e-mon16.ndjson` (204 MB) left in the VM, not fetched. Findings: agent-sim's "canary" scenario plants `.env.production` (a taint source, not a `canaries.toml` canary) → evaluation labels; planting a canary by writing it fires `canary_touch`; root compose has a fixed dev `HASH_KEY` (teammate's file). VM stopped, stack down.

**S1 done**, clone destroyed. Tracee: 4 caps `SYS_ADMIN, SYS_RESOURCE, NET_ADMIN, SYSLOG` + `--capabilities bypass=true`; edr and agent-sim same uid; Tracee writes a regular file on a shared volume.

**Agents (herdr w6):**
- `t18b-impl` (Hydrogen): fix round E96 (forget follows the merge, dedupe moves; `re.fullmatch`). Tests `7570575` by `t18b-tests`. Then: check only taint.py changed, quiz Marios (forget prune vs merge, `**/` regex, canonical domain, dedupe window edge case), squash-land T18b's 4 files.
- `t24-tests`: adding `test_prune_forgets_taint_state` (E95). **Caveat:** the leak may not be observable through public behaviour (new PID start time = new key); the agent is told to stop and propose an observable if the test passes.
- `t25-tests`, `t30-tests` (Hydrogen high): worktrees `../panopticon-T25`, `../panopticon-T30` (branches `edr/T25-compose`, `edr/T30-procsource`).
- `t18b-review` (Claude) done; review in `.advisor/reviews/T18b-review-29bf438.raw.txt`; tab can close.

**Waiting on others:** E97 needs the DB/Docker teammate's yes for one `include:` line in the root compose file.

**Next, in order:** land T18b → T33 code → T24 code (incl. factory + forget wiring) → T26 code; T25/T30 code after their tests; replay all recordings for a false-alarm list; bloat audit (T34).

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
