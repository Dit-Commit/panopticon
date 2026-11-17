// Browser check of the extension's file paths, with the real extension loaded in Chromium:
// file picker, drag and drop, paste, the request hook (FormData, cross-host PUT, raw bytes) and
// text prompts, in block / redact / warn modes and with fail_mode open and closed.
// No server needed: a policy is written into the extension's storage, and the events it would
// send are read back from its queue.
//
//   cd dashboard && npm ci && npx playwright install chromium   (once; Playwright lives there)
//   node extension/tests/browser/uploads.mjs
//
// Uses ports 3100 (a host the extension runs on) and 3101 (a second "storage" host).
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = resolve(here, '../../..');
const ext = join(repo, 'extension');
const require = createRequire(repo + '/dashboard/package.json');
const { chromium } = require('@playwright/test');
const page_html = readFileSync(join(here, 'page.html'));

// Echo servers: what arrived (size + whether the raw card number is in it).
const received = [];
const echo = (req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('latin1');
    const info = { path: req.url, bytes: body.length, rawCard: body.includes('4111 1111 1111 1111'), masked: body.includes('**** **** **** 1111') };
    received.push(info);
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'PUT, POST', 'Content-Type': 'application/json' });
    res.end(JSON.stringify(info));
  });
};
const s1 = createServer((req, res) => {
  if (req.method === 'GET') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(page_html);
  echo(req, res);
}).listen(3100);
const s2 = createServer((req, res) => {
  if (req.method === 'OPTIONS') return res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'PUT, POST', 'Access-Control-Allow-Headers': '*' }).end();
  echo(req, res);
}).listen(3101);

const ctx = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');

const policy = (mode, fail_mode = 'open') => ({
  policy_version: 7, mode, fail_mode, allowed_ai_tools: [], blocked_ai_tools: [],
  dlp_categories: ['iban', 'credit_card', 'afm', 'amka', 'api_key'], ai_tool_domains: {},
  heartbeat_seconds: 30, coach_message: 'Client data must not go into AI tools.', approved_alternative: null,
});
const setPolicy = (p) => sw.evaluate(async (p) => {
  await chrome.storage.local.set({ policy: p, hash_key: '00'.repeat(32), agent_id: '11111111-1111-4111-a111-111111111111', debug: true, queue: [] });
}, p);
const queue = () => sw.evaluate(async () => ((await chrome.storage.local.get('queue')).queue || []).filter((e) => e.event_type !== 'ai_access'));

const page = await ctx.newPage();
const logs = [];
page.on('console', (m) => logs.push(m.text()));
const fresh = async (p) => {
  await setPolicy(p);
  await page.goto('http://localhost:3100/');
  await page.waitForTimeout(400);
};
const got = () => page.evaluate(() => JSON.parse(JSON.stringify(window.got)));
const file = (name, text, type = 'text/plain') => ({ name, mimeType: type, buffer: Buffer.from(text) });
const SECRET = 'name,card\nMaria,4111 1111 1111 1111\n';
const results = [];
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + JSON.stringify(detail)}`);

// 1. block mode: picker with a clean file and a secret file → only the clean one reaches the site.
await fresh(policy('block'));
await page.setInputFiles('#f', [file('clean.txt', 'hello world'), file('secret.csv', SECRET, 'text/csv')]);
await page.waitForTimeout(800);
let g = await got();
check('block: picker passes only the clean file', g.change.length === 1 && g.change[0].length === 1 && g.change[0][0].startsWith('clean.txt'), g);
let q = await queue();
check('block: two upload events (logged + blocked)', q.length === 2 && q.some((e) => e.action_taken === 'blocked' && e.upload.file_name === 'secret.csv' && e.dlp_matches[0].category === 'credit_card') && q.some((e) => e.action_taken === 'logged'), q);
check('block: no raw value in any event', !JSON.stringify(q).includes('4111 1111 1111 1111'), q.map((e) => e.redacted_snippet));

// 2. block mode: drop a secret PDF (the Chrome fixture) → drop replaced by dragleave.
await fresh(policy('block'));
const pdf = readFileSync(join(ext, 'tests/fixtures/chrome-print.pdf'));
const dt = await page.evaluateHandle((b64) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const d = new DataTransfer();
  d.items.add(new File([bytes], 'clients.pdf', { type: 'application/pdf' }));
  return d;
}, pdf.toString('base64'));
await page.dispatchEvent('#zone', 'drop', { dataTransfer: dt });
await page.waitForTimeout(1200);
g = await got();
check('block: dropped PDF with card/IBAN never reaches the page', g.drop.length === 0 && g.dragleave >= 1, g);
q = await queue();
check('block: PDF upload event lists its data', q.length === 1 && q[0].upload.scanned === true && q[0].dlp_matches.map((m) => m.category).sort().join() === 'afm,credit_card,iban', q);

// 3. redact mode: picker with a secret text file → the site gets a masked copy; uploading it sends masked bytes.
await fresh(policy('redact'));
await page.setInputFiles('#f', [file('secret.txt', SECRET)]);
await page.waitForTimeout(800);
g = await got();
check('redact: site receives one file', g.change.length === 1 && g.change[0][0].startsWith('secret.txt'), g);
const status = await page.evaluate(() => window.uploadForm(document.getElementById('f').files[0]));
await page.waitForTimeout(300);
const last = received.at(-1);
check('redact: uploaded bytes are masked, raw card absent', status === 200 && last.masked && !last.rawCard, last);

// 4. warn mode: paste a secret file → banner; Enter = "Attach anyway" → site gets the paste.
await fresh(policy('warn'));
await page.click('#composer');
await page.evaluate(() => {
  const d = new DataTransfer();
  d.items.add(new File(['card 4111 1111 1111 1111'], 'pasted.txt', { type: 'text/plain' }));
  document.getElementById('composer').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
});
await page.waitForTimeout(600);
g = await got();
check('warn: paste held until the employee decides', g.paste.length === 0, g);
await page.keyboard.press('Enter'); // the banner focuses "Attach anyway"
await page.waitForTimeout(400);
g = await got();
check('warn: "Attach anyway" replays the paste', g.paste.length === 1 && g.paste[0][0].startsWith('pasted.txt'), g);
q = await queue();
check('warn: one upload event, warned', q.length === 1 && q[0].action_taken === 'warned', q);

// 5. fail closed: an image can't be read → blocked; fail open → passes as scanned:false.
await fresh(policy('warn', 'closed'));
const png = { name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0]) };
await page.setInputFiles('#f', [png]);
await page.waitForTimeout(600);
g = await got();
q = await queue();
check('fail closed: image not attached, reported blocked/scanned:false', g.change.length === 0 && q[0]?.action_taken === 'blocked' && q[0].upload.scanned === false, { g, q });
await fresh(policy('warn', 'open'));
await page.setInputFiles('#f', [png]);
await page.waitForTimeout(600);
g = await got();
q = await queue();
check('fail open: image attached, logged/scanned:false', g.change.length === 1 && q[0]?.action_taken === 'logged' && q[0].upload.scanned === false, { g, q });

// 6. hook backstop: a file the page uploads without attaching (cross-origin PUT) is checked; a file already decided is not checked twice.
await fresh(policy('block'));
const putStatus = await page.evaluate(() => window.uploadPut(new File(['card 4111 1111 1111 1111'], 'direct.txt', { type: 'text/plain' })));
q = await queue();
check('hook: cross-origin PUT of a secret file → 403, nothing arrives', putStatus === 403 && !received.some((r) => r.path === '/blob' && r.rawCard), { putStatus, q });
check('hook: one upload event, blocked', q.length === 1 && q[0].event_type === 'upload' && q[0].action_taken === 'blocked', q);

await fresh(policy('block'));
await page.setInputFiles('#f', [file('ok.txt', 'nothing here')]);
await page.waitForTimeout(500);
const okStatus = await page.evaluate(() => window.uploadForm(document.getElementById('f').files[0]));
q = await queue();
check('hook: attached clean file uploads (200) with one event, not two', okStatus === 200 && q.length === 1, { okStatus, q });

// 7. anonymous binary (protobuf-like) on the same origin passes untouched, even with fail closed.
await fresh(policy('block', 'closed'));
const rpc = await page.evaluate(() => window.uploadBytes(new Uint8Array([0, 1, 2, 3, 255, 0, 7])));
q = await queue();
check('hook: anonymous binary passes, no event', rpc === 200 && q.length === 0, { rpc, q });

// 8. text prompts (unchanged behaviour): JSON with a card → 403 in block mode; a clean prompt and analytics to other hosts pass.
await fresh(policy('block'));
const textStatus = await page.evaluate(async () => {
  const bad = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: ['my card 4111 1111 1111 1111'] }) });
  const ok = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: ['hello'], t: 2.4123456789017587 }) });
  const other = await fetch('http://127.0.0.1:3101/analytics', { method: 'POST', body: 'card 4111 1111 1111 1111' });
  return [bad.status, ok.status, other.status];
});
check('text: secret JSON prompt blocked (403), clean prompt + telemetry float pass, other hosts untouched', textStatus.join() === '403,200,200', textStatus);
q = await queue();
check('text: one dlp_match event, blocked', q.length === 1 && q[0].event_type === 'dlp_match' && q[0].action_taken === 'blocked', q);

console.log(results.join('\n'));
process.exitCode = results.some((r) => r.startsWith('FAIL')) ? 1 : 0;
const errors = logs.filter((l) => /error|exception/i.test(l));
if (errors.length) console.log('console errors:', errors.slice(0, 5));
await ctx.close();
s1.close();
s2.close();
