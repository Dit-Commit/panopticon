import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, qs, type Query } from './client';
import type { AlertList, Endpoint, EventPage, Overview, StoredEvent } from './schema';

export const keys = {
  overview: ['overview'] as const,
  liveFeed: ['events', 'live'] as const,
  alerts: (p: Query) => ['alerts', p] as const,
  agents: (p: Query) => ['agents', p] as const,
};

export function useOverview() {
  return useQuery({
    queryKey: keys.overview,
    queryFn: () => api<Overview>('/overview'),
    refetchInterval: 15_000,
  });
}

export function useAlerts(params: Query = {}) {
  return useQuery({
    queryKey: keys.alerts(params),
    queryFn: () => api<AlertList>(`/alerts${qs(params)}`),
    refetchInterval: 15_000,
  });
}

export function useAgents(params: Query = {}) {
  return useQuery({
    queryKey: keys.agents(params),
    queryFn: () => api<Endpoint[]>(`/agents${qs(params)}`),
    refetchInterval: 15_000,
  });
}

const FEED_MAX = 50;

/**
 * Live feed (FRONTEND.md data rules): keep the highest seq, poll ?after_seq=<it>&limit=20
 * every 5 s, prepend new items, keep at most 50. `fresh` holds ids that arrived after the
 * first load, for a brief highlight.
 */
export function useLiveFeed() {
  const maxSeq = useRef<number | null>(null);
  const [items, setItems] = useState<StoredEvent[]>([]);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());

  const query = useQuery({
    queryKey: keys.liveFeed,
    queryFn: () => api<EventPage>(`/events${qs({ after_seq: maxSeq.current ?? undefined, limit: 20 })}`),
    refetchInterval: 5_000,
    staleTime: 0,
  });

  useEffect(() => {
    const page = query.data;
    if (!page) return;
    const first = maxSeq.current === null;
    const incoming = page.items.filter((e) => maxSeq.current === null || e.seq > maxSeq.current);
    if (incoming.length === 0) {
      if (first) maxSeq.current = 0;
      return;
    }
    maxSeq.current = Math.max(maxSeq.current ?? 0, ...incoming.map((e) => e.seq));
    incoming.sort((a, b) => b.seq - a.seq);
    setItems((prev) => {
      const seen = new Set(prev.map((e) => e.event_id));
      return [...incoming.filter((e) => !seen.has(e.event_id)), ...prev].slice(0, FEED_MAX);
    });
    if (first) return;
    const ids = incoming.map((e) => e.event_id);
    setFresh((prev) => new Set([...prev, ...ids]));
    const t = setTimeout(() => setFresh((prev) => new Set([...prev].filter((id) => !ids.includes(id)))), 3_000);
    return () => clearTimeout(t);
  }, [query.data]);

  return {
    items,
    fresh,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
  };
}
