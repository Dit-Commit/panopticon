import { useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, qs, type Query } from './client';
import type {
  AiTool,
  DepartmentList,
  Employee,
  EmployeeDetail,
  Endpoint,
  EventPage,
  McpServer,
  PolicyCreate,
  PolicyRecord,
  PolicyUpdate,
  StoredEvent,
} from './schema';

export const keys = {
  events: (p: Query) => ['events', 'list', p] as const,
  event: (id: string) => ['events', 'one', id] as const,
  agents: (p: Query) => ['agents', p] as const,
  employees: (p: Query) => ['employees', p] as const,
  employee: (id: string) => ['employees', 'one', id] as const,
  departments: ['departments'] as const,
  aiTools: ['ai-tools'] as const,
  mcpServers: (p: Query) => ['mcp-servers', p] as const,
  policies: ['policies'] as const,
};

export function useAgents(params: Query = {}) {
  return useQuery({
    queryKey: keys.agents(params),
    queryFn: () => api<Endpoint[]>(`/agents${qs(params)}`),
    refetchInterval: 15_000,
  });
}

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

/** Debounce a fast-changing value (search boxes). */
export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
