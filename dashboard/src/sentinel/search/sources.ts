import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, qs, type Query } from '../../api/client';
import { keys, useAgents, useAiTools, useEmployees, useMcpServers, usePolicies } from '../../api/hooks';
import type { Alert, AlertStatus, StoredEvent } from '../../api/schema';
import { athensStartOfDay, toIso } from '../../lib/format';
import { activityOptions, alertOptions, useProgress, type Name, type Progress } from '../data';

const pageSize = 200;
export const alertPageBudget = 3;
export const activityPageBudget = 6;

type Coverage = 'loading' | 'partial' | 'unavailable' | 'ready';
type Source = { isPending: boolean; isError: boolean; data?: unknown };

export function inventoryCoverage(source: Source): Coverage {
  if (source.isError) return source.data ? 'partial' : 'unavailable';
  return source.isPending ? 'loading' : 'ready';
}

export type SourceStatus = { name: string; coverage: Coverage };
export function coverageMessages(sources: SourceStatus[]) {
  return ([
    ['loading', 'Loading'], ['partial', 'Partial coverage'], ['unavailable', 'Unavailable'],
  ] as const).flatMap(([coverage, label]) => {
    const names = sources.filter((source) => source.coverage === coverage).map((source) => source.name);
    return names.length ? [`${label} · ${names.join(', ')}`] : [];
  });
}

type Page<T> = { items: T[]; next_cursor: string | null };
type Load<T> = { items: T[]; coverage: 'partial' | 'ready' };

export async function loadPages<T>(budget: number, fetchPage: (cursor: string | null) => Promise<Page<T>>, signal?: AbortSignal): Promise<Load<T>> {
  let cursor: string | null = null;
  const items: T[] = [];
  const visited = new Set<string>();
  for (let index = 0; index < budget; index++) {
    let page: Page<T>;
    try {
      page = await fetchPage(cursor);
    } catch (error) {
      if (signal?.aborted || index === 0) throw error;
      return { items, coverage: 'partial' };
    }
    items.push(...page.items);
    cursor = page.next_cursor;
    if (!cursor) return { items, coverage: 'ready' };
    if (visited.has(cursor)) break;
    visited.add(cursor);
  }
  return { items, coverage: 'partial' };
}

/** A cached list is the whole list only once progressive loading says so; before that it is a partial head. */
export function cacheIsComplete(items: unknown, isError: boolean, progress: Progress | undefined) {
  return !!items && !isError && progress?.complete === true;
}

/** Passive cache observers share Inbox/AI Tools results without starting their unbounded readers. */
function useHistory<T>(
  options: { queryKey: readonly string[]; queryFn: (context: { signal: AbortSignal }) => Promise<T[]>; staleTime: number },
  path: string, params: () => Query, budget: number, demand: boolean, progressName: Name,
) {
  const progress = useProgress(progressName);
  const client = useQueryClient();
  const cached = useQuery({ ...options, enabled: false });
  const cachedItems = client.getQueryState(options.queryKey)?.isInvalidated ? undefined : cached.data;
  const useCache = cacheIsComplete(cachedItems, cached.isError, progress);
  const bounded = useQuery({
    queryKey: ['search', ...options.queryKey],
    queryFn: ({ signal }) => loadPages<T>(budget, (cursor) =>
      api<Page<T>>(path + qs({ ...params(), limit: pageSize, cursor }), { signal }), signal),
    enabled: demand && !useCache && !cached.isFetching,
    staleTime: options.staleTime,
  });
  const items = useCache ? cachedItems : bounded.data?.items ?? cachedItems;
  const coverage: Coverage = useCache ? 'ready'
    : bounded.isError ? (items ? 'partial' : 'unavailable')
    : bounded.data?.coverage ?? (cachedItems ? 'partial' : demand ? 'loading' : 'ready');
  return { items, coverage };
}

const alertNames: Record<AlertStatus, string> = {
  new: 'open alerts', reviewed: 'resolved alerts', dismissed: 'dismissed alerts',
};

function useSearchAlerts(status: AlertStatus, demand: boolean) {
  const source = useHistory<Alert>(alertOptions(status), '/alerts', () => ({ status }), alertPageBudget, demand, `alerts:${status}`);
  return { ...source, name: alertNames[status] };
}

export function useSearchSources(demand: boolean) {
  const people = useEmployees();
  const tools = useAiTools();
  const sensors = useAgents();
  const servers = useMcpServers();
  const policies = usePolicies();
  const opened = useSearchAlerts('new', demand);
  const reviewed = useSearchAlerts('reviewed', demand);
  const dismissed = useSearchAlerts('dismissed', demand);
  const activity = useHistory<StoredEvent>(activityOptions(), '/events',
    () => ({ from: toIso(athensStartOfDay(Date.now(), -29)) }), activityPageBudget, demand, 'activity');
  const status: SourceStatus[] = [
    { name: 'people', coverage: inventoryCoverage(people) },
    { name: 'AI tools', coverage: inventoryCoverage(tools) },
    { name: 'sensors', coverage: inventoryCoverage(sensors) },
    { name: 'MCP servers', coverage: inventoryCoverage(servers) },
    { name: 'policies', coverage: inventoryCoverage(policies) },
    opened, reviewed, dismissed, { name: '30-day activity', coverage: activity.coverage },
  ];
  return {
    people: people.data, tools: tools.data, sensors: sensors.data, servers: servers.data, policies: policies.data,
    opened: opened.items, reviewed: reviewed.items, dismissed: dismissed.items, events: activity.items, status,
  };
}

export function warmSearch(client: QueryClient) {
  void client.prefetchQuery({ queryKey: keys.aiTools, staleTime: 300_000, queryFn: () => api('/ai-tools') });
  void client.prefetchQuery({ queryKey: keys.employees({}), staleTime: 30_000, queryFn: () => api('/employees') });
}
