import { useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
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
  DemoMode,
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
  demoMode: ['demo-mode'] as const,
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

export function useAgents(params: Query = {}, enabled = true) {
  return useQuery({
    queryKey: keys.agents(params),
    queryFn: () => api<Endpoint[]>(`/agents${qs(params)}`),
    enabled,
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
const FRESH_WINDOW_MS = 2 * 60_000;
const FLASH_MS = 3_000;

type Feed = {
  maxSeq: number;
  items: StoredEvent[];
  freshUntil: Record<string, number>;
};

/** Poll in arrival order, display in occurrence order, and keep highlights across quick refetches. */
export function useLiveFeed() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: keys.liveFeed,
    queryFn: async ({ signal }): Promise<Feed> => {
      const previous = client.getQueryData<Feed>(keys.liveFeed);
      // Ask for a full feed after the first poll so a burst cannot skip rows within the window.
      const page = await api<EventPage>(`/events${qs({ after_seq: previous?.maxSeq, limit: previous ? FEED_MAX : 20 })}`, { signal });
      const incoming = page.items.filter((event) => !previous || event.seq > previous.maxSeq);
      const byId = new Map((previous?.items ?? []).map((event) => [event.event_id, event]));
      for (const event of incoming) byId.set(event.event_id, event);
      const now = Date.now();
      const freshUntil = Object.fromEntries(Object.entries(previous?.freshUntil ?? {}).filter(([, expiry]) => expiry > now));
      if (previous) {
        for (const event of incoming) {
          if (Date.parse(event.received_at) >= now - FRESH_WINDOW_MS) freshUntil[event.event_id] = now + FLASH_MS;
        }
      }
      return {
        maxSeq: Math.max(previous?.maxSeq ?? 0, ...incoming.map((event) => event.seq)),
        items: [...byId.values()].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.seq - a.seq).slice(0, FEED_MAX),
        freshUntil,
      };
    },
    refetchInterval: 5_000,
    staleTime: 0,
  });
  const [now, setNow] = useState(Date.now);
  const freshUntil = query.data?.freshUntil;
  useEffect(() => {
    setNow(Date.now());
    const timers = Object.values(freshUntil ?? {}).map((expiry) => setTimeout(() => setNow(Date.now()), Math.max(0, expiry - Date.now())));
    return () => timers.forEach(clearTimeout);
  }, [freshUntil]);

  return {
    data: query.data,
    dataUpdatedAt: query.dataUpdatedAt,
    isPending: query.isPending,
    isFetching: query.isFetching,
    items: query.data?.items ?? [],
    fresh: new Set(Object.entries(freshUntil ?? {}).filter(([, expiry]) => expiry > now).map(([id]) => id)),
    isError: query.isError,
    error: query.error,
    isLoading: query.isLoading,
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

export function useAiTools(enabled = true) {
  return useQuery({
    queryKey: keys.aiTools,
    queryFn: () => api<AiTool[]>('/ai-tools'),
    staleTime: 5 * 60_000,
    enabled,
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

export function useDemoMode() {
  return useQuery({
    queryKey: keys.demoMode,
    queryFn: () => api<DemoMode>('/demo-mode'),
    retry: false,
    staleTime: 60_000,
  });
}

/**
 * After the demo switch, nothing loaded before it may survive: the Home history (['sentinel', ...]:
 * activity, open alerts and their loading progress) merges pages and keeps "live" events newer than
 * the fresh answer, so a plain refetch kept every demo event when demo was turned off (Marios, Fri 20).
 * Reset those to empty first, then refetch everything else.
 */
export async function afterDemoSwitch(qc: QueryClient, mode: DemoMode) {
  await qc.cancelQueries();
  qc.setQueryData(keys.demoMode, mode);
  const resets = [qc.resetQueries({ queryKey: ['sentinel'] }), qc.resetQueries({ queryKey: keys.liveFeed })];
  await Promise.all([...resets, qc.invalidateQueries({ predicate: (query) => query.queryKey[0] !== 'sentinel' && query.queryKey[0] !== keys.demoMode[0] }, { cancelRefetch: false })]);
}

export function useUpdateDemoMode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (show_demo: boolean) => api<DemoMode>('/demo-mode', { method: 'PUT', json: { show_demo } }),
    onSuccess: (mode) => afterDemoSwitch(qc, mode),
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
