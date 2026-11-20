import { useMemo, type Ref } from 'react';
import { Link } from 'react-router-dom';
import { useQueryParams } from '../lib/queryParams';
import { useEmployees, useMcpServers, usePolicies, useUpdatePolicy } from '../api/hooks';
import type { McpServer, PolicyRecord } from '../api/schema';
import { Card, PageHeader } from '../components/Card';
import { FilterChip, Select, TextField } from '../components/Controls';
import { ScrollBox } from '../components/ScrollBox';
import { EmptyState, ErrorState, SkeletonRows } from '../components/States';
import { formatDateTime, formatNumber, timeAgo, useNow } from '../lib/format';
import { draftOf, normalizeMcpEntry } from '../lib/policy';
import { Icon } from '../sentinel/icons';
import { Tooltip } from '../sentinel/Tooltip';
import { mcpKey, useSelectedRow } from '../sentinel/search/selection';

type ListStatus = 'allowed' | 'not_allowed' | 'no_list';

/**
 * Status against the default policy's allow list, from what the dashboard can see: the
 * server's name and, for http/sse, its host. A package-name entry is matched by the agent on
 * the laptop (the package is in the arguments, which never leave it), so it can't be seen here.
 */
function statusOf(s: McpServer, list: string[] | null | undefined): ListStatus {
  if (!list) return 'no_list';
  const keys = [s.name, s.transport !== 'stdio' ? s.target : ''].filter(Boolean).map(normalizeMcpEntry);
  return keys.some((k) => list.includes(k)) ? 'allowed' : 'not_allowed';
}

const STATUS_FILTER = [
  { value: 'not_allowed', label: 'Not on the allow list' },
  { value: 'allowed', label: 'On the allow list' },
];

export default function McpServers() {
  const [params, setParams, latest] = useQueryParams();
  const now = useNow(60_000);
  const q = params.get('q') ?? '';
  const client = params.get('client') ?? '';
  const status = params.get('status') ?? '';
  const selectedKey = params.get('server');
  const employeeId = selectedKey ? '' : params.get('employee_id') ?? '';

  const servers = useMcpServers(employeeId ? { employee_id: employeeId } : {});
  const policies = usePolicies();
  const employees = useEmployees();
  const def = policies.data?.find((p) => p.scope === 'default');
  const allowList = def?.allowed_mcp_servers ?? null;

  const set = (key: string, value: string) => {
    const next = latest();
    next.delete('server');
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const all = servers.data ?? [];
  const clients = useMemo(() => [...new Set(all.map((s) => s.client))].sort((a, b) => a.localeCompare(b)), [all]);
  const needle = q.trim().toLowerCase();
  const selected = selectedKey ? all.find((server) => mcpKey(server) === selectedKey) : undefined;
  const rows = all.filter(
    (s) => s === selected || (
      (!needle || s.name.toLowerCase().includes(needle) || s.target.toLowerCase().includes(needle)) &&
      (!client || s.client === client) &&
      (!status || statusOf(s, allowList) === status)
    ),
  );
  const rowRef = useSelectedRow(!!selected);
  const devices = all.reduce((n, s) => n + s.device_count, 0);
  const flagged = allowList ? all.filter((s) => statusOf(s, allowList) === 'not_allowed').length : 0;
  const remote = all.filter((s) => s.transport !== 'stdio').length;
  const employeeName = employees.data?.find((e) => e.id === employeeId)?.name;

  return (
    <>
      <PageHeader
        title="MCP servers"
        description="The tools that AI assistants on employees’ laptops can use (files, databases, GitHub…), found in their config files. Which are allowed, which are not."
        howIntro="AI assistants can be given tools (files, databases, GitHub…). These are the ones found on laptops:"
        how={[
          {
            icon: 'devices',
            title: 'The agent reads the configs',
            text: 'Claude Desktop, Claude Code, Cursor and VS Code list their MCP servers in a config file. The desktop agent reads it on the laptop.',
            example: '~/.cursor/mcp.json',
          },
          {
            icon: 'info',
            title: 'Secrets stay on the laptop',
            text: 'Only the server’s name and how it runs (a local command or a remote host) are sent, and whether the config holds a secret. Never the secret.',
            example: 'github · http · api.githubcopilot.com',
          },
          {
            icon: 'policies',
            title: 'An allow list',
            text: 'A server not on the policy’s allow list adds 20 points, a secret in its config 20 more. Enough to raise an alert.',
            example: '10 + Claude Desktop 20 + not allowed 20 = 50 → alert',
          },
        ]}
      >
        Found by the desktop agent
      </PageHeader>

      {servers.data && (
        <p className="mb-4 text-sm text-ink-2">
          <span className="font-semibold text-ink">{all.length}</span> distinct {all.length === 1 ? 'server' : 'servers'} ·{' '}
          <span className="font-semibold text-ink">{formatNumber(devices)}</span> {devices === 1 ? 'install' : 'installs'} ·{' '}
          <span className="font-semibold text-ink">{remote}</span> {remote === 1 ? 'reaches' : 'reach'} a remote host ·{' '}
          {allowList ? (
            <>
              <span className="font-semibold text-ink">{flagged}</span> not on the allow list
            </>
          ) : (
            <span>
              no allow list yet (
              <Link to="/policies" className="font-medium text-accent hover:underline">
                set one in Policies
              </Link>
              )
            </span>
          )}
        </p>
      )}

      <Card
        bodyClassName=""
        title="Inventory"
        action={
          <div className="flex flex-wrap items-end gap-2">
            <TextField id="q" type="search" label="Search" placeholder="Name or host" value={q} onChange={(v) => set('q', v)} />
            <Select
              id="client"
              label="AI client"
              value={client}
              onChange={(v) => set('client', v)}
              options={clients.map((c) => ({ value: c, label: c }))}
            />
            {allowList && <Select id="status" label="Allow list" value={status} onChange={(v) => set('status', v)} options={STATUS_FILTER} />}
          </div>
        }
      >
        {employeeId && (
          <div className="border-b border-line px-4 py-2">
            <FilterChip onRemove={() => set('employee_id', '')}>Employee: {employeeName ?? 'selected'}</FilterChip>
          </div>
        )}
        {selectedKey && !selected && servers.isSuccess && <p role="status" className="px-4 py-2 text-sm text-ink-2">The linked MCP server is unavailable.</p>}
        {servers.isError && <ErrorState error={servers.error} onRetry={() => servers.refetch()} />}
        {servers.isLoading ? (
          <div className="p-4">
            <SkeletonRows rows={5} />
          </div>
        ) : servers.isError && !selected ? null : all.length === 0 ? (
          <EmptyState title="No MCP servers reported">
            The desktop agent reads Claude Desktop, Cursor and VS Code config files and reports every MCP server it finds.
          </EmptyState>
        ) : rows.length === 0 ? (
          <EmptyState title="No servers match">
            <button type="button" className="text-accent underline" onClick={() => setParams({}, { replace: true })}>
              Clear filters
            </button>
          </EmptyState>
        ) : (
          <ScrollBox label="MCP server inventory">
            <table className="w-full min-w-[920px] text-left text-sm">
              <thead className="bg-surface-2 text-xs text-ink-3">
                <tr>
                  {['Server', 'AI client', 'Allow list', 'Employees', 'Devices', 'Seen'].map((h) => (
                    <th
                      key={h}
                      scope="col"
                      className={`px-4 py-2 font-medium ${h === 'Employees' || h === 'Devices' ? 'text-right' : ''}`}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((s) => (
                  <ServerRow key={mcpKey(s)} server={s} def={def} now={now} selectedRef={s === selected ? rowRef : undefined} />
                ))}
              </tbody>
            </table>
          </ScrollBox>
        )}
      </Card>

      <p className="mt-3 text-xs text-ink-3">
        The agent sends only the server’s name, transport and command or host: never arguments, environment values,
        headers or URL paths. Allow-list status here is checked against the default policy by name and host; an entry
        that is a package name is matched on the laptop, so its events say “allowed” even if this column doesn’t.
      </p>
    </>
  );
}

function ServerRow({ server: s, def, now, selectedRef }: {
  server: McpServer; def: PolicyRecord | undefined; now: number; selectedRef?: Ref<HTMLTableRowElement>;
}) {
  const update = useUpdatePolicy();
  const list = def?.allowed_mcp_servers ?? null;
  const st = statusOf(s, list);

  const allow = () => {
    if (!def || !list) return;
    const next = [...new Set([...list, normalizeMcpEntry(s.name)])].sort((a, b) => a.localeCompare(b));
    update.mutate({ id: def.id, expected_version: def.version, ...draftOf(def), allowed_mcp_servers: next });
  };

  return (
    <tr ref={selectedRef} tabIndex={selectedRef ? -1 : undefined} aria-current={selectedRef ? true : undefined}
      className={selectedRef ? 'scroll-mb-24 align-top bg-accent-soft' : 'align-top hover:bg-surface-2/60'}>
      <th scope="row" className="px-4 py-3 text-left font-medium">
        <span className="font-mono text-ink">{s.name}</span>
        <span className="block font-mono text-xs font-normal text-ink-3">
          {s.transport}
          {s.target ? ` · ${s.target}` : ''}
          {s.transport !== 'stdio' && <span className="ml-1 font-sans">(remote)</span>}
        </span>
      </th>
      <td className="px-4 py-3 text-ink-2">{s.client}</td>
      <td className="px-4 py-3">
        {st === 'allowed' ? (
          <span className="inline-flex items-center gap-1 text-xs text-ink-2">
            <Icon name="check" className="h-3.5 w-3.5 text-ok" />
            Allowed
          </span>
        ) : st === 'not_allowed' ? (
          <span className="flex flex-col items-start gap-1">
            <span className="inline-flex items-center gap-1 text-xs text-ink-2">
              <Icon name="close" className="h-3.5 w-3.5 text-sev-critical" />
              Not on the list
            </span>
            <button
              type="button"
              onClick={allow}
              disabled={update.isPending}
              className="text-xs font-medium text-accent hover:underline disabled:opacity-50"
            >
              {update.isPending ? 'Adding…' : 'Allow'}
              <span className="sr-only"> {s.name}</span>
            </button>
          </span>
        ) : (
          <span className="text-xs text-ink-3">No list</span>
        )}
        {update.isError && (
          <span role="alert" className="mt-1 block text-xs text-ink">
            ⚠ Not saved: {update.error.message}
          </span>
        )}
      </td>
      <td className="px-4 py-3 text-right text-ink-2 tabular-nums">{formatNumber(s.employee_count)}</td>
      <td className="px-4 py-3 text-right text-ink-2 tabular-nums">{formatNumber(s.device_count)}</td>
      <td className="px-4 py-3 text-xs whitespace-nowrap text-ink-3">
        <Tooltip content={formatDateTime(s.last_seen)}><span>Last {timeAgo(s.last_seen, now)}</span></Tooltip>
        <Tooltip content={formatDateTime(s.first_seen)}>
          <span className="block">
            First {timeAgo(s.first_seen, now)}
          </span>
        </Tooltip>
      </td>
    </tr>
  );
}
