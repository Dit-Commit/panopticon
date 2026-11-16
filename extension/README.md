# Panopticon browser extension (Chrome / Edge)

Reads what an employee is about to send to an AI site, decides in the page before anything
leaves the browser, and reports a masked event to the Panopticon server. Plain JavaScript,
Manifest V3, **no build step**: load this folder as it is.

## Try it in five minutes

1. Start the stack: `docker compose up --build` from the repo root (server + dashboard on :3000),
   and the test chat: `node dev/test-chat/serve.mjs` (:3100).
2. `chrome://extensions` → **Developer mode** → **Load unpacked** → this `extension/` folder.
   The options page opens. Keep `http://localhost:3000`, enter a seeded employee's email
   (see `server/seed/demo.sql`, e.g. `netemployee7@…`), **Save and enroll**. The toolbar badge
   clears when the sensor is online; the dashboard's **Endpoints** page shows a `browser-…` sensor.
3. Open http://localhost:3100, press the **IBAN** sample button, press Enter. The banner shows the
   policy's decision; within 5 s the event is on the dashboard's **Overview** live feed and, if it's
   high or critical, in **Alerts**.
4. On the dashboard's **Policies** page set the employee's department to **Block** and save. Within
   30 s the badge title shows the new policy version; the same paste is now blocked.

Dark/light follows the system. Press **Escape** to dismiss a banner.

## How it works

```
AI site tab ──────────────────────────────────────────────────────────┐
│  page world            isolated world (content scripts)             │
│  ┌─────────┐  postMessage  ┌──────────────────────────────────────┐ │
│  │ hook.js │◄────────────►│ content.js                            │ │
│  │ wraps   │   verdict     │  paste / Enter / Send click (capture) │ │
│  │ fetch,  │               │  sites.js   host → tool, selectors    │ │
│  │ XHR     │               │  dlp.js     scan(text) → matches      │ │
│  └─────────┘               │  policy.js  decide() → action         │ │
│                            │  events.js  mask, snippet, HMAC       │ │
│                            │  ui.js      banner (Shadow DOM)       │ │
│                            └───────────────┬──────────────────────┘ │
└────────────────────────────────────────────│────────────────────────┘
                              {type:"event"} │ chrome.runtime.sendMessage
                                             ▼
                      sw.js (service worker) ── chrome.storage.local
                        register · heartbeat · policy · event queue · network rules
                                             │ fetch, Bearer token
                                             ▼
                               http://<server>:3000/api/…  (nginx → Go server)
```

**What happens on a send.** `content.js` reads the composer, `dlp.js` scans it (about 1 ms:
regex candidates confirmed by checksums), `policy.js` applies the policy's four rules, and:

| Decision | In the page | Event |
|---|---|---|
| `logged` | nothing visible | `dlp_match` / `logged` |
| `warned` | the send stops; banner "press Enter again to send anyway"; the second Enter goes through | `dlp_match` / `warned` (on the second Enter) |
| `redacted` | the composer text is replaced by the masked text; the next Enter sends clean text | `dlp_match` / `redacted` |
| `blocked` | the send stops; banner with the policy message and the approved alternative | `dlp_match` / `blocked` |

Paste gets the same check: block cancels the paste, redact pastes the masked text, warn and
monitor let it through (the send check decides). A tool in `blocked_ai_tools` never gets this
far: a network rule redirects the tab to `blocked.html`. Opening an AI site sends one
`ai_access` event per tab.

**The backstop.** `hook.js` runs in the page's own world and wraps `fetch`, `XMLHttpRequest` and `WebSocket.send`. Every POST/PUT/PATCH and every WebSocket text message to the **site's own origin** is checked before it leaves (every supported AI site sends prompts to its own origin, so no per-site URL list is needed). Form-encoded bodies (Gemini) are decoded before scanning and re-encoded after masking. This catches text that skipped the composer (voice input, "edit message", regenerate) and composers the content script didn't recognise: block → a 403 without touching the network; redact → the masked body; warn → the request is held while the banner offers *Send anyway* / *Cancel* (ignored for 2 minutes → not sent).

**Talking to the server.** `sw.js` does exactly what the desktop agent's `sync.py` does, with
the same four calls, so the server treats both alike (`kind: "extension"`, `os_user` = the work
email, hostname `browser-<id>`). The policy is pulled when the heartbeat answer names a newer
version; network rules are rebuilt from it. Events queue in `chrome.storage` and go out in
batches of ≤50, 5 s after the first; failures back off 5 s → 5 min; `429` honours `Retry-After`;
`401` drops the token and re-enrolls.

**Working with the desktop agent.** Every request to an AI domain carries `X-Panopticon-Ext: 1`
(a `declarativeNetRequest` header rule), so the agent's proxy skips what the extension already
handled and nothing is reported twice.

## Privacy

Raw text never leaves the page. The scan runs in the content script; what goes to the service
worker and the server is the contract's `dlp_match` event: categories and counts, a snippet with
every match masked (40 characters of context, ≤160), and `hmac:<sha256>` of the values keyed with
the deployment's `hash_key`. The masking rules, snippet window and hash are the same as the
agent's (`agent/panopticon_agent/events.py`), so repeats match across sensors.

## Files

| File | Job |
|---|---|
| `manifest.json` | MV3. The fixed `key` gives the same extension id on every machine (`gjbpdfbnbnopdpabinalmnokgomgdpoi`), so the agent's local scan API can trust it. |
| `sw.js` | Service worker: register, heartbeat, policy, event queue, network rules, badge |
| `content.js` | The decision point: paste, send, hook relay, banner, event building |
| `sites.js` | Host → tool name, composer and send-button hints, generic send labels. **One line per fix.** |
| `dlp.js` | Tier-1 detectors + checksums, ported line by line from `agent/panopticon_agent/dlp/` |
| `events.js` | Mask, snippet, HMAC, event bodies (port of `events.py`) |
| `policy.js` | `decide()` (port of `policy.py`) and the listed/unlisted split |
| `ui.js` | The banner, in a closed Shadow DOM |
| `hook.js` | MAIN-world fetch / XHR / WebSocket wrapper for the site's own origin (the backstop) |
| `options.html/js` | Enrollment and status |
| `blocked.html/js` | Shown for a blocked tool; names the approved alternative |
| `tests/` | `node --test tests/` — validators, the shared prompt set, masking, hash, policy rules |

## Tests

```bash
cd extension && node --test tests/
```

`tests/prompts.jsonl` is the shared detection set: one line per prompt with the expected
categories. The agent team can run the same file through their `dlp/` so both sensors stay in
step; a detector change that breaks one side fails a test instead of the demo.

## What is verified and what isn't

- **Verified:** the test chat (`dev/test-chat/`), detection and masking (tests), the server calls
  (same contract the agent and `check-api` use).
- **Unverified on the live sites:** ChatGPT, Claude, Gemini, Copilot, Perplexity, DeepSeek, Mistral. The extension doesn't depend on exact selectors (it finds the composer from where you type, the send button from generic "send"/"submit" labels, and the hook checks every request to the site), but each site needs one real test. Turn on **Debug log** on the options page and read the `[Panopticon]` lines in the site's console; a selector fix is one line in `sites.js`.
- **Not in this version:** file uploads (an `upload` event and the agent's local scan API on
  `127.0.0.1:8897`), FormData / binary bodies in `hook.js`, the optional "why do you need this?" box.

## Deploying it in a company (how IT would push it)

Employees enroll nothing. Chrome and Edge take settings from the OS (Group Policy on Windows,
configuration profiles on macOS, JSON policies on Linux):

- `ExtensionInstallForcelist`: installs the extension and stops it being removed or disabled.
  With the fixed id above, the entry is `gjbpdfbnbnopdpabinalmnokgomgdpoi;<update-url>`.
- `3rdparty/extensions/<id>/policy` (managed storage): `{"server_url": "https://panopticon.company.gr", "employee_email": "<from the directory>"}`.
  (Reading managed storage is a small addition to `sw.js`: `chrome.storage.managed.get`.)
- `IncognitoModeAvailability = 1`, `BrowserGuestModeEnabled = false`, `BrowserAddPersonEnabled = false`:
  a private window, guest mode or a second profile is not a way round the extension.

Nobody builds this for the hackathon; it shows how a company would deploy it. Under Greek law
4624/2019 (art. 27) employees must be told about the monitoring: the options page carries the
notice, and the banner names the policy every time it acts.
