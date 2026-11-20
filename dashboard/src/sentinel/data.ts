import { useEffect, useMemo } from 'react';
import { skipToken, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, ApiError, qs, type Query } from '../api/client';
import { keys } from '../api/hooks';
import type { AiTool, Alert, AlertStatus, DemoMode, Endpoint, StoredEvent } from '../api/schema';
import { athensStartOfDay, toIso } from '../lib/format';

/**
 * Progressive loading (round 3, load performance).
 *
 * A list is read page by page, newest first. The first page(s) land in the query cache at once
 * (setQueryData while the fetch is still running), so widgets draw real numbers immediately; the
 * rest follows in the background, one request at a time. A small "progress" entry next to each
 * list says how far we got, so widgets can show "Partial: N of M days" and nothing is fetched twice.
 */
export type Progress = { complete: boolean; cursor: string | null; oldest: string | null; failed?: boolean };
export type Name = 'activity' | `alerts:${AlertStatus}`;
const progressKey = (name: Name) => ['sentinel', 'progress', name] as const;
export const getProgress = (client: QueryClient, name: Name) => client.getQueryData<Progress>(progressKey(name));
const setProgress = (client: QueryClient, name: Name, progress: Progress) => { client.setQueryData(progressKey(name), progress); };

/** Reactive progress of one list; undefined until the first page has arrived. */
export function useProgress(name: Name) {
  return useQuery<Progress>({ queryKey: progressKey(name), queryFn: skipToken, staleTime: Infinity, gcTime: Infinity }).data;
}

type Page<T> = { items: T[]; next_cursor: string | null };

/** Follows cursors from `cursor`; `after` sees every page and may end the walk early (head only). */
async function walk<T>(
  path: string, params: Query, cursor: string | null, signal: AbortSignal | undefined,
  after: (page: Page<T>, all: T[]) => boolean | void,
) {
  const seen = new Set<string>();
  const items: T[] = [];
  let next = cursor;
  do {
    const page: Page<T> = await api<Page<T>>(path + qs({ ...params, limit: 200, cursor: next }), { signal });
    items.push(...page.items);
    next = page.next_cursor;
    if (next) {
      if (seen.has(next)) throw new ApiError(200, 'The server returned a repeated page cursor.');
      seen.add(next);
    }
    if (after(page, items) === false) break;
  } while (next);
  return { items, cursor: next };
}

const byId = <T,>(id: (item: T) => string, base: T[] | undefined, extra: T[]) => {
  const map = new Map((base ?? []).map((item) => [id(item), item]));
  for (const item of extra) map.set(id(item), item);
  return [...map.values()];
};

export const activityKey = ['sentinel', 'activity'] as const;
export const reviewKey = (status: AlertStatus) => ['sentinel', 'alerts', status] as const;
export const reviewStatuses: AlertStatus[] = ['new', 'reviewed', 'dismissed'];

/** Start of the rolling 30-day history (Athens midnight 29 dates ago). */
export const activityFrom = () => toIso(athensStartOfDay(Date.now(), -29));
/** Quiet time after the first screen before the rest of the history is fetched. */
export const FILL_DELAY_MS = 1_500;

const eventSorted = (events: StoredEvent[]) =>
  events.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.seq - a.seq);
const topSeq = (events: StoredEvent[]) => events.reduce((top, event) => Math.max(top, event.seq), 0);
const oldestOf = (events: StoredEvent[]) => events.reduce<string | null>((low, event) => (low === null || event.occurred_at < low ? event.occurred_at : low), null);

/**
 * The history. Refreshing a list that was complete walks every page again; otherwise only the
 * newest page is read (fillActivity does the rest). Events that arrived live while it ran are kept.
 */
async function loadActivity(client: QueryClient, signal: AbortSignal) {
  const keepAll = getProgress(client, 'activity')?.complete === true;
  const from = activityFrom();
  const { items, cursor } = await walk<StoredEvent>('/events', { from }, null, signal, (page, all) => {
    if (keepAll) return;
    // Show what we have so far: real numbers while the next page is on its way.
    client.setQueryData<StoredEvent[]>(activityKey, (prev) => eventSorted(byId((e) => e.event_id, prev, page.items)));
    setProgress(client, 'activity', { complete: !page.next_cursor, cursor: page.next_cursor, oldest: oldestOf(all) });
    // One page is the first screen. (A demo flood can put thousands of events into one day, so a
    // "first 7 days" rule would still mean dozens of requests.) The rest follows in fillActivity.
    return false;
  });
  const newest = topSeq(items);
  const live = (client.getQueryData<StoredEvent[]>(activityKey) ?? []).filter((event) => event.seq > newest);
  setProgress(client, 'activity', { complete: !cursor, cursor, oldest: oldestOf(items) });
  return eventSorted(byId((e) => e.event_id, items, live));
}

const filling = new WeakMap<QueryClient, Promise<void>>();

/** Reads the rest of the 30 days, one page at a time, and merges each page into the cache. */
export function fillActivity(client: QueryClient): Promise<void> {
  const running = filling.get(client);
  if (running) return running;
  const start = getProgress(client, 'activity');
  if (!start || start.complete || !start.cursor) return Promise.resolve();
  const task = (async () => {
    const from = activityFrom();
    let cursor: string | null = start.cursor;
    let oldest = start.oldest;
    const seen = new Set<string>([start.cursor!]);
    try {
      while (cursor) {
        // A refresh started: it sets its own progress, so stop quietly.
        if (client.isFetching({ queryKey: activityKey })) return;
        const page: Page<StoredEvent> = await api<Page<StoredEvent>>('/events' + qs({ from, limit: 200, cursor }));
        client.setQueryData<StoredEvent[]>(activityKey, (prev) => eventSorted(byId((e) => e.event_id, prev, page.items)));
        oldest = oldestOf(page.items.concat(oldest ? [{ occurred_at: oldest } as StoredEvent] : []));
        cursor = page.next_cursor;
        if (cursor) {
          if (seen.has(cursor)) throw new ApiError(200, 'The server returned a repeated page cursor.');
          seen.add(cursor);
        }
        setProgress(client, 'activity', { complete: !cursor, cursor, oldest });
      }
    } catch {
      setProgress(client, 'activity', { complete: false, cursor, oldest, failed: true });
    }
  })().finally(() => filling.delete(client));
  filling.set(client, task);
  return task;
}

/**
 * The history, loaded once. New events arrive through the shared live source
 * (liveActivity.ts, mounted in WorkspaceLayout), so no consumer polls this query itself.
 */
export const activityOptions = () => ({
  queryKey: activityKey,
  queryFn: ({ signal, client }: { signal: AbortSignal; client?: QueryClient }) => loadActivity(client!, signal),
  staleTime: 5 * 60_000,
});

const alertName = (status: AlertStatus): Name => `alerts:${status}`;

/** Open alerts can be thousands: a refresh reads the first page, or everything if everything was loaded. */
async function loadAlerts(client: QueryClient, status: AlertStatus, signal: AbortSignal) {
  const name = alertName(status);
  const keepAll = getProgress(client, name)?.complete === true;
  const { items, cursor } = await walk<Alert>('/alerts', { status }, null, signal, () => (keepAll ? undefined : false));
  setProgress(client, name, { complete: !cursor, cursor, oldest: null });
  return items;
}

const alertFills = new WeakMap<QueryClient, Map<string, Promise<void>>>();

/** Reads the rest of one alert list (Inbox, search). */
export function fillAlerts(client: QueryClient, status: AlertStatus): Promise<void> {
  const own = alertFills.get(client) ?? new Map<string, Promise<void>>();
  alertFills.set(client, own);
  const key = status;
  const running = own.get(key);
  if (running) return running;
  const name = alertName(status);
  const start = getProgress(client, name);
  if (!start || start.complete || !start.cursor) return Promise.resolve();
  const task = (async () => {
    let cursor: string | null = start.cursor;
    const seen = new Set<string>([start.cursor!]);
    try {
      while (cursor) {
        if (client.isFetching({ queryKey: reviewKey(status) })) return;
        const page: Page<Alert> = await api<Page<Alert>>('/alerts' + qs({ status, limit: 200, cursor }));
        client.setQueryData<Alert[]>(reviewKey(status), (prev) => byId((a) => a.id, prev, page.items));
        cursor = page.next_cursor;
        if (cursor) {
          if (seen.has(cursor)) throw new ApiError(200, 'The server returned a repeated page cursor.');
          seen.add(cursor);
        }
        setProgress(client, name, { complete: !cursor, cursor, oldest: null });
      }
    } catch {
      setProgress(client, name, { complete: false, cursor, oldest: null, failed: true });
    }
  })().finally(() => own.delete(key));
  own.set(key, task);
  return task;
}

export const alertOptions = (status: AlertStatus) => ({
  queryKey: reviewKey(status),
  queryFn: ({ signal, client }: { signal: AbortSignal; client?: QueryClient }) => loadAlerts(client!, status, signal),
  staleTime: 15_000, refetchInterval: 30_000,
});

const DAY_MS = 86_400_000;

/** "Partial: 12 of 30 days" while less than `days` are loaded; null when enough is there. */
export function partialNote(progress: Progress | undefined, days: number, now = Date.now()) {
  if (!progress || progress.complete || !progress.oldest) return null;
  if (progress.oldest <= toIso(athensStartOfDay(now, -(days - 1)))) return null;
  const loaded = Math.min(days, Math.max(1, Math.floor((now - Date.parse(progress.oldest)) / DAY_MS)));
  return `Partial: ${loaded} of ${days} days${progress.failed ? ' · some history could not be loaded' : ' · loading more'}`;
}

/**
 * True while the history for the last `days` is still being paged in: not complete, not failed, and
 * the oldest loaded event is newer than the range start. (partialNote's question, minus failures.)
 */
export function waitingForHistory(progress: Progress | undefined, days: number, now = Date.now()) {
  if (!progress || progress.complete || progress.failed || !progress.cursor) return false;
  return !progress.oldest || progress.oldest > toIso(athensStartOfDay(now, -(days - 1)));
}

/**
 * The history for a chart: `waiting` stays true until events covering its `days` have arrived, so
 * the chart draws once, with its whole range, instead of drawing the first page and then jumping
 * (titles, bars, row order, the hero's shape) when the rest lands a couple of seconds later. While a
 * chart waits on screen the rest is read now, not after the first-screen pause (FILL_DELAY_MS). A
 * failed page ends the wait: the chart then shows what loaded.
 */
export function useCoveredActivity(days: number, enabled = true) {
  const client = useQueryClient();
  const activity = useActivity(enabled, days);
  const progress = useProgress('activity');
  const waiting = enabled && waitingForHistory(progress, days);
  const fetching = activity.isFetching;
  useEffect(() => {
    if (waiting && !fetching) void fillActivity(client);
  }, [client, waiting, fetching]);
  return useMemo(() => ({ ...activity, waiting }), [activity, waiting]);
}

/**
 * The 30-day history. `days` is how much of it this consumer shows: until that much has arrived
 * the result carries a `partial` note (WidgetState prints it) next to the real numbers.
 */
export function useActivity(enabled = true, days = 30) {
  const query = useQuery({ ...activityOptions(), enabled });
  const progress = useProgress('activity');
  const partial = partialNote(progress, days);
  return useMemo(() => ({ ...query, partial }), [query, partial]);
}

/**
 * One alert list. 'all' (default, the Inbox) keeps reading pages until the list is complete;
 * 'head' (the badge, Home) stays at the first page and reports `hasMore` when more exist.
 */
export function useReviewQueue(status: AlertStatus, enabled = true, depth: 'head' | 'all' = 'all') {
  const client = useQueryClient();
  const query = useQuery({ ...alertOptions(status), enabled });
  const progress = useProgress(alertName(status));
  const incomplete = !!progress && !progress.complete;
  const ready = query.isSuccess && enabled;
  useEffect(() => {
    if (depth === 'all' && ready && incomplete && !progress?.failed) void fillAlerts(client, status);
  }, [client, depth, ready, incomplete, progress?.failed, status]);
  return useMemo(() => ({ ...query, hasMore: incomplete }), [query, incomplete]);
}

/** Starts the first requests of a route before /api/session answers (login off is the default). */
export function warmFor(client: QueryClient, path: string) {
  if (path === '/' || path === '/alerts') void client.prefetchQuery(alertOptions('new'));
  if (path === '/') void client.prefetchQuery(activityOptions());
  if (path === '/') void client.prefetchQuery({ queryKey: keys.aiTools, queryFn: () => api<AiTool[]>('/ai-tools'), staleTime: 5 * 60_000 });
  if (path === '/ai-tools') void client.prefetchQuery(activityOptions());
}

export function shouldShowDemoMarker(mode: DemoMode | undefined, sensors: Pick<Endpoint, 'kind'>[] | undefined) {
  return mode?.show_demo ?? sensors?.some((sensor) => sensor.kind === 'demo') ?? false;
}

export function prefetchEvent(client: QueryClient, id: string) {
  void client.prefetchQuery({ queryKey: keys.event(id), queryFn: () => api<StoredEvent>(`/events/${id}`), staleTime: 60_000 });
}
