# Chrome Web Store listing: what to paste into each field

Copy each block into the field of the same name in the Chrome Web Store Developer Dashboard
(https://chrome.google.com/webstore/devconsole). The steps around it: `README.md` in this folder.

---

## Store listing tab

**Name** (from the manifest, not editable here): Panopticon

**Summary** (shown under the name; max 132 characters):

```
Stops sensitive company data before it reaches AI tools: warns, masks or blocks card numbers, IBANs, IDs and API keys.
```

**Description:**

```
Panopticon keeps company data out of AI chats.

When an employee types, pastes or uploads something into ChatGPT, Claude, Gemini, Microsoft Copilot, Perplexity, DeepSeek or Mistral, Panopticon checks it against the company's data policy before it leaves the browser, and then:
• lets it through and records it,
• warns ("this message contains an IBAN") and lets the employee decide,
• masks the sensitive values (GR16 **** **** **** 0695) and sends the rest, or
• blocks it, and names the company's approved AI tool instead.

It finds card numbers (checked with the Luhn checksum), IBANs (checked with the ISO 13616 check digits), Greek tax numbers (ΑΦΜ) and social security numbers (ΑΜΚΑ), API keys and email addresses, also when they are hidden with spaces, look-alike letters, percent-encoding or base64. It reads Word, Excel, PowerPoint, PDF and text files when they are attached.

Privacy first: the text and the files never leave the computer. The company's own Panopticon server receives only what kind of data was found, a masked extract and a one-way hash. Nothing goes to the developers or to any third party.

For companies running a Panopticon server. After installing, open your company's Panopticon dashboard and click "Connect this browser", or enter the server address and your work email on the extension's settings page.
```

**Category:** Productivity → Workflow & Planning (or Tools)

**Language:** English

**Graphics:** upload from `screenshots/` (run `node extension/store/screenshots.mjs` first):
- Store icon: `extension/icons/128.png`
- Screenshots (1280×800): `1-warn.jpg`, `2-block-upload.jpg`, `3-redact.jpg`, `4-settings.jpg`
- Small promo tile (440×280): `promo-small.jpg`

---

## Privacy practices tab

**Single purpose:**

```
Prevent company data loss to AI tools: check what is sent to AI websites against the company's data policy, and warn, mask or block sensitive data.
```

**Permission justifications:**

- **storage**:
  ```
  Keeps the enrollment (company server address, work email, device name, access token), the company's current data policy, and events waiting to be sent to the company's server.
  ```
- **alarms**:
  ```
  Every 30 seconds: tells the company's server the extension is running, picks up policy changes, and sends queued events. A service worker can't keep its own timers, so an alarm is used.
  ```
- **declarativeNetRequest**:
  ```
  Two network rules built from the company's policy: a header on requests to AI websites, so the company's desktop agent doesn't report the same request twice; and redirecting an AI website the company has blocked to a page that explains why and names the approved tool.
  ```
- **Host permissions** (the AI websites, http://localhost:3000 and http://127.0.0.1:3000):
  ```
  On the AI websites the extension reads the message or file the user is about to send, to apply the company's data policy before it leaves the browser. http://localhost:3000 and http://127.0.0.1:3000 are the default address of the company's Panopticon server (dashboard and API, written both ways), which the extension enrolls with and reports to. On that dashboard a small script lets the page's "Connect this browser" button enroll the extension; it only answers the dashboard page itself and uses the page's own address as the server.
  ```
- **Optional host permissions** (http://*/*, https://*/*):
  ```
  Requested only when the company's Panopticon server runs at another address, for that one address, when the user enrolls on the settings page. Never requested otherwise.
  ```

**Remote code:** No, I am not using remote code. (All code is in the package; the policy the server sends is data, never code.)

**Data usage:** tick
- Personally identifiable information: the work email entered at enrollment.
- Website content: masked extracts and counts of sensitive data found in what is sent to AI websites.

and certify all three:
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL:** the public address of `privacy-policy.md` (see README.md, step 3).

---

## Distribution tab

- **Visibility: Unlisted.** Only people with the link can install it; it doesn't appear in search.
- Regions: all regions.
