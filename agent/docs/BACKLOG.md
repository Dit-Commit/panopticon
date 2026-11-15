# Desktop agent backlog: improvements for later

Things we chose **not** to do now, with why and when to look again. Not work for AI agents: nothing here starts without a card in `TASKS.md`.
Add an entry whenever a decision leaves a known gap or a "maybe later". Remove it when it becomes a task or is dropped (say which).

| # | Idea | Why not now | Revisit | Source |
|---|---|---|---|---|
| B1 | Command-line tools (`curl`, Python and Node tools) ignore the PAC file, so their AI traffic produces no event | Needs `HTTPS_PROXY` and a combined CA bundle from `osconf/` | With T10 | Architecture doc, "What the PAC file doesn't catch" |
| B2 | Desktop apps that pin certificates reject our CA: handle `tls_failed_client` and report `ai_access` without content | The basic proxy path comes first | After T6 | Architecture doc, mitmproxy hooks |
| B3 | Set mitmproxy's `allow_hosts` from the same AI domain list, so anything reaching the proxy by mistake passes untouched | Dev run works without it | With T13 | Architecture doc, PAC section |
