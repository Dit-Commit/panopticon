/**
 * Data hooks for the Policies page.
 * Calls the existing contract endpoints through the shared read-only API client (src/api/client.ts).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, qs } from '../api/client';
import type {
  AiToolSummary,
  DepartmentSummary,
  EmployeeSummary,
  McpServerSummary,
  PolicyCreateRequest,
  PolicyRecord,
  PolicyUpdateRequest,
} from './types';

export const policyQueryKeys = {
  policies: ['policies'] as const,
  departments: ['departments'] as const,
  employees: (q?: string) => (q ? (['employees', { q }] as const) : (['employees', {}] as const)),
  aiTools: ['ai-tools'] as const,
  mcpServers: ['mcp-servers', {}] as const,
};

function invalidatePolicyDependents(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: policyQueryKeys.policies });
  void qc.invalidateQueries({ queryKey: ['employees'] });
  void qc.invalidateQueries({ queryKey: ['agents'] });
}

/** GET /api/policies — all policy records (default first, then departments, then employees). */
export function usePoliciesQuery() {
  return useQuery({
    queryKey: policyQueryKeys.policies,
    queryFn: () => api<PolicyRecord[]>('/policies'),
  });
}

/** Direct fetch for latest policy records (used on HTTP 409 conflict to compare against server state). */
export function fetchLatestPolicies(): Promise<PolicyRecord[]> {
  return api<PolicyRecord[]>('/policies');
}

/** GET /api/departments — department names and employee counts for the scope picker. */
export function useDepartmentsQuery() {
  return useQuery({
    queryKey: policyQueryKeys.departments,
    queryFn: () => api<DepartmentSummary[]>('/departments'),
    staleTime: 5 * 60_000,
  });
}

/** GET /api/employees — employees list for scope lookup & search. */
export function useEmployeesQuery(q?: string) {
  const trimmed = q?.trim() || undefined;
  return useQuery({
    queryKey: policyQueryKeys.employees(trimmed),
    queryFn: () => api<EmployeeSummary[]>(`/employees${qs(trimmed ? { q: trimmed } : undefined)}`),
    staleTime: 30_000,
  });
}

/** GET /api/ai-tools — catalog + shadow AI tools for allowed/blocked tool pickers. */
export function useAiToolsQuery() {
  return useQuery({
    queryKey: policyQueryKeys.aiTools,
    queryFn: () => api<AiToolSummary[]>('/ai-tools'),
    staleTime: 5 * 60_000,
  });
}

/** GET /api/mcp-servers — discovered MCP servers for quick allow-list suggestions. */
export function useMcpServersQuery() {
  return useQuery({
    queryKey: policyQueryKeys.mcpServers,
    queryFn: () => api<McpServerSummary[]>('/mcp-servers'),
    staleTime: 60_000,
  });
}

/** POST /api/policies — create a new department or employee override. Returns 409 if one already exists. */
export function useCreatePolicyMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: PolicyCreateRequest) =>
      api<PolicyRecord>('/policies', {
        method: 'POST',
        json: body,
      }),
    onSuccess: (created) => {
      qc.setQueryData<PolicyRecord[]>(policyQueryKeys.policies, (prev) => {
        if (!prev) return [created];
        const next = [...prev.filter((p) => p.id !== created.id), created];
        const rank = { default: 0, department: 1, employee: 2 } as const;
        return next.sort((a, b) => rank[a.scope] - rank[b.scope] || a.scope_name.localeCompare(b.scope_name));
      });
      invalidatePolicyDependents(qc);
    },
  });
}

/** PUT /api/policies/{policy_id} — save changes with optimistic concurrency (`expected_version`, 409 on conflict). */
export function useUpdatePolicyMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: PolicyUpdateRequest }) =>
      api<PolicyRecord>(`/policies/${id}`, {
        method: 'PUT',
        json: payload,
      }),
    onSuccess: (saved) => {
      qc.setQueryData<PolicyRecord[]>(policyQueryKeys.policies, (prev) =>
        prev ? prev.map((p) => (p.id === saved.id ? saved : p)) : [saved],
      );
      invalidatePolicyDependents(qc);
    },
  });
}

/** DELETE /api/policies/{policy_id} — remove a department or employee override (default cannot be deleted). */
export function useDeletePolicyMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<void>(`/policies/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: (_res, id) => {
      qc.setQueryData<PolicyRecord[]>(policyQueryKeys.policies, (prev) =>
        prev ? prev.filter((p) => p.id !== id) : prev,
      );
      invalidatePolicyDependents(qc);
    },
  });
}
