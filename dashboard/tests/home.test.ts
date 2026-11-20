import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const store = new Map<string, string>();
  Object.assign(globalThis, {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value), clear: () => store.clear() },
  });
});
import type { StoredEvent } from '../src/api/schema';
import { calendarCells, calendarFrom, monthLabels, seriesCells, floodDay, heatKey, quartileLevels, incidentStory, kpiStrip, rankIncidents, topIncidents } from '../src/sentinel/widgets/modules/homeData';
import { incidents } from '../src/sentinel/model';
import { initialState, readState, retiredWorkspaceTarget, templates, workspaceStore } from '../src/sentinel/workspaces/store';

const NOW = Date.parse('2026-11-19T10:00:00Z');
let n = 0;
const event = (over: Partial<StoredEvent> = {}): StoredEvent => ({
  event_id: `e${++n}`, seq: n, agent_id: 'a1', source: 'extension', event_type: 'dlp_match', occurred_at: '2026-11-18T09:00:00Z', received_at: '2026-11-18T09:00:00Z',
  severity: 'medium', risk_score: 40, action_taken: 'blocked', ai_tool: 'ChatGPT', employee_id: 'p1', employee_name: 'Ada', hostname: 'h1',
  dlp_matches: [{ category: 'iban', count: 1 }], ...over,
} as unknown as StoredEvent);

describe('KPI strip', () => {
  it('counts each AI agent once per machine and program, not once per detection', () => {
    const ev = (id: string, host: string, tool: string | null, chain: string[]) => ({ event_id: id, seq: 1, occurred_at: new Date(NOW - 3600e3).toISOString(), received_at: new Date(NOW - 3600e3).toISOString(), source: 'edr', agent_id: 'a-' + host, hostname: host, event_type: 'agent_detected', action_taken: 'logged', ai_tool: tool, process_chain: chain, dlp_matches: [] }) as unknown as Parameters<typeof kpiStrip>[0][number];
    const events = [
      ev('1', 'demo-linux-01', 'Claude', ['bash', 'node:claude']),
      ev('2', 'demo-linux-01', 'Claude', ['bash', 'node:claude']),
      ev('3', 'demo-linux-01', 'Claude', ['bash', 'node:claude']),
      ev('4', 'demo-linux-01', null, ['bash', 'node:codex']),
      ev('5', 'edr-replay-demo', 'Claude', ['bash', 'node:claude']),
    ];
    const agents = kpiStrip(events, [], 7, NOW).find((k) => k.key === 'agents')!;
    expect(agents.value).toBe(3);
    expect(agents.hint).toContain('5 detections');
  });

  it('counts stopped attempts, people, unapproved tools and agents for the range only', () => {
    const events = [
      event(), event({ action_taken: 'redacted', employee_id: 'p2' }), event({ action_taken: 'logged', event_type: 'ai_access', dlp_matches: [] }),
      event({ event_type: 'agent_detected', source: 'edr', action_taken: 'logged', ai_tool: 'Claude Code', dlp_matches: [], employee_id: null }),
      event({ occurred_at: '2026-11-01T09:00:00Z' }),
    ];
    const tiles = Object.fromEntries(kpiStrip(events, [], 7, NOW).map((tile) => [tile.key, tile.value]));
    expect(tiles.stopped).toBe(2);
    expect(tiles.people).toBe(2);
    expect(tiles.agents).toBe(1);
  });
  it('links each number to its evidence', () => {
    const [stopped, , tools, agents] = kpiStrip([], [], 7, NOW);
    expect(stopped.to).toContain('outcome=stopped');
    expect(tools.to).toBe('/ai-tools');
    expect(agents.to).toContain('eventType=agent_detected');
  });
});

describe('incident cards', () => {
  it('ranks fresh first, then severity, then stopped, then recency', () => {
    const quiet = event({ severity: 'low', occurred_at: '2026-11-18T12:00:00Z' });
    const critical = event({ severity: 'critical' });
    const warned = event({ severity: 'high', action_taken: 'warned' });
    const stoppedHigh = event({ severity: 'high' });
    const groups = incidents([quiet, critical, warned, stoppedHigh].map((e) => ({ event: e })));
    expect(rankIncidents(groups).map((g) => g.lead.event.event_id)).toEqual([critical, stoppedHigh, warned, quiet].map((e) => e.event_id));
    expect(rankIncidents(groups, new Set([quiet.event_id]))[0].lead.event.event_id).toBe(quiet.event_id);
  });
  it('tells a DLP incident as one plain sentence', () => {
    const [group] = topIncidents([event()], 7, 3, new Set(), NOW);
    expect(incidentStory(group)).toBe('IBAN pasted into ChatGPT');
  });
  it('keeps only the requested number of cards', () => {
    expect(topIncidents([event(), event(), event(), event()], 7, 2, new Set(), NOW)).toHaveLength(2);
  });
});

describe('calendar', () => {
  it('lays out whole Monday-to-Sunday weeks ending with the current week, and marks days before the history as outside', () => {
    const cells = calendarCells([], NOW);
    expect(cells).toHaveLength(35);
    expect(cells.filter((c) => c.state === 'future')).toHaveLength(3); // Thu 19 Nov: Fri, Sat, Sun to come
    expect(cells.filter((c) => c.state === 'outside').length).toBeGreaterThan(0);
  });
  it('counts sensitive attempts on their Athens day', () => {
    const cells = calendarCells([event({ occurred_at: '2026-11-17T22:30:00Z' }), event({ occurred_at: '2026-11-18T08:00:00Z' })], NOW);
    expect(cells.find((c) => c.count === 2)?.label).toMatch(/18/);
  });
  it('shades days by quartile: no attempts 0, quietest quarter 1, busiest quarter 4', () => {
    const level = quartileLevels([1, 2, 3, 4, 5, 6, 7, 8].map((count) => ({ count })));
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map(level)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });
  it('gives busy weekdays different shades instead of one (the log-step problem)', () => {
    const level = quartileLevels([1, 2, 3, 14, 18, 22, 26, 30, 35, 41].map((count) => ({ count })));
    expect(new Set([14, 22, 30, 41].map(level)).size).toBeGreaterThanOrEqual(3);
  });
  it('does not let one flood day flatten the other days', () => {
    const level = quartileLevels([12, 16, 20, 24, 28, 500].map((count) => ({ count })));
    expect(level(12)).toBeLessThan(level(28));
  });
  it('prints the counts that fall in each level as the key', () => {
    const cells = [1, 2, 100].map((count) => ({ start: 0, end: 1, count, label: '', state: 'data' as const }));
    expect(heatKey(cells).map((k) => k.text)).toEqual(['1', '2', '100']);
  });
  it('GitHub calendar: nine whole weeks from the server series, a day counts every severity, days after today are future', () => {
    const points = [{ t: '2026-11-17T22:00:00Z', low: 1, medium: 2, high: 3, critical: 4 }];
    const cells = seriesCells(points, NOW, 9);
    expect(cells).toHaveLength(63);
    expect(cells.find((cell) => cell.count === 10)?.label).toMatch(/18/);
    expect(cells.filter((cell) => cell.state === 'future')).toHaveLength(3);
  });
  it('GitHub calendar starts on a Monday, eight weeks before this week', () => {
    expect(calendarFrom(NOW, 9)).toBe('2026-09-20T21:00:00Z'); // Mon 21 Sep 00:00 Athens (UTC+3)
  });
  it('GitHub calendar labels a week column only where a new month starts', () => {
    const labels = monthLabels(seriesCells([], NOW, 9));
    expect(labels.filter(Boolean)).toEqual(['Sep', 'Oct', 'Nov']);
    expect(labels).toHaveLength(9);
  });
  it('labels a flood day only when it is clearly above the rest', () => {
    const day = (count: number) => ({ start: 0, end: 1, count, label: 'x', state: 'data' as const });
    expect(floodDay([day(2), day(3), day(60)])?.count).toBe(60);
    expect(floodDay([day(4), day(5), day(6)])).toBeUndefined();
  });
});

describe('workspace migration', () => {
  const legacyOverview = () => ({
    id: 'overview', name: 'Overview', template: 'overview',
    widgets: ['hero-activity', 'attention', 'outcome-mix', 'stopped', 'coverage', 'policy-posture', 'live-feed', 'shadow-ai'].map((t) => ({ i: t, type: t, settings: {} })),
    layouts: { lg: [['hero-activity', 0, 0, 12, 7], ['attention', 0, 7, 6, 7], ['outcome-mix', 6, 7, 6, 5], ['stopped', 0, 14, 4, 5], ['coverage', 4, 14, 4, 5], ['policy-posture', 8, 14, 4, 5], ['live-feed', 0, 19, 6, 6], ['shadow-ai', 6, 19, 6, 6]].map(([i, x, y, w, h]) => ({ i, x, y, w, h })) },
  });
  const custom = { id: 'mine', name: 'Mine', template: null, widgets: [{ i: 'edr', type: 'edr', settings: { range: '30' } }], layouts: { lg: [{ i: 'edr', x: 0, y: 0, w: 12, h: 6 }] } };
  const old = (workspaces: unknown[], active = 'overview') => JSON.stringify({ version: 1, active, workspaces });

  beforeEach(() => workspaceStore.reset(initialState()));

  const legacyInsights = () => {
    const rows: [string, number, number, number, number][] = [['heatmap', 0, 0, 6, 6], ['categories', 6, 0, 6, 6], ['departments', 0, 6, 6, 6], ['destinations', 6, 6, 6, 6], ['people-risk', 0, 12, 6, 5], ['mcp-servers', 6, 12, 6, 5], ['sensitive-flow', 0, 17, 12, 9]];
    return { id: 'insights', name: 'Insights', template: 'insights', widgets: rows.map(([t]) => ({ i: t, type: t, settings: {} })), layouts: { lg: rows.map(([i, x, y, w, h]) => ({ i, x, y, w, h })) } };
  };
  it('turns an untouched version-1 Overview and Insights into the new Overview and Analysis', () => {
    const state = readState(old([legacyOverview(), legacyInsights()]));
    expect(state.workspaces.map((w) => w.id)).toEqual(['overview', 'analysis']);
    expect(state.workspaces[0].widgets.map((w) => w.type)).toContain('kpi-strip');
    expect(state.workspaces[1].widgets.map((w) => w.type)).toContain('hero-activity');
    expect(state.version).toBe(2);
  });
  it('moves the active tab from a replaced Insights board to Analysis', () => {
    expect(readState(old([legacyOverview(), legacyInsights()], 'insights')).active).toBe('analysis');
  });
  it('keeps an Insights board the person changed, as a custom board', () => {
    const changed = legacyInsights();
    changed.widgets = changed.widgets.slice(1);
    changed.layouts.lg = changed.layouts.lg.slice(1);
    const state = readState(old([legacyOverview(), changed]));
    expect(state.workspaces.map((w) => w.id)).toEqual(['overview', 'insights']);
    expect(state.workspaces[1]).toMatchObject({ template: null });
    expect(state.workspaces[1].widgets).toHaveLength(6);
  });
  it('keeps a customised or custom board without loss', () => {
    const state = readState(old([legacyOverview(), custom]));
    expect(state.workspaces.find((w) => w.id === 'mine')).toMatchObject({ name: 'Mine', widgets: [{ type: 'edr', settings: { range: '30' } }] });
  });
  it('keeps a changed Overview as the person left it', () => {
    const changed = legacyOverview();
    changed.widgets = changed.widgets.slice(0, 7);
    changed.layouts.lg = changed.layouts.lg.slice(0, 7);
    expect(readState(old([changed])).workspaces[0].widgets).toHaveLength(7);
  });
  it('sends retired workspace links to Analysis unless a board with that id exists', () => {
    expect(retiredWorkspaceTarget('insights', ['overview', 'analysis'])).toBe('analysis');
    expect(retiredWorkspaceTarget('edr', ['overview'])).toBe('analysis');
    expect(retiredWorkspaceTarget('insights', ['overview', 'insights'])).toBeNull();
    expect(retiredWorkspaceTarget('analysis', [])).toBeNull();
    expect(retiredWorkspaceTarget(null, [])).toBeNull();
  });
  it('offers only Overview and Analysis templates', () => {
    expect(Object.keys(templates)).toEqual(['overview', 'analysis']);
  });
});

describe('colours and tooltip motion', () => {
  const css = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  it('draws no hatching in charts', () => {
    expect(css('../src/sentinel/widgets/analytics.css')).not.toContain('repeating-linear-gradient');
    expect(readFileSync(new URL('../src/sentinel/widgets/modules/heroActivity.tsx', import.meta.url), 'utf8')).not.toContain('<pattern');
  });
  it('never uses the critical red as a fill for an outcome', () => {
    expect(css('../src/sentinel/design.css')).toMatch(/--outcome-blocked: #[0-9a-f]{6}/);
    expect(css('../src/sentinel/widgets/analytics.css')).not.toMatch(/--chart-mark: var\(--s-critical/);
  });
  it('glides the chart tooltip in about 120 ms and is instant under reduced motion', () => {
    const tooltip = css('../src/sentinel/tooltip.css');
    expect(tooltip).toMatch(/\.s-tip-glide\[data-glide\] \{ transition: transform var\(--motion-quick, 120ms\)/);
    expect(tooltip).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.s-tip-glide\[data-glide\] \{ transition: none/);
    expect(tooltip).toContain('[data-motion="reduce"] .s-tip-glide { transition: none; }');
  });
});
