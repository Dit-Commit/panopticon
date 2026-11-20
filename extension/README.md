# Panopticon browser extension (Chrome / Edge)

<!-- nav -->
[Overview](../README.md) · [Desktop agent](../agent/README.md) · **Extension** · [EDR](../edr/README.md) · [Server](../server/README.md) · [Dashboard](../dashboard/README.md) · [Contract](../contract/README.md) · [Testing](../docs/TESTING.md) · [All docs](../README.md#documentation-map)

Reads what an employee is about to send to an AI site, decides in the page before anything
leaves the browser, and reports a masked event to the Panopticon server. Plain JavaScript,
Manifest V3, **no build step**: load this folder as it is.

## Try it in five minutes

1. Start the stack: `docker compose up --build` from the repo root (server + dashboard on :3000),
   and the test chat: `node dev/test-chat/serve.mjs` (:3100).
2. `chrome://extensions` → **Developer mode** → **Load unpacked** → this `extension/` folder.
   (Without the repo: the dashboard's **Browser extension** page, http://localhost:3000/extension,
   offers it as `panopticon-extension.zip` with the same steps; unzip it and load that folder.
   Once it's in the Chrome Web Store, that page shows **Add to Chrome** instead: see `store/`.)
   Then, on http://localhost:3000/extension, pick a seeded employee's email (the field suggests
   them) and click **Connect this browser**: no server address to type. The toolbar badge clears
   when the sensor is online; the dashboard's **Endpoints** page shows a `browser-…` sensor.
   The options page (it opens on install) still enrolls by hand: keep `http://localhost:3000`,
   enter the email, **Save and enroll**. If the server sets `ENROLL_CODE` (decision D3, off in the
   demo), both ask for that code; without it the badge says the server needs one.
3. Open http://localhost:3100, press the **IBAN** sample button, press Enter. The banner shows the
   policy's decision; within 5 s the event is on the dashboard's **Overview** live feed and, if it's
   high or critical, in **Alerts**.
4. On the dashboard's **Policies** page set the employee's department to **Block** and save. Within
   30 s the badge title shows the new policy version; the same paste is now blocked.

Dark/light follows the system. Press **Escape** to dismiss a banner (for a warning that is a "no": the next Enter warns again).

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

Redact masks only the categories the policy lists, in everything it sends (composer, paste, request
bodies, file copies); other categories stay as written, as with the agent (A46). The event's masked
snippet still hides everything it found.

Paste gets the same check: block cancels the paste, redact pastes the masked text, warn and
monitor let it through (the send check decides). A tool in `blocked_ai_tools` never gets this
far: a network rule redirects the tab to `blocked.html`. Opening an AI site sends one
`ai_access` event per tab.

**Files.** A file is checked when the employee attaches it — file picker, drag and drop, or
pasting a file or screenshot — whatever host the site later uploads it to. The attach event is
held (stopped before the site's own handlers), `files.js` reads the file, and the event is then
replayed with the files that may pass, or dropped. `files.js` picks the reader from the file's
first bytes, like the agent's `extract/files.py`: text/CSV/JSON/code, DOCX, XLSX, PPTX (unzipped
in the browser) and PDF (the text layer, decoded through each font's ToUnicode map). The agent's
limits apply: 10 MB per file, 50 MB unzipped, 2000 zip entries, 3 s per file, no XML DOCTYPE.

| Decision | File | Event |
|---|---|---|
| `logged` | attached | `upload` / `logged` (every upload is reported) |
| `warned` | held; banner *Attach anyway* / *Cancel* | `upload` / `warned` when attached anyway |
| `redacted` | a text file is attached as a masked copy; a PDF or Office file can't be rewritten, so it is not attached | `dlp_match` / `redacted` (the contract allows `redacted` on `dlp_match` only, as the agent reports it), or `upload` / `blocked` |
| `blocked` | not attached; banner says why | `upload` / `blocked` |

A file that can't be read — an image (the extension has no OCR), an encrypted or scanned PDF, an
unknown format, over 10 MB — is "a scan that failed", so the policy's **fail mode** decides, as
for the agent: *closed* (the seeded default) blocks it, *open* attaches it and reports
`scanned: false`. To let images through in a demo, set "When a scan fails" to *Allow and report*
on the dashboard's Policies page.

A file with more than 2 million characters of text is read up to that point only (a full scan
would freeze the AI site's tab). Protected data found in that part decides as usual, except that
redact becomes block (a masked copy would lose the unread rest). A clean first part proves nothing
about the rest, so then it is a failed scan and the fail mode decides. Either way the event says
`scanned: false`: the file was never checked in full.

The `upload` event carries the file's name, size and type, `scanned`, and for a file with
protected data the same counts, masked snippet and keyed hash as `dlp_match` (the server scores
it 15 + the data's weight + the tool's risk). Decisions are remembered by the file's SHA-256 for
10 minutes, so the request hook doesn't check or report the same file twice. A redacted file is
remembered with its masked copy: if a request ever carries the original, the masked copy goes in
its place. (An upload that declared the original's exact size beforehand will then fail on the
storage side. That's deliberate: the original never leaves.)

**The backstop.** `hook.js` runs in the page's own world and wraps `fetch`, `XMLHttpRequest` and `WebSocket.send`. Every POST/PUT/PATCH and every WebSocket text message to the **site's own origin** is checked before it leaves (every supported AI site sends prompts to its own origin, so no per-site URL list is needed). Form-encoded bodies (Gemini) are decoded before scanning and re-encoded after masking. JSON bodies are reduced to their string values before scanning (keys and numbers are skipped, so a telemetry float is never a card number) and masked inside those strings only. This catches text that skipped the composer (voice input, "edit message", regenerate) and composers the content script didn't recognise: block → a 403 without touching the network (for `XMLHttpRequest` too: the request finishes with status 403 and its `load`/`loadend` events, so the site's code always hears back); redact → the masked body; warn → the request is held while the banner offers *Send anyway* / *Cancel* (closed or ignored for 2 minutes → not sent); requests held at the same time (a site sending one prompt in two requests) share that one banner and one decision. FormData and binary bodies (Blob, File, ArrayBuffer) are checked too: text fields like a text body, files like an attachment. A File, or FormData holding one, is checked on **any** host (ChatGPT and Gemini upload attachments to storage hosts), everything else only on the site's own origin. Anonymous bytes that aren't text, a PDF or an Office file (protobuf, a chunk of an upload) pass untouched, so the site's own traffic never breaks. A text body is scanned up to 2 million characters, like a file: data found there decides (redact becomes block), and a clean first part of a longer body is a failed scan, so the fail mode decides (padding a prompt is no way round the check; bodies over 25 MB are not read and go straight to the fail mode). Composers inside a web component's shadow root and one-line text inputs get the composer check too. Streamed bodies, binary WebSocket messages and synchronous XHRs (which can't wait for a verdict; sites don't send prompts that way) aren't inspected. The banner never takes keyboard focus, so "Enter again" works and a stray Enter can't press *Send anyway*; its buttons are reachable with Tab, and Escape dismisses it.

**Talking to the server.** `sw.js` does exactly what the desktop agent's `sync.py` does, with
the same four calls, so the server treats both alike (`kind: "extension"`, `os_user` = the work
email, hostname `browser-<id>`). The policy is pulled when the heartbeat answer names a different
version; network rules are rebuilt from it. Events queue in `chrome.storage` and go out in
batches of ≤50, 5 s after the first; failures back off 5 s → 5 min; `429` honours `Retry-After`;
`401` drops the token and re-enrolls. Queue changes run one at a time and a sent batch leaves the
queue by event id, so events reported together, or while a batch is on its way, are never lost,
and only one batch is in flight, so nothing is sent twice.

**Working with the desktop agent.** Every request to an AI domain carries `X-Panopticon-Ext: 1`
(a `declarativeNetRequest` header rule), so the agent's proxy skips what the extension already
handled and nothing is reported twice.

## Privacy

Raw text never leaves the page. The scan runs in the content script; what goes to the service
worker and the server is the contract's `dlp_match` event: categories and counts, a snippet with
every match masked (40 characters of context, ≤160), and `hmac:<sha256>` of the values keyed with
the deployment's `hash_key`. The masking rules, snippet window and hash are the same as the
agent's (`agent/panopticon_agent/events.py`), so repeats match across sensors.

## The download on the dashboard

The dashboard's **Browser extension** page offers this folder as `panopticon-extension.zip`
(`dashboard/public/downloads/`). After changing anything here, rebuild it:
`cd dashboard && npm run pack-extension`, and commit the zip with your change. The dashboard's
`npm test` fails while the zip doesn't match this folder. The zip leaves out `tests/` and `store/`.

**Connect this browser.** `bridge.js` runs only on the dashboard's own addresses
(`http://localhost:3000` and `http://127.0.0.1:3000`, which `docs/TESTING.md` uses, plus the test
ports). It tells the page the extension is there and
whether it's enrolled there, and passes a click on **Connect this browser** (an email, and an
enrollment code if the server asks for one) to `sw.js`. The server address is the page's origin
as Chrome reports it (`sender.origin`), never something the page says, and only the addresses in
`sw.js` `DASHBOARD_ORIGINS` (the same list as the manifest) are accepted. Re-enrolling a browser
already enrolled to another server or as another person asks first (a `confirm` dialog). A
company on its own domain adds that address to both lists.

**Chrome Web Store.** Chrome installs with one click only from its store. `store/` has everything
for an Unlisted listing (texts, privacy policy, screenshots, the steps); `npm run pack-extension
-- --store` builds the upload (no `key`, no test addresses). When the store link is in
`store/links.json`, re-pack: the dashboard shows **Add to Chrome**, with the zip as the fallback.

## Files

| File | Job |
|---|---|
| `manifest.json` | MV3. The fixed `key` gives the same extension id on every machine (`gjbpdfbnbnopdpabinalmnokgomgdpoi`), so the agent's local scan API can trust it. |
| `sw.js` | Service worker: register, heartbeat, policy, event queue, network rules, badge |
| `content.js` | The decision point: paste, send, file attach (picker, drop, paste), hook relay, banner, event building |
| `files.js` | Text out of attached files: text, DOCX/XLSX/PPTX, PDF (port of the agent's `extract/files.py`, no OCR) |
| `sites.js` | Host → tool name, composer and send-button hints, generic send labels. **One line per fix.** |
| `dlp.js` | Tier-1 detectors + checksums, ported line by line from `agent/panopticon_agent/dlp/` |
| `events.js` | Mask, snippet, HMAC, event bodies (port of `events.py`) |
| `policy.js` | `decide()` (port of `policy.py`) and the listed/unlisted split |
| `ui.js` | The banner, in a closed Shadow DOM |
| `hook.js` | MAIN-world fetch / XHR / WebSocket wrapper (the backstop): text, FormData and binary bodies |
| `options.html/js` | Enrollment and status; asks Chrome for access to any server address (pre-granted for `http://localhost:3000` and `http://127.0.0.1:3000`) |
| `blocked.html/js` | Shown for a blocked tool; names the approved alternative |
| `bridge.js` | On the dashboard only: lets its **Connect this browser** button enroll the extension (see above) |
| `store/` | Chrome Web Store listing: texts, privacy policy, screenshots, publishing steps (not in the zip) |
| `tests/` | `node --test tests/` — validators, the shared prompt set, agent parity, masking, hash, policy rules, file reading |
| `tests/parity/` | Rebuilds `tests/agent-parity.json` from the agent's own `scan()` |
| `tests/browser/` | The real extension in Chromium: file picker, drop, paste, the request hook, text prompts |

## Tests

```bash
cd extension && node --test tests/          # unit tests, no browser (Node 22+; files.test.mjs needs the global `navigator`)
node extension/tests/browser/uploads.mjs    # from the repo root; needs the dashboard's Playwright:
                                            # cd dashboard && npm ci && npx playwright install chromium
```

`tests/files.test.mjs` builds DOCX/XLSX/PPTX and PDFs in the test, and reads
`tests/fixtures/chrome-print.pdf`, a real Chromium "print to PDF" (subset fonts, ToUnicode maps,
kerning moves inside numbers). `tests/browser/uploads.mjs` loads the extension into Chromium,
writes a policy into its storage (no server needed) and checks 87 cases on a page that takes
files the way the AI sites do, reading the events back from the extension's queue: uploads,
typed text in warn mode ("Enter again"), `fetch(new Request(…))`, blocked and synchronous XHRs,
the event queue under load (events reported at once, or while a batch is being sent), redact
masking only the policy's categories, files too long to read in full, the options page's
server permission check, and that every banner button is readable in light and dark mode.

`tests/prompts.jsonl` is the shared detection set: one line per prompt with the expected
categories. The agent team can run the same file through their `dlp/` so both sensors stay in
step; a detector change that breaks one side fails a test instead of the demo.

**Same answers as the agent.** `tests/agent-parity.json` holds about 3,200 texts with the matches
the agent's own `scan()` returned for them (category, value, start, end): every text the agent's
DLP tests use, plus seeded random texts mixing numbers, separators, zero-width and full-width
characters and context words. `node --test` checks `dlp.js` gives exactly the same. When the agent
team changes a DLP rule, rebuild the file and port the change until the test passes again:

```bash
bash extension/tests/parity/refresh.sh   # from the repo root; needs python3 + pytest and node (Linux, macOS, WSL)
```

Rules in force (agent T28, T29, T32, T37, T61; `agent/docs/DLP-CHANGES-FOR-EXTENSION.md`): full-width
digits count as digits; cards, IBANs, ΑΦΜ and ΑΜΚΑ may contain the separators listed there and
zero-width characters; **ΑΦΜ and ΑΜΚΑ count only with one of their own words nearby** ("ΑΦΜ",
"VAT", "Tax ID", "ΑΜΚΑ", "SSN", …, within 40 characters before or 20 after), so a bare 9-digit number
is not flagged. Also ported (from the agent code, `dlp/__init__.py`): ΑΦΜ and ΑΜΚΑ in **any grouping**
with one kind of separator (T37, A125); a context word followed by a dot and a letter, or by a digit
that isn't the number's own, doesn't count (T61, B65); an API key may not start right after a letter
or digit even through zero-width characters (T37).

Since Thu 19 Nov also the agent's evasion rules (T35, T37, T58, T61): every text is also read
**percent-decoded**, **base64-decoded** and with **look-alike characters** turned back ("4lll llll …",
"ΑΦΜ l23456783", Greek or Cyrillic letters in an IBAN or key), and what's found there is masked over
the encoded form; API keys may hold zero-width characters; a random-looking token right after "key",
"secret", "token" or "password" is an API key even without a known prefix (masked with nothing
visible at the start); "a@2x.png", "git@github.com:…" and local parts like ".jane" are not emails;
a card or IBAN typed as an email's name still counts; an IBAN starting inside an IBAN-shaped
reference is found. Not ported: codenames and document fingerprints (the contract lets the extension
ignore them) and the agent's windowed search of long number runs (same results; it only keeps
Python's proxy responsive). Checked against the agent's own `scan()`: `tests/agent-parity.json`
(5,316 cases), plus 90,000+ fuzz texts aimed at these rules, 0 differences.

**Not ported yet** (the agent has them, the extension doesn't): the extra readings of a text —
look-alike letters, percent-decoding, base64 (T37, T61); unknown API keys by entropy and zero-width
characters inside keys (T58, T37); a card or IBAN inside an email kept (A122); the categories
`address`, `codename`, `confidential_doc` (T55–T57; the contract says the extension may ignore them).
`tests/agent-parity.json` was last re-scored with the agent on `main` (18 Nov) over the existing texts;
a full `refresh.sh` (needs pytest) would add the agent's newer test texts and show those gaps.

## What is verified and what isn't

- **Verified:** the test chat (`dev/test-chat/`), detection and masking (tests), the server calls
  (same contract the agent and `check-api` use), file attach and upload paths in Chromium
  (`tests/browser/`, a page built like the AI sites, not the live sites).
- **File uploads on the live sites:** the replayed attach events are untrusted (`isTrusted: false`).
  React, ProseMirror and common drop zones accept them, but a site that checks `isTrusted` would
  ignore the replay: the file is then simply not attached (never sent unchecked). Test one upload
  per site with **Debug log** on.
- **Unverified on the live sites:** ChatGPT, Claude, Gemini, Copilot, Perplexity, DeepSeek, Mistral. The extension doesn't depend on exact selectors (it finds the composer from where you type, the send button from generic "send"/"submit" labels, and the hook checks every request to the site), but each site needs one real test. Turn on **Debug log** on the options page and read the `[Panopticon]` lines in the site's console; a selector fix is one line in `sites.js`.
- **Not in this version:** text in images (OCR) and scanned PDFs, using the agent's local scan API
  on `127.0.0.1:8897` when the agent is installed, streamed request bodies, binary WebSocket
  messages, the optional "why do you need this?" box.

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
