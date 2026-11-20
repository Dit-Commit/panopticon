import { describe, expect, it } from 'vitest';
import type { StoredEvent } from '../src/api/schema';
import page from '../src/mocks/data/events-page.json';
import { aggregateChart } from '../src/sentinel/widgets/analyticsData';

const sample = (page.items as StoredEvent[]).find((event) => event.event_type === 'dlp_match')!;
const tools = Array.from({ length: 7 }, (_, index) => `Tool ${index + 1}`);
const source = {
  events: tools.map((ai_tool) => ({ ...sample, ai_tool, occurred_at: '2026-01-01T10:00:00.000Z' })),
  tools: [], range: 7 as const, today: '2026-01-02T10:00:00.000Z',
};

function destinationRows(input = source) {
  const chart = aggregateChart('destinations', input);
  if (!('forSize' in chart)) throw new Error('Expected a destination chart with size-dependent rows');
  return chart.forSize;
}

describe('chart resizing', () => {
  it('keeps Other linked to the evidence filter matching the settled size', () => {
    const chart = destinationRows();
    expect(chart('M').rows.at(-1)).toMatchObject({ label: 'Other', filters: { toolGroup: 'other', rows: '4' } });
    expect(chart('L').rows.at(-1)).toMatchObject({ label: 'Other', filters: { toolGroup: 'other', rows: '6' } });
  });

  it('reuses the same destination aggregation across size changes', () => {
    const events = [...source.events];
    const chart = destinationRows({ ...source, events });
    events.length = 0;
    expect(chart('M').total).toBe(tools.length);
    expect(chart('XL').rows.map(({ label }) => label)).toEqual(tools);
  });
});
