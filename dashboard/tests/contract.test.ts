/**
 * The mock backend must answer exactly like the contract says the Go server does: every
 * response is validated against contract/schemas. If someone changes a schema, this fails
 * until the mocks (and the pages) follow.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupServer } from 'msw/node';
// @ts-expect-error plain ESM helper shared with scripts/check-api.mjs
import { makeChecker } from '../scripts/contract.mjs';

// The handlers read ?mock= from the page URL and resolve relative paths against it.
(globalThis as { location?: URL }).location = new URL('http://localhost/');
const { handlers } = await import('../src/mocks/handlers');

const server = setupServer(...handlers);
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());

const check = makeChecker() as (shape: string, data: unknown, o?: { list?: boolean }) => string[];
const BASE = 'http://localhost/api';

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(BASE + path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null };
}
const get = (p: string) => call('GET', p);

function expectShape(shape: string, data: unknown, list = false) {
  expect(check(shape, data, { list }), `${shape} problems`).toEqual([]);
}

describe('GET endpoints match the contract', () => {
  it.each([
    ['/health', 'health'],
    ['/overview', 'overview'],
    ['/events', 'event_page'],
    ['/events?limit=5&severity=high,critical&event_type=dlp_match', 'event_page'],
    ['/events?after_seq=1&limit=20', 'event_page'],
    ['/alerts', 'alert_list'],
    ['/alerts?status=reviewed', 'alert_list'],
    ['/alerts?status=dismissed&severity=critical', 'alert_list'],
    ['/analytics/timeseries?bucket=day', 'timeseries'],
    ['/analytics/timeseries?bucket=hour&from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z', 'timeseries'],
    ['/analytics/breakdown?by=department&event_type=dlp_match&sanctioned=false', 'breakdown'],
    ['/analytics/breakdown?by=ai_tool', 'breakdown'],
    ['/analytics/breakdown?by=dlp_category', 'breakdown'],
    ['/analytics/breakdown?by=employee', 'breakdown'],
    ['/analytics/breakdown?by=action_taken', 'breakdown'],
    ['/analytics/breakdown?by=account', 'breakdown'],
    ['/events?account=personal', 'event_page'],
    ['/events?event_type=mcp_server', 'event_page'],
    ['/departments', 'department_list'],
  ])('%s → %s', async (path, shape) => {
    const r = await get(path);
    expect(r.status).toBe(200);
    expectShape(shape, r.json);
  });

  it.each([
    ['/agents', 'endpoint'],
    ['/employees', 'employee'],
    ['/ai-tools', 'ai_tool'],
    ['/mcp-servers', 'mcp_server'],
    ['/policies', 'policy_record'],
  ])('%s → %s[]', async (path, shape) => {
    const r = await get(path);
    expect(r.status).toBe(200);
    expect(r.json.length).toBeGreaterThan(0);
    expectShape(shape, r.json, true);
  });

  it('one event, and an employee with devices, events and effective policy', async () => {
    const page = (await get('/events?limit=1')).json;
    const ev = await get(`/events/${page.items[0].event_id}`);
    expectShape('stored_event', ev.json);

    const emp = (await get('/employees')).json[0];
    const detail = await get(`/employees/${emp.id}`);
    expectShape('employee_detail', detail.json);
    expect(detail.json.recent_events.length).toBeLessThanOrEqual(20);
  });

  it('every bucket in [from, to) is present, zeros included', async () => {
    const r = (await get('/analytics/timeseries?bucket=hour&from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z')).json;
    expect(r.points).toHaveLength(24);
  });

  it('events come newest first and the cursor pages without overlap', async () => {
    const p1 = (await get('/events?limit=20')).json;
    const times = p1.items.map((e: { occurred_at: string }) => e.occurred_at);
    expect([...times].sort().reverse()).toEqual(times);
    const p2 = (await get(`/events?limit=20&cursor=${encodeURIComponent(p1.next_cursor)}`)).json;
    const ids = new Set(p1.items.map((e: { event_id: string }) => e.event_id));
    expect(p2.items.some((e: { event_id: string }) => ids.has(e.event_id))).toBe(false);
  });

  it('the live feed returns only events after the given seq', async () => {
    const top = (await get('/events?limit=1')).json.items[0].seq;
    const r = (await get(`/events?after_seq=${top - 3}&limit=20`)).json;
    expect(r.items.every((e: { seq: number }) => e.seq > top - 3)).toBe(true);
  });

  it('the CSV export has a UTF-8 BOM and a header row', async () => {
    // Read raw bytes: Response.text() silently drops a BOM.
    const res = await fetch(`${BASE}/export/events.csv?severity=critical`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes).split('\r\n')[0]).toMatch(/^event_id,/);
  });
});

describe('writes match the contract', () => {
  it('PATCH an alert: review, then reopen', async () => {
    const alert = (await get('/alerts?status=new&limit=1')).json.items[0];
    const reviewed = await call('PATCH', `/alerts/${alert.id}`, { status: 'reviewed', note: 'checked', reviewed_by: 'test' });
    expect(reviewed.status).toBe(200);
    expectShape('alert', reviewed.json);
    expect(reviewed.json).toMatchObject({ status: 'reviewed', note: 'checked', reviewed_by: 'test' });

    const reopened = await call('PATCH', `/alerts/${alert.id}`, { status: 'new' });
    expect(reopened.json).toMatchObject({ status: 'new', reviewed_by: null, reviewed_at: null });
  });

  it('PATCH an AI tool, with validation', async () => {
    // The rating is computed from the attributes: data outside the EEA adds 10 → medium.
    const r = await call('PATCH', `/ai-tools/${encodeURIComponent('Microsoft Copilot')}`, { data_region: 'us' });
    expect(r.status).toBe(200);
    expectShape('ai_tool', r.json);
    expect(r.json.risk_rating).toBe('medium');
    expect(r.json.rating_reasons).toContainEqual({ reason: 'outside_eea', points: 10 });

    // risk_rating is not settable (additionalProperties: false in the contract).
    const notSettable = await call('PATCH', '/ai-tools/ChatGPT', { risk_rating: 'low' });
    expect(notSettable.status).toBe(400);

    const bad = await call('PATCH', '/ai-tools/ChatGPT', { domains: ['https://chatgpt.com/'] });
    expect(bad.status).toBe(400);
    expectShape('error', bad.json);
  });

  it('policy lifecycle: create, update, conflict, delete', async () => {
    const created = await call('POST', '/policies', { scope: 'department', scope_id: 'Legal' });
    expect(created.status).toBe(201);
    expectShape('policy_record', created.json);
    const p = created.json;

    const dup = await call('POST', '/policies', { scope: 'department', scope_id: 'Legal' });
    expect(dup.status).toBe(409);

    const body = {
      expected_version: p.version, mode: 'block', fail_mode: null, allowed_ai_tools: null,
      blocked_ai_tools: ['ChatGPT'], dlp_categories: null, coach_message: null, approved_alternative: null,
    };
    const saved = await call('PUT', `/policies/${p.id}`, body);
    expect(saved.status).toBe(200);
    expectShape('policy_record', saved.json);
    expect(saved.json.version).toBeGreaterThan(p.version);

    const stale = await call('PUT', `/policies/${p.id}`, body); // same expected_version again
    expect(stale.status).toBe(409);
    expectShape('error', stale.json);

    expect((await call('DELETE', `/policies/${p.id}`)).status).toBe(204);
    expect((await call('DELETE', `/policies/${p.id}`)).status).toBe(404);
  });

  it('filters: account and MCP servers per employee', async () => {
    const personal = (await get('/events?account=personal&limit=200')).json.items;
    expect(personal.length).toBeGreaterThan(0);
    expect(personal.every((e: { account: string }) => e.account === 'personal')).toBe(true);

    const mcpEvent = (await get('/events?event_type=mcp_server&limit=1')).json.items[0];
    expect(mcpEvent.mcp).toBeTruthy();
    const mine = await get(`/mcp-servers?employee_id=${mcpEvent.employee_id}`);
    expectShape('mcp_server', mine.json, true);
    expect(mine.json.some((s: { name: string }) => s.name === mcpEvent.mcp.name)).toBe(true);
    expect((await get('/mcp-servers?employee_id=not-a-uuid')).status).toBe(400);
  });

  it('MCP allow list: saved, kept when left out, cleared with null', async () => {
    const def = (await get('/policies')).json.find((p: { scope: string }) => p.scope === 'default');
    const base = {
      mode: def.mode, fail_mode: def.fail_mode, allowed_ai_tools: def.allowed_ai_tools, blocked_ai_tools: def.blocked_ai_tools,
      dlp_categories: def.dlp_categories, coach_message: def.coach_message, approved_alternative: def.approved_alternative,
    };
    const a = await call('PUT', `/policies/${def.id}`, { ...base, expected_version: def.version, allowed_mcp_servers: ['filesystem', 'github'] });
    expect(a.status).toBe(200);
    expectShape('policy_record', a.json);
    expect(a.json.allowed_mcp_servers).toEqual(['filesystem', 'github']);

    const kept = await call('PUT', `/policies/${def.id}`, { ...base, expected_version: a.json.version }); // list left out
    expect(kept.json.allowed_mcp_servers).toEqual(['filesystem', 'github']);

    const dup = await call('PUT', `/policies/${def.id}`, { ...base, expected_version: kept.json.version, allowed_mcp_servers: ['x', 'x'] });
    expect(dup.status).toBe(400);

    const cleared = await call('PUT', `/policies/${def.id}`, { ...base, expected_version: kept.json.version, allowed_mcp_servers: null });
    expect(cleared.status).toBe(200);
    expect(cleared.json.allowed_mcp_servers).toBeNull();
  });

  it("the default policy can't be deleted or left to inherit", async () => {
    const def = (await get('/policies')).json.find((p: { scope: string }) => p.scope === 'default');
    expect((await call('DELETE', `/policies/${def.id}`)).status).toBe(409);
    const r = await call('PUT', `/policies/${def.id}`, {
      expected_version: def.version, mode: null, fail_mode: 'closed', allowed_ai_tools: [], blocked_ai_tools: [],
      dlp_categories: [], coach_message: 'x', approved_alternative: null,
    });
    expect(r.status).toBe(400);
  });

  it('missing things are 404 with an {"error"} body', async () => {
    for (const path of ['/events/00000000-0000-4000-a000-000000000000', '/employees/00000000-0000-4000-a000-000000000000']) {
      const r = await get(path);
      expect(r.status).toBe(404);
      expectShape('error', r.json);
    }
  });
});

describe('mock switches', () => {
  it('?mock=empty returns empty lists that still match the contract', async () => {
    (globalThis as { location?: URL }).location = new URL('http://localhost/?mock=empty');
    try {
      const r = await get('/events');
      expect(r.json).toEqual({ items: [], next_cursor: null });
      expectShape('overview', (await get('/overview')).json);
    } finally {
      (globalThis as { location?: URL }).location = new URL('http://localhost/');
    }
  });

  it('?mock=error returns 500 with an {"error"} body', async () => {
    (globalThis as { location?: URL }).location = new URL('http://localhost/?mock=error');
    try {
      const r = await get('/overview');
      expect(r.status).toBe(500);
      expectShape('error', r.json);
    } finally {
      (globalThis as { location?: URL }).location = new URL('http://localhost/');
    }
  });
});

describe('dashboard login (D4), off by default like the server', () => {
  it('GET /session says login is off', async () => {
    const r = await get('/session');
    expect(r.status).toBe(200);
    expectShape('session', r.json);
    expect(r.json).toEqual({ login_required: false, username: null, role: null });
  });

  it('login is 404, logout is 204, reveal is 404 while login is off', async () => {
    expect((await call('POST', '/login', { username: 'reviewer', password: 'reviewer-demo' })).status).toBe(404);
    expect((await call('POST', '/logout')).status).toBe(204);
    const emp = (await get('/employees')).json[0];
    expect((await call('POST', `/employees/${emp.id}/reveal`)).status).toBe(404);
  });
});
