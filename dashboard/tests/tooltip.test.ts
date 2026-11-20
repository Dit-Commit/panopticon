import { describe, expect, it } from 'vitest';
import { formatChartTooltip, formatHourWindow, pluralizeUnit } from '../src/sentinel/tooltipFormat';

describe('tooltipFormat', () => {
  it('formats Athens hour windows including midnight wrap', () => {
    expect(formatHourWindow('Monday', 20)).toBe('Monday 20:00–21:00, Athens');
    expect(formatHourWindow('Thursday', 0)).toBe('Thursday 00:00–01:00, Athens');
    expect(formatHourWindow('Sunday', 23)).toBe('Sunday 23:00–00:00, Athens');
  });

  it('pluralizes regular and irregular units accurately', () => {
    expect(pluralizeUnit(1, 'attempts')).toBe('attempt');
    expect(pluralizeUnit(0, 'attempts')).toBe('attempts');
    expect(pluralizeUnit(2, 'attempt')).toBe('attempts');
    expect(pluralizeUnit(1, 'people')).toBe('person');
    expect(pluralizeUnit(3, 'person')).toBe('people');
    expect(pluralizeUnit(1, 'sensitive attempts')).toBe('sensitive attempt');
    expect(pluralizeUnit(5, 'sensitive attempt')).toBe('sensitive attempts');
  });

  it('omits zero rows in stacked multi-series tooltips, keeps stack order, and adds total + shares', () => {
    const model = formatChartTooltip({
      title: 'Thu 19 Nov, Athens',
      stacked: true,
      unit: 'attempts',
      context: 'Busiest day this week · 75% stopped',
      rows: [
        { label: 'Blocked', value: 30, marker: 'square', outcome: 'blocked' },
        { label: 'Redacted', value: 0, marker: 'square', outcome: 'redacted' },
        { label: 'Warned', value: 10, marker: 'square', outcome: 'warned' },
        { label: 'Logged', value: 0, marker: 'square', outcome: 'logged' },
      ],
      actions: { inboxHref: '/alerts?view=activity' },
    });

    expect(model.zero).toBe(false);
    expect(model.rows.map((row) => [row.label, row.formattedValue, row.share, row.marker])).toEqual([
      ['Blocked', '30', 75, 'square'],
      ['Warned', '10', 25, 'square'],
    ]);
    expect(model.total).toEqual({ value: 40, formattedValue: '40', unit: 'attempts' });
    expect(model.actions?.copyText).toContain('Thu 19 Nov, Athens');
    expect(model.actions?.copyText).toContain('Total: 40 attempts');
    expect(model.actions?.copyText).toContain('Blocked: 30 (75%)');
  });

  it('marks zero-value single-series buckets as compact zero tooltips with no interactive actions', () => {
    const model = formatChartTooltip({
      title: 'Monday 03:00–04:00, Athens',
      rows: [{ label: '', value: 0, unit: 'attempts', marker: 'square' }],
      context: 'No activity in this hour',
      hint: 'Click to inspect',
      actions: { inboxHref: '/alerts?view=activity' },
    });

    expect(model.zero).toBe(true);
    expect(model.hint).toBeUndefined();
    expect(model.actions).toBeUndefined();
    expect(model.rows[0].unit).toBe('attempts');
  });
});
