import { athensStartOfDay, toIso } from '../lib/format';
import type { Incident } from './model';

const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Athens', weekday: 'short', day: 'numeric', month: 'short' });

/** "Wed 19 Nov" (with month) or "Wed 19" (without), in Athens time. */
export function dayText(ms: number, withMonth = true) {
  const p: Record<string, string> = {};
  for (const { type, value } of parts.formatToParts(new Date(ms))) p[type] = value;
  return `${p.weekday} ${p.day}${withMonth ? ` ${p.month}` : ''}`;
}

export const isUrgent = (incident: Incident) => ['high', 'critical'].includes(incident.lead.event.severity);

export type DayGroup = {
  /** ISO start of the Athens day. */
  key: string;
  today: boolean;
  /** "Wed 19 Nov · 38 incidents · 12 high+" (today starts with "Today · "; "high+" is left out when zero). */
  heading: string;
  count: number;
  urgent: number;
  incidents: Incident[];
};

/** Group incidents by the Athens day of their last event, newest day first. Incident order inside a day is kept. */
export function groupIncidentsByDay(incidents: Incident[], now = Date.now()): DayGroup[] {
  const today = athensStartOfDay(now);
  const days = new Map<number, Incident[]>();
  for (const incident of incidents) {
    const day = athensStartOfDay(Date.parse(incident.last));
    const list = days.get(day);
    if (list) list.push(incident); else days.set(day, [incident]);
  }
  return [...days].sort(([a], [b]) => b - a).map(([day, list]) => {
    const urgent = list.filter(isUrgent).length;
    const isToday = day === today;
    const heading = [
      isToday ? `Today · ${dayText(day)}` : dayText(day),
      `${list.length} ${list.length === 1 ? 'incident' : 'incidents'}`,
      ...(urgent ? [`${urgent} high+`] : []),
    ].join(' · ');
    return { key: toIso(day), today: isToday, heading, count: list.length, urgent, incidents: list };
  });
}

/** "up from 30" / "down from 30" against the week before; nothing unless that week is known and different. */
export const trendText = (count: number, previous?: number) =>
  previous === undefined || previous === count ? '' : `${count > previous ? 'up' : 'down'} from ${previous.toLocaleString('en-GB')}`;
