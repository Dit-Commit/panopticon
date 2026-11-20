import type { ActionTaken, AiTool, StoredEvent } from '../api/schema';
import { emptyOutcomes, isSensitive, outcomes, resolveEventTool, toolName, unknownTool } from './model';

export type Destination = {
  name: string;
  tool?: AiTool;
  total: number;
  counts: Record<ActionTaken, number>;
};

export function sensitiveDestinations(events: StoredEvent[], catalog: AiTool[], maxRows = 8) {
  const resolveTool = resolveEventTool(catalog);
  const destinations = new Map<string, Destination>();
  const counts = emptyOutcomes();
  let total = 0;
  for (const event of events) {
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
  const rest = ranked.length > maxRows ? ranked.slice(maxRows - 1) : [];
  const other: Destination = { name: 'Other', total: 0, counts: emptyOutcomes() };
  for (const row of rest) {
    other.total += row.total;
    for (const outcome of outcomes) other.counts[outcome] += row.counts[outcome];
  }
  return {
    total, counts, leader: ranked.find((row) => row.name !== unknownTool),
    shown: rest.length ? [...ranked.slice(0, maxRows - 1), other] : ranked,
    otherNames: new Set(rest.map((row) => row.name)),
  };
}

// Evidence links open the Inbox activity view with these filters.
export function activityLink(filters: Record<string, string> = {}) {
  const params = new URLSearchParams({ view: 'activity', sort: 'risk', ...filters });
  return `/alerts?${params}`;
}
