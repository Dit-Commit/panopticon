# Panopticon browser extension (Chrome / Edge)

<!-- nav -->
[Overview](../README.md) · [Desktop agent](../agent/README.md) · **Extension** · [EDR](../edr/README.md) · [Server](../server/README.md) · [Dashboard](../dashboard/README.md) · [Contract](../contract/README.md) · [Testing](../docs/TESTING.md) · [All docs](../README.md#documentation-map)

Checks what an employee is about to send to an AI site (typed, pasted or attached) **inside the
page, before it leaves the browser**. Following the company policy, it logs, warns, masks or
blocks the data, then reports a masked event to the Panopticon server. Manifest V3, plain
JavaScript, no dependencies, **no build step**.

![The extension warns before an IBAN is sent to an AI chat](store/screenshots/1-warn.jpg)

**[▶ Watch the 75-second demo](../docs/assets/extension-demo.mp4)**: connect the browser from the dashboard,
paste an IBAN into an AI chat, see the warning, then the masked event in **Logs**.

| | |
|---|---|
| **Sites** | ChatGPT, Claude, Gemini, Microsoft Copilot, Perplexity, DeepSeek, Mistral |
| **Finds** | Card numbers (Luhn), IBANs (ISO 13616), ΑΦΜ and ΑΜΚΑ, API keys, email addresses, including disguised ones: spaces, zero-width or look-alike characters, percent-encoding, base64 |
| **Reads files** | Text, CSV, JSON, code, Word, Excel, PowerPoint and PDF, in the browser |
| **Speed** | About 1 ms per message |
| **Sends to the server** | Category, count, masked snippet (`GR16 **** **** **** 0695`) and a keyed hash. Never the text. |

## Install

With the stack running (`docker compose up --build` from the repo root):

1. Open the dashboard's **Browser extension** page, **http://127.0.0.1:3000/extension**, and
   download `panopticon-extension.zip`. Unzip it.
2. Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**, click
   **Load unpacked** and choose the unzipped folder. From a clone, you can load this `extension/`
   folder instead.
3. Reload the dashboard page, enter a work email and click **Connect this browser**. For the demo,
   `netemployee7@example.com` (a seeded person) works. You don't need to type a server address.
   The toolbar badge clears, and the browser appears under **Devices**.

With login on (the default), people are shown as pseudonyms, so the page can't suggest an email. To
find a real person's email, sign in as a **reviewer**, open **People**, pick the person and click
**Reveal name**. Every reveal is logged. Once the extension is in the Chrome Web Store, the same page shows **Add to Chrome** instead
of the zip ([`store/README.md`](store/README.md)).

## Try it

1. Copy a test value from the dashboard's extension page, for example
   `Pay invoice 2291 to GR16 0110 1250 0000 0001 2300 695 by Friday.`
2. Paste it into ChatGPT or Claude and press Enter. The banner shows the policy's decision.
3. Within about 5 s the event is on the dashboard (**Home** and **Logs**; high-risk ones also open
   an incident in **Inbox**).
4. On **Policies**, set the person's department to **Block** and save. Within 30 s the same paste
   is blocked.

No AI account at hand? `node dev/test-chat/serve.mjs` starts a local test chat on
http://127.0.0.1:3100 with sample buttons.

## How it works

<p align="center"><img src="../docs/assets/diagrams/extension-flow.svg" alt="Browser extension: in the AI site tab, hook.js in the page world wraps fetch, XHR and WebSocket and asks content.js for a verdict over postMessage; content.js scans (dlp.js), decides (policy.js), masks (events.js) and shows a banner (ui.js); the service worker sw.js queues events and sends them to the server with a bearer token" width="100%"></p>

<details><summary>Text version</summary>

```
AI site tab ──────────────────────────────────────────────────────────┐
│  page world            isolated world (content scripts)             │
│  ┌─────────┐  postMessage  ┌──────────────────────────────────────┐ │
│  │ hook.js │◄────────────►│ content.js                            │ │
│  │ wraps   │   verdict     │  paste / Enter / Send click (capture) │ │
│  │ fetch,  │               │  dlp.js     scan(text) → matches      │ │
│  │ XHR, WS │               │  policy.js  decide() → action         │ │
│  └─────────┘               │  events.js  mask, snippet, HMAC       │ │
│                            │  ui.js      banner (Shadow DOM)       │ │
│                            └───────────────┬──────────────────────┘ │
└────────────────────────────────────────────│────────────────────────┘
                                             ▼ chrome.runtime.sendMessage
                      sw.js (service worker): register · heartbeat · policy · event queue
                                             ▼ fetch, bearer token, batched
                               Panopticon server /api/ (same contract as the desktop agent)
```

</details>

| Policy decision | What the employee sees |
|---|---|
| **Log** | Nothing. The event is recorded. |
| **Warn** | The send stops, and a banner names the data. Pressing Enter again sends it anyway. |
| **Redact** | The sensitive values are masked in the message, and the rest is sent. |
| **Block** | The send stops, and the banner shows the policy's message and the approved AI tool. |

Pastes and file attachments get the same check. A tool the company has blocked outright redirects to a
page that names the approved alternative. A second layer (`hook.js`) checks the page's outgoing
requests, so text that skips the composer (voice input, edit, regenerate) is caught too. Policy
changes on the dashboard reach the extension within about 30 s, with no reinstall.

## Privacy

The text and files are checked in the page and **never sent anywhere by the extension**. The
company's own server receives only what kind of data was found, how many, a masked extract and a
keyed one-way hash. Nothing goes to the developers or any third party, and there is no analytics or
tracking code. Full policy: [`store/privacy-policy.md`](store/privacy-policy.md).

## Status

| | |
|---|---|
| **Verified** | Detection and masking (unit tests), the server calls, file attach and upload paths in a real Chromium, the local test chat, and by hand on ChatGPT and Claude (Fri 20 Nov) |
| **Same answers as the desktop agent** | 5,316 texts checked against the agent's own detector, with 0 differences |
| **Not yet tested by hand** | Gemini, Copilot, Perplexity, DeepSeek, Mistral. The extension finds the composer and send button without fixed selectors, and the request check is a backstop, but each site needs one real test. A fix is one line in `sites.js`. |
| **Not in this version** | Text inside images (OCR) and scanned PDFs, streamed request bodies |

## Tests

```bash
cd extension && node --test tests/          # 61 unit tests, no browser (Node 22+)
node extension/tests/browser/uploads.mjs    # 94 checks with the real extension in Chromium (from the repo root;
                                            # needs the dashboard's Playwright: cd dashboard && npm ci)
```

## More

- [`docs/DETAILS.md`](docs/DETAILS.md): every decision path, file handling, the request backstop,
  server sync, the file map, the detection rules, and how IT would deploy it to every laptop by
  Group Policy
- [`store/`](store/): Chrome Web Store listing, privacy policy, screenshots
- [`../docs/TESTING.md`](../docs/TESTING.md#4-the-browser-extension): step-by-step testing guide
