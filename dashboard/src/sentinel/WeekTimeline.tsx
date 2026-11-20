import { useMemo, useRef, useState } from 'react';
import type { ActionTaken, Severity } from '../api/schema';
import { athensStartOfDay, formatDay, formatDayLong, formatNumber, toIso } from '../lib/format';
import { emptyOutcomes, incidentTitle, outcomeNames, outcomes, type Incident } from './model';
import { OutcomeLegend } from './presentation';
import { ChartFloatingTooltip, type ChartTooltipTarget } from './Tooltip';
import { formatChartTooltip, pluralizeUnit, type ChartTooltipModel } from './tooltipFormat';
import './weekTimeline.css';

const severityRank: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1 };

type DayColumn = {
  dayStart: number;
  dayIso: string;
  shortLabel: string;
  longLabel: string;
  incidents: Incident[];
  counts: Record<ActionTaken, number>;
  urgentCount: number;
  attempts: number;
  lead: Incident | null;
  heightPct: number;
  model: ChartTooltipModel;
};

export default function WeekTimeline({ rows, selected, week, onSelect }: {
  rows: Incident[]; selected?: string; week: string; onSelect: (incident: Incident) => void;
}) {
  const plot = useRef<HTMLDivElement>(null);
  const [hoverTip, setHoverTip] = useState<ChartTooltipTarget | null>(null);
  const days = useMemo(() => Array.from({ length: 8 }, (_, index) => athensStartOfDay(Date.parse(week), index)), [week]);

  const columns = useMemo<DayColumn[]>(() => {
    const grouped: Incident[][] = Array.from({ length: 7 }, () => []);
    for (const incident of rows) {
      if (incident.last < week) continue;
      const when = Date.parse(incident.last);
      const day = Math.max(0, Math.min(6, days.filter((start) => when >= start).length - 1));
      grouped[day].push(incident);
    }

    const maxIncidents = Math.max(1, ...grouped.map((list) => list.length));

    return grouped.map((list, index) => {
      const sorted = [...list].sort((a, b) =>
        severityRank[b.lead.event.severity] - severityRank[a.lead.event.severity]
        || b.entries.length - a.entries.length
        || b.last.localeCompare(a.last),
      );
      const counts = emptyOutcomes();
      let urgentCount = 0;
      let attempts = 0;
      for (const inc of sorted) {
        counts[inc.lead.event.action_taken]++;
        if (inc.lead.event.severity === 'critical' || inc.lead.event.severity === 'high') urgentCount++;
        attempts += inc.entries.length;
      }
      const dayStart = days[index];
      const dayIso = toIso(dayStart);
      const shortLabel = index === 6 ? 'Today' : formatDay(dayIso);
      const longLabel = index === 6 ? 'Today (Athens)' : `${formatDayLong(dayIso)}, Athens`;
      const lead = sorted[0] ?? null;
      const heightPct = list.length > 0 ? Math.max(14, Math.round(Math.sqrt(list.length / maxIncidents) * 100)) : 0;

      const tooltipRows = outcomes
        .filter((outcome) => counts[outcome] > 0)
        .map((outcome) => ({
          label: outcomeNames[outcome],
          value: counts[outcome],
          unit: 'incidents',
          marker: 'square' as const,
          outcome,
        }));

      const model = formatChartTooltip({
        title: longLabel,
        subtitle: list.length
          ? `${formatNumber(list.length)} ${pluralizeUnit(list.length, 'incidents')} · ${formatNumber(attempts)} ${pluralizeUnit(attempts, 'attempts')}`
          : 'No matching incidents',
        rows: tooltipRows,
        context: lead ? `Top: ${incidentTitle(lead)}` : undefined,
        hint: lead ? 'Click to open top incident' : undefined,
      });

      return { dayStart, dayIso, shortLabel, longLabel, incidents: sorted, counts, urgentCount, attempts, lead, heightPct, model };
    });
  }, [rows, week, days]);

  const totalWeek = columns.reduce((sum, col) => sum + col.incidents.length, 0);
  const firstInteractive = columns.findIndex((col) => col.lead !== null);
  const selectedDay = columns.findIndex((col) => col.incidents.some((inc) => inc.key === selected));

  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'Escape') {
      setHoverTip(null);
      return;
    }
    const dir = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!dir) return;
    event.preventDefault();
    for (let step = 1; step <= 7; step++) {
      const next = index + dir * step;
      if (next < 0 || next > 6) break;
      if (columns[next].lead) {
        plot.current?.querySelector<HTMLButtonElement>(`[data-wt-day="${next}"]`)?.focus();
        break;
      }
    }
  }

  return (
    <section className="s-timeline" aria-labelledby="week-timeline-heading">
      <header className="s-chart-head">
        <div>
          <h2 id="week-timeline-heading">Weekly activity by outcome</h2>
          <p>
            Last 7 Athens days · {formatNumber(totalWeek)} {pluralizeUnit(totalWeek, 'incidents')} · Click any day to inspect its top incident
          </p>
        </div>
        <OutcomeLegend />
      </header>

      {totalWeek === 0 ? (
        <p className="s-chart-empty">No matching incidents in the last 7 Athens days.</p>
      ) : (
        <div
          className="s-wt-columns"
          ref={plot}
          role="group"
          aria-label="Weekly incidents by day. Use arrow keys to move between days."
          onPointerLeave={() => setHoverTip(null)}
        >
          {columns.map((col, index) => {
            const isSelected = index === selectedDay;
            const tabIndex = selectedDay >= 0 ? (isSelected ? 0 : -1) : index === firstInteractive ? 0 : -1;
            return (
              <button
                key={col.dayIso}
                type="button"
                className="s-wt-day"
                data-wt-day={index}
                disabled={!col.lead}
                aria-current={isSelected ? 'true' : undefined}
                aria-label={`${col.longLabel}: ${col.incidents.length} ${pluralizeUnit(col.incidents.length, 'incidents')}${col.urgentCount ? `, ${col.urgentCount} high or critical` : ''}`}
                tabIndex={col.lead ? tabIndex : -1}
                onPointerEnter={(event) => setHoverTip({ anchor: event.currentTarget, model: col.model, placement: 'top' })}
                onPointerLeave={(event) => { if (event.currentTarget !== document.activeElement) setHoverTip(null); }}
                onFocus={(event) => setHoverTip({ anchor: event.currentTarget, model: col.model, placement: 'top' })}
                onBlur={() => setHoverTip(null)}
                onClick={() => { if (col.lead) onSelect(col.lead); }}
                onKeyDown={(event) => handleKeyDown(event, index)}
              >
                <span className="s-wt-track">
                  <span className="s-wt-count">{formatNumber(col.incidents.length)}</span>
                  {col.incidents.length > 0 && (
                    <span className="s-wt-bar" style={{ height: `${col.heightPct}%` }} aria-hidden="true">
                      {outcomes.map((outcome) => col.counts[outcome] > 0 && (
                        <i key={outcome} data-outcome={outcome} style={{ flexGrow: col.counts[outcome] }} />
                      ))}
                    </span>
                  )}
                </span>
                <span className="s-wt-label">{col.shortLabel}</span>
                {col.urgentCount > 0
                  ? <span className="s-wt-sev is-urgent">{col.urgentCount} high+</span>
                  : <span className="s-wt-sev-empty" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}

      <ChartFloatingTooltip hover={hoverTip} pinned={null} onClosePinned={() => {}} />
    </section>
  );
}
