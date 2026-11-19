import { Link } from 'react-router-dom';
import { useAlerts, useLiveFeed, useOverview } from '../api/hooks';
import type { Overview as OverviewData } from '../api/schema';
import { SanctionedTag, SeverityBadge } from '../components/Badges';
import { Card, KpiCard, PageHeader, type HowStep } from '../components/Card';
import { btn, btnPrimary } from '../components/Controls';
import { Icon } from '../components/Icons';
import { useTour } from '../components/Tour';
import { EventRow, eventSummary } from '../components/EventRow';
import { EmptyState, ErrorState, Skeleton, SkeletonRows } from '../components/States';
import { employeeLabel, formatCompact, formatDateTime, formatNumber, formatTime, timeAgo, useNow } from '../lib/format';

const HOW: HowStep[] = [
  {
    icon: 'employees',
    title: 'Someone sends data to an AI',
    text: 'An employee types, pastes or uploads into ChatGPT, Claude, Gemini… The browser extension or the desktop agent on that laptop sees it first.',
    example: 'pastes “Pay GR16 0110 1250 0000 0001 2300 695”',
  },
  {
    icon: 'device',
    title: 'Checked on the laptop',
    text: 'Card numbers, IBANs, Greek tax and social security numbers, API keys. Each is confirmed with its checksum, so a random number doesn’t count.',
    example: '1 IBAN found (check digits OK)',
  },
  {
    icon: 'policies',
    title: 'The policy acts on the spot',
    text: 'Log it, warn the employee, mask the data, or block the send, before anything leaves the computer.',
    example: 'Warn: “This message contains 1 IBAN”',
  },
  {
    icon: 'eye',
    title: 'Only a masked record leaves',
    text: 'The server gets the kind of data, a masked snippet and a one-way hash. Never the text itself.',
    example: 'GR16 **** **** **** **** ***0 695',
  },
  {
    icon: 'alerts',
    title: 'Scored, and shown here',
    text: 'The server scores it from 0 to 100 by the data and the AI tool’s risk. High and critical ones become alerts for a person.',
    example: 'IBAN 35 + ChatGPT 30 = 65 → High → alert',
  },
];

export default function Overview() {
  const overview = useOverview();
  const now = useNow();
  const tour = useTour();

  return (
    <>
      <PageHeader
        title="Overview"
        description="What every sensor reported today, live. Start here: the numbers, the newest events and the alerts that need a person."
        how={HOW}
        howTitle="How Panopticon works"
        howIntro="Company data is caught where it’s typed, before it reaches an AI tool. From a paste to an alert, in five steps:"
        howDefaultOpen
        howFooter={
          <>
            <span className="mr-1 text-sm text-ink-2">See it work yourself:</span>
            <Link to="/extension" className={`${btnPrimary} px-3 py-2 text-sm`}>
              <Icon name="extension" className="h-4 w-4" />
              Get the browser extension
            </Link>
            <button type="button" onClick={tour.start} className={`${btn} px-3 py-2 text-sm`}>
              <Icon name="tour" className="h-4 w-4" />
              Take the 1-minute tour
            </button>
          </>
        }
      >
        {overview.data && <>Updated {formatTime(overview.data.generated_at)} · today = since 00:00 Athens</>}
      </PageHeader>

      <Kpis query={overview} />

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <LiveFeed now={now} />
        <div className="flex min-w-0 flex-col gap-4">
          <NewestAlerts now={now} />
          <TopTools query={overview} />
        </div>
      </div>
    </>
  );
}

type OverviewQuery = ReturnType<typeof useOverview>;

function Kpis({ query }: { query: OverviewQuery }) {
  if (query.isError)
    return (
      <Card>
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      </Card>
    );
  const d = query.data;
  if (!d)
    return (
      <div role="status" aria-label="Loading numbers" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-[92px] rounded-xl" />
        ))}
      </div>
    );
  const stagger = (i: number) => ({ animationDelay: `${i * 50}ms` });
  return (
    <div data-tour="kpis" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <KpiCard
        style={stagger(0)}
        label="Active sensors"
        value={
          <>
            {d.active_agents}
            <span className="text-base font-normal text-ink-3"> / {d.total_agents}</span>
          </>
        }
        sub="heartbeat in last 90 s"
      />
      <KpiCard style={stagger(1)} label="Events today" value={formatCompact(d.events_today)} sub="all sensors" />
      <KpiCard style={stagger(2)} label="Blocked today" value={formatCompact(d.blocked_today)} sub="stopped on the device" />
      <KpiCard style={stagger(3)} label="Redacted today" value={formatCompact(d.redacted_today)} sub="sent, data masked" />
      <KpiCard style={stagger(4)} label="High risk today" value={formatCompact(d.high_risk_today)} sub="high + critical" />
      <KpiCard
        style={stagger(5)}
        label="Open alerts"
        value={formatCompact(d.open_alerts)}
        sub="waiting for review"
        tone={d.open_alerts > 0 ? 'alert' : 'default'}
      />
    </div>
  );
}

function LiveFeed({ now }: { now: number }) {
  const feed = useLiveFeed();
  return (
    <Card
      className="lg:col-span-2"
      bodyClassName=""
      data-tour="feed"
      title={
        <span className="flex items-center gap-2">
          <span aria-hidden className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ok opacity-60 motion-reduce:hidden" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-ok" />
          </span>
          Live feed
        </span>
      }
      action={
        <Link to="/logs" className="text-xs font-medium text-accent hover:underline">
          All logs →
        </Link>
      }
    >
      {feed.isLoading ? (
        <div className="p-4">
          <SkeletonRows rows={6} />
        </div>
      ) : feed.isError && feed.items.length === 0 ? (
        <ErrorState error={feed.error} onRetry={() => feed.refetch()} />
      ) : feed.items.length === 0 ? (
        <EmptyState title="No events yet">Events appear here within seconds of a sensor reporting them.</EmptyState>
      ) : (
        <>
          {feed.isError && (
            <p role="status" className="border-b border-line bg-sev-medium/10 px-4 py-2 text-xs text-ink-2">
              Lost connection, retrying… showing the last events received.
            </p>
          )}
          <ol aria-live="polite" aria-label="Newest events" tabIndex={0} className="appear max-h-[640px] divide-y divide-line overflow-y-auto">
            {feed.items.map((e) => (
              <EventRow key={e.event_id} event={e} fresh={feed.fresh.has(e.event_id)} now={now} />
            ))}
          </ol>
        </>
      )}
    </Card>
  );
}

function NewestAlerts({ now }: { now: number }) {
  const alerts = useAlerts({ status: 'new', limit: 5 });
  return (
    <Card
      title="Newest alerts"
      bodyClassName=""
      action={
        <Link to="/alerts" className="text-xs font-medium text-accent hover:underline">
          Alert queue →
        </Link>
      }
    >
      {alerts.isLoading ? (
        <div className="p-4">
          <SkeletonRows rows={3} />
        </div>
      ) : alerts.isError ? (
        <ErrorState error={alerts.error} onRetry={() => alerts.refetch()} />
      ) : !alerts.data?.items.length ? (
        <EmptyState title="No open alerts">Nothing needs review right now.</EmptyState>
      ) : (
        <ul className="appear divide-y divide-line">
          {alerts.data.items.map((a) => (
            <li key={a.id}>
              <Link to={`/alerts?id=${a.id}`} className="block px-4 py-3 hover:bg-surface-2">
                <div className="flex items-center justify-between gap-2">
                  <SeverityBadge severity={a.severity} />
                  <time dateTime={a.created_at} title={formatDateTime(a.created_at)} className="text-xs text-ink-3">
                    {timeAgo(a.created_at, now)}
                  </time>
                </div>
                <p className="mt-1 text-sm font-medium text-ink">{employeeLabel(a.event.employee_name)}</p>
                <p className="truncate text-xs text-ink-2">{eventSummary(a.event)}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Single-series ranked bars (no legend needed); value printed beside each bar in ink. */
function TopTools({ query }: { query: OverviewQuery }) {
  const tools: OverviewData['top_ai_tools'] = query.data?.top_ai_tools ?? [];
  const max = Math.max(1, ...tools.map((t) => t.count));
  return (
    <Card title="Top AI tools · last 7 days">
      {query.isLoading ? (
        <SkeletonRows rows={5} />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      ) : tools.length === 0 ? (
        <EmptyState title="No AI tool usage this week" />
      ) : (
        <>
          <ul className="space-y-3">
            {tools.map((t) => (
              <li key={t.ai_tool} title={`${t.ai_tool}: ${formatNumber(t.count)} events`}>
                <div className="mb-1 flex items-baseline justify-between gap-2">
                  <span className="truncate text-sm font-medium text-ink">{t.ai_tool}</span>
                  <span className="text-sm text-ink-2 tabular-nums">{formatNumber(t.count)}</span>
                </div>
                <div className="h-2 rounded-r bg-surface-2">
                  <div
                    className="grow-x h-2 rounded-r bg-accent"
                    style={{ width: `${Math.max(2, (t.count / max) * 100)}%` }}
                  />
                </div>
                <div className="mt-1">
                  <SanctionedTag sanctioned={t.sanctioned} />
                </div>
              </li>
            ))}
          </ul>
          {/* Wrapped: a <table> ignores sr-only's 1px width and pushed the page wider than the screen. */}
          <div className="sr-only">
            <table>
              <caption>Top AI tools by events, last 7 days</caption>
              <thead>
                <tr>
                  <th>Tool</th>
                  <th>Events</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {tools.map((t) => (
                  <tr key={t.ai_tool}>
                    <td>{t.ai_tool}</td>
                    <td>{t.count}</td>
                    <td>{t.sanctioned === null ? 'Not in catalog' : t.sanctioned ? 'Sanctioned' : 'Unsanctioned'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}
