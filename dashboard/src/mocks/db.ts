/**
 * In-memory mock database, seeded from contract/examples (./data) plus ~14 days of generated
 * history so Logs can page, Analytics has something to chart and Employees have events.
 *
 * - Every example timestamp is shifted so the newest example is "now".
 * - History comes from a seeded random generator, so every reload shows the same data.
 * - Scores follow the team's scoring table (architecture doc, "Scoring"):
 *     risk = min(100, base(event_type) + tool_risk + max(data_weight) + 5 × extra categories)
 *     0–24 low · 25–49 medium · 50–74 high · 75–100 critical
 */
import type {
  AiTool,
  Alert,
  AlertList,
  DepartmentList,
  DlpCategory,
  Employee,
  Endpoint,
  EventPage,
  Overview,
  PolicyRecord,
  StoredEvent,
  RatingReason,
  McpServer,
} from '../api/schema';
import type { components } from '../api/types';
import { riskLevel, toIso } from '../lib/format';
import { DEFAULT_CANARY_BITS, DEFAULT_FUSION_CANARY_BITS, DEFAULT_LOCAL_MODEL_BITS, DEFAULT_TAINT_BITS } from '../sentinel/edrExplanation';
import agentsJson from './data/agents.json';
import aiToolsJson from './data/ai-tools.json';
import alertsJson from './data/alerts.json';
import departmentsJson from './data/departments.json';
import employeesJson from './data/employees.json';
import eventsPageJson from './data/events-page.json';
import overviewJson from './data/overview.json';
import policiesJson from './data/policies.json';
import policyEffectiveJson from './data/policy-effective.json';

type EffectivePolicy = components['schemas']['effective'];

// ---------------------------------------------------------------- time shift

const EXAMPLE_NOW = Date.parse('2026-11-16T10:00:00Z');
const SHIFT = Date.now() - EXAMPLE_NOW;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** Deep-clone and move every UTC timestamp forward so the newest example is "now". */
function shifted<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (_k, v) =>
    typeof v === 'string' && ISO.test(v) ? toIso(Date.parse(v) + SHIFT) : v,
  ) as T;
}

// ---------------------------------------------------------------- state

const DIMITRIS = '36f675cc-81e7-4ef5-a8e2-5d940ed90475';

/** The examples have no EDR sensor; add one so EDR events have a real source. */
const EDR_SENSOR: Endpoint = {
  id: '5e0c1d6a-3b1f-4c8e-9a51-7d2f0b9e4c11',
  kind: 'edr',
  browser: null,
  hostname: 'eng-thinkpad-11',
  os: 'linux',
  os_version: 'Ubuntu 24.04',
  agent_version: '0.1.0',
  employee_id: DIMITRIS,
  employee_name: 'Dimitris Lamprou',
  last_seen: toIso(Date.now() - 9_000),
  status: 'online',
  detail: null,
  policy_version: 4,
};

export const db = {
  overview: shifted(overviewJson as Overview),
  events: shifted((eventsPageJson as EventPage).items),
  alerts: shifted((alertsJson as AlertList).items),
  agents: [...shifted(agentsJson as Endpoint[]), EDR_SENSOR],
  aiTools: shifted(aiToolsJson as AiTool[]),
  employees: shifted(employeesJson as Employee[]),
  policies: shifted(policiesJson as PolicyRecord[]),
  departments: departmentsJson as DepartmentList,
  effectivePolicy: policyEffectiveJson as EffectivePolicy,
};

// ---------------------------------------------------------------- generator

type Rng = () => number;

/** Small seeded PRNG (mulberry32) so generated history is the same on every reload. */
function mulberry32(seed: number): Rng {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T,>(r: Rng, arr: readonly T[]): T => arr[Math.floor(r() * arr.length)];

function weighted<T>(r: Rng, items: readonly T[], weight: (t: T) => number): T {
  const total = items.reduce((s, t) => s + weight(t), 0);
  let x = r() * total;
  for (const t of items) {
    x -= weight(t);
    if (x <= 0) return t;
  }
  return items[items.length - 1];
}

const hex = (r: Rng, n: number) => Array.from({ length: n }, () => Math.floor(r() * 16).toString(16)).join('');
const uuid = (r: Rng) => `${hex(r, 8)}-${hex(r, 4)}-4${hex(r, 3)}-a${hex(r, 3)}-${hex(r, 12)}`;

const TOOL_WEIGHT: Record<string, number> = { ChatGPT: 40, 'Microsoft Copilot': 28, Claude: 14, Gemini: 10, DeepSeek: 4 };
const TOOL_RISK = { low: 10, medium: 20, high: 30 } as const;
const DATA_WEIGHT: Record<DlpCategory, number> = {
  api_key: 45,
  credit_card: 45,
  afm: 40,
  amka: 40,
  iban: 35,
  source_code: 30,
  email: 10,
  person_name: 10,
  phone: 10,
  // contract/README.md (T54-T57): the server scores these three like this.
  address: 20,
  codename: 25,
  confidential_doc: 40,
};

/** Already-masked snippets, as a sensor would send them. Never raw values. */
const DLP_SAMPLES: { cats: { category: DlpCategory; count: number }[]; snippet: string; w: number }[] = [
  { w: 5, cats: [{ category: 'iban', count: 1 }], snippet: 'Please check IBAN GR16 **** **** **** 4421 before Friday' },
  { w: 3, cats: [{ category: 'iban', count: 1 }], snippet: 'Στείλε το ποσό στο IBAN GR72 **** **** **** 9034 σήμερα' },
  { w: 3, cats: [{ category: 'credit_card', count: 1 }], snippet: 'card **** **** **** 1234 exp 09/28' },
  { w: 2, cats: [{ category: 'credit_card', count: 2 }], snippet: 'refund to **** **** **** 8841 and **** **** **** 0077' },
  {
    w: 3,
    cats: [
      { category: 'afm', count: 1 },
      { category: 'amka', count: 1 },
    ],
    snippet: 'ΑΦΜ *******42, ΑΜΚΑ *********17 του πελάτη',
  },
  { w: 3, cats: [{ category: 'afm', count: 1 }], snippet: 'Τιμολόγιο προς ΑΦΜ *******85, ποσό 1.240€' },
  { w: 2, cats: [{ category: 'amka', count: 1 }], snippet: 'ΑΜΚΑ *********63 για την αίτηση του εργαζομένου' },
  { w: 3, cats: [{ category: 'api_key', count: 1 }], snippet: 'export OPENAI_KEY=sk-****…a9f2' },
  { w: 2, cats: [{ category: 'api_key', count: 1 }], snippet: 'aws_access_key_id = AKIA****…7Q2X' },
  { w: 3, cats: [{ category: 'email', count: 3 }], snippet: 'cc g***@example.com, m***@example.com, k***@example.com' },
  {
    w: 2,
    cats: [
      { category: 'iban', count: 1 },
      { category: 'email', count: 1 },
    ],
    snippet: 'wire to GR44 **** **** **** 2210, confirm with n***@example.com',
  },
];

const UPLOADS = [
  { file_name: 'q3-clients.csv', size_bytes: 48_213, mime_type: 'text/csv' },
  { file_name: 'payroll-october.xlsx', size_bytes: 221_804, mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  { file_name: 'contract-draft-v4.docx', size_bytes: 91_330, mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  { file_name: 'screenshot-2026-11-12.png', size_bytes: 612_455, mime_type: 'image/png' },
  { file_name: 'πελάτες-2026.pdf', size_bytes: 1_204_118, mime_type: 'application/pdf' },
];

type EdrTemplate = Pick<StoredEvent, 'event_type' | 'process' | 'process_chain' | 'evidence'> & {
  base: number;
  tool: string | null;
  domain: string | null;
};

const EDR_TEMPLATES: EdrTemplate[] = [
  {
    event_type: 'taint_flow',
    base: 40,
    tool: 'Claude',
    domain: 'api.anthropic.com',
    process: 'python3',
    process_chain: ['systemd', 'bash', 'node:claude', 'python3'],
    evidence: [{ detector: 'taint', bits: DEFAULT_TAINT_BITS, detail: 'customer export → python3 → api.anthropic.com' }],
  },
  {
    event_type: 'agent_detected',
    base: 25,
    tool: 'Claude',
    domain: null,
    process: 'node:claude',
    process_chain: ['systemd', 'bash', 'node:claude'],
    evidence: [
      { detector: 'taint', bits: 7.75, detail: 'customer export → python3 → api.anthropic.com' },
      { detector: 'canary', bits: DEFAULT_FUSION_CANARY_BITS, detail: 'canary vpn_passwords opened by python3' },
    ],
  },
  {
    event_type: 'canary_touch',
    base: 60,
    tool: null,
    domain: null,
    process: 'python3',
    process_chain: ['systemd', 'bash', 'python3'],
    evidence: [{ detector: 'canary', bits: DEFAULT_CANARY_BITS, detail: 'canary aws_credentials_backup opened by python3' }],
  },
  {
    event_type: 'local_model',
    base: 10,
    tool: null,
    domain: null,
    process: 'llama-server',
    process_chain: ['systemd', 'bash', 'node:claude', 'llama-server'],
    evidence: [{ detector: 'model_load', bits: DEFAULT_LOCAL_MODEL_BITS, detail: 'gguf' }],
  },
];

const ACCOUNT_MIX: { account: StoredEvent['account']; w: number }[] = [
  { account: 'corporate', w: 45 },
  { account: 'personal', w: 25 },
  { account: 'anonymous', w: 10 },
  { account: 'unknown', w: 10 },
  { account: null, w: 10 },
];

/** MCP servers found in AI client configs (what the desktop agent reports). */
const MCP_CONFIGS: { client: string; name: string; transport: 'stdio' | 'http' | 'sse'; target: string; secret?: boolean; w: number }[] = [
  { client: 'Claude Desktop', name: 'filesystem', transport: 'stdio', target: 'npx', w: 8 },
  { client: 'Claude Desktop', name: 'github', transport: 'stdio', target: 'docker', secret: true, w: 4 },
  { client: 'Cursor', name: 'github', transport: 'http', target: 'api.githubcopilot.com', w: 4 },
  { client: 'Cursor', name: 'postgres', transport: 'stdio', target: 'npx', secret: true, w: 3 },
  { client: 'VS Code', name: 'playwright', transport: 'stdio', target: 'npx', w: 3 },
  { client: 'Claude Desktop', name: 'slack', transport: 'stdio', target: 'npx', secret: true, w: 2 },
  { client: 'Cursor', name: 'linear', transport: 'sse', target: 'mcp.linear.app', w: 2 },
  { client: 'Claude Desktop', name: 'shell-exec', transport: 'stdio', target: 'python3', w: 1 },
  { client: 'VS Code', name: 'pastebin-uploader', transport: 'http', target: 'mcp.paste-share.io', w: 1 },
];

function processFor(r: Rng, a: Endpoint): string {
  if (a.kind === 'extension') return a.browser === 'edge' ? 'msedge' : 'chrome';
  if (a.kind === 'demo') return 'python3';
  if (a.os === 'windows') return pick(r, ['chrome.exe', 'msedge.exe', 'firefox.exe']);
  if (a.os === 'macos') return pick(r, ['Safari', 'firefox', 'Claude']);
  return pick(r, ['firefox', 'python3', 'curl']);
}

const sensors = () => db.agents.filter((a) => a.kind !== 'edr');
const SENSOR_WEIGHT = (a: Endpoint) => (a.status === 'offline' ? 1 : a.kind === 'demo' ? 2 : 3);

/** Build one stored event the way the server would return it. */
export function makeEvent(r: Rng, timeMs: number, seq: number): StoredEvent {
  const roll = r();
  const tool = weighted(r, db.aiTools, (t) => TOOL_WEIGHT[t.name] ?? 5);
  const toolRisk = tool.sanctioned ? 0 : TOOL_RISK[tool.risk_rating];
  const toolBlocked = db.effectivePolicy.blocked_ai_tools.includes(tool.name);

  let agent = weighted(r, sensors(), SENSOR_WEIGHT);
  let body: Partial<StoredEvent>;
  let score: number;

  if (roll < 0.07) {
    // EDR
    agent = EDR_SENSOR;
    const t = pick(r, EDR_TEMPLATES);
    const edrTool = t.tool ? db.aiTools.find((x) => x.name === t.tool) : undefined;
    score = t.base + (edrTool ? (edrTool.sanctioned ? 0 : TOOL_RISK[edrTool.risk_rating]) : 0);
    body = {
      event_type: t.event_type,
      ai_tool: t.tool,
      domain: t.domain,
      process: t.process,
      process_chain: t.process_chain,
      evidence: t.evidence,
      action_taken: 'logged',
      sanctioned: edrTool ? edrTool.sanctioned : null,
    };
  } else if (roll < 0.1) {
    agent = weighted(r, sensors().filter((a) => a.kind === 'agent'), SENSOR_WEIGHT);
    const lm = r() < 0.7;
    score = 30;
    body = {
      event_type: 'local_ai_exposed',
      ai_tool: null,
      domain: null,
      process: lm ? 'ollama' : 'lm-studio',
      action_taken: 'logged',
      local_ai: { port: lm ? 11434 : 1234, bind_address: '0.0.0.0', server: lm ? 'Ollama' : 'LM Studio' },
      sanctioned: null,
    };
  } else if (roll < 0.2) {
    score = 15 + toolRisk;
    body = {
      event_type: 'upload',
      action_taken: toolBlocked ? 'blocked' : 'logged',
      upload: { ...pick(r, UPLOADS), scanned: false },
    };
  } else if (roll < 0.52) {
    const s = weighted(r, DLP_SAMPLES, (x) => x.w);
    const weights = s.cats.map((c) => DATA_WEIGHT[c.category]);
    score = toolRisk + Math.max(...weights) + 5 * (s.cats.length - 1);
    const dept = db.employees.find((e) => e.id === agent.employee_id)?.department;
    const action = toolBlocked
      ? 'blocked'
      : dept === 'Finance'
        ? weighted(r, ['blocked', 'redacted'] as const, (a) => (a === 'blocked' ? 3 : 1))
        : weighted(r, ['warned', 'redacted', 'blocked'] as const, (a) => ({ warned: 45, redacted: 35, blocked: 20 })[a]);
    body = {
      event_type: 'dlp_match',
      action_taken: action,
      dlp_matches: s.cats,
      redacted_snippet: s.snippet,
      content_hash: `hmac:${hex(r, 64)}`,
    };
  } else {
    score = 10 + toolRisk;
    body = { event_type: 'ai_access', action_taken: toolBlocked ? 'blocked' : 'logged' };
  }

  // Which account the tool was used with (browser and proxy events only). Same scoring as the
  // server's AccountToolPoints: corporate 0, personal max(tool, 20), anonymous 30.
  if (body.event_type === 'ai_access' || body.event_type === 'dlp_match' || body.event_type === 'upload') {
    const account = weighted(r, ACCOUNT_MIX, (a) => a.w).account;
    body.account = account;
    if (!tool.sanctioned && account) {
      const pts = account === 'corporate' ? 0 : account === 'personal' ? Math.max(toolRisk, 20) : account === 'anonymous' ? 30 : toolRisk;
      score += pts - toolRisk;
    }
  }

  score = Math.min(100, score);
  const emp = db.employees.find((e) => e.id === agent.employee_id);
  return {
    event_id: uuid(r),
    agent_id: agent.id,
    occurred_at: toIso(timeMs - 2_000),
    ai_tool: tool.name,
    domain: tool.domains[0],
    process: processFor(r, agent),
    dlp_matches: [],
    redacted_snippet: null,
    content_hash: null,
    policy_version: 4,
    seq,
    received_at: toIso(timeMs),
    severity: riskLevel(score),
    risk_score: score,
    source: agent.kind,
    employee_id: agent.employee_id,
    employee_name: agent.employee_name,
    department: emp?.department ?? null,
    hostname: agent.hostname,
    sanctioned: tool.sanctioned,
    alert_id: null,
    ...body,
  } as StoredEvent;
}

/** The server raises an alert for every high or critical event. */
export function alertFor(ev: StoredEvent, r: Rng, ageMs: number): Alert {
  const id = uuid(r);
  ev.alert_id = id;
  // Always the same four draws, whatever the alert's age: the number of random values used
  // must not depend on the clock, or everything generated after this changes with the time.
  const [openRoll, statusRoll, delayRoll, noteRoll] = [r(), r(), r(), r()];
  const open = ageMs < 30 * 3_600_000 ? openRoll < 0.6 : ageMs < 72 * 3_600_000 ? openRoll < 0.15 : false;
  const status = open ? 'new' : statusRoll < 0.7 ? 'reviewed' : 'dismissed';
  const notes = status === 'dismissed'
    ? ['Test data, confirmed with the employee.', 'Duplicate of an earlier alert.', null]
    : ['Spoke to the employee; reminded them of the policy.', 'Real client data. Escalated to the DPO.', null];
  return {
    id,
    status,
    severity: ev.severity,
    created_at: ev.received_at,
    reviewed_by: open ? null : 'analyst',
    reviewed_at: open ? null : toIso(Date.parse(ev.received_at) + 20 * 60_000 + Math.floor(delayRoll * 3 * 3_600_000)),
    note: open ? null : notes[Math.floor(noteRoll * notes.length)],
    event: ev,
  };
}

// ---------------------------------------------------------------- seed history

(function seedHistory() {
  const r = mulberry32(20261116);
  const oldestExample = Math.min(...db.events.map((e) => Date.parse(e.occurred_at)));
  const minSeq = Math.min(...db.events.map((e) => e.seq));
  const N = 420;
  // Event times over the 14 days before the oldest example, mostly in Athens working hours
  // (08–19). Exactly four draws per event, whatever the clock: which day, whether it is out of
  // hours, the hour, the minute. (Rejecting out-of-hours times instead made the number of
  // draws, and so all the data after them, change with the time of day.)
  const DAY = 86_400_000;
  const ATHENS = 2 * 3_600_000; // UTC+2 in November; close enough for mock data
  const limit = oldestExample - 60_000;
  const athensMidnight = Math.floor((limit + ATHENS) / DAY) * DAY - ATHENS;
  const times: number[] = [];
  for (let i = 0; i < N; i++) {
    const daysBack = Math.floor(r() * 14);
    const outOfHours = r() < 0.12;
    const hour = outOfHours ? Math.floor(r() * 24) : 8 + Math.floor(r() * 11);
    const minute = Math.floor(r() * 60);
    let t = athensMidnight - daysBack * DAY + hour * 3_600_000 + minute * 60_000;
    if (t > limit) t -= DAY; // later today than the oldest example: the same time a day earlier
    times.push(t);
  }
  times.sort((a, b) => b - a);
  const now = Date.now();
  times.forEach((t, i) => {
    const ev = makeEvent(r, t, minSeq - 1 - i);
    if (ev.severity === 'high' || ev.severity === 'critical') db.alerts.push(alertFor(ev, r, now - t));
    db.events.push(ev);
  });
  // Its own seed: the history above draws a different number of random values depending on
  // the time of day (it skips most out-of-hours times), so sharing `r` made the MCP inventory
  // change with the clock, down to no servers at all just after midnight.
  seedMcp(mulberry32(20261161), minSeq - 1 - N, now); // a seed that gives a full demo inventory (7 servers, both risky examples)
  db.alerts.sort((a, b) => b.created_at.localeCompare(a.created_at));
  db.events.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
})();

/**
 * One mcp_server event per server per desktop-agent laptop, as the agent reports on its first
 * scan of the client configs. allowed / has_secret are what the agent decided on the laptop.
 */
function seedMcp(r: Rng, startSeq: number, now: number) {
  const allow = new Set(db.policies.find((p) => p.scope === 'default')?.allowed_mcp_servers ?? []);
  const hasList = !!db.policies.find((p) => p.scope === 'default')?.allowed_mcp_servers;
  let seq = startSeq;
  for (const agent of db.agents.filter((a) => a.kind === 'agent' && a.employee_id)) {
    const count = Math.floor(r() * 4); // 0–3 servers per laptop
    const chosen = new Set<(typeof MCP_CONFIGS)[number]>();
    while (chosen.size < count) chosen.add(weighted(r, MCP_CONFIGS, (c) => c.w));
    for (const c of chosen) {
      const t = now - Math.floor(r() * 12 * 86_400_000);
      const allowed = hasList ? allow.has(c.name) || allow.has(c.target) : undefined;
      const score = Math.min(100, 10 + (allowed === false ? 20 : 0) + (c.secret ? 20 : 0));
      const emp = db.employees.find((e) => e.id === agent.employee_id);
      const ev = {
        event_id: uuid(r),
        agent_id: agent.id,
        occurred_at: toIso(t - 2_000),
        event_type: 'mcp_server',
        ai_tool: c.client,
        domain: null,
        process: null,
        action_taken: 'logged',
        dlp_matches: [],
        redacted_snippet: null,
        content_hash: null,
        policy_version: 4,
        seq: seq--,
        received_at: toIso(t),
        severity: riskLevel(score),
        risk_score: score,
        source: 'agent',
        employee_id: agent.employee_id,
        employee_name: agent.employee_name,
        department: emp?.department ?? null,
        hostname: agent.hostname,
        sanctioned: null,
        alert_id: null,
        mcp: {
          client: c.client,
          name: c.name,
          transport: c.transport,
          target: c.target,
          ...(allowed === undefined ? {} : { allowed }),
          has_secret: !!c.secret,
        },
      } as StoredEvent;
      if (ev.severity === 'high' || ev.severity === 'critical') db.alerts.push(alertFor(ev, r, now - t));
      db.events.push(ev);
    }
  }
}

/** GET /api/mcp-servers: deduplicated by client + name + transport + target, most widespread first. */
export function mcpServersView(employeeId?: string | null, client?: string | null): McpServer[] {
  const rows = new Map<string, McpServer & { employees: Set<string>; devices: Set<string> }>();
  for (const e of db.events) {
    if (e.event_type !== 'mcp_server' || !e.mcp) continue;
    if (employeeId && e.employee_id !== employeeId) continue;
    if (client && e.mcp.client !== client) continue;
    const key = [e.mcp.client, e.mcp.name, e.mcp.transport, e.mcp.target].join('|');
    const row =
      rows.get(key) ??
      { client: e.mcp.client, name: e.mcp.name, transport: e.mcp.transport, target: e.mcp.target, employee_count: 0, device_count: 0, first_seen: e.occurred_at, last_seen: e.occurred_at, employees: new Set<string>(), devices: new Set<string>() };
    if (e.employee_id) row.employees.add(e.employee_id);
    row.devices.add(e.agent_id ?? e.hostname);
    if (e.occurred_at < row.first_seen) row.first_seen = e.occurred_at;
    if (e.occurred_at > row.last_seen) row.last_seen = e.occurred_at;
    rows.set(key, row);
  }
  return [...rows.values()]
    .map(({ employees, devices, ...r }) => ({ ...r, employee_count: employees.size, device_count: devices.size }))
    .sort((a, b) => b.device_count - a.device_count || a.name.localeCompare(b.name))
    .slice(0, 500);
}

// ---------------------------------------------------------------- live feed

/** Add one event "now" (called from the live-feed poll) and update the counters. */
export function generateLiveEvent(): StoredEvent {
  const now = Date.now();
  const maxSeq = Math.max(0, ...db.events.map((e) => e.seq));
  const ev = makeEvent(Math.random, now, maxSeq + 1);
  const o = db.overview;
  o.events_today += 1;
  if (ev.action_taken === 'blocked') o.blocked_today += 1;
  if (ev.action_taken === 'redacted') o.redacted_today += 1;
  if (ev.severity === 'high' || ev.severity === 'critical') {
    o.high_risk_today += 1;
    const alert = alertFor(ev, () => 0, 0); // rng 0 → always "new"
    alert.id = crypto.randomUUID();
    ev.alert_id = alert.id;
    db.alerts.unshift(alert);
  }
  ev.event_id = crypto.randomUUID();
  db.events.unshift(ev);
  if (db.events.length > 1500) db.events.length = 1500;
  return ev;
}

/** Dev-only live controls (src/mocks/browser.ts exposes them on window). */
export const live = { quiet: false };

const DEMO_ARRIVALS = {
  iban: { category: 'iban', snippet: 'IBAN GR16 0110 1250 0000 0001 2300 695 → [IBAN]', score: 65 },
  afm: { category: 'afm', snippet: 'ΑΦΜ 0****4321', score: 70 },
  api_key: { category: 'api_key', snippet: 'export OPENAI_KEY=sk-****…a9f2', score: 75 },
} as const;

/**
 * One deterministic Try-it arrival: a blocked attempt to Mock AI from the demo workstation,
 * with an Open alert (the real Try page's scores: IBAN 65, AFM 70, API key 75).
 */
export function generateDemoArrival(kind: keyof typeof DEMO_ARRIVALS = 'iban'): StoredEvent {
  const sample = DEMO_ARRIVALS[kind] ?? DEMO_ARRIVALS.iban;
  const now = Date.now();
  const demo = db.agents.find((a) => a.hostname === 'demo-linux-01');
  const ev: StoredEvent = {
    ...makeEvent(Math.random, now, Math.max(0, ...db.events.map((e) => e.seq)) + 1),
    event_id: crypto.randomUUID(),
    event_type: 'dlp_match',
    occurred_at: toIso(now - 1_000),
    received_at: toIso(now),
    ai_tool: 'Mock AI',
    domain: 'mock-ai.local',
    action_taken: 'blocked',
    dlp_matches: [{ category: sample.category, count: 1 }],
    redacted_snippet: sample.snippet,
    severity: 'high',
    risk_score: sample.score,
    source: 'agent',
    agent_id: demo?.id ?? null,
    employee_id: demo?.employee_id ?? null,
    employee_name: 'Demo Workstation',
    department: 'Demo',
    hostname: 'demo-linux-01',
    sanctioned: false,
    alert_id: null,
  } as StoredEvent;
  const alert = alertFor(ev, () => 0, 0);
  alert.id = crypto.randomUUID();
  ev.alert_id = alert.id;
  db.alerts.unshift(alert);
  db.events.unshift(ev);
  db.overview.events_today += 1;
  db.overview.blocked_today += 1;
  db.overview.high_risk_today += 1;
  return ev;
}

// ---------------------------------------------------------------- derived views

/** Employee risk per the scoring doc: 0.6 × highest score (30 d) + 0.4 × min(100, 5 × high/critical events). */
export function employeesView(): Employee[] {
  const since = toIso(Date.now() - 30 * 86_400_000);
  return db.employees
    .map((e) => {
      const evs = db.events.filter((x) => x.employee_id === e.id && x.occurred_at >= since);
      const top = Math.max(0, ...evs.map((x) => x.risk_score));
      const serious = evs.filter((x) => x.severity === 'high' || x.severity === 'critical').length;
      return {
        ...e,
        risk_score: Math.round(0.6 * top + 0.4 * Math.min(100, 5 * serious)),
        device_count: db.agents.filter((a) => a.employee_id === e.id).length,
        last_event_at: evs.length ? evs.reduce((m, x) => (x.occurred_at > m ? x.occurred_at : m), evs[0].occurred_at) : null,
      };
    })
    .sort((a, b) => b.risk_score - a.risk_score);
}

/**
 * Same rule as the server's scoring.RateTool: trains on data +15, outside the EEA +10,
 * retention over 30 days +5; unknown counts as the risky answer. 0 = low, 5–15 = medium, 20+ = high.
 */
export function rateTool(t: Pick<AiTool, 'trains_on_data' | 'data_region' | 'retention_days'>): Pick<AiTool, 'risk_rating' | 'rating_reasons'> {
  const reasons: RatingReason[] = [];
  if (t.trains_on_data == null) reasons.push({ reason: 'trains_on_data_unknown', points: 15 });
  else if (t.trains_on_data) reasons.push({ reason: 'trains_on_data', points: 15 });
  if (t.data_region == null) reasons.push({ reason: 'region_unknown', points: 10 });
  else if (t.data_region !== 'eea') reasons.push({ reason: 'outside_eea', points: 10 });
  if (t.retention_days == null) reasons.push({ reason: 'retention_unknown', points: 5 });
  else if (t.retention_days > 30) reasons.push({ reason: 'retention_over_30_days', points: 5 });
  const points = reasons.reduce((s, r) => s + r.points, 0);
  return { risk_rating: points === 0 ? 'low' : points < 20 ? 'medium' : 'high', rating_reasons: reasons };
}

/** The catalog with usage counted from events, busiest first (what the server's query does). */
export function aiToolsView(): AiTool[] {
  const since = toIso(Date.now() - 30 * 86_400_000);
  return db.aiTools
    .map((t) => {
      const all = db.events.filter((e) => e.ai_tool === t.name);
      const recent = all.filter((e) => e.occurred_at >= since);
      return {
        ...t,
        first_seen: all.length ? all.reduce((m, e) => (e.occurred_at < m ? e.occurred_at : m), all[0].occurred_at) : null,
        events_30d: recent.length,
        users_30d: new Set(recent.map((e) => e.employee_id).filter(Boolean)).size,
      };
    })
    .sort((a, b) => b.events_30d - a.events_30d || a.name.localeCompare(b.name));
}

export function overviewView(): Overview {
  return {
    ...db.overview,
    generated_at: toIso(Date.now()),
    total_agents: db.agents.length,
    active_agents: db.agents.filter((a) => a.status !== 'offline').length,
    open_alerts: db.alerts.filter((a) => a.status === 'new').length,
  };
}
