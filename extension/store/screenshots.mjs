// Makes the Chrome Web Store images in store/screenshots/ with the real extension in Chromium:
// four 1280×800 screenshots (warn, a blocked upload, redact, the settings page) and the 440×280
// small promo tile. JPEG: the store wants 24-bit images with no transparency.
//
//   cd dashboard && npm ci && npx playwright install chromium   (once; Playwright lives there)
//   node extension/store/screenshots.mjs
//
// No server needed: a policy is written into the extension's storage, as in tests/browser.
// The chat is store/demo-chat.html, a neutral page served on :3100 (an address the extension
// runs on for its tests), not a real AI site.
import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = resolve(here, '../..');
const ext = join(repo, 'extension');
const out = join(here, 'screenshots');
mkdirSync(out, { recursive: true });
const require = createRequire(join(repo, 'dashboard', 'package.json'));
const { chromium } = require('@playwright/test');

const chat = readFileSync(join(here, 'demo-chat.html'));
const server = createServer((req, res) => {
  if (req.method === 'GET') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(chat);
  res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
}).listen(3100);

const ctx = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
  colorScheme: 'light',
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const id = new URL(sw.url()).host;

const policy = (mode) => ({
  policy_version: 12, mode, fail_mode: 'closed', allowed_ai_tools: ['Microsoft Copilot'], blocked_ai_tools: [],
  dlp_categories: ['iban', 'credit_card', 'afm', 'amka', 'api_key'], ai_tool_domains: {}, heartbeat_seconds: 30,
  coach_message: 'Client and payment data must not go into public AI tools.', approved_alternative: 'Microsoft Copilot',
});
const enrolled = {
  agent_id: '7c1e2d4a-5b6f-4a8b-9c0d-1e2f3a4b5c6d', hash_key: '00'.repeat(32), server_url: 'http://localhost:3000',
  employee_email: 'maria.papadopoulou@example.com', employee_id: '11111111-2222-4333-8444-555555555555', hostname: 'browser-4f2a9c',
  status: 'ok', status_detail: 'enrolled', status_at: Date.now(), enrolled_at: Date.now() - 86_400_000, last_heartbeat_at: Date.now() - 12_000,
  last_sent_at: Date.now() - 40_000, policy_at: Date.now() - 300_000, queue: [],
};
const setPolicy = (mode) => sw.evaluate(async ({ p, e }) => chrome.storage.local.set({ ...e, policy: p, policy_version: p.policy_version }), { p: policy(mode), e: enrolled });

const page = await ctx.newPage();
async function freshChat(mode) {
  await setPolicy(mode);
  await page.goto('http://localhost:3100/');
  await page.waitForTimeout(500);
}
const shot = async (name) => {
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, name), type: 'jpeg', quality: 92 });
  console.log('wrote', name);
};

// 1. Warn: an IBAN in a message.
await freshChat('warn');
await page.fill('#prompt', 'Draft a payment reminder for invoice 2291: €4,800 to GR16 0110 1250 0000 0001 2300 695, due Friday.');
await page.press('#prompt', 'Enter');
await shot('1-warn.jpg');

// 2. Block: a spreadsheet of customers attached.
await freshChat('block');
await page.setInputFiles('#f', [{ name: 'customers-q4.csv', mimeType: 'text/csv', buffer: Buffer.from('name,card,iban\nMaria,4111 1111 1111 1111,GR16 0110 1250 0000 0001 2300 695\n') }]);
await page.waitForTimeout(900);
await page.fill('#prompt', 'Summarise the attached customer list.');
await shot('2-block-upload.jpg');

// 3. Redact: a card number masked before sending.
await freshChat('redact');
await page.fill('#prompt', 'Why was this payment declined? Card 4111 1111 1111 1111, expiry 09/28.');
await page.press('#prompt', 'Enter');
await shot('3-redact.jpg');

// 4. The settings page, enrolled, with the default policy (warn).
await setPolicy('warn');
await page.goto(`chrome-extension://${id}/options.html`);
await page.waitForTimeout(800);
await shot('4-settings.jpg');

// Small promo tile, 440×280: the icon, the name, one line.
const icon = readFileSync(join(ext, 'icons', '128.png')).toString('base64');
const tile = await ctx.newPage();
await tile.setViewportSize({ width: 440, height: 280 });
await tile.setContent(`<body style="margin:0;width:440px;height:280px;display:flex;flex-direction:column;justify-content:center;gap:14px;padding:0 36px;box-sizing:border-box;background:linear-gradient(135deg,#312e81,#4f46e5);color:#fff;font-family:system-ui,'Segoe UI',sans-serif">
  <div style="display:flex;align-items:center;gap:14px"><img src="data:image/png;base64,${icon}" width="56" height="56" style="background:#fff;border-radius:14px;padding:6px"><span style="font-size:34px;font-weight:700">Panopticon</span></div>
  <div style="font-size:19px;line-height:1.35;opacity:.95">Keeps company data out of AI chats: warns, masks or blocks before anything leaves the browser.</div></body>`);
await tile.screenshot({ path: join(out, 'promo-small.jpg'), type: 'jpeg', quality: 92 });
console.log('wrote promo-small.jpg');

await ctx.close();
server.close();
