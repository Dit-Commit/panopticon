import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { formatCompact, formatNumber, formatTime } from '../../lib/format';
import { Icon } from '../icons';
import { Metric } from '../Metric';
import { allowsMotion } from '../motion';
import { LoadError } from '../presentation';
import { ChartFloatingTooltip, Tooltip, type ChartTooltipTarget } from '../Tooltip';
import { formatChartTooltip, formatHourWindow, type ChartTooltipModel } from '../tooltipFormat';
import { activityLink } from '../weekly';
import { aggregateChart, sum, weekdays, type AnalyticId, type ChartData, type ChartOptions, type ChartRow, type Source } from './analyticsData';
import { BarStack, ChartHeader } from './ChartFrame';
import type { Size } from './types';
import './analytics.css';

type Filters = Record<string, string>;

/** Sqrt binning so a single traffic-generator peak hour doesn't flatten the rest of the week into bucket 1. */
export function heatColor(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  if (max <= 4) return Math.min(4, Math.ceil((value / max) * 4));
  return Math.max(1, Math.min(4, Math.ceil(Math.sqrt(value / max) * 4)));
}

function heatLegendRanges(max: number): { level: number; text: string }[] {
  if (max <= 4) {
    return Array.from({ length: max + 1 }, (_, value) => ({
      level: heatColor(value, max),
      text: formatNumber(value),
    }));
  }
  const ranges: { level: number; text: string }[] = [{ level: 0, text: '0' }];
  let prev = 0;
  for (let level = 1; level <= 4; level++) {
    const high = level === 4 ? max : Math.max(prev + 1, Math.floor(((level / 4) ** 2) * max));
    const low = prev + 1;
    if (low <= high) {
      ranges.push({ level, text: low === high ? formatNumber(low) : `${formatNumber(low)}–${formatNumber(high)}` });
      prev = high;
    }
  }
  return ranges;
}

const trendUnit = (data: ChartData) => data.form === 'timeline' ? 'new tools' : data.unit.startsWith('people ') ? 'people' : data.unit;
const totalOf = (row: ChartRow) => sum(row.values);

function niceCeiling(value: number): number {
  if (value <= 1) return 1;
  if (value <= 5) return Math.ceil(value);
  const mag = 10 ** Math.floor(Math.log10(value));
  const scaled = value / mag;
  const nice = scaled <= 1.2 ? 1.2 : scaled <= 1.5 ? 1.5 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 3 ? 3 : scaled <= 4 ? 4 : scaled <= 5 ? 5 : scaled <= 6 ? 6 : scaled <= 8 ? 8 : 10;
  return Math.ceil(nice * mag);
}

/** Computes a truthful two-zone broken y-scale for daily columns when one flood day dwarfs the rest of the period. */
function columnScale(totals: number[]) {
  const max = Math.max(1, ...totals);
  const nonZero = totals.filter((v) => v > 0).sort((a, b) => b - a);
  const second = nonZero[1] ?? 0;
  const broken = second > 0 && max > second * 6 && max >= 50;
  if (!broken) {
    const ceiling = niceCeiling(max);
    const ticks = ceiling > 3 && ceiling % 2 === 0
      ? [{ value: ceiling, pct: 100 }, { value: ceiling / 2, pct: 50 }, { value: 0, pct: 0 }]
      : [{ value: ceiling, pct: 100 }, { value: 0, pct: 0 }];
    return {
      broken: false,
      ceiling,
      regularCeiling: ceiling,
      ticks,
      heightPct: (value: number) => (value <= 0 ? 0 : Math.max(3, (value / ceiling) * 100)),
      isOverflow: () => false,
    };
  }
  const regularCeiling = niceCeiling(Math.max(second * 1.25, 10));
  const ceiling = niceCeiling(max);
  // Lower 62% is strictly linear [0..regularCeiling]; 62..72% is the break band; 72..100% is linear [regularCeiling..ceiling].
  const heightPct = (value: number) => {
    if (value <= 0) return 0;
    if (value <= regularCeiling) return Math.max(3, (value / regularCeiling) * 62);
    const frac = Math.min(1, (value - regularCeiling) / Math.max(1, ceiling - regularCeiling));
    return 74 + frac * 26;
  };
  return {
    broken: true,
    ceiling,
    regularCeiling,
    ticks: [
      { value: ceiling, pct: 100 },
      { value: regularCeiling, pct: 62 },
      { value: Math.round(regularCeiling / 2), pct: 31 },
      { value: 0, pct: 0 },
    ],
    heightPct,
    isOverflow: (value: number) => value > regularCeiling,
  };
}

function Trend({ values, max = Math.max(1, ...values), endpoint = false, activeIndex }: {
  values: number[]; max?: number; endpoint?: boolean; activeIndex?: number;
}) {
  const height = 44;
  const width = 600;
  const x = (index: number) => 6 + index * (width - 12) / Math.max(values.length - 1, 1);
  const y = (value: number) => height - 5 - (value / Math.max(1, max)) * (height - 10);
  const path = values.map((value, index) => {
    if (!index) return `M${x(0)} ${y(value)}`;
    const mid = (x(index) + x(index - 1)) / 2;
    return `C${mid} ${y(values[index - 1])} ${mid} ${y(value)} ${x(index)} ${y(value)}`;
  }).join(' ');
  const end = x(values.length - 1);
  return <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
    <path className="s-spark-area" d={`${path} L${end} ${height} L${x(0)} ${height} Z`} />
    <path className="s-series-line" d={path} />
    {endpoint && values.some(Boolean) && <circle cx={end - 3} cy={y(values.at(-1)!)} r="4" />}
    {activeIndex !== undefined && values[activeIndex] !== undefined && (
      <circle className="s-spark-active" cx={x(activeIndex)} cy={y(values[activeIndex])} r="5" />
    )}
  </svg>;
}

function DataTable({ data, title, size }: { data: ChartData; title: string; size: Size }) {
  return <div className="s-analysis-table" tabIndex={0} role="region" aria-label={`${title} data table`}>
    <table>
      <caption className="sr-only">{data.metric}</caption>
      <thead><tr><th scope="col">{data.form === 'heat' ? 'Weekday' : data.form === 'columns' ? 'Athens day' : 'Name'}</th>
        {data.series.map(({ label }) => <th scope="col" key={label}>{label}</th>)}
        {data.series.length > 1 && <th scope="col">Total</th>}
      </tr></thead>
      <tbody>{data.rows.map((row) => <tr key={row.label}>
        <th scope="row">{row.label}{data.form !== 'timeline' && row.note && <small> · {row.note}</small>}</th>
        {data.form === 'timeline' ? <td>{row.note}</td> : row.values.map((value, index) => <td key={index}>{formatNumber(value)}</td>)}
        {data.series.length > 1 && <td>{formatNumber(totalOf(row))}</td>}
      </tr>)}</tbody>
    </table>
    {size === 'S' && data.form !== 'columns' && <table className="s-daily-table">
      <caption>Daily trend</caption>
      <thead><tr><th scope="col">Athens day</th><th scope="col">{trendUnit(data)}</th></tr></thead>
      <tbody>{data.dates.map((date, index) => <tr key={date}><th scope="row">{date}</th><td>{formatNumber(data.trend[index])}</td></tr>)}</tbody>
    </table>}
  </div>;
}

function Domain({ data, full, broken }: { data: ChartData; full: boolean; broken?: boolean }) {
  if (data.form === 'heat') {
    const max = Math.max(1, ...data.rows.flatMap((row) => row.values));
    const ranges = heatLegendRanges(max);
    return <div className="s-analysis-legend s-heat-legend" aria-label="Heat scale (square-root buckets)">
      <span>Attempts</span>
      {ranges.map(({ level, text }) => (
        <span key={level}><i data-level={level} />{text}</span>
      ))}
    </div>;
  }
  if (data.series[0]?.outcome) return <div className="s-outcome-key s-analysis-legend" aria-label="Outcomes">
    {['Stopped', 'Continued'].map((name, group) => <div key={name}><strong>{name}</strong>
      <ul className="s-outcome-legend" aria-label={name}>{data.series.slice(group * 2, group * 2 + 2).map(({ label, outcome }) =>
        <li key={label} data-outcome={outcome}><span />{label}</li>)}</ul>
    </div>)}
    {broken && <span className="s-broken-pill">Broken axis for flood burst</span>}
  </div>;
  if (full && (data.form === 'multiples' || data.form === 'timeline')) return <div className="s-analysis-legend is-dates">
    <span>{data.dates[0]}</span>
    <span>{data.form === 'multiples' ? 'Each row scaled to its own peak · right bar shows total share' : 'First seen · Athens'}</span>
    <span>{data.dates.at(-1)}</span>
  </div>;
  return null;
}

function visualAnchor(node: HTMLElement): HTMLElement {
  const stack = node.querySelector<HTMLElement>('.s-column-stack, .s-analysis-bar-stack, .s-discovery-track i');
  if (stack) {
    const rect = stack.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return stack;
  }
  return node;
}

function Plot({ data, size, id, inbox, top }: { data: ChartData; size: Size; id: AnalyticId; inbox: (filters?: Filters) => string; top?: number }) {
  const [active, setActive] = useState(0);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [hoverTip, setHoverTip] = useState<ChartTooltipTarget | null>(null);
  const [pinnedTip, setPinnedTip] = useState<ChartTooltipTarget | null>(null);
  const [pinnedIndex, setPinnedIndex] = useState<number | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  const openTimer = useRef(0);
  const closeTimer = useRef(0);
  const [enter] = useState(() => {
    try { return !sessionStorage.getItem(`sentinel.chart.${id}`); } catch { return false; }
  });
  const full = size === 'L' || size === 'XL';
  const inspecting = hoverIndex !== null || pinnedIndex !== null;
  const activeMarkIndex = pinnedIndex ?? hoverIndex;
  const dayScope = (index: number) => ({ from: data.dayStarts[index], until: data.dayStarts[index + 1] });
  const rangeLabel = data.dates.length <= 7 ? 'this week' : `in ${data.dates.length} days`;

  useLayoutEffect(() => {
    if (!enter || !plot.current) return;
    try { sessionStorage.setItem(`sentinel.chart.${id}`, '1'); } catch { /* Storage is optional. */ }
    if (!allowsMotion()) return;
    const node = plot.current;
    node.dataset.enter = '';
    const timer = window.setTimeout(() => { delete node.dataset.enter; }, 500);
    return () => { window.clearTimeout(timer); delete node.dataset.enter; };
  }, [enter, id]);

  useEffect(() => () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  }, []);

  function showHover(node: HTMLElement, model: ChartTooltipModel, index: number, immediate = false) {
    window.clearTimeout(closeTimer.current);
    window.clearTimeout(openTimer.current);
    const anchor = visualAnchor(node);
    const apply = () => {
      setHoverIndex(index);
      setHoverTip({ anchor, model, placement: 'top' });
    };
    // Instant when moving between marks of the same chart or on keyboard focus; ~80ms on fresh hover.
    if (immediate || hoverTip !== null) apply();
    else openTimer.current = window.setTimeout(apply, 80);
  }

  function hideHoverSoon() {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      setHoverIndex(null);
      setHoverTip(null);
    }, 60);
  }

  function pinMark(node: HTMLElement, model: ChartTooltipModel, index: number) {
    if (model.zero || !model.actions) return;
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    const anchor = visualAnchor(node);
    setHoverIndex(null);
    setHoverTip(null);
    setPinnedIndex(index);
    setPinnedTip({ anchor, model, placement: 'top', returnFocusTo: node });
  }

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      setHoverIndex(null);
      setHoverTip(null);
      setPinnedIndex(null);
      setPinnedTip(null);
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const marks = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-mark]'));
    const index = marks.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    const verticalStep = size !== 'S' && data.form === 'heat' ? 24 : size !== 'S' && data.form === 'multiples' ? data.dates.length : 1;
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -verticalStep, ArrowDown: verticalStep };
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? marks.length - 1 : Math.max(0, Math.min(marks.length - 1, index + offsets[event.key]));
    marks[next].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    marks[next].focus({ preventScroll: true });
  }

  const displayRows = data.rows.slice(0, data.form === 'heat' || data.form === 'columns' ? data.rows.length : top ?? (size === 'XL' ? 8 : full ? 5 : 4));
  const marksCount = size === 'S' ? data.trend.length : data.form === 'heat' ? 168 : data.form === 'multiples'
    ? displayRows.length * data.dates.length : displayRows.length;

  const mark = (index: number, model: ChartTooltipModel, className: string, children?: ReactNode, level?: number) => {
    const ariaSummary = [
      model.title,
      model.total ? `${model.total.formattedValue} ${model.total.unit}` : model.rows.map((r) => `${r.label ? `${r.label} ` : ''}${r.formattedValue ?? r.value}${r.unit ? ` ${r.unit}` : ''}`).join(', '),
      model.context,
    ].filter(Boolean).join(' · ');
    return (
      <button
        key={index}
        className={className}
        type="button"
        data-mark
        data-level={level}
        data-highlight={activeMarkIndex === index || undefined}
        tabIndex={(active < marksCount ? active : 0) === index ? 0 : -1}
        aria-label={ariaSummary}
        onPointerEnter={(event) => showHover(event.currentTarget, model, index, false)}
        onPointerLeave={(event) => { if (event.currentTarget !== document.activeElement) hideHoverSoon(); }}
        onFocus={(event) => { setActive(index); showHover(event.currentTarget, model, index, true); }}
        onBlur={hideHoverSoon}
        onClick={(event) => pinMark(event.currentTarget, model, index)}
      >
        {children}
      </button>
    );
  };

  let chart: ReactNode;
  let brokenColumns = false;

  if (size === 'S') {
    const peak = Math.max(0, ...data.trend);
    chart = <div className="s-analysis-mini">
      <div><strong><Metric name={id} value={data.total} /></strong><span>{data.total === 1 && data.unit === 'sensitive attempts' ? 'sensitive attempt' : data.unit}</span></div>
      <div className="s-analysis-spark">
        <Trend values={data.trend} activeIndex={activeMarkIndex !== null ? activeMarkIndex : undefined} />
        <div className="s-spark-hits">{data.trend.map((value, index) => {
          const filters = { ...data.trendFilters, ...dayScope(index) };
          const pct = data.total > 0 ? Math.round((value / data.total) * 100) : 0;
          const context = value === 0
            ? 'No activity on this day'
            : value === peak && peak > 0
              ? `Busiest day ${rangeLabel} (${pct}%)`
              : `${formatNumber(value)} of ${formatNumber(data.total)} ${rangeLabel} (${pct}%)`;
          const model = formatChartTooltip({
            title: `${data.dates[index]}, Athens`,
            rows: [{ label: '', value, unit: trendUnit(data), marker: 'line' }],
            context,
            hint: value > 0 ? 'Click to inspect' : undefined,
            actions: value > 0 ? { inboxHref: inbox(filters), filterHref: inbox(filters), filterLabel: 'Filter to day' } : undefined,
          });
          return mark(index, model, 's-spark-hit');
        })}</div>
      </div>
    </div>;
  } else if (!data.total) {
    chart = <div className="s-analysis-empty s-chart-zero"><span className="s-tile-icon"><Icon name="activity" /></span><span>{data.empty}</span></div>;
  } else if (data.form === 'heat') {
    const allCells = data.rows.flatMap((row) => row.values);
    const max = Math.max(1, ...allCells);
    const uniquePeak = full && allCells.filter((value) => value === max).length === 1;
    chart = <div className="s-heat-grid">
      <div className="s-heat-axis" aria-hidden="true"><span />{data.series.map(({ label }, i) =>
        <span key={label} data-hour={i}>{label.slice(0, 2)}</span>)}</div>
      {displayRows.map((row, rowIndex) => <div className="s-heat-row" key={row.label} style={{ '--heat-order': rowIndex } as CSSProperties}>
        <span aria-hidden="true">{weekdays[rowIndex]}</span>
        {row.values.map((value, hour) => {
          const level = heatColor(value, max);
          const filters = { weekday: String(rowIndex), hour: String(hour) };
          const pct = data.total > 0 ? Math.round((value / data.total) * 100) : 0;
          const context = value === 0
            ? 'No activity in this hour'
            : value === max
              ? `Busiest hour ${rangeLabel}`
              : `${formatNumber(value)} of ${formatNumber(data.total)} ${data.unit} ${rangeLabel}${pct > 0 ? ` (${pct}%)` : ''}`;
          const model = formatChartTooltip({
            title: formatHourWindow(row.label, hour),
            rows: [{
              label: '',
              value,
              unit: data.unit,
              marker: 'square',
              color: level > 0 ? `var(--s-heat-${level})` : 'var(--surface-2)',
            }],
            context,
            hint: value > 0 ? 'Click to inspect' : undefined,
            actions: value > 0 ? { inboxHref: inbox(filters), filterHref: inbox(filters), filterLabel: 'Filter to hour' } : undefined,
          });
          return mark(
            rowIndex * 24 + hour,
            model,
            's-heat-cell',
            uniquePeak && value === max ? <i className="s-heat-peak" aria-hidden="true" /> : undefined,
            level,
          );
        })}
      </div>)}
    </div>;
  } else if (data.form === 'columns') {
    const totals = data.rows.map(totalOf);
    const max = Math.max(1, ...totals);
    const scale = columnScale(totals);
    brokenColumns = scale.broken;
    const uniquePeak = full && totals.filter((v) => v === max).length === 1;
    chart = <div className="s-analysis-columns" data-long={data.rows.length > 7 || undefined} data-broken={scale.broken || undefined}>
      <div aria-hidden="true" className="s-column-rules">
        {scale.ticks.map((tick) => (
          <div key={`${tick.value}-${tick.pct}`} style={{ bottom: `${tick.pct}%` }}>
            <span>{formatCompact(tick.value)}</span><i />
          </div>
        ))}
        {scale.broken && <div className="s-axis-break-band" style={{ bottom: '68%' }}><span aria-hidden="true">//</span><i /></div>}
      </div>
      <div className="s-column-marks">{data.rows.map((row, index) => {
        const total = totals[index];
        const height = scale.heightPct(total);
        const overflow = scale.isOverflow(total);
        const stopped = (row.values[0] ?? 0) + (row.values[1] ?? 0);
        const stoppedPct = total > 0 ? Math.round((stopped / total) * 100) : 0;
        const filters = dayScope(index);
        const context = total === 0
          ? 'No sensitive attempts on this day'
          : total === max
            ? `Busiest day ${rangeLabel} · ${stoppedPct}% stopped`
            : `${formatNumber(total)} of ${formatNumber(data.total)} ${rangeLabel} · ${stoppedPct}% stopped`;
        const model = formatChartTooltip({
          title: `${row.label}, Athens`,
          stacked: true,
          unit: 'attempts',
          rows: data.series.map((series, slot) => ({
            label: series.label,
            value: row.values[slot] ?? 0,
            marker: 'square',
            outcome: series.outcome,
          })),
          context,
          hint: total > 0 ? 'Click to inspect' : undefined,
          actions: total > 0 ? { inboxHref: inbox(filters), filterHref: inbox(filters), filterLabel: 'Filter to day' } : undefined,
        });
        return mark(index, model, 's-analysis-column', <>
          <BarStack axis="Y" share={height} className={`s-column-stack ${overflow ? 'is-overflow' : ''}`} length={`${height}%`} enter={enter}>
            {row.values.map((value, slot) => value > 0 && <i key={slot} data-outcome={data.series[slot].outcome} style={{ flexGrow: value }} />)}
          </BarStack>
          {((uniquePeak && total === max) || overflow) && (
            <span className="s-plot-peak" aria-hidden="true" style={{ bottom: `calc(${height}% + 5px)` }}>{formatNumber(total)}</span>
          )}
          <span className="s-column-label" aria-hidden="true" data-index={index}>{row.label}</span>
        </>);
      })}</div>
    </div>;
  } else if (data.form === 'multiples') {
    const maxRowTotal = Math.max(1, ...displayRows.map(totalOf));
    chart = <div className="s-multiples" data-full={full || undefined}>
      {displayRows.map((row, rowIndex) => {
        const rowTotal = totalOf(row);
        const rowPeak = Math.max(1, ...row.values);
        const sharePct = data.total > 0 ? Math.round((rowTotal / data.total) * 100) : 0;
        const activeDay = activeMarkIndex !== null && Math.floor(activeMarkIndex / data.dates.length) === rowIndex
          ? activeMarkIndex % data.dates.length
          : undefined;
        return <div key={row.label} className="s-multiple-row" data-series={id === 'edr' ? rowIndex : undefined}>
          <Tooltip content={row.label}><span>{row.label}</span></Tooltip>
          <div className="s-analysis-spark">
            <Trend values={row.values} max={rowPeak} endpoint activeIndex={activeDay} />
            <div className="s-spark-hits">{row.values.map((value, index) => {
              const filters = { ...row.filters, ...dayScope(index) };
              const context = value === 0
                ? `No ${data.unit} for ${row.label} on this day`
                : value === rowPeak
                  ? `Peak day for ${row.label} (${formatNumber(rowTotal)} total)`
                  : `${formatNumber(rowTotal)} total for ${row.label} (${sharePct}% of period)`;
              const seriesColor = id === 'edr' && rowIndex > 0 ? `var(--s-series-${rowIndex + 1})` : 'var(--s-series)';
              const model = formatChartTooltip({
                title: `${row.label} · ${data.dates[index]}, Athens`,
                rows: [{ label: '', value, unit: data.unit, marker: 'line', color: seriesColor }],
                context,
                hint: value > 0 ? 'Click to inspect' : undefined,
                actions: value > 0 ? { inboxHref: inbox(filters), filterHref: inbox(filters), filterLabel: 'Filter to day' } : undefined,
              });
              return mark(rowIndex * data.dates.length + index, model, 's-spark-hit');
            })}</div>
          </div>
          <span className="s-multiple-total">
            <strong>{formatNumber(rowTotal)}</strong>
            <span className="s-multiple-share-track" aria-hidden="true">
              <i style={{ width: `${Math.max(rowTotal > 0 ? 6 : 0, Math.sqrt(rowTotal / maxRowTotal) * 100)}%` }} />
            </span>
          </span>
        </div>;
      })}
    </div>;
  } else if (data.form === 'bars') {
    const max = Math.max(1, ...displayRows.map(totalOf));
    const uniquePeak = full && data.rows.filter((row) => totalOf(row) === max).length === 1;
    const stacked = data.series.length > 1;
    chart = <div className="s-analysis-bars" data-full={full || undefined}>{displayRows.map((row, index) => {
      const total = totalOf(row);
      const share = data.total > 0 ? Math.round((total / data.total) * 100) : 0;
      const stopped = stacked ? (row.values[0] ?? 0) + (row.values[1] ?? 0) : 0;
      const stoppedPct = total > 0 ? Math.round((stopped / total) * 100) : 0;
      const context = stacked
        ? total === max
          ? `Highest volume ${rangeLabel} · ${stoppedPct}% stopped`
          : `${share}% of sensitive attempts ${rangeLabel} · ${stoppedPct}% stopped`
        : total === max
          ? `Leading tool ${rangeLabel}`
          : `${formatNumber(total)} ${data.unit === 'people used the leading tool' ? 'people' : data.unit}`;
      const model = formatChartTooltip({
        title: row.label,
        subtitle: row.note,
        stacked,
        unit: stacked ? 'attempts' : 'people',
        rows: data.series.map((series, slot) => ({
          label: stacked ? series.label : '',
          value: row.values[slot] ?? 0,
          unit: stacked ? undefined : series.label,
          marker: 'square',
          outcome: series.outcome,
          color: series.outcome ? undefined : 'var(--s-series)',
        })),
        context,
        hint: total > 0 ? 'Click to inspect' : undefined,
        actions: total > 0 ? { inboxHref: inbox(row.filters), filterHref: inbox(row.filters), filterLabel: 'Filter Inbox' } : undefined,
      });
      return mark(index, model, 's-analysis-bar', <>
        <Tooltip content={row.note ? `${row.label} · ${row.note}` : row.label}>
          <span className="s-bar-label">
            <span className="s-bar-name">{row.label}</span>
            {full && row.note && <small className="s-bar-note">{row.note}</small>}
          </span>
        </Tooltip>
        <span className="s-analysis-bar-track"><BarStack axis="X" share={total / max} className="s-analysis-bar-stack" length={`${Math.max(total > 0 ? 2 : 0, (total / max) * 100)}%`} enter={enter}>
          {row.values.map((value, slot) => value > 0 && <i key={slot} data-outcome={data.series[slot].outcome} style={{ flexGrow: value }} />)}
        </BarStack></span>
        <strong data-peak={uniquePeak && total === max || undefined}>{formatNumber(total)}</strong>
      </>);
    })}</div>;
  } else {
    chart = <div className="s-analysis-timeline" data-full={full || undefined}>{displayRows.map((row, index) => {
      const start = Date.parse(data.dayStarts[0]);
      const end = Date.parse(data.dayStarts.at(-1)!);
      const rawPos = 100 * (Date.parse(row.time!) - start) / Math.max(1, end - start);
      const position = Math.max(4, Math.min(96, rawPos));
      const model = formatChartTooltip({
        title: row.label,
        subtitle: row.note,
        rows: [{ label: 'First seen', value: 1, formattedValue: `${data.dates[row.values[0]]} · ${formatTime(row.time!)} Athens`, marker: 'dot', color: 'var(--s-series)' }],
        context: index === 0 ? 'Most recently discovered unapproved tool' : `Discovered ${rangeLabel}`,
        hint: 'Click to inspect',
        actions: { inboxHref: inbox(row.filters), filterHref: `/ai-tools?filter=all&tool=${encodeURIComponent(row.label)}`, filterLabel: 'Open in AI tools' },
      });
      return mark(index, model, 's-discovery-mark', <>
        <Tooltip content={row.label}><span>{row.label}</span></Tooltip>
        <span className="s-discovery-track" aria-hidden="true">
          <span className="s-discovery-fill" style={{ width: `${position}%` }} />
          <i data-peak={index === 0 && full || undefined} style={{ left: `${position}%` }} />
        </span>
        <Tooltip content={row.note ?? ''}>
          <small>{data.dates[row.values[0]]}{full && <> · {formatTime(row.time!)}</>}</small>
        </Tooltip>
      </>);
    })}</div>;
  }

  return <>
    <div className="s-analysis-plot" ref={plot} data-inspecting={inspecting || undefined} onKeyDown={keys} role="group" aria-label="Chart. Use arrow keys to inspect marks, then Enter to pin details.">{chart}</div>
    {data.total > 0 && size !== 'S' && <Domain data={data} full={full} broken={brokenColumns} />}
    <ChartFloatingTooltip
      hover={hoverTip}
      pinned={pinnedTip}
      onClosePinned={() => {
        setPinnedTip(null);
        setPinnedIndex(null);
      }}
    />
  </>;
}

function AnalyticsWidget({ id, title, size, source, pending, error, retry, showMonth, options }: {
  id: AnalyticId; title: string; size: Size; source: Source; pending: boolean; error: unknown; retry: () => unknown;
  showMonth?: () => void; options?: ChartOptions;
}) {
  const [table, setTable] = useState(false);
  const aggregated = useMemo(() => pending || error ? null : aggregateChart(id, source, options), [error, id, pending, source, options]);
  const data = useMemo(() => aggregated && ('forSize' in aggregated ? aggregated.forSize(size) : aggregated), [aggregated, size]);
  const sensitive = id !== 'edr' && id !== 'adoption' && id !== 'discovery' && !(id === 'heatmap' && options?.metric === 'all');
  const sparse = data?.sparse;
  const sparseFinding = source.range === 7 ? 'Too few attempts this week for a pattern' : 'Too few attempts for a monthly pattern';
  const dataSource = id === 'edr' ? 'EDR sensors' : id === 'discovery' ? 'AI tool catalog' : 'Sentinel events';
  const inbox = (filters: Filters = {}) => activityLink({
    ...(sensitive && { scope: 'sensitive' }), ...(id === 'edr' && { scope: 'edr' }),
    ...(source.range === 30 && { range: '30d' }), ...filters,
  });

  return <section className="s-analysis" data-form={data?.form} data-card-size={size} data-chart={id}>
    <ChartHeader title={(size === 'S' && data?.compactFinding) || data?.finding || title}
      description={size === 'S' ? `${source.range} Athens days · ${dataSource}` : `${data?.metric ?? title} · ${source.range} Athens days · ${dataSource}`}
      inbox={inbox()} table={table} toggle={data ? () => setTable(!table) : undefined} />
    {pending ? <div className="s-analysis-empty s-chart-placeholder" role="status" aria-label="Loading analytics"><div aria-hidden="true"><i /><i /><i /></div></div>
      : error ? <LoadError error={error} retry={retry} />
      : data && (table ? <DataTable data={data} title={title} size={size} /> : <Plot data={data} size={size} id={id} inbox={inbox} top={options?.top} />)}
    {data && ((sparse && (size !== 'S' || (source.range === 7 && showMonth))) || id === 'destinations') &&
      <footer className="s-analysis-footer">
        {sparse && size !== 'S' && <p><strong>{formatNumber(data.total)} {data.total === 1 ? 'attempt' : 'attempts'}</strong> · {sparseFinding}</p>}
        {sparse && source.range === 7 && showMonth && <button type="button" className="s-text-button" onClick={showMonth}>Show 30 days</button>}
        {id === 'destinations' && size !== 'S' && <Link className="s-inline-link" to={activityLink({ sort: 'recent', ...(source.range === 30 && { range: '30d' }) })}>
          {source.range === 30 ? 'All 30-day activity' : 'All weekly activity'} <Icon name="arrow" />
        </Link>}
      </footer>}
  </section>;
}

export default memo(AnalyticsWidget);
