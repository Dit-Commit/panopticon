import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, qs, type Query } from './client';
import type {
  AiTool,
  Alert,
  AlertList,
  AlertUpdate,
  Breakdown,
  DepartmentList,
  Employee,
  EmployeeDetail,
  Endpoint,
  EventPage,
  Overview,
  StoredEvent,
  Timeseries,
} from './schema';

export const keys = {
  overview: ['overview'] as const,
  liveFeed: ['events', 'live'] as const,
  events: (p: Query) => ['events', 'list', p] as const,
  event: (id: string) => ['events', 'one', id] as const,
  alertsAll: ['alerts'] as const,
  alerts: (p: Query) => ['alerts', p] as const,
  alertsPaged: (p: Query) => ['alerts', 'paged', p] as const,
  agents: (p: Query) => ['agents', p] as const,
  timeseries: (p: Query) => ['analytics', 'timeseries', p] as const,
  breakdown: (p: Query) => ['analytics', 'breakdown', p] as const,
  employees: (p: Query) => ['employees', p] as const,
  employee: (id: string) => ['employees', 'one', id] as const,
  departments: ['departments'] as const,
  aiTools: ['ai-tools'] as const,
};

// ---------------------------------------------------------------- overview, sensors

export function useOverview() {
  return useQuery({
    queryKey: keys.overview,
    queryFn: () => api<Overview>('/overview'),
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

// ---------------------------------------------------------------- alerts

/** One page, for small widgets (Overview's newest alerts). */
export function useAlerts(params: Query = {}) {
  return useQuery({
    queryKey: keys.alerts(params),
    queryFn: () => api<AlertList>(`/alerts${qs(params)}`),
    refetchInterval: 15_000,
  });
}

/** Cursor-paged, for the Alerts queue. `data.pages` holds every page loaded so far. */
export function useAlertsPaged(params: Query = {}) {
  return useInfiniteQuery({
    queryKey: keys.alertsPaged(params),
    queryFn: ({ pageParam }) => api<AlertList>(`/alerts${qs({ ...params, cursor: pageParam })}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    refetchInterval: 15_000,
  });
}

/** PATCH /api/alerts/{id}; refreshes every alert list and the Overview count. */
export function useUpdateAlert() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string } & AlertUpdate) =>
      api<Alert>(`/alerts/${id}`, { method: 'PATCH', json: body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.alertsAll });
      qc.invalidateQueries({ queryKey: keys.overview });
    },
  });
}

// ---------------------------------------------------------------- events

/** Cursor-paged Logs query. All filters combine with AND on the server. */
export function useEventsPaged(params: Query = {}) {
  return useInfiniteQuery({
    queryKey: keys.events(params),
    queryFn: ({ pageParam }) => api<EventPage>(`/events${qs({ ...params, cursor: pageParam })}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    staleTime: 30_000,
  });
}

/** One event by id (detail drawer; works from a shared link too). */
export function useEvent(id: string | null, seed?: StoredEvent) {
  return useQuery({
    queryKey: keys.event(id ?? ''),
    queryFn: () => api<StoredEvent>(`/events/${id}`),
    enabled: !!id,
    initialData: seed,
    staleTime: 60_000,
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

// ---------------------------------------------------------------- analytics

export function useTimeseries(params: Query) {
  return useQuery({
    queryKey: keys.timeseries(params),
    queryFn: () => api<Timeseries>(`/analytics/timeseries${qs(params)}`),
    staleTime: 60_000,
  });
}

export function useBreakdown(params: Query & { by: Breakdown['by'] }) {
  return useQuery({
    queryKey: keys.breakdown(params),
    queryFn: () => api<Breakdown>(`/analytics/breakdown${qs(params)}`),
    staleTime: 60_000,
  });
}

// ---------------------------------------------------------------- people, catalog

export function useEmployees(params: Query = {}) {
  return useQuery({
    queryKey: keys.employees(params),
    queryFn: () => api<Employee[]>(`/employees${qs(params)}`),
    staleTime: 30_000,
  });
}

export function useEmployee(id: string | undefined) {
  return useQuery({
    queryKey: keys.employee(id ?? ''),
    queryFn: () => api<EmployeeDetail>(`/employees/${id}`),
    enabled: !!id,
  });
}

export function useDepartments() {
  return useQuery({
    queryKey: keys.departments,
    queryFn: () => api<DepartmentList>('/departments'),
    staleTime: 5 * 60_000,
  });
}

export function useAiTools() {
  return useQuery({
    queryKey: keys.aiTools,
    queryFn: () => api<AiTool[]>('/ai-tools'),
    staleTime: 5 * 60_000,
  });
}

/** Debounce a fast-changing value (search boxes). */
export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
