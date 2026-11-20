import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatDay, formatNumber, toIso, useNow } from '../lib/format';
import { useActivity } from './data';
import { emptyOutcomes, eventRisk, outcomeNames, outcomes, type Incident } from './model';
import { ChartFloatingTooltip, type ChartTooltipTarget } from './Tooltip';
import { formatChartTooltip, pluralizeUnit } from './tooltipFormat';
import { activityLink, chartKeyIndex, chartRange, chartRangeLabel, linearShare, weekDayFilters } from './weekly';
import { BarStack, ChartFreshness } from './widgets/ChartFrame';
import './weekTimeline.css';

export function weekColumns(rows: Incident[], starts: number[], ends: number[], from = starts[0]) {
  const groups: Incident[][] = starts.map(() => []);
  for (const incident of rows) {
    const time = Date.parse(incident.last);
    const index = starts.findIndex((start, day) => time >= Math.max(start, from) && time < ends[day]);
    if (index >= 0) groups[index].push(incident);
  }
  const maximum = Math.max(0, ...groups.map((group) => group.length));
  return groups.map((group, index) => {
    const counts = emptyOutcomes();
    let urgentCount = 0;
    let attempts = 0;
    for (const { lead, entries } of group) {
      counts[lead.event.action_taken]++;
      if (lead.event.severity === 'critical' || lead.event.severity === 'high') urgentCount++;
      attempts += entries.filter(({ event }) => {
        const time = Date.parse(event.occurred_at);
        return time >= Math.max(starts[index], from) && time < ends[index];
      }).length;
    }
    const lead = [...group].sort((a, b) => eventRisk(a.lead.event, b.lead.event))[0];
    return {
      from: toIso(starts[index]), until: toIso(ends[index]), group, counts, urgentCount, attempts, lead,
      height: linearShare(group.length, maximum),
    };
  });
}

export default function WeekTimeline({ rows, selected, week, onSelect }: {
  rows: Incident[]; selected?: string; week: string; onSelect: (incident: Incident) => void;
}) {
  const [params] = useSearchParams();
  const activity = useActivity(false);
  const now = useNow(30_000);
  const plot = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<ChartTooltipTarget | null>(null);
  const [pinned, setPinned] = useState<ChartTooltipTarget | null>(null);
  const [table, setTable] = useState(false);
  const [active, setActive] = useState<string>();
  const observedAt = activity.isRefetchError ? activity.dataUpdatedAt : Math.max(now, activity.dataUpdatedAt);
  const weekRange = useMemo(() => chartRange(7, observedAt, Date.parse(week)), [observedAt, week]);
  const bounds = weekDayFilters(params, weekRange);
  const timelineParams = new URLSearchParams(params);
  if (params.get('toolGroup') === 'other') {
    timelineParams.set('otherFrom', params.get('otherFrom') ?? bounds.from);
    timelineParams.set('otherUntil', params.get('otherUntil') ?? bounds.until);
  }
  const from = Date.parse(bounds.from);
  const until = Date.parse(bounds.until);
  const columns = useMemo(() => weekColumns(rows, weekRange.starts, weekRange.ends.map((end) => Math.min(end, until)), from)
    .map((column) => ({ ...column, available: Date.parse(column.until) > Math.max(from, Date.parse(column.from)) })),
  [from, rows, until, weekRange]);
  const total = columns.reduce((sum, column) => sum + column.group.length, 0);
  const peak = Math.max(0, ...columns.map(({ group }) => group.length));
  const peaks = columns.filter(({ group }) => group.length === peak);
  const tabKey = columns.some(({ from }) => from === active) ? active : columns[0].from;
  const title = peak && peaks.length === 1 ? `${formatDay(peaks[0].from)} was the busiest day for incidents` : 'Weekly incidents by outcome';
  const dayLabel = (index: number) => `${formatDay(columns[index].from)}${index === 6 && weekRange.partial ? ' (partial)' : ''}`;

  function inspect(index: number, anchor: HTMLButtonElement, pin = false) {
    const column = columns[index];
    const { group, counts, attempts, lead, urgentCount } = column;
    const model = formatChartTooltip({
      title: `${dayLabel(index)} · Athens`,
      subtitle: `${formatNumber(group.length)} ${pluralizeUnit(group.length, 'grouped incidents')} · ${formatNumber(attempts)} ${pluralizeUnit(attempts, 'attempts')}`,
      rows: outcomes.map((outcome) => ({
        label: outcomeNames[outcome], value: counts[outcome], unit: 'incidents', marker: 'square', outcome,
      })),
      context: urgentCount ? `${formatNumber(urgentCount)} high or critical` : undefined,
      hint: lead ? 'Enter or click to inspect' : undefined,
      actions: lead ? {
        inboxHref: activityLink(weekDayFilters(timelineParams, column)), inboxLabel: 'Open matching attempts',
        onFilter: () => onSelect(lead), filterLabel: 'Open top incident',
      } : undefined,
    });
    if (pin) {
      if (!model.actions) return;
      setHover(null);
      setPinned({ anchor, model, placement: 'top', returnFocusTo: anchor });
    } else setHover({ anchor, model, placement: 'top' });
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'Escape') { setHover(null); return; }
    const next = chartKeyIndex(event.key, index, 7);
    if (next === undefined) return;
    event.preventDefault();
    plot.current?.querySelector<HTMLButtonElement>(`[data-wt-day="${next}"]`)?.focus();
  }

  const countsTable = <table>
    <caption className="sr-only">Weekly incidents · {chartRangeLabel(bounds)}</caption>
    <thead><tr><th scope="col">Athens date</th><th scope="col">Grouped incidents</th><th scope="col">Attempts</th>
      {outcomes.map((outcome) => <th key={outcome} scope="col">{outcomeNames[outcome]}</th>)}
      <th scope="col">High or critical incidents</th>
    </tr></thead>
    <tbody>{columns.map((column, index) => <tr key={column.from}>
      <th scope="row">{dayLabel(index)}</th><td>{formatNumber(column.group.length)}</td><td>{formatNumber(column.attempts)}</td>
      {outcomes.map((outcome) => <td key={outcome}>{formatNumber(column.counts[outcome])}</td>)}
      <td>{formatNumber(column.urgentCount)}</td>
    </tr>)}</tbody>
  </table>;

  return <section className="s-timeline" aria-labelledby="week-timeline-heading">
    <header className="s-chart-head">
      <div><h2 id="week-timeline-heading">{title}</h2>
        <p>{chartRangeLabel(bounds)} · Sentinel events · {formatNumber(total)} {pluralizeUnit(total, 'grouped incidents')}</p></div>
      {!!total && <button className="s-text-button" type="button" aria-pressed={table} onClick={() => {
        setTable(!table); setPinned(null); setHover(null);
      }}>{table ? 'View chart' : 'View as table'}</button>}
    </header>
    {activity.isRefetchError && <ChartFreshness updatedAt={activity.dataUpdatedAt} retry={activity.refetch} />}
    {!total ? <p className="s-chart-empty">No data in this range</p> : table
      ? <div className="s-analysis-table" role="region" tabIndex={0} aria-label="Week activity data table">{countsTable}</div>
      : <>
        <div className="s-wt-columns" ref={plot} role="group" aria-label="Weekly incidents. Use arrow keys to inspect days.">
          {columns.map((column, index) => <button key={column.from} type="button" className="s-wt-day" data-wt-day={index}
            aria-current={column.group.some(({ key }) => key === selected) ? 'true' : undefined}
            aria-label={`${dayLabel(index)} · ${formatNumber(column.group.length)} ${pluralizeUnit(column.group.length, 'incidents')}`}
            tabIndex={column.from === tabKey ? 0 : -1}
            onPointerEnter={(event) => inspect(index, event.currentTarget)}
            onPointerLeave={(event) => { if (event.currentTarget !== document.activeElement) setHover(null); }}
            onFocus={(event) => { setActive(column.from); inspect(index, event.currentTarget); }}
            onBlur={() => setHover(null)} onClick={(event) => inspect(index, event.currentTarget, true)}
            onKeyDown={(event) => navigate(event, index)}>
            <span className="s-wt-track" aria-hidden="true">
              <BarStack axis="Y" className="s-wt-bar" share={column.height}>
                <span className="s-wt-count">{column.available ? formatNumber(column.group.length) : '—'}</span>
                {outcomes.map((outcome) => column.counts[outcome] > 0 && (
                  <i key={outcome} data-outcome={outcome} style={{ flexGrow: column.counts[outcome] }} />
                ))}
              </BarStack>
            </span>
            <span className="s-wt-label">{formatDay(column.from)}{index === 6 && weekRange.partial ? '*' : ''}</span>
            <span className="s-wt-sev">{column.urgentCount > 0 ? `${column.urgentCount} high+` : ''}</span>
          </button>)}
        </div>
        <div className="s-wt-outcomes" aria-label="Outcomes">
          {outcomes.map((outcome) => <span key={outcome}><i data-outcome={outcome} />{outcomeNames[outcome]}</span>)}
        </div>
        <div className="sr-only">{countsTable}</div>
      </>}
    <ChartFloatingTooltip hover={hover} pinned={pinned} onClosePinned={() => setPinned(null)} />
  </section>;
}
