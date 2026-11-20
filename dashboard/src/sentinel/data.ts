import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api, qs, type Query } from '../api/client';
import { keys } from '../api/hooks';
import type { AlertList, AlertStatus, EventPage, StoredEvent } from '../api/schema';
import { athensStartOfDay, toIso } from '../lib/format';

async function allPages<T, P extends { items: T[]; next_cursor: string | null }>(
  path: string, params: Query, signal: AbortSignal,
) {
  let cursor: string | null = null;
  const items: T[] = [];
  do {
    const page: P = await api<P>(path + qs({ ...params, limit: 200, cursor }), { signal });
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return items;
}

export const activityKey = ['sentinel', 'activity'] as const;
export const reviewKey = (status: AlertStatus) => ['sentinel', 'alerts', status] as const;
export const reviewStatuses: AlertStatus[] = ['new', 'reviewed', 'dismissed'];

export const activityOptions = () => ({
  queryKey: activityKey,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    allPages<StoredEvent, EventPage>('/events', { from: toIso(athensStartOfDay(Date.now(), -29)) }, signal),
  staleTime: 30_000, refetchInterval: 30_000,
});

export const alertOptions = (status: AlertStatus) => ({
  queryKey: reviewKey(status),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    allPages<AlertList['items'][number], AlertList>('/alerts', { status }, signal),
  staleTime: 15_000, refetchInterval: 30_000,
});

export const useActivity = (enabled = true) => useQuery({ ...activityOptions(), enabled });
export const useReviewQueue = (status: AlertStatus, enabled = true) => useQuery({ ...alertOptions(status), enabled });

export function prefetchEvent(client: QueryClient, id: string) {
  void client.prefetchQuery({ queryKey: keys.event(id), queryFn: () => api<StoredEvent>(`/events/${id}`), staleTime: 60_000 });
}
