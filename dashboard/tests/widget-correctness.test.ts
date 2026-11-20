import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keys } from '../src/api/hooks';
import type { DemoMode, Endpoint, McpServer, StoredEvent } from '../src/api/schema';
import { TourProvider } from '../src/components/Tour';
import { mcpServerKey, statusOfMcpServer } from '../src/lib/mcpDiscovery';
import McpServers from '../src/pages/McpServers';
import { Dock } from '../src/sentinel/nav';
import { Gallery } from '../src/sentinel/widgets/Gallery';
import { getWidget, settingsFor } from '../src/sentinel/widgets/registry';
import { WidgetState, WidgetUnavailable, type WidgetSource } from '../src/sentinel/widgets/states';
import type { WidgetContext } from '../src/sentinel/widgets/types';
import { WidgetContent } from '../src/sentinel/widgets/WidgetCard';
import { maxWidgets } from '../src/sentinel/workspaces/store';

// The registry imports the browser motion preference at module load.
vi.hoisted(() => {
  Object.assign(globalThis, {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
});

const time = '2026-11-20T10:00:00Z';
const query = (data: unknown, props: Partial<WidgetSource> = {}): WidgetSource => ({
  data, dataUpdatedAt: Date.parse(time), isPending: false, isError: false, refetch: vi.fn(), ...props,
});
const event = (props: Partial<StoredEvent> = {}): StoredEvent => ({
  event_id: 'sensitive-event', seq: 1, event_type: 'dlp_match', occurred_at: time, received_at: time,
  action_taken: 'blocked', employee_name: 'Alex', ai_tool: 'ChatGPT',
  dlp_matches: [{ category: 'iban', count: 1 }], ...props,
} as StoredEvent);
const server = (props: Partial<McpServer> = {}): McpServer => ({
  client: 'Cursor', name: 'Notion', transport: 'http', target: 'mcp.notion.com',
  device_count: 2, employee_count: 2, first_seen: time, last_seen: time, ...props,
});
const view = (node: React.ReactNode, route = '/') =>
  renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [route] }, node));
const context = (type: string, settings = {}): WidgetContext => ({
  size: 'M', instance: 'shared', width: 500, height: 260, preview: false,
  settings: settingsFor(type, settings), setSetting: vi.fn(),
});
const widget = (type: string, data: unknown, settings = {}) =>
  view(getWidget(type)!.render(data, context(type, settings)));
const failed = { isError: true, error: new Error('Request failed') };
const feed = () => ({ ...query({ items: [] }), fresh: new Set() });

beforeEach(() => vi.setSystemTime(new Date(time)));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('shared widget states', () => {
  it('shows a skeleton while the first request is pending', () => {
    const html = view(createElement(WidgetState, { sources: [query(undefined, { isPending: true })], empty: true }));
    expect(html).toContain('Loading widget data');
    expect(html).not.toContain('No data in this range');
  });

  it('shows the empty state on a successful empty response', () => {
    expect(view(createElement(WidgetState, { sources: [query([])], empty: true }))).toContain('No data in this range');
  });

  it('shows a load failure and a Retry instead of the empty state when there is no cached response', () => {
    const html = view(createElement(WidgetState, { sources: [query(undefined, failed)], empty: true }));
    expect(html).toContain('Request failed');
    expect(html).toContain('Retry');
    expect(html).not.toContain('No data in this range');
  });

  it('retries the failed request', () => {
    const good = query([]);
    const bad = query(undefined, failed);
    const result = WidgetState({ sources: [good, bad] });
    expect(isValidElement(result) && result.type).toBe(WidgetUnavailable);
    if (isValidElement<React.ComponentProps<typeof WidgetUnavailable>>(result)) result.props.retry?.();
    expect(bad.refetch).toHaveBeenCalledOnce();
    expect(good.refetch).not.toHaveBeenCalled();
  });

  it('keeps cached results and reports their age after a failed refresh', () => {
    const cached = query([1], { ...failed, dataUpdatedAt: Date.parse('2026-11-20T09:57:00Z') });
    const html = view(createElement(WidgetState, { sources: [cached], children: 'Last successful result' }));
    expect(html).toMatch(/Refresh failed · updated 3\smin ago/);
    expect(html).toContain('Last successful result');
  });

  it('keys the widget subtree by module type when an instance id is reused', () => {
    const live = WidgetContent({ ...context('live-feed'), module: getWidget('live-feed')! });
    const people = WidgetContent({ ...context('people-risk'), module: getWidget('people-risk')! });
    expect(live.key).toBe('live-feed');
    expect(people.key).toBe('people-risk');
  });
});

describe('late widgets', () => {
  it('links Live feed rows to the Inbox event rather than the alert id', () => {
    const html = widget('live-feed', { activity: query([event({ alert_id: 'alert-id' })]), feed: feed() });
    expect(html).toMatch(/view=activity[^"]*event=sensitive-event/);
    expect(html).not.toContain('alert-id');
  });

  it('renders Live feed detections with null DLP matches', () => {
    const row = event({ event_type: 'taint_flow', dlp_matches: null as unknown as StoredEvent['dlp_matches'] });
    expect(widget('live-feed', { activity: query([row]), feed: feed() })).toContain('Sensitive files');
  });

  it('shows every detected Live feed category', () => {
    const row = event({ dlp_matches: [{ category: 'iban', count: 1 }, { category: 'api_key', count: 1 }] });
    expect(widget('live-feed', { activity: query([row]), feed: feed() })).toContain('Bank account numbers, Access keys');
  });

  it('describes the thirty-second history refresh in the gallery', () => {
    expect(getWidget('live-feed')!.description).toContain('every 2 s');
  });

  it('names the People risk ranking after the score and its time window', () => {
    expect(widget('people-risk', query([]))).toContain('People by 30-day risk score');
  });

  it('renders a People risk score of zero with zero bar fill', () => {
    const html = widget('people-risk', query([{ id: 'alex', name: 'Alex', department: 'Sales', risk_score: 0, device_count: 1 }]));
    expect(html).toContain('style="width:0%"');
  });

  it('labels the default configuration and saved scope counts in Policy posture', () => {
    const html = widget('policy-posture', query([
      { scope: 'default', mode: 'monitor', fail_mode: 'closed', blocked_ai_tools: ['tool'], dlp_categories: ['iban'] },
      { scope: 'employee' },
    ]));
    expect(html).toContain('Default configuration');
    expect(html).toContain('Monitor');
    expect(html).toContain('Fail closed (block)');
    expect(html).toMatch(/Tools on default block list<\/span><strong>1/);
    expect(html).toMatch(/Saved scope overrides<\/span><strong>1/);
  });

  it('shows the unavailable state when the policy list has no default', () => {
    const html = widget('policy-posture', query([{ scope: 'employee' }]));
    expect(html).toContain('Default policy unavailable');
    expect(html).not.toContain('Saved scope overrides');
  });

  it('normalizes MCP server names before comparing them to the default list', () => {
    expect(statusOfMcpServer(server(), [' NOTION '])).toBe('allowed');
  });

  it('matches a remote MCP host against the default list', () => {
    const html = widget('mcp-servers', {
      servers: query([server()]),
      policies: query([{ scope: 'default', allowed_mcp_servers: ['MCP.NOTION.COM'] }]),
    });
    expect(html).toContain('On default list');
  });

  it('reports a missing MCP match in terms of what the dashboard can see', () => {
    const html = widget('mcp-servers', {
      servers: query([server({ transport: 'stdio' })]),
      policies: query([{ scope: 'default', allowed_mcp_servers: ['mcp.notion.com'] }]),
    });
    expect(html).toContain('No visible match');
  });

  it('keeps discovery rows and labels policy unknown when policies fail', () => {
    const html = widget('mcp-servers', { servers: query([server()]), policies: query(undefined, failed) });
    expect(html).toContain('Policy unknown');
    expect(html).toContain('Retry');
    expect(html).not.toContain('No default allow list');
  });

  it('withholds the MCP headline count on first load', () => {
    const html = widget('mcp-servers', { servers: query(undefined, { isPending: true }), policies: query([]) });
    expect(html).toContain('Loading widget data');
    expect(html).not.toContain('0 discovery records');
  });

  it('opens the exact MCP record selected by its transport-inclusive tuple', () => {
    const rows = [server(), server({ transport: 'sse' })];
    const html = widget('mcp-servers', { servers: query(rows), policies: query([]) });
    const client = new QueryClient();
    client.setQueryData(keys.mcpServers({}), rows);
    client.setQueryData(keys.policies, []);
    const route = '/mcp-servers?server=' + encodeURIComponent(mcpServerKey(rows[1]));
    expect(html).toContain(route);
    const table = view(createElement(QueryClientProvider, { client }, createElement(McpServers)), route)
      .match(/<tbody.*?<\/tbody>/)?.[0];
    expect(table).toContain('sse');
    expect(table).not.toContain('http');
  });

  it('passes exact Athens Today bounds to Inbox and excludes events at the upper bound', () => {
    const rows = [event(), event({ occurred_at: '2026-11-19T21:59:59Z' }), event({ occurred_at: '2026-11-20T22:00:00Z' })];
    const html = widget('outcome-mix', query(rows), { range: '1' });
    expect(html).toContain('from=2026-11-19T22%3A00%3A00Z');
    expect(html).toContain('until=2026-11-20T22%3A00%3A00Z');
    expect(html).toContain('1 attempt');
  });

  it('uses a 23-hour Athens day when daylight saving starts', () => {
    vi.setSystemTime(new Date('2026-03-29T08:00:00Z'));
    const html = widget('outcome-mix', query([event({ occurred_at: '2026-03-29T08:00:00Z' })]), { range: '1' });
    expect(html).toContain('from=2026-03-28T22%3A00%3A00Z');
    expect(html).toContain('until=2026-03-29T21%3A00%3A00Z');
  });

  it('updates the Today window when the Athens date advances with unchanged events', () => {
    const rows = query([event()]);
    expect(widget('outcome-mix', rows, { range: '1' })).toContain('1 attempt');
    vi.setSystemTime(new Date('2026-11-20T22:00:00Z'));
    expect(widget('outcome-mix', rows, { range: '1' })).toContain('No attempts');
  });

  it('shows No attempts for the zero denominator without inventing a stopped percentage', () => {
    const html = widget('outcome-mix', query([]));
    expect(html).toContain('No attempts');
    expect(html).not.toContain('0%');
  });

  it('draws one proportion bar with a segment as wide as one in a thousand and the exact count in the legend', () => {
    const rows = [event(), ...Array.from({ length: 999 }, () => event({ action_taken: 'logged' }))];
    const html = widget('outcome-mix', query(rows));
    expect(html).toMatch(/width:0\.1%/);
    expect(html).toMatch(/Blocked <strong>1<\/strong>/);
    expect(html).not.toContain('stroke-dasharray');
  });

  it('titles the outcome mix with the computed share', () => {
    const rows = [event(), event({ action_taken: 'redacted' }), event({ action_taken: 'warned' }), event({ action_taken: 'logged' })];
    expect(widget('outcome-mix', query(rows))).toContain('50% of 4 attempts stopped');
  });

  it('provides an accessible table of the exact outcome counts', () => {
    const html = widget('outcome-mix', query([event()]));
    expect(html).toMatch(/<div><table class="sr-only".*<th scope="row">Blocked<\/th><td>1<\/td>/);
  });

  it('shows a retryable Outcome split error without a zero or empty headline', () => {
    const html = widget('outcome-mix', query(undefined, failed));
    expect(html).toContain('Outcome split unavailable');
    expect(html).not.toMatch(/0%|0 attempts|No attempts/);
  });

  it('labels Shadow AI event counts', () => {
    const html = widget('shadow-ai', query([{ name: 'Unknown AI', events_30d: 40, risk_rating: 'low' }]));
    expect(html).toContain('40 events');
  });

  it('makes a low tool-risk badge neutral and retains Unlisted', () => {
    const html = widget('shadow-ai', query([{ name: 'Unknown AI', events_30d: 40, risk_rating: 'low' }]));
    expect(html).toMatch(/class="s-xpill\s*">Tool risk · low/);
    expect(html).toContain('Unlisted');
  });
});

it.each([
  ['people-risk', query(undefined, failed), 'Employee risk scores unavailable'],
  ['policy-posture', query(undefined, failed), 'Default policy unavailable'],
  ['shadow-ai', query(undefined, failed), 'AI tool inventory unavailable'],
  ['live-feed', { activity: query(undefined, failed), feed: { ...query(undefined, failed), fresh: new Set() } }, 'Activity feed unavailable'],
  ['mcp-servers', { servers: query(undefined, failed), policies: query([]) }, 'MCP inventory unavailable'],
])('surfaces a failed %s load in the shared retry state', (type, input, message) => {
  const html = widget(type, input);
  expect(html).toContain(message);
  expect(html).toContain('Retry');
  expect(html).not.toContain('No data in this range');
});

it('disables gallery additions on a board with 24 cards', () => {
  const html = view(createElement(Gallery, {
    present: new Set(['outcome-mix']), count: maxWidgets, onAdd: vi.fn(), onClose: vi.fn(),
  }));
  expect(html).toContain('This board has 24 widgets.');
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Add Outcome split"/);
});

function dockView(mode: DemoMode | undefined, sensors: Pick<Endpoint, 'kind'>[]) {
  vi.stubGlobal('location', new URL('http://localhost/'));
  const client = new QueryClient();
  client.setQueryData(keys.agents({}), sensors);
  if (mode) client.setQueryData(keys.demoMode, mode);
  const noop = () => {};
  const dock = createElement(Dock, {
    placement: 'bottom',
    chrome: {
      openCount: null, dark: false, onFind: noop, onWarmFind: noop, onTheme: noop, onHelp: noop,
      onDesign: noop, onCustomizeDock: noop, onDemo: noop, warm: noop,
    },
  });
  return view(createElement(QueryClientProvider, { client }, createElement(TourProvider, { children: dock })));
}

it('renders the dock demo marker from the server setting even with no sensor inventory', () => {
  expect(dockView({ show_demo: true }, [])).toContain('aria-label="Demo environment"');
});

it('renders the dock demo marker on an older server with demo sensors', () => {
  expect(dockView(undefined, [{ kind: 'demo' }])).toContain('aria-label="Demo environment"');
});

it('leaves a Demo data control in Overflow when the marker is off', () => {
  const html = dockView({ show_demo: false }, [{ kind: 'demo' }]);
  expect(html).not.toContain('aria-label="Demo environment"');
  expect(html).toMatch(/<button[^>]*>.*Demo data<\/button>/);
});
