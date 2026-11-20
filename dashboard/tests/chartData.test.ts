import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { AiTool, StoredEvent } from '../src/api/schema';
import { incidents } from '../src/sentinel/model';
import { weekColumns } from '../src/sentinel/WeekTimeline';
import {
  activityLink, chartBounds, chartKeyIndex, chartRange, filterChartEvents, linearShare, weekDayFilters,
} from '../src/sentinel/weekly';
import AnalyticsWidget from '../src/sentinel/widgets/AnalyticsWidget';
import { buildChart, heatBins, heatColor, type AnalyticId } from '../src/sentinel/widgets/analyticsData';
import { buildHeroData, buildHeroScale, heroArrivals } from '../src/sentinel/widgets/modules/heroData';
import { buildSensitiveFlow, flowPathFilters, layoutSensitiveFlow } from '../src/sentinel/widgets/modules/sensitiveFlowData';

const now = Date.parse('2026-11-20T10:30:00Z');
const time = '2026-11-20T10:10:00Z';
const bounds = chartRange(7, now);
const tool: AiTool = {
  name: 'ChatGPT', domains: ['chatgpt.com'], first_seen: time, sanctioned: false, in_catalog: true,
  risk_rating: 'high', events_30d: 10, users_30d: 2,
  trains_on_data: null, data_region: null, retention_days: null, rating_reasons: [],
};

function event(id: string, overrides: Partial<StoredEvent> = {}): StoredEvent {
  return {
    event_id: id, occurred_at: time, received_at: time, event_type: 'dlp_match',
    seq: 1, agent_id: 'sensor', hostname: 'workstation', employee_id: 'employee', employee_name: 'Employee',
    department: 'Engineering', source: 'extension', ai_tool: 'ChatGPT', domain: 'chatgpt.com',
    alert_id: null, severity: 'high', risk_score: 75, action_taken: 'blocked',
    dlp_matches: [{ category: 'iban', count: 1 }], ...overrides,
  };
}

function ids(events: StoredEvent[], filters: Parameters<typeof activityLink>[0], tools: AiTool[] = [tool]) {
  const { searchParams } = new URL(activityLink(filters), 'https://sentinel.test');
  return filterChartEvents(events, tools, searchParams).map(({ event_id }) => event_id).sort();
}

const chart = (id: AnalyticId, events: StoredEvent[], tools = [tool]) => buildChart(id, { events, tools, range: 7, now });

describe('Athens chart bounds and evidence', () => {
  it('keeps the lower endpoint and excludes the upper endpoint', () => {
    const events = [event('lower', { occurred_at: bounds.from }), event('upper', { occurred_at: bounds.until })];
    expect(ids(events, chartBounds(bounds))).toEqual(['lower']);
  });

  it('counts each event ID once across paged data', () => {
    const record = event('one');
    expect(chart('daily', [record, record]).total).toBe(1);
  });

  it('keeps the 25-hour Athens autumn date in one daily bucket', () => {
    const range = chartRange(7, Date.parse('2026-10-25T20:00:00Z'));
    expect(range.starts[6] - range.starts[5]).toBe(24 * 3_600_000);
    const nextDay = chartRange(7, Date.parse('2026-10-26T20:00:00Z'));
    expect(nextDay.ends[5] - nextDay.starts[5]).toBe(25 * 3_600_000);
  });

  it('opens both occurrences of the repeated Athens hour from the same heat cell', () => {
    const autumn = Date.parse('2026-10-25T15:00:00Z');
    const records = ['00:10', '01:10', '02:10'].map((clock, index) =>
      event(String(index), { occurred_at: `2026-10-25T${clock}:00Z` }));
    const heat = buildChart('heatmap', { events: records, tools: [], now: autumn, range: 7 });
    expect(heat.rows[6].values[3]).toBe(2);
    expect(ids(records, { ...heat.bounds, scope: 'sensitive', weekday: '6', hour: '3' })).toEqual(['0', '1']);
  });

  it('keeps a canonical alias distinct from unrelated matching team and outcome records', () => {
    const events = [
      event('match', { ai_tool: 'OpenAI chat' }),
      event('wrong tool', { ai_tool: 'Claude', domain: 'claude.ai' }),
      event('wrong team', { department: 'Finance' }),
      event('wrong outcome', { action_taken: 'logged' }),
    ];
    expect(ids(events, { ...chartBounds(bounds), scope: 'sensitive', team: 'Engineering', outcome: 'blocked', tool: tool.name })).toEqual(['match']);
  });

  it('distinguishes an exact attempt link from a link with a selected incident', () => {
    const events = [event('a'), event('b')];
    expect(ids(events, { ...chartBounds(bounds), event: 'a', exact: '1' })).toEqual(['a']);
    expect(ids(events, { ...chartBounds(bounds), event: 'a' })).toEqual(['a', 'b']);
  });

  it('preserves day bounds and repeated path members when opening the Week timeline evidence', () => {
    const params = new URLSearchParams('teamMember=Engineering&teamMember=Finance&event=unrelated&exact=1&scope=sensitive');
    const day = { from: '2026-11-19T22:00:00Z', until: bounds.until };
    const link = new URL(activityLink(weekDayFilters(params, day)), 'https://sentinel.test');
    expect(link.searchParams.getAll('teamMember')).toEqual(['Engineering', 'Finance']);
    expect(link.searchParams.get('event')).toBeNull();
    expect(link.searchParams.get('from')).toBe(day.from);
    expect(link.searchParams.get('until')).toBe(day.until);
  });
});

describe('analytics geometry and counts', () => {
  it('uses zero and proportional lengths even beside a flood', () => {
    expect([linearShare(0, 400), linearShare(1, 400), linearShare(400, 400)]).toEqual([0, 0.0025, 1]);
  });

  it('uses the same integer heat bin ranges for the key and the cells', () => {
    for (const maximum of [1, 2, 5, 15, 400]) {
      const bins = heatBins(maximum);
      for (let value = 0; value <= maximum; value++) {
        const levels = bins.filter(({ low, high }) => low <= value && value <= high).map(({ level }) => level);
        expect(levels).toEqual([heatColor(value, maximum)]);
      }
    }
  });

  it('falls back to a plain title for equally busy heat cells', () => {
    expect(chart('heatmap', [event('first'), event('second', { occurred_at: '2026-11-20T08:00:00Z' })]).finding)
      .toBe('Attempts by weekday and hour');
  });

  it('calls all-mode sensor records events', () => {
    const records = [event('status', { event_type: 'sensor_silent', dlp_matches: [] })];
    const result = buildChart('heatmap', { events: records, tools: [], now, range: 7 }, { metric: 'all' });
    expect(result.unit).toBe('events');
    expect(result.finding).toContain('1 event');
  });

  it('counts an attempt once per distinct category, including EDR evidence', () => {
    const records = [event('file', { event_type: 'taint_flow', dlp_matches: [{ category: 'iban', count: 1 }, { category: 'iban', count: 2 }] })];
    const result = chart('categories', records);
    expect(result.total).toBe(1);
    for (const row of result.rows) {
      expect(row.values[0]).toBe(1);
      expect(ids(records, { ...result.bounds, ...row.filters, scope: 'sensitive' })).toEqual(['file']);
    }
    expect(result.rows).toHaveLength(2);
  });

  it('shows unidentified departments in their own evidence scope', () => {
    const records = [event('unassigned', { department: null }), event('named')];
    const result = chart('departments', records);
    const row = result.rows.find(({ label }) => label === 'Unassigned department')!;
    expect(ids(records, { ...result.bounds, ...row.filters, scope: 'sensitive' })).toEqual(['unassigned']);
  });

  it('keeps missing IDs out of adoption counts and tool evidence', () => {
    const records = [event('a'), event('b'), event('anonymous', { employee_id: null }), event('c', { employee_id: 'second' })];
    const result = chart('adoption', records);
    expect(result.rows[0].values).toEqual([2]);
    expect(ids(records, { ...result.bounds, ...result.rows[0].filters })).toEqual(['a', 'b', 'c']);
  });

  it('uses exact EDR source and signal type in day evidence', () => {
    const records = [
      event('target', { event_type: 'taint_flow', source: 'edr' }),
      event('wrong type', { event_type: 'canary_touch', source: 'edr' }),
      event('wrong source', { event_type: 'taint_flow' }),
    ];
    const result = chart('edr', records);
    expect(result.rows).toHaveLength(4);
    const row = result.rows.find(({ label }) => label === 'Sensitive file flows')!;
    expect(ids(records, { from: result.dayStarts[6], until: result.dayStarts[7], ...row.filters, scope: 'edr' })).toEqual(['target']);
  });

  it('preserves the full destination finding when rows fold into Other', () => {
    const records = [event('alias', { ai_tool: 'OpenAI chat' }), event('b', { ai_tool: 'B', domain: '' }), event('c', { ai_tool: 'C', domain: '' })];
    const source = { events: records, tools: [tool], now, range: 7 as const };
    const compact = buildChart('destinations', source, { top: 2 });
    const full = buildChart('destinations', source, { top: 8 });
    expect(compact.finding).toEqual(full.finding);
    expect(compact.rows.map(({ label }) => label)).toEqual(['B', 'Other · 2 tools']);
  });

  it('ranks Other using the whole scope before filtering one outcome', () => {
    const records = [
      event('largest A blocked', { ai_tool: 'A', domain: '' }), event('largest A logged', { ai_tool: 'A', domain: '', action_taken: 'logged' }),
      event('largest A redacted', { ai_tool: 'A', domain: '', action_taken: 'redacted' }), event('other blocked', { ai_tool: 'B', domain: '' }),
      event('other logged', { ai_tool: 'C', domain: '', action_taken: 'logged' }),
    ];
    expect(ids(records, { ...chartBounds(bounds), scope: 'sensitive', toolGroup: 'other', rows: '2', outcome: 'blocked' })).toEqual(['other blocked']);
  });

  it('links a discovery directly only when both its resolved tool and timestamp match', () => {
    const result = chart('discovery', [
      event('wrong tool', { ai_tool: 'Claude', domain: 'claude.ai' }),
      event('wrong time', { occurred_at: '2026-11-20T10:11:00Z' }),
      event('exact', { ai_tool: 'OpenAI chat' }),
    ], [tool, { ...tool, name: 'Gemini', domains: ['gemini.google.com'] }]);
    expect(result.rows[0].filters?.event).toBe('exact');
    expect(result.rows[1].filters?.event).toBeUndefined();
  });
});

describe('hero and week charts', () => {
  it('uses the exact elapsed range for the last of 24 hourly buckets', () => {
    const hero = buildHeroData([event('visible'), event('future', { occurred_at: '2026-11-20T10:30:00Z' })], '24h', 'attempts', now);
    expect(hero.windowEnd - hero.windowStart).toBe(23.5 * 3_600_000);
    expect(hero.buckets.at(-1)).toMatchObject({ partial: true, end: now, total: 1 });
  });

  it('omits comparisons whose prior evidence coverage is unknown', () => {
    expect(buildHeroData([event('visible')], '30', 'attempts', now)).not.toHaveProperty('delta');
  });

  it('uses the linear default for a 400-attempt flood', () => {
    const records = [event('regular', { occurred_at: '2026-11-19T14:00:00Z' }),
      ...Array.from({ length: 400 }, (_, index) => event(`f-${index}`))];
    const { scale } = buildHeroData(records, '7', 'attempts', now);
    expect(scale.broken).toBe(false);
    expect(scale.toFrac(400) / scale.toFrac(1)).toBeCloseTo(400);
  });

  it('places an odd-domain tick at the same position as its exact value', () => {
    const scale = buildHeroScale([25], false);
    for (const tick of scale.ticks) expect(tick.frac).toBe(scale.toFrac(tick.value));
  });

  it('places the exact event dot at the left edge for an event at from', () => {
    const window = chartRange('24h', now);
    const hero = buildHeroData([event('edge', { occurred_at: window.from })], '24h', 'attempts', now);
    expect(hero.dots[0]).toMatchObject({ key: 'edge', xFrac: 0 });
  });

  it('drills into the grouped incident bucket with all attempts in the incident', () => {
    const records = [
      event('early', { source: 'demo', occurred_at: '2026-11-20T08:30:00Z' }),
      event('late', { source: 'demo' }),
    ];
    const hero = buildHeroData(records, '24h', 'incidents', now);
    const last = hero.buckets.at(-1)!;
    expect(last.total).toBe(1);
    expect(ids(records, {
      scope: 'sensitive', from: last.startIso, until: last.endIso,
      groupFrom: new Date(hero.windowStart).toISOString(), groupUntil: new Date(hero.windowEnd).toISOString(),
    })).toEqual(last.eventIds.sort());
  });

  it('does not highlight cached records when opening the hero', () => {
    expect(heroArrivals([event('cached', { seq: 2 })], null, now).ids.size).toBe(0);
  });

  it('only highlights recent records above the arrival watermark', () => {
    const records = [
      event('old', { seq: 3 }), event('seen', { seq: 2, received_at: bounds.until }),
      event('new', { seq: 4, received_at: bounds.until }),
    ];
    expect([...heroArrivals(records, 2, now).ids]).toEqual(['new']);
  });

  it('caps fresh arrival records even during a flood', () => {
    const records = Array.from({ length: 30 }, (_, index) => event(String(index), { seq: index + 1, received_at: bounds.until }));
    const arrivals = heroArrivals(records, 0, now);
    expect(arrivals.ids.size).toBe(16);
    expect(arrivals.maxSeq).toBe(30);
  });

  it('gives the new attempt a visible mark when its bucket already has a larger stop', () => {
    const records = [event('initial', { source: 'demo', severity: 'critical' }), event('new', { seq: 2, source: 'demo' })];
    const hero = buildHeroData(records, '7', 'incidents', now, new Set(['new']));
    expect(hero.dots.map(({ key }) => key)).toContain('new');
    expect(hero.biggestStop?.key).toBe('initial');
    expect(hero.totalIncidents).toBe(1);
  });

  it('rejects Week incidents after the last bucket instead of clamping them to today', () => {
    const records = [event('in'), event('out', { occurred_at: bounds.until })];
    const columns = weekColumns(incidents(records.map((record) => ({ event: record }))), bounds.starts, bounds.ends);
    expect(columns.map(({ attempts }) => attempts)).toEqual([0, 0, 0, 0, 0, 0, 1]);
  });

  it('scales Week incident columns from the same zero', () => {
    const records = [event('a'), event('b'), event('c', { occurred_at: '2026-11-19T10:10:00Z' })];
    const columns = weekColumns(incidents(records.map((record) => ({ event: record }))), bounds.starts, bounds.ends);
    expect(columns.map(({ height }) => height)).toEqual([0, 0, 0, 0, 0, .5, 1]);
  });
});

describe('sensitive activity flow', () => {
  const records = [
    ...Array.from({ length: 8 }, (_, index) => event(`named-${index}`, {
      ai_tool: `Tool ${index}`, department: `Team ${index}`, domain: 'other.example',
      action_taken: index % 2 ? 'blocked' : 'warned',
    })),
    event('alias', { ai_tool: 'OpenAI chat', department: null }),
    event('alias-2', { ai_tool: 'OpenAI chat', department: null }),
    event('unidentified', { ai_tool: null, domain: '', department: null, action_taken: 'logged' }),
    event('outside', { occurred_at: bounds.until }),
  ];

  it('conserves each node total and all event counts at every column', () => {
    const flow = buildSensitiveFlow(records, [tool], bounds);
    expect(flow.total).toBe(11);
    for (const [nodes, key] of [[flow.teams, 'team'], [flow.tools, 'tool'], [flow.outcomes, 'outcome']] as const) {
      expect(nodes.reduce((total, node) => total + node.total, 0)).toBe(flow.total);
      for (const node of nodes) {
        expect(flow.paths.filter((path) => path[key].id === node.id).reduce((total, path) => total + path.count, 0)).toBe(node.total);
      }
    }
  });

  it('links each displayed triple to its exact event IDs including Other and Unassigned', () => {
    const flow = buildSensitiveFlow(records, [tool], bounds);
    expect(flow.teams.some(({ label }) => label === 'Unassigned')).toBe(true);
    expect(flow.tools.some(({ label }) => label.startsWith('Other'))).toBe(true);
    const expected = new Set(records.filter(({ event_id }) => event_id !== 'outside').map(({ event_id }) => event_id));
    const scoped = flow.paths.flatMap((path) => {
      const matched = ids(records, { ...chartBounds(bounds), scope: 'sensitive', ...flowPathFilters(path) });
      expect(matched).toHaveLength(path.count);
      return matched;
    });
    expect(new Set(scoped)).toEqual(expected);
    expect(scoped).toHaveLength(expected.size);
  });

  it('keeps ribbon identities and the same vertical proportions across widths', () => {
    const flow = buildSensitiveFlow(records, [tool], bounds);
    const compact = layoutSensitiveFlow(flow, 560, 340);
    const wide = layoutSensitiveFlow(flow, 1120, 340);
    expect(compact.paths.map(({ key, height }) => ({ key, height }))).toEqual(wide.paths.map(({ key, height }) => ({ key, height })));
    expect(wide.paths.find(({ count }) => count === 2)!.height).toBeCloseTo(2 * wide.paths[0].height);
  });
});

it('keeps outcome and high heat marks above 3:1 on both Slate surfaces (logged and the faint heat steps are labelled fills)', () => {
  const css = readFileSync(new URL('../src/sentinel/design.css', import.meta.url), 'utf8');
  const block = (selector: string) => css.slice(css.indexOf(selector) + selector.length).split('}')[0];
  const token = (source: string, key: string) => source.match(new RegExp(`--${key}: (#\\w{6})`))?.[1];
  const luminance = (hex: string) => [1, 3, 5].reduce((sum, offset, index) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return sum + [0.2126, 0.7152, 0.0722][index] * (value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  }, 0);
  const contrast = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
  const themes = [
    [':root {', '#5676bd'],
    ['.dark {', '#5b86e6'],
  ];
  expect(css).not.toContain('data-sentinel-theme');
  expect(block(':root {')).toContain('--chart-stopped: var(--outcome-blocked)');
  for (const [base, observed] of themes) {
    // Stopped marks follow the outcome tokens, and every outcome colour except the labelled light neutral is a mark of at least 3:1.

    expect(token(block(base), 'chart-observed')).toBe(observed);
    const surface = token(block(base), 'surface')!;
    for (const key of ['outcome-blocked', 'outcome-redacted', 'outcome-warned', 'chart-observed', 'chart-neutral', 'chart-heat-3', 'chart-heat-4', 'sev-low', 'sev-medium', 'sev-high', 'sev-critical']) {
      expect(contrast(token(block(base), key)!, surface), key).toBeGreaterThanOrEqual(3);
    }
    // Text on a filled outcome colour reaches 4.5:1.
    for (const name of ['blocked', 'redacted', 'warned', 'logged']) {
      expect(contrast(token(block(base), `on-${name}`)!, token(block(base), `outcome-${name}`)!), name).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(token(block(base), 's-primary-ink')!, token(block(base), 's-primary-bg')!)).toBeGreaterThanOrEqual(4.5);
  }
});

it('keeps a heatmap column when moving vertically and at either edge', () => {
  expect(chartKeyIndex('ArrowDown', 17, 168, 24)).toBe(41);
  expect(chartKeyIndex('ArrowUp', 17, 168, 24)).toBe(17);
  expect(chartKeyIndex('ArrowDown', 161, 168, 24)).toBe(161);
});

it('supports Home and End on a hero bucket row', () => {
  expect(chartKeyIndex('Home', 8, 24)).toBe(0);
  expect(chartKeyIndex('End', 8, 24)).toBe(23);
});

function renderDaily(props: Partial<Parameters<typeof AnalyticsWidget>[0]> = {}) {
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AnalyticsWidget, {
    id: 'daily', title: 'Daily outcomes', size: 'L',
    source: { events: [], tools: [], range: 7, now },
    pending: false, error: null, stale: false, updatedAt: now, retry: () => {},
    ...props,
  })));
}

describe('chart rendering', () => {
  it('uses a plot-shaped loading state while history is pending', () => {
    const markup = renderDaily({ pending: true });
    expect(markup).toContain('class="s-chart-skeleton"');
    expect(markup).not.toContain('No data in this range');
  });

  it('offers Retry on a cold failure instead of reporting an empty range', () => {
    const markup = renderDaily({ error: new Error('Activity unavailable') });
    expect(markup).toContain('Retry');
    expect(markup).not.toContain('No data in this range');
  });

  it('preserves the last successful chart and discloses freshness on a refresh error', () => {
    const markup = renderDaily({ source: { events: [event('one')], tools: [], range: 7, now }, stale: true });
    expect(markup).toContain('Last updated');
    expect(markup).toContain('led with 1 attempt');
  });

  it('shows an explicit successful empty state after loading', () => {
    expect(renderDaily()).toContain('No data in this range');
  });

  it('keeps the exact counts table in a visually hidden wrapper while showing the chart', () => {
    const markup = renderDaily({ source: { events: [event('one')], tools: [], range: 7, now } });
    expect(markup).toContain('<div class="sr-only"><table>');
  });

  it('keeps the same chart mark identities at compact and wide sizes', () => {
    const source = { events: [event('one')], tools: [], range: 7 as const, now };
    const marks = (size: 'S' | 'XL') => [...renderDaily({ source, size }).matchAll(/data-mark-key="([^"]+)"/g)]
      .map(([, key]) => key);
    expect(marks('S')).toHaveLength(7);
    expect(marks('S')).toEqual(marks('XL'));
  });
});

describe('plain titles on ties', () => {
  it('uses a plain title when two days are equally busy', () => {
    const events = [event('a'), event('b', { occurred_at: '2026-11-19T10:10:00Z' })];
    expect(chart('daily', events).finding).toBe('Attempts per day');
  });
  it('uses a plain title when two data categories are equally common', () => {
    const events = [event('a'), event('b', { dlp_matches: [{ category: 'afm', count: 1 }] })];
    expect(chart('categories', events).finding).toBe('Attempts by data type');
  });
  it('still names a single leader', () => {
    expect(chart('categories', [event('a'), event('b')]).finding).toContain('appeared most often');
  });
});

describe('two-tone ranked bars and short subtitles', () => {
  const events = [event('a'), event('b', { action_taken: 'redacted' }), event('c', { action_taken: 'warned' }), event('d', { action_taken: 'logged' })];
  const html = renderDaily({ id: 'destinations', title: 'Destinations', source: { events, tools: [tool], range: 7, now } });
  it('draws stopped (blocked + redacted) and not stopped (warned + logged) as two segments, not four', () => {
    expect(html.match(/data-tone="stopped"[^>]*flex-grow:2/g)).toHaveLength(1);
    expect(html.match(/data-tone="rest"[^>]*flex-grow:2/g)).toHaveLength(1);
    expect(html).not.toMatch(/data-outcome="(blocked|redacted|warned|logged)" style="flex-grow/);
  });
  it('keeps the four outcomes in the sr-only table', () => {
    for (const name of ['Blocked', 'Redacted', 'Warned', 'Logged']) expect(html).toContain(`>${name}<`);
  });
  it('shortens the subtitle to the range and source, with the exact range in a title attribute', () => {
    expect(html).toContain('Last 7 days · all sensors');
    expect(html).toMatch(/<span title="[^"]*2026[^"]*">Last 7 days/);
  });
});
