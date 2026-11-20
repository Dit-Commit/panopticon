import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { formatCompact, formatNumber, formatTime } from '../../lib/format';
import { LoadError } from '../presentation';
import { ChartFloatingTooltip, Tooltip, type ChartTooltipTarget } from '../Tooltip';
import { formatChartTooltip, formatHourWindow, type ChartTooltipModel } from '../tooltipFormat';
import { activityLink, chartKeyIndex, chartRange, chartRangeLabel, linearShare } from '../weekly';
import { buildChart, heatBins, heatColor, sum, weekdays, type AnalyticId, type ChartData, type ChartOptions, type ChartRow, type Source } from './analyticsData';
import { BarStack, ChartFreshness, ChartHeader, ChartSkeleton } from './ChartFrame';
import type { Size } from './types';
import './analytics.css';

type Filters = Record<string, string>;

const totalOf = (row: ChartRow) => sum(row.values);

/** Two tones only: stopped (blocked + redacted) in the accent, everything else grey. The tooltip keeps the four outcomes. */
function tones(values: number[], byOutcome: boolean): ReactNode {
  if (!byOutcome) return <i style={{ flexGrow: values[0] ?? 0 }} />;
  return <>
    <i data-tone="stopped" style={{ flexGrow: (values[0] ?? 0) + (values[1] ?? 0) }} />
    <i data-tone="rest" style={{ flexGrow: (values[2] ?? 0) + (values[3] ?? 0) }} />
  </>;
}

function niceCeiling(value: number): number {
  if (value <= 1) return 1;
  if (value <= 5) return Math.ceil(value);
  const mag = 10 ** Math.floor(Math.log10(value));
  const scaled = value / mag;
  const nice = scaled <= 1.2 ? 1.2 : scaled <= 1.5 ? 1.5 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 3 ? 3 : scaled <= 4 ? 4 : scaled <= 5 ? 5 : scaled <= 6 ? 6 : scaled <= 8 ? 8 : 10;
  return Math.ceil(nice * mag);
}

function columnScale(totals: number[]) {
  const ceiling = niceCeiling(Math.max(1, ...totals));
  const values = ceiling > 3 ? [ceiling, Math.round(ceiling / 2), 0] : [ceiling, 0];
  return {
    ticks: values.map((value) => ({ value, pct: linearShare(value, ceiling) * 100 })),
    share: (value: number) => linearShare(value, ceiling),
  };
}

function Trend({ values, max = Math.max(1, ...values), endpoint = false, activeIndex }: {
  values: number[]; max?: number; endpoint?: boolean; activeIndex?: number;
}) {
  const height = 44;
  const width = 600;
  const x = (index: number) => 6 + index * (width - 12) / Math.max(values.length - 1, 1);
  const y = (value: number) => height - 5 - (value / Math.max(1, max)) * (height - 10);
  // Straight segments: on a handful of daily counts a spline would invent curvature the data does not have.
  const path = values.map((value, index) => `${index ? 'L' : 'M'}${x(index)} ${y(value)}`).join(' ');
  const end = x(values.length - 1);
  return <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
    <path className="s-series-line s-chart-animated-path" d={path} style={{ d: `path("${path}")` } as CSSProperties} />
    {endpoint && values.some(Boolean) && <circle cx={end} cy={y(values.at(-1)!)} style={{ cx: `${end}px`, cy: `${y(values.at(-1)!)}px` } as CSSProperties} className="s-chart-point" r="4" />}
    {activeIndex !== undefined && values[activeIndex] !== undefined && (
      <circle className="s-spark-active" cx={x(activeIndex)} cy={y(values[activeIndex])} r="5" />
    )}
  </svg>;
}

function DataTable({ data, title, hidden }: { data: ChartData; title: string; hidden?: boolean }) {
  return <div className={hidden ? 'sr-only' : 's-analysis-table'} tabIndex={hidden ? undefined : 0}
    role={hidden ? undefined : 'region'} aria-label={hidden ? undefined : `${title} data table`}>
    <table>
      <caption className="sr-only">{data.metric} · {chartRangeLabel(data.bounds)}</caption>
      <thead><tr><th scope="col">{data.form === 'heat' ? 'Weekday' : data.form === 'columns' ? 'Athens day' : 'Name'}</th>
        {data.series.map(({ label }, index) => <th scope="col" key={label}>{label}{data.form === 'multiples' && data.partial && index === data.series.length - 1 ? ' (partial)' : ''}</th>)}
        {data.series.length > 1 && <th scope="col">Total {data.unit}</th>}
      </tr></thead>
      <tbody>{data.rows.map((row, index) => <tr key={row.key ?? row.label}>
        <th scope="row">{row.label}{data.form === 'columns' && data.partial && index === data.rows.length - 1 && ' (partial)'}
          {data.form !== 'timeline' && row.note && <small> · {row.note}</small>}</th>
        {data.form === 'timeline' ? <td>{row.note}</td> : row.values.map((value, slot) => <td key={slot}>{formatNumber(value)}</td>)}
        {data.series.length > 1 && <td>{formatNumber(totalOf(row))}</td>}
      </tr>)}</tbody>
    </table>
  </div>;
}

function Domain({ data }: { data: ChartData }) {
  if (data.form === 'heat') {
    const maximum = Math.max(0, ...data.rows.flatMap(({ values }) => values));
    return <div className="s-analysis-legend s-heat-legend" aria-label="Heat scale">
      <span>{data.unit}{maximum > 4 ? ' · square-root bins' : ''}</span>
      {heatBins(maximum).map(({ level, low, high }) => (
        <span key={level}><i data-level={level} />{formatNumber(low)}{low !== high && `–${formatNumber(high)}`}</span>
      ))}
    </div>;
  }
  if (data.series[0]?.outcome) return <div className="s-outcome-key s-analysis-legend" aria-label="Outcomes">
    <ul className="s-outcome-legend s-tone-legend" aria-label="Stopped or not">
      <li data-swatch="stopped"><span />Stopped (blocked or redacted)</li>
      <li data-swatch="rest"><span />Not stopped (warned or logged)</li>
    </ul>
  </div>;
  if (data.form === 'multiples' || data.form === 'timeline') return <div className="s-analysis-legend is-dates">
    <span>{data.dates[0]}</span>
    <span>{data.form === 'multiples' ? `Same scale in every row · total ${data.unit} at right` : 'First seen · Athens'}</span>
    <span>{data.dates.at(-1)}{data.partial ? '*' : ''}</span>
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

function Plot({ data, size, id, inbox }: { data: ChartData; size: Size; id: AnalyticId; inbox: (filters?: Filters) => string }) {
  const [active, setActive] = useState('');
  const [hoverKey, setHoverKey] = useState<string>();
  const [hoverTip, setHoverTip] = useState<ChartTooltipTarget | null>(null);
  const [pinnedTip, setPinnedTip] = useState<ChartTooltipTarget | null>(null);
  const [pinnedKey, setPinnedKey] = useState<string>();
  const plot = useRef<HTMLDivElement>(null);
  const openTimer = useRef(0);
  const closeTimer = useRef(0);
  const full = size === 'L' || size === 'XL';
  const activeMark = pinnedKey ?? hoverKey;
  const dayScope = (index: number) => ({ from: data.dayStarts[index], until: data.dayStarts[index + 1] });
  const dayLabel = (index: number) => `${data.dates[index]}, Athens${data.partial && index === data.dates.length - 1 ? ' · partial' : ''}`;
  const rangeLabel = 'in this range';

  useEffect(() => () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  }, []);

  function showHover(node: HTMLElement, model: ChartTooltipModel, key: string, immediate = false) {
    window.clearTimeout(closeTimer.current);
    window.clearTimeout(openTimer.current);
    const anchor = visualAnchor(node);
    const apply = () => {
      setHoverKey(key);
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
      setHoverKey(undefined);
      setHoverTip(null);
    }, 60);
  }

  function pinMark(node: HTMLElement, model: ChartTooltipModel, key: string) {
    if (model.zero || !model.actions) return;
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    const anchor = visualAnchor(node);
    setHoverKey(undefined);
    setHoverTip(null);
    setPinnedKey(key);
    setPinnedTip({ anchor, model, placement: 'top', returnFocusTo: node });
  }

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      setHoverKey(undefined);
      setHoverTip(null);
      setPinnedKey(undefined);
      setPinnedTip(null);
      return;
    }
    const marks = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-mark]'));
    const index = marks.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const rowSize = data.form === 'heat' ? 24 : data.form === 'multiples' ? data.dates.length : 1;
    const next = chartKeyIndex(event.key, index, marks.length, rowSize);
    if (next === undefined) return;
    event.preventDefault();
    marks[next].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    marks[next].focus({ preventScroll: true });
  }

  const displayRows = data.rows;
  const keyForMark = (index: number) => {
    if (data.form === 'heat') return `${Math.floor(index / 24)}:${index % 24}`;
    if (data.form === 'columns') return data.dayStarts[index];
    if (data.form === 'multiples') return JSON.stringify([
      data.rows[Math.floor(index / data.dates.length)].label, data.dayStarts[index % data.dates.length],
    ]);
    return data.rows[index].key ?? data.rows[index].label;
  };
  const markCount = data.form === 'heat' ? data.rows.length * 24 : data.form === 'multiples'
    ? data.rows.length * data.dates.length : data.rows.length;
  const tabKey = useMemo(() => Array.from({ length: markCount }, (_, index) => keyForMark(index)), [data]);
  const currentTabKey = tabKey.includes(active) ? active : tabKey[0];
  const activeMarkIndex = activeMark === undefined ? -1 : tabKey.indexOf(activeMark);

  const mark = (index: number, model: ChartTooltipModel, className: string, children?: ReactNode, level?: number) => {
    const key = keyForMark(index);
    const ariaSummary = [
      model.title,
      model.total ? `${model.total.formattedValue} ${model.total.unit}` : model.rows.map((r) => `${r.label ? `${r.label} ` : ''}${r.formattedValue ?? r.value}${r.unit ? ` ${r.unit}` : ''}`).join(', '),
      model.context,
    ].filter(Boolean).join(' · ');
    return (
      <button
        key={key}
        className={className}
        type="button"
        data-mark
        data-level={level}
        data-highlight={activeMark === key || undefined}
        data-mark-key={key}
        tabIndex={currentTabKey === key ? 0 : -1}
        aria-label={ariaSummary}
        onPointerEnter={(event) => showHover(event.currentTarget, model, key, false)}
        onPointerLeave={(event) => { if (event.currentTarget !== document.activeElement) hideHoverSoon(); }}
        onFocus={(event) => { setActive(key); showHover(event.currentTarget, model, key, true); }}
        onBlur={hideHoverSoon}
        onClick={(event) => pinMark(event.currentTarget, model, key)}
      >
        {children}
      </button>
    );
  };

  let chart: ReactNode;
  if (!data.total) {
    chart = <div className="s-analysis-empty s-chart-zero">{data.empty}</div>;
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
              color: level > 0 ? `var(--chart-heat-${level})` : 'var(--surface-2)',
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
    const uniquePeak = full && totals.filter((v) => v === max).length === 1;
    chart = <div className="s-analysis-columns" data-long={data.rows.length > 7 || undefined}>
      <div aria-hidden="true" className="s-column-rules">
        {scale.ticks.map((tick) => (
          <div key={`${tick.value}-${tick.pct}`} style={{ bottom: `${tick.pct}%` }}>
            <span>{formatCompact(tick.value)}</span><i />
          </div>
        ))}
      </div>
      <div className="s-column-marks">{data.rows.map((row, index) => {
        const total = totals[index];
        const height = scale.share(total);
        const stopped = (row.values[0] ?? 0) + (row.values[1] ?? 0);
        const stoppedPct = total > 0 ? Math.round((stopped / total) * 100) : 0;
        const filters = dayScope(index);
        const context = total === 0
          ? 'No sensitive attempts on this day'
          : total === max
            ? `Busiest day ${rangeLabel} · ${stoppedPct}% stopped`
            : `${formatNumber(total)} of ${formatNumber(data.total)} ${rangeLabel} · ${stoppedPct}% stopped`;
        const model = formatChartTooltip({
          title: dayLabel(index),
          subtitle: chartRangeLabel(filters),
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
          <BarStack axis="Y" share={height} className="s-column-stack">
            {tones(row.values, true)}
          </BarStack>
          {(uniquePeak && total === max || (data.rows.length <= 7 && total > 0)) && (
            <span className="s-plot-peak" aria-hidden="true" style={{ bottom: `calc(${height * 100}% + 5px)` }}>{formatNumber(total)}</span>
          )}
          <span className="s-column-label" aria-hidden="true" data-index={index}>{row.label}{data.partial && index === data.rows.length - 1 ? '*' : ''}</span>
        </>);
      })}</div>
    </div>;
  } else if (data.form === 'multiples') {
    const maxRowTotal = Math.max(1, ...data.rows.map(totalOf));
    const dailyMax = Math.max(1, ...data.rows.flatMap(({ values }) => values));
    chart = <div className="s-multiples" data-full={full || undefined}>
      {displayRows.map((row, rowIndex) => {
        const rowTotal = totalOf(row);
        const rowPeak = Math.max(1, ...row.values);
        const sharePct = data.total > 0 ? Math.round((rowTotal / data.total) * 100) : 0;
        const activeDay = activeMarkIndex >= 0 && Math.floor(activeMarkIndex / data.dates.length) === rowIndex
          ? activeMarkIndex % data.dates.length
          : undefined;
        return <div key={row.label} className="s-multiple-row">
          <Tooltip content={row.label}><span>{row.label}</span></Tooltip>
          <div className="s-analysis-spark">
            <Trend values={row.values} max={dailyMax} endpoint activeIndex={activeDay} />
            <div className="s-spark-hits">{row.values.map((value, index) => {
              const filters = { ...row.filters, ...dayScope(index) };
              const context = value === 0
                ? `No ${data.unit} for ${row.label} on this day`
                : value === rowPeak
                  ? `Peak day for ${row.label} (${formatNumber(rowTotal)} total)`
                  : `${formatNumber(rowTotal)} total for ${row.label} (${sharePct}% of period)`;
              const seriesColor = 'var(--chart-observed)';
              const model = formatChartTooltip({
                title: `${row.label} · ${dayLabel(index)}`,
                subtitle: chartRangeLabel(dayScope(index)),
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
              <BarStack axis="X" className="s-multiple-total-bar" share={linearShare(rowTotal, maxRowTotal)}>{null}</BarStack>
            </span>
          </span>
        </div>;
      })}
    </div>;
  } else if (data.form === 'bars') {
    const max = Math.max(1, ...data.rows.map(totalOf));
    const uniquePeak = full && data.rows.filter((row) => totalOf(row) === max).length === 1;
    const stacked = data.series.length > 1;
    chart = <div className="s-analysis-bars" data-full={full || undefined}>{displayRows.map((row, index) => {
      const total = totalOf(row);
      const stopped = stacked ? (row.values[0] ?? 0) + (row.values[1] ?? 0) : 0;
      const stoppedPct = total > 0 ? Math.round((stopped / total) * 100) : 0;
      const context = stacked ? `${stoppedPct}% stopped` : undefined;
      const model = formatChartTooltip({
        title: row.label,
        subtitle: row.note,
        stacked,
        unit: stacked ? 'attempts' : 'distinct identified people',
        rows: data.series.map((series, slot) => ({
          label: stacked ? series.label : '',
          value: row.values[slot] ?? 0,
          unit: stacked ? undefined : 'distinct identified people',
          marker: 'square',
          outcome: series.outcome,
          color: series.outcome ? undefined : 'var(--chart-observed)',
        })),
        context,
        hint: total > 0 ? 'Click to inspect' : undefined,
        actions: total > 0 ? {
          inboxHref: inbox(row.filters),
          links: id === 'destinations' ? data.series.flatMap(({ outcome, label }, slot) =>
            outcome && row.values[slot] ? [{ href: inbox({ ...row.filters, outcome }), label }] : []) : undefined,
        } : undefined,
      });
      return mark(index, model, 's-analysis-bar', <>
        <Tooltip content={row.note ? `${row.label} · ${row.note}` : row.label}>
          <span className="s-bar-label">
            <span className="s-bar-name">{row.label}</span>
            {row.note && <small className="s-bar-note">{row.note}</small>}
          </span>
        </Tooltip>
        <span className="s-analysis-bar-track"><BarStack axis="X" share={linearShare(total, max)} className="s-analysis-bar-stack">
          {tones(row.values, data.series[0]?.outcome !== undefined)}
        </BarStack><strong data-peak={uniquePeak && total === max || undefined}>{formatNumber(total)}</strong></span>
      </>);
    })}</div>;
  } else {
    chart = <div className="s-analysis-timeline" data-full={full || undefined}>{displayRows.map((row, index) => {
      const start = Date.parse(data.dayStarts[0]);
      const end = Date.parse(data.dayStarts.at(-1)!);
      const rawPos = 100 * (Date.parse(row.time!) - start) / Math.max(1, end - start);
      const position = rawPos;
      const filters = { ...row.filters, ...(row.filters?.event ? {} : dayScope(row.values[0])) };
      const model = formatChartTooltip({
        title: row.label,
        subtitle: row.note,
        rows: [{ label: 'First seen', value: 1, formattedValue: `${data.dates[row.values[0]]} · ${formatTime(row.time!)} Athens`, marker: 'dot', color: 'var(--s-series)' }],
        context: index === 0 ? 'Most recently discovered unapproved tool' : `Discovered ${rangeLabel}`,
        hint: 'Click to inspect',
        actions: { inboxHref: inbox(filters), inboxLabel: row.filters?.event ? 'Open exact event' : 'Related events', filterHref: `/ai-tools?filter=all&tool=${encodeURIComponent(row.label)}`, filterLabel: 'Open in AI tools' },
      });
      return mark(index, model, 's-discovery-mark', <>
        <Tooltip content={row.label}><span>{row.label}</span></Tooltip>
        <span className="s-discovery-track" aria-hidden="true">
          <i style={{ left: `${position}%` }} />
        </span>
        <Tooltip content={row.note ?? ''}>
          <small>{row.note}</small>
        </Tooltip>
      </>);
    })}</div>;
  }

  return <>
    <div className="s-analysis-plot" ref={plot} onKeyDown={keys} role="group" aria-label="Chart. Use arrow keys to inspect marks, then Enter to pin details.">{chart}</div>
    {data.total > 0 && <Domain data={data} />}
    <ChartFloatingTooltip
      hover={hoverTip}
      pinned={pinnedTip}
      onClosePinned={() => {
        setPinnedTip(null);
        setPinnedKey(undefined);
      }}
    />
  </>;
}

function AnalyticsWidget({ id, title, size, source, pending, error, retry, stale, updatedAt, showMonth, options }: {
  id: AnalyticId; title: string; size: Size; source: Source; pending: boolean; error: unknown; retry: () => unknown;
  stale: boolean; updatedAt: number;
  showMonth?: () => void; options?: ChartOptions;
}) {
  const [table, setTable] = useState(false);
  const data = useMemo(() => pending || error ? null : buildChart(id, source, options), [error, id, pending, source, options]);
  const sensitive = id !== 'edr' && id !== 'adoption' && id !== 'discovery' && !(id === 'heatmap' && options?.metric === 'all');
  const bounds = data?.bounds ?? chartRange(source.range, source.now);
  const dataSource = id === 'edr' ? 'EDR sensors' : id === 'discovery' ? 'AI tool catalog' : 'Sentinel events';
  const inbox = (filters: Filters = {}) => activityLink({
    ...(sensitive && { scope: 'sensitive' }), ...(id === 'edr' && { scope: 'edr', source: 'edr' }), ...(id === 'adoption' && { identified: '1' }),
    from: bounds.from, until: bounds.until,
    ...(source.range === 30 && { range: '30d' }), ...filters,
  });

  return <section className="s-analysis" data-form={data?.form} data-card-size={size} data-chart={id}>
    <ChartHeader title={data?.total ? data.finding : title}
      description={<span title={`${chartRangeLabel(bounds)} · ${dataSource} · ${data?.metric ?? ''}`}>{source.range === 30 ? 'Last 30 days' : 'Last 7 days'} · {id === 'edr' ? 'EDR sensors' : id === 'discovery' ? 'AI tool catalog' : 'all sensors'}{data?.partial ? ' · today so far' : ''}</span>}
      inbox={inbox()} table={table} toggle={data?.total ? () => setTable(!table) : undefined} />
    {stale && <ChartFreshness updatedAt={updatedAt} retry={retry} />}
    {pending ? <ChartSkeleton form={id === 'heatmap' ? 'heat' : id === 'daily' ? 'columns' : id === 'edr' || id === 'departments' ? 'line' : 'bars'} />
      : error ? <LoadError error={error} retry={retry} />
      : data && (table && data.total ? <DataTable data={data} title={title} /> : <>
        <Plot data={data} size={size} id={id} inbox={inbox} />
        <DataTable data={data} title={title} hidden />
      </>)}
    {data?.sparse && source.range === 7 && showMonth && <footer className="s-analysis-footer">
      <button type="button" className="s-text-button" onClick={showMonth}>Show 30 days</button>
    </footer>}

  </section>;
}

export default memo(AnalyticsWidget);
