import type { ActionTaken, AiTool, StoredEvent } from '../api/schema';
import { athensStartOfDay, athensStartOfHour, athensWeekday, formatDateTime, formatTime, toIso } from '../lib/format';
import { dataCategories, emptyOutcomes, incidents, isAgentEvent, isSensitive, outcomes, resolveEventTool, toolName, unknownTool, wasStopped } from './model';

export type Destination = {
  name: string;
  tool?: AiTool;
  total: number;
  counts: Record<ActionTaken, number>;
};

export function rankSensitiveDestinations(events: StoredEvent[], catalog: AiTool[]) {
  const resolveTool = resolveEventTool(catalog);
  const destinations = new Map<string, Destination>();
  const counts = emptyOutcomes();
  let total = 0;
  for (const event of uniqueEvents(events)) {
    if (!isSensitive(event)) continue;
    const tool = resolveTool(event);
    const name = tool?.name ?? toolName(event);
    let row = destinations.get(name);
    if (!row) {
      row = { name, tool, total: 0, counts: emptyOutcomes() };
      destinations.set(name, row);
    }
    row.total += 1;
    row.counts[event.action_taken] += 1;
    total += 1;
    counts[event.action_taken] += 1;
  }
  const ranked = [...destinations.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return { total, counts, ranked, leader: ranked.find((row) => row.name !== unknownTool) };
}

export function limitSensitiveDestinations({ total, counts, ranked, leader }: ReturnType<typeof rankSensitiveDestinations>, maxRows: number) {
  const rest = ranked.length > maxRows ? ranked.slice(maxRows - 1) : [];
  const other: Destination = { name: 'Other', total: 0, counts: emptyOutcomes() };
  for (const row of rest) {
    other.total += row.total;
    for (const outcome of outcomes) other.counts[outcome] += row.counts[outcome];
  }
  return {
    total, counts, ranked, leader,
    shown: rest.length ? [...ranked.slice(0, maxRows - 1), other] : ranked,
    otherNames: new Set(rest.map((row) => row.name)),
  };
}

export function sensitiveDestinations(events: StoredEvent[], catalog: AiTool[], maxRows = 8) {
  return limitSensitiveDestinations(rankSensitiveDestinations(events, catalog), maxRows);
}

// Evidence links open the Inbox activity view with these filters.
export function activityLink(filters: Record<string, string | readonly string[]> = {}) {
  const params = new URLSearchParams({ view: 'activity', sort: 'risk' });
  for (const [key, value] of Object.entries(filters)) {
    if (typeof value === 'string') params.set(key, value);
    else for (const member of value) params.append(key, member);
  }
  // Inbox defaults to seven days before applying explicit bounds.
  const from = params.get('from');
  // The 30-day cache supports both recent and older exact ranges.
  if (from && !params.has('range') && Date.parse(from) < athensStartOfDay(Date.now(), -6)) params.set('range', '30d');
  return `/alerts?${params}`;
}

export const unassignedDepartment = 'Unassigned department';
export const unknownCategory = 'Unknown category';
export type ChartBounds = { from: string; until: string };
export type ChartRange = ChartBounds & { starts: number[]; ends: number[]; partial: boolean };

export function chartRange(range: number | '24h', now = Date.now(), firstDay?: number): ChartRange {
  const hourly = range === '24h';
  const count = hourly ? 24 : range;
  const startOf = (index: number) => hourly
    ? athensStartOfHour(now) + (index - count + 1) * 3_600_000
    : athensStartOfDay(firstDay ?? now, firstDay === undefined ? index - count + 1 : index);
  // Keep the final bucket at the current elapsed time, within the selected calendar range.
  const end = Math.min(Math.floor(now / 1000) * 1000, startOf(count));
  const starts = Array.from({ length: count }, (_, index) => startOf(index));
  const ends = starts.map((start, index) => Math.max(start, Math.min(end, startOf(index + 1))));
  return { from: toIso(starts[0]), until: toIso(end), starts, ends, partial: end < startOf(count) };
}

export const chartBounds = ({ from, until }: ChartBounds) => ({ from, until });
export const chartRangeLabel = ({ from, until }: ChartBounds) =>
  `${formatDateTime(from)} – ${formatDateTime(until)} · Athens time`;

export function uniqueEvents(events: StoredEvent[]) {
  const ids = new Set<string>();
  return events.filter(({ event_id }) => {
    if (ids.has(event_id)) return false;
    ids.add(event_id);
    return true;
  });
}

export function linearShare(value: number, maximum: number) {
  return maximum > 0 ? value / maximum : 0;
}

/** Apply URL chart filters to individual event records before grouping. */
export function filterChartEvents(events: StoredEvent[], catalog: AiTool[], params: URLSearchParams) {
  const read = (key: string) => params.get(key);
  const from = read('from');
  const until = read('until');
  const scope = read('scope');
  const tool = read('tool');
  const reportedTool = read('reportedTool') === '1';
  const team = read('team');
  const outcome = read('outcome');
  const category = read('data');
  const weekday = read('weekday');
  const hour = read('hour');
  const type = read('eventType');
  const severity = read('severity');
  const source = read('source');
  const identified = read('identified') === '1';
  const event = read('exact') === '1' ? read('event') : null;
  const stopped = read('view') === 'stopped';
  const resolve = resolveEventTool(catalog);
  const start = from ? Date.parse(from) : -Infinity;
  const end = until ? Date.parse(until) : Infinity;
  const groupFrom = read('groupFrom');
  const groupUntil = read('groupUntil');
  const rangeStart = groupFrom ? Date.parse(groupFrom) : start;
  const rangeEnd = groupUntil ? Date.parse(groupUntil) : end;
  const scoped = uniqueEvents(events).filter((record) => {
    const time = Date.parse(record.occurred_at);
    return time >= rangeStart && time < rangeEnd;
  });
  const otherFrom = read('otherFrom');
  const otherUntil = read('otherUntil');
  const other = read('toolGroup') === 'other'
    ? sensitiveDestinations(otherFrom && otherUntil
      ? filterChartEvents(events, catalog, new URLSearchParams({ from: otherFrom, until: otherUntil }))
      : scoped, catalog, Number(read('rows')) || 8).otherNames
    : null;
  const tools = new Set(params.getAll('toolMember'));
  const teams = new Set(params.getAll('teamMember'));

  const matched = scoped.filter((record) => {
    if ((scope === 'sensitive' || other) && !isSensitive(record)) return false;
    if (scope === 'edr' && !isAgentEvent(record)) return false;
    if (stopped && !wasStopped(record)) return false;
    if (outcome && !(outcome === 'stopped' ? wasStopped(record) : outcome === record.action_taken)) return false;
    if (identified && !record.employee_id || event && record.event_id !== event) return false;
    if (type && record.event_type !== type || source && record.source !== source) return false;
    if (severity === 'high+' ? record.severity !== 'high' && record.severity !== 'critical' : severity && record.severity !== severity) return false;
    if (weekday !== null && athensWeekday(record.occurred_at) !== Number(weekday)) return false;
    if (hour !== null && Number(formatTime(record.occurred_at).slice(0, 2)) !== Number(hour)) return false;
    if (category) {
      const categories = dataCategories(record);
      if (category === unknownCategory ? categories.length > 0 : !categories.includes(category)) return false;
    }
    const department = record.department ?? '';
    if (team && department !== team && (department || (team !== unassignedDepartment && team !== 'Unknown team'))) return false;
    if (teams.size && !teams.has(department)) return false;
    if (tool || other || tools.size) {
      const name = resolve(record)?.name ?? toolName(record);
      if (tool && (reportedTool ? toolName(record) : name) !== tool || other && !other.has(name) || tools.size && !tools.has(name)) return false;
    }
    return true;
  });
  if (!groupFrom || !groupUntil) return matched;
  return incidents(matched.map((record) => ({ event: record })))
    .filter((incident) => Date.parse(incident.last) >= start && Date.parse(incident.last) < end)
    .flatMap(({ entries }) => entries.map(({ event: record }) => record));
}

/** Keep the active Inbox scope when drilling into a day of the Week timeline. */
export function weekDayFilters(params: URLSearchParams, bounds: ChartBounds) {
  const next = new URLSearchParams(params);
  for (const key of ['id', 'event', 'exact']) next.delete(key);
  const previousFrom = Date.parse(params.get('from') ?? '');
  const previousUntil = Date.parse(params.get('until') ?? '');
  const from = Number.isFinite(previousFrom) && previousFrom > Date.parse(bounds.from) ? toIso(previousFrom) : bounds.from;
  const until = Number.isFinite(previousUntil) && previousUntil < Date.parse(bounds.until) ? toIso(previousUntil) : bounds.until;
  if (next.get('toolGroup') === 'other') {
    next.set('otherFrom', params.get('otherFrom') ?? params.get('from') ?? bounds.from);
    next.set('otherUntil', params.get('otherUntil') ?? params.get('until') ?? bounds.until);
  }
  const filters: Record<string, string | readonly string[]> = {};
  for (const key of new Set(next.keys())) {
    const values = next.getAll(key);
    filters[key] = values.length === 1 ? values[0] : values;
  }
  return { ...filters, from, until };
}


/** Shared roving-focus navigation, keeping the same column when moving vertically in a grid. */
export function chartKeyIndex(key: string, index: number, count: number, rowSize = 1) {
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -rowSize, ArrowDown: rowSize };
  const offset = offsets[key];
  if (offset === undefined) return undefined;
  const next = index + offset;
  return next < 0 || next >= count ? index : next;
}
