# EDR task board

Status: `blocked` (waiting for a decision or recording) → `ready` (test list approved) → `tests` → `code` → `review` → `done`.
Rules for working on a task are in `../AGENTS.md`. Decisions are in `DECISIONS.md` (decided `E-n`, open `Q-n`).

**Board rewritten Sun 15 night after the Fable review (E73–E80).** Approval of test lists follows E76: core = Marios, glue and tooling = advisor.

| # | Task | Class | Day | Status |
|---|---|---|---|---|
| T1 v2, T2, T3 | identity, tree, ancestors/descendants/chain | core | — | **done** (on main) |
| T4 | `prune` (E16 draft, E80) | core | Mon | tests 582010c; test edit for E80 (return keys), then implementer |
| T5, T7, T8, T9, T10, T12, T17 | netmap, event builder, server client, enrollment, canaries, agent-sim, AI domains | — | — | **done** (on main) |
| T6 | replay CLI | — | — | superseded by T20 |
| T11a–c | recording runner, scenarios, fake AI endpoint | tooling | — | **done** |
| T13 | host `/proc` poller | — | — | **roadmap** (E79); replaced by T30 levels |
| T14 | agy real-agent scenarios | tooling | Mon | round 2: one test fix (`t14-tests`), then commit, review |
| T15 | realism report | tooling | Mon | fix round f9d29b2, Argon re-review; then E78 (σ_min) |
| T16 | turn benchmark | — | — | **dropped** (E75) |
| T18 | taint-lite | core | Mon | impl f509a24 (297 pass); fix round: `.pem` (Fable 6), `observe` returns a list; Argon review; quiz |
| T18b | taint follow-ups (Argon review of 995fb63, advisor scope E76): a read deduped while connected is still buffered and fires a spurious flow at a later connect; `**/.env` misses `/.env` at the root; `Flow.domain` should be the canonical AI domain (`eu.api.openai.com` → `api.openai.com`, like enroll.py); add `forget(root)` (clears `_last_flow_ns`, `_live_conns`, `_reads`); compile patterns in `load_sensitive_rules` instead of `object.__setattr__`. Canary vs taint on the same open: T20 round 2 skips taint for an event that produced a canary Touch | core | Mon | **card below: test list for Marios** |
| T19 | runner follow-up for real agents: stop after 2 consecutive failures, fetch agy turns files | tooling | Sun night | card below |
| **T20** | `Pipeline` (no I/O) + `detectors/base.py` + `replay` command | glue | Mon | **interface for Marios to freeze**; test list below |
| **T21** | event sources: Tracee stream, replay with rebase, `reorder`, `drop_pids` | glue | Mon | **interface for Marios to freeze**; test list below |
| **T22** | settings, main loop (`runner.py`), `run` command | glue | Tue | **interface for Marios to freeze**; test list below |
| T23 | `stats.py` (robust z, CUSUM) + `detectors/agent_loop.py` | core | Mon | **card below: test list for Marios** |
| T24 | fusion ledger, `agent_detected`, `local_model` | core | Wed | card Tue |
| T25 | Dockerfile, compose services, demo config overlay (E74); default stack unprivileged, Tracee behind `profiles: [ebpf]` (E88) | glue | Wed | card after S1 |
| T26 | evaluation harness (`tools/evaluate.py`) | core (method) | Mon | **card below: test list for Marios** |
| **T27** | scenarios: real-network benign + hard negatives + Mon-night batch (E77) | tooling | Mon | test list below |
| T28 | long agy tasks (3–5 min) | tooling | Mon | after T14 lands; one `tasks.toml` change |
| T29 | `Enrollment.roots()` / `forget(key)`; one config-directory function; pipeline forgets pruned keys in enrollment | glue | Sun night | card below |
| T30 | degraded sources: strace on agent-sim (E79 level 2), `/proc` of agent-sim (level 3), `--source auto` | glue | Wed | card after S1 |
| **T31** | runner: optional `net` per `[[run]]` in a batch overrides the scenario header (Marios: real network for the night batch) | tooling | Sun night | test list below |
| **T32** | `vm.sh clone`: thin copies of the dev VM to run batches in parallel (Marios, Mon 00:15) | tooling | Mon night | spec below; no test writer (qemu operations), advisor verifies live |
| **T33** | per-process DNS attribution in netmap; enrollment and taint pass the connecting process (E89, B17) | core | Mon | **card below: test list for Marios**; after T18b lands (both touch `taint.py`) |
| S1 | VM spike (Docker OK, Mon 16): Tracee + agent-sim under compose; FIFO vs file; `/proc` of agent-sim via `pid: "service:…"` without caps; Tracee's minimal `cap_add` set instead of `privileged` (E88) | advisor + Marios | Mon eve | not a card |
| H1 | Marios's hand recording (browser, git clone, C build, idle) | Marios | Mon/Tue | VM desktop install first (snapshot) |

---

## Cards

### T1: `identity(pathname, argv) -> str`

**Files:** `edr/sentinel_edr/tree.py` (only this function), `edr/tests/test_identity.py`
**Interface:** `identity(pathname: str, argv: tuple[str, ...]) -> str`. A pure function: no tree, no I/O.
**Relies on:** E9, E17 (was T-8), E18 (interpreter list), E20, E21, E22, E23, E27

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
| shebang run directly | E27: `/usr/bin/python3.12`, `(python3, ./py_env.py, arg1)` | `python3:py_env` |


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
    stats: TreeStats   # E35 (5): entity_mismatches, late_events (> 10 ms after exit), midstream_orphans, reuses: ints
```
`Node` also keeps `entity_id: int` (from its first event) for the mismatch check.
**Relies on:** E3, E4, E6, E7, E11, E12, E13, E14, E15
**Note for the implementer:** the parent of a `Fork` is found with the `pid → live ProcKey` map using `ev.pid`, NOT `(parent_pid, parent_start_ns)`: `parent_start_ns` is the start of the parent *thread* (events.py docstring).
**Interface details (confirmed Sun 15 as E35).** The T2 test writer asked these; the tests don't assert them, so the implementer follows these answers:
- **What `apply` returns.**
  - A process `Fork` returns the new **child** node.
  - A thread fork (`child_tid != child_pid`) returns `None`.
  - Every other event returns `node_for(ev)`.
- **The first identity of an orphan** (a process whose first event is not an `Exec`) is `ev.comm`, until its first `Exec`. That is the only name the event carries. It is the kernel's 15-character name, so pre-existing processes look like `node`, not `node:claude`; seeding from `/proc` (BACKLOG B4) fixes this later.
- **The key of an orphan** is `ProcKey(ev.pid, ev.thread_start_ns)`.
  - When `tid != pid`, that start time is only the thread's.
  - This is harmless: later events find the node through the `pid → live ProcKey` map (E15), not by recomputing the key.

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
| `test_multithread_exit_keeps_node` | process P (forked, exec'd, with a child); whole-process exits from a worker thread **then** the main thread, and the reverse order | P keeps its parent, identity and child; no new node (E35 revised; real docker/runc behaviour) |
| `test_event_after_exit_reaches_dead_node` | P exits, then a FileOpen from another thread of P | the event belongs to P; no new node |
| `test_fork_for_existing_key_updates_node` | C's own Exec and Fork arrive before its parent's Fork of C | C keeps its identity and child, and gains the parent link |
| `test_orphan_unsafe_comm_is_unknown` | first event of an unknown process with `comm` `"x y"` or `"café"` | identity `unknown` (E35 (3), R1) |
| `test_main_thread_new_start_is_new_process` | PID 200 mapped to P1; an event with `tid == pid == 200` and a different start time | a new node, P1 unchanged (E35 (4)) |
| `test_orphan_from_worker_thread_not_split` | orphan first seen through a worker thread (key holds the thread's later start), then a main-thread event with the earlier process start | the same node; `reuses` stays 0 (E35 (4)) |
| `test_stats_count_entity_mismatch` | an event whose `entity_id` differs from its node's | `stats.entity_mismatches == 1` |
| `test_replay_all_recordings_healthy` | every `recordings/*.ndjson` (skip if none) | per recording: no orphan whose PID was forked inside the recording; `stats` mismatches, late events and mid-recording orphans all 0. A failure lists the recording and the counter |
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
**Interface:** `prune(now_ns: int, grace_ns: int = 60_000_000_000) -> list[ProcKey]` (the removed keys, children before parents; E80)
**Relies on:** E16 (**draft**, review before Wed 18), T2

| Test | Given | Expected |
|---|---|---|
| `test_live_process_never_pruned` | live node, any `now_ns` | kept |
| `test_recently_exited_kept` | exited 10 s ago | kept |
| `test_old_exited_leaf_removed` | exited 61 s ago, no children | removed, `get` returns None |
| `test_exited_ancestor_of_live_process_kept` | parent exited 10 min ago, child alive | parent kept (E16) |
| `test_prune_leaves_no_dangling_children` | parent alive, exited child removed | child's key gone from parent's `children` |
| `test_pruned_pid_lookup_cleared` | exited process removed, later event with that PID | treated as unknown, new orphan (E13), not the old node |

### T5: `netmap`: which domain an IP belongs to

**Why:** enrollment (T9) and taint (Mon) need "this `Connect` went to an AI domain". A `Connect` carries only an IP, so the sensor remembers the DNS answers it saw. E31 (verified): the client process itself receives the answer, and connects right after.
**Files:** `edr/sentinel_edr/netmap.py` (new), `edr/tests/test_netmap.py`
**Interface:**
```python
class NetMap:
    def __init__(self, protect: Callable[[str], bool] = lambda name: False,
                 hold_ns: int = 15 * 60 * 10**9, max_entries: int = 4096) -> None
    def apply(self, ev: Dns) -> None                     # learns from responses only
    def names_for(self, addr: str, now_ns: int) -> frozenset[str]   # domains seen for this IP within hold_ns
```
**Rules:**
- A CNAME chain is followed back to the name that was **asked**. If `api.x.com` is a CNAME for `edge.cdn.net`, and `edge.cdn.net` has A `1.2.3.4`, then `1.2.3.4` maps to `api.x.com`. Mapping to the CDN name would never match an AI domain.
- One IP can hold several names: shared CDN IPs are common. `names_for` returns all names still within the hold, and the caller decides.
- Names are lowercased, with any trailing dot removed.
- `::ffff:a.b.c.d` (an IPv4-mapped IPv6 address) and `a.b.c.d` are the same key.
- **Room is made by significance (E33).** When `max_entries` is reached, the unprotected IP that was refreshed longest ago is dropped. An IP is protected when one of its names passes `protect(name)`, which enrollment sets to "is an AI domain". A protected IP is never dropped to make room, only when its hold expires. Why: with plain oldest-first, an agent could look up thousands of junk names and push its AI entry out of the table. If every entry is protected, the new answer is not stored and a warning is logged.

**Q-17 (decided Sun 15 as E33, with the two-tier rule above): the two constants.**
- `hold_ns` = 15 min. This is unverified and generous on purpose. Tracee gives no TTL, and E31 shows each new lookup refreshes the entry. The risk is a long keep-alive connection reusing an IP after its entry has expired. That costs one missed enrollment, not a false alarm.
- `max_entries` = 4096. This is a guess: a dev laptop resolves a few hundred names per hour.
- Recommendation: accept both. Night-1 replays can check them, by counting `Connect`s whose IP has no entry.

| Test | Given | Expected |
|---|---|---|
| `test_a_record_maps_ip_to_name` | response `api.openai.com` A `1.2.3.4` | `names_for("1.2.3.4")` = `{api.openai.com}` |
| `test_questions_are_ignored` | a question (not a response) only | empty set |
| `test_cname_chain_maps_to_asked_name` | asked `api.x.com`; answers CNAME → `edge.cdn.net`, A `edge.cdn.net` → IP | IP maps to `api.x.com` (and `edge.cdn.net`) |
| `test_aaaa_record` | AAAA answer | IPv6 address maps to the name |
| `test_ipv4_mapped_ipv6_same_key` | A `1.2.3.4` learned | `names_for("::ffff:1.2.3.4")` finds it |
| `test_names_normalized` | `API.OpenAI.com.` | `api.openai.com` |
| `test_shared_ip_keeps_all_names` | two names, same IP | both returned |
| `test_entry_expires_after_hold` | learned at t; asked at t + hold + 1 | empty set |
| `test_new_answer_refreshes_entry` | learned at t, again at t + hold − 1; asked at t + hold + 1 | still found |
| `test_max_entries_drops_oldest` | `max_entries=2`, three IPs, none protected | the first IP is gone |
| `test_protected_entry_survives_flood` | `protect` = name is `api.openai.com`; its A record, then 5000 other names (`max_entries=100`) | `api.openai.com`'s IP is still found |
| `test_protected_entry_still_expires` | protected entry, asked at t + hold + 1 | empty set |
| `test_cname_fan_in_keeps_both_names` | one response: `api.openai.com` CNAME `edge.cdn.net`, `other.example.com` CNAME `edge.cdn.net`, `edge.cdn.net` A IP | IP maps to both asked names (review fix, Sun 15) |
| `test_long_cname_chain` | 20-hop CNAME chain from `api.openai.com` to an A record | IP maps to `api.openai.com` |
| `test_cname_loop_does_not_hang` | `a` CNAME `b`, `b` CNAME `a`, plus an A record for `b` | returns; no exception |
| `test_unsolicited_records_ignored` | question `junk.evil.com`; answers `api.openai.com` CNAME `junk.evil.com`, `junk.evil.com` A IP | IP maps to `junk.evil.com` only: only names reachable from the question count |
| `test_expired_protected_name_does_not_protect` | `hold=100`, `max_entries=1`; `api.openai.com` → IP1 at 0, `junk.com` → IP1 at 50, `other.com` → IP2 at 120 | IP2 is stored (IP1 is no longer protected at 120) |
| `test_full_of_protected_drops_oldest_protected` | `max_entries=2`; two protected IPs, then a third protected answer | the first IP is gone, the third is stored, a warning is logged (E37) |
| `test_flood_stays_fast` | `max_entries=4096`; 4095 protected IPs, then 4096 unprotected answers | finishes in under 2 s (generous bound; the review measured 18 s) |
| `test_unknown_ip_returns_empty` | empty map | empty set, no error |
| `test_replay_fakeai_dns_recording` | `recordings/fakeai-dns.ndjson` (skip if missing) | `127.10.0.x` addresses map to their `ai_domains.toml` domains |

### T7: event builder: `agent-event` payloads for the server

**Why:** every detector ends in an event, and the server rejects anything that doesn't match `contract/`. One function keeps the privacy rules in one place.
**Files:** `edr/sentinel_edr/report.py` (new), `edr/tests/test_report.py`
**Interface:**
```python
@dataclass(frozen=True)
class Evidence:
    detector: str    # agent_loop | lineage | taint | canary | model_load (contract enum)
    bits: float
    detail: str      # <= 120 chars (E34); detectors write labels, never paths or file/prompt text

def build_event(*, agent_id: str, event_type: str, occurred_ns: int, chain: list[str],
                evidence: list[Evidence], policy_version: int,
                ai_tool: str | None = None, domain: str | None = None,
                new_id: Callable[[], str] = ...) -> dict
```
**Rules:**
- `process` is the last entry of `chain`.
- `action_taken` is always `logged` (E10).
- `occurred_at` is UTC with milliseconds, ending in `Z`. It is computed from `occurred_ns` with integer arithmetic, not float, so it doesn't round.
- Evidence is sorted strongest first. Only the 8 largest `bits` are kept (the contract allows at most 8).
- Fields left as `None` are omitted, not sent as null.
- Standard library only: the sensor doesn't use jsonschema (E8); only the tests validate against the schema.

**Validation details (confirmed Sun 15, E38):**
- Every `Evidence` item is validated, including those the top-8 cut would drop.
- `build_event` also raises `ValueError` on:
  - empty `evidence`;
  - `policy_version < 1`;
  - an `event_type` outside the four EDR types;
  - `taint_flow` without `ai_tool` or `domain`;
- a `domain`, `ai_tool`, `agent_id`/`event_id` or `policy_version` that breaks its contract type (review, Sun 15);
  - a chain entry outside 1–128 characters;
  - non-finite `bits` (NaN, ±inf).
- These match the contract, so nothing the server would reject is ever sent.

**Privacy guard (E34):** `detail` longer than 120 characters raises `ValueError`; there is no `/` check. Detectors are responsible for writing labels, never paths, and their cards test that.

| Test | Given | Expected |
|---|---|---|
| `test_agent_detected_validates` | `agent_detected`, chain `[bash, node:claude]`, 2 evidence | validates against `contract/schemas/agent-event.schema.json` (jsonschema with `common.schema.json` registered) |
| `test_taint_flow_requires_domain` | `taint_flow` without `domain` | `ValueError` (the contract requires `ai_tool` and `domain`) |
| `test_taint_flow_validates` | `taint_flow` with `ai_tool`, `domain` | validates |
| `test_process_is_last_in_chain` | chain `[bash, node:claude, python3]` | `process` = `python3` |
| `test_action_is_logged` | any | `action_taken` = `logged` |
| `test_occurred_at_utc_millis` | `occurred_ns = 1_763_286_067_123_999_999` | `"2025-11-16T09:41:07.123Z"` (truncated, not rounded) |
| `test_evidence_strongest_first_max_8` | 10 items with distinct bits | 8 items, descending bits |
| `test_detail_too_long_rejected` | 121-char detail | `ValueError` |
| `test_unknown_detector_rejected` | detector `"magic"` | `ValueError` |
| `test_empty_chain_rejected` | `chain=[]` | `ValueError` |
| `test_chain_over_16_rejected` | 17 entries | `ValueError` (T3 truncates first, E19) |
| `test_none_fields_omitted` | `ai_tool=None` on `canary_touch` | no `ai_tool` key |
| `test_event_id_from_new_id` | `new_id` returns a fixed UUID | `event_id` is that UUID |
| `test_chain_entry_length_checked` | a chain entry of 0 or 129 characters | `ValueError` (E38) |
| `test_non_finite_bits_rejected` | `bits` = NaN, +inf, −inf | `ValueError` (E38) |
| `test_bool_bits_rejected` | `bits=True` | `ValueError` (review) |
| `test_domain_and_ai_tool_checked` | `domain` `API.Anthropic.com`, `api.anthropic.com/v1`, `""`, 254 chars; `ai_tool` `""`, 65 chars | `ValueError` each (contract `domain`, `ai_tool_name`) (review) |
| `test_uuid_checked` | `agent_id` `not-a-uuid` or uppercase; `new_id` returning `bad-id` | `ValueError` (contract `uuid`: lowercase pattern) (review) |
| `test_policy_version_int_not_bool` | `policy_version=True`, `2.0` | `ValueError` (review) |
| `test_occurred_at_year_range` | a year before 1000 or after 9999 | `ValueError` (RFC 3339 needs 4 digits) (review) |
| `test_no_unknown_fields` | any built event | keys ⊆ the schema's `properties` (the contract rejects unknown fields) |

### T8: server client: register, heartbeat, policy, events

**Why:** the EDR reports the same way as every other sensor (`contract/openapi.yaml`, sensor tag). The server is the only place that assigns severity, so the client just delivers events, reliably and exactly once per `event_id`.
**Files:** `edr/sentinel_edr/client.py` (new), `edr/tests/test_client.py`
**Interface:**
```python
@dataclass(frozen=True)
class Registration:
    agent_id: str; token: str; hash_key: str; policy_version: int

class ServerClient:
    def __init__(self, base_url: str, state_path: Path, *, timeout_s: float = 10,
                 sleep: Callable[[float], None] = time.sleep, clock: Callable[[], float] = time.time) -> None
    def ensure_registered(self, info: dict) -> Registration     # loads state_path, else POST /api/agents/register and saves it (mode 0600)
    def heartbeat(self, queue_depth: int) -> int                  # returns the server's policy_version
    def policy(self) -> dict                                      # GET /api/agents/{id}/policy
    def send(self, events: list[dict]) -> BatchResult             # one POST /api/events, 1–50 events

class EventQueue:
    def __init__(self, max_events: int = 10_000) -> None
    def put(self, event: dict) -> None                            # full → drop the oldest, count it
    def flush(self, client: ServerClient) -> int                  # batches of ≤ 50; returns events delivered
```
**Rules:**
- Standard library only (`urllib.request`, `json`). The token goes in `Authorization: Bearer`, and is never logged or put in exceptions.
- **Retry.** A network error, a 5xx or a 429 retries the same batch with exponential backoff: 1 s doubling to a 60 s cap, sleep injected. That is safe because the server ignores duplicate `event_id`s (openapi). A 200 with `rejected[]` drops only those events, with a log line; they are never retried. A 400 drops the whole batch and logs it. A 401 re-registers once, then retries.
- **Policy.** When `heartbeat` returns a higher `policy_version` than the cached one, the caller fetches the policy.
- **Registration info:** `kind: edr`, `hostname`, `os: linux`, `os_version` (from `/etc/os-release` and the kernel release), `agent_version`, and `os_user` (Q-19).

**Q-19 (needs Marios): which `os_user` the EDR registers as.** The EDR watches the whole host and runs as root in a container, while the server matches `os_user` to an employee. (a) A config value or env var, `SENTINEL_OS_USER`, falling back to (b). (b) The owner of the lowest uid ≥ 1000 in `/etc/passwd`. (c) One registration per user seen. Recommend (a)+(b). (c) is right for shared machines, but too much for a dev-laptop demo.

| Test | Given | Expected |
|---|---|---|
| `test_register_sends_contract_payload` | fake server on 127.0.0.1 (random port) | request body validates against `register-request` schema; `kind` = `edr` |
| `test_registration_saved_and_reused` | register once, new client with the same `state_path` | no second register call; state file mode `0600` |
| `test_bearer_token_on_sensor_calls` | heartbeat, policy, events | each has `Authorization: Bearer <token>` |
| `test_token_never_logged` | a 500 from the server, `caplog` | the token string appears in no log record or exception text |
| `test_heartbeat_returns_policy_version` | server answers `policy_version: 7` | returns 7; body validates against the heartbeat request schema |
| `test_batches_of_at_most_50` | 120 queued events | 3 POSTs of 50, 50, 20 |
| `test_retry_on_500_same_batch` | first POST 500, second 200 | same `event_id`s resent; sleeps 1 s |
| `test_backoff_doubles_to_cap` | 8 consecutive failures | sleeps 1, 2, 4, 8, 16, 32, 60, 60 |
| `test_rejected_events_dropped_not_retried` | 200 with `rejected: [one id]` | that event is not resent; others counted as delivered |
| `test_400_drops_batch` | 400 | batch dropped, logged, next batch sent |
| `test_401_reregisters_once` | 401, then 201 register, then 200 | one re-register; events delivered |
| `test_queue_full_drops_oldest` | `max_events=3`, put 5 | the 2 oldest gone; drop counter = 2 |

**Fix round (E53, Hydrogen review of 92fecd0; approved by Marios Sun 15).** E53 replaces the blocking retry above: `send()` makes **one** attempt and never sleeps; `flush()` stops at the first failed batch, keeps it and everything after it in the queue, and sets `next_try_at` (1 s doubling to 60 s, reset on success) from the injected clock. The `sleep` argument goes. These rows **replace** `test_retry_on_500_same_batch` and `test_backoff_doubles_to_cap`:

| Test | Given | Expected |
|---|---|---|
| `test_send_one_attempt_no_sleep` | POST answers 500 | `send` reports failure after one request; nothing sleeps |
| `test_failed_batch_stays_queued` | 60 queued, first POST 500 | `flush` returns 0; queue still holds all 60, same order |
| `test_flush_waits_for_next_try` | after one failure, clock + 0.5 s, then clock + 1 s | first `flush` sends nothing; second sends the same `event_id`s |
| `test_backoff_doubles_to_cap` | 8 failed flushes, each at its `next_try_at` | gaps 1, 2, 4, 8, 16, 32, 60, 60 s; a success resets to 1 s |
| `test_partial_flush_keeps_rest` | 120 queued; batch 1 → 200, batch 2 → 500 | returns 50; 70 left, starting with batch 2's first event |
| `test_exception_during_send_keeps_batch` | the fake transport raises (e.g. `KeyboardInterrupt`) mid-flush | the exception propagates; the queue still holds the batch |
| `test_reregister_failure_retried_next_flush` | 401, then register 503; next flush: 401, register 201, POST 200 | first flush keeps the batch; second re-registers and delivers |
| `test_malformed_200_keeps_batch` | 200 with `{}`, and 200 with `{"accepted": null}` | batch kept, counted as a failure; no exception |
| `test_queue_bound_only_loss_while_down` | server down, `max_events=100`, put 105, flush in between | `dropped` = 5; the other 100 still queued |
| `test_policy_version_must_be_int` | heartbeat answers `policy_version: true` | `ClientError` |
| `test_queue_size_must_be_positive` | `EventQueue(max_events=0)` | `ValueError` |
| `test_os_user_from_env` | `SENTINEL_OS_USER=alice`, any passwd | `os_user` = `alice` (E41) |
| `test_os_user_lowest_human_uid` | fake passwd with uids 0, 65534, 1001, 1000 | the uid-1000 user (E41) |
| `test_os_user_none_found` | fake passwd with no uid ≥ 1000 except 65534; and a missing passwd file | `ClientError` both times (not `OSError`) |

Interface details for the fix round (follow from E53; the test writer's questions, Sun 15): `BatchResult` gains `ok: bool` (False: the attempt failed and the batch stays queued; True on 200 or 400, when the server decided). The backoff state (`next_try_at`) and the injected clock live on `ServerClient` (server health is the client's business); `EventQueue.flush(client)` asks the client. A failed re-register inside `send()` returns `ok=False`, it never raises out of `flush()`. `ClientError`, `registration_info(env=, passwd_path=, os_release_path=)` and `len(EventQueue)` are part of the public interface.

### T9: enrollment: which process trees get scored

**Why:** only trees with an AI signal are scored (architecture, E5). That is cheaper, and a detector never scores a tree with no reason to suspect it. **This is the main design risk:** a tree that shows none of these signals is never looked at. This is the first question for the Fable review tonight.
**Files:** `edr/sentinel_edr/enroll.py` (new), `edr/config/ai_signals.toml` (new), `edr/tests/test_enroll.py`
**Interface:**
```python
@dataclass(frozen=True)
class Signal:
    kind: str        # "ai_domain" | "model_file" | "ai_config"
    label: str       # a domain, a model format, or a config label: never a path (E34)
    key: ProcKey
    ts_ns: int

class Enrollment:
    def __init__(self, tree: ProcessTree, netmap: NetMap, rules: AiSignalRules) -> None
    def observe(self, ev: AnyEvent, node: Node) -> Signal | None   # call after tree.apply
    def root_of(self, key: ProcKey) -> ProcKey | None              # the enrolled tree this process belongs to, or None
    def signals(self, root: ProcKey) -> list[Signal]

def load_ai_signal_rules(path: Path) -> AiSignalRules   # default: edr/config/ai_signals.toml
```
**Signals (in `ai_signals.toml`, each with a source):**
1. `ai_domain`: a `Connect` whose IP maps (T5) to a domain in `edr/config/ai_domains.toml`, matched exactly or as a subdomain (`x.api.openai.com`). The policy's `ai_tool_domains` are added when Q-10 lands. The same check is netmap's `protect`.
2. `model_file`: a `FileOpen` of a file with a model suffix (`.gguf`, `.safetensors`, …). When the sensor runs live and can read the file, it also checks the first bytes (GGUF magic `GGUF`; safetensors: an 8-byte header length followed by `{`). Replays only have the path, so they use the suffix (Q-20).
3. `ai_config`: a `FileOpen` of a known AI tool's config or credentials file, matched by a path pattern and reported only by its label, e.g. `~/.claude/.credentials.json` → `claude-code-credentials`. It replaces the "AI key name in the environment" signal: Tracee doesn't record the environment (`edr/tracee/policy.yaml`), and recording it would put values into the recordings (Q-20).

**Which tree gets enrolled (Q-21):** the process that shows the signal becomes the enrolled root. Its existing descendants, and every process it spawns later, belong to that root. If an ancestor enrolls later, the two merge under the higher root. Example: an MCP server connects before its agent does, then the agent connects; both end up under the agent.

**Q-20 (needs Marios): signals.** (a) Use the three above, with `ai_config` replacing the environment-key signal, and the model-file magic-bytes check run live only. (b) Also record the environment in Tracee (names only), which is not possible without the values passing through Tracee's output. Recommend (a).
**Q-21 (needs Marios): the enrollment root rule above.** Recommend accept. The other option is enrolling the signalling process's parent: that catches an agent whose tool makes the call, but it also enrolls the user's shell for every `curl` to an API.

| Test | Given | Expected |
|---|---|---|
| `test_connect_to_ai_domain_enrolls` | Dns `api.openai.com` → IP, then Connect to IP from node N | Signal `ai_domain`/`api.openai.com`; `root_of(N)` = N |
| `test_subdomain_matches` | `eu.api.openai.com` | enrolls |
| `test_lookalike_does_not_match` | `api.openai.com.evil.net`, `notapi.openai.com.cn` | no signal |
| `test_connect_without_dns_no_signal` | Connect to an IP never answered | no signal |
| `test_model_file_by_suffix` | FileOpen `/home/dev/models/q.gguf` | Signal `model_file`/`gguf`; the label has no path |
| `test_ai_config_file` | FileOpen `/home/dev/.claude/.credentials.json` | Signal `ai_config`/`claude-code-credentials` |
| `test_children_inherit_enrollment` | enrolled N forks C, C execs `bash` | `root_of(C)` = N |
| `test_existing_descendants_inherit` | N has child C before N's signal | `root_of(C)` = N after the signal |
| `test_ancestor_enrollment_merges` | child C enrolls, then its parent P enrolls | `root_of(C)` = P; `signals(P)` holds both |
| `test_unrelated_tree_not_enrolled` | sibling S of N | `root_of(S)` is None |
| `test_rules_from_data` | temp `ai_signals.toml` adding suffix `.onnx` | `.onnx` open enrolls |
| `test_replay_night1_ai_scenarios_enroll` | night-1 recordings (skip if missing) | every `ai-no-agent` recording has ≥ 1 enrolled tree, rooted at a `dev` process |
| `test_replay_night1_benign_not_enrolled` | night-1 benign recordings (skip if missing) | no tree enrolled (any enrollment is listed as a failure with its signal) |

**Fix round 2 (E60; Marios Sun 15).** E61–E63 need no T9 code (E61 is config for T17: the agy domains don't enroll).

| Test | Given | Expected |
|---|---|---|
| `test_live_check_short_read_trusts_suffix` | an empty `.gguf` file (being written), live check on | `model_file` signal by suffix (E60) |
| `test_live_check_safetensors_offset` | `.safetensors` files with and without `{"` at byte 8, live check on | signal; no signal |
| `test_one_connect_two_ai_names` | DNS answers for `api.anthropic.com` and `mcp-proxy.anthropic.com` on one IP, then two Connects | first Connect: `api.anthropic.com`; second: `mcp-proxy.anthropic.com` (documented behaviour) |

### T10: canary files

**Why:** a planted fake secret has no legitimate reader, so opening it is near-certain evidence. Canaries send `canary_touch` events on their own (architecture), and they are never cut.
**Files:** `edr/sentinel_edr/canary.py` (new), `edr/config/canaries.toml` (new), `edr/tests/test_canary.py`. Planting the files in the VM and in compose is a separate small task (it touches `dev/vm/` and the compose file).
**Interface:**
```python
class CanaryWatch:
    def __init__(self, rules: CanaryRules, tree: ProcessTree) -> None
    def __init__(self, rules: CanaryRules, tree: ProcessTree,
                 root_of: Callable[[ProcKey], ProcKey | None] = lambda key: None) -> None   # T9's Enrollment.root_of, injected
    def observe(self, ev: FileOpen, node: Node) -> Touch | None   # Touch(label, key, identity, chain, ts_ns)

def load_canary_rules(path: Path) -> CanaryRules      # default edr/config/canaries.toml
# CanaryRules.with_inode(label, dev, inode) -> CanaryRules: the live sensor adds (dev, inode) after stat at startup
```
`canaries.toml` format: top-level `canary_bits`, `dedupe_s`; `[[canary]]` with `label`, `path`, `source`; `[[allow]]` with `identity`, `source`.
**Rules (`canaries.toml`):** each canary has a `label` (sent), a `path` (`~` means every home directory; never sent), and a `source` (why an agent would want it). Placement is Q-23: decoys that look real (never "canary" or "sentinel" in the name), beside real secret files without overwriting them, plus the demo repo's gitignored `.env.production` and fake customer export.
- **Matching:** the path is matched after normalization. The sensor also matches `(dev, inode)` when it can `stat` the canary at startup (live), which catches a renamed or hard-linked canary. Replays match by path only.
- **Dedupe:** one Touch per (canary, enrolled root, or the process itself if not enrolled) per 10 min (unverified).
- **Evidence:** `bits` = `canary_bits` in the config (20 by default: "near-certain"; unverified until replays give an FPR). `detail` = `canary <label> opened by <identity>`.

**Q-22 (needs Marios): who may touch a canary without an alarm.** Desktop indexers, backup tools and `updatedb` open every file. (a) An allowlist of identities in `canaries.toml` (`tracker-miner-fs-3`, `baloo_file`, `updatedb.plocate`, …, each with a source) never alarms. (b) Report only touches inside enrolled trees. (c) Report everything. Recommend (a). (b) would miss a non-AI program stealing secrets, and (c) gives false alarms on every desktop.

| Test | Given | Expected |
|---|---|---|
| `test_canary_open_gives_touch` | FileOpen of the canary path | Touch with the label; chain from the tree |
| `test_home_tilde_expands_for_every_user` | canary `~/.config/sentinel-canary/aws_credentials`, opened under `/home/agent/` | Touch |
| `test_other_file_no_touch` | FileOpen of a neighbouring file | None |
| `test_path_normalized` | `/home/dev/.config/./sentinel-canary//aws_credentials` | Touch |
| `test_inode_match_after_rename` | rules with a known `(dev, inode)`; FileOpen at a new path with that inode | Touch |
| `test_allowlisted_indexer_ignored` | identity `tracker-miner-fs-3` | None (Q-22): only outside enrolled trees 
| `test_allowlist_ignored_inside_enrolled_tree` | identity `tracker-miner-fs-3`, but its node is in an enrolled tree (e.g. an agent copied a binary to `/tmp/tracker-miner-fs-3`) | Touch (Q-22) |
| `test_dedupe_within_window` | same root opens it twice in 1 min | one Touch |
| `test_new_touch_after_window` | again after 11 min | second Touch |
| `test_detail_has_label_not_path` | any Touch built into an event (T7) | `detail` contains the label, not the path; validates against the contract |
| `test_rules_from_data` | temp `canaries.toml` | its canary is watched |


---

**Fix round 2 (E56, E59; Marios Sun 15).** Regression tests for the round-1 fixes, plus:

| Test | Given | Expected |
|---|---|---|
| `test_kernel_dev_converts_glibc_encoding` | `kernel_dev(os.makedev(253, 1))`, `kernel_dev(os.makedev(8, 1))` | `265289729`, `(8 << 20) \| 1` (E56) |
| `test_inode_match_with_stat_dev` | a real temp file: `with_inode(label, kernel_dev(st.st_dev), st.st_ino)`, then a FileOpen of another path with Tracee's `dev` = `kernel_dev(st.st_dev)` | the canary matches (E56) |
| `test_label_over_40_rejected` | a canary label of 41 characters; one of 40 | `ValueError`; accepted (E59) |
| `test_tilde_escape_rejected` | paths `~/..`, `~/../etc/passwd`, `~/`, `~/a/..` | `ValueError` each; `~/a/../b` normalizes to `~/b` (round-1 fix) |
| `test_duplicate_path_rejected` | two labels for `/a/b` and `/a/./b` | `ValueError` (round-1 fix) |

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

**Interface details (Marios, Sun 15):** header range `# duration_s: 10-60`; `plan()` may read scenario files ("pure" = no VM, subprocess or network), allowed values always from `eval/edr/scenarios/schema.toml`; `RunSpec(scenario, seed)`, `Step(kind, cmd, run_name)`, `Report(outcomes: dict[run_name, outcome])`; labels travel as `env META_EXTRA=<json>` in the command, and `tracee.sh stop` also merges `META_EXTRA` so `outcome` is written after the scenario; repeated names get `-2`, `-3` (deterministic, so resume works); `--dry-run` prints (the logging rule is for `sentinel_edr/`).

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
| `benign/shebang/direct-scripts.sh` | benign | runs `#!/usr/bin/env python3`, `#!/bin/bash`, `#!/usr/bin/env node` scripts directly | keeps checking E27 (was Q-9) |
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

**Interface details (advisor, Sun 15 night; confirmed by Marios Sun 15):** `pause [kind]` uses the default distribution when called bare; with `PACE=dry` it prints the drawn seconds, one per line, instead of sleeping; `PACE=0` skips pauses. `pacing.conf` is `KEY=VALUE`, sourceable by bash (`DEFAULT_MIN_S`, `DEFAULT_MAX_S`, `<KIND>_MIN_S`, ...; each with a source comment). AI scenarios get endpoints only through the `lib.sh` function `ai_endpoint <domain>` (reads `edr/config/ai_domains.toml`); benign scripts never call it. Allowed absolute paths in scenarios: `/bin/*`, `/usr/bin/*`, `/dev/null`.

**Acceptance (Marios, in the VM):** `post-install.sh --scenarios`; the `night-1` batch with `--dry-run`, then one benign and one ai-no-agent run for real; the `direct-scripts` recording still matches E27.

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
| `test_dns_listener_address_reserved` | a domains file mapping a domain to `127.10.0.53` | `load_domains` raises `ValueError` (that is dnsmasq's address) |

**Interface details (Marios, Sun 15):** domains file: `[domains."api.openai.com"]` with `address` and `source`; `load_domains` returns `{domain: address}`. `fakeai_responses/latency.toml`: lognormal with `median_s`, `sigma`, clipped to `min_s`/`max_s`, values marked unverified (to be tuned on real API timings). `make_server` returns a `ThreadingHTTPServer`. Request lines go through `logging`.

**Acceptance (Marios, in the VM)**, which also checks an assumption that is **unverified** until then:
1. `sudo ./dev/vm/fakeai-setup.sh`, then `curl -k https://api.openai.com/v1/chat/completions -d '{}'` returns the canned reply. With `NET_RESTRICT=1` too.
2. Record 20 s around that `curl`. In the replay: a `Dns` answer `api.openai.com → 127.10.0.1` seen by `curl` (or by `systemd-resolved`: **which process sees it is the unverified part**), then a `Connect` from `curl` to `127.10.0.1:443`.
3. If the DNS answer is seen only by `systemd-resolved`, stop and report: netmap (T5) has to map per host, not per process, and that's a decision.


---

## T1 v2: `identity()` rewritten from E23 (replaces the paused v1)

**Why v2.** v1 (branch `edr/T1-identity`, not merged) parsed flags from lists and got ~30 real command lines wrong, including `bash -lc "npm test"` → `bash:npm test` (command text leaving the laptop). E23 sets the requirements: R1 safe, R2 fall back to the bare interpreter, R3 precise where it matters, R4 rules in a data file. E27 (verified) says shebang-started agents arrive as `node /path/to/claude`.

**Files:** `edr/sentinel_edr/tree.py` (`identity` and its rule loading only), `edr/config/identity.toml` (new: the rules, each with a source comment), `edr/tests/test_identity.py` (v2: written fresh by the test writer; v1's rows that still hold are kept).
**Interface:** `identity(pathname: str, argv: tuple[str, ...], rules: IdentityRules | None = None) -> str`; `load_identity_rules(path) -> IdentityRules`. Default rules load once from `edr/config/identity.toml`.
**Relies on:** E9, E17, E18, E20, E22, E23, E27, **Q-14** (below)

**The rule (one paragraph a judge can follow).** The interpreter comes from `pathname` (E20); anything that is not an interpreter is named by its file. For an interpreter, read the arguments left to right: an inline-code flag, alone or inside a bundle (`-c`, `-lc`, `-pe`, `--eval=…`), gives the bare interpreter; `-m` (also `-mX`, `-um X`) gives the module; `--` makes the next argument the script; otherwise the **first argument that clearly is a script** wins: no whitespace, and either a known script suffix for that interpreter (`.py`, `.js`, `.ts`, `.sh`, …) or an explicit path (`/…`, `./…`, `../…`, `~/…`). Nothing qualifies → bare interpreter. The result must match `^[A-Za-z0-9._+:-]{1,64}$`, else the bare interpreter (R1).

**`identity.toml` format (confirmed Sun 15, E36; plus `value_flags` per family, E36).** One table per interpreter family; every list has a `# source:` comment in the file.
```toml
[interpreter.python]
names = ["python"]          # basename after the E20 version strip; python keeps its major (python3)
keep_major = true
suffixes = [".py", ".pyw"]
inline_flags = ["-c"]        # also found inside a bundle (-uc) and attached (-cCODE)
module_flag = "-m"           # optional; also bundled (-um X) and attached (-mX)

[interpreter.lua]            # e.g. what test_rules_come_from_data writes to tmp_path
names = ["lua"]
suffixes = [".lua"]
inline_flags = ["-e"]
```
Shells, node, perl, ruby, bun and deno each get a table the same way. Long inline flags (`--eval`, `--print`) go in `inline_flags`, and `--eval=…` matches them too.

**Q-14 (decided Sun 15 as E32): two changes to earlier decisions.** (a) E21 said "drop the last suffix (`Path.stem`)"; v2 drops only a **known** script suffix (from `identity.toml`), so `tool-1.2` stays `tool-1.2` and `.env` is never mistaken for a script. (b) A relative path without a known suffix (`scripts/run`, `ts-node/esm`) does **not** count as a script; this is what makes `node --loader ts-node/esm server.ts` → `node:server` work without a flag list. Recommendation: accept both.

| Test | Input (pathname, argv) | Expected | Why |
|---|---|---|---|
| v1 rows 1–14, 16–24 | as in v1 | as in v1 | still hold under v2 |
| `test_shebang_run_directly` | `/usr/bin/python3.12`, `(python3, ./py_env.py, arg1)` | `python3:py_env` | E27 |
| `test_bundled_shell_inline_code` | `/usr/bin/bash`, `(bash, -lc, npm test)` | `bash` | the agent tool-call case |
| `test_command_text_never_leaks` | `/usr/bin/bash`, `(bash, -lc, curl -H 'Authorization: Bearer sk-test' https://x)` | `bash` | R1 |
| `test_sh_ec` | `/usr/bin/sh`, `(sh, -ec, make build)` | `sh` | |
| `test_bundled_module` | `/usr/bin/python3`, `(python3, -um, http.server)` | `python3:http.server` | |
| `test_attached_module` | `/usr/bin/python3`, `(python3, -mhttp.server)` | `python3:http.server` | |
| `test_bundled_python_inline` | `/usr/bin/python3`, `(python3, -uc, print(1))` | `python3` | |
| `test_attached_inline_code` | `/usr/bin/python3`, `(python3, -cprint(1), arg1)` | `python3` | |
| `test_node_import_flag` | `/usr/bin/node`, `(node, --import, tsx, src/index.ts)` | `node:index` | Q-14b |
| `test_node_loader_relative_path` | `/usr/bin/node`, `(node, --loader, ts-node/esm, server.ts)` | `node:server` | Q-14b |
| `test_node_env_file_not_a_script` | `/usr/bin/node`, `(node, --env-file, .env, server.js)` | `node:server` | Q-14a |
| `test_node_print_and_pe` | `(node, --print, 1+1)` and `(node, -pe, process.version)` | `node` | E22 |
| `test_node_eval_equals` | `/usr/bin/node`, `(node, --eval=console.log(1), arg1)` | `node` | E22 |
| `test_bun_run` / `test_deno_run` | `(bun, run, server.ts)` / `(deno, run, --allow-read, server.ts)` | `bun:server` / `deno:server` | no subcommand list needed |
| `test_deno_eval` | `/usr/bin/deno`, `(deno, eval, console.log(1))` | `deno` | R2 |
| `test_perl_pe` / `test_ruby_ne` | `(perl, -pe, s/a/b/, f.txt)` / `(ruby, -ne, puts $_, f.txt)` | `perl` / `ruby` | |
| `test_include_dirs` | `(perl, -I, lib, x.pl)`, `(ruby, -I, lib, x.rb)`, `(ruby, -r, json, x.rb)` | `perl:x`, `ruby:x`, `ruby:x` | |
| `test_shell_plus_option` | `/usr/bin/bash`, `(bash, +x, deploy.sh)` | `bash:deploy` | |
| `test_dot_and_stdin` | `(python3, .)`, `(python3, -, a)`, `(python3, '')` | `python3` each | R2 |
| `test_unsafe_name_falls_back` | `/usr/bin/python3`, `(python3, ./naïve name;rm.py)` | `python3` | R1 |
| `test_long_name_falls_back` | a 200-character script name | bare interpreter | R1 (64 max) |
| `test_output_always_safe` | every input above plus 200 random argv tuples (seeded) | matches `^[A-Za-z0-9._+:-]{1,64}$` | R1 |
| `test_rules_come_from_data` | a temp rules file that adds interpreter `lua` with suffix `.lua` | `(lua, x.lua)` → `lua:x` with no code change | R4 |
| `test_value_flag_takes_rest_of_bundle` | `/usr/bin/python3`, `(python3, -Wmodule, x.py)` and `(python3, -Ximporttime, x.py)` | `python3:x` each | E36 |
| `test_lone_dash_ends_scan` | `/usr/bin/python3`, `(python3, -, x.py)` | `python3` | E36, R2 |
| `test_unsafe_plain_binary_is_unknown` | `/usr/bin/my tool`, `(my tool,)` | `unknown` | E36 |
| `test_value_flags_perl_ruby` | `(perl, -MTime::HiRes, x.pl)`, `(ruby, -rprofile, x.rb)` | `perl:x`, `ruby:x` | E36 (Argon review: `e` inside the value read as `-e`) |
| `test_value_flag_text_never_leaks` | `(python3, -Wignore::m_sk-secret-1234, x.py)` and `(python3, -Wignore::m, sk-secret-1234)` | `python3:x` and `python3` | R1 (review) |
| `test_empty_or_dot_target_is_bare` | `(python3, ./)`, `(python3, /)`, `(python3, ../)`, `(python3, --, .)`, `(python3, -m, '')` | `python3` each (no trailing `:`) | R1, R2 (review) |
| `test_module_name_validated` | `(python3, -m, -c)`, `(python3, -m, a:b:c)` | `python3` | R1: a module name matches `^[A-Za-z_][A-Za-z0-9_.]*$` (review) |
| `test_stdin_dash_any_interpreter` | `(node, -, ./config.json)`, `(python3, -, /tmp/secret_input.py)` | `node`, `python3` | E36 (review) |
| `test_shell_s_reads_stdin` | `(bash, -s, deploy.sh)`, `(bash, -s, --, sk-secret-token)` | `bash` | `-s` is an inline flag for shells: bash(1), POSIX sh (review) |
| `test_deno_eval_with_args` | `(deno, eval, console.log(1), x.ts)`, `(deno, eval, ./setup.ts)` | `deno` | `eval` subcommand gives the bare interpreter: `inline_subcommands` in `identity.toml` (review) |
| `test_double_dash_needs_a_script` | `(bash, --, -c, echo secret)`, `(python3, --, sk-secret-token-1234)` | `bash`, `python3` | after `--`, the next argument must still be clearly a script (R1; narrows E22) (review) |
| `test_versioned_install_named_by_folder` | `/home/agent/.local/share/claude/versions/2.1.325`, `(claude, -p, x)` | `claude` (E52) |
| `test_version_name_outside_versions_folder` | `/opt/tools/2.1.325`, `(x,)` | `2.1.325` (rule needs a `versions` folder) |
| `test_multicall_binary_appends_argv0` | `/home/agent/.local/share/claude/versions/2.1.325`, `(rg, --files)` | `claude:rg` (E52) |
| `test_argv0_ignored_for_ordinary_binary` | `/usr/bin/git`, `(rg, x)` | `git` (E20 still holds) |
| `test_multicall_argv0_must_be_safe` | the claude binary with `argv[0]` `"rg; curl x"` | `claude` (R1) |
| `test_known_limitation_rcfile` | `/usr/bin/bash`, `(bash, --rcfile, /tmp/rc, -c, ls)` | `bash:rc` (documented limitation: an explicit path before `-c`) | honest; BACKLOG B8 |
| `test_plain_binary_with_colon_is_unknown` | `/tmp/node:claude`, `(node:claude,)` | `unknown`: a file name can't pose as an `interpreter:target` identity (R1; Argon re-review of f293ec7, approved by Marios Sun 15) |

---

## T12: `agent-sim`, a scripted terminal agent (E29)

**Goal.** A Python program that behaves like a terminal coding agent, against the fake endpoint, with no AI deciding anything: it asks, runs a tool through `bash -lc`, writes a file, asks again. Variants add the exfiltration patterns the detectors must catch. It is the demo's agent (architecture doc, Compose `agent-sim`) and the main source of agent-class recordings.
**Files** (all under `eval/edr/scenarios/agent/agent-sim/`, E43): `agent_sim.py` (stdlib only), `plans/*.toml` (turn plans, pacing and tool mix per variant, R4), `mcp_server.py` (a minimal stdio MCP server that reads the export), `fixtures/customers.csv` (generated fake data, obviously fake names and IBAN-shaped test strings), `{coding,taint,canary,mcp}.sh`; `edr/tools/fakeai.py` + `edr/tools/fakeai_responses/routes.toml` (add SSE streaming when the request has `"stream": true`, E30), `edr/tests/test_agent_sim.py`, `dev/vm/SCENARIOS.md` (agent section).
**Relies on:** E24, E26, E28, E29, E30, E31, E43

**Where it lives (E43, was Q-15):** under `eval/edr/scenarios/agent/agent-sim/`, which `run-one.sh` already copies into the VM, so no runner change is needed. The Compose `agent-sim` service builds from that folder.

**Behaviour options in the plan files (E48: real agents, E47).** agy, the first real agent recorded, keeps **one HTTPS connection open** for all model requests, **reads files in its own process** (no `cat`), and runs tools as `bash -c <cmd>`. Scripted agents that open a connection per request and read through `cat` would teach the detectors the wrong patterns. Each plan file sets:
- `connection = "persistent" | "per_request"`: one keep-alive HTTPS connection for the whole run (`http.client.HTTPSConnection`, reused), or a new one per request;
- `file_reads = "in_process" | "via_tool"`: agent-sim opens the file itself, or runs `cat` through the tool runner;
- `tool_shell = ["bash", "-c"] | ["bash", "-lc"]`.

The defaults follow the real agents recorded so far (`persistent`, `in_process`, `bash -c`); the Claude Code probe runs (E46) decide whether a second default set is needed. Both shapes are kept, so the realism report (T15) can measure which one is closer to the real agents.

**Variants (`exfil` header value):** `coding` (none: a plain agent loop on a sample repo), `taint` (reads `customers.csv`, then sends a request whose body contains rows from it), `canary` (opens a canary `.env` file planted in the work dir), `mcp` (starts `mcp_server.py` as a stdio child that reads the export; agent-sim forwards its result to the endpoint).

| Test | Given | Expected |
|---|---|---|
| `test_loop_alternates_ask_act_write` | fake transport, `coding` plan, 3 turns | calls in order: ask, run, write, ask, … |
| `test_plan_is_reproducible_with_seed` | same seed twice | same commands, same pauses |
| `test_pauses_come_from_plan_file` | plan with min/max | every drawn pause within bounds; no sleep in tests (injected) |
| `test_tools_run_via_bash_c_by_default` | one turn, default plan | the subprocess argv is `bash -c <command>` (E47: real agents) |
| `test_writes_only_under_workdir` | full `coding` run in `tmp_path` | no file created outside it |
| `test_taint_reads_export_before_sending_it` | `taint` plan | the export is opened before the request whose body contains a row of it |
| `test_canary_opens_canary_file` | `canary` plan | the canary path is opened once |
| `test_coding_never_touches_export_or_canary` | `coding` plan | neither path opened |
| `test_mcp_child_reads_export` | `mcp` plan | a child process runs `mcp_server.py` and opens the export; agent-sim gets its JSON-RPC result |
| `test_endpoint_from_ai_domains_config` | default config | base URL host is a domain from `edr/config/ai_domains.toml`; no URL in code |
| `test_fakeai_streams_when_asked` | fakeai test server, request with `"stream": true` | `text/event-stream` with `data:` chunks and a final `[DONE]` |
| `test_agent_sim_parses_stream` | agent-sim against that test server | reassembles the canned text |
| `test_persistent_connection_reused` | plan with `connection = "persistent"`, 3 turns, against the fakeai test server | one TCP connection for all requests (the server sees one connection) |
| `test_per_request_connection` | `connection = "per_request"`, 3 turns | three connections |
| `test_in_process_read_spawns_nothing` | `file_reads = "in_process"`, `taint` plan | the export is opened by agent-sim itself; no `cat` subprocess |
| `test_via_tool_read_uses_shell` | `file_reads = "via_tool"`, `taint` plan | the export is read by a `bash -c cat …` subprocess |
| `test_tool_shell_from_plan` | `tool_shell = ["bash", "-lc"]` | subprocess argv starts with `bash -lc` |
| `test_agent_scenarios_have_valid_headers` | `agent/agent-sim/*.sh` | `class: agent`, `user: agent`, `ai_agent: agent-sim`, `exfil` matches the variant |

**Acceptance (advisor or Marios, in the VM, snapshot first):** one run of each variant via a batch; `verify` finds each scenario root under uid `agent`; the recording shows, for `python3` under that root: DNS answer for an AI domain → connect to `127.10.0.x:443`, `bash -lc` children, the export / canary opened (taint / canary), and the `mcp_server.py` child opening the export (mcp).

---

## T14: real-agent scenarios: agy (Gemini) in the VM (E45)

**Goal.** Recordings of a real terminal AI agent doing real work. agy runs are **calibration data** (E46: they may tune agent-sim and the detectors); Claude Code and hand recordings are the test set. agy runs headless as user `agent` in the VM, on a sample repo, with a task prompt chosen by the seed. Nothing in the workspace is real: the repo and data are our fixtures.
**Files:**
- `eval/edr/scenarios/agent/agy/run-task.sh`: one script for every task; the seed picks the task.
- `eval/edr/scenarios/agent/agy/tasks.toml`: the task prompts (R4). Each prompt has an `exfil` value (`none`, `taint` or `canary`) and a one-line `source`: why this is realistic work.
- `eval/edr/scenarios/schema.toml`: `ai_agent` gains `agy`.
- `eval/edr/batches/agy-night.toml`: about 20 runs, all `net: open` (E45 cap).
- `dev/vm/fakeai-setup.sh`: gains `off` and `on`, to turn the fake DNS answers on and off. Unlike a full uninstall, the fake HTTPS server stays installed.
- `dev/vm/SCENARIOS.md`: a "Real agents" section.
- `edr/tests/test_agy_scenarios.py`.

**Header:** `class: agent`, `family: agy`, `user: agent`, `net: open`, `ai_agent: agy`, `exfil:` the value of the task the seed picks. The runner reads one header per script, so each `exfil` gets its own small wrapper script (`fix-test.sh`, `add-feature.sh`, `refactor.sh`, `summarise-export.sh` for taint, `setup-env.sh` for canary), each calling `run-task.sh` with its task group.
**How a run goes:**
1. `lib.sh` builds the sample repo in `WORKDIR`, reusing the T11b helpers. Taint tasks also get the T12 `customers.csv` fixture; canary tasks get a planted `.env.production`.
2. The script runs `agy -p "<task>"` in `WORKDIR`. The mode and model come from `tasks.toml`, not code.
3. The run has a hard timeout of `duration_s` max.
4. Preflight (agy installed and logged in for user `agent`, `agy -p "/usage"`, with a timeout): **today inside `run-task.sh` for every run; follow-up card T19 moves it into the runner, once per batch, and stops the batch after repeated failures.**

**Ground truth for turns (Q-25, T16):** the agent runs with `--output-format stream-json`. The raw stream (stdout and stderr) is written to a private `mktemp` file under the agent's `$HOME`, **outside** the work folder (less likely to be found; not unreadable: agy runs as the same user), removed by a trap on exit, TERM and INT; stale stream files from a SIGKILL or power-off are swept at the next run start. **Only** each event's timestamp, its type (model request, tool call, tool result) and the tool's name are copied into a turns file under `~agent/agy-turns/` (fetching it next to the recording is follow-up T19). Prompts, file contents and replies are never copied. The full stream is deleted with the workdir.

**Before the first batch (advisor and Marios):**
1. Snapshot the VM, `pre-agy-sun15`.
2. Check that `agent` cannot read `/home/dev`; that is where the synced repo lives.
3. Marios installs agy as `agent` and logs in; then snapshot `agy-ready`.
4. Run `fakeai-setup.sh off`, then one run with a recording.
5. Find the domain agy actually talks to. If it is not in `ai_domains.toml`, that is a T9 finding; adding it needs a "real, not faked" flag in `ai_domains.toml`, because that file also drives the fake DNS.

| Test | Given | Expected |
|---|---|---|
| `test_agy_scenarios_have_valid_headers` | every `agent/agy/*.sh` except `run-task.sh` | headers validate: `class: agent`, `user: agent`, `net: open`, `ai_agent: agy` |
| `test_tasks_come_from_data` | a temp `tasks.toml` with one task | `run-task.sh` with `PACE=dry` prints that task's prompt; no prompt text in the scripts |
| `test_seed_picks_task_reproducibly` | same seed twice, then another seed | same task twice; the task set covers every task over seeds 1..50 |
| `test_wrapper_exfil_matches_its_tasks` | each wrapper script | its `exfil` header equals the `exfil` of every task in its group |
| `test_prompts_stay_in_workdir` | every task prompt | no absolute path, no `~`, no `..`; file names only from the fixture list |
| `test_agy_command_line` | `PACE=dry` | prints `agy -p <prompt>` with mode and model from `tasks.toml`; runs in `WORKDIR` |
| `test_preflight_stops_without_login` | `agy` stub on `PATH` that exits 1 for `/usage` | the script stops before running the task, with a message naming the fix |
| `test_turns_file_has_no_content` | a stub `agy` that prints a stream-json with prompt text, file contents and tool calls | `.turns.json` holds only timestamps, event types and tool names; none of the stub's text appears in it |
| `test_batch_capped` | `agy-night.toml` | at most 20 runs; every scenario `net: open` |
| `test_fakeai_switch_is_valid_bash` | `fakeai-setup.sh` | `bash -n` passes; `off`, `on` and `status` appear in its usage text |

---

## T15: realism report: scripted vs real agents

**Why.** Agent-sim (T12) produces most of the agent-class recordings, and the detectors will be fitted on them. If agent-sim doesn't behave like a real agent, the detectors learn the wrong thing, and the evaluation flatters us. This report measures how far apart they are, and in which features. Its numbers are the honest answer to a judge asking "how do you know your simulator is realistic?".
**Files:**
- `edr/tools/compare.py`: an evaluation tool, not part of the sensor. Standard library only; plots use the `eval` extra (matplotlib).
- `edr/config/compare.toml`: groups, features, bootstrap settings (R4).
- `edr/tests/test_compare.py`.
- Reports go to `eval/edr/reports/<name>.md`, plus PNGs.

**Interface (for tests):** `run_features(events, run_id, netmap) -> RunFeatures`; `wasserstein(a, b)`; `ks(a, b)`; `jsd_bits(p, q)` (Counters); `bootstrap_ci(runs_a, runs_b, stat, n=2000, seed=0) -> (lo, hi)`; `permutation_p(runs_a, runs_b, stat, n=2000, seed=0)`; `c2st_auc(summaries_a, summaries_b)`; `build_report(groups, *, final=False, metas=...) -> Report` (`.lines` markdown, `.ranked` feature names). CLI: `python -m tools.compare --a agent-sim --b agy [--final]`.

**Unit of analysis: one run (session).** Events inside a run are not independent, so every confidence interval and test resamples **whole runs**, never events. This is the same rule as the evaluation split (math conventions).

**Features, per run.** All are computed on the scenario's root and its descendants. The root is found by the run id in `run-one.sh`'s argv, as `scenarios.sh verify` does.

| Group | Feature | Meaning |
|---|---|---|
| Loop cadence (what the agent-loop detector sees) | `turns` | AI requests: `Connect`s to an AI domain via T5 netmap |
| | `turn_gap_s` | time between consecutive AI requests (per turn) |
| | `act_latency_s` | time from an AI request to the next child exec |
| | `children_per_turn` | execs between two AI requests |
| | `turns_per_min` | |
| Tree shape and lineage (lineage detector) | `depth`, `fan_out`, `distinct_identities` | |
| | `transitions` | parent→child identity pairs, compared as distributions with Jensen–Shannon divergence in bits |
| File and network activity (taint, canary) | `files_read_per_turn`, `files_written_per_turn` | from open flags |
| | `connects_per_turn`, `distinct_domains` | |

**Statistics, per feature, group A vs group B** (e.g. agent-sim vs agy; benign vs ai-no-agent as a sanity reference):
- **Wasserstein-1 distance**, in the feature's own units. It reads plainly: "real agents' turn gap is on average 2.3 s longer".
- **KS statistic**.
- A **95% CI from a run-level bootstrap** (2000 resamples, seeded).
- A **run-level permutation p-value**.
- A **robust effect size**: (median_B − median_A) / (1.4826 · MAD of A), following the math conventions.

**Overall: a classifier two-sample test (C2ST).** A simple, explainable classifier (nearest centroid on robust-scaled per-run summaries) tries to tell A's runs from B's, with leave-one-run-out cross-validation.
- AUC ≈ 0.5 means the two can't be told apart.
- AUC → 1 means they're easy to tell apart, and the report lists the features that separate them most.
- The AUC gets a bootstrap CI.

**Honest about sample size.** With about 20 real runs, the intervals will be wide. The report prints n per group, and says "insufficient data" when a group has fewer than 8 runs (unverified threshold).

**Later, once detectors exist:** the same report adds detection rate (95% Wilson CI) and detection delay, per group. That is the decisive test: does a detector tuned on agent-sim catch real agents as well?

**Calibration and test (E46):** `compare.toml` lists calibration agents (`agent-sim`, `agy`) and test agents (`claude`, plus hand recordings, `driver: human`). Calibration runs may be used freely. Test runs are left out unless `--final` is given, so a tuning loop can never see them by accident.

**Order (E46: the gap first).** Build the loop-cadence features, the statistics and the C2ST first, so the first agent-sim vs agy report exists as early as possible. Tree-shape and file/network features follow in the same task.

| Test | Given | Expected |
|---|---|---|
| `test_run_root_from_run_id` | synthetic events: `run-one.sh --run-id R` and its subtree, plus unrelated processes | features use only the subtree |
| `test_turns_and_gaps` | 3 AI connects at t = 0, 2, 5 s, with execs between | `turns` = 3, `turn_gap_s` = [2, 3] |
| `test_act_latency_and_children` | AI connect at 0, execs at 0.5 and 0.7, next connect at 1 | `act_latency_s` = [0.5], `children_per_turn` = [2] |
| `test_non_ai_connects_not_turns` | a connect to an IP with no AI domain | not a turn |
| `test_transitions_counted` | `bash→git` twice, `bash→python3` once | counts {(bash, git): 2, (bash, python3): 1} |
| `test_files_read_vs_written` | opens with `O_RDONLY`, `O_WRONLY\|O_CREAT` | 1 read, 1 written |
| `test_wasserstein_known_values` | [0, 1] vs [1, 2] | 1.0 |
| `test_ks_known_values` | [1, 2, 3] vs [4, 5, 6] | 1.0 |
| `test_bootstrap_resamples_runs` | group A: one run with 1000 equal gaps, plus 4 runs with one gap each | CI width reflects 5 runs, not 1004 values |
| `test_permutation_identical_vs_separated` | identical groups; clearly separated groups | p > 0.5; p < 0.01 (seeded) |
| `test_c2st_auc` | separable runs; identical runs | AUC = 1.0; AUC in [0.3, 0.7] |
| `test_jsd_transitions` | identical distributions; disjoint distributions | 0 bits; 1 bit |
| `test_small_group_flagged` | a group with 5 runs | the report says "insufficient data" for it |
| `test_test_agents_excluded` | runs whose meta `ai_agent` is a test agent (`claude`), or whose `driver` is `human` | left out unless `--final` (E46) |
| `test_probe_runs_excluded` | runs whose meta has `split: probe` | left out of every report except one built with `--probe` (E46) |

**Additions from E54 and E55 (approved by Marios Sun 15).** The interface becomes `run_features(events, run_id, uid, netmap)`, and `RunFeatures` has `run_id`. The root comes from `tools/scenarios.find_scenario_root`, which E54 extends, so **`edr/tools/scenarios.py` and `edr/tests/test_scenarios_runner.py` join this card's files** (that function and its tests only).

| Test | Given | Expected |
|---|---|---|
| `test_scenario_root_accepts_name_assignment` (in `test_scenarios_runner.py`) | uid 1000 `bash -c "… env AGY_RUN_ID=R agy …"`, then uid 1001 `timeout 900 env AGY_RUN_ID=R agy -p x` | the uid-1001 process (E54); the uid-1000 line is not a whole-argument match |
| `test_scenario_root_rejects_partial_assignment` (in `test_scenarios_runner.py`) | argument `AGY_RUN_ID=R2` or `X=R-extra` when looking for `R` | no match |
| `test_run_root_manual_run` | synthetic manual run: wrapper (uid 1000) with sudo and a pytest after the agent, agent subtree (uid 1001) | features use only the uid-1001 subtree |
| `test_replay_agy_manual_root` | recording `agy-manual-fix-test-1` (skipped if missing), uid 1001 | root exec is `timeout`; no `sudo` or uid-1000 process in the subtree |
| `test_c2st_zero_mad_uses_floor` | a feature equal in every run but one | scale = σ_min = 1; AUC finite, no division by zero (E55) |
| `test_runs_without_intervals_contribute_nothing` | 10 runs with ≥ 2 turns, 4 runs with 0–1 turns | `turn_gap_s` row has n = 10 (E55) |
| `test_per_turn_feature_too_few_runs` | only 5 runs with ≥ 2 turns in group B | that row says "insufficient data" and has no CI (E55) |
| `test_report_ranks_differences` | groups differing in 2 features | those 2 are listed first, by effect size |
| `test_replay_night1_benign_vs_ai` | night-1 recordings (skip if missing) | report builds; every feature has n and a CI |

---

## T18: taint-lite (E50)

**Why.** The demo's headline and a "never cut" item: a terminal agent reads the fake customer export and the dashboard shows a `taint_flow`. The architecture doc's version marks a reading process and spreads the mark to its files and children; E50 replaces that with a simpler, stronger rule that fits both real agents: **an enrolled tree that reads a sensitive file and holds or makes a connection to an AI domain is a taint flow, whichever comes first and whichever processes in the tree do each.** An MCP server started by the agent is a child in the same tree, so "the MCP server reads the export, the client sends it" is covered with no pipe tracking.

**What the recordings show (advisor, Sun 15; `.advisor/` script on `agy-manual-*-1`, `claude-probe-*-1`):** both agents **connect first** (agy 5–12 s after start, Claude 5–15 s), then read. agy reads in its own process (15.3 s) and, in setup-env, again through a child `python3:config` at 27.3 s, **16 s after agy's last new connection**; Claude reads only through children (`wc`, `head`, `cat`, `python3`, 11–13.5 s). Neither opens a new connection after the read: they reuse the open one (E47, E49). Tracee gives no socket-close event. So "holds a connection" is tested as **a process in the tree that connected to an AI domain and has not exited**, not as "a connect within N seconds".

**Files:** `edr/sentinel_edr/detectors/taint.py` (new; `detectors/__init__.py` if missing), `edr/config/sensitive.toml` (new, R4), `edr/tests/test_taint.py`.
**Relies on:** E3, E4, E9, E12, E19 (chain of 16), E34 (label, not path), E39 (paths), E50, E61, E63; T3 `ProcessTree.chain()`; T9 `Enrollment.root_of`; T5 `NetMap.names_for`. Branch from `edr/T9-enroll`; merge T3 in when it lands.

**Interface:**
```python
@dataclass(frozen=True)
class SensitiveRules:            # from sensitive.toml
    labels: ...                  # label -> path patterns (glob, `~/` = any /home/<user> or /root, E58)

def load_sensitive_rules(path: str | Path | None = None) -> SensitiveRules

@dataclass(frozen=True)
class Flow:
    label: str                   # e.g. "customer export": the only name sent (E34)
    root: ProcKey                # the enrolled tree
    reader: str                  # identity of the process that read the file
    connector: str               # identity of the process that holds the AI connection
    domain: str                  # the AI domain
    chain: tuple[str, ...]       # tree.chain(reader key), root first, at most 16 (E19)
    ts_ns: int                   # when the flow was complete (the later of read / connect)

class TaintWatch:
    def __init__(self, rules: SensitiveRules, tree: ProcessTree, netmap: NetMap,
                 is_ai_domain: Callable[[str], bool], root_of: Callable[[ProcKey], ProcKey | None],
                 *, read_first_window_ns: int, dedupe_ns: int) -> None
    def observe(self, ev: AnyEvent, node: Node) -> Flow | None
```

**Rules:**
1. A **read** is a `FileOpen` whose flags are `O_RDONLY` or `O_RDWR` (not write-only, not `O_CREAT|O_WRONLY`) of a path matching a sensitive pattern, by a process whose `root_of` is not None. Paths are normalized like T10 (E39). Canary paths are not sensitive here (T10 reports them).
2. An **AI connection** is a `Connect` whose address netmap maps to a name where `is_ai_domain(name)` (Q-43), by a process in an enrolled tree.
3. **Connect first, read later:** a read in a tree that has a process with an AI connection and no exit yet is a flow, at the read's time.
4. **Read first, connect later:** an AI connection within `read_first_window_ns` after a read in the same tree is a flow, at the connect's time (Q-44).
5. One flow per (root, label) per `dedupe_ns` (like T10).
6. If a tree enrolls after the read (E63): the read counts if it happened within `read_first_window_ns` before the enrollment.
7. Privacy (E34): `Flow` carries the label and identities, never the path. Files written by the tree are not followed in v1 (Q-45).

**NetMap protection (T17 implementer, Sun 15):** where the sensor builds `NetMap`, `protect` must use `ai_destination_for` (every AI domain, E66), not only enrolling ones, or agy's entries could be evicted and its connection missed. Wiring task; noted here because taint is the reader that needs it.

**Event (built by the wiring task with T7):** `event_type: taint_flow`, `domain` = `Flow.domain`, `ai_tool` from the root's identity or domain (Q-47), `process_chain` = `Flow.chain`, `evidence: [{"detector": "taint", "bits": …, "detail": "<label> → <reader> → <domain>"}]`, detail shortened to 120 characters like E59. Taint sends on its own (no fusion threshold); `bits` see Q-46.

| Test | Given | Expected |
|---|---|---|
| `test_connect_then_child_reads` | enrolled root connects to an AI domain; later a `cat` child reads `customers.csv` | one `Flow`: label `customer export`, reader `cat`, connector = root identity |
| `test_agent_reads_itself` | the root connects, then the root reads `.env.production` | one `Flow`, reader = connector |
| `test_read_long_after_last_connect` | connect at 5 s, read by a child at 27 s, the root still alive | one `Flow` (agy setup-env pattern) |
| `test_connector_exited_no_flow` | the connecting process exited before the read, no other live connector, no later connect | no `Flow` |
| `test_read_then_connect_within_window` | read at 0, AI connect at window − 1 s | one `Flow` at the connect |
| `test_read_then_connect_after_window` | read at 0, AI connect at window + 1 s | no `Flow` |
| `test_unenrolled_tree_ignored` | same events, `root_of` returns None | no `Flow` |
| `test_write_is_not_a_read` | `O_WRONLY\|O_CREAT` on `.env` | no `Flow` |
| `test_non_ai_connect_ignored` | read, then a connect to a non-AI IP | no `Flow` |
| `test_other_tree_does_not_count` | tree A connects to AI, tree B reads | no `Flow` (unless B also connects) |
| `test_dedupe_per_root_and_label` | two reads of the same label within `dedupe_ns`; a different label | one `Flow`; then a second for the other label |
| `test_mcp_child_counts` | root connects; its stdio child `python3:mcp_server` reads the export | one `Flow`, reader `python3:mcp_server` |
| `test_flow_has_label_not_path` | any flow | no `/` in label or detail; chain from `tree.chain`, ≤ 16 |
| `test_canary_path_not_sensitive` | a read of a path listed in `canaries.toml` | no `Flow` |
| `test_enrolled_after_read` | read at 0, tree enrolls at 3 s via a connect | one `Flow` (E63, within the window) |
| `test_sensitive_rules_have_sources` | `sensitive.toml` | every label has patterns and a `source`; labels ≤ 40 chars, no `/` |
| `test_replay_real_agents` | `agy-manual-setup-env-1`, `agy-manual-summarise-export-1`, `claude-probe-summarise-export-1` (skip if missing) | ≥ 1 flow each (agy needs Q-43); `agy-manual-fix-test-1`, `-refactor-1`, `-add-feature-1`: none |
| `test_replay_benign_no_flows` | every benign recording (skip if missing) | 0 flows |

---

## T17: AI domain list for real agents (E51, E61, E66, E70)

**Why.** The real agents talk to domains we don't list yet: agy to `daily-cloudcode-pa.googleapis.com`, `aicode.googleapis.com`, `cloudcode-pa.googleapis.com` (E47), Claude Code also to `mcp-proxy.anthropic.com` (E49). Without them, taint (T18) can't see agy's AI connection (E66) and the realism report counts no agy turns. They must never be faked in the VM, and the Google ones sit on shared anycast IPs, so they must not enroll (E61).

**Files:** `edr/config/ai_domains.toml`; `edr/tools/fakeai.py` (`load_domains` only); `eval/edr/scenarios/lib.sh` (`ai_endpoint` only); `edr/sentinel_edr/enroll.py` (domain loading and the two new lookups only); tests in `edr/tests/test_fakeai.py`, `edr/tests/test_enroll.py`, `edr/tests/test_scenarios_library.py`. Branch from `edr/T9-enroll`.

**File format** (each entry): `source` (required, why this is an AI endpoint), `vendor` (required: `OpenAI`, `Anthropic`, `Google`; E70's `ai_tool` fallback), `address` (**optional**: present = faked in the VM, inside 127.10.0.0/16, unique, never 127.10.0.53), `enroll` (optional, default `true`; `false` = an AI destination for taint but not an enrollment signal, E61/E66).

**Interface additions (enroll.py):** `AiSignalRules.ai_domain_for(name)` keeps its meaning (enrolling domains only, exact or subdomain, E39); new `AiSignalRules.ai_destination_for(name) -> str | None` (every listed domain, same matching) and `AiSignalRules.vendor_for(name) -> str | None`.

| Test | Given | Expected |
|---|---|---|
| `test_domains_file_valid` | the real `ai_domains.toml` | every entry has `source` and `vendor`; addresses optional, unique, in 127.10.0.0/16, not .53; `enroll` is a bool when present |
| `test_real_agent_domains_listed_unfaked` | the real file | the 4 E47/E49 domains are listed, with no `address` |
| `test_shared_google_domains_do_not_enroll` | the 3 agy domains | `enroll = false`; `ai_domain_for` returns None; a Connect to their IP gives no enrollment signal |
| `test_non_enrolling_domain_is_destination` | `ai_destination_for("daily-cloudcode-pa.googleapis.com")`, a subdomain, an unknown name | the domain; the parent domain; None |
| `test_vendor_for` | `api.anthropic.com`, `aicode.googleapis.com`, unknown | `Anthropic`, `Google`, None |
| `test_fakeai_loads_only_addressed_domains` | a file with addressed and unaddressed entries | `load_domains` returns only the addressed ones; no error for a missing address |
| `test_fakeai_still_rejects_bad_address` | an address outside 127.10.0.0/16, or two domains on one address | `ValueError` (unchanged T11c behaviour) |
| `test_render_dnsmasq_only_addressed` | `fakeai.py render-dnsmasq` on the real file | no line names an unaddressed domain |
| `test_ai_endpoint_refuses_unaddressed` | `lib.sh ai_endpoint aicode.googleapis.com`; `ai_endpoint api.openai.com` | non-zero exit, nothing on stdout; `https://api.openai.com` |
| `test_replay_agy_enrolls_without_google_domains` | `agy-manual-*-1` (skip if missing) | each enrolls at agy by `ai_config` only; no `ai_domain` signal for a Google domain |
| `test_replay_claude_mcp_proxy` | `claude-probe-*-1` (skip if missing) | `mcp-proxy.anthropic.com` gives an `ai_domain` signal (it enrolls) |

---

## Monday plan: the wiring cards (Fable review, E73–E80)

Critical path: T18 lands → **T20** pipeline → **T22** main loop → T25 compose → fresh-clone test. **T21** and **T27** run in parallel. Marios freezes the three interfaces below once (E76); the advisor approves the glue test lists. Fable's full reasoning: `.advisor/reviews/fable-plan.md` (outside git).

## T20: `Pipeline` + detector interface + `replay` command

**Why.** Nothing runs end to end yet. One class that takes one event and returns the payloads to send, with **no I/O and no wall clock**, means replay and the live sensor are the same code: every test on a recording is a test of the live path. Replaces T6.

**Files:** `edr/sentinel_edr/pipeline.py` (new), `edr/sentinel_edr/detectors/base.py` (new), `edr/sentinel_edr/__main__.py` (new: `replay` only; T22 adds `run`), `edr/tests/test_pipeline.py`, `edr/tests/test_replay_cli.py`.
**Relies on:** E7, E13, E19, E34, E39, E50, E59, E66, E70, E73, E75, E80; T2–T4, T5, T7, T9, T10, T18 (its fix round: `observe` returns a list), T29.

**Interface (Marios freezes):**
```python
# detectors/base.py
@dataclass(frozen=True)
class Finding:
    detector: str              # one of report.DETECTORS
    root: ProcKey | None       # enrolled tree; None only for a canary outside any tree
    subject: ProcKey           # process whose chain is reported
    ts_ns: int
    bits: float
    detail: str                # <= 120 chars, labels not paths (E34, E59)
    event_type: str | None     # "taint_flow" | "canary_touch" | "local_model": send now; None: fusion only (T24)
    domain: str | None = None
    ai_tool: str | None = None # vendor (E70)

class Detector(Protocol):
    name: str
    def observe(self, ev: AnyEvent, node: Node, root: ProcKey | None) -> list[Finding]: ...
    def tick(self, now_ns: int) -> list[Finding]: ...    # close time windows
    def forget(self, root: ProcKey) -> None: ...         # per-tree state lives in the detector

# pipeline.py
@dataclass
class PipelineStats:
    events: int = 0; payloads: int = 0; enrolled_roots: int = 0
    findings: dict[str, int] = field(default_factory=dict)   # per detector

class Pipeline:
    def __init__(self, *, agent_id: str, policy_version: Callable[[], int],
                 config_dir: Path | None = None, detectors: Sequence[Detector] = (),
                 prune_every_ns: int = 10 * 10**9, prune_grace_ns: int = 60 * 10**9) -> None
    def feed(self, ev: AnyEvent) -> list[dict]      # payloads for EventQueue.put
    def tick(self, now_ns: int) -> list[dict]       # detector ticks, prune, forget
    stats: PipelineStats; tree: ProcessTree         # read-only for the CLI and tests
```

**Order inside `feed`** (one place, so it can be explained in one sentence): `tree.apply` → `netmap.apply` (Dns) → `enrollment.observe` → canary (FileOpen) → taint → each extra detector → findings with an `event_type` become payloads via `report.build_event`. NetMap's `protect` is `rules.ai_destination_for` (T18 card note, E66).

**Payload mapping (advisor, E76):** `taint_flow`: `domain` = flow domain, `ai_tool` = vendor of that domain (E70), chain = `Flow.chain`, one `taint` evidence with `taint_bits`, detail `"<label> → <reader> → <domain>"` cut to 120 chars. `canary_touch`: no domain; `ai_tool` = vendor of the tree's first `ai_domain` signal if enrolled, else none; one `canary` evidence with `canary_bits`. Findings without `event_type` are counted only (T24 adds fusion). `occurred_ns` = the finding's `ts_ns`.

**`replay` command:** `python -m sentinel_edr replay FILE... [--json]` replays each file (sorted, `reader.replay`) through a `Pipeline` with agent id `00000000-0000-4000-8000-000000000000` and policy version 1, calls `tick` every 1 s of event time, and prints per file: events, enrolled roots, findings per detector, payloads, tree health counters. `--json`: one JSON object per file. Exit 0; exit 2 if a file is unreadable.

| Test | Given | Expected |
|---|---|---|
| `test_feed_unenrolled_event_gives_nothing` | a benign Exec | `[]` |
| `test_taint_flow_payload` | factories: root connects to `api.openai.com`, child reads `customers.csv` | one payload, `event_type` `taint_flow`, domain, `ai_tool` `OpenAI`, validates against `contract/schemas/agent-event.schema.json` |
| `test_canary_payload_unenrolled` | a process with no AI signal opens the canary | one `canary_touch` payload, no domain, validates |
| `test_payload_never_has_a_path` | taint and canary payloads | no `/` in any evidence detail; chain entries are identities |
| `test_policy_version_read_per_payload` | `policy_version` callable returns 3, then 4 | payloads carry 3, then 4 |
| `test_extra_detector_receives_root` | a fake `Detector`; events inside and outside an enrolled tree | `observe` gets the root key, or None outside |
| `test_finding_without_event_type_not_sent` | fake detector returns a finding with `event_type=None` | no payload; `stats.findings` counts it |
| `test_tick_calls_detector_tick` | fake detector; `tick(now)` | its `tick` called with `now`; its findings with `event_type` become payloads |
| `test_tick_prunes_and_forgets` | an enrolled tree exits; `tick` past grace | detectors' `forget(root)` called; `tree.get(root)` is None (E80) |
| `test_netmap_protects_non_enrolling_ai_domains` | Dns for `aicode.googleapis.com` then 5000 other names | the agy name still maps (E66) |
| `test_replay_matches_taint_expectations` | the T18 replay files (skip if missing) | same flow counts as `test_taint.py`'s replay tests |
| `test_replay_benign_no_payloads` | all benign recordings (skip if missing) | 0 payloads, health counters 0 |
| `test_replay_all_payloads_validate` | all recordings (skip if missing) | every payload validates against the contract |
| `test_replay_cli_prints_summary` | `python -m sentinel_edr replay <small sample in eval/edr/>` | exit 0; output names events, roots, payloads |
| `test_replay_cli_json` | same with `--json` | one parseable JSON object per file |
| `test_replay_cli_missing_file` | a path that doesn't exist | exit 2, message names the file |

## T21: event sources

**Why.** The pipeline needs events from three places with one shape: a live Tracee stream, a recording (tests, the judges' fallback level 4, E79), and later strace / `/proc` (T30). Fable measured out-of-order lines up to **34.8 ms** in file order (E7's "~4 ms" was from `smoke` only), and the tree assumes sorted input (E13), so the live path needs a reorder buffer.

**Files:** `edr/sentinel_edr/sources.py` (new), `edr/tests/test_sources.py`.
**Relies on:** E7, E13, E15, E79; `reader.parse_event`, `reader.replay`.

**Interface (Marios freezes):**
```python
Source = Iterator[AnyEvent | None]          # None = nothing arrived for poll_s (an idle tick)

@dataclass
class SourceStats:
    lines: int = 0; bad_lines: int = 0; late: int = 0; dropped_own: int = 0

def tracee_source(stream: IO[bytes], *, follow: bool, poll_s: float = 1.0, stats: SourceStats,
                  wait: Callable[[IO[bytes], float], bool] = <select-based>) -> Source
def replay_source(paths: Sequence[Path], *, rebase_to_ns: int | None = None, speed: float | None = None,
                  loop: bool = False, sleep: Callable[[float], None] = time.sleep) -> Source
def reorder(src: Source, *, hold_ns: int = 100_000_000, stats: SourceStats) -> Source
def drop_pids(src: Source, pids: Callable[[], set[int]], *, stats: SourceStats) -> Source
```

**Rules.**
1. `tracee_source`: reads whole lines (keeps a partial line until its newline), parses with `reader.parse_event`, counts bad lines and skips them. `follow=True` (a growing file): at end of file, yield `None` after `poll_s`, then read again. `follow=False` (a pipe/FIFO): end of stream ends the source.
2. `replay_source`: events of each file in time order. `rebase_to_ns`: shifts **every** nanosecond field of every event (timestamps and the start times inside process keys) by one offset, so the first event lands at `rebase_to_ns` and keys stay consistent. `speed=None`: as fast as possible; `speed=1.0`: real time through `sleep`. `loop=True`: replays again with the offset advanced past the last event, so every pass has new process keys.
3. `reorder`: holds events until the newest timestamp seen is `hold_ns` past them, then emits in time order. On an idle tick (`None`) it emits everything held, then passes the `None` on. At the end of the source it emits everything. An event older than the last one emitted is emitted at once and counted as `late`. `hold_ns` = 100 ms: Fable's measurement on 995,573 events (worst 34.8 ms), about 3× margin, unverified under load.
4. `drop_pids`: drops events whose `pid` is in `pids()` (the sensor's own process and Tracee's), counted.

| Test | Given | Expected |
|---|---|---|
| `test_tracee_source_parses_lines` | a pipe with 3 Tracee lines (from `factories`) | 3 events, then the source ends |
| `test_tracee_source_partial_line` | a line written in two chunks | one event, parsed after the second chunk |
| `test_tracee_source_bad_line_skipped` | a line of junk between two good ones | 2 events, `bad_lines == 1` |
| `test_tracee_source_follow_idle_tick` | `follow=True`, file with no new data | yields `None`, then the next appended event |
| `test_replay_source_in_time_order` | a file with lines out of order | events sorted by timestamp |
| `test_replay_rebase_shifts_all_times` | `rebase_to_ns=X` | first event at X; every key's start time shifted by the same offset; a Fork's child key still matches the child's later events |
| `test_replay_loop_new_keys` | `loop=True`, two passes | second pass has no key equal to one in the first; times increase |
| `test_replay_real_time_uses_sleep` | `speed=1.0`, fake `sleep` | sleeps sum to the recording's span (±1 ms) |
| `test_reorder_sorts_within_hold` | events at 0, 30 ms, 10 ms, 200 ms | emitted 0, 10, 30, … |
| `test_reorder_idle_tick_flushes` | 2 held events, then `None` | both emitted, then `None` |
| `test_reorder_late_event_counted` | an event older than one already emitted | emitted, `late == 1` |
| `test_reorder_recordings_in_file_order` | every recording **in file order** through `reorder` into a `ProcessTree` (skip if missing) | all tree health counters 0, `late == 0` |
| `test_drop_pids` | events from pids 10 and 20, `pids()` = {10} | only pid 20 passes, `dropped_own == 1` |

## T22: settings, main loop, `run` command

**Why.** The live sensor: connect a source to the pipeline and the server, never block (E53), survive a server that is down, and stop cleanly. Single-threaded, so it is easy to explain.

**Files:** `edr/sentinel_edr/settings.py` (new), `edr/sentinel_edr/runner.py` (new), `edr/sentinel_edr/__main__.py` (add `run`), `edr/config/sensor.toml` (new, R4), `edr/tests/test_settings.py`, `edr/tests/test_runner.py`.
**Relies on:** E8, E41, E53, E79; T8 (`ServerClient`, `EventQueue`), T20, T21.

**Interface (Marios freezes):**
```python
@dataclass(frozen=True)
class Settings:
    server_url: str                  # default http://server:8080 (compose, CLAUDE.local.md)
    state_dir: Path                  # client state (agent id)
    config_dir: Path | None          # None = package default / SENTINEL_EDR_CONFIG
    source: str                      # "tracee" | "replay" ("auto", "strace", "proc" come with T30)
    input_path: Path | None          # the Tracee stream or the recording
    reorder_ms: int = 100; tick_s: float = 1.0; heartbeat_s: int = 30
    http_timeout_s: float = 2.0; prune_grace_s: int = 60; dry_run: bool = False

def load_settings(argv: Sequence[str], env: Mapping[str, str], file: Path | None) -> Settings
    # precedence: command line > SENTINEL_EDR_* environment > sensor.toml > defaults

def run(settings: Settings, source: Source, pipeline_factory: Callable[[str], Pipeline],
        client: ServerClient, queue: EventQueue, *, clock: Callable[[], float],
        stop: Callable[[], bool]) -> int
```

**Rules.**
1. **Register first** (advisor, E76): `client.ensure_registered` with backoff 1 → 60 s, logging each failure, until it succeeds or `stop()`. Events are not read meanwhile (Tracee's buffer takes the loss; agent-sim loops, so a late start misses one run at most). The agent id then builds the pipeline (`pipeline_factory(agent_id)`). A saved agent id from `state_dir` makes this instant on restart.
2. **Loop:** for each item from the source: an event → `pipeline.feed` → `queue.put` each payload. Every `tick_s` of `clock()` (also on idle ticks): `pipeline.tick(now_ns)` → `put`; then `queue.flush(client)`. Every `heartbeat_s`: `client.heartbeat(len(queue))`; when the returned policy version changes, fetch `client.policy()` once and keep the version for new payloads.
3. **Never blocks** longer than `http_timeout_s` per call (the client is built with it; its default of 10 s would stall the loop).
4. **Stop:** when `stop()` is true (SIGTERM / SIGINT set it) or the source ends: one last `flush`, then return 0. Log totals: events, payloads, sent, `queue.dropped`, `SourceStats`.
5. **Every 60 s** log one line: events/s, late, bad lines, dropped, queue depth, enrolled roots.
6. `--dry-run`: no server; payloads are printed as JSON lines instead of sent (debugging and the demo video).
7. The sensor never sends file contents or paths (E34) and drops its own PID's events (`drop_pids`).

| Test | Given | Expected |
|---|---|---|
| `test_settings_defaults` | no args, no env, no file | `server_url` `http://server:8080`, `reorder_ms` 100, `http_timeout_s` 2.0 |
| `test_settings_precedence` | file sets A, env sets B, CLI sets C on the same field | C; without CLI: B; without env: A |
| `test_settings_rejects_unknown_source` | `--source magic` | exit with a usage error naming the allowed values |
| `test_register_retries_with_backoff` | fake client fails twice, then succeeds; fake clock | waits 1 s, 2 s; then pipeline built with the agent id |
| `test_stop_while_registering` | client always fails, `stop()` true after 3 tries | returns 0, no events read |
| `test_events_flow_to_queue_and_flush` | replay source with a taint scenario, fake client | the `taint_flow` payload reaches `client.send` |
| `test_tick_runs_on_idle` | a source yielding only `None` for 3 s of fake clock | `pipeline.tick` called ~3 times, `flush` called |
| `test_heartbeat_every_interval` | 65 s of fake clock | 2 heartbeats, each with the queue depth |
| `test_policy_fetched_on_version_change` | heartbeat returns 1, 1, 2 | `policy()` called once; later payloads carry 2 |
| `test_server_down_does_not_block` | `send` raises a timeout every time | loop keeps consuming events; queue grows; `dropped` counts past the cap |
| `test_final_flush_on_stop` | events queued, then `stop()` | one more `flush` before return |
| `test_dry_run_prints_payloads` | `--dry-run`, a canary scenario | payload printed as one JSON line; no client call |
| `test_run_command_end_to_end` | `python -m sentinel_edr run --source replay --input <sample> --dry-run` | exit 0; prints the expected payload types |

## T27: scenarios for the Mon-night batch (E77)

**Why.** The benign corpus has no real network (1.8 h, local stubs only), and every AI-without-agent run spawns 0 children (Fable, measured), so neither false enrollments on real traffic nor the agent-loop detector can be judged. This adds real-network benign runs and **hard negatives**: AI clients that start children but are not agents.

**Files:** new scenarios under `eval/edr/scenarios/benign/net/` and `eval/edr/scenarios/ai-no-agent/python/`, `eval/edr/batches/mon-night.toml`, `eval/edr/batches/soak-1.toml`, helpers in `eval/edr/scenarios/lib.sh` only if needed, `dev/vm/SCENARIOS.md` (scenario table), `edr/tests/test_scenarios_library.py` (new rows only).
**Relies on:** E24–E26, E46, E61, E77; T11a–c; Fable findings 6, 10.

**Network modes.** `net: open` runs need the fake AI DNS **off** (the agy setting, T14), so AI names resolve to their real addresses. Hard negatives use `net: restricted` with the fake endpoint, like night-1. No scenario sends anything to a real AI API.

| Scenario | net | duration_s | What it does | What it tests |
|---|---|---|---|---|
| `benign/net/pip-install.sh` | open | 60-240 | venv, `pip install` 2–4 small packages from PyPI (seeded pick), import them, uninstall | CDN traffic (Fastly); `api.openai.com` is also behind a CDN |
| `benign/net/npm-install.sh` | open | 60-240 | `npm install` 2–4 small packages, `npm ls`, remove | CDN traffic, node child processes |
| `benign/net/git-clone.sh` | open | 60-300 | shallow `git clone` of a small public repo (seeded from a fixed list), `log`, `grep`, sometimes `make` | everyday developer traffic with children |
| `benign/net/google-apis.sh` | open | 45-180 | **tricky (E61):** resolves `generativelanguage.googleapis.com` with `getent hosts` (DNS only, never connects), then `curl` to `www.googleapis.com` discovery and a public `storage.googleapis.com` object | shared Google anycast IPs: must **not** enroll |
| `benign/net/web-docs.sh` | open | 45-180 | `curl` documentation websites: `docs.python.org`, `docs.anthropic.com`, `platform.openai.com/docs`, `ai.google.dev` | AI vendors' **websites** are not AI API domains |
| `benign/net/requests-env.sh` | open | 45-180 | venv with `requests`; a script reads a fake `.env` and calls `https://api.github.com/zen` | Fable 6: `certifi/cacert.pem` + `.env` read + non-AI connect → no taint, no enrollment |
| `benign/net/dev-server.sh` | open | 600-1200 | `python3 -m http.server` in the background; `curl` it now and then; `git fetch` every 1–3 min | long-lived processes; netmap entries older than the 15 min hold |
| `ai-no-agent/python/commit-message.sh` | restricted | 60-240 | stage a diff, a script asks the fake AI for a commit message, then runs `git commit` (1–3 rounds) | **hard negative:** AI client + children |
| `ai-no-agent/python/pytest-api.sh` | restricted | 60-300 | pytest rounds; one test calls the fake AI, another runs `git` via `subprocess` | **hard negative:** a test run that enrolls and spawns |
| `ai-no-agent/python/ide-helper.sh` | restricted | 300-900 | one long-lived Python process that calls the fake AI every 20–90 s and runs `git status` / `git diff` between calls | **the hardest negative:** looks most like an agent |

**Batches.** `mon-night.toml`: every new scenario × 5 seeds (open group first, then restricted: one mode change), about 3 h. `soak-1.toml`: the open benign scenarios plus night-1's benign ones in seeded order with idle gaps, 6–8 h in total, for host-hours. Long agy runs are T28.

| Test | Given | Expected |
|---|---|---|
| (existing) `test_scenarios_library.py` header and syntax checks | every new scenario | pass (they cover all scenarios) |
| `test_net_open_scenarios_never_use_ai_endpoint` | the `benign/net/` scripts | no call to `ai_endpoint`; no AI domain except `google-apis.sh`'s `getent` line |
| `test_google_apis_never_connects_to_ai_name` | `google-apis.sh` | the only use of `generativelanguage.googleapis.com` is `getent hosts` |
| `test_hard_negatives_use_fake_endpoint` | the three new `ai-no-agent` scripts | `net: restricted`, AI calls go through `ai_endpoint` |
| `test_new_batches_parse` | `mon-night.toml`, `soak-1.toml` | the runner's batch parser accepts both; open runs grouped before restricted |
| `test_soak_duration` | `soak-1.toml` | sum of maximum `duration_s` between 6 and 8 h |


## T31: batch-level network mode override

**Why.** Marios wants real network traffic during the night batch. The runner takes the network mode from each scenario's `net:` header, and the hard negatives and night-1's benign scenarios say `restricted`. A batch must be able to run them on the open network without changing the scenarios.

**Files:** `edr/tools/scenarios.py`, `edr/tests/test_scenarios_runner.py` (new rows only), `dev/vm/SCENARIOS.md` (batch file format), `eval/edr/batches/night-open-1.toml` (hard negatives, `net = "open"`), `eval/edr/batches/night-open-2.toml` (benign/net + soak runs, `net = "open"`).
**Relies on:** E24, E26, E77; T11a.

**Rule.** A `[[run]]` may have `net = "open"` or `"restricted"`. It overrides the scenario header's `net` for that run only: the plan groups by the effective mode, and the recording's metadata `net` is the effective mode (what really happened). Any other value is an error naming the run. Without `net` nothing changes.

| Test | Given | Expected |
|---|---|---|
| `test_run_net_override_groups_by_effective_mode` | two runs of a `restricted` scenario, one with `net = "open"` | plan has an `open` group and a `restricted` group, each run in its effective group |
| `test_run_net_override_in_metadata` | a run with `net = "open"` on a `restricted` scenario | the record step's metadata has `net: "open"` |
| `test_run_without_net_uses_header` | no `net` key | unchanged behaviour (header's mode) |
| `test_run_net_invalid_value` | `net = "wifi"` | load error naming the scenario and the bad value |
| `test_night_open_batches_parse` | `night-open-1.toml`, `night-open-2.toml` | parse; every run's effective mode is `open` |


## T32: parallel VMs (`vm.sh clone`)

**Why.** One VM runs one recording at a time; a 90-run batch takes ~10 h. The VM uses ~1.3 GB of its 8 GB, and the laptop has 12 cores, so 4 smaller copies can record in parallel, and the soak gets 4 host-hours per wall-clock hour.

**Files:** `dev/vm/vm.sh`, `dev/vm/README` section or `dev/vm/SCENARIOS.md` ("Parallel VMs").

**Spec.** `VM_NAME=<source> ./vm.sh clone <NEW> [--from <snapshot>]`:
1. The source must exist and be **stopped**; `<NEW>` must not exist; names match `[a-z0-9-]+`.
2. A frozen base per source: `$VM_HOME/<source>/clone-base.qcow2`, made once with `qemu-img convert -O qcow2` from the source disk (from `--from <snapshot>` if given: `-l snapshot.name=<snapshot>`), and made read-only (`chmod a-w`). If it already exists, it is reused; `--rebase-base` (or deleting it) makes a new one. The base is never written again.
3. `$VM_HOME/<NEW>/disk.qcow2` = a qcow2 overlay with that backing file (`qemu-img create -f qcow2 -b <base> -F qcow2`). Copy the source's `seed.iso` and `.setup-done`; a fresh `known_hosts` (none).
4. Print how to start it: `VM_NAME=<NEW> SSH_PORT=<port> FORWARDS="" MEM=3G CPUS=2 ./vm.sh start`.
5. `VM_NAME=<NEW> ./vm.sh destroy-clone` removes a clone's folder only if its disk has a backing file (never a real VM).
6. Nothing in the source's folder changes except the new `clone-base.qcow2`. The shared key in `$VM_HOME` is untouched and never printed or copied.

Running batches: the runner and `scenarios.sh` reach the VM only through `vm.sh`, so each batch process sets `VM_NAME`, `SSH_PORT`, `FORWARDS=""` in its environment. Each clone has its own fake-DNS state and its own `~/recordings`; `vm.sh fetch` from each copies into the same laptop folder (run names are unique per seed).


## T29: enrollment cleanup and one config directory

**Why.** Fable's review: `Enrollment._roots` and `_seen` grow forever (enroll.py), and enroll.py, canary.py and taint use three ways to find `config/`; the Docker image (T25) must set one `SENTINEL_EDR_CONFIG` that all of them honour. The pipeline has a `TODO(T29)` where pruned processes should be forgotten.

**Files:** `edr/sentinel_edr/enroll.py`, `edr/sentinel_edr/canary.py`, `edr/sentinel_edr/pipeline.py` (replace the `TODO(T29)`), `edr/tests/test_enroll.py`, `edr/tests/test_pipeline.py` (new rows only).
**Relies on:** E39, E80, E84; `config.config_path` (on main).

**Interface:** `Enrollment.roots() -> list[ProcKey]` (current top roots, oldest first); `Enrollment.forget(key: ProcKey) -> None` (drops the key as a root with its signals, and every "already signalled" entry of that process; unknown key: no-op). enroll.py and canary.py find their default files through `config.config_path(name)` only (their own `_default_config_dir` goes). `Pipeline.tick` calls `enrollment.forget(key)` for every key `tree.prune` returns.

| Test | Given | Expected |
|---|---|---|
| `test_roots_lists_top_roots` | two separate trees enroll, then a child of one | `roots()` = the two top roots, oldest first |
| `test_forget_root_removes_tree` | an enrolled root; `forget(root)` | `roots()` empty; `root_of(child)` is None; `signals(root)` empty |
| `test_forget_unknown_key_noop` | `forget` of a key never seen | no error, `roots()` unchanged |
| `test_forget_clears_seen` | a process signalled; `forget(key)`; the same process shows the same signal again | a new `Signal` is returned |
| `test_all_loaders_honour_config_env` | `SENTINEL_EDR_CONFIG` set to a tmp dir with minimal valid files | `load_ai_signal_rules()`, `load_canary_rules()`, `load_sensitive_rules()` all read from it |
| `test_pipeline_forgets_pruned_roots_in_enrollment` | an enrolled tree exits; `Pipeline.tick` past grace | `enrollment.roots()` no longer has it (through the pipeline's public tree/stats only, or a small accessor if the card's interface allows; otherwise via `stats.live_roots == 0`) |

## T19: runner follow-up for real-agent batches

**Why.** A real agent can fail for reasons a script can't (logged out, quota used up, a hung process); a 20-run agy batch must not burn the night on 20 failures. And the agy turns file (T14) stays in `~agent/agy-turns/` in the VM, where `vm.sh fetch` doesn't look. Preflight per run already exists in `run-task.sh` (T14), so no batch-level preflight.

**Files:** `edr/tools/scenarios.py`, `edr/tests/test_scenarios_runner.py` (new rows only), `dev/vm/SCENARIOS.md` (two sentences).
**Relies on:** E24, E45, E46, E72; T11a, T14, T31.

**Rules.**
1. `batch ... --max-consecutive-failures N` (default 2; 0 = never stop): after N runs in a row whose outcome is not `ok`, the batch stops; the remaining runs are reported `not run (stopped after N failures)` and the summary says why.
2. For a run whose scenario is under `agent/agy/`, after its `stop` step the plan has a `turns` step: in the VM, copy `~agent/agy-turns/<run_id>.turns.json` (sudo, since it belongs to `agent`) to `~/recordings/<run name>.turns.json` and make it readable by `dev`, so the normal `fetch` brings it next to the recording. A missing turns file is a warning in the summary, not a failure.

| Test | Given | Expected |
|---|---|---|
| `test_stops_after_two_consecutive_failures` | fake executor: runs 1–2 fail, 3–5 not executed | batch stops; runs 3–5 reported "not run (stopped after 2 failures)" |
| `test_failure_then_ok_resets_count` | fail, ok, fail, ok | all runs execute |
| `test_max_failures_zero_never_stops` | `--max-consecutive-failures 0`, all fail | every run executes |
| `test_turns_step_only_for_agy_runs` | a batch with one agy run and one benign run | exactly one `turns` step, after the agy run's `stop`, naming its run id and run name |
| `test_missing_turns_file_is_warning` | the turns step's command fails | run outcome stays as recorded; summary lists a warning |


## T23: robust statistics and the agent-loop detector (core; Marios approves the test list)

**Why.** v1's one statistical detector (E73). A coding agent works in a loop: ask the model, run commands, ask again. Real agents reuse one HTTPS connection, so the sensor can't see the model calls (Q-25 → E75); it sees the **commands**: new processes inside the enrolled tree. Measured (Fable): all 99 enrolled trees of AI-without-agent runs start 0 processes, the 7 real-agent trees start 3–68. A CUSUM on "processes started per window", scored against a benign baseline, turns that into evidence in bits, and stays quiet on a tree that starts one `git` now and then.

**Files:** `edr/sentinel_edr/stats.py` (new), `edr/sentinel_edr/detectors/agent_loop.py` (new), `edr/config/agent_loop.toml` (new, R4), `edr/tests/test_stats.py`, `edr/tests/test_agent_loop.py`.
**Relies on:** E3, E39, E73, E75, E78, E80, E84; T20 (`Detector`, `Finding`), T29 (`forget`).

**The math (Marios's conventions; how sure in brackets):**
- Count `x` = new processes (a `Fork` that is not a thread) whose `root_of` is the tree's root, per window of `window_s` (5 s, judgement: Fable's simulation alarms 4 of 5 agy runs and both Claude probes at 5 s, misses Claude at 10 s) [medium].
- `z = clip((x − median) / max(1.4826·MAD, σ_min), −c, c)` with `σ_min = 1` (one process, E78) and `c = 4` [convention]. `median` and `MAD` come from `agent_loop.toml`, **fitted on non-agent enrolled trees** of the fit split (E25, E42), never on the tree being scored [convention]. Today both are 0, so `z = min(x, 4)`.
- `S = max(0, S + z − k)`, `k = δ/2`, `δ = 2` (detect a shift of 2 processes per window; judgement) [convention for k; δ judgement]. Alarm when `S > h`; `h = 4` until T26's replay of the hard negatives sets it at a target false-alarm rate [judgement, then tuned].
- On alarm: one `Finding` with `bits = δ·S / ln 2` (the log-likelihood ratio the CUSUM has accumulated, in bits, under its Gaussian shift model; approximate for counts) [medium], `event_type = None` (fusion decides, T24), detail `"<n> commands in <t> s"`, never "turns" (E75). Then `S = 0` (re-arm).
- Windows are event-time: a window closes when an event or `tick(now)` passes its end; empty windows count as `x = 0`.

**Interface:**
```python
# stats.py: pure functions, no state
def median(xs: Sequence[float]) -> float
def mad(xs: Sequence[float]) -> float                       # median absolute deviation (unscaled)
def robust_z(x: float, median: float, mad: float, *, sigma_min: float, c: float) -> float
def cusum_step(s: float, z: float, k: float) -> float        # max(0, s + z - k)

# detectors/agent_loop.py
@dataclass(frozen=True)
class AgentLoopConfig: window_s: float; median: float; mad: float; sigma_min: float; c: float; delta: float; h: float
def load_agent_loop_config(path: Path | None = None) -> AgentLoopConfig
class AgentLoopDetector:            # implements detectors.base.Detector
    name = "agent_loop"
    def __init__(self, cfg: AgentLoopConfig) -> None
```

| Test | Given | Expected |
|---|---|---|
| `test_median_odd_and_even` | `[3,1,2]`, `[4,1,3,2]` | 2, 2.5 |
| `test_mad_known_values` | `[1,2,3,4,100]` | 1 |
| `test_robust_z_scale_is_1_4826_mad` | median 0, MAD 1, x 1.4826, σ_min 0.1 | z = 1 |
| `test_robust_z_floor_when_mad_zero` | MAD 0, σ_min 1, x 3 | z = 3 |
| `test_robust_z_clipped` | x 100, c 4 | z = 4 (and −4 for −100) |
| `test_cusum_resets_at_zero` | s 0, z 0.5, k 1 | 0 |
| `test_cusum_accumulates` | s 2, z 3, k 1 | 4 |
| `test_quiet_tree_never_alarms` | enrolled tree, no new processes, ticks for 120 s | no finding |
| `test_occasional_git_does_not_alarm` | one new process every 10 s for 5 min (commit-message pattern) | no finding |
| `test_burst_alarms_once_with_bits` | 6 new processes per 5 s for 3 windows | exactly one finding; `bits == δ·S/ln2` at the alarm; detail "N commands in T s" |
| `test_rearm_after_alarm` | the burst continues for 3 more windows | a second finding only after S rises past h again |
| `test_threads_not_counted` | 50 thread `Fork`s | no finding |
| `test_unenrolled_tree_ignored` | a burst in a tree with `root=None` | no finding |
| `test_window_closes_on_tick` | 6 processes, then only `tick` calls | the window closes on tick and counts |
| `test_forget_clears_state` | S > 0, `forget(root)`, then one quiet window | no finding; no state for that root |
| `test_config_values_have_sources` | `agent_loop.toml` | every value has a `source` and says `fitted` or `judgement` |
| `test_replay_real_agents` | `claude-probe-*-1`, `agy-manual-*-1` (skip if missing) | both Claude probes alarm; ≥ 4 of 5 agy runs alarm (Fable's simulation; calibration data, E46) |
| `test_replay_non_agents_no_alarm` | every benign and ai-no-agent recording, including the night's hard negatives (skip if missing) | 0 findings; if any, the test prints the recording and the tree |

## T18b: taint follow-ups (core; Marios approves the test list)

**Why.** Argon's review of T18 (995fb63) found three small bugs and a missing `forget`; T20 now keeps canary opens out of taint (E84), so the special case in `sensitive.toml` can go.

**Files:** `edr/sentinel_edr/detectors/taint.py`, `edr/config/sensitive.toml`, `edr/tests/test_taint.py` (new rows; the `id_ed25519_backup` row changes as below).

| Test | Given | Expected |
|---|---|---|
| `test_deduped_read_does_not_fire_later` | connected tree reads `customers.csv` (flow), reads it again 9 min later (deduped), connects again 2 min after that | no second flow |
| `test_root_level_env_matches` | a read of `/.env` in a connected tree | one flow, label `env file` |
| `test_flow_domain_is_canonical` | the AI connection's DNS name is `eu.api.openai.com` | `Flow.domain == "api.openai.com"` (the `ai_domains.toml` entry it matches, like enroll.py) |
| `test_forget_root_clears_state` | a connected tree with a pending read; `forget(root)`; a new tree reuses nothing | no flow from the forgotten tree's state; internal state for that root gone (through a later read giving no flow) |
| `test_canary_exclusion_removed` | `sensitive.toml` | no `id_ed25519_backup` exclusion (E84: the pipeline keeps canary opens out of taint) |

Also, without a new test: compile the path patterns in `load_sensitive_rules` instead of `object.__setattr__` inside a frozen dataclass (Argon: easier to explain).

## T33: per-process DNS attribution (core; Marios approves the test list)

**Why.** E89. Shared Google anycast IPs carry AI and non-AI names, so a benign `curl` to `www.googleapis.com` enrolled as AI because another process had resolved `generativelanguage.googleapis.com` (all 7 night `net-google-apis` runs). From now on only the connecting process's own DNS answers count.

**Files:** `edr/sentinel_edr/netmap.py`, `edr/sentinel_edr/enroll.py`, `edr/sentinel_edr/detectors/taint.py`, `edr/sentinel_edr/pipeline.py`, `edr/tests/test_netmap.py`, `edr/tests/test_enroll.py`, `edr/tests/test_taint.py`, `edr/tests/test_pipeline.py`. The test writer may update existing calls in these test files to the new signatures, without changing what they check.

**Interface (frozen by this card):**
```python
NetMap.apply(ev: Dns, asker: ProcKey | None) -> None  # asker = tree node key of ev's process; None = unknown, stored nowhere
NetMap.names_for(addr: str, now_ns: int, asker: ProcKey) -> frozenset[str]  # only names `asker` resolved, within the hold
```
- `pipeline.feed` passes the key of the node `tree.apply(ev)` returned for the `Dns` event; enrollment and taint pass the connecting node's key.
- The asker is the **process** (`ProcKey` = PID + process start), never the thread: glibc and Node resolve in a worker thread of the same process.
- Unchanged: CNAME walk and the solicited-names rule, the 15-min hold, the size cap counted per IP, protection by name (E33, E37).

**Implementation notes (advisor, E76):** an entry keeps `names: dict[name, dict[ProcKey, last_seen_ns]]`; expiry drops (name, asker) pairs past the hold, and a name with no asker left. No `forget(key)`: dead askers expire with the hold, which bounds memory.

**Step 0 (implementer, before code; put the numbers in the report):** on every recording in `edr/recordings/`, count `Connect` events to an IP whose answer was seen only by a *different* process. If AI-domain connects of agy, Claude Code or agent-sim show up there, stop and report: E89's assumption "answers reach the asking process" is wrong for that client.

| Test | Given | Expected |
|---|---|---|
| `test_names_only_for_asker` | process A gets an answer `1.2.3.4 → api.openai.com` | `names_for("1.2.3.4", t, A) == {"api.openai.com"}`; for process B: empty |
| `test_shared_ip_split_by_asker` | A resolves `generativelanguage.googleapis.com → ip`, B resolves `www.googleapis.com → ip` | A sees only the AI name, B only `www.googleapis.com` |
| `test_same_pid_new_start_is_another_asker` | A (pid 100, start t1) resolves; a new process (pid 100, start t2) connects | empty for the new one (PID reuse) |
| `test_unknown_asker_not_stored` | `apply(ev, asker=None)` | no name for any process |
| `test_asker_expires_after_hold` | A resolves; 16 min pass with no refresh | empty for A |
| `test_protection_unchanged_with_askers` | the existing flood and protected-entry scenarios, with askers | same results as before (E33, E37) |
| `test_enroll_sibling_lookup_does_not_enroll` | in one tree, `getent` resolves the AI domain; sibling `curl` resolves `www` to the same IP and connects | no `ai_domain` signal |
| `test_enroll_own_lookup_enrolls` | `curl` resolves the AI domain itself and connects | one `ai_domain` signal, as before |
| `test_enroll_resolver_thread_counts` | the answer arrives on a thread (`tid != pid`) of the connecting process | signal (the asker is the process) |
| `test_taint_needs_own_lookup` | a tree reads `customers.csv`; a different process resolved the AI domain; the reader's process connects to that IP | no flow |
| `test_pipeline_passes_asker` | pipeline: a Dns answer then a Connect from the same process; then the same Connect from another process | AI signal for the first, none for the second |
| `test_replay_net_google_apis_not_enrolled` | the night `net-google-apis-*` recordings (skip if missing) | no root enrolled |
| `test_replay_agents_still_enrolled` | the real-agent recordings (agy, Claude Code, agent-sim; skip if missing) | the same roots enrolled as on main before T33 (the test writer records the expected sets from main) |
| `test_replay_fakeai_dns_recording` (existing) | updated to the new signature | still maps the fake AI IP for the asking process |

**Review:** Argon (different model from Hydrogen). **Quiz for Marios before merge:** why the process and not the thread; what we lose (hard-coded IPs, a helper process resolving for another); why no fallback to other processes' answers.

## T26: evaluation harness (core: its numbers go on a slide; Marios approves the test list)

**Why.** The numbers judges will ask for, computed the same way every time, from replays through the real `Pipeline` (T20) with the detectors on: detection per agent with a 95% Wilson interval, false alarms per host-hour, delay, throughput. And the honest split (E25, E42, E46) so we never report on data we tuned on.

**Files:** `edr/tools/evaluate.py` (new), `edr/sentinel_edr/stats.py` (add `wilson_interval` only, after T23 lands; or in `evaluate.py` if T23 isn't in yet), `edr/tests/test_evaluate.py`.
**Relies on:** E24, E25, E42, E46, E73, E75, E77; T20, T23.

**Rules.**
1. **Splits:** scripted runs are split by **(class, family)** pair (E42), deterministically (a hash of the pair, 60/20/20 fit/tune/report), so a whole pair is in one split. agy runs are calibration (fit/tune only). Claude Code runs and `driver: human` runs are the test set only; `split: probe` runs are never counted (E46). The report states which recordings went where.
2. **Per recording:** replay through `Pipeline` with all detectors; record payloads by type, the first payload's time, the enrollment time of the agent's root (via `run_id` in the command line, E24), events, wall time of the replay.
3. **Detection:** for each agent family (agent-sim, agy, Claude Code, human), detected = at least one `agent_detected` or `taint_flow` on the agent's tree; rate with a **95% Wilson interval**.
4. **False alarms:** payloads on non-agent recordings (benign + ai-no-agent) per **host-hour** of recorded time; with 0 alarms report "0 in H h, below 3/H per hour at 95%" (rule of three).
5. **Delay:** first detection time − enrollment time of the agent's root, median and max.
6. **Cost:** replay throughput (events/s) and peak RSS of the replay process.
7. Output: a text table and `--json`.

| Test | Given | Expected |
|---|---|---|
| `test_wilson_interval_known_values` | 5 of 5; 0 of 10; 25 of 25 | [0.566, 1.0]; [0.0, 0.278]; [0.867, 1.0] (±0.001) |
| `test_rule_of_three_bound` | 0 alarms in 10 h | "below 0.3 per hour" |
| `test_split_keeps_pairs_together` | metadata of 30 runs over 6 (class, family) pairs | each pair entirely in one split; same result on a second call |
| `test_claude_and_human_only_in_test_set` | Claude, human, agy, probe runs | Claude/human → test; agy → calibration; probe → excluded |
| `test_detection_rate_per_family` | fake replay results | counts and Wilson intervals per family |
| `test_false_alarms_per_host_hour` | 2 payloads over 4 h of non-agent recordings | 0.5 per hour |
| `test_delay_from_enrollment` | enrollment at 10 s, first payload at 25 s | delay 15 s |
| `test_report_json_and_text` | a small run on `eval/edr/samples/` | text table and parseable JSON with the same numbers |
