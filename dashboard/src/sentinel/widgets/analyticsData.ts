import type { AiTool, StoredEvent } from '../../api/schema';
import { athensStartOfDay, formatDay, formatNumber, formatTime, toIso } from '../../lib/format';
import { agentEventTypes, dataCategories, dataName, isAgentEvent, isSensitive, outcomeNames, outcomes, resolveEventTool, toolName, toolStatus, unknownTool } from '../model';
import { limitSensitiveDestinations, rankSensitiveDestinations } from '../weekly';
import type { Size } from './types';

export type AnalyticId = 'destinations' | 'daily' | 'heatmap' | 'departments' | 'categories' | 'discovery' | 'adoption' | 'edr';
export type Range = 7 | 30;
/** Per-widget settings that change what is counted. */
export type ChartOptions = { top?: number; metric?: 'sensitive' | 'all'; groupBy?: 'department' | 'tool' };

export type Series = { label: string; outcome?: typeof outcomes[number] };
export type ChartRow = { label: string; values: number[]; note?: string; time?: string; filters?: Record<string, string> };
export type ChartData = {
  form: 'columns' | 'heat' | 'multiples' | 'bars' | 'timeline';
  finding: string;
  metric: string;
  unit: string;
  total: number;
  series: Series[];
  rows: ChartRow[];
  dates: string[];
  trend: number[];
  empty: string;
  dayStarts: string[];
  sparse?: boolean;
  compactFinding?: string;
  trendFilters?: Record<string, string>;
};
const outcomeSeries = outcomes.map((outcome) => ({ label: outcomeNames[outcome], outcome }));
const edrLabels = ['Terminal agents', 'Sensitive file flows', 'Decoy file opens', 'Local models'];
export const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const weekdayLong = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const timestamp = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Athens', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
const partsCache = new Map<string, { date: string; hour: number; weekday: number }>();

function parts(time: string) {
  // Athens changes offsets on hour boundaries. All widgets can reuse the same UTC-hour conversion.
  const hourKey = time.slice(0, 13);
  const found = partsCache.get(hourKey);
  if (found) return found;
  const record = Object.fromEntries(timestamp.formatToParts(new Date(time)).map(({ type, value }) => [type, value]));
  const value = { date: `${record.year}-${record.month}-${record.day}`, hour: Number(record.hour), weekday: weekdays.indexOf(record.weekday) };
  if (partsCache.size >= 1000) partsCache.clear();
  partsCache.set(hourKey, value);
  return value;
}

export const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;
export const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const totalOf = (row: ChartRow) => sum(row.values);
const zeros = (length: number) => Array<number>(length).fill(0);
const peakIndex = (values: number[]) => values.reduce((best, value, index) => value > values[best] ? index : best, 0);
const ties = (values: number[]) => {
  const peak = Math.max(0, ...values);
  return values.filter((value) => value === peak).length;
};
const rankRows = (rows: ChartRow[]) => rows.sort((a, b) => sum(b.values) - sum(a.values) || a.label.localeCompare(b.label));
const nameList = new Intl.ListFormat('en-GB', { type: 'conjunction' });
const attempts = (value: number) => `${formatNumber(value)} ${value === 1 ? 'attempt' : 'attempts'}`;
const leaders = (rows: ChartRow[]) => {
  const maximum = Math.max(0, ...rows.map(({ values }) => sum(values)));
  return rows.filter(({ values }) => sum(values) === maximum);
};
const tie = (rows: ChartRow[], noun: string) => {
  const leading = leaders(rows);
  const namesText = nameList.format(leading.map(({ label }) => label));
  const names = leading.length <= 3 && namesText.length <= 60 ? namesText : `${leading.length} ${noun}`;
  return `${names} tied with ${formatNumber(sum(leading[0].values))} each`;
};

export interface Source {
  events: StoredEvent[];
  tools: AiTool[];
  range: Range;
  today: string;
}

export function aggregateChart(id: AnalyticId, { events, tools, range, today }: Source, options: ChartOptions = {}): ChartData | { forSize: (size: Size) => ChartData } {
  const days = Array.from({ length: range }, (_, i) => toIso(athensStartOfDay(Date.parse(today), i - range + 1)));
  const dayIndex = new Map(days.map((date, index) => [parts(date).date, index]));
  const dates = days.map(formatDay);
  const now = toIso(Date.now());
  const scoped = events.filter((event) => event.occurred_at >= days[0] && event.occurred_at <= now);
  const sensitive = () => scoped.filter(isSensitive);
  const trend = zeros(range);
  const base = { dates, trend, dayStarts: [...days, toIso(athensStartOfDay(Date.parse(today), 1))], empty: 'No activity in this period.' };
  const dayOf = (event: StoredEvent) => dayIndex.get(parts(event.occurred_at).date)!;

  if (id === 'destinations') {
    const ranking = rankSensitiveDestinations(scoped, tools);
    for (const event of sensitive()) trend[dayOf(event)]++;
    return { forSize(size) {
      const limit = options.top ?? { S: 8, M: 4, L: 6, XL: 8 }[size];
      const result = limitSensitiveDestinations(ranking, limit);
      const rows = result.shown.map((row, index) => {
        const other = result.otherNames.size > 0 && index === result.shown.length - 1;
        const filters: Record<string, string> = other ? { toolGroup: 'other', rows: String(limit) } : { tool: row.name };
        return { label: row.name, values: outcomes.map((outcome) => row.counts[outcome]),
          note: other || row.name === unknownTool ? undefined : toolStatus(row.tool),
          filters };
      });
      const top = result.leader;
      const leading = leaders(rows.filter(({ filters }) => !filters.toolGroup));
      return { ...base, form: 'bars', rows, series: outcomeSeries, total: result.total, unit: 'sensitive attempts',
        sparse: result.total < 10, compactFinding: leading.length > 1 ? `${leading.length} tools tied with ${formatNumber(totalOf(leading[0]))} each` : undefined,
        metric: 'Sensitive attempts by destination and outcome',
        finding: !top ? 'No identified destination' : leading.length > 1 ? tie(leading, 'tools') : `${top.name} received ${attempts(top.total)}` };
    } };
  }
  if (id === 'daily') {
    const rows = dates.map((label) => ({ label, values: zeros(4) }));
    for (const event of sensitive()) {
      const day = dayOf(event);
      rows[day].values[outcomes.indexOf(event.action_taken)]++;
      trend[day]++;
    }
    const peak = peakIndex(trend);
    return { ...base, form: 'columns', rows, series: outcomeSeries, total: sum(trend), unit: 'sensitive attempts',
      sparse: sum(trend) < 10,
      finding: !trend[peak] ? 'No sensitive attempts in this period'
        : ties(trend) > 1 ? tie(rows, 'days')
        : `${dates[peak]} led with ${attempts(trend[peak])}`,
      metric: 'Sensitive attempts by day and outcome' };
  }
  if (id === 'heatmap') {
    const all = options.metric === 'all';
    const rows = weekdayLong.map((label) => ({ label, values: zeros(24) }));
    for (const event of all ? scoped : sensitive()) {
      const time = parts(event.occurred_at);
      rows[time.weekday].values[time.hour]++;
      trend[dayOf(event)]++;
    }
    const weekday = peakIndex(rows.map((row) => Math.max(...row.values)));
    const hour = peakIndex(rows[weekday].values);
    const peakSlots = ties(rows.flatMap((row) => row.values));
    return { ...base, form: 'heat', rows, series: Array.from({ length: 24 }, (_, index) => ({ label: hourLabel(index) })),
      total: sum(trend), unit: all ? 'AI events' : 'sensitive attempts', metric: all ? 'All AI activity by weekday and hour' : 'Sensitive attempts by weekday and hour', sparse: sum(trend) < 10,
      finding: !rows[weekday].values[hour] ? all ? 'No AI activity by hour' : 'No sensitive attempts by hour'
        : peakSlots > 1 && rows[weekday].values[hour] === 1 && sum(trend) === peakSlots ? `${peakSlots} hours with one ${all ? 'event' : 'attempt'} each`
        : peakSlots > 1 ? `${peakSlots} hours shared the peak of ${all ? `${formatNumber(rows[weekday].values[hour])} events` : attempts(rows[weekday].values[hour])}`
        : `${rows[weekday].label} at ${hourLabel(hour)} was busiest` };
  }
  if (id === 'departments' || id === 'edr') {
    const edr = id === 'edr';
    const byTool = !edr && options.groupBy === 'tool';
    const resolveTool = resolveEventTool(tools);
    const groups = new Map<string, number[]>();
    if (edr) for (const label of edrLabels) groups.set(label, zeros(range));
    for (const event of (edr ? scoped.filter(isAgentEvent) : sensitive())) {
      const label = edr ? edrLabels[agentEventTypes.indexOf(event.event_type)]
        : byTool ? resolveTool(event)?.name ?? toolName(event) : event.department || 'No department assigned';
      const values = groups.get(label) ?? zeros(range);
      const day = dayOf(event);
      values[day]++;
      trend[day]++;
      groups.set(label, values);
    }
    const rows = [...groups].map(([label, values]) => ({ label, values,
      filters: (edr ? { eventType: agentEventTypes[edrLabels.indexOf(label)] } : byTool ? { tool: label }
        : { team: label === 'No department assigned' ? 'Unknown team' : label }) as Record<string, string> }));
    if (!edr) rankRows(rows);
    const leader = edr ? rankRows([...rows])[0] : rows[0];
    const total = sum(trend);
    const tied = ties(rows.map((row) => sum(row.values)));
    return { ...base, form: 'multiples', rows, series: dates.map((label) => ({ label })), total, unit: edr ? 'detections' : 'sensitive attempts',
      metric: edr ? 'EDR detections by type and day' : byTool ? 'Sensitive attempts by AI tool and day' : 'Sensitive attempts by department and day', sparse: !edr && total < 10,
      finding: !total ? edr ? 'No EDR detections in this period' : byTool ? 'No sensitive attempts by tool' : 'No sensitive attempts by department'
        : tied > 1 ? tie(rows, edr ? 'detection types' : byTool ? 'tools' : 'departments')
        : edr ? `${leader.label} led EDR detections` : `${leader.label} led with ${formatNumber(sum(leader.values))} sensitive ${sum(leader.values) === 1 ? 'attempt' : 'attempts'}` };
  }
  if (id === 'categories') {
    const groups = new Map<string, number[]>();
    for (const event of sensitive()) {
      const categories = dataCategories(event);
      if (!categories.length) categories.push('Unknown category');
      for (const category of categories) {
        const values = groups.get(category) ?? zeros(4);
        values[outcomes.indexOf(event.action_taken)]++;
        groups.set(category, values);
      }
      trend[dayOf(event)]++;
    }
    const rows = rankRows([...groups].map(([category, values]) => ({ label: dataName(category), values, filters: { data: category } })));
    const tied = ties(rows.map((row) => sum(row.values)));
    return { ...base, form: 'bars', rows, series: outcomeSeries, total: sum(trend), unit: 'sensitive attempts',
      compactFinding: tied > 1 ? `${tied} data types tied with ${formatNumber(totalOf(rows[0]))} each` : undefined,
      metric: 'Sensitive attempts by data type', sparse: sum(trend) < 10,
      finding: !rows.length ? 'No data categories in this period' : tied > 1 ? tie(rows, 'data types') : `${rows[0].label} appeared most often` };
  }
  if (id === 'discovery') {
    const rows = tools.flatMap((tool) => {
      if (!tool.first_seen || tool.first_seen < days[0] || tool.first_seen > now || tool.sanctioned) return [];
      const day = dayIndex.get(parts(tool.first_seen).date)!;
      trend[day]++;
      return [{ label: tool.name, values: [day], note: `${formatDay(tool.first_seen)} at ${formatTime(tool.first_seen)} Athens · ${toolStatus(tool)}`, time: tool.first_seen, filters: { tool: tool.name } }];
    }).sort((a, b) => b.time.localeCompare(a.time) || a.label.localeCompare(b.label));
    return { ...base, form: 'timeline', rows, series: [{ label: 'First seen' }], total: rows.length, unit: 'new unapproved or unlisted tools',
      metric: 'First seen in the selected period · Unapproved and unlisted tools',
      finding: rows.length ? `${rows[0].label} was discovered most recently` : 'No new unapproved or unlisted tools' };
  }

  const resolve = resolveEventTool(tools);
  const groups = new Map<string, Set<string>>();
  const peopleByToolAndDay = new Map<string, Map<number, Set<string>>>();
  for (const event of scoped) {
    if (!event.employee_id) continue;
    const name = resolve(event)?.name ?? toolName(event);
    if (name === unknownTool) continue;
    const people = groups.get(name) ?? new Set<string>();
    people.add(event.employee_id);
    groups.set(name, people);
    const day = dayOf(event);
    const byDay = peopleByToolAndDay.get(name) ?? new Map<number, Set<string>>();
    const distinct = byDay.get(day) ?? new Set<string>();
    distinct.add(event.employee_id);
    byDay.set(day, distinct);
    peopleByToolAndDay.set(name, byDay);
  }
  const rows = rankRows([...groups].map(([label, people]) => ({ label, values: [people.size], filters: { tool: label } })));
  const tied = ties(rows.map(({ values }) => values[0]));
  const lead = rows[0];
  const peopleByDay = lead ? peopleByToolAndDay.get(lead.label) : undefined;
  return { ...base, trend: dates.map((_, day) => peopleByDay?.get(day)?.size ?? 0),
    trendFilters: lead?.filters, form: 'bars', rows, series: [{ label: 'People' }], total: lead?.values[0] ?? 0, unit: 'people used the leading tool',
    metric: 'Distinct identified people per tool',
    finding: !rows.length ? 'No identified people used AI tools' : tied > 1 ? tie(rows, 'tools') : `${rows[0].label} reached the most people` };
}
