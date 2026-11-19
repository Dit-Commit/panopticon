import { useMemo } from 'react';
import { ScrollBox } from '../components/ScrollBox';
import { Link, useSearchParams } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { qs } from '../api/client';
import { useBreakdown, useTimeseries } from '../api/hooks';
import { SEVERITIES, type Breakdown, type Severity, type Timeseries } from '../api/schema';
import { Card, PageHeader } from '../components/Card';
import { Select } from '../components/Controls';
import { RankedBars } from '../components/RankedBars';
import { SEV_COLOR } from '../components/RiskMeter';
import { EmptyState, ErrorState, Skeleton, SkeletonRows } from '../components/States';
import {
  athensStartOfDay,
  athensStartOfHour,
  athensStartOfWeek,
  formatDay,
  formatDayLong,
  formatNumber,
  formatTime,
  label,
  toIso,
} from '../lib/format';

const RANGES = [
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '14d', label: 'Last 14 days' },
  { value: '30d', label: 'Last 30 days' },
];

/** Range → from + bucket. Rounded to the hour/day so the query key is stable. */
function rangeParams(range: string): { from: string; bucket: 'hour' | 'day' } {
  if (range === '24h') return { from: toIso(athensStartOfHour() - 23 * 3_600_000), bucket: 'hour' };
  const days = range === '30d' ? 30 : range === '14d' ? 14 : 7;
  return { from: toIso(athensStartOfDay(Date.now(), -(days - 1))), bucket: 'day' };
}

export default function Analytics() {
  const [params, setParams] = useSearchParams();
  const range = RANGES.some((r) => r.value === params.get('range')) ? params.get('range')! : '7d';
  const { from, bucket } = useMemo(() => rangeParams(range), [range]);
  const rangeLabel = RANGES.find((r) => r.value === range)!.label.toLowerCase();

  return (
    <>
      <PageHeader
        title="Analytics"
        description="Trends over days and weeks: how much sensitive data goes to AI tools, which kinds, through which tools, from which teams."
        howIntro="From one question to where to act first:"
        how={[
          {
            icon: 'employees',
            title: 'The question first',
            text: 'Which teams sent client data to AI tools the company hasn’t approved this week? Answered at the top.',
            example: 'Finance: 12 · Sales: 4',
          },
          {
            icon: 'analytics',
            title: 'Is it getting better?',
            text: 'Events per day by severity. Fewer high and critical over time means the policies and the coaching work.',
            example: 'critical 9 → 3 in a week',
          },
          {
            icon: 'logs',
            title: 'Where to act',
            text: 'The same events split by AI tool, department, kind of data and what the sensor did. Click through to the events in Logs.',
            example: 'most blocked: credit cards → Gemini',
          },
        ]}
      >
        Days and weeks start at 00:00 Europe/Athens
      </PageHeader>

      <WhichTeams />

      <div className="mt-6 mb-3 flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-base font-semibold text-ink">Trends</h2>
        <Select
          id="range"
          label="Period"
          value={range}
          allLabel={null}
          options={RANGES}
          onChange={(v) => setParams(v === '7d' ? {} : { range: v }, { replace: true })}
        />
      </div>

      <SeverityTrend from={from} bucket={bucket} rangeLabel={rangeLabel} />

      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
        <BreakdownCard title="By AI tool" by="ai_tool" from={from} logsKey="ai_tool" />
        <BreakdownCard title="By department" by="department" from={from} logsKey="department" />
        <BreakdownCard title="By data category" by="dlp_category" from={from} logsKey="dlp_category" translate />
        <BreakdownCard title="By action taken" by="action_taken" from={from} logsKey="action_taken" translate />
      </div>
    </>
  );
}

// ---------------------------------------------------------------- the brief's question

/** "Which teams sent client data to unapproved AI tools this week?" One breakdown call. */
function WhichTeams() {
  const from = useMemo(() => toIso(athensStartOfWeek()), []);
  const q = useBreakdown({ by: 'department', event_type: 'dlp_match', sanctioned: false, from });
  const items = q.data?.items ?? [];
  const total = items.reduce((s, i) => s + i.count, 0);
  const logs = (department?: string) => `/logs${qs({ department, event_type: 'dlp_match', sanctioned: false, from })}`;

  return (
    <Card
      title="Which teams sent client data to unapproved AI tools this week?"
      action={
        total > 0 && (
          <Link to={logs()} className="shrink-0 text-xs font-medium text-accent hover:underline">
            See the events →
          </Link>
        )
      }
    >
      {q.isLoading ? (
        <SkeletonRows rows={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title="None so far this week">
          No sensitive data has reached an unsanctioned AI tool since {formatDayLong(from)}.
        </EmptyState>
      ) : (
        <>
          <p className="mb-4 text-sm text-ink-2">
            <span className="text-2xl font-semibold text-ink">{formatNumber(total)}</span>{' '}
            {total === 1 ? 'prompt or file' : 'prompts or files'} with sensitive data went to unsanctioned tools since{' '}
            {formatDayLong(from)}. <Leaders items={items} />
          </p>
          <RankedBars items={items.map((i) => ({ ...i, to: logs(i.key) }))} />
          <p className="mt-3 text-xs text-ink-3">Includes attempts that were blocked or masked. Select a team to see its events.</p>
        </>
      )}
    </Card>
  );
}

/** "Finance leads with 3." · "Finance and Sales lead with 1 each." · "All from Finance." Items are sorted by count. */
function Leaders({ items }: { items: { label: string; count: number }[] }) {
  const strong = (t: string) => <span className="font-medium text-ink">{t}</span>;
  if (items.length === 1) return <>All from {strong(items[0].label)}.</>;
  const top = items.filter((i) => i.count === items[0].count);
  if (top.length === 1) return <>{strong(top[0].label)} leads with {formatNumber(top[0].count)}.</>;
  const names = top.map((i) => i.label);
  const list = `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return (
    <>
      {strong(list)} lead with {formatNumber(top[0].count)} each.
    </>
  );
}

// ---------------------------------------------------------------- severity trend

type TrendRow = Record<Severity, number> & { t: string; tick: string; total: number };

function SeverityTrend({ from, bucket, rangeLabel }: { from: string; bucket: 'hour' | 'day'; rangeLabel: string }) {
  const q = useTimeseries({ from, bucket });
  const rows: TrendRow[] = (q.data?.points ?? []).map((p: Timeseries['points'][number]) => ({
    ...p,
    tick: bucket === 'hour' ? formatTime(p.t) : formatDay(p.t),
    total: p.low + p.medium + p.high + p.critical,
  }));
  const total = rows.reduce((s, r) => s + r.total, 0);

  return (
    <Card
      title={`Events by severity, ${rangeLabel}`}
      action={q.data && <span className="text-xs text-ink-3">{formatNumber(total)} events</span>}
    >
      {q.isLoading ? (
        <Skeleton className="h-[280px] w-full" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : total === 0 ? (
        <EmptyState title="No events in this period" />
      ) : (
        <>
          <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1" aria-label="Legend">
            {SEVERITIES.map((s) => (
              <li key={s} className="flex items-center gap-1.5 text-xs text-ink-2">
                <span aria-hidden className="h-2.5 w-2.5 rounded-[2px]" style={{ background: SEV_COLOR[s] }} />
                {label(s)}
              </li>
            ))}
          </ul>
          <div className="h-[260px] w-full" role="img" aria-label={`Stacked bar chart of events by severity, ${rangeLabel}. The table below has the numbers.`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: -12 }} barCategoryGap="22%">
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis
                  dataKey="tick"
                  tickLine={false}
                  axisLine={{ stroke: 'var(--grid)' }}
                  tick={{ fill: 'var(--ink-3)', fontSize: 11 }}
                  minTickGap={12}
                />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: 'var(--ink-3)', fontSize: 11 }} width={44} />
                <Tooltip cursor={{ fill: 'var(--surface-2)' }} content={<TrendTooltip bucket={bucket} />} />
                {SEVERITIES.map((s) => (
                  <Bar
                    key={s}
                    dataKey={s}
                    stackId="severity"
                    fill={SEV_COLOR[s]}
                    stroke="var(--surface)"
                    strokeWidth={1.5}
                    maxBarSize={40}
                    isAnimationActive={false}
                  />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <details className="mt-3">
            <summary className="cursor-pointer text-xs font-medium text-accent">View as table</summary>
            <ScrollBox label="Events by severity, table" className="mt-2 max-h-64 overflow-auto">
              <table className="w-full min-w-[420px] text-left text-xs">
                <thead className="sticky top-0 bg-surface-2 text-ink-3">
                  <tr>
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      {bucket === 'hour' ? 'Hour' : 'Day'}
                    </th>
                    {SEVERITIES.map((s) => (
                      <th key={s} scope="col" className="px-3 py-1.5 text-right font-medium">
                        {label(s)}
                      </th>
                    ))}
                    <th scope="col" className="px-3 py-1.5 text-right font-medium">
                      Total
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-ink tabular-nums">
                  {rows.map((r) => (
                    <tr key={r.t}>
                      <th scope="row" className="px-3 py-1.5 font-normal">
                        {bucket === 'hour' ? `${formatDay(r.t)} ${formatTime(r.t)}` : formatDayLong(r.t)}
                      </th>
                      {SEVERITIES.map((s) => (
                        <td key={s} className="px-3 py-1.5 text-right">
                          {r[s]}
                        </td>
                      ))}
                      <td className="px-3 py-1.5 text-right font-medium">{r.total}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollBox>
          </details>
        </>
      )}
    </Card>
  );
}

function TrendTooltip({ active, payload, bucket }: { active?: boolean; payload?: { payload: TrendRow }[]; bucket: 'hour' | 'day' }) {
  const row = active ? payload?.[0]?.payload : undefined;
  if (!row) return null;
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-semibold text-ink">
        {bucket === 'hour' ? `${formatDay(row.t)}, ${formatTime(row.t)}` : formatDayLong(row.t)}
      </p>
      <ul className="space-y-0.5">
        {[...SEVERITIES].reverse().map((s) => (
          <li key={s} className="flex items-center justify-between gap-6 text-ink-2">
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-2 rounded-[2px]" style={{ background: SEV_COLOR[s] }} />
              {label(s)}
            </span>
            <span className="text-ink tabular-nums">{row[s]}</span>
          </li>
        ))}
      </ul>
      <p className="mt-1 flex justify-between border-t border-line pt-1 font-medium text-ink">
        <span>Total</span>
        <span className="tabular-nums">{row.total}</span>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- breakdowns

function BreakdownCard({
  title,
  by,
  from,
  logsKey,
  translate = false,
}: {
  title: string;
  by: Breakdown['by'];
  from: string;
  /** Name of the Logs filter a row maps to. */
  logsKey: string;
  /** Turn enum keys (iban, blocked) into readable labels. */
  translate?: boolean;
}) {
  const q = useBreakdown({ by, from, limit: 6 });
  const items = (q.data?.items ?? []).map((i) => ({
    ...i,
    label: translate ? label(i.key) : i.label,
    to: `/logs${qs({ [logsKey]: i.key, from })}`,
  }));
  return (
    <Card title={title}>
      {q.isLoading ? (
        <SkeletonRows rows={4} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title="Nothing in this period" />
      ) : (
        <RankedBars items={items} />
      )}
    </Card>
  );
}
