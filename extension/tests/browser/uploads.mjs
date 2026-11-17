// Browser check of the extension, loaded for real in Chromium: file picker, drag and drop,
// paste, the request hook (FormData, cross-host PUT, raw bytes, fetch(new Request), XHR) and
// text prompts, in block / redact / warn modes and with fail_mode open and closed, plus the
// service worker's event queue under load.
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
// The server's POST /api/events for the queue checks: answers like the real one, but slowly
// (600 ms), so new events can arrive while a batch is on its way.
const serverEvents = [];
const eventsApi = (req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const batch = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    setTimeout(() => {
      serverEvents.push(...batch.map((e) => e.event_id));
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ accepted: batch.length, rejected: [] }));
    }, 600);
  });
};
const s1 = createServer((req, res) => {
  if (req.method === 'GET') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(page_html);
  if (req.url === '/api/events') return eventsApi(req, res);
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
const focusAfterBanner = await page.evaluate(() => document.activeElement && document.activeElement.id);
check('warn: the banner leaves focus where the employee was typing', focusAfterBanner === 'composer', focusAfterBanner);
// Keyboard path to the banner: Tab reaches its first button ("Attach anyway"), Enter presses it.
await page.keyboard.press('Tab');
await page.keyboard.press('Enter');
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

// 9. warn mode, typed text: Enter → held with a banner, focus stays in the composer;
//    Enter again → sent ("send anyway"), one warned event.
await fresh(policy('warn'));
await page.click('#composer');
await page.evaluate(() => { document.getElementById('composer').textContent = 'Pay GR16 0110 1250 0000 0001 2300 695 today'; });
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
g = await got();
const focusAfterWarn = await page.evaluate(() => document.activeElement && document.activeElement.id);
check('warn text: first Enter is held, focus stays in the composer', g.sends.length === 0 && focusAfterWarn === 'composer', { sends: g.sends, focusAfterWarn });
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
g = await got();
check('warn text: second Enter sends anyway', g.sends.length === 1 && g.sends[0].includes('GR16'), g.sends);
q = await queue();
check('warn text: one dlp_match event, warned', q.length === 1 && q[0].event_type === 'dlp_match' && q[0].action_taken === 'warned', q);

// 10. fetch(new Request(...)) with a body: works when clean, blocked or masked when not.
await fresh(policy('block'));
let fr = await page.evaluate(async () => [await window.fetchRequest('hello'), await window.fetchRequest('my card 4111 1111 1111 1111')]);
check('fetch(new Request): clean prompt goes through (200)', fr[0].status === 200, fr[0]);
check('fetch(new Request): secret prompt blocked (403)', fr[1].status === 403 && /Blocked by Panopticon/.test(fr[1].body), fr[1]);
await fresh(policy('redact'));
const sentBefore = received.length;
fr = await page.evaluate(() => window.fetchRequest('my card 4111 1111 1111 1111'));
const chatSent = received.slice(sentBefore).find((r) => r.path === '/api/chat');
check('fetch(new Request): redact sends the masked body', fr.status === 200 && chatSent && chatSent.masked && !chatSent.rawCard, { fr, chatSent });

// 11. XMLHttpRequest: a blocked request settles like a 403 from the server (it used to hang);
//     clean and synchronous requests are untouched.
await fresh(policy('block'));
const xb = await page.evaluate(() => window.xhrPost('my card 4111 1111 1111 1111'));
check('xhr: blocked request settles as 403 (readystatechange, load, loadend; onload runs)',
  !xb.hang && xb.status === 403 && xb.readyState === 4 && xb.events.slice(-3).join() === 'readystatechange,load,loadend' &&
  !xb.events.includes('error') && xb.viaProperty && /Blocked by Panopticon/.test(xb.text) && xb.contentType === 'application/json', xb);
const xj = await page.evaluate(() => window.xhrPost('my card 4111 1111 1111 1111', { responseType: 'json' }));
check('xhr: blocked request with responseType json gets the error object', !xj.hang && xj.status === 403 && xj.json && /Blocked by Panopticon/.test(xj.json.error), xj);
const xc = await page.evaluate(() => window.xhrPost('hello'));
check('xhr: clean request goes through (200)', !xc.hang && xc.status === 200, xc);
const xs = await page.evaluate(() => window.xhrPost('hello', { sync: true }));
check('xhr: synchronous request still answers when send() returns', xs.status === 200 && xs.readyState === 4, xs);
q = await queue();
check('xhr: two blocked dlp_match events', q.length === 2 && q.every((e) => e.event_type === 'dlp_match' && e.action_taken === 'blocked'), q);

// 12. Event queue (sw.js): many events at once are all kept; events queued while a batch is
//     on its way survive; nothing is sent twice. Driven the way content.js drives it: an
//     extension page sends {type:'event'} messages; {type:'tick'} makes the worker send.
await setPolicy(policy('block'));
const extId = new URL(sw.url()).host;
const extPage = await ctx.newPage();
await extPage.goto(`chrome-extension://${extId}/options.html`);
const burst = await extPage.evaluate(async () => {
  await Promise.all(Array.from({ length: 30 }, (_, i) => chrome.runtime.sendMessage({ type: 'event', event: { event_type: 'dlp_match', n: i } })));
  const q = (await chrome.storage.local.get('queue')).queue || [];
  return { length: q.length, distinct: new Set(q.map((e) => e.n)).size };
});
check('queue: 30 events reported at once are all kept', burst.length === 30 && burst.distinct === 30, burst);

// Enrolled against the fake server on :3100 (its /api/events answers after 600 ms).
await sw.evaluate(() => chrome.storage.local.set({
  queue: [], token: 't'.repeat(40), employee_email: 'test@example.com', server_url: 'http://localhost:3100', queue_next_try: 0, queue_attempts: 0,
}));
serverEvents.length = 0;
const leftover = await extPage.evaluate(async () => {
  const send = (n) => chrome.runtime.sendMessage({ type: 'event', event: { event_type: 'dlp_match', n } });
  for (let n = 0; n < 49; n++) await send(n);
  const sending = send(49); // the 50th starts a batch; its answer comes once the batch is sent
  await new Promise((r) => setTimeout(r, 150)); // the batch is on its way now
  await Promise.all([100, 101, 102, 103, 104].map(send));
  // Two more sends while one is going (a timer and a heartbeat tick, say): they must not resend.
  await Promise.all([chrome.runtime.sendMessage({ type: 'tick' }), chrome.runtime.sendMessage({ type: 'tick' })]);
  await sending;
  return ((await chrome.storage.local.get('queue')).queue || []).map((e) => e.n).sort((a, b) => a - b);
});
// Whether the ticks sent the 5 newer events already depends on timing; either way each of the
// 55 is either at the server once or still queued. (Before the fix, the batch's write-back
// wiped the 5: 50 sent, 0 left.)
check('queue: events queued while a batch is on its way are not lost', serverEvents.length >= 50 && new Set(serverEvents).size === serverEvents.length &&
  serverEvents.length + leftover.length === 55 && leftover.every((n) => n >= 100), { leftover, sent: serverEvents.length });
await extPage.evaluate(() => chrome.runtime.sendMessage({ type: 'tick' }));
check('queue: every event reaches the server exactly once', serverEvents.length === 55 && new Set(serverEvents).size === 55, { sent: serverEvents.length, distinct: new Set(serverEvents).size });
const after = await extPage.evaluate(async () => ((await chrome.storage.local.get('queue')).queue || []).length);
check('queue: empty after the last batch', after === 0, after);
await sw.evaluate(() => chrome.storage.local.set({ token: null, employee_email: null })); // nothing more to send

console.log(results.join('\n'));
process.exitCode = results.some((r) => r.startsWith('FAIL')) ? 1 : 0;
const errors = logs.filter((l) => /error|exception/i.test(l));
if (errors.length) console.log('console errors:', errors.slice(0, 5));
await ctx.close();
s1.close();
s2.close();
