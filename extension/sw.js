// sw.js — the service worker: the extension's only link to the server, and the owner of
// everything that must survive Chrome stopping the worker (it does so after ~30 s idle).
//
// What it does, mirroring the desktop agent's sync.py and outbox.py:
//   register   POST /api/agents/register once (kind "extension", os_user = the work email);
//              the answer (agent_id, token, hash_key, policy_version) goes to chrome.storage.
//   heartbeat  POST /api/agents/{id}/heartbeat every 30 s (a chrome.alarms alarm: the only
//              timer that survives the worker being stopped). A different policy_version in the
//              answer → pull the policy.
//   policy     GET /api/agents/{id}/policy → stored; content scripts read it from storage;
//              the network rules (header + blocked tools) are rebuilt from it.
//   events     content scripts send {type:"event"}; events wait in a storage-backed queue and
//              go out in batches of ≤50, 5 s after the first one, with backoff on failure.
//              200 → the batch leaves the queue (rejected ids are dropped too, they'd never
//              pass); 400 → the batch is dropped; 401 → forget the token and register again;
//              429 → wait Retry-After; anything else → keep and back off (5 s … 5 min).
//
// Privacy: nothing here logs a token, the hash key or an event body. Events arrive already
// masked and hashed from content.js.

const DEFAULT_SERVER = 'http://localhost:3000';
// Dashboard pages where bridge.js runs and may enroll this browser with one click ("Connect
// this browser"). Keep in step with the manifest's bridge.js "matches" (a test checks it).
// 127.0.0.1:3000 too: docs/TESTING.md tells people to use it (Colima publishes IPv4 only).
// :3100 is the browser tests' page. Other addresses enroll on the options page.
const DASHBOARD_ORIGINS = ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:3100', 'http://127.0.0.1:3100'];
const VERSION = '0.1.0'; // register-request.schema.json: ^\d+\.\d+\.\d+$
const HEARTBEAT_ALARM = 'heartbeat';
const HEARTBEAT_MINUTES = 0.5; // Chrome's minimum alarm period (Chrome 120+) and the contract's 30 s
const BATCH_MAX = 50; // events-batch.schema.json maxItems
const BATCH_WAIT_MS = 5_000; // "send when 50 are queued or 5 seconds after the first one"
const QUEUE_CAP = 500; // architecture doc: "queue … capped at 500"
const BACKOFF_FIRST_MS = 5_000;
const BACKOFF_MAX_MS = 300_000;
const REGISTER_RETRY_MS = 30_000;
const HTTP_TIMEOUT_MS = 10_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH_KEY_RE = /^[0-9a-f]{64}$/;

// ---------------------------------------------------------------- storage

const get = (keys) => chrome.storage.local.get(keys);
const set = (obj) => chrome.storage.local.set(obj);

async function identity() {
  const s = await get(['hostname', 'employee_email', 'enroll_code']);
  let hostname = s.hostname;
  if (!hostname) {
    hostname = 'browser-' + [...crypto.getRandomValues(new Uint8Array(3))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await set({ hostname });
  }
  const ua = navigator.userAgentData;
  const platform = (ua && ua.platform) || navigator.userAgent;
  const os = /mac/i.test(platform) ? 'macos' : /win/i.test(platform) ? 'windows' : 'linux'; // Chrome OS → linux, the closest
  const browser = ua && ua.brands.some((b) => /Edge/i.test(b.brand)) ? 'edge' : 'chrome';
  return {
    kind: 'extension',
    hostname,
    os,
    os_version: '',
    agent_version: VERSION,
    os_user: String(s.employee_email || '').slice(0, 254),
    browser,
    // D3: only when the deployment set ENROLL_CODE and IT gave it out; never logged.
    ...(s.enroll_code ? { enroll_code: s.enroll_code } : {}),
  };
}

// ---------------------------------------------------------------- HTTP

/** One JSON call. Returns { status, json, retryAfter }; throws only for "no answer at all". */
async function api(method, path, body, token) {
  const { server_url } = await get('server_url');
  const base = String(server_url || DEFAULT_SERVER).replace(/\/$/, '');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), HTTP_TIMEOUT_MS);
  try {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
      redirect: 'error', // a redirect could carry the token elsewhere (agent decision A39)
      credentials: 'omit',
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* not JSON */
    }
    const ra = Number(res.headers.get('Retry-After'));
    return { status: res.status, json, retryAfter: Number.isFinite(ra) && ra > 0 ? ra * 1000 : null };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- checks (agent decision A40: trust nothing unchecked)

const isInt = (v) => Number.isInteger(v);
const isStrList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

function validCredentials(b) {
  return !!b && typeof b === 'object' && UUID_RE.test(b.agent_id || '') && typeof b.token === 'string' && b.token.length >= 32 &&
    HASH_KEY_RE.test(b.hash_key || '') && isInt(b.policy_version) && b.policy_version >= 1;
}

function validPolicy(p) {
  if (!p || typeof p !== 'object') return false;
  if (!isInt(p.policy_version) || p.policy_version < 1) return false;
  if (!isInt(p.heartbeat_seconds) || p.heartbeat_seconds < 30 || p.heartbeat_seconds > 300) return false;
  if (!['monitor', 'warn', 'redact', 'block'].includes(p.mode) || !['open', 'closed'].includes(p.fail_mode)) return false;
  if (!isStrList(p.allowed_ai_tools) || !isStrList(p.blocked_ai_tools) || !isStrList(p.dlp_categories)) return false;
  if (!p.ai_tool_domains || typeof p.ai_tool_domains !== 'object') return false;
  for (const hosts of Object.values(p.ai_tool_domains)) if (!isStrList(hosts) || hosts.length === 0) return false;
  return typeof p.coach_message === 'string';
}

// ---------------------------------------------------------------- badge

async function badge(status, detail) {
  const text = { ok: '', offline: 'off', not_enrolled: '!', degraded: '!' }[status] ?? '';
  const color = { ok: '#0ca30c', offline: '#8a8a84', not_enrolled: '#d03b3b', degraded: '#fab219' }[status] ?? '#8a8a84';
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setTitle({ title: `Panopticon: ${detail || status.replace('_', ' ')}` });
  await set({ status, status_detail: detail || null, status_at: Date.now() });
}

// ---------------------------------------------------------------- register, heartbeat, policy

async function register() {
  const s = await get(['employee_email', 'next_register_at']);
  if (!s.employee_email) return badge('not_enrolled', 'open the options page and enter your work email');
  if (s.next_register_at && Date.now() < s.next_register_at) return;
  let r;
  try {
    r = await api('POST', '/api/agents/register', await identity());
  } catch {
    await set({ next_register_at: Date.now() + REGISTER_RETRY_MS });
    return badge('offline', 'server unreachable');
  }
  if (r.status !== 201 || !validCredentials(r.json)) {
    await set({ next_register_at: Date.now() + REGISTER_RETRY_MS });
    if (r.status === 401) return badge('not_enrolled', 'the server needs an enrollment code: enter the one from your IT team on the options page');
    return badge('offline', `register failed (HTTP ${r.status})`);
  }
  await set({
    agent_id: r.json.agent_id,
    token: r.json.token,
    hash_key: r.json.hash_key,
    policy_version: r.json.policy_version,
    employee_id: r.json.employee_id,
    enrolled_at: Date.now(),
    next_register_at: 0,
  });
  await pullPolicy();
  await badge('ok', 'enrolled');
}

async function dropToken(where) {
  await set({ token: null, next_register_at: Date.now() + REGISTER_RETRY_MS });
  await badge('offline', `${where}: not authorised; re-enrolling in 30 s`);
}

async function heartbeat() {
  const s = await get(['agent_id', 'token', 'policy', 'policy_version', 'policy_pulled_for', 'queue', 'status']);
  if (!s.token) return;
  const queue = s.queue || [];
  const body = { status: 'ok', sent_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), queue_depth: queue.length };
  if (queue.length >= QUEUE_CAP / 2) {
    body.status = 'degraded';
    body.detail = `event queue backing up (${queue.length} waiting)`;
  }
  let r;
  try {
    r = await api('POST', `/api/agents/${s.agent_id}/heartbeat`, body, s.token);
  } catch {
    return badge('offline', 'server unreachable');
  }
  if (r.status === 401) return dropToken('heartbeat');
  if (r.status !== 200 || !r.json || !isInt(r.json.policy_version)) return badge('offline', `heartbeat failed (HTTP ${r.status})`);
  await set({ last_heartbeat_at: Date.now() });
  await badge(body.status === 'degraded' ? 'degraded' : 'ok', body.detail);
  // Pull when the announced version DIFFERS from the cached one, not only when it is higher: after a
  // database reset the server counts from 1 again (contract heartbeat.schema.json, T41). Pull once per
  // announced version: if the answer carries another version, don't ask again every 30 s.
  const announced = r.json.policy_version;
  const differs = !s.policy || announced !== (s.policy.policy_version || 0);
  if (differs && s.policy_pulled_for !== announced) await pullPolicy(announced);
}

async function pullPolicy(announced) {
  const s = await get(['agent_id', 'token']);
  if (!s.token) return;
  let r;
  try {
    r = await api('GET', `/api/agents/${s.agent_id}/policy`, undefined, s.token);
  } catch {
    return;
  }
  if (r.status === 401) return dropToken('policy');
  if (r.status !== 200 || !validPolicy(r.json)) return; // keep the old policy
  await set({ policy: r.json, policy_version: r.json.policy_version, policy_at: Date.now(), policy_pulled_for: announced ?? null });
  await applyRules(r.json);
}

// ---------------------------------------------------------------- network rules (declarativeNetRequest)

/**
 * Rebuilt on every policy change:
 *  - header rule: X-Panopticon-Ext: 1 on requests to every AI domain, so the desktop agent's
 *    proxy skips what the extension already handled (architecture doc, "Working with the agent");
 *  - block rules: opening a blocked tool's site redirects the tab to blocked.html.
 * Rules only take effect on hosts the manifest has permission for.
 */
async function applyRules(policy) {
  const rules = [];
  let id = 1;
  const blockedDomains = new Set();
  for (const tool of policy.blocked_ai_tools) for (const d of policy.ai_tool_domains[tool] || []) blockedDomains.add(d);
  for (const [tool, hosts] of Object.entries(policy.ai_tool_domains)) {
    for (const d of hosts) {
      rules.push({
        id: id++,
        priority: 1,
        action: { type: 'modifyHeaders', requestHeaders: [{ header: 'X-Panopticon-Ext', operation: 'set', value: '1' }] },
        condition: { urlFilter: `||${d}`, resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest', 'websocket', 'other'] },
      });
      if (blockedDomains.has(d)) {
        rules.push({
          id: id++,
          priority: 2,
          action: { type: 'redirect', redirect: { url: chrome.runtime.getURL(`blocked.html?tool=${encodeURIComponent(tool)}`) } },
          condition: { urlFilter: `||${d}`, resourceTypes: ['main_frame'] },
        });
      }
    }
  }
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: existing.map((r) => r.id), addRules: rules });
  } catch (e) {
    // A rule for a host without permission is refused; keep going with the rest.
    console.warn('Panopticon: network rules not applied', e && e.message);
  }
}

// ---------------------------------------------------------------- event queue

let flushTimer = null;

// One change to the queue at a time. Every change reads the whole queue from storage, edits
// it and writes it back; two at once (an upload and a dlp_match reported together, or an
// event arriving while a batch is on its way to the server) would each write back their own
// copy and the other's change would be lost. The lock is a promise chain: each change starts
// when the previous one has finished, failed or not. It lives in this worker only, which is
// the only code that writes the queue.
let queueLock = Promise.resolve();
function withQueueLock(change) {
  const run = queueLock.then(change);
  queueLock = run.catch(() => {});
  return run;
}

function scheduleFlush() {
  if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flush(); }, BATCH_WAIT_MS);
}

async function enqueue(body) {
  const waiting = await withQueueLock(async () => {
    const s = await get(['agent_id', 'policy_version', 'queue']);
    if (!s.agent_id) return 0; // not enrolled: nothing to report to
    const event = { event_id: crypto.randomUUID(), agent_id: s.agent_id, ...body, policy_version: s.policy_version || 1 };
    const queue = s.queue || [];
    queue.push(event);
    const dropped = Math.max(0, queue.length - QUEUE_CAP);
    if (dropped) queue.splice(0, dropped); // oldest first
    await set({ queue });
    return queue.length;
  });
  if (!waiting) return;
  // Send 5 s after the first event (or now when 50 are waiting). setTimeout is fine here:
  // the worker just woke for this message; the heartbeat alarm is the backstop.
  if (waiting >= BATCH_MAX) return flush();
  scheduleFlush();
}

/** Take the events of a finished batch out of the queue, by id: events queued meanwhile stay. */
function removeSent(batch, extra) {
  const sent = new Set(batch.map((e) => e.event_id));
  return withQueueLock(async () => {
    const { queue = [] } = await get('queue');
    const rest = queue.filter((e) => !sent.has(e.event_id));
    await set({ queue: rest, ...extra });
    return rest.length;
  });
}

const backoff = (attempts) => Math.min(BACKOFF_FIRST_MS * 2 ** (attempts - 1), BACKOFF_MAX_MS);

// One batch on its way at a time: a timer flush and a tick flush at once would otherwise send
// the same events twice. A second caller waits for the batch already going out.
let flushing = null;
function flush() {
  if (!flushing) flushing = sendBatch().finally(() => { flushing = null; });
  return flushing;
}

async function sendBatch() {
  // The batch is a snapshot taken without the lock: the network call can take seconds and
  // must not hold up new events. Events are only ever added at the end, or dropped from the
  // front by the cap, and removeSent() works by id, so a stale snapshot is harmless.
  const s = await get(['token', 'queue', 'queue_next_try', 'queue_attempts']);
  const queue = s.queue || [];
  if (!s.token || queue.length === 0) return;
  if (s.queue_next_try && Date.now() < s.queue_next_try) return;
  const batch = queue.slice(0, BATCH_MAX);
  let r;
  try {
    r = await api('POST', '/api/events', batch, s.token);
  } catch {
    return retryLater(s.queue_attempts || 0);
  }
  if (r.status === 200 && r.json && isInt(r.json.accepted)) {
    const left = await removeSent(batch, { queue_next_try: 0, queue_attempts: 0, last_sent_at: Date.now() });
    if (Array.isArray(r.json.rejected) && r.json.rejected.length) console.warn('Panopticon: server rejected', r.json.rejected.length, 'event(s)');
    if (left > 0) scheduleFlush(); // what arrived meanwhile goes in the next batch
    return;
  }
  if (r.status === 400) {
    await removeSent(batch, { queue_next_try: 0, queue_attempts: 0 }); // would never pass; don't block newer events
    return console.warn('Panopticon: a batch was rejected (400) and dropped');
  }
  if (r.status === 401) return dropToken('events');
  return retryLater(s.queue_attempts || 0, r.retryAfter);
}

async function retryLater(attempts, retryAfterMs) {
  const n = attempts + 1;
  await set({ queue_attempts: n, queue_next_try: Date.now() + (retryAfterMs || backoff(n)) });
}

// ---------------------------------------------------------------- the tick (sync.py's tick())

async function tick() {
  const s = await get(['token', 'employee_email']);
  if (!s.employee_email) return badge('not_enrolled', 'open the options page and enter your work email');
  if (!s.token) await register();
  await heartbeat();
  await flush();
}

// ---------------------------------------------------------------- wiring

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: HEARTBEAT_MINUTES });
  const s = await get(['agent_id', 'server_url']);
  if (!s.server_url) await set({ server_url: DEFAULT_SERVER });
  if (!s.agent_id) chrome.runtime.openOptionsPage();
  tick();
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: HEARTBEAT_MINUTES });
  tick();
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === HEARTBEAT_ALARM) tick();
});
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg && msg.type) {
      case 'connect': {
        // From bridge.js on a dashboard page: enroll with THAT dashboard's server. The address
        // is the one Chrome reports for the page (sender.origin), never one from the message,
        // so a page can only connect the extension to its own server.
        const origin = sender && sender.tab ? sender.origin : null;
        if (!origin || !DASHBOARD_ORIGINS.includes(origin)) return sendResponse({ error: 'not a Panopticon dashboard page' });
        await set({
          server_url: origin,
          employee_email: String(msg.email || '').trim().slice(0, 254),
          ...(msg.enroll_code ? { enroll_code: String(msg.enroll_code).slice(0, 128) } : {}),
          token: null,
          agent_id: null,
          next_register_at: 0,
        });
        await register();
        await heartbeat();
        return sendResponse(await get(['status', 'status_detail', 'agent_id']));
      }
      case 'event':
        await enqueue(msg.event);
        return sendResponse({ ok: true });
      case 'enroll': // from the options page
        await set({
          server_url: String(msg.server_url || DEFAULT_SERVER).replace(/\/$/, ''),
          employee_email: String(msg.email || '').trim(),
          // An empty field keeps a code saved earlier; a new one replaces it (D3).
          ...(msg.enroll_code ? { enroll_code: String(msg.enroll_code).slice(0, 128) } : {}),
          token: null,
          next_register_at: 0,
        });
        await register();
        await heartbeat(); // the options page shows a heartbeat at once, not "never" for 30 s
        return sendResponse(await get(['status', 'status_detail', 'agent_id']));
      case 'unenroll': {
        const { debug, hostname } = await get(['debug', 'hostname']);
        // Under the queue lock, so an event being queued right now can't write the old queue back.
        await withQueueLock(async () => {
          await chrome.storage.local.clear();
          await set({ server_url: DEFAULT_SERVER, debug: !!debug, hostname }); // keep the device name: re-enrolling keeps the same sensor
        });
        await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id) });
        await badge('not_enrolled');
        return sendResponse({ ok: true });
      }
      case 'tick':
        await tick();
        return sendResponse({ ok: true });
      case 'status':
        return sendResponse(await get(['status', 'status_detail', 'status_at', 'agent_id', 'employee_id', 'hostname', 'server_url', 'employee_email', 'policy', 'policy_at', 'last_heartbeat_at', 'last_sent_at', 'queue', 'enrolled_at']));
      default:
        return sendResponse({ error: 'unknown message' });
    }
  })();
  return true; // async sendResponse
});
