import type { AiTool, Severity, StoredEvent } from '../../../api/schema';
import { athensStartOfDay, formatDay, toIso } from '../../../lib/format';
import { dataName, eventTitle, incidents, isAgentEvent, isSensitive, resolveEventTool, toolName, toolStatus, unknownTool, wasStopped, type Entry, type Incident } from '../../model';
import { edrSentence } from '../../edrExplanation';
import { activityLink } from '../../weekly';

/** Start of a "last N days" range, Athens midnight (N = 7 or 30; 30 is the whole loaded history). */
export const rangeFrom = (days: number, now = Date.now()) => toIso(athensStartOfDay(now, -(days - 1)));
const inRange = (events: StoredEvent[], from: string) => events.filter((event) => event.occurred_at >= from);

// ---- KPI strip ---------------------------------------------------------------------------------------------------

export type Kpi = { key: 'stopped' | 'people' | 'tools' | 'agents'; label: string; value: number; to: string; hint: string };

export function kpiStrip(events: StoredEvent[], catalog: AiTool[], days: number, now = Date.now()): Kpi[] {
  const from = rangeFrom(days, now);
  const scoped = inRange(events, from);
  const resolve = resolveEventTool(catalog);
  const people = new Set<string>();
  const unapproved = new Set<string>();
  let stopped = 0;
  // Distinct agents, not detections: the EDR re-reports the same agent as its evidence builds up,
  // so one agent = one (machine, agent program) pair. Program = reported AI tool, else the last
  // identity in the process chain (e.g. node:claude).
  const agents = new Set<string>();
  let detections = 0;
  for (const event of scoped) {
    if (wasStopped(event)) stopped++;
    if (event.event_type === 'agent_detected') {
      detections++;
      const machine = event.hostname ?? event.agent_id;
      const program = event.ai_tool ?? event.process_chain?.[event.process_chain.length - 1] ?? event.process ?? 'unknown';
      agents.add(`${machine}|${program}`);
    }
    if (isSensitive(event)) people.add(event.employee_id ?? event.hostname ?? event.agent_id);
    const name = toolName(event);
    if (name !== unknownTool && event.event_type !== 'agent_detected' && toolStatus(resolve(event)) !== 'Approved') unapproved.add(resolve(event)?.name ?? name);
  }
  return [
    { key: 'stopped', label: 'Stopped attempts', value: stopped, to: activityLink({ outcome: 'stopped', from }), hint: 'Blocked or redacted before reaching an AI tool' },
    { key: 'people', label: 'People involved', value: people.size, to: activityLink({ scope: 'sensitive', from }), hint: 'People with a sensitive attempt' },
    { key: 'tools', label: 'Unapproved AI tools in use', value: unapproved.size, to: '/ai-tools', hint: 'Tools seen that are not on the approved list' },
    { key: 'agents', label: 'AI agents detected', value: agents.size, to: activityLink({ eventType: 'agent_detected', from }), hint: `Distinct AI agents (machine × agent program) seen by the Linux sensor · ${detections} detection${detections === 1 ? '' : 's'}` },
  ];
}

// ---- Incident cards ----------------------------------------------------------------------------------------------

const severityRank: Record<Severity, number> = { critical: 3, high: 2, medium: 1, low: 0 };
const nouns: Record<string, string> = {
  iban: 'IBAN', api_key: 'API key', afm: 'AFM', amka: 'AMKA', credit_card: 'Card number', email: 'Email address',
  person_name: 'Name', phone: 'Phone number', confidential_doc: 'Confidential document',
};

/** One plain-English line for an incident: EDR sentences come from edrExplanation, the rest from the data type and tool. */
export function incidentStory(incident: Incident) {
  const { event } = incident.lead;
  const edr = isAgentEvent(event) ? edrSentence(event) : undefined;
  if (edr) return edr;
  const first = incident.categories[0];
  if (event.event_type === 'dlp_match' && first) return `${nouns[first] ?? dataName(first)} pasted into ${toolName(event)}`;
  if (event.event_type === 'upload') return `File uploaded to ${toolName(event)}`;
  return eventTitle(event, incident.categories);
}

/** Fresh first, then severity, then stopped, then recency. */
export function rankIncidents(groups: Incident[], fresh: ReadonlySet<string> = new Set()) {
  const isFresh = (group: Incident) => group.entries.some(({ event }) => fresh.has(event.event_id));
  return [...groups].sort((a, b) => Number(isFresh(b)) - Number(isFresh(a))
    || severityRank[b.lead.event.severity] - severityRank[a.lead.event.severity]
    || Number(wasStopped(b.lead.event)) - Number(wasStopped(a.lead.event))
    || b.last.localeCompare(a.last));
}

export function topIncidents(events: StoredEvent[], days: number, limit: number, fresh: ReadonlySet<string> = new Set(), now = Date.now()) {
  const entries: Entry[] = inRange(events, rangeFrom(days, now))
    .filter((event) => isSensitive(event) || isAgentEvent(event) || wasStopped(event)).map((event) => ({ event }));
  return rankIncidents(incidents(entries), fresh).slice(0, limit);
}

// ---- Calendar heat map -------------------------------------------------------------------------------------------

export type Cell = { start: number; end: number; count: number; label: string; state: 'data' | 'future' | 'outside' };
export const heatLevels = [1, 2, 3, 4] as const;

/**
 * Weeks as columns, Monday to Sunday as rows, ending with the current week. The loaded history is 30 days,
 * so days before it are "outside" (drawn empty, not as zero) and the grid shows 5 weeks.
 */
export function calendarCells(events: StoredEvent[], now = Date.now(), weeks = 5, historyDays = 30): Cell[] {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayKey = (ms: number) => fmt.format(ms);
  const weekday = (new Date(`${dayKey(now)}T12:00:00Z`).getUTCDay() + 6) % 7;
  const today = athensStartOfDay(now);
  const firstLoaded = athensStartOfDay(now, -(historyDays - 1));
  const counts = new Map<string, number>();
  for (const event of events) if (isSensitive(event)) {
    const key = dayKey(Date.parse(event.occurred_at));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from({ length: weeks * 7 }, (_, index) => {
    const start = athensStartOfDay(now, index - (weeks - 1) * 7 - weekday);
    const end = athensStartOfDay(now, index - (weeks - 1) * 7 - weekday + 1);
    const state = start > today ? 'future' : start < firstLoaded ? 'outside' : 'data';
    return { start, end, count: state === 'data' ? counts.get(dayKey(start + 3_600_000)) ?? 0 : 0, label: formatDay(toIso(start + 3_600_000)), state };
  });
}

/** Level 0 is zero; 1-4 are logarithmic steps up to the busiest day, so one flood day does not flatten the rest. */
/**
 * Calendar shades by quartile (R4, Marios: log steps put every weekday in one shade).
 * The days with at least one attempt are split into four equal groups by their count:
 * level 1 = the quietest quarter ... level 4 = the busiest quarter; 0 = no attempts.
 * Ranks, not sizes, so one flood day (live demo traffic) cannot flatten the others.
 * Cut points are nearest-rank 25th/50th/75th percentiles; level = 1 + cut points below the count.
 */
export function quartileLevels(cells: Pick<Cell, 'count'>[]): (count: number) => number {
  const counts = cells.map((cell) => cell.count).filter((count) => count > 0).sort((a, b) => a - b);
  if (!counts.length) return () => 0;
  const at = (q: number) => counts[Math.min(counts.length - 1, Math.max(0, Math.ceil(q * counts.length) - 1))];
  const cuts = [at(0.25), at(0.5), at(0.75)];
  return (count) => count <= 0 ? 0 : 1 + cuts.filter((cut) => count > cut).length;
}

/** The numeric key: the range of counts that actually fall in each level (empty levels are left out). */
export function heatKey(cells: Cell[]) {
  const level = quartileLevels(cells);
  const ranges = new Map<number, [number, number]>();
  for (const { count } of cells) {
    if (count <= 0) continue;
    const at = level(count);
    const range = ranges.get(at);
    ranges.set(at, range ? [Math.min(range[0], count), Math.max(range[1], count)] : [count, count]);
  }
  return [...ranges].sort((a, b) => a[0] - b[0]).map(([at, [low, high]]) => ({ level: at, text: low === high ? `${low}` : `${low}–${high}` }));
}

/** The flood day: the busiest day, when it is clearly above the rest (at least 5 and 3x the mean of the other days with data). */
export function floodDay(cells: Cell[]) {
  const days = cells.filter((cell) => cell.state === 'data');
  const top = days.reduce<Cell | undefined>((best, cell) => !best || cell.count > best.count ? cell : best, undefined);
  if (!top || top.count < 5) return undefined;
  const others = days.filter((cell) => cell !== top && cell.count > 0);
  const mean = others.length ? others.reduce((sum, cell) => sum + cell.count, 0) / others.length : 0;
  return top.count >= 3 * mean ? top : undefined;
}

/**
 * GitHub-style calendar (R4d, Marios): one cell per Athens day for `weeks` whole Monday-to-Sunday weeks
 * ending with this week, counted from the server's daily series (all 60 days of history, not just the
 * 30 days the Home page loads). `points` are the /api/analytics/timeseries buckets (Athens midnights);
 * a day's count is the sum of its severities. Days after today are "future" (drawn empty).
 */
export type SeriesPoint = { t: string; low: number; medium: number; high: number; critical: number };
export function seriesCells(points: SeriesPoint[], now = Date.now(), weeks = 9): Cell[] {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayKey = (ms: number) => fmt.format(ms);
  const weekday = (new Date(`${dayKey(now)}T12:00:00Z`).getUTCDay() + 6) % 7;
  const today = athensStartOfDay(now);
  const counts = new Map<string, number>();
  for (const point of points) counts.set(dayKey(Date.parse(point.t) + 3_600_000), point.low + point.medium + point.high + point.critical);
  return Array.from({ length: weeks * 7 }, (_, index) => {
    const start = athensStartOfDay(now, index - (weeks - 1) * 7 - weekday);
    const end = athensStartOfDay(now, index - (weeks - 1) * 7 - weekday + 1);
    const state = start > today ? 'future' : 'data';
    return { start, end, count: state === 'data' ? counts.get(dayKey(start + 3_600_000)) ?? 0 : 0, label: formatDay(toIso(start + 3_600_000)), state };
  });
}

/** The first day of the calendar (Monday, `weeks - 1` weeks before this week's Monday), as the API's `from`. */
export function calendarFrom(now = Date.now(), weeks = 9) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit', day: '2-digit' });
  const weekday = (new Date(`${fmt.format(now)}T12:00:00Z`).getUTCDay() + 6) % 7;
  return toIso(athensStartOfDay(now, -(weekday + (weeks - 1) * 7)));
}

/** Month labels over the week columns: a label where a new month starts (GitHub style), else ''. */
export function monthLabels(cells: Cell[]): string[] {
  const month = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Athens', month: 'short' }); // en-US: 'Sep' (en-GB says 'Sept')
  const labels: string[] = [];
  let previous = '';
  for (let week = 0; week * 7 < cells.length; week += 1) {
    const name = month.format(cells[week * 7].start + 3_600_000);
    labels.push(name !== previous ? name : '');
    previous = name;
  }
  return labels;
}

export const dayLink = (cell: Pick<Cell, 'start' | 'end'>) => activityLink({ scope: 'sensitive', from: toIso(cell.start), until: toIso(cell.end) });
