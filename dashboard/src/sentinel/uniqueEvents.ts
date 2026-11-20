/** Keeps the first copy of each event id. The paged activity feed can list one event twice when a page boundary moves. */
export function uniqueEvents<T extends { event_id: string }>(events: readonly T[]): T[] {
  const seen = new Set<string>();
  return events.filter((event) => !seen.has(event.event_id) && !!seen.add(event.event_id));
}
