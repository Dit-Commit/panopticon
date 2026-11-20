import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api, ApiError, qs, type Query } from '../api/client';
import { keys } from '../api/hooks';
import type { AlertList, AlertStatus, DemoMode, Endpoint, EventPage, StoredEvent } from '../api/schema';
import { athensStartOfDay, toIso } from '../lib/format';

async function allPages<T, P extends { items: T[]; next_cursor: string | null }>(
  path: string, params: Query, signal: AbortSignal,
) {
  let cursor: string | null = null;
  const seen = new Set<string>();
  const items: T[] = [];
  do {
    const page: P = await api<P>(path + qs({ ...params, limit: 200, cursor }), { signal });
    items.push(...page.items);
    cursor = page.next_cursor;
    if (cursor) {
      if (seen.has(cursor)) throw new ApiError(200, 'The server returned a repeated page cursor.');
      seen.add(cursor);
    }
  } while (cursor);
  return items;
}

export const activityKey = ['sentinel', 'activity'] as const;
export const reviewKey = (status: AlertStatus) => ['sentinel', 'alerts', status] as const;
export const reviewStatuses: AlertStatus[] = ['new', 'reviewed', 'dismissed'];

/** Start of the rolling 30-day history (Athens midnight 29 dates ago). */
export const activityFrom = () => toIso(athensStartOfDay(Date.now(), -29));

/**
 * The history, loaded once. New events arrive through the shared live source
 * (liveActivity.ts, mounted in WorkspaceLayout), so no consumer polls this query itself.
 */
export const activityOptions = () => ({
  queryKey: activityKey,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    allPages<StoredEvent, EventPage>('/events', { from: activityFrom() }, signal),
  staleTime: 5 * 60_000,
});

export const alertOptions = (status: AlertStatus) => ({
  queryKey: reviewKey(status),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    allPages<AlertList['items'][number], AlertList>('/alerts', { status }, signal),
  staleTime: 15_000, refetchInterval: 30_000,
});

export const useActivity = (enabled = true) => useQuery({ ...activityOptions(), enabled });
export const useReviewQueue = (status: AlertStatus, enabled = true) => useQuery({ ...alertOptions(status), enabled });

export function shouldShowDemoMarker(mode: DemoMode | undefined, sensors: Pick<Endpoint, 'kind'>[] | undefined) {
  return mode?.show_demo ?? sensors?.some((sensor) => sensor.kind === 'demo') ?? false;
}

export function prefetchEvent(client: QueryClient, id: string) {
  void client.prefetchQuery({ queryKey: keys.event(id), queryFn: () => api<StoredEvent>(`/events/${id}`), staleTime: 60_000 });
}
