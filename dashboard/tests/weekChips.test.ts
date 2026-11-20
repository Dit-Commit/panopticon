import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { StoredEvent } from '../src/api/schema';
import { groupIncidentsByDay, trendText } from '../src/sentinel/dayGroups';
import { incidents } from '../src/sentinel/model';
import { DayChips, weekChips, weekColumns } from '../src/sentinel/WeekTimeline';
import { chartKeyIndex, chartRange } from '../src/sentinel/weekly';

const now = Date.parse('2026-11-20T10:30:00Z');
const range = chartRange(7, now);

let counter = 0;
function event(at: string, severity: StoredEvent['severity'] = 'low', employee = `e${counter}`): StoredEvent {
  counter++;
  return {
    event_id: `id-${counter}`, occurred_at: at, received_at: at, event_type: 'dlp_match', seq: counter,
    agent_id: 'sensor', hostname: `host-${employee}`, employee_id: employee, employee_name: employee,
    department: 'Engineering', source: 'extension', ai_tool: 'ChatGPT', domain: 'chatgpt.com',
    severity, risk_score: 10, action_taken: 'logged',
  } as StoredEvent;
}
const rows = (...records: StoredEvent[]) => incidents(records.map((record) => ({ event: record })));
const columnsOf = (list: ReturnType<typeof rows>) => weekColumns(list, range.starts, range.ends).map((column) => ({
  ...column,
  critical: column.group.filter(({ lead }) => lead.event.severity === 'critical').length,
  high: column.group.filter(({ lead }) => lead.event.severity === 'high').length,
}));
// three incidents on Wed 18 (two high, one critical), one on Thu 19, two on Fri 20 (today)
const sample = rows(
  event('2026-11-18T09:00:00Z', 'high'), event('2026-11-18T10:00:00Z', 'high'), event('2026-11-18T11:00:00Z', 'critical'),
  event('2026-11-19T09:00:00Z'), event('2026-11-20T08:00:00Z'), event('2026-11-20T09:00:00Z'),
);

describe('week day chips', () => {
  const chips = weekChips(columnsOf(sample), range.partial);

  it('starts with All week, then seven days', () => {
    expect(chips).toHaveLength(8);
    expect(chips[0]).toMatchObject({ key: 'all', label: 'All week', count: 6, day: false });
  });

  it('shows weekday, date and count per day, today marked partial', () => {
    expect(chips[7]).toMatchObject({ label: 'Fri 20', count: 2, today: true });
    expect(chips[7].name).toContain('today, partial');
    expect(chips[6]).toMatchObject({ label: 'Thu 19', count: 1, today: false });
  });

  it('gives severity markers only to days with high or critical incidents', () => {
    expect(chips[5]).toMatchObject({ label: 'Wed 18', high: 2, critical: 1, urgent: 3 });
    expect(chips[5].name).toContain('3 high or critical');
    expect(chips[6]).toMatchObject({ urgent: 0, high: 0, critical: 0 });
    expect(chips[6].name).not.toContain('high or critical');
  });

  it('labels the busiest day once, and not at all on a tie', () => {
    expect(chips.filter(({ busiest }) => busiest).map(({ label }) => label)).toEqual(['Wed 18']);
    const tie = weekChips(columnsOf(rows(event('2026-11-18T09:00:00Z'), event('2026-11-19T09:00:00Z'))), range.partial);
    expect(tie.some(({ busiest }) => busiest)).toBe(false);
  });

  it('marks days without incidents as empty', () => {
    expect(chips[1]).toMatchObject({ count: 0, empty: true });
  });

  it('renders pressed, roving tabindex and accessible names', () => {
    const noop = () => {};
    const html = renderToStaticMarkup(createElement(DayChips, {
      chips, pressed: chips[5].key, current: chips[7].key, tabKey: 'all', onFocusChip: noop, onChoose: noop, onKeyDown: noop,
    }));
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html.match(/tabindex="-1"/g)).toHaveLength(7);
    expect(html).toContain('aria-label="Wed 18 Nov, 3 incidents, 3 high or critical, busiest day"');
    expect(html).toContain('busiest');
    expect(html.match(/data-sev="critical"/g)).toHaveLength(1);
  });

  it('moves through chips with arrows and Home/End, stopping at the ends', () => {
    expect(chartKeyIndex('ArrowRight', 0, 8)).toBe(1);
    expect(chartKeyIndex('ArrowRight', 7, 8)).toBe(7);
    expect(chartKeyIndex('Home', 4, 8)).toBe(0);
    expect(chartKeyIndex('End', 4, 8)).toBe(7);
  });
});

describe('groupIncidentsByDay', () => {
  const groups = groupIncidentsByDay(sample, now);

  it('orders days newest first and skips empty days', () => {
    expect(groups.map(({ count }) => count)).toEqual([2, 1, 3]);
  });

  it('writes the heading with counts and high+', () => {
    expect(groups[2].heading).toBe('Wed 18 Nov · 3 incidents · 3 high+');
  });

  it('uses the singular and leaves out high+ when zero', () => {
    expect(groups[1].heading).toBe('Thu 19 Nov · 1 incident');
  });

  it('marks today', () => {
    expect(groups[0]).toMatchObject({ today: true, heading: 'Today · Fri 20 Nov · 2 incidents' });
  });

  it('keeps incident order within a day and puts every incident in one group', () => {
    expect(groups.flatMap(({ incidents: list }) => list)).toHaveLength(sample.length);
    expect(groups[2].incidents.map(({ key }) => key)).toEqual(sample.slice(0, 3).map(({ key }) => key));
  });

  it('uses Athens days: 23:30 UTC belongs to the next Athens day', () => {
    const [group] = groupIncidentsByDay(rows(event('2026-11-18T23:30:00Z')), now);
    expect(group.heading).toContain('Thu 19 Nov');
  });
});

describe('AI tools trend text', () => {
  it('says up or down from the previous week, and nothing when unknown or equal', () => {
    expect(trendText(42, 30)).toBe('up from 30');
    expect(trendText(10, 30)).toBe('down from 30');
    expect(trendText(5, 5)).toBe('');
    expect(trendText(5, undefined)).toBe('');
  });
});
