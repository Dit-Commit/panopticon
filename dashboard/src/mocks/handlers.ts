/**
 * MSW handlers: a fake Go server for `npm run dev`. State and data generation live in ./db.ts.
 *
 * - The live feed grows: each ?after_seq poll may add an event (and an alert when it is
 *   high or critical), so the Overview visibly moves in a demo.
 * - Add ?mock=error or ?mock=empty to the page URL to force error / empty responses;
 *   ?mock=store shows the Browser extension page as if the extension were in the Chrome Web Store.
 *
 * Each handler behaves the way contract/openapi.yaml says the real endpoint should, so this
 * file doubles as a reference for the backend.
 */
import { bypass, delay, http, HttpResponse, passthrough } from 'msw';
import type {
  AiToolUpdate,
  AlertList,
  AlertUpdate,
  Breakdown,
  EffectivePolicy,
  EmployeeDetail,
  EventPage,
  PolicyCreate,
  PolicyRecord,
  PolicyUpdate,
  Severity,
  StoredEvent,
  Timeseries,
} from '../api/schema';
import { athensStartOfDay, athensStartOfHour, toIso } from '../lib/format';
import { resolve } from '../lib/policy';
import { aiToolsView, db, demoState, employeesView, generateLiveEvent, mcpServersView, overviewView, rateTool } from './db';
import healthJson from './data/health.json';

// ---------------------------------------------------------------- helpers

function mockMode(): 'error' | 'empty' | null {
  // globalThis, not window: the contract tests run these handlers in Node.
  const m = new URLSearchParams(globalThis.location?.search ?? '').get('mock');
  return m === 'error' || m === 'empty' ? m : null;
}

// ---------------------------------------------------------------- dashboard login (D4), mocked
//
// Off by default, like the server. ?mock=login turns it on for this browser tab (it stays on
// across reloads and links; ?mock=nologin turns it off). Same demo accounts as .env.example:
// analyst / analyst-demo and reviewer / reviewer-demo. With it on, like the real server:
// every /api route except login, logout, session and health answers 401 until signed in, and
// employees are pseudonyms (emp-xxxx, no email or OS user) that a reviewer can reveal.
const MOCK_USERS: Record<string, { password: string; role: 'analyst' | 'reviewer' }> = {
  analyst: { password: 'analyst-demo', role: 'analyst' },
  reviewer: { password: 'reviewer-demo', role: 'reviewer' },
};
const storage = () => {
  try {
    return globalThis.sessionStorage ?? null; // Node (contract tests): none, so login is off
  } catch {
    return null;
  }
};
function mockLoginOn(): boolean {
  const s = storage();
  if (!s) return false;
  const m = new URLSearchParams(globalThis.location?.search ?? '').get('mock');
  if (m === 'login') s.setItem('panopticon-mock-login', 'on');
  if (m === 'nologin') {
    s.removeItem('panopticon-mock-login');
    s.removeItem('panopticon-mock-user');
  }
  return s.getItem('panopticon-mock-login') === 'on';
}
const mockUser = (): { username: string; role: 'analyst' | 'reviewer' } | null => {
  try {
    return JSON.parse(storage()?.getItem('panopticon-mock-user') ?? 'null');
  } catch {
    return null;
  }
};
const unauthorized = () => HttpResponse.json({ error: 'sign in first' }, { status: 401 });
const pseudonym = <T extends { id: string; name: string; email: string | null; os_username: string | null }>(e: T): T =>
  mockLoginOn() ? { ...e, name: `emp-${e.id.replace(/-/g, '').slice(-4)}`, email: null, os_username: null } : e;

const loginHandlers = [
  // First in the list: with login on and nobody signed in, everything else is a 401.
  http.all('/api/*', ({ request }) => {
    const path = new URL(request.url).pathname;
    if (!mockLoginOn() || mockUser() || ['/api/login', '/api/logout', '/api/session', '/api/health'].includes(path)) return undefined;
    return unauthorized();
  }),
  http.get('/api/session', () => {
    if (!mockLoginOn()) return HttpResponse.json({ login_required: false, username: null, role: null });
    const u = mockUser();
    return u ? HttpResponse.json({ login_required: true, username: u.username, role: u.role }) : unauthorized();
  }),
  http.post('/api/login', async ({ request }) => {
    if (!mockLoginOn()) return HttpResponse.json({ error: 'dashboard login is off' }, { status: 404 });
    const body = (await request.json().catch(() => null)) as { username?: unknown; password?: unknown } | null;
    if (!body || typeof body.username !== 'string' || typeof body.password !== 'string' || !body.username || !body.password)
      return badRequest('username and password are required');
    const u = MOCK_USERS[body.username];
    if (!u || u.password !== body.password) return HttpResponse.json({ error: 'wrong username or password' }, { status: 401 });
    storage()?.setItem('panopticon-mock-user', JSON.stringify({ username: body.username, role: u.role }));
    return HttpResponse.json({ login_required: true, username: body.username, role: u.role });
  }),
  http.post('/api/logout', () => {
    storage()?.removeItem('panopticon-mock-user');
    return new HttpResponse(null, { status: 204 });
  }),
  http.post('/api/employees/:id/reveal', ({ params }) => {
    const u = mockUser();
    if (!mockLoginOn() || !u) return HttpResponse.json({ error: 'dashboard login is off: names are not pseudonymized' }, { status: 404 });
    if (u.role !== 'reviewer') return HttpResponse.json({ error: 'only a reviewer can reveal an employee' }, { status: 403 });
    const e = db.employees.find((x) => x.id === params.id);
    if (!e) return notFound('Employee');
    return HttpResponse.json({ id: e.id, name: e.name, email: e.email ?? '', os_username: e.os_username ?? '' });
  }),
];

// ---------------------------------------------------------------- demo-data switch (PROPOSAL)
//
// GET /api/demo and POST /api/demo/stop are not in the contract yet
// (docs/proposals/demo-data-switch.md). Today's server answers 404, so the mock does too, unless
// ?mock=demoswitch (stays on for this tab; ?mock=nodemoswitch turns it off), which plays the
// proposed server: stop deletes the seeded laptops and every demo-agent event and alert.
function demoSwitchOn(): boolean {
  const s = storage();
  const m = new URLSearchParams(globalThis.location?.search ?? '').get('mock');
  if (m === 'demoswitch') s?.setItem('panopticon-mock-demoswitch', 'on');
  if (m === 'nodemoswitch') s?.removeItem('panopticon-mock-demoswitch');
  return s?.getItem('panopticon-mock-demoswitch') === 'on' || m === 'demoswitch';
}
const isSeeded = (a: { detail: string | null }) => (a.detail ?? '').startsWith('demo seed');
const demoStatus = () => ({
  active: !demoState.stopped,
  seeded_sensors: db.agents.filter(isSeeded).length,
  demo_sensors: db.agents.filter((a) => a.kind === 'demo').length,
});
const demoHandlers = [
  http.get('/api/demo', () => (demoSwitchOn() ? HttpResponse.json(demoStatus()) : notFound('Route'))),
  http.post('/api/demo/stop', () => {
    if (!demoSwitchOn()) return notFound('Route');
    const seeded = new Set(db.agents.filter(isSeeded).map((a) => a.id));
    const gone = (e: StoredEvent) => e.source === 'demo' || seeded.has(e.agent_id);
    const goneEvents = new Set(db.events.filter(gone).map((e) => e.event_id));
    db.events = db.events.filter((e) => !goneEvents.has(e.event_id));
    db.alerts = db.alerts.filter((a) => !goneEvents.has(a.event.event_id));
    db.agents = db.agents.filter((a) => !seeded.has(a.id));
    demoState.stopped = true;
    return HttpResponse.json(demoStatus());
  }),
];

const fail = () => HttpResponse.json({ error: 'Mock failure (remove ?mock=error from the URL)' }, { status: 500 });
const badRequest = (msg: string) => HttpResponse.json({ error: msg }, { status: 400 });

/** One global counter, like the server's policy_version_seq. */
const nextPolicyVersion = () => Math.max(0, ...db.policies.map((p) => p.version)) + 1;

/** The policy an employee's sensors get: their overrides resolved over the default. */
function effectivePolicyFor(employeeId: string): EffectivePolicy {
  const dept = db.employees.find((e) => e.id === employeeId)?.department;
  const chain = [
    db.policies.find((p) => p.scope === 'employee' && p.scope_id === employeeId),
    db.policies.find((p) => p.scope === 'department' && p.scope_id === dept),
    db.policies.find((p) => p.scope === 'default'),
  ].filter((p): p is PolicyRecord => !!p);
  const r = resolve(chain);
  return {
    ...db.effectivePolicy,
    policy_version: Math.max(...chain.map((p) => p.version)),
    mode: r.mode.value!,
    fail_mode: r.fail_mode.value!,
    allowed_ai_tools: r.allowed_ai_tools.value ?? [],
    blocked_ai_tools: r.blocked_ai_tools.value ?? [],
    dlp_categories: r.dlp_categories.value ?? [],
    coach_message: r.coach_message.value ?? '',
    approved_alternative: r.approved_alternative.value,
    ...(r.allowed_mcp_servers.value ? { allowed_mcp_servers: r.allowed_mcp_servers.value } : {}),
    ai_tool_domains: Object.fromEntries(db.aiTools.map((t) => [t.name, t.domains])),
  };
}

const notFound = (what: string) => HttpResponse.json({ error: `${what} not found` }, { status: 404 });

const csv = (v: string | null) => (v ? v.split(',').filter(Boolean) : null);

/** Opaque cursor: base64 of the offset. The real server can use anything. */
const encodeCursor = (offset: number) => btoa(JSON.stringify({ o: offset }));
const decodeCursor = (c: string | null) => {
  try {
    return c ? (JSON.parse(atob(c)).o as number) : 0;
  } catch {
    return 0;
  }
};

function paginate<T>(rows: T[], url: URL, defaultLimit = 50) {
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || defaultLimit));
  const offset = decodeCursor(url.searchParams.get('cursor'));
  const items = rows.slice(offset, offset + limit);
  const next = offset + limit < rows.length ? encodeCursor(offset + limit) : null;
  return { items, next_cursor: next };
}

/** Every filter of GET /api/events, combined with AND. */
function filterEvents(p: URLSearchParams): StoredEvent[] {
  const sev = csv(p.get('severity'));
  const sanctioned = p.get('sanctioned');
  const q = p.get('q')?.toLowerCase();
  const from = p.get('from');
  const to = p.get('to');
  return db.events.filter(
    (e) =>
      (!sev || sev.includes(e.severity)) &&
      (!p.get('event_type') || e.event_type === p.get('event_type')) &&
      (!p.get('action_taken') || e.action_taken === p.get('action_taken')) &&
      (!p.get('ai_tool') || e.ai_tool === p.get('ai_tool')) &&
      (!p.get('dlp_category') || (e.dlp_matches ?? []).some((m) => m.category === p.get('dlp_category'))) &&
      (!p.get('employee_id') || e.employee_id === p.get('employee_id')) &&
      (!p.get('department') || e.department === p.get('department')) &&
      (!p.get('source') || e.source === p.get('source')) &&
      (sanctioned === null || String(e.sanctioned) === sanctioned) &&
      (!p.get('account') || e.account === p.get('account')) &&
      (!from || e.occurred_at >= from) &&
      (!to || e.occurred_at < to) &&
      (!q || [e.hostname, e.employee_name, e.redacted_snippet].some((s) => s?.toLowerCase().includes(q))),
  );
}

/** Refresh last_seen for live sensors so "x s ago" stays believable. */
function touchAgents() {
  const now = Date.now();
  for (const a of db.agents) {
    if (a.status !== 'offline') a.last_seen = toIso(now - Math.floor(Math.random() * 25_000));
  }
}

/** from / to with the contract defaults: 7 days ago, now. */
function range(p: URLSearchParams) {
  const to = p.get('to') ?? toIso(Date.now());
  const from = p.get('from') ?? toIso(Date.parse(to) - 7 * 86_400_000);
  return { from, to };
}

function csvCell(v: unknown) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ---------------------------------------------------------------- handlers

// ?mock=store: the extension download's description says it's published, so the Browser
// extension page shows "Add to Chrome" (the real file names a store link only once
// extension/store/links.json has one). Everything else about the file is the real one.
const MOCK_STORE_URL = 'https://chromewebstore.google.com/detail/panopticon/abcdefghijklmnopabcdefghijklmnop';
const storeMode = () => new URLSearchParams(globalThis.location?.search ?? '').get('mock') === 'store';

export const handlers = [
  http.get('/downloads/panopticon-extension.json', async ({ request }) => {
    if (!storeMode()) return passthrough();
    const real = await (await fetch(bypass(request))).json();
    return HttpResponse.json({ ...real, chrome_web_store_url: MOCK_STORE_URL });
  }),
  ...loginHandlers,
  http.all('/api/*', async () => {
    // Fake network latency in the browser, so loading states are visible; none in tests.
    if (typeof document !== 'undefined') await delay(150 + Math.random() * 250);
    if (mockMode() === 'error') return fail();
    // fall through to the specific handler
  }),
  ...demoHandlers,

  http.get('/api/health', () => HttpResponse.json(healthJson)),

  http.get('/api/overview', () => {
    if (mockMode() === 'empty')
      return HttpResponse.json({
        ...overviewView(),
        active_agents: 0,
        total_agents: 0,
        events_today: 0,
        blocked_today: 0,
        redacted_today: 0,
        high_risk_today: 0,
        open_alerts: 0,
        top_ai_tools: [],
      });
    return HttpResponse.json(overviewView());
  }),

  // ------------------------------------------------------------ events

  http.get('/api/events', ({ request }) => {
    const url = new URL(request.url);
    if (mockMode() === 'empty') return HttpResponse.json({ items: [], next_cursor: null });
    const after = url.searchParams.get('after_seq');
    if (after !== null) {
      if (Math.random() < 0.6) generateLiveEvent();
      const limit = Math.min(200, Number(url.searchParams.get('limit')) || 20);
      const items = db.events.filter((e) => e.seq > Number(after)).slice(0, limit);
      return HttpResponse.json({ items, next_cursor: null } satisfies EventPage);
    }
    return HttpResponse.json(paginate(filterEvents(url.searchParams), url) satisfies EventPage);
  }),

  http.get('/api/events/:id', ({ params }) => {
    const ev = db.events.find((e) => e.event_id === params.id);
    return ev ? HttpResponse.json(ev) : notFound('Event');
  }),

  http.get('/api/export/events.csv', ({ request }) => {
    const rows = filterEvents(new URL(request.url).searchParams).slice(0, 50_000);
    const cols = [
      'event_id', 'occurred_at', 'event_type', 'ai_tool', 'domain', 'process', 'action_taken', 'dlp_matches',
      'redacted_snippet', 'policy_version', 'seq', 'received_at', 'severity', 'risk_score', 'source',
      'employee_name', 'department', 'hostname', 'sanctioned', 'alert_id',
    ] as const;
    const lines = rows.map((e) =>
      cols
        .map((c) => csvCell(c === 'dlp_matches' ? (e.dlp_matches ?? []).map((m) => `${m.category}:${m.count}`).join(';') : e[c]))
        .join(','),
    );
    // BOM so Excel opens Greek snippets as UTF-8.
    return new HttpResponse('﻿' + [cols.join(','), ...lines].join('\r\n'), {
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="events.csv"' },
    });
  }),

  // ------------------------------------------------------------ alerts

  http.get('/api/alerts', ({ request }) => {
    const url = new URL(request.url);
    if (mockMode() === 'empty') return HttpResponse.json({ items: [], next_cursor: null });
    const status = url.searchParams.get('status') ?? 'new';
    const sev = csv(url.searchParams.get('severity'));
    const rows = db.alerts.filter((a) => a.status === status && (!sev || sev.includes(a.severity)));
    return HttpResponse.json(paginate(rows, url) satisfies AlertList);
  }),

  http.patch('/api/alerts/:id', async ({ params, request }) => {
    const alert = db.alerts.find((a) => a.id === params.id);
    if (!alert) return notFound('Alert');
    const body = (await request.json()) as AlertUpdate;
    alert.status = body.status;
    if (body.note !== undefined) alert.note = body.note || null;
    if (body.status === 'new') {
      alert.reviewed_by = null;
      alert.reviewed_at = null;
    } else {
      // Like the server (dash_alerts.go reviewer()): signed in, the session user is the reviewer.
      alert.reviewed_by = (mockLoginOn() && mockUser()?.username) || body.reviewed_by || 'analyst';
      alert.reviewed_at = toIso(Date.now());
    }
    return HttpResponse.json(alert);
  }),

  // ------------------------------------------------------------ sensors

  http.get('/api/agents', ({ request }) => {
    const url = new URL(request.url);
    if (mockMode() === 'empty') return HttpResponse.json([]);
    touchAgents();
    const kind = url.searchParams.get('kind');
    const status = url.searchParams.get('status');
    return HttpResponse.json(db.agents.filter((a) => (!kind || a.kind === kind) && (!status || a.status === status)));
  }),

  // ------------------------------------------------------------ analytics

  http.get('/api/analytics/timeseries', ({ request }) => {
    const p = new URL(request.url).searchParams;
    const { from, to } = range(p);
    const bucket = p.get('bucket') === 'hour' ? 'hour' : 'day';
    const start = bucket === 'day' ? athensStartOfDay : athensStartOfHour;
    const next = (t: number) => (bucket === 'day' ? athensStartOfDay(t, 1) : t + 3_600_000);

    // Every bucket in [from, to) is present, zeros included.
    const points = new Map<number, Timeseries['points'][number]>();
    for (let t = start(Date.parse(from)); t < Date.parse(to); t = next(t)) {
      points.set(t, { t: toIso(t), low: 0, medium: 0, high: 0, critical: 0 });
    }
    if (mockMode() !== 'empty') {
      const type = p.get('event_type');
      for (const e of db.events) {
        if (e.occurred_at < from || e.occurred_at >= to || (type && e.event_type !== type)) continue;
        const pt = points.get(start(Date.parse(e.occurred_at)));
        if (pt) pt[e.severity as Severity] += 1;
      }
    }
    return HttpResponse.json({ bucket, from, to, points: [...points.values()] } satisfies Timeseries);
  }),

  http.get('/api/analytics/breakdown', ({ request }) => {
    const p = new URL(request.url).searchParams;
    const by = (p.get('by') ?? 'department') as Breakdown['by'];
    const { from, to } = range(p);
    const limit = Math.min(50, Number(p.get('limit')) || 10);
    const counts = new Map<string, { key: string; label: string; count: number }>();
    const add = (key: string | null | undefined, label?: string | null) => {
      if (!key) return;
      const row = counts.get(key) ?? { key, label: label ?? key, count: 0 };
      row.count += 1;
      counts.set(key, row);
    };
    if (mockMode() !== 'empty') {
      const filter = new URLSearchParams(p);
      filter.set('from', from);
      filter.set('to', to);
      for (const e of filterEvents(filter)) {
        if (by === 'ai_tool') add(e.ai_tool);
        else if (by === 'department') add(e.department);
        else if (by === 'employee') add(e.employee_id, e.employee_name);
        else if (by === 'action_taken') add(e.action_taken);
        else if (by === 'account') add(e.account);
        else for (const m of e.dlp_matches ?? []) add(m.category);
      }
    }
    const items = [...counts.values()].sort((a, b) => b.count - a.count).slice(0, limit);
    return HttpResponse.json({ by, from, to, items } satisfies Breakdown);
  }),

  // ------------------------------------------------------------ people, catalog, policy

  http.get('/api/employees', ({ request }) => {
    const p = new URL(request.url).searchParams;
    if (mockMode() === 'empty') return HttpResponse.json([]);
    const dept = p.get('department');
    const q = p.get('q')?.toLowerCase();
    return HttpResponse.json(
      employeesView()
        .map(pseudonym)
        .filter(
          (e) =>
            (!dept || e.department === dept) &&
            (!q || [e.name, e.email, e.os_username].some((s) => !!s?.toLowerCase().includes(q))),
        ),
    );
  }),

  http.get('/api/employees/:id', ({ params }) => {
    const found = employeesView().find((e) => e.id === params.id);
    if (!found) return notFound('Employee');
    const emp = pseudonym(found);
    return HttpResponse.json({
      ...emp,
      agents: db.agents.filter((a) => a.employee_id === emp.id),
      recent_events: db.events.filter((e) => e.employee_id === emp.id).slice(0, 20),
      effective_policy: effectivePolicyFor(emp.id),
    } satisfies EmployeeDetail);
  }),

  http.get('/api/ai-tools', () => HttpResponse.json(mockMode() === 'empty' ? [] : aiToolsView())),

  http.get('/api/mcp-servers', ({ request }) => {
    const p = new URL(request.url).searchParams;
    if (mockMode() === 'empty') return HttpResponse.json([]);
    const emp = p.get('employee_id');
    if (emp && !/^[0-9a-f-]{36}$/i.test(emp)) return badRequest('employee_id must be a uuid');
    return HttpResponse.json(mcpServersView(emp, p.get('client')));
  }),

  http.patch('/api/ai-tools/:name', async ({ params, request }) => {
    const name = decodeURIComponent(String(params.name));
    const tool = db.aiTools.find((t) => t.name === name);
    if (!tool) return HttpResponse.json({ error: `no AI tool named ${name}` }, { status: 404 });
    if (!tool.in_catalog) return badRequest(`${name} is not in the catalog; add it before editing`);
    const body = (await request.json()) as AiToolUpdate;
    const allowed = ['sanctioned', 'domains', 'trains_on_data', 'data_region', 'retention_days'];
    const keys = Object.keys(body ?? {});
    if (keys.length === 0) return badRequest(`send at least one of ${allowed.join(', ')}`);
    const unknown = keys.find((k) => !allowed.includes(k));
    if (unknown) return badRequest(`unknown field ${unknown}`);
    if (body.domains && (body.domains.length === 0 || body.domains.some((d) => !/^[a-z0-9.-]+$/.test(d))))
      return HttpResponse.json({ error: 'domains must be lowercase hostnames' }, { status: 400 });
    if (body.retention_days != null && (!Number.isInteger(body.retention_days) || body.retention_days < 0 || body.retention_days > 36500))
      return badRequest('retention_days must be a whole number from 0 to 36500');
    if (body.domains) tool.domains = body.domains;
    if ('trains_on_data' in body) tool.trains_on_data = body.trains_on_data ?? null;
    if ('data_region' in body) tool.data_region = body.data_region ?? null;
    if ('retention_days' in body) tool.retention_days = body.retention_days ?? null;
    Object.assign(tool, rateTool(tool));
    if (body.sanctioned !== undefined) {
      tool.sanctioned = body.sanctioned;
      // The real server joins the catalog at read time, so every event of the tool follows.
      for (const e of db.events) if (e.ai_tool === name) e.sanctioned = body.sanctioned;
      for (const t of db.overview.top_ai_tools) if (t.ai_tool === name) t.sanctioned = body.sanctioned;
    }
    return HttpResponse.json(aiToolsView().find((t) => t.name === name));
  }),
  // ------------------------------------------------------------ policies (same rules as the Go server)

  http.get('/api/policies', () => HttpResponse.json(db.policies)),

  http.post('/api/policies', async ({ request }) => {
    const body = (await request.json()) as PolicyCreate;
    if (body.scope !== 'department' && body.scope !== 'employee')
      return badRequest('scope must be department or employee (the default policy always exists)');
    const name =
      body.scope === 'department'
        ? db.employees.some((e) => e.department === body.scope_id) && body.scope_id
        : db.employees.find((e) => e.id === body.scope_id)?.name;
    if (!name) return badRequest(`no ${body.scope} ${body.scope_id}`);
    if (db.policies.some((p) => p.scope === body.scope && p.scope_id === body.scope_id))
      return HttpResponse.json({ error: `an override for this ${body.scope} already exists; edit it instead` }, { status: 409 });
    const rec: PolicyRecord = {
      id: crypto.randomUUID(),
      scope: body.scope,
      scope_id: body.scope_id,
      scope_name: name,
      version: nextPolicyVersion(),
      updated_at: toIso(Date.now()),
      mode: body.mode ?? null,
      fail_mode: body.fail_mode ?? null,
      allowed_ai_tools: body.allowed_ai_tools ?? null,
      blocked_ai_tools: body.blocked_ai_tools ?? null,
      dlp_categories: body.dlp_categories ?? null,
      coach_message: body.coach_message ?? null,
      approved_alternative: body.approved_alternative ?? null,
      allowed_mcp_servers: body.allowed_mcp_servers ?? null,
    };
    // default first, then departments, then employees, by name (the server's order)
    db.policies.push(rec);
    const rank = { default: 0, department: 1, employee: 2 } as const;
    db.policies.sort((a, b) => rank[a.scope] - rank[b.scope] || a.scope_name.localeCompare(b.scope_name));
    return HttpResponse.json(rec, { status: 201 });
  }),

  http.put('/api/policies/:id', async ({ params, request }) => {
    const rec = db.policies.find((p) => p.id === params.id);
    if (!rec) return notFound('Policy');
    const body = (await request.json()) as PolicyUpdate;
    if (!body.expected_version) return badRequest('expected_version is required');
    if (rec.scope === 'default') {
      const missing = (['mode', 'fail_mode', 'allowed_ai_tools', 'blocked_ai_tools', 'dlp_categories', 'coach_message'] as const).find(
        (f) => body[f] === null || body[f] === undefined,
      );
      if (missing) return badRequest(`the default policy can't inherit: ${missing} needs a value`);
    }
    const mcp = body.allowed_mcp_servers;
    if (mcp && (mcp.length > 200 || new Set(mcp).size !== mcp.length || mcp.some((m) => !m || m.length > 253)))
      return badRequest('allowed_mcp_servers: at most 200 unique entries of 1-253 characters');
    if (rec.version !== body.expected_version)
      return HttpResponse.json({ error: 'someone else changed this policy; reload it and try again' }, { status: 409 });
    Object.assign(rec, {
      mode: body.mode,
      fail_mode: body.fail_mode,
      allowed_ai_tools: body.allowed_ai_tools,
      blocked_ai_tools: body.blocked_ai_tools,
      dlp_categories: body.dlp_categories,
      coach_message: body.coach_message,
      ...(body.approved_alternative !== undefined ? { approved_alternative: body.approved_alternative } : {}),
      // Left out = keep the current list (contract), so pages that don't edit it can't wipe it.
      ...(body.allowed_mcp_servers !== undefined ? { allowed_mcp_servers: body.allowed_mcp_servers } : {}),
      version: nextPolicyVersion(),
      updated_at: toIso(Date.now()),
    });
    return HttpResponse.json(rec);
  }),

  http.delete('/api/policies/:id', ({ params }) => {
    const i = db.policies.findIndex((p) => p.id === params.id);
    if (i < 0) return notFound('Policy');
    if (db.policies[i].scope === 'default')
      return HttpResponse.json({ error: "the default policy can't be deleted" }, { status: 409 });
    db.policies.splice(i, 1);
    // like the server: the default gets a new version so sensors re-pull
    const def = db.policies.find((p) => p.scope === 'default');
    if (def) def.version = nextPolicyVersion();
    return new HttpResponse(null, { status: 204 });
  }),

  http.get('/api/departments', () => HttpResponse.json(db.departments)),
];
