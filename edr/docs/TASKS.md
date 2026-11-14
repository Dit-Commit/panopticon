# EDR task board

Status: `blocked` (waiting for a decision or recording) → `ready` (test list approved) → `tests` → `code` → `review` → `done`.
Rules for working on a task are in `../AGENTS.md`. Decisions are in `DECISIONS.md` (decided `E-n`, open `Q-n`).

| # | Task | Day | Status | Needs | Tests by | Code by |
|---|---|---|---|---|---|---|
| T0 | Record `benign-01` (shell, git, Python, a `#!` script; **no AI tools**) and `agent-claude-01` (`claude` as `agent`, labelled AI) | Sat | todo | VM | Marios | Marios |
| T1 | `identity(pathname, argv)` | Sat | **paused**: card to be rewritten from E23 after T0 | T0 for the last row | | |
| T2 | `ProcessTree.apply`, `get`, `node_for` | Sat | ready | T1 | | |
| T3 | `ancestors`, `descendants`, `chain` | Sat | ready | T2 | | |
| T4 | `prune` | Sat/Sun | ready | T2; E16 is a draft | | |
| T5 | `netmap`: IP → domain from `Dns` answers | Sun | card needed | | | |
| T6 | Replay CLI: `python -m sentinel_edr.replay FILE` prints a summary | Sun | card needed | T2 | | |
| T7 | Event builder: build `agent-event` payloads, validated against `contract/` | Sun | card needed | | | |
| T8 | Server client: register, heartbeat, events, policy | Sun | card needed | the server must accept requests (ask Dimitris) | | |
| T9 | Enrollment | Sun | card needed | T3, T5 | | |
| T10 | Canary files | Sun | card needed | T2 | | |
| T11a | Recording runner: batch file → record, run, stop, label, fetch | Sun | test list to approve | E24 | | |
| T11b | Scenario library + first 12 scenarios | Sun/Mon | test list to approve | T11a (header parser), T11c for the AI scenarios | | |
| T11c | Fake AI endpoint + DNS in the VM | Sun | test list to approve | E26 | | |
| T12 | `agent-sim` (agent-class scenarios) | Mon? | card needed | Q-12, T11c | | |

---

## Cards

### T1: `identity(pathname, argv) -> str`

**Files:** `edr/sentinel_edr/tree.py` (only this function), `edr/tests/test_identity.py`
**Interface:** `identity(pathname: str, argv: tuple[str, ...]) -> str`. A pure function: no tree, no I/O.
**Relies on:** E9, E17 (was T-8), E18 (interpreter list), E20, E21, E22, Q-9

**Test list (approve before writing):**

| Test | Input | Expected |
|---|---|---|
| plain binary | `/usr/bin/git`, `(git, status)` | `git` |
| version stripped | `/usr/bin/python3.12`, `(python3, -m, pytest, -q)` | `python3:pytest` |
| script name, no extension | `/usr/bin/python3.12`, `(python3, /home/dev/x.py)` | `python3:x` |
| node script | `/usr/bin/node`, `(node, /usr/local/bin/claude)` | `node:claude` |
| inline code | `/usr/bin/python3`, `(python3, -c, print(1))` | `python3` (E17) |
| shell with script | `/usr/bin/bash`, `(bash, deploy.sh)` | `bash:deploy` |
| shell with `-c` | `/usr/bin/bash`, `(bash, -c, ls)` | `bash` (E17) |
| REPL | `/usr/bin/python3`, `(python3,)` | `python3` |
| interpreter flags before the script | `/usr/bin/python3`, `(python3, -u, x.py)` | `python3:x` |
| flag that takes an argument | `/usr/bin/python3`, `(python3, -W, ignore, x.py)` | `python3:x` (not `python3:ignore`) |
| `env` is its own exec | `/usr/bin/env`, `(env, node, /usr/local/bin/claude)` | `env` (the following exec of `node` gets its own identity) |
| not an interpreter (E18) | `/usr/bin/perl` is one; `/usr/bin/awk`, `(awk, -f, x.awk)` is not | `perl:x` for `(perl, x.pl)`; `awk` for awk |
| empty argv | `/usr/bin/git`, `()` | `git` (fall back to the pathname) |
| python keeps major version (E20) | `/usr/bin/python2.7`, `(python2.7, x.py)` | `python2:x` |
| other interpreters drop version (E20) | `/usr/bin/node20`, `(node20, app.js)` | `node:app` |
| argv[0] is ignored (E20) | `/usr/bin/python3`, `(fake, x.py)` | `python3:x` |
| only the last suffix stripped (E21) | `/usr/bin/python3`, `(python3, run.server.py)` | `python3:run.server` |
| module name kept whole (E21) | `/usr/bin/python3`, `(python3, -m, http.server)` | `python3:http.server` |
| node inline code (E22) | `/usr/bin/node`, `(node, -e, console.log(1))` | `node` |
| `--flag=value` is one argument (E22) | `/usr/bin/node`, `(node, --require=dotenv/config, app.js)` | `node:app` |
| attached flag value (E22) | `/usr/bin/python3`, `(python3, -Wignore, x.py)` | `python3:x` |
| `--` ends the options (E22) | `/usr/bin/python3`, `(python3, --, x.py)` | `python3:x` |
| shebang run directly | from `benign-01` (Q-9) | to be filled in after T0 |


**Flags that take an argument** (so the next word is not the script): python `-W -X`; node `-r --require`; shells `-o -O`. Part of this card; Approved with the list, Sat 14.

### T2: `ProcessTree.apply`, `get`, `node_for`

**Files:** `edr/sentinel_edr/tree.py` (the `Node` and `ProcessTree` classes; leave `identity` alone), `edr/tests/test_tree.py`
**Interface:**
```python
@dataclass
class Node:
    key: ProcKey
    parent: ProcKey | None            # recorded at spawn (E4); None if unknown (E13, E14)
    parent_identity_at_spawn: str | None   # the parent's identity when it forked us (E12)
    identity: str                     # current identity, changes on exec (E9)
    ppid_hint: int | None             # only for parent=None nodes (E14)
    children: set[ProcKey]
    exited_ns: int | None             # set when the whole process exits (E6)

class ProcessTree:
    def apply(self, ev: AnyEvent) -> Node | None   # updates the tree, returns the node the event belongs to
    def get(self, key: ProcKey) -> Node | None
    def node_for(self, ev: AnyEvent) -> Node        # via the pid → live ProcKey map (E15); creates an orphan if unknown (E13)
```
**Relies on:** E3, E4, E6, E7, E11, E12, E13, E14, E15
**Note for the implementer:** the parent of a `Fork` is found with the `pid → live ProcKey` map using `ev.pid`, NOT `(parent_pid, parent_start_ns)`: `parent_start_ns` is the start of the parent *thread* (events.py docstring).

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_fork_creates_child_linked_to_parent` | parent exec, then fork | child node exists, `parent` = parent key, parent's `children` has it |
| `test_thread_fork_creates_no_node` | fork with `child_tid != child_pid` | no new node (E6) |
| `test_exec_changes_identity_keeps_key` | fork, then child execs `/usr/bin/git` | same key, identity `git` (E3, E9) |
| `test_fork_without_exec_copies_identity` | `python3:train` forks a worker | worker identity `python3:train` (E11) |
| `test_child_remembers_parent_identity_at_spawn` | `env` forks child, then parent execs `node` | child's `parent_identity_at_spawn` is `env` (E12) |
| `test_thread_exit_does_not_end_process` | exit with `process_exit=False` | `exited_ns` stays None (E6) |
| `test_process_exit_marks_exited` | exit with `process_exit=True` | `exited_ns` = event time |
| `test_parent_kept_after_reparenting` | parent exits, later child event has `ppid=1` | child's `parent` is still the original parent (E4) |
| `test_unknown_process_becomes_orphan_with_hint` | first event for a PID is a FileOpen with `ppid=500` | node with `parent=None`, `ppid_hint=500` (E13, E14) |
| `test_non_main_thread_event_finds_process` | event with `tid != pid` and a thread start time | resolves to the process's node, no new node (E15) |
| `test_pid_reuse_creates_new_node` | process exits; later a fork reuses its PID with a new start time | two nodes, the old one unchanged (E3) |
| `test_get_unknown_key_returns_none` | empty tree | `get` returns None |
| `test_smoke_replay_has_only_preexisting_orphans` | `recordings/smoke.ndjson` (skip if missing) | every orphan's first event is not a Fork from inside the recording; no exceptions |

### T3: `ancestors`, `descendants`, `chain`

**Files:** `edr/sentinel_edr/tree.py` (these three methods only), `edr/tests/test_tree_walk.py`
**Interface:** `ancestors(key) -> list[Node]` (nearest first), `descendants(key) -> list[Node]` (any order), `chain(key, max_len=16) -> list[str]` (root → process)
**Relies on:** E12, E19, T2

| Test | Given | Expected |
|---|---|---|
| `test_ancestors_nearest_first` | bash → node:claude → python3 | ancestors of python3: node:claude, bash |
| `test_ancestors_stop_at_orphan` | root has `parent=None` | list ends at the root, no error |
| `test_descendants_include_grandchildren` | a → b → c | descendants of a: b, c |
| `test_chain_root_to_process` | bash → node:claude → python3 | `["bash", "node:claude", "python3"]` |
| `test_chain_uses_identity_at_spawn` | parent was `env` when it forked, then exec'd `node` | chain shows `env` for that hop (E12) |
| `test_chain_truncated_to_near_end` | 20 levels | 16 entries, the last one is the process (E19) |
| `test_chain_matches_contract` | any chain | validates against `process_chain` in `contract/schemas/agent-event.schema.json` (jsonschema) |

### T4: `prune`

**Files:** `edr/sentinel_edr/tree.py` (`prune` only), `edr/tests/test_tree_prune.py`
**Interface:** `prune(now_ns: int, grace_ns: int = 60_000_000_000) -> int` (number removed)
**Relies on:** E16 (**draft**, review before Wed 18), T2

| Test | Given | Expected |
|---|---|---|
| `test_live_process_never_pruned` | live node, any `now_ns` | kept |
| `test_recently_exited_kept` | exited 10 s ago | kept |
| `test_old_exited_leaf_removed` | exited 61 s ago, no children | removed, `get` returns None |
| `test_exited_ancestor_of_live_process_kept` | parent exited 10 min ago, child alive | parent kept (E16) |
| `test_prune_leaves_no_dangling_children` | parent alive, exited child removed | child's key gone from parent's `children` |
| `test_pruned_pid_lookup_cleared` | exited process removed, later event with that PID | treated as unknown, new orphan (E13), not the old node |


---

## Recording automation (E24–E26)

How the pieces fit: `dev/vm/scenarios.sh batch FILE` (laptop, Marios only) → for each run: `tracee.sh record` with labels → `run-one.sh` runs the scenario in the VM as the right user → `tracee.sh stop` → at the end `vm.sh fetch`. AI scenarios talk to the fake endpoint (T11c) through real DNS.

**Rules for all three cards**
- Agents never run `vm.sh`, `tracee.sh`, `ssh`, `sudo` or anything in the VM. In-VM behaviour is checked by Marios with the card's **acceptance checklist**.
- R4 (E23): lists, allowed values, pacing and domains live in data files with a source comment per entry, not in code.
- Python is stdlib only (laptop tools included), 3.11, `tomllib` for TOML.
- **Documentation is part of done.** `dev/vm/SCENARIOS.md` must let Marios run everything from a fresh VM using only the document. Each card adds its own section; the reviewer checks the doc against the code.
- Paths chosen in these cards (part of what you approve): runner code in `edr/tools/`, scenarios and batches in `eval/edr/`, the shared AI domain list in `edr/config/ai_domains.toml`.

### T11a: recording runner

**Files:** `edr/tools/__init__.py`, `edr/tools/scenarios.py`, `edr/tests/test_scenarios_runner.py`, `eval/edr/scenarios/schema.toml` (allowed header values), `eval/edr/scenarios/run-one.sh` (in-VM wrapper), `eval/edr/batches/example.toml`, `dev/vm/scenarios.sh` (thin wrapper calling the Python module), `dev/vm/tracee.sh` (only: merge a `META_EXTRA` JSON object into the session file; without it, behaviour is unchanged), `dev/vm/SCENARIOS.md` (new: the whole process), `dev/vm/TRACEE.md` (point to SCENARIOS.md; manual sessions get `driver: human`).
**Relies on:** E7, E24, E25, E23 (R4)

**Interface**
```python
@dataclass(frozen=True)
class ScenarioMeta:            # parsed from the header comment block of a scenario script
    cls: str                   # benign | ai-no-agent | agent        (allowed values: schema.toml)
    family: str                # e.g. git, python, ci
    user: str                  # dev | agent
    net: str                   # restricted | open
    ai_agent: str              # none | agent-sim | claude | ...
    exfil: str                 # none | taint | canary
    duration_s: tuple[int, int]  # min, max; the runner kills the scenario at max + margin
    description: str

def parse_header(text: str, schema: dict) -> ScenarioMeta      # ValueError naming the bad/missing key
def load_batch(path) -> list[RunSpec]                           # TOML: [[run]] scenario = "...", seeds = [1, 2, 3]
def plan(runs, scenarios_root, recorded: set[str], new_id) -> list[Step]   # pure: no I/O, ids injected
def execute(steps, sh: Callable[[list[str]], int], dry_run: bool) -> Report
def find_scenario_root(events, run_id: str, uid: int) -> ProcKey | None  # the Exec whose argv holds run_id
```
CLI: `scenarios.sh batch FILE [--dry-run]`, `scenarios.sh list` (scenarios and their headers), `scenarios.sh verify NAME` (finds the scenario root in a fetched recording).
**Session file fields written by the runner:** `driver: "script"`, `class`, `family`, `scenario` (path), `user`, `net`, `ai_agent`, `exfil`, `seed`, `run_id`, `runner_commit`, `outcome` (`ok` / `failed` / `timeout`). Run names: `<family>-<script stem>-s<seed>`.

| Test | Given | Expected |
|---|---|---|
| `test_header_parsed_into_fields` | a script with a full header | `ScenarioMeta` with every field |
| `test_header_missing_key_names_the_key` | header without `user:` | `ValueError` mentioning `user` |
| `test_header_value_not_in_schema_rejected` | `class: maybe` | `ValueError` mentioning `class` |
| `test_batch_seeds_expand_to_one_run_each` | one `[[run]]` with `seeds = [1, 2, 3]` | three runs |
| `test_run_names_unique_and_accepted_by_tracee` | a batch with repeats | names unique, all match `^[a-zA-Z0-9_-]+$` (tracee.sh's rule) |
| `test_meta_labels_come_from_header` | one run | session fields equal the header's values, plus `seed`, `run_id`, `driver: script` |
| `test_network_restarts_only_between_groups` | 4 runs: open, restricted, open, restricted | runs reordered into 2 groups, exactly 1 restart between them |
| `test_scenario_command_carries_run_id_and_user` | an `agent` run | the in-VM command passes `--run-id <id>` and `--user agent` to `run-one.sh` |
| `test_failed_scenario_still_stops_and_marks_outcome` | fake `sh` returns 1 for the scenario | a stop step still runs; `outcome: failed`; the batch continues |
| `test_batch_resumes_by_skipping_recorded_names` | `recorded` holds one run's name | that run is not planned again |
| `test_dry_run_executes_nothing` | `dry_run=True` | fake `sh` never called; the plan is printed |
| `test_find_scenario_root_by_run_id` | factory events: two Execs, one with the run id in argv and the right uid | that Exec's `ProcKey` |

**Acceptance (Marios, in the VM):** `scenarios.sh batch eval/edr/batches/example.toml --dry-run` prints a sensible plan; the real run of 2 runs produces two recordings whose session files have the labels; `scenarios.sh verify <name>` finds the scenario root in both.

### T11b: scenario library and the first scenarios

**Files:** `eval/edr/scenarios/lib.sh` (seeded `pause`, `shuffle`, `pick`; `WORKDIR` handling; fake endpoint URLs read from `edr/config/ai_domains.toml` through a tiny helper), `eval/edr/scenarios/pacing.conf` (pause distributions, with sources), the scenario scripts below, `eval/edr/batches/night-1.toml`, `edr/tests/test_scenarios_library.py`, `dev/vm/post-install.sh` (only: a `--scenarios` flag that installs what scenarios need: `git`, `make`, `gcc`, `python3-pytest`, `nodejs`), `dev/vm/SCENARIOS.md` (section: writing a scenario).
**Relies on:** E24, E23 (R4), T11a (`parse_header`), T11c (for the `ai-no-agent` scripts)

**Scenarios (approve the list: what counts as normal dev work is your call)**

| Script | Class | What it does | Why |
|---|---|---|---|
| `benign/shell/explore-repo.sh` | benign | `ls`, `find`, `grep`, `sed`, `wc` over a sample tree | everyday shell |
| `benign/git/feature-branch.sh` | benign | local bare repo: clone, branch, commits, diff, merge | git process shapes |
| `benign/python/pytest-runs.sh` | benign | edit a file, run pytest, repeat a few times | common dev loop |
| `benign/python/watch-tests.sh` | benign | **tricky benign case:** edit → test → sleep in a tight loop | looks like an agent loop, no AI |
| `benign/build/make-c.sh` | benign | `make` a small C project, clean, rebuild | compiler process trees |
| `benign/node/npm-test.sh` | benign | `npm test` on a package with no dependencies (offline) | node trees |
| `benign/shebang/direct-scripts.sh` | benign | runs `#!/usr/bin/env python3`, `#!/bin/bash`, `#!/usr/bin/env node` scripts directly | **settles Q-9** |
| `benign/ci/bash-lc-pipeline.sh` | benign | **tricky benign case:** CI-style steps, each `bash -lc "..."` | same shape as an agent's tool calls |
| `ai-no-agent/python/one-shot-call.sh` | ai-no-agent | a Python script asks the fake OpenAI API once | the main source of false alarms |
| `ai-no-agent/curl/curl-call.sh` | ai-no-agent | `curl` to the fake Anthropic API | same |
| `ai-no-agent/python/chat-session.sh` | ai-no-agent | a chat script: several messages, human-like pauses (pacing.conf) | **tricky case:** repeated ask without act |
| `ai-no-agent/model/load-gguf.sh` | ai-no-agent | writes a fake GGUF file (magic bytes `GGUF`) and a script opens it | model-load signal |

| Test | Given | Expected |
|---|---|---|
| `test_every_scenario_has_valid_header` | every `*.sh` under `scenarios/benign`, `scenarios/ai-no-agent` | `parse_header` succeeds |
| `test_every_scenario_passes_bash_syntax_check` | every scenario | `bash -n` exits 0 |
| `test_benign_scenarios_never_name_ai_domains` | benign scripts | no AI domain from `ai_domains.toml`, no fake-endpoint variable |
| `test_ai_scenarios_take_endpoints_from_config` | ai-no-agent scripts | no URL or IP written in the script (R4) |
| `test_pause_reproducible_with_same_seed` | `lib.sh` `pause` with `PACE=dry` (prints instead of sleeping), same `SEED` twice | same sequence |
| `test_pause_stays_within_pacing_conf_bounds` | 1000 draws | all within the configured min and max |
| `test_benign_scenarios_run_offline_in_temp_workdir` | each benign scenario, `PACE=0`, `WORKDIR` and `HOME` in a temp dir | exit 0 (skipped if a needed tool is missing on the laptop) |
| `test_scenarios_use_no_absolute_paths_outside_allowlist` | every scenario | only paths under `$WORKDIR`, `$HOME` or the system binaries list |
| `test_night1_batch_references_existing_scenarios` | `night-1.toml` | every scenario path exists and parses |

**Acceptance (Marios, in the VM):** `post-install.sh --scenarios`; the `night-1` batch with `--dry-run`, then one benign and one ai-no-agent run for real; Q-9 answered from the `direct-scripts` recording.

### T11c: fake AI endpoint and DNS in the VM

**Files:** `edr/config/ai_domains.toml` (AI API domains → fake address; each entry with a source comment; shared later with enrollment, see Q-10), `edr/tools/fakeai.py` (server and config renderers), `edr/tools/fakeai_responses/` (canned bodies per API shape, plus `latency` settings), `edr/tests/test_fakeai.py`, `dev/vm/fakeai-setup.sh` (in the VM, run by Marios with sudo: installs `dnsmasq`, renders its config and a `systemd-resolved` drop-in, makes a self-signed certificate, installs a systemd unit that runs the server as a dedicated `fakeai` user with only `CAP_NET_BIND_SERVICE`), `dev/vm/SCENARIOS.md` (section: the fake endpoint).
**Relies on:** E26, E23 (R4), the contract's "raw content never travels" rule (the server never logs request bodies)

**Interface**
```python
def load_domains(path) -> dict[str, str]          # domain -> address, all inside 127.10.0.0/16
def render_dnsmasq(domains) -> str                # one "address=/<domain>/<ip>" line per domain, listen on 127.10.0.53
def render_resolved_dropin(domains) -> str        # route ONLY these domains to 127.10.0.53; other DNS untouched
def make_server(addr, port, responses_dir, rng, sleep, tls_context=None)   # rng and sleep injected for tests
```
Routes: `POST /v1/chat/completions` (OpenAI shape), `POST /v1/messages` (Anthropic shape), `POST /v1beta/models/<model>:generateContent` (Gemini shape) → canned body after a delay drawn from the configured distribution; anything else → `404 {"error": "..."}`. The log line has method, path, status and size only.

| Test | Given | Expected |
|---|---|---|
| `test_openai_shaped_reply` | POST to `/v1/chat/completions` (plain HTTP, random port) | 200, JSON with `choices[0].message.content` |
| `test_anthropic_shaped_reply` | POST to `/v1/messages` | 200, JSON with `content[0].text` |
| `test_gemini_shaped_reply` | POST to `/v1beta/models/x:generateContent` | 200, JSON with `candidates[0].content.parts[0].text` |
| `test_unknown_path_is_404_json` | GET `/nope` | 404, `{"error": ...}` |
| `test_latency_from_config_and_reproducible` | fake `sleep`, seeded `rng`, two servers with the same seed | same delays, all within the configured bounds |
| `test_request_body_never_logged` | POST a body containing a marker string | marker absent from all log output |
| `test_every_domain_maps_inside_127_10` | `ai_domains.toml` | every address in `127.10.0.0/16`; never a real IP |
| `test_every_domain_entry_has_a_source` | `ai_domains.toml` | each entry has a non-empty `source` |
| `test_dnsmasq_config_one_line_per_domain` | 3 domains | 3 `address=` lines, the listen address line, nothing else that resolves |
| `test_resolved_dropin_routes_only_ai_domains` | 3 domains | `Domains=` lists exactly those with `~`, and no `~.` catch-all |

**Acceptance (Marios, in the VM)**, which also checks an assumption that is **unverified** until then:
1. `sudo ./dev/vm/fakeai-setup.sh`, then `curl -k https://api.openai.com/v1/chat/completions -d '{}'` returns the canned reply. With `NET_RESTRICT=1` too.
2. Record 20 s around that `curl`. In the replay: a `Dns` answer `api.openai.com → 127.10.0.1` seen by `curl` (or by `systemd-resolved`: **which process sees it is the unverified part**), then a `Connect` from `curl` to `127.10.0.1:443`.
3. If the DNS answer is seen only by `systemd-resolved`, stop and report: netmap (T5) has to map per host, not per process, and that's a decision.
