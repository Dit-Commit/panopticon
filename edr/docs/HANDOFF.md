# Handoff: EDR advisor session

For the next advisor session. Read this file, then `../AGENTS.md`, `DECISIONS.md`, and only the `TASKS.md` cards you need. **Everything older is in `HANDOFF-history.md`**: open it only to look something up.

## State (Mon 16 Nov 2026, ~19:10, advisor session 6)

**Pushed** `origin/main` at cc5c7e9 (Mon 21:40: merged teammates' origin, contract 29/29, EDR contract tests 99 pass); earlier ef45e92 (T24 landed, origin merged, suite green). **On `main`, not pushed:** T37 `b46ecfa`, docs E112-E115, batch `sim-tue.toml`.

**Decided today (session 6):** E105 (canary fusion weight 4, taint dedupe 2400), E106 (freeze), E107 (local LLMs), E108-E110 (T30 seeding, T38 other/merge), E111 + E114 (T30 details, advisor), E112 (canary manifest), E113 (freeze start-time tolerance), E115 (`Event.uid: int | None`). Backlog B20 (review E105 after the hackathon), B21 (ledger merge threshold).

**Tasks:**
- T24 **landed + pushed**; Marios's quiz (5 questions, answers in JUDGE-QA.md "Fusion") still pending.
- T37 **landed** (not pushed). T36 fix round committed (cc97c15 + fix), **re-review not done**; recorded anyway.
- T30 fix round: impl ba17134 (Hydrogen); advisor fixed 2 stale tests dafe6ac (E32a, E114 (2)); procsource+runner 39/39. Next: Claude re-review (after 01:59), T41 (/proc vs Tracee), CLI test row (E114 (4)).
- T39a: fix round done (tests 24779a7, fix ebf5965, 14/14, advisor re-checked): **ready to land** after Marios's quiz (answers in JUDGE-QA.md "freeze responder").
- T38 fix round: 6/9 rows c35c721; last 3 by t38-ftests2 after E116 (interfaces), running. Then t38-impl.
- T40: tests c1b327b + advisor test fixes 94796bd; code e31ca63 (E117 scope/names); test_enroll + test_agent_sim 76/76 incl. real Ollama recordings. **Needs Claude review** (after 01:59), then VM acceptance (card).
- T38 fix round: all 9 rows (c35c721 + 4a3a716); t38-impl running. Review needs Claude.
- Recordings: removed duplicate bad `ollama-run-1..3` from `edr/recordings/` (identical copies stay in `_discarded/`); a VM sync may bring them back: check. T39b after T24 (done) + T30 land.
- T38 fix round: rows approved, **tests not started** (Fable stopped for quota): start after 21:00 on Claude. Then fit on the hardneg batch. Gate Wed 12:00.
- T26 evaluation: code 88c02f4 on top of T24 branch, **Claude review stopped by quota**: restart after 21:00 (prompt in .advisor/prompts/T26-review-prompt.txt).
- T25: overlay test fixed cfb0d96; needs full suite + VM `docker compose up` acceptance (after T30).
- Queued: T42 (canary manifest, after T39a), T40 (local LLMs, after T39), T41.

**Measured tonight (VM clones, no LLM agents):** agent-sim sim-tue (24 runs, T37 bursts, canaries planted): taint/mcp/canary 18/18 detected, agent-loop alarms 15/24, coding 2/6 (honest gap; don't tune agent-sim, E46). Hardneg-tue (30 runs, T36): 0 false alarms; local-server gives `local_model` as designed. Real Ollama: `ollama-run-b1..b3` (blob opens by `llama-server`, client connect 127.0.0.1:11434); today's sensor enrolls nothing: T40 acceptance data. Ollama blobs confirmed: `/usr/share/ollama/.ollama/models/blobs/sha256-*`, only the big one starts with GGUF. Bad first attempt moved to `edr/recordings/_discarded/` (`tracee.sh record NAME SECONDS` blocks!). Hardneg batch had **no canaries** (T36 branch predates T35).

**Quota:** Argon 0% until Sun 22. Hydrogen ~30% week (Sat 21): implementers only. Claude: 5-hour window resets 21:00, week resets Tue 01:59. **Fable draws from the general Claude pool** (not free) and is only available until 23:59 Mon. Plan: from 21:00/02:00 Claude implements + reviews, Hydrogen reviews Claude's code.

**Session 7 (Mon 16 evening, advisor) added:** E116-E118, Q-70. T38 fix round done (de5da2c, 23/23) + wiring rows on card (after landing). T40 done (e31ca63, 76/76, real Ollama enrolls). T42 tests 0504d4d, **t42-impl running** (will conflict with T30 in `__main__.py`: small). Lineage preview fit (scratchpad, unreviewed code + T26 split): 16 enrolled edges, τ≈6 bits; LOSO alarms on makefile-ai 1.0, notebook-shell 0.83; agent trees 2/37 (agy 2/5, agent-sim 0/32), non-agent 0/39 → weight 0. `tune_weight` crashes on a tune dir with no negatives (T38 review). **Quizzes deferred by Marios until after Fri 20: keep writing Q&A into JUDGE-QA.md; don't block landing on them, still ask before landing.**

**Late Mon 16 (Sonnet reviews, quota that expired at 01:59 anyway):** landed T39a 49011a6 and T30 35e2ab5 (landing fixes: `default_detectors` kept in `_build_pipeline`; 2 T30 tests copy fusion.toml); not pushed. Reviews written to each worktree's `docs/REVIEW-latest.md`: T30 approve (E119), T26 changes needed (E118 split + bugs; Q-71, Q-72), T38 changes needed (small; Q-73 τ on tune: preview τ 2-5 gives 1.6-2.4 bits), T40 approve with notes (T40b card: live GGUF magic not wired), T42 changes needed (sensor never reads the manifest: card gap; fix-round scope on card, rows next session), T36 approve. JUDGE-QA has T30, T38, T40 sections (not yet quizzed). **Landed late Mon 16:** T40 6a7b24d (landing fix: enroll.py/ai_signals.toml keep env_key + local_ai), T36 a439209. Marios accepted all recommendations: E120-E122. T26 fix-round tests by t26-ftests (Gemini) running; then t26 implementer, Sonnet re-review. Next fix rounds: T38 (E122 + review; rows to draft, core), T42 (rows to draft, glue), T40b (rows to draft, core). Pushed Mon 16 ~23:55 after merging teammates' origin (contract 33/33; D3 `ENROLL_CODE` is empty in .env.example, so register is unaffected; **small task to card: EDR sends `enroll_code` from an env var when set**, in case the team enables it for the demo).

**After 01:59 (week resets), in order:** Claude reviews T30 re-review → T25 + VM acceptance; T26 (apply E118 in the fix round); T40; T38 (+ wiring task); T36. Then Claude Code batch (Haiku mostly + 2 Sonnet, agy tasks; Claude Code still logged in in base VM) for Q-70. Copilot CLI: when Marios has access, install in base VM, he logs in, snapshot, 3 probes with today's sensor. T39a ready to land when Marios says.

**Waiting on the team (Marios):** E97 `include:` line: teammate confirmed Mon 16 20:40, they add it to the root compose (verify on origin before T25 acceptance); Q-10; Steve: dashboard display of taint_flow / canary_touch / `action_taken: blocked`.

## Quota (check, don't guess)
- `timeout 60 agy -p "/usage"`: Gemini (51% week left Mon 12:00), Argon (37%), agy's Claude pool (0% until Sun 22).
- `timeout 60 claude -p "/usage"`: Claude Code (85% of the week used Mon 18:00; resets Tue 01:59 Athens).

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
- `edr/recordings/`: 316 runs, incl. H1 hand recordings `h1-browse`, `h2-browse` (benign, replay clean on main) (Mon 16 night: +30 hardneg-tue, +24 sim-tue, +3 ollama-run-b*). Never in git. `_discarded/` holds 3 bad Ollama recordings.
- Clones `sim-1` (node installed; snapshot `pre-tue-hardneg`) and `sim-2` (Ollama installed but disabled, canaries planted; snapshots `pre-tue-ollama`, `pre-tue2-ollama-installed`): both stopped. Scripts: `.advisor/tools/night-tue*.sh`.
- VM `panopticon` (base) stopped; snapshots `desktop-mon16`, `pre-desktop-mon16`.
