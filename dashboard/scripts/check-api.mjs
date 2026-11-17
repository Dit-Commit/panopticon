#!/usr/bin/env node
// Checks a LIVE Panopticon server against the contract: every dashboard endpoint is called and
// its answer validated against contract/schemas.
//
//   npm run check:api                                  # http://localhost:3000 (docker compose)
//   npm run check:api -- http://localhost:8080         # the Go server directly (go run .)
//   npm run check:api -- http://localhost:3000 --write # also the full sensor loop (see below)
//
// Read-only by default. --write also:
//   - enrolls a test sensor (hostname "api-check-…"), sends a heartbeat, pulls its policy,
//     sends one masked dlp_match event, and checks it reaches the live feed with an alert;
//   - reviews then reopens that alert;
//   - sends a policy save with a stale version and expects 409 (nothing is changed).
// It leaves one test sensor and one test event behind; `docker compose down -v` clears them.
//
// Exit code 0 = every check passed.
import { makeChecker } from './contract.mjs';

const args = process.argv.slice(2);
const base = (args.find((a) => !a.startsWith('--')) ?? 'http://localhost:3000').replace(/\/$/, '');
const write = args.includes('--write');
const check = makeChecker();

let passed = 0;
const failures = [];
const ok = (name) => {
  passed++;
  console.log(`  ✓ ${name}`);
};
const fail = (name, why) => {
  failures.push(`${name}: ${why}`);
  console.log(`  ✗ ${name}\n      ${why.split('\n').join('\n      ')}`);
};

async function call(method, path, { body, token, raw = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (raw) return res;
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text, headers: res.headers };
}

/** GET (or other call), expect a status, validate the body; returns the body. */
async function expectCall(name, method, path, { status = 200, shape, list = false, ...opts } = {}) {
  try {
    const r = await call(method, path, opts);
    if (r.status !== status) {
      fail(name, `expected HTTP ${status}, got ${r.status}${r.json?.error ? `: ${r.json.error}` : ''}`);
      return r.json;
    }
    if (shape) {
      const problems = check(shape, r.json, { list });
      if (problems.length) {
        fail(name, `does not match contract shape "${shape}":\n${problems.slice(0, 8).join('\n')}`);
        return r.json;
      }
    }
    ok(`${name}${list && Array.isArray(r.json) ? ` (${r.json.length} items)` : ''}`);
    return r.json;
  } catch (e) {
    fail(name, `request failed: ${e.cause?.code ?? e.message}`);
    return null;
  }
}

const iso = (ms = Date.now()) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');

// ---------------------------------------------------------------- run

console.log(`\nChecking ${base} against contract/ ${write ? '(read + write)' : '(read-only)'}\n`);

console.log('Server');
const health = await expectCall('GET /api/health', 'GET', '/api/health', { shape: 'health' });
if (!health) {
  console.log(`\nThe server isn't answering at ${base}. Is it running?\n`);
  process.exit(1);
}
if (health.db !== 'ok') fail('database', `health says db=${health.db}`);

console.log('\nDashboard API');
await expectCall('GET /api/overview', 'GET', '/api/overview', { shape: 'overview' });
const page = await expectCall('GET /api/events', 'GET', '/api/events?limit=50', { shape: 'event_page' });
await expectCall('GET /api/events (all filters)', 'GET',
  '/api/events?severity=high,critical&event_type=dlp_match&action_taken=blocked&source=agent&sanctioned=false&q=a&limit=10',
  { shape: 'event_page' });
if (page?.next_cursor) {
  await expectCall('GET /api/events (next page)', 'GET', `/api/events?limit=50&cursor=${encodeURIComponent(page.next_cursor)}`, { shape: 'event_page' });
}
if (page?.items?.length) {
  await expectCall('GET /api/events/{id}', 'GET', `/api/events/${page.items[0].event_id}`, { shape: 'stored_event' });
  const top = Math.max(...page.items.map((e) => e.seq));
  await expectCall('GET /api/events?after_seq (live feed)', 'GET', `/api/events?after_seq=${top}&limit=20`, { shape: 'event_page' });
} else {
  fail('events', 'no events at all; is the demo seed loaded (SEED_DEMO=true)?');
}
await expectCall('GET /api/events/{unknown} → 404', 'GET', '/api/events/00000000-0000-4000-a000-000000000000', { status: 404, shape: 'error' });

for (const s of ['new', 'reviewed', 'dismissed']) {
  await expectCall(`GET /api/alerts?status=${s}`, 'GET', `/api/alerts?status=${s}&limit=20`, { shape: 'alert_list' });
}
await expectCall('GET /api/agents', 'GET', '/api/agents', { shape: 'endpoint', list: true });
const employees = await expectCall('GET /api/employees', 'GET', '/api/employees', { shape: 'employee', list: true });
if (employees?.length) {
  await expectCall('GET /api/employees/{id}', 'GET', `/api/employees/${employees[0].id}`, { shape: 'employee_detail' });
}
await expectCall('GET /api/departments', 'GET', '/api/departments', { shape: 'department_list' });
await expectCall('GET /api/ai-tools', 'GET', '/api/ai-tools', { shape: 'ai_tool', list: true });
await expectCall('GET /api/mcp-servers', 'GET', '/api/mcp-servers', { shape: 'mcp_server', list: true });
const policies = await expectCall('GET /api/policies', 'GET', '/api/policies', { shape: 'policy_record', list: true });
for (const bucket of ['day', 'hour']) {
  await expectCall(`GET /api/analytics/timeseries?bucket=${bucket}`, 'GET',
    `/api/analytics/timeseries?bucket=${bucket}&from=${iso(Date.now() - 2 * 86_400_000)}`, { shape: 'timeseries' });
}
for (const by of ['ai_tool', 'department', 'dlp_category', 'employee', 'action_taken']) {
  await expectCall(`GET /api/analytics/breakdown?by=${by}`, 'GET', `/api/analytics/breakdown?by=${by}`, { shape: 'breakdown' });
}
await expectCall('"Which teams…" query', 'GET', '/api/analytics/breakdown?by=department&event_type=dlp_match&sanctioned=false', { shape: 'breakdown' });

try {
  const res = await call('GET', '/api/export/events.csv?limit=5', { raw: true });
  const bytes = new Uint8Array(await res.arrayBuffer());
  const head = new TextDecoder().decode(bytes.slice(0, 200));
  if (res.status !== 200) fail('GET /api/export/events.csv', `HTTP ${res.status}`);
  else if (!(res.headers.get('content-type') ?? '').includes('text/csv')) fail('GET /api/export/events.csv', `content-type ${res.headers.get('content-type')}`);
  else if (bytes[0] !== 0xef || bytes[1] !== 0xbb || bytes[2] !== 0xbf) fail('GET /api/export/events.csv', 'no UTF-8 BOM (Greek breaks in Excel)');
  else if (!head.includes('event_id')) fail('GET /api/export/events.csv', 'no header row');
  else ok('GET /api/export/events.csv (BOM + header)');
} catch (e) {
  fail('GET /api/export/events.csv', e.message);
}

// ---------------------------------------------------------------- nginx (only when serving the app)

const root = await call('GET', '/').catch(() => null);
if (root && (root.headers.get('content-type') ?? '').includes('text/html')) {
  console.log('\nnginx (dashboard container)');
  if (root.text.includes('<div id="root">')) ok('GET / serves the dashboard');
  else fail('GET /', 'HTML but not the dashboard');
  const deep = await call('GET', '/policies?id=x');
  if (deep.status === 200 && deep.text.includes('<div id="root">')) ok('GET /policies serves index.html (page refresh works)');
  else fail('GET /policies', `HTTP ${deep.status}; client-side routes must fall back to index.html`);
  if (root.headers.get('cache-control')?.includes('no-cache')) ok('index.html is not cached');
  else fail('index.html cache', `Cache-Control: ${root.headers.get('cache-control')}`);
  if (root.headers.get('x-content-type-options') === 'nosniff') ok('security headers present');
  else fail('security headers', 'X-Content-Type-Options missing');
  const asset = root.text.match(/\/assets\/[^"]+\.js/)?.[0];
  if (asset) {
    const a = await call('GET', asset, { raw: true });
    if (a.status === 200 && (a.headers.get('cache-control') ?? '').includes('immutable')) ok('built assets are served and cached');
    else fail('assets', `${asset}: HTTP ${a.status}, Cache-Control ${a.headers.get('cache-control')}`);
  }
}

// ---------------------------------------------------------------- write checks

if (write) {
  console.log('\nSensor loop (writes test data)');
  const reg = await expectCall('POST /api/agents/register', 'POST', '/api/agents/register', {
    status: 201,
    shape: 'register_response',
    body: { kind: 'agent', hostname: `api-check-${hex(3)}`, os: 'linux', os_version: 'test', agent_version: '0.1.0', os_user: 'api-check' },
  });
  if (reg) {
    const { agent_id: id, token } = reg;
    await expectCall('POST heartbeat', 'POST', `/api/agents/${id}/heartbeat`, {
      token, shape: 'heartbeat_response', body: { status: 'ok', sent_at: iso(), queue_depth: 0 },
    });
    await expectCall('heartbeat without token → 401', 'POST', `/api/agents/${id}/heartbeat`, {
      status: 401, shape: 'error', body: { status: 'ok', sent_at: iso() },
    });
    const pol = await expectCall('GET effective policy', 'GET', `/api/agents/${id}/policy`, { token, shape: 'policy_effective' });

    const before = (await call('GET', '/api/events?limit=1')).json?.items?.[0]?.seq ?? 0;
    const eventId = crypto.randomUUID();
    const batch = await expectCall('POST /api/events (one dlp_match)', 'POST', '/api/events', {
      token,
      shape: 'events_batch_response',
      body: [{
        event_id: eventId, agent_id: id, occurred_at: iso(), event_type: 'dlp_match', ai_tool: 'ChatGPT',
        domain: 'chatgpt.com', process: 'api-check', action_taken: 'warned',
        dlp_matches: [{ category: 'iban', count: 1 }, { category: 'credit_card', count: 1 }],
        redacted_snippet: 'api-check: IBAN GR16 **** **** **** 0695, card **** 1111',
        content_hash: `hmac:${hex(32)}`, policy_version: pol?.policy_version ?? 1,
      }],
    });
    if (batch && batch.accepted !== 1) fail('event accepted', JSON.stringify(batch));
    const again = await call('POST', '/api/events', {
      token,
      body: [{ event_id: eventId, agent_id: id, occurred_at: iso(), event_type: 'ai_access', ai_tool: 'ChatGPT', domain: 'chatgpt.com', process: null, action_taken: 'logged', policy_version: 1 }],
    });
    if (again.json?.duplicates === 1) ok('same event_id again → counted as duplicate');
    else fail('duplicate event', JSON.stringify(again.json));

    const feed = await expectCall('event reaches the live feed', 'GET', `/api/events?after_seq=${before}&limit=50`, { shape: 'event_page' });
    const mine = feed?.items?.find((e) => e.event_id === eventId);
    if (!mine) fail('live feed', 'the new event is not in ?after_seq results');
    else {
      ok(`scored ${mine.risk_score} → ${mine.severity}, source ${mine.source}`);
      if (!['high', 'critical'].includes(mine.severity)) fail('severity', `IBAN + card into ChatGPT should be high or critical, got ${mine.severity}`);
      if (!mine.alert_id) fail('alert', 'a high/critical event should raise an alert');
      else {
        await expectCall('PATCH alert → reviewed', 'PATCH', `/api/alerts/${mine.alert_id}`, {
          shape: 'alert', body: { status: 'reviewed', note: 'api-check', reviewed_by: 'api-check' },
        });
        await expectCall('PATCH alert → reopened', 'PATCH', `/api/alerts/${mine.alert_id}`, { shape: 'alert', body: { status: 'new' } });
      }
    }
  }

  console.log('\nPolicy safety (changes nothing)');
  const def = policies?.find((p) => p.scope === 'default');
  if (def) {
    await expectCall('PUT with a stale expected_version → 409', 'PUT', `/api/policies/${def.id}`, {
      status: 409,
      shape: 'error',
      body: {
        expected_version: def.version + 100000, mode: def.mode, fail_mode: def.fail_mode, allowed_ai_tools: def.allowed_ai_tools,
        blocked_ai_tools: def.blocked_ai_tools, dlp_categories: def.dlp_categories, coach_message: def.coach_message,
        approved_alternative: def.approved_alternative,
      },
    });
    await expectCall("DELETE the default policy → 409", 'DELETE', `/api/policies/${def.id}`, { status: 409, shape: 'error' });
  }
}

// ---------------------------------------------------------------- summary

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log('\nFailures:\n' + failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
console.log('');
