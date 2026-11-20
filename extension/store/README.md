# Publishing the extension in the Chrome Web Store

<!-- nav -->
[Overview](../../README.md) · [Desktop agent](../../agent/README.md) · [Extension](../../extension/README.md) · [EDR](../../edr/README.md) · [Server](../../server/README.md) · [Dashboard](../../dashboard/README.md) · [Contract](../../contract/README.md) · [Testing](../../docs/TESTING.md) · [All docs](../../README.md#documentation-map)

Why: Chrome installs extensions with one click ("Add to Chrome") only from its Web Store. Any
other way needs Developer mode and "Load unpacked". Published as **Unlisted**, it doesn't appear in
search; only people with the link can install it. The dashboard's Browser extension page then shows
an **Add to Chrome** button, with the zip kept as the fallback.

| File | What it is |
|---|---|
| `listing.md` | Every text field of the store form, ready to copy (summary, description, single purpose, permission justifications, data usage) |
| `privacy-policy.md` | The privacy policy the store requires a public link to |
| `screenshots/` | Four 1280×800 screenshots and the 440×280 promo tile (`node extension/store/screenshots.mjs` remakes them) |
| `demo-chat.html` | The neutral chat page the screenshots use |
| `links.json` | Where it's published: paste the store link here when it's live (step 6) |
| `build/` | The upload, made in step 2 (not committed) |

## Steps

1. **Developer account** (once, about 10 minutes): https://chrome.google.com/webstore/devconsole,
   sign in with the Google account that should own the extension, accept the agreement, pay the
   one-time **US$5** registration fee. A team account is better than a personal one: anyone added
   to it can publish updates.

2. **Build the upload:**
   ```bash
   cd dashboard
   npm run pack-extension -- --store
   ```
   It writes `extension/store/build/panopticon-extension-chrome-web-store.zip`: the extension
   without the development-only parts (the `key` field, which the store refuses, and the test
   addresses). The build stops with a message if something would break a store limit.

3. **Make the privacy policy public.** The store needs a link anyone can open. Either:
   - if the GitHub repository is public: the link to `extension/store/privacy-policy.md` on GitHub;
   - otherwise paste the file into a public page you control (a GitHub Gist, Google Docs with
     "Anyone with the link", or GitHub Pages).
   First fill in the contact line at the bottom of the file.

4. **Create the item:** in the developer console, **New item** → upload the zip from step 2.
   Then fill in the tabs from `listing.md`: Store listing (description, category, screenshots,
   promo tile, icon), Privacy practices (single purpose, each permission, remote code: No, data
   usage, privacy policy link), Distribution (**Unlisted**).

5. **Submit for review.** Google reviews it, often within 1–3 days and sometimes longer; an
   extension that reads pages on AI sites can get a closer look. You get an email when it's
   published (or what to change). Until then the zip on the dashboard keeps working.

6. **Put the link on the dashboard:** copy the item's store address (it looks like
   `https://chromewebstore.google.com/detail/panopticon/<32 letters>`) into `links.json`:
   ```json
   { "chrome_web_store_url": "https://chromewebstore.google.com/detail/panopticon/…" }
   ```
   then `cd dashboard && npm run pack-extension`, and commit. The Browser extension page now
   offers **Add to Chrome** first.

## Updating it later

Raise `"version"` in `extension/manifest.json` (the store refuses an upload with the same
version), run steps 2 and 4 (**Package → Upload new package** on the existing item), submit. Users
get the update automatically.

## Notes

- The store signs the extension with its own key, so the published extension has a different ID
  than the one loaded from the zip. Nothing depends on the ID: "Connect this browser" finds the
  extension on the page itself.
- Microsoft Edge can install it from the Chrome Web Store after the user allows "extensions from
  other stores". Edge Add-ons (https://partner.microsoft.com/dashboard/microsoftedge) is a
  separate, free submission of the same zip, if you want a native Edge listing.
- A company would not use the store link at all: Chrome and Edge install a store extension on every
  managed laptop through Group Policy (`ExtensionInstallForcelist`), with nothing for employees to do.
