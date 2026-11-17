# clipctl

Checks the clipboard for sensitive data. It sends the copied text to the desktop
agent's local scan API (`127.0.0.1:8897`, `POST /scan`) and prints what the agent
found. clipctl has no detection of its own: the agent's DLP and the company policy
decide what counts.

```
clipctl check   # check the clipboard once
clipctl watch   # check every new copy until Ctrl+C
```

`check` exits with 0 when the clipboard is clean or empty, 1 when sensitive data is
found, and 2 on an error (agent not running, no policy yet, text over 1 MiB).
`watch` prints a line only for findings and errors, and keeps going after an error.

## What it reads and shows

- It reads every text copied to the clipboard while it runs (`watch`) or the current
  text (`check`). Images and files are ignored.
- The text goes only to the agent on `127.0.0.1`. The agent keeps nothing and sends
  nothing to the server for these scans (`agent/panopticon_agent/localscan.py`, A68).
- Output is categories and counts only, e.g. `credit_card (1), iban (2)`. The
  clipboard text is never printed or logged.

## Status

- **The agent refuses clipctl today (403).** `:8897` only accepts callers with
  `Origin: chrome-extension://<allowed id>` (A67). How a local CLI is allowed in is a
  decision for the agent team; until then every real check ends in the 403 message.
- Open items (privacy sign-off, password-manager copies, packaging): `server/TODO.md`,
  section "clipctl".

## Build and test

Needs Go 1.26+, cgo and the X11 headers (`libx11-dev` on Debian/Ubuntu). On Wayland
the clipboard is reached through XWayland.

```
cd clipctl
go build .
go test ./...
```

Tests use a fake clipboard and a fake agent, so they need no display and no agent.
