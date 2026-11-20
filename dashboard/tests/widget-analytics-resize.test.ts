import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { StoredEvent } from '../src/api/schema';
import page from '../src/mocks/data/events-page.json';
import AnalyticsWidget from '../src/sentinel/widgets/AnalyticsWidget';
import { buildChart } from '../src/sentinel/widgets/analyticsData';
import type { Size } from '../src/sentinel/widgets/types';

const sample = (page.items as StoredEvent[]).find((event) => event.event_type === 'dlp_match')!;
const now = Date.parse('2026-01-02T10:00:00.000Z');
const tools = Array.from({ length: 10 }, (_, index) => `Tool ${String(index + 1).padStart(2, '0')}`);
const source = {
  events: tools.map((ai_tool, index) => ({ ...sample, event_id: `event-${index}`, ai_tool, domain: '', occurred_at: '2026-01-01T10:00:00.000Z' })),
  tools: [], range: 7 as const, now,
};
const sizes: Size[] = ['S', 'M', 'L', 'XL'];

function render(size: Size, input = source) {
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AnalyticsWidget, {
    id: 'destinations', title: 'Sensitive destinations', size, source: input,
    pending: false, error: null, stale: false, updatedAt: now, retry: () => {},
  })));
}

const marks = (markup: string) => [...markup.matchAll(/data-mark-key="([^"]+)"/g)].map(([, key]) => key);

describe('chart resizing', () => {
  it('keeps Other linked to the same evidence filter at every size', () => {
    const chart = buildChart('destinations', source);
    const other = chart.rows.at(-1)!;
    expect(other).toMatchObject({ key: 'group:other', label: 'Other · 3 tools', filters: { toolGroup: 'other', rows: '8' } });
    expect(chart.total).toBe(tools.length);
  });

  it('reuses the same destination aggregation across size changes', () => {
    const events = [...source.events];
    const chart = buildChart('destinations', { ...source, events });
    events.length = 0;
    expect(chart.total).toBe(tools.length);
    expect(chart.rows.map(({ label }) => label)).toEqual([...tools.slice(0, 7), 'Other · 3 tools']);
  });

  it('shows the same rows, totals and Other label at every card size', () => {
    const chart = buildChart('destinations', source);
    for (const size of sizes) {
      const markup = render(size);
      for (const row of chart.rows) expect(markup).toContain(row.label);
      expect(markup).toContain(chart.finding);
    }
  });

  it('renders the same marks at every card size', () => {
    const expected = marks(render('XL'));
    expect(expected.length).toBeGreaterThan(0);
    for (const size of sizes) expect(marks(render(size))).toEqual(expected);
  });
});
