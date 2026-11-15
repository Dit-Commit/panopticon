# Desktop agent backlog: improvements for later

Things we chose **not** to do now, with why and when to look again. Not work for AI agents: nothing here starts without a card in `TASKS.md`.
Add an entry whenever a decision leaves a known gap or a "maybe later". Remove it when it becomes a task or is dropped (say which).

| # | Idea | Why not now | Revisit | Source |
|---|---|---|---|---|
| B1 | Command-line tools (`curl`, Python and Node tools) ignore the PAC file, so their AI traffic produces no event | Needs `HTTPS_PROXY` and a combined CA bundle from `osconf/` | With T10 | Architecture doc, "What the PAC file doesn't catch" |
| B2 | Desktop apps that pin certificates reject our CA: handle `tls_failed_client` and report `ai_access` without content | The basic proxy path comes first | After T6 | Architecture doc, mitmproxy hooks |
| B3 | Set mitmproxy's `allow_hosts` from the same AI domain list, so anything reaching the proxy by mistake passes untouched | Dev run works without it | With T13 | Architecture doc, PAC section |
| B4 | `redacted_snippet`: when two matches start at the same position, the window end depends on which comes first in the list (both are still fully masked) | No leak, only a snippet up to a few characters shorter or longer | With T2, when `scan()` decides how overlapping matches are reported | T3 review, fix round |
| B5 | The builders don't check `domain`, `process`, `action_taken`, `category`, `event_id` or `policy_version` against the contract; a bad value builds an event the server rejects | Nothing calls the builders yet | With T6 (proxy emits events); see also Q-6 | T3 review; A15 |
| B6 | The contract's `api_key` example (`sk-****…a9f2`) doesn't follow the masking rule in Q-8 | Needs the contract process and Steve | When Q-8 and Q-9 are confirmed with Steve | T3 report |
