/**
 * MSW handlers backed by contract/examples (copied to ./data by `npm run sync-mocks`).
 *
 * - Every timestamp is shifted so the examples look like "just now" instead of 2026-11-16.
 * - The live feed grows: each ?after_seq poll may add a generated event (and an alert if
 *   it is high or critical), so the Overview visibly moves in a demo.
 * - Add ?mock=error or ?mock=empty to the page URL to force error / empty responses.
 */
import { delay, http, HttpResponse } from 'msw';
import type {
  AiTool,
  Alert,
  AlertList,
  AlertUpdate,
  Breakdown,
  DepartmentList,
  Employee,
  EmployeeDetail,
  Endpoint,
  EventPage,
  Overview,
  PolicyRecord,
  StoredEvent,
  Timeseries,
} from '../api/schema';
import agentsJson from './data/agents.json';
import aiToolsJson from './data/ai-tools.json';
import alertsJson from './data/alerts.json';
import breakdownDeptJson from './data/breakdown.department.json';
import breakdownToolJson from './data/breakdown.ai_tool.json';
import departmentsJson from './data/departments.json';
import employeeDetailJson from './data/employee-detail.json';
import employeesJson from './data/employees.json';
import eventsPageJson from './data/events-page.json';
import healthJson from './data/health.json';
import overviewJson from './data/overview.json';
import policiesJson from './data/policies.json';
import timeseriesJson from './data/timeseries.json';

// ---------------------------------------------------------------- time shift

const EXAMPLE_NOW = Date.parse('2026-11-16T10:00:00Z');
const SHIFT = Date.now() - EXAMPLE_NOW;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Deep-clone and move every UTC timestamp forward so the newest example is "now". */
function shifted<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (_k, v) =>
    typeof v === 'string' && ISO.test(v) ? iso(Date.parse(v) + SHIFT) : v,
  ) as T;
}

// ---------------------------------------------------------------- state

const db = {
  overview: shifted(overviewJson as Overview),
  events: shifted((eventsPageJson as EventPage).items),
  alerts: shifted((alertsJson as AlertList).items),
  agents: shifted(agentsJson as Endpoint[]),
  aiTools: shifted(aiToolsJson as AiTool[]),
  employees: shifted(employeesJson as Employee[]),
  employeeDetail: shifted(employeeDetailJson as EmployeeDetail),
  policies: shifted(policiesJson as PolicyRecord[]),
  departments: departmentsJson as DepartmentList,
  timeseries: shifted(timeseriesJson as Timeseries),
  breakdowns: {
    department: shifted(breakdownDeptJson as Breakdown),
    ai_tool: shifted(breakdownToolJson as Breakdown),
  } as Record<string, Breakdown>,
};

// ---------------------------------------------------------------- live feed generator

const EDR_TEMPLATES: Partial<StoredEvent>[] = [
  {
    event_type: 'taint_flow',
    ai_tool: 'Claude',
    domain: 'api.anthropic.com',
    process: 'python3',
    action_taken: 'logged',
    dlp_matches: [],
    redacted_snippet: null,
    content_hash: null,
    process_chain: ['bash', 'node:claude', 'python3'],
    evidence: [
      { detector: 'taint', bits: 5.2, detail: 'Read label:ssh-keys, then connected to api.anthropic.com' },
      { detector: 'lineage', bits: 2.1, detail: 'Descends from node:claude' },
    ],
    severity: 'high',
    risk_score: 62,
    source: 'edr',
    sanctioned: false,
  },
  {
    event_type: 'agent_detected',
    ai_tool: null,
    domain: null,
    process: 'node',
    action_taken: 'logged',
    dlp_matches: [],
    redacted_snippet: null,
    content_hash: null,
    process_chain: ['zsh', 'node:claude', 'mcp:filesystem'],
    evidence: [
      { detector: 'agent_loop', bits: 4.0, detail: '38 tool-like exec/read cycles in 60 s' },
      { detector: 'lineage', bits: 1.5, detail: 'MCP server spawned by node:claude' },
    ],
    severity: 'medium',
    risk_score: 25,
    source: 'edr',
    sanctioned: null,
  },
  {
    event_type: 'canary_touch',
    ai_tool: null,
    domain: null,
    process: 'python3',
    action_taken: 'logged',
    dlp_matches: [],
    redacted_snippet: null,
    content_hash: null,
    process_chain: ['bash', 'python3'],
    evidence: [{ detector: 'canary', bits: 8, detail: 'Opened canary label:aws-credentials' }],
    severity: 'critical',
    risk_score: 80,
    source: 'edr',
    sanctioned: null,
  },
];

const EDR_HOST = { agent_id: '0fd630f1-f29d-4da9-953f-48f1a09f76b5', hostname: 'eng-thinkpad-11' };

let tick = 0;
function generateEvent(): StoredEvent {
  tick += 1;
  const now = Date.now();
  const maxSeq = Math.max(0, ...db.events.map((e) => e.seq));
  const base: StoredEvent =
    tick % 3 === 0
      ? ({ ...db.events.find((e) => e.source === 'agent' && e.event_type === 'ai_access')!, ...EDR_HOST, ...EDR_TEMPLATES[tick % EDR_TEMPLATES.length] } as StoredEvent)
      : structuredClone(db.events[Math.floor(Math.random() * Math.min(db.events.length, 8))]);
  const ev: StoredEvent = {
    ...structuredClone(base),
    event_id: crypto.randomUUID(),
    seq: maxSeq + 1,
    occurred_at: iso(now - 2_000),
    received_at: iso(now),
    alert_id: null,
  };
  if (ev.event_type !== 'upload') delete ev.upload;
  if (ev.event_type !== 'local_ai_exposed') delete ev.local_ai;

  const o = db.overview;
  o.events_today += 1;
  if (ev.action_taken === 'blocked') o.blocked_today += 1;
  if (ev.action_taken === 'redacted') o.redacted_today += 1;
  if (ev.severity === 'high' || ev.severity === 'critical') {
    o.high_risk_today += 1;
    o.open_alerts += 1;
    const alert: Alert = {
      id: crypto.randomUUID(),
      status: 'new',
      severity: ev.severity,
      created_at: ev.received_at,
      reviewed_by: null,
      reviewed_at: null,
      note: null,
      event: ev,
    };
    ev.alert_id = alert.id;
    db.alerts.unshift(alert);
  }
  db.events.unshift(ev);
  if (db.events.length > 500) db.events.length = 500;
  return ev;
}

// ---------------------------------------------------------------- helpers

function mockMode(): 'error' | 'empty' | null {
  const m = new URLSearchParams(window.location.search).get('mock');
  return m === 'error' || m === 'empty' ? m : null;
}

const fail = () => HttpResponse.json({ error: 'Mock failure (remove ?mock=error from the URL)' }, { status: 500 });
const notFound = (what: string) => HttpResponse.json({ error: `${what} not found` }, { status: 404 });

const csv = (v: string | null) => (v ? v.split(',').filter(Boolean) : null);

/** Opaque cursor: base64 of the offset. */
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

function filterEvents(url: URL): StoredEvent[] {
  const p = url.searchParams;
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
      (!q ||
        [e.hostname, e.employee_name, e.redacted_snippet].some((s) => s?.toLowerCase().includes(q))),
  );
}

/** Refresh last_seen for live sensors so "x s ago" stays believable. */
function touchAgents() {
  const now = Date.now();
  for (const a of db.agents) {
    if (a.status !== 'offline') a.last_seen = iso(now - Math.floor(Math.random() * 25_000));
  }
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
        ...db.overview,
        active_agents: 0,
        total_agents: 0,
        events_today: 0,
        blocked_today: 0,
        redacted_today: 0,
        high_risk_today: 0,
        open_alerts: 0,
        top_ai_tools: [],
      });
    return HttpResponse.json({ ...db.overview, generated_at: iso(Date.now()) });
  }),

  http.get('/api/events', ({ request }) => {
    const url = new URL(request.url);
    if (mockMode() === 'empty') return HttpResponse.json({ items: [], next_cursor: null });
    const after = url.searchParams.get('after_seq');
    if (after !== null) {
      if (Math.random() < 0.6) generateEvent();
      const limit = Math.min(200, Number(url.searchParams.get('limit')) || 20);
      const items = db.events.filter((e) => e.seq > Number(after)).slice(0, limit);
      return HttpResponse.json({ items, next_cursor: null } satisfies EventPage);
    }
    return HttpResponse.json(paginate(filterEvents(url), url) satisfies EventPage);
  }),

  http.get('/api/events/:id', ({ params }) => {
    const ev = db.events.find((e) => e.event_id === params.id);
    return ev ? HttpResponse.json(ev) : notFound('Event');
  }),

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
    const wasOpen = alert.status === 'new';
    alert.status = body.status;
    if (body.note !== undefined) alert.note = body.note;
    if (body.status === 'new') {
      alert.reviewed_by = null;
      alert.reviewed_at = null;
    } else {
      alert.reviewed_by = body.reviewed_by ?? 'analyst';
      alert.reviewed_at = iso(Date.now());
    }
    const isOpen = alert.status === 'new';
    if (wasOpen !== isOpen) db.overview.open_alerts += isOpen ? 1 : -1;
    return HttpResponse.json(alert);
  }),

  http.get('/api/agents', ({ request }) => {
    const url = new URL(request.url);
    if (mockMode() === 'empty') return HttpResponse.json([]);
    touchAgents();
    const kind = url.searchParams.get('kind');
    const status = url.searchParams.get('status');
    return HttpResponse.json(db.agents.filter((a) => (!kind || a.kind === kind) && (!status || a.status === status)));
  }),

  http.get('/api/ai-tools', () => HttpResponse.json(mockMode() === 'empty' ? [] : db.aiTools)),
  http.get('/api/employees', () => HttpResponse.json(mockMode() === 'empty' ? [] : db.employees)),
  http.get('/api/employees/:id', ({ params }) =>
    params.id === db.employeeDetail.id
      ? HttpResponse.json(db.employeeDetail)
      : HttpResponse.json({ ...db.employeeDetail, ...db.employees.find((e) => e.id === params.id) }),
  ),
  http.get('/api/policies', () => HttpResponse.json(db.policies)),
  http.get('/api/departments', () => HttpResponse.json(db.departments)),
  http.get('/api/analytics/timeseries', () => HttpResponse.json(db.timeseries)),
  http.get('/api/analytics/breakdown', ({ request }) => {
    const by = new URL(request.url).searchParams.get('by') ?? 'department';
    const sample = db.breakdowns[by] ?? { ...db.breakdowns.department, by, items: [] };
    return HttpResponse.json(mockMode() === 'empty' ? { ...sample, items: [] } : sample);
  }),
];
