import type { ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { useEmployee, useMcpServers, useRevealEmployee, useSession } from '../api/hooks';
import type { EmployeeDetail as Detail } from '../api/schema';
import { StatusBadge } from '../components/Badges';
import { Card } from '../components/Card';
import { EventDrawer } from '../components/EventDetail';
import { EventTable } from '../components/EventTable';
import { RiskMeter } from '../components/RiskMeter';
import { EmptyState, ErrorState, Skeleton, SkeletonRows } from '../components/States';
import { formatDateTime, label, timeAgo, useNow } from '../lib/format';
import { Tooltip } from '../sentinel/Tooltip';

export default function EmployeeDetail() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const now = useNow();
  const q = useEmployee(id);
  const openId = params.get('event');
  const e = q.data;

  const back = (
    <Link to="/employees" className="mb-3 inline-block text-xs font-medium text-accent hover:underline">
      ← All people
    </Link>
  );

  if (q.isError) {
    const notFound = q.error instanceof ApiError && q.error.status === 404;
    return (
      <>
        {back}
        <Card>
          {notFound ? (
            <EmptyState title="Employee not found">They may have been removed from the directory.</EmptyState>
          ) : (
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          )}
        </Card>
      </>
    );
  }

  if (!e) {
    return (
      <>
        {back}
        <Skeleton className="mb-4 h-24 w-full rounded-xl" />
        <Card>
          <SkeletonRows rows={6} />
        </Card>
      </>
    );
  }

  return (
    <>
      {back}

      <Card className="mb-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-ink sm:text-2xl">{e.name}</h1>
            <p className="mt-0.5 text-sm break-all text-ink-2">{e.email ?? <span className="text-ink-3">Email hidden (pseudonymized)</span>}</p>
            <Reveal employeeId={e.id} pseudonymized={e.email === null} key={e.id} />
            <p className="mt-1 text-xs text-ink-3">
              {e.department}
              {e.os_username && (
                <>
                  {' '}
                  · login <span className="font-mono">{e.os_username}</span>
                </>
              )}{' '}
              · last event{' '}
              <Tooltip content={formatDateTime(e.last_event_at)}>
                <time dateTime={e.last_event_at ?? undefined}>{timeAgo(e.last_event_at, now)}</time>
              </Tooltip>
            </p>
          </div>
          <div>
            <p className="mb-1 text-xs text-ink-3">Risk, last 30 days</p>
            <RiskMeter score={e.risk_score} wide />
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title={`Devices (${e.agents.length})`} bodyClassName="">
          {e.agents.length === 0 ? (
            <EmptyState title="No sensors enrolled">Nothing is watching this employee’s devices yet.</EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {e.agents.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-ink">{a.hostname}</span>
                    <span className="block text-xs text-ink-3">
                      {label(a.kind)}
                      {a.browser && ` · ${label(a.browser)}`} · {label(a.os)} {a.os_version} · seen {timeAgo(a.last_seen, now)}
                    </span>
                    {a.detail && <span className="block text-xs text-ink-2">{a.detail}</span>}
                  </span>
                  <StatusBadge status={a.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>

        <PolicyCard policy={e.effective_policy} />
      </div>

      <McpCard employeeId={e.id} />

      <Card
        className="mt-4"
        bodyClassName=""
        title="Recent events"
        action={
          <Link to={`/logs?employee_id=${e.id}&range=30d`} className="text-xs font-medium text-accent hover:underline">
            All events in Logs →
          </Link>
        }
      >
        {e.recent_events.length === 0 ? (
          <EmptyState title="No events yet" />
        ) : (
          <EventTable
            events={e.recent_events}
            now={now}
            hideEmployee
            onOpen={(ev) => setParams({ event: ev.event_id }, { replace: true })}
          />
        )}
      </Card>

      {openId && (
        <EventDrawer
          eventId={openId}
          seed={e.recent_events.find((x) => x.event_id === openId)}
          onClose={() => setParams({}, { replace: true })}
        />
      )}
    </>
  );
}

const MODE_HELP: Record<string, string> = {
  monitor: 'Everything is logged; nothing is stopped.',
  warn: 'The employee sees a warning and can continue.',
  redact: 'Sensitive values are masked before sending.',
  block: 'Sending sensitive data is stopped.',
};

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-2 py-2 text-sm">
      <dt className="text-ink-3">{name}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </div>
  );
}

function Chips({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <span className="text-ink-3">{empty}</span>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {items.map((i) => (
        <li key={i} className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-xs">
          {i}
        </li>
      ))}
    </ul>
  );
}

/** The fully resolved policy this employee's sensors enforce (default + department + personal overrides). */
/** MCP servers in this employee's AI clients (GET /api/mcp-servers?employee_id=). */
function McpCard({ employeeId }: { employeeId: string }) {
  const q = useMcpServers({ employee_id: employeeId });
  const rows = q.data ?? [];
  return (
    <Card
      className="mt-4"
      bodyClassName=""
      title={`MCP servers${q.data ? ` (${rows.length})` : ''}`}
      action={
        rows.length > 0 && (
          <Link to={`/mcp-servers?employee_id=${employeeId}`} className="text-xs font-medium text-accent hover:underline">
            Open in MCP servers →
          </Link>
        )
      }
    >
      {q.isLoading ? (
        <div className="p-4">
          <SkeletonRows rows={2} />
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : rows.length === 0 ? (
        <p className="px-4 py-3 text-sm text-ink-3">None found in this employee’s AI clients.</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5 px-4 py-3">
          {rows.map((s) => (
            <Tooltip key={`${s.client}|${s.name}|${s.transport}|${s.target}`} content={`${s.transport}${s.target ? ` · ${s.target}` : ''}`}>
              <li className="rounded-full border border-line bg-surface-2 px-2.5 py-0.5 text-xs text-ink-2">
                <span className="font-mono text-ink">{s.name}</span> in {s.client}
              </li>
            </Tooltip>
          ))}
        </ul>
      )}
    </Card>
  );
}

function PolicyCard({ policy: p }: { policy: Detail['effective_policy'] }) {
  return (
    <Card
      title="Policy in effect"
      action={
        <Link to="/policies" className="text-xs font-medium text-accent hover:underline">
          Edit policies →
        </Link>
      }
    >
      <dl className="divide-y divide-line">
        <Row name="Mode">
          <span className="font-medium">{label(p.mode)}</span>
          <span className="block text-xs text-ink-3">{MODE_HELP[p.mode]}</span>
        </Row>
        <Row name="If a scan fails">{p.fail_mode === 'closed' ? 'Block (fail closed)' : 'Allow and report (fail open)'}</Row>
        <Row name="Protected data">
          <Chips items={p.dlp_categories.map(label)} empty="Nothing is protected" />
        </Row>
        <Row name="Allowed tools">
          <Chips items={p.allowed_ai_tools} empty="None" />
        </Row>
        <Row name="Blocked tools">
          <Chips items={p.blocked_ai_tools} empty="None" />
        </Row>
        {p.approved_alternative && <Row name="Suggested instead">{p.approved_alternative}</Row>}
        <Row name="Message shown">
          <span className="text-ink-2">“{p.coach_message}”</span>
        </Row>
        <Row name="Version">v{p.policy_version}</Row>
      </dl>
    </Card>
  );
}

/**
 * With dashboard login on, employees are pseudonyms (emp-xxxx, no email or OS user). A reviewer
 * can reveal who it is; the server logs every reveal with who and when. Analysts see why not.
 */
function Reveal({ employeeId, pseudonymized }: { employeeId: string; pseudonymized: boolean }) {
  const session = useSession();
  const reveal = useRevealEmployee();
  if (!session.data?.login_required || !pseudonymized) return null;
  if (session.data.role !== 'reviewer') {
    return <p className="mt-1 text-xs text-ink-3">Only a reviewer can see who this is.</p>;
  }
  if (reveal.data) {
    return (
      <div className="mt-2 rounded-md border border-line bg-surface-2 px-3 py-2 text-sm" role="status">
        <p className="font-medium text-ink">{reveal.data.name}</p>
        <p className="break-all text-ink-2">{reveal.data.email}</p>
        <p className="text-xs text-ink-3">
          login <span className="font-mono">{reveal.data.os_username}</span> · this reveal was logged under your name
        </p>
      </div>
    );
  }
  return (
    <div className="mt-2">
      <button
        type="button"
        className="rounded-md border border-line px-2.5 py-1 text-xs font-medium text-ink-2 hover:bg-surface-2 disabled:opacity-50"
        disabled={reveal.isPending}
        onClick={() => {
          if (window.confirm('Reveal who this employee is? The server logs every reveal with your name.')) reveal.mutate(employeeId);
        }}
      >
        {reveal.isPending ? 'Revealing…' : 'Reveal name'}
      </button>
      {reveal.isError && <p className="mt-1 text-xs text-ink" role="alert">⚠ {reveal.error.message}</p>}
    </div>
  );
}
