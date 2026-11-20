import type { Ref } from 'react';
import { Link } from 'react-router-dom';
import { useQueryParams } from '../lib/queryParams';
import { ScrollBox } from '../components/ScrollBox';
import { useAgents } from '../api/hooks';
import { ENDPOINT_STATUSES, SENSOR_KINDS, type Endpoint, type EndpointStatus, type SensorKind } from '../api/schema';
import { StatusBadge } from '../components/Badges';
import { Card, PageHeader } from '../components/Card';
import { EmptyState, ErrorState, SkeletonRows } from '../components/States';
import { employeeLabel, formatDateTime, label, timeAgo, useNow } from '../lib/format';
import { Tooltip } from '../sentinel/Tooltip';
import { useSelectedRow } from '../sentinel/search/selection';

export default function Endpoints() {
  const [params, setParams, latest] = useQueryParams();
  const kind = (params.get('kind') as SensorKind | null) ?? '';
  const status = (params.get('status') as EndpointStatus | null) ?? '';
  const selectedId = params.get('agent');
  const now = useNow();

  // Unfiltered list drives the summary counts and the "current" policy version;
  // the filtered list drives the table.
  const all = useAgents();
  const filtered = useAgents(kind || status ? { kind, status } : {});
  const selected = selectedId
    ? all.data?.find((sensor) => sensor.id === selectedId) ?? filtered.data?.find((sensor) => sensor.id === selectedId)
    : undefined;
  const rows = selected && !filtered.data?.some((sensor) => sensor.id === selected.id)
    ? [selected, ...filtered.data ?? []] : filtered.data;
  const rowRef = useSelectedRow(!!selected);

  const setFilter = (key: string, value: string) => {
    const next = latest();
    next.delete('agent');
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  // GAP: no dashboard endpoint returns the current global policy version, so use the
  // highest version any sensor reports. See the note in the README / contract.
  const currentPolicy = Math.max(0, ...(all.data ?? []).map((a) => a.policy_version ?? 0)) || null;

  const counts = ENDPOINT_STATUSES.map((s) => ({ s, n: (all.data ?? []).filter((a) => a.status === s).length }));

  return (
    <>
      <PageHeader
        title="Devices"
        description="Every sensor that reports to this server and whether it is alive: desktop agents, browser extensions, Linux EDR sensors."
        howIntro="How the server knows each sensor is there and up to date:"
        how={[
          {
            icon: 'devices',
            title: 'A sensor enrolls once',
            text: 'With an employee’s work email or user name. It gets its own secret token, and the server links it to that employee.',
            example: 'browser-k3f9a2 → Maria Papadopoulou',
          },
          {
            icon: 'stack',
            title: 'Then checks in every 30 s',
            text: 'The heartbeat says it is alive and which policy it applies. Nothing for 90 seconds: offline. Silent for 10 minutes: an alert.',
            example: 'Online · last seen 12 s ago',
          },
          {
            icon: 'policies',
            title: 'Up to date?',
            text: 'A policy version lower than the current one means the sensor hasn’t picked up the latest change yet.',
            example: 'v3 · Outdated (current: v4)',
          },
        ]}
      >
        Refreshes every 15 s
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-2" aria-label="Sensors by status">
        {counts.map(({ s, n }) => (
          <button
            key={s}
            type="button"
            onClick={() => setFilter('status', status === s ? '' : s)}
            aria-pressed={status === s}
            className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
              status === s ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:bg-surface-2'
            }`}
          >
            <StatusBadge status={s} />
            <span className="font-semibold text-ink tabular-nums">{all.data ? n : '—'}</span>
          </button>
        ))}
      </div>

      <Card
        bodyClassName=""
        title={`Sensors${rows ? ` (${rows.length})` : ''}`}
        action={
          <div className="flex flex-wrap gap-2">
            <Select
              id="kind"
              label="Kind"
              value={kind}
              onChange={(v) => setFilter('kind', v)}
              options={SENSOR_KINDS.map((k) => ({ value: k, label: label(k) }))}
            />
            <Select
              id="status"
              label="Status"
              value={status}
              onChange={(v) => setFilter('status', v)}
              options={ENDPOINT_STATUSES.map((s) => ({ value: s, label: label(s) }))}
            />
          </div>
        }
      >
        {selectedId && !selected && all.isSuccess && <p role="status" className="px-4 py-2 text-sm text-ink-2">The linked sensor is unavailable.</p>}
        {filtered.isError && <ErrorState error={filtered.error} onRetry={() => filtered.refetch()} />}
        {filtered.isLoading && !selected ? (
          <div className="p-4">
            <SkeletonRows rows={6} />
          </div>
        ) : filtered.isError && !selected ? null : !rows?.length ? (
          kind || status ? (
            <EmptyState title="No sensors match these filters">
              <button type="button" onClick={() => setParams({}, { replace: true })} className="text-accent underline">
                Clear filters
              </button>
            </EmptyState>
          ) : (
            <EmptyState title="No sensors enrolled yet">
              Install the desktop agent or the{' '}
              <Link to="/extension" className="text-accent underline">
                browser extension
              </Link>
              ; they appear here after registering.
            </EmptyState>
          )
        ) : (
          <ScrollBox label="Sensors table">
            <table className="w-full min-w-[860px] text-left text-sm">
              <thead className="bg-surface-2 text-xs text-ink-3">
                <tr>
                  {['Hostname', 'Kind', 'OS', 'Employee', 'Version', 'Status', 'Last seen', 'Policy'].map((h) => (
                    <th key={h} scope="col" className="px-4 py-2 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((a) => (
                  <Row key={a.id} a={a} now={now} currentPolicy={currentPolicy} selectedRef={a.id === selectedId ? rowRef : undefined} />
                ))}
              </tbody>
            </table>
          </ScrollBox>
        )}
      </Card>
    </>
  );
}

function Row({ a, now, currentPolicy, selectedRef }: {
  a: Endpoint; now: number; currentPolicy: number | null; selectedRef?: Ref<HTMLTableRowElement>;
}) {
  const outdated = a.policy_version !== null && currentPolicy !== null && a.policy_version < currentPolicy;
  return (
    <tr ref={selectedRef} tabIndex={selectedRef ? -1 : undefined} aria-current={selectedRef ? true : undefined}
      className={selectedRef ? 'scroll-mb-24 align-top bg-accent-soft' : 'align-top hover:bg-surface-2/60'}>
      <td className="px-4 py-3 font-medium text-ink">{a.hostname}</td>
      <td className="px-4 py-3 text-ink-2">
        {label(a.kind)}
        {a.browser && <span className="text-ink-3"> · {label(a.browser)}</span>}
      </td>
      <td className="px-4 py-3 text-ink-2">
        {label(a.os)}
        {a.os_version && <span className="text-ink-3"> {a.os_version}</span>}
      </td>
      <td className={`px-4 py-3 ${a.employee_name ? 'text-ink' : 'text-ink-3 italic'}`}>{employeeLabel(a.employee_name)}</td>
      <td className="px-4 py-3 text-ink-2 tabular-nums">{a.agent_version}</td>
      <td className="px-4 py-3">
        <StatusBadge status={a.status} />
        {a.detail && <p className="mt-1 max-w-[220px] text-xs text-ink-3">{a.detail}</p>}
      </td>
      <td className="px-4 py-3 text-ink-2">
        <Tooltip content={formatDateTime(a.last_seen)}>
          <time dateTime={a.last_seen ?? undefined}>
            {timeAgo(a.last_seen, now)}
          </time>
        </Tooltip>
      </td>
      <td className="px-4 py-3 tabular-nums">
        {a.policy_version === null ? (
          <span className="text-ink-3">—</span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-ink-2">
            v{a.policy_version}
            {outdated && (
              <span className="rounded-full bg-sev-medium/15 px-1.5 py-0.5 text-[11px] font-medium text-ink">
                ! Outdated
              </span>
            )}
          </span>
        )}
      </td>
    </tr>
  );
}

function Select({
  id,
  label: text,
  value,
  onChange,
  options,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <label htmlFor={`f-${id}`} className="flex items-center gap-1.5 text-xs text-ink-3">
      {text}
      <select
        id={`f-${id}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink"
      >
        <option value="">All</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
