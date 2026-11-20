import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatNumber, toIso, useNow } from '../lib/format';
import { useActivity } from './data';
import { dayText } from './dayGroups';
import { emptyOutcomes, eventRisk, type Incident } from './model';
import { pluralizeUnit } from './tooltipFormat';
import { chartKeyIndex, chartRange, chartRangeLabel, linearShare, weekDayFilters } from './weekly';
import { ChartFreshness } from './widgets/ChartFrame';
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

export type DayChip = {
  key: string; label: string; name: string; count: number; urgent: number; critical: number; high: number;
  busiest: boolean; today: boolean; empty: boolean; day: boolean;
};
type Column = ReturnType<typeof weekColumns>[number] & { critical: number; high: number };

/** The "All week" chip followed by one chip per day. The busiest day is marked only when it is unique. */
export function weekChips(columns: Column[], partial: boolean): DayChip[] {
  const total = columns.reduce((sum, column) => sum + column.group.length, 0);
  const peak = Math.max(0, ...columns.map(({ group }) => group.length));
  const peaks = columns.filter(({ group }) => group.length === peak);
  const make = (key: string, label: string, full: string, count: number, column?: Column, today = false): DayChip => {
    const urgent = column ? column.critical + column.high : 0;
    const busiest = !!column && peak > 0 && peaks.length === 1 && peaks[0] === column;
    return {
      key, label, count, urgent, busiest, today, day: !!column, empty: !!column && !count,
      critical: column?.critical ?? 0, high: column?.high ?? 0,
      name: [full + (today ? ' (today, partial)' : ''), `${formatNumber(count)} ${pluralizeUnit(count, 'incidents')}`,
        urgent ? `${formatNumber(urgent)} high or critical` : '', busiest ? 'busiest day' : ''].filter(Boolean).join(', '),
    };
  };
  return [make('all', 'All week', 'All week', total), ...columns.map((column, index) => {
    const ms = Date.parse(column.from);
    return make(column.from, dayText(ms, false), dayText(ms), column.group.length, column, partial && index === columns.length - 1);
  })];
}

export function DayChips({ chips, pressed, current, tabKey, onFocusChip, onChoose, onKeyDown }: {
  chips: DayChip[]; pressed: string; current?: string; tabKey: string;
  onFocusChip: (key: string) => void; onChoose: (chip: DayChip) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, index: number) => void;
}) {
  return <>{chips.map((chip, index) => <button key={chip.key} type="button" className="s-wt-chip" data-wt-chip={index}
    aria-pressed={pressed === chip.key} aria-label={chip.name} title={chip.name}
    aria-current={current === chip.key ? 'true' : undefined}
    aria-disabled={chip.empty ? 'true' : undefined} data-empty={chip.empty ? '' : undefined}
    tabIndex={chip.key === tabKey ? 0 : -1} onFocus={() => onFocusChip(chip.key)}
    onKeyDown={(event) => onKeyDown(event, index)} onClick={() => onChoose(chip)}>
    <span className="s-wt-name">{chip.label}{chip.today && <small> today</small>}</span>
    <span className="s-wt-n">{formatNumber(chip.count)}</span>
    {chip.critical > 0 && <i className="s-wt-mark" data-sev="critical" aria-hidden="true" />}
    {chip.high > 0 && <i className="s-wt-mark" data-sev="high" aria-hidden="true" />}
    {chip.busiest && <small className="s-wt-busiest">busiest</small>}
  </button>)}</>;
}

/** Day chips for the Inbox "Week activity" view: weekday, date and incident count, no plot. */
const dropKeys = ['from', 'until', 'weekday', 'hour', 'eventType', 'id', 'event', 'exact'];

export default function WeekTimeline({ rows, selected, week, onSelect }: {
  rows: Incident[]; selected?: string; week: string; onSelect: (incident: Incident) => void;
}) {
  const [params, setParams] = useSearchParams();
  const activity = useActivity(false);
  const now = useNow(30_000);
  const strip = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<string>('all');
  const [active, setActive] = useState<string>();
  const observedAt = activity.isRefetchError ? activity.dataUpdatedAt : Math.max(now, activity.dataUpdatedAt);
  const weekRange = useMemo(() => chartRange(7, observedAt, Date.parse(week)), [observedAt, week]);
  const bounds = weekDayFilters(params, weekRange);
  const from = Date.parse(bounds.from);
  const until = Date.parse(bounds.until);
  const columns = useMemo(() => weekColumns(rows, weekRange.starts, weekRange.ends.map((end) => Math.min(end, until)), from)
    .map((column) => {
      const severities = column.group.map(({ lead }) => lead.event.severity);
      return {
        ...column, critical: severities.filter((value) => value === 'critical').length,
        high: severities.filter((value) => value === 'high').length,
      };
    }), [from, rows, until, weekRange]);
  const total = columns.reduce((sum, column) => sum + column.group.length, 0);
  const chips = weekChips(columns, weekRange.partial);
  const tabKey = chips.some(({ key }) => key === active) ? active! : 'all';
  const current = columns.find((column) => column.group.some((incident) => incident.key === selected))?.from;

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = chartKeyIndex(event.key, index, chips.length);
    if (next === undefined) return;
    event.preventDefault();
    strip.current?.querySelector<HTMLButtonElement>(`[data-wt-chip="${next}"]`)?.focus();
  }

  function chooseAll() {
    setPicked('all');
    const next = new URLSearchParams(params);
    if (dropKeys.some((key) => next.has(key))) {
      for (const key of dropKeys) next.delete(key);
      setParams(next, { replace: true });
    }
  }

  return <section className="s-timeline" aria-labelledby="week-timeline-heading">
    <header className="s-chart-head">
      <div><h2 id="week-timeline-heading">Week by day</h2>
        <p>{chartRangeLabel(bounds)} · Sentinel events · {formatNumber(total)} {pluralizeUnit(total, 'grouped incidents')}</p></div>
    </header>
    {activity.isRefetchError && <ChartFreshness updatedAt={activity.dataUpdatedAt} retry={activity.refetch} />}
    {!total ? <p className="s-chart-empty">No data in this range</p>
      : <div className="s-wt-chips" ref={strip} role="group" aria-label="Filter by day. Use arrow keys to move between days.">
        <DayChips chips={chips} pressed={picked} current={current} tabKey={tabKey} onFocusChip={setActive} onKeyDown={navigate}
          onChoose={(chip) => {
            if (!chip.day) { chooseAll(); return; }
            const lead = columns.find((column) => column.from === chip.key)?.lead;
            if (!lead) return;
            setPicked(chip.key);
            onSelect(lead);
          }} />
      </div>}
  </section>;
}
