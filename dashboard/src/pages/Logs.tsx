import { useEffect, useMemo, useState } from 'react';
import { useQueryParams } from '../lib/queryParams';
import { qs, type Query } from '../api/client';
import { useAiTools, useDebounced, useDepartments, useEmployees, useEventsPaged } from '../api/hooks';
import { SENSOR_KINDS, SEVERITIES, type ActionTaken, type EventType } from '../api/schema';
import { DLP_CATEGORIES } from '../lib/policy'; // the same list the Policies page uses
import { SeverityToggle } from '../components/Badges';
import { Card, PageHeader } from '../components/Card';
import { btn, FilterChip, Select, TextField } from '../components/Controls';
import { EventDrawer } from '../components/EventDetail';
import { EventTable } from '../components/EventTable';
import { EmptyState, ErrorState, SkeletonRows } from '../components/States';
import { Icon } from '../sentinel/icons';
import { Tooltip } from '../sentinel/Tooltip';
import {
  athensDateInputToUtc,
  athensStartOfDay,
  athensStartOfHour,
  formatDayLong,
  label,
  toIso,
  useNow,
  validDateInput,
} from '../lib/format';

const EVENT_TYPES: EventType[] = [
  'ai_access', 'dlp_match', 'upload', 'local_ai_exposed', 'mcp_server', 'agent_detected', 'taint_flow', 'canary_touch', 'local_model',
  'sensor_silent',
];
const ACTIONS: ActionTaken[] = ['logged', 'warned', 'redacted', 'blocked'];
const RANGES = [
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom dates' },
];
/** Filters passed straight through to GET /api/events. */
const PASS_THROUGH = ['severity', 'event_type', 'action_taken', 'ai_tool', 'dlp_category', 'department', 'source', 'sanctioned', 'account', 'employee_id', 'q'];
/** The filters that fold away on phones (see `showMore`). */
const MORE_FILTERS = ['ai_tool', 'dlp_category', 'department', 'source', 'sanctioned', 'account'];
const ACCOUNT_OPTIONS = [
  { value: 'corporate', label: 'Corporate' },
  { value: 'personal', label: 'Personal' },
  { value: 'anonymous', label: 'Anonymous (not signed in)' },
  { value: 'unknown', label: 'Unknown' },
];
const opts = (values: readonly string[]) => values.map((v) => ({ value: v, label: label(v) }));

/** URL params → the from/to the API wants. Rounded so the query key stays stable between renders. */
function timeRange(p: URLSearchParams): { from?: string; to?: string } {
  const explicit = p.get('from'); // set by links from Analytics
  if (explicit) return { from: explicit };
  const range = p.get('range') ?? '7d';
  if (range === '24h') return { from: toIso(athensStartOfHour() - 23 * 3_600_000) };
  if (range === '30d') return { from: toIso(athensStartOfDay(Date.now(), -29)) };
  if (range === 'all') return { from: '2000-01-01T00:00:00Z' };
  if (range === 'custom') {
    // A hand-edited or truncated link may carry anything; a value that isn't a real date is
    // ignored (it used to throw "Invalid time value" and blank the page).
    const a = validDateInput(p.get('from_date'));
    const b = validDateInput(p.get('to_date'));
    return {
      from: a ? toIso(athensDateInputToUtc(a)) : '2000-01-01T00:00:00Z',
      to: b ? toIso(athensDateInputToUtc(b, 1)) : undefined,
    };
  }
  return { from: toIso(athensStartOfDay(Date.now(), -6)) };
}

export default function Logs() {
  const [params, setParams, latest] = useQueryParams();
  const now = useNow();
  const get = (k: string) => params.get(k) ?? '';

  const set = (changes: Record<string, string | null>) => {
    const next = latest();
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  // Search box: type freely, the URL (and the request) follow 300 ms later.
  const [search, setSearch] = useState(get('q'));
  const debounced = useDebounced(search);
  useEffect(() => {
    if (debounced !== get('q')) set({ q: debounced || null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const key = params.toString();
  const apiParams = useMemo(() => {
    const p: Query = { ...timeRange(params) };
    for (const k of PASS_THROUGH) if (params.get(k)) p[k] = params.get(k);
    return p;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const query = useEventsPaged(apiParams);
  const tools = useAiTools();
  const departments = useDepartments();
  const employees = useEmployees();

  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  const severities = get('severity').split(',').filter(Boolean);
  const range = get('range') || '7d';
  // Phones: the less used filters fold away (they'd fill the first screen); open when one is set.
  const [moreOpen, setMoreOpen] = useState(false);
  const extrasSet = MORE_FILTERS.filter((k) => params.get(k)).length;
  const showMore = moreOpen || extrasSet > 0;
  const openId = params.get('event');
  const activeFilters = [...PASS_THROUGH, 'from', 'from_date', 'to_date'].filter((k) => params.get(k)).length + (range !== '7d' ? 1 : 0);

  const toggleSeverity = (s: string) => {
    const next = severities.includes(s) ? severities.filter((x) => x !== s) : [...severities, s];
    set({ severity: next.join(',') || null });
  };

  const employeeName = employees.data?.find((e) => e.id === get('employee_id'))?.name;

  return (
    <>
      <PageHeader
        title="Logs"
        description="Every event any sensor reported, newest first. Filter it, search it, export it as CSV; click a row for all its details."
        howIntro="The full record of what every sensor saw:"
        how={[
          {
            icon: 'devices',
            title: 'One record per event',
            text: 'Opening an AI tool, sensitive data in a prompt, a file upload, an exposed local model, an MCP server, a process the Linux EDR caught.',
            example: 'IBAN → ChatGPT · Warned · browser-k3f9a2',
          },
          {
            icon: 'info',
            title: 'Nothing raw is stored',
            text: 'Only the kind of data, how many, a masked snippet and a keyed one-way hash. The same value always gives the same hash, so repeats can be matched without keeping the value.',
            example: 'hmac:3f9a… (same IBAN, same hash)',
          },
          {
            icon: 'activity',
            title: 'Find anything',
            text: 'Search devices, employees and snippets, combine filters, export as CSV. The address keeps the filters, so a view can be shared as a link.',
            example: '/logs?severity=critical&ai_tool=ChatGPT',
          },
        ]}
      >
        Times are Europe/Athens
      </PageHeader>

      <Card className="mb-4" bodyClassName="p-4 space-y-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
          <TextField
            id="q"
            type="search"
            label="Search"
            placeholder="Device, employee or snippet"
            value={search}
            onChange={setSearch}
            className="col-span-2 xl:col-span-3"
          />
          {params.get('from') ? (
            <div className="flex flex-col gap-1 text-xs text-ink-3">
              Period
              <FilterChip onRemove={() => set({ from: null })}>Since {formatDayLong(get('from'))}</FilterChip>
            </div>
          ) : (
            <Select id="range" label="Period" value={range} allLabel={null} options={RANGES}
              onChange={(v) => set({ range: v === '7d' ? null : v, from_date: null, to_date: null })} />
          )}
          <Select id="type" label="Event type" value={get('event_type')} onChange={(v) => set({ event_type: v })} options={opts(EVENT_TYPES)} />
          <Select id="action" label="Action" value={get('action_taken')} onChange={(v) => set({ action_taken: v })} options={opts(ACTIONS)} />
          {/* display:contents keeps these in the same grid; on phones they're hidden until asked for. */}
          <div id="more-filters" className={showMore ? 'contents' : 'hidden md:contents'}>
            <Select id="tool" label="AI tool" value={get('ai_tool')} onChange={(v) => set({ ai_tool: v })}
              options={(tools.data ?? []).map((t) => ({ value: t.name, label: t.name }))} />
            <Select id="category" label="Data category" value={get('dlp_category')} onChange={(v) => set({ dlp_category: v })} options={opts(DLP_CATEGORIES)} />
            <Select id="department" label="Department" value={get('department')} onChange={(v) => set({ department: v })}
              options={(departments.data ?? []).map((d) => ({ value: d.name, label: d.name }))} />
            <Select id="source" label="Source" value={get('source')} onChange={(v) => set({ source: v })} options={opts(SENSOR_KINDS)} />
            <Select id="sanctioned" label="Tool approval" value={get('sanctioned')} onChange={(v) => set({ sanctioned: v })}
              options={[
                { value: 'true', label: 'Sanctioned' },
                { value: 'false', label: 'Unsanctioned' },
              ]} />
            <Select id="account" label="Account" value={get('account')} onChange={(v) => set({ account: v })} options={ACCOUNT_OPTIONS} />
          </div>
          {range === 'custom' && !params.get('from') && (
            <>
              <TextField id="from_date" type="date" label="From" value={get('from_date')} onChange={(v) => set({ from_date: v })} />
              <TextField id="to_date" type="date" label="To (inclusive)" value={get('to_date')} onChange={(v) => set({ to_date: v })} />
            </>
          )}
        </div>

        {extrasSet === 0 && (
          <button
            type="button"
            aria-expanded={showMore}
            aria-controls="more-filters"
            onClick={() => setMoreOpen(!moreOpen)}
            className="text-xs font-medium text-accent hover:underline md:hidden"
          >
            {showMore ? 'Fewer filters' : `More filters (${MORE_FILTERS.length})`}
          </button>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <span id="sev-label" className="text-xs text-ink-3">
            Severity
          </span>
          <div role="group" aria-labelledby="sev-label" className="flex flex-wrap gap-1.5">
            {SEVERITIES.map((s) => (
              <SeverityToggle key={s} severity={s} pressed={severities.includes(s)} onClick={() => toggleSeverity(s)} />
            ))}
          </div>
          {get('employee_id') && (
            <FilterChip onRemove={() => set({ employee_id: null })}>Employee: {employeeName ?? 'selected'}</FilterChip>
          )}
          {activeFilters > 0 && (
            <button
              type="button"
              className="ml-auto text-xs font-medium text-accent hover:underline"
              onClick={() => {
                setSearch('');
                setParams({}, { replace: true });
              }}
            >
              Clear all filters ({activeFilters})
            </button>
          )}
        </div>
      </Card>

      <Card
        bodyClassName=""
        title={query.isSuccess ? `${items.length}${query.hasNextPage ? '+' : ''} events` : 'Events'}
        action={
          <div className="flex items-center gap-2">
            <button type="button" className={btn} onClick={() => query.refetch()} disabled={query.isFetching}>
              {query.isFetching && !query.isFetchingNextPage ? 'Refreshing…' : '↻ Refresh'}
            </button>
            <ExportButton params={apiParams} disabled={items.length === 0} />
          </div>
        }
      >
        {query.isLoading ? (
          <div className="p-4">
            <SkeletonRows rows={8} />
          </div>
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState title={activeFilters ? 'No events match these filters' : 'No events in the last 7 days'}>
            {activeFilters ? 'Try a longer period or remove a filter.' : 'Events appear here once a sensor reports them.'}
          </EmptyState>
        ) : (
          <>
            <EventTable events={items} now={now} onOpen={(e) => set({ event: e.event_id })} />
            <div className="border-t border-line p-3 text-center text-xs text-ink-3">
              {query.hasNextPage ? (
                <button type="button" className={btn} disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
                  {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
                </button>
              ) : (
                'End of results'
              )}
            </div>
          </>
        )}
      </Card>

      {openId && (
        <EventDrawer eventId={openId} seed={items.find((e) => e.event_id === openId)} onClose={() => set({ event: null })} />
      )}
    </>
  );
}

/**
 * CSV download with the current filters. Uses fetch + a blob link instead of a plain <a href>,
 * so it works with mock data too and can show an error.
 */
function ExportButton({ params, disabled }: { params: Query; disabled: boolean }) {
  const [state, setState] = useState<'idle' | 'busy' | 'error'>('idle');

  const run = async () => {
    setState('busy');
    try {
      const res = await fetch(`/api/export/events.csv${qs(params)}`);
      if (!res.ok) throw new Error(String(res.status));
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `panopticon-events-${toIso(Date.now()).slice(0, 10)}.csv`;
      document.body.append(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setState('idle');
    } catch {
      setState('error');
    }
  };

  return (
    <Tooltip content="Download these events as CSV (max 50,000 rows)">
      <button type="button" className={`${btn} inline-flex items-center gap-1.5`} onClick={run} disabled={disabled || state === 'busy'}>
        <Icon name="download" className="h-3.5 w-3.5" />
        {state === 'busy' ? 'Exporting…' : state === 'error' ? 'Export failed, retry' : 'Export CSV'}
      </button>
    </Tooltip>
  );
}
