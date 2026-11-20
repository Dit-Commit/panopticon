# clipctl

<!-- nav -->
[Overview](../README.md) · [Desktop agent](../agent/README.md) · [Extension](../extension/README.md) · [EDR](../edr/README.md) · [Server](../server/README.md) · [Dashboard](../dashboard/README.md) · [Contract](../contract/README.md) · [Testing](../docs/TESTING.md) · [All docs](../README.md#documentation-map)

Checks the clipboard for sensitive data. It sends the copied text to the desktop
agent's local scan API (`127.0.0.1:8897`, `POST /scan`) and prints what the agent
found. clipctl has no detection of its own: the agent's DLP and the company policy
decide what counts.

```
clipctl check   # check the clipboard once
clipctl watch   # check every new copy until Ctrl+C
```

`check` exits with 0 when the clipboard is clean or empty, 1 when sensitive data is
found, and 2 on an error (agent not running, no policy yet, text over 1 MiB once JSON-encoded).
`watch` prints a line only for findings and errors, and keeps going after an error.

## How it fits in

```
 clipboard ──► clipctl ──POST /scan──► desktop agent's local scan API (127.0.0.1:8897)
                  ▲                         same DLP tiers and company policy as the proxy
                  └──── categories, counts, the policy's action ◄──┘
```

clipctl never sees the policy or sends anything to the server itself: it asks the
[desktop agent](../agent/README.md), which must be running.

## What it reads and shows

- It reads every text copied to the clipboard while it runs (`watch`) or the current
  text (`check`). Images and files are ignored.
- The text goes only to the agent on `127.0.0.1`. The agent keeps nothing and sends
  nothing to the server for these scans (`agent/panopticon_agent/localscan.py`, A68).
- Output is categories and counts only, e.g. `credit_card (1), iban (2)`. The
  clipboard text is never printed or logged.

## Status

- **The agent must run with `--local-clients`** (A133, agent task T59), e.g.
  `python -m panopticon_agent --local-clients`. Without it the scan API refuses
  clipctl (403), or isn't started at all when no `--extension-id` is given either.
- Open items (privacy sign-off for `watch`, password-manager copies, packaging):
  `server/TODO.md`, section "clipctl".

## Build and test

Needs Go 1.26+, cgo and the X11 headers (`libx11-dev` on Debian/Ubuntu). On Wayland
the clipboard is reached through XWayland.

```
cd clipctl
go build .
go test ./...
```

Tests use a fake clipboard and a fake agent, so they need no display and no agent.
