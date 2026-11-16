/**
 * MSW handlers: a fake Go server for `npm run dev`. State and data generation live in ./db.ts.
 *
 * - The live feed grows: each ?after_seq poll may add an event (and an alert when it is
 *   high or critical), so the Overview visibly moves in a demo.
 * - Add ?mock=error or ?mock=empty to the page URL to force error / empty responses.
 *
 * Each handler behaves the way contract/openapi.yaml says the real endpoint should, so this
 * file doubles as a reference for the backend.
 */
import { delay, http, HttpResponse } from 'msw';
import type { AiToolUpdate, AlertList, AlertUpdate, Breakdown, EmployeeDetail, EventPage, Severity, StoredEvent, Timeseries } from '../api/schema';
import { athensStartOfDay, athensStartOfHour, toIso } from '../lib/format';
import { aiToolsView, db, employeesView, generateLiveEvent, overviewView } from './db';
import healthJson from './data/health.json';

// ---------------------------------------------------------------- helpers

function mockMode(): 'error' | 'empty' | null {
  const m = new URLSearchParams(window.location.search).get('mock');
  return m === 'error' || m === 'empty' ? m : null;
}

const fail = () => HttpResponse.json({ error: 'Mock failure (remove ?mock=error from the URL)' }, { status: 500 });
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

export const handlers = [
  http.all('/api/*', async () => {
    await delay(150 + Math.random() * 250);
    if (mockMode() === 'error') return fail();
    // fall through to the specific handler
  }),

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
      alert.reviewed_by = body.reviewed_by || 'analyst';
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
      employeesView().filter(
        (e) =>
          (!dept || e.department === dept) &&
          (!q || [e.name, e.email, e.os_username].some((s) => s.toLowerCase().includes(q))),
      ),
    );
  }),

  http.get('/api/employees/:id', ({ params }) => {
    const emp = employeesView().find((e) => e.id === params.id);
    if (!emp) return notFound('Employee');
    return HttpResponse.json({
      ...emp,
      agents: db.agents.filter((a) => a.employee_id === emp.id),
      recent_events: db.events.filter((e) => e.employee_id === emp.id).slice(0, 20),
      effective_policy: db.effectivePolicy,
    } satisfies EmployeeDetail);
  }),

  http.get('/api/ai-tools', () => HttpResponse.json(mockMode() === 'empty' ? [] : aiToolsView())),

  http.patch('/api/ai-tools/:name', async ({ params, request }) => {
    const name = decodeURIComponent(String(params.name));
    const tool = db.aiTools.find((t) => t.name === name);
    if (!tool) return HttpResponse.json({ error: `no AI tool named ${name}` }, { status: 404 });
    const body = (await request.json()) as AiToolUpdate;
    if (body.risk_rating === undefined && body.sanctioned === undefined && body.domains === undefined)
      return HttpResponse.json({ error: 'send at least one of risk_rating, sanctioned, domains' }, { status: 400 });
    if (body.domains && (body.domains.length === 0 || body.domains.some((d) => !/^[a-z0-9.-]+$/.test(d))))
      return HttpResponse.json({ error: 'domains must be lowercase hostnames' }, { status: 400 });
    if (body.risk_rating) tool.risk_rating = body.risk_rating;
    if (body.domains) tool.domains = body.domains;
    if (body.sanctioned !== undefined) {
      tool.sanctioned = body.sanctioned;
      // The real server joins the catalog at read time, so every event of the tool follows.
      for (const e of db.events) if (e.ai_tool === name) e.sanctioned = body.sanctioned;
      for (const t of db.overview.top_ai_tools) if (t.ai_tool === name) t.sanctioned = body.sanctioned;
    }
    return HttpResponse.json(aiToolsView().find((t) => t.name === name));
  }),
  http.get('/api/policies', () => HttpResponse.json(db.policies)),
  http.get('/api/departments', () => HttpResponse.json(db.departments)),
];
