import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, qs, type Query } from './client';
import type {
  EmployeeReveal,
  LoginRequest,
  Session,
  AiTool,
  AiToolUpdate,
  Alert,
  AlertList,
  AlertUpdate,
  Breakdown,
  DemoStatus,
  DepartmentList,
  Employee,
  EmployeeDetail,
  Endpoint,
  EventPage,
  McpServer,
  Overview,
  PolicyCreate,
  PolicyRecord,
  PolicyUpdate,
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
  mcpServers: (p: Query) => ['mcp-servers', p] as const,
  policies: ['policies'] as const,
  session: ['session'] as const,
  demo: ['demo'] as const,
};

// ---------------------------------------------------------------- dashboard login (D4)

/**
 * GET /api/session. Login off: { login_required: false }. On: the signed-in user, or a 401
 * (ApiError status 401), which SessionGate turns into the sign-in page.
 */
export function useSession() {
  return useQuery({
    queryKey: keys.session,
    queryFn: () => api<Session>('/session', { expect401: true }),
    staleTime: Infinity,
    retry: (n, err) => !(err instanceof ApiError && err.status === 401) && n < 1,
  });
}

/** POST /api/login. 401 wrong username or password, 429 too many tries. */
export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: LoginRequest) => api<Session>('/login', { method: 'POST', json: body, expect401: true }),
    onSuccess: (s) => {
      // What was loaded (or refused) before signing in belongs to nobody: load it all again.
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
      qc.setQueryData(keys.session, s);
    },
  });
}

/** POST /api/logout, then forget everything and ask the server who we are (→ sign-in page). */
export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>('/logout', { method: 'POST', expect401: true }),
    onSettled: () => {
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
      // reset, not invalidate: no old session data left, so the sign-in page doesn't say
      // "your session ended" after a sign-out on purpose.
      qc.resetQueries({ queryKey: keys.session });
    },
  });
}

/** POST /api/employees/{id}/reveal: a reviewer sees who a pseudonym is. The server logs every reveal. */
export function useRevealEmployee() {
  return useMutation({
    mutationFn: (id: string) => api<EmployeeReveal>(`/employees/${id}/reveal`, { method: 'POST' }),
  });
}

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
 * Events asked for per poll. The server answers newest first, so a poll that gets a full page
 * may have left older new events out, and the next poll starts after the newest one: they would
 * never show. Asking for as many as the feed keeps means anything left out is past the 50 shown.
 * (contract FRONTEND.md says 20; the API allows up to 200.)
 */
const FEED_POLL = FEED_MAX;
/** Only events the server received this recently get the "new" highlight. */
const FRESH_WINDOW_MS = 2 * 60_000;

const newestFirst = (a: StoredEvent, b: StoredEvent) =>
  b.occurred_at.localeCompare(a.occurred_at) || b.seq - a.seq;

/**
 * Live feed (FRONTEND.md data rules): keep the highest seq, poll ?after_seq=<it>&limit=20
 * every 5 s, merge new items, keep at most 50. `fresh` holds ids that arrived after the
 * first load, for a brief highlight.
 *
 * seq is arrival order, not time order: the server's demo seed inserts 14 days of history in
 * random order, and a sensor may flush an old queue. So the list is kept sorted by occurred_at,
 * and only events received in the last 2 minutes count as "new".
 */
export function useLiveFeed() {
  const maxSeq = useRef<number | null>(null);
  const [items, setItems] = useState<StoredEvent[]>([]);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const query = useQuery({
    queryKey: keys.liveFeed,
    // First load: the newest 20, as the contract says. After that, as many as the feed keeps.
    queryFn: () => api<EventPage>(`/events${qs({ after_seq: maxSeq.current ?? undefined, limit: maxSeq.current === null ? 20 : FEED_POLL })}`),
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
    setItems((prev) => {
      const seen = new Set(prev.map((e) => e.event_id));
      return [...incoming.filter((e) => !seen.has(e.event_id)), ...prev].sort(newestFirst).slice(0, FEED_MAX);
    });
    if (first) return;
    const cutoff = Date.now() - FRESH_WINDOW_MS;
    const ids = incoming.filter((e) => Date.parse(e.received_at) >= cutoff).map((e) => e.event_id);
    if (ids.length === 0) return;
    setFresh((prev) => new Set([...prev, ...ids]));
    // Not cleared when the next poll lands within the 3 s (that used to leave ids "fresh" for
    // good); only when the feed itself goes away.
    timers.current.push(setTimeout(() => setFresh((prev) => new Set([...prev].filter((id) => !ids.includes(id)))), 3_000));
  }, [query.data]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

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

/** GET /api/mcp-servers: MCP servers in employees' AI clients, most widespread first. */
export function useMcpServers(params: Query = {}) {
  return useQuery({
    queryKey: keys.mcpServers(params),
    queryFn: () => api<McpServer[]>(`/mcp-servers${qs(params)}`),
    staleTime: 60_000,
  });
}

/**
 * PATCH /api/ai-tools/{name}: sanction a tool, change its rating attributes or its domains.
 * The server bumps the policy version, so sensors re-pull within one heartbeat. Events,
 * analytics and the Overview read the tool's sanctioned flag, so they are refreshed too.
 */
export function useUpdateAiTool() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, ...body }: { name: string } & AiToolUpdate) =>
      api<AiTool>(`/ai-tools/${encodeURIComponent(name)}`, { method: 'PATCH', json: body }),
    onSuccess: (updated) => {
      qc.setQueryData<AiTool[]>(keys.aiTools, (list) => list?.map((t) => (t.name === updated.name ? updated : t)));
      qc.invalidateQueries({ queryKey: keys.aiTools });
      qc.invalidateQueries({ queryKey: keys.overview });
      qc.invalidateQueries({ queryKey: ['events'] });
      qc.invalidateQueries({ queryKey: ['analytics'] });
    },
  });
}

// ---------------------------------------------------------------- policies

export function usePolicies() {
  return useQuery({
    queryKey: keys.policies,
    queryFn: () => api<PolicyRecord[]>('/policies'),
  });
}

/** After any policy change: the list, every employee's effective policy, sensors' versions. */
function refreshAfterPolicyChange(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: keys.policies });
  qc.invalidateQueries({ queryKey: ['employees'] });
  qc.invalidateQueries({ queryKey: ['agents'] });
}

/** POST /api/policies: a new department or employee override. 409 when one already exists. */
export function useCreatePolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: PolicyCreate) => api<PolicyRecord>('/policies', { method: 'POST', json: body }),
    onSuccess: () => refreshAfterPolicyChange(qc),
  });
}

/** PUT /api/policies/{id}: every editable field plus expected_version. 409 = someone else saved first. */
export function useUpdatePolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string } & PolicyUpdate) =>
      api<PolicyRecord>(`/policies/${id}`, { method: 'PUT', json: body }),
    onSuccess: (saved) => {
      qc.setQueryData<PolicyRecord[]>(keys.policies, (list) => list?.map((p) => (p.id === saved.id ? saved : p)));
      refreshAfterPolicyChange(qc);
    },
  });
}

/** DELETE /api/policies/{id}: removes an override (the default can't be deleted, 409). */
export function useDeletePolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/policies/${id}`, { method: 'DELETE' }),
    onSuccess: (_r, id) => {
      qc.setQueryData<PolicyRecord[]>(keys.policies, (list) => list?.filter((p) => p.id !== id));
      refreshAfterPolicyChange(qc);
    },
  });
}

// ---------------------------------------------------------------- demo data switch (PROPOSAL)

/**
 * GET /api/demo, which the server doesn't have yet (docs/proposals/demo-data-switch.md).
 * `null` means "this server has no switch" (404): the panel then shows the manual steps.
 */
export function useDemoSwitch() {
  return useQuery({
    queryKey: keys.demo,
    queryFn: async () => {
      try {
        return await api<DemoStatus>('/demo');
      } catch (e) {
        if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return null;
        throw e;
      }
    },
    retry: false,
    // A server without the switch won't grow one while the page is open: ask once, not every 30 s.
    refetchInterval: (q) => (q.state.data === null ? false : 30_000),
    staleTime: 25_000,
  });
}

/** POST /api/demo/stop (PROPOSAL). Deletes data on the server, so every view reloads after it. */
export function useStopDemo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<DemoStatus>('/demo/stop', { method: 'POST' }),
    onSuccess: (status) => {
      qc.setQueryData(keys.demo, status);
      qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'demo' });
    },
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
