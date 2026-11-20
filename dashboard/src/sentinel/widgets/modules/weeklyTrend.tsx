import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { StoredEvent } from '../../../api/schema';
import { athensStartOfDay, athensStartOfWeek, formatDay, formatNumber, toIso } from '../../../lib/format';
import { useActivity, useProgress } from '../../data';
import { isSensitive, outcomeNames, outcomes } from '../../model';
import { Tooltip } from '../../Tooltip';
import { activityLink } from '../../weekly';
import { WidgetSettingsButton } from '../chrome';
import { WidgetState } from '../states';
import { defineWidget } from '../types';
import './homeWidgets.css';

export type Week = { start: number; end: number; counts: number[]; total: number; current: boolean };

/**
 * Sensitive attempts per Athens week (Monday start), oldest first, ending with the current (partial) week.
 * Only weeks that lie fully inside the loaded history (30 days) are returned, so a missing week is never drawn as zero.
 */
export function weeklyTotals(events: StoredEvent[], now = Date.now(), maxWeeks = 9, historyDays = 30, loadedFrom = 0): Week[] {
  const firstLoaded = athensStartOfDay(now, -(historyDays - 1));
  const thisWeek = athensStartOfWeek(now);
  const starts: number[] = [];
  for (let index = 0; index < maxWeeks; index++) {
    const start = athensStartOfDay(thisWeek, -7 * index);
    if (index > 0 && (start < firstLoaded || start < loadedFrom)) break;
    starts.unshift(start);
  }
  const weeks: Week[] = starts.map((start) => ({ start, end: athensStartOfDay(start, 7), counts: [0, 0, 0, 0], total: 0, current: start === thisWeek }));
  for (const event of events) {
    if (!isSensitive(event)) continue;
    const time = Date.parse(event.occurred_at);
    const week = weeks.find((candidate) => time >= candidate.start && time < candidate.end);
    if (!week) continue;
    week.counts[outcomes.indexOf(event.action_taken)]++;
    week.total++;
  }
  return weeks;
}

/** This week so far against the same stretch of the previous week, never a partial week against a full one. */
export function weekDelta(events: StoredEvent[], now = Date.now(), loadedFrom = 0) {
  const thisWeek = athensStartOfWeek(now);
  const lastWeek = athensStartOfDay(thisWeek, -7);
  const elapsed = now - thisWeek;
  // Last week is only comparable when the loaded history reaches back to its start.
  const known = lastWeek >= loadedFrom;
  let current = 0;
  let previous = 0;
  for (const event of events) {
    if (!isSensitive(event)) continue;
    const time = Date.parse(event.occurred_at);
    if (time >= thisWeek && time <= now) current++;
    else if (time >= lastWeek && time < lastWeek + elapsed) previous++;
  }
  return { current, previous, diff: current - previous, known };
}

export const trendHeadline = (current: number, diff: number | null) =>
  `${formatNumber(current)} this week${diff === null ? '' : ` · ${diff >= 0 ? '+' : '−'}${formatNumber(Math.abs(diff))} vs last week`}`;

export default defineWidget({
  type: 'weekly-trend', title: 'Weekly trend', order: 4, category: 'Sensitive data', icon: 'insights',
  description: 'Sensitive attempts per week as a line, with this week so far dashed and compared with the same point last week.',
  sizes: { min: { w: 4, h: 4 }, default: { w: 4, h: 7 }, max: { w: 8, h: 8 } },
  settings: [],
  useData: () => ({ activity: useActivity(), progress: useProgress('activity') }),
  render: ({ activity, progress }, { height }) => {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- render runs as a component body
    const box = useRef<HTMLDivElement>(null);
    // eslint-disable-next-line react-hooks/rules-of-hooks -- render runs as a component body
    const [width, setWidth] = useState(0);
    // eslint-disable-next-line react-hooks/rules-of-hooks -- render runs as a component body
    useEffect(() => {
      const node = box.current;
      if (!node) return;
      const measure = () => setWidth(Math.round(node.getBoundingClientRect().width));
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      return () => observer.disconnect();
    }, [activity.data]);
    // eslint-disable-next-line react-hooks/rules-of-hooks -- render runs as a component body
    const model = useMemo(() => {
      const now = Date.now();
      // While older pages are still loading, only weeks fully covered by loaded data are drawn or compared.
      const loadedFrom = progress && !progress.complete && progress.oldest ? Date.parse(progress.oldest) : 0;
      const weeks = weeklyTotals(activity.data ?? [], now, 9, 30, loadedFrom);
      const delta = weekDelta(activity.data ?? [], now, loadedFrom);
      return { weeks, delta, hasLast: delta.known };
    }, [activity.data, progress]);
    const { weeks, delta, hasLast } = model;
    const max = Math.max(1, ...weeks.map((week) => week.total));
    const W = Math.max(160, width || 300);
    const H = Math.max(110, Math.min((height || 220) - 90, 260));
    const pad = { l: 8, r: 44, t: 18, b: 22 };
    const x = (index: number) => weeks.length === 1 ? W / 2 : pad.l + index * (W - pad.l - pad.r) / (weeks.length - 1);
    const y = (value: number) => pad.t + (1 - value / max) * (H - pad.t - pad.b);
    const point = (index: number) => `${x(index).toFixed(1)} ${y(weeks[index].total).toFixed(1)}`;
    // A new key restarts the draw-in whenever the plotted values change (not on every refetch of equal data).
    const redraw = weeks.map((week) => week.total).join(',');
    const done = weeks.slice(0, -1).map((_, index) => point(index));
    const solid = done.length > 1 ? `M${done.join(' L')}` : '';
    const dashed = weeks.length > 1 ? `M${point(weeks.length - 2)} L${point(weeks.length - 1)}` : '';
    const area = done.length > 1 ? `${solid} L${x(weeks.length - 2).toFixed(1)} ${H - pad.b} L${x(0).toFixed(1)} ${H - pad.b} Z` : '';
    return <section className="s-xwidget s-trend">
      <header className="s-xwidget-head">
        <div className="s-xwidget-title"><div>
          <h2>{trendHeadline(delta.current, hasLast ? delta.diff : null)}</h2>
          <p>Sensitive attempts per week · Athens · all sensors</p>
        </div></div>
        <div className="s-xwidget-actions"><WidgetSettingsButton /></div>
      </header>
      <WidgetState sources={[activity]} empty={!weeks.some((week) => week.total) && 'No sensitive attempts in the loaded weeks'} error="Weekly trend unavailable">
        <div className="s-trend-plot" ref={box} style={{ height: H }}>
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Sensitive attempts per week">
            <line className="s-trend-grid" x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} />
            <line className="s-trend-grid" x1={pad.l} x2={W - pad.r} y1={y(max)} y2={y(max)} />
            {area && <path key={`a${redraw}`} className="s-trend-area" d={area} />}
            {solid && <path key={`s${redraw}`} className="s-trend-line s-draw" d={solid} pathLength={1} />}
            {dashed && <path className="s-trend-line s-trend-dash" d={dashed} />}
            {weeks.map((week, index) => <circle key={week.start} className={week.current ? 's-trend-dot is-current' : 's-trend-dot'} cx={x(index)} cy={y(week.total)} r={week.current ? 4 : 3} />)}
            {weeks.map((week, index) => <text key={week.start} className="s-trend-label" x={x(index)} y={y(week.total) - 8} textAnchor="middle">
              {formatNumber(week.total)}{week.current ? ' so far' : ''}</text>)}
            {weeks.map((week, index) => (index === 0 || index === weeks.length - 1) && <text key={`d${week.start}`} className="s-trend-axis" x={x(index)} y={H - 6}
              textAnchor={index === 0 ? 'start' : 'end'}>{formatDay(toIso(week.start + 3_600_000))}</text>)}
          </svg>
          {weeks.map((week, index) => {
            const text = `Week of ${formatDay(toIso(week.start + 3_600_000))}${week.current ? ' (so far)' : ''}: ${formatNumber(week.total)} · ${outcomes.map((outcome, slot) => `${outcomeNames[outcome]} ${week.counts[slot]}`).join(' · ')}`;
            return <Tooltip key={week.start} content={text}>
              <Link className="s-trend-hit" aria-label={`${text}. Open in Inbox`} style={{ left: x(index) - 14, top: y(week.total) - 14 }}
                to={activityLink({ scope: 'sensitive', from: toIso(week.start), until: toIso(Math.min(week.end, Date.now() + 60_000)) })} />
            </Tooltip>;
          })}
        </div>
      </WidgetState>
    </section>;
  },
});
