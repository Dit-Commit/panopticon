import { formatNumber } from '../lib/format';
import type { ActionTaken } from '../api/schema';

export type MarkerKind = 'square' | 'line' | 'dot' | 'none';

export type TooltipSeriesRow = {
  label: string;
  value: number;
  formattedValue?: string;
  unit?: string;
  marker: MarkerKind;
  color?: string;
  outcome?: ActionTaken;
  share?: number;
};

export type TooltipActions = {
  inboxHref?: string;
  inboxLabel?: string;
  filterHref?: string;
  filterLabel?: string;
  onFilter?: () => void;
  copyText?: string;
  links?: { href: string; label: string }[];
};

export type ChartTooltipModel = {
  title: string;
  subtitle?: string;
  rows: TooltipSeriesRow[];
  total?: { value: number; formattedValue: string; unit: string };
  context?: string;
  zero?: boolean;
  hint?: string;
  actions?: TooltipActions;
};

const irregularPlurals: Record<string, string> = {
  person: 'people',
  people: 'people',
};

const irregularSingulars: Record<string, string> = {
  people: 'person',
  attempts: 'attempt',
  incidents: 'incident',
  events: 'event',
  detections: 'detection',
  tools: 'tool',
  hours: 'hour',
  days: 'day',
};

/** Returns the grammatically correct singular or plural unit for `count`. */
export function pluralizeUnit(count: number, unit: string): string {
  const trimmed = unit.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (count === 1) {
    if (irregularSingulars[lower]) return irregularSingulars[lower];
    for (const [plural, singular] of Object.entries(irregularSingulars)) {
      if (lower.endsWith(` ${plural}`)) return `${trimmed.slice(0, -plural.length)}${singular}`;
    }
    if (lower.endsWith('s') && !lower.endsWith('ss')) return trimmed.slice(0, -1);
    return trimmed;
  }
  if (irregularPlurals[lower]) return irregularPlurals[lower];
  for (const [singular, plural] of Object.entries(irregularPlurals)) {
    if (lower.endsWith(` ${singular}`)) return `${trimmed.slice(0, -singular.length)}${plural}`;
  }
  if (lower.endsWith('s')) return trimmed;
  return `${trimmed}s`;
}

/** Formats an Athens 1-hour bucket title, e.g. "Monday 20:00–21:00, Athens". */
export function formatHourWindow(dayLabel: string, hour: number): string {
  const start = `${String(hour).padStart(2, '0')}:00`;
  const end = `${String((hour + 1) % 24).padStart(2, '0')}:00`;
  return `${dayLabel} ${start}–${end}, Athens`;
}

export type FormatChartTooltipInput = {
  title: string;
  subtitle?: string;
  rows: TooltipSeriesRow[];
  unit?: string;
  stacked?: boolean;
  context?: string;
  hint?: string;
  actions?: TooltipActions;
};

/**
 * Normalises a chart tooltip payload:
 * - Preserves stacked series order, omits 0-value rows in multi-series stacks when total > 0
 * - Computes a total row when > 1 series are present
 * - Applies correct singular/plural units and tabular formatted values
 * - Produces a clean plain-text copy string for the pinned inspector's Copy button
 */
export function formatChartTooltip(input: FormatChartTooltipInput): ChartTooltipModel {
  const { title, subtitle, unit = 'attempts', stacked = false, context, hint, actions } = input;
  const rawRows = input.rows;
  const totalValue = rawRows.reduce((sum, row) => sum + row.value, 0);
  const isZero = rawRows.length > 0 && totalValue === 0 && rawRows.every((row) => !row.formattedValue);

  const visibleRows = (stacked && rawRows.length > 1 && totalValue > 0
    ? rawRows.filter((row) => row.value > 0)
    : rawRows
  ).map((row) => {
    const formattedValue = row.formattedValue ?? formatNumber(row.value);
    const resolvedUnit = row.unit ? pluralizeUnit(row.value, row.unit) : undefined;
    const share = row.share ?? (stacked && totalValue > 0 ? Math.round((row.value / totalValue) * 100) : undefined);
    return { ...row, formattedValue, unit: resolvedUnit, share };
  });

  const total = stacked && rawRows.length > 1
    ? { value: totalValue, formattedValue: formatNumber(totalValue), unit: pluralizeUnit(totalValue, unit) }
    : undefined;

  const lines = [title];
  if (subtitle) lines.push(subtitle);
  if (total) lines.push(`Total: ${total.formattedValue} ${total.unit}`);
  for (const row of visibleRows) {
    const parts = [row.label ? `${row.label}:` : '', row.formattedValue, row.unit ?? ''].filter(Boolean);
    if (row.share !== undefined && stacked) parts.push(`(${row.share}%)`);
    lines.push(parts.join(' '));
  }
  if (context) lines.push(context);

  const resolvedActions = actions ? { ...actions, copyText: actions.copyText ?? lines.join('\n') } : undefined;

  return {
    title,
    subtitle,
    rows: visibleRows,
    total,
    context,
    zero: isZero,
    hint: isZero ? undefined : hint,
    actions: isZero ? undefined : resolvedActions,
  };
}
