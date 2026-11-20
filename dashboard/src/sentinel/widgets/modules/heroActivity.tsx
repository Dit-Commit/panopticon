import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import type { ActionTaken, Severity } from '../../../api/schema';
import { formatCompact, formatDateTime, formatDay, formatNumber, formatTime, label, toIso, useNow } from '../../../lib/format';
import { useActivity } from '../../data';
import { useLiveState } from '../../liveActivity';
import { Icon } from '../../icons';
import { outcomeNames, personName } from '../../model';
import { LoadError } from '../../presentation';
import { ChartFloatingTooltip, Tooltip, type ChartTooltipTarget } from '../../Tooltip';
import { formatChartTooltip, pluralizeUnit, type ChartTooltipModel } from '../../tooltipFormat';
import { activityLink, chartKeyIndex, chartRangeLabel } from '../../weekly';
import { ChartFreshness, ChartHeader, ChartSkeleton } from '../ChartFrame';
import { defineWidget, type SettingField } from '../types';
import { buildHeroData, outcomeStackOrder, type HeroBucket, type HeroDot, type HeroMode, type HeroRange } from './heroData';
import './heroActivity.css';

const rangeOptions: { value: HeroRange; label: string; short: string }[] = [
  { value: '24h', label: 'Latest 24 hourly buckets', short: '24 h' },
  { value: '7', label: 'Last 7 days', short: '7 d' },
  { value: '30', label: 'Last 30 days', short: '30 d' },
];

const modeOptions: { value: HeroMode; label: string; short: string }[] = [
  { value: 'attempts', label: 'All attempts', short: 'All attempts' },
  { value: 'incidents', label: 'Grouped incidents', short: 'Incidents' },
];

const heroSettings: SettingField[] = [
  { key: 'range', label: 'Time range', default: '24h', options: rangeOptions.map(({ value, label }) => ({ value, label })) },
  { key: 'mode', label: 'Count by', default: 'attempts', options: modeOptions.map(({ value, label }) => ({ value, label })) },
];

const severityRadius: Record<Severity, number> = { critical: 6.5, high: 5.5, medium: 4.5, low: 3.5 };
const outcomeVar: Record<ActionTaken, string> = {
  blocked: 'var(--chart-stopped)',
  redacted: 'var(--chart-stopped)',
  warned: 'var(--chart-observed)',
  logged: 'var(--chart-observed)',
};

function HeroChartBody({
  events,
  pending,
  error,
  retry,
  range,
  mode,
  setSetting,
  preview,
  cardWidth,
  cardHeight,
  updatedAt,
  stale,
}: {
  events: ReturnType<typeof useActivity>['data'];
  pending: boolean;
  error: unknown;
  retry: () => unknown;
  range: HeroRange;
  mode: HeroMode;
  setSetting: (key: string, value: string) => void;
  preview: boolean;
  cardWidth: number;
  cardHeight: number;
  updatedAt: number;
  stale: boolean;
}) {
  const gradPrefix = useId().replace(/:/g, '');
  const now = useNow(30_000);
  const [table, setTable] = useState(false);
  const plotWrap = useRef<HTMLDivElement>(null);
  const plotBox = { width: Math.max(250, cardWidth - 32), height: Math.max(148, cardHeight - 156) };
  const [hoverBucket, setHoverBucket] = useState<number | null>(null);
  const [hoverDotKey, setHoverDotKey] = useState<string | null>(null);
  const [hoverTip, setHoverTip] = useState<ChartTooltipTarget | null>(null);
  const [pinnedTip, setPinnedTip] = useState<ChartTooltipTarget | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [brush, setBrush] = useState<{ start: number; end: number; dragging: boolean } | null>(null);
  const [activeBucket, setActiveBucket] = useState(0);
  const [activeDot, setActiveDot] = useState('');
  const brushOrigin = useRef<number | null>(null);
  // The shared live source marks the newest arrival for ~8 s (liveActivity.ts).
  const freshKeys = useLiveState().freshIds;

  const data = useMemo(
    () => buildHeroData(events ?? [], range, mode, stale ? updatedAt : Math.max(now, updatedAt), freshKeys),
    [events, range, mode, now, updatedAt, stale, freshKeys],
  );

  useEffect(() => {
    setBrush(null);
    brushOrigin.current = null;
    setActiveBucket(0);
    setHoverTip(null);
    setHoverBucket(null);
    setPinnedTip(null);
    setPinnedId(null);
  }, [range, mode, table]);

  const margin = { top: 14, right: 16, bottom: 24, left: 42 };
  const innerW = Math.max(120, plotBox.width - margin.left - margin.right);
  const innerH = Math.max(80, plotBox.height - margin.top - margin.bottom);

  const bucketCount = data.buckets.length;
  const xForFrac = (frac: number) => margin.left + frac * innerW;
  const xForTime = (time: number) => xForFrac((time - data.windowStart) / Math.max(1, data.windowEnd - data.windowStart));
  const xForBucket = (index: number) => xForTime((data.buckets[index].start + data.buckets[index].end) / 2);
  const yForFrac = (frac: number) => margin.top + (1 - frac) * innerH;
  const bands = useMemo(() => outcomeStackOrder.map((outcome, index) => {
    const edges = data.buckets.flatMap((bucket) => {
      const lower = outcomeStackOrder.slice(0, index).reduce((total, key) => total + bucket.counts[key], 0);
      const upper = lower + bucket.counts[outcome];
      return [bucket.start, bucket.end].map((time) => ({
        x: xForTime(time), top: yForFrac(data.scale.toFrac(upper)), bottom: yForFrac(data.scale.toFrac(lower)),
      }));
    });
    const upper = edges.map(({ x, top }) => `${x} ${top}`).join(' L');
    const lower = edges.reverse().map(({ x, bottom }) => `${x} ${bottom}`).join(' L');
    return { outcome, area: `M${upper} L${lower} Z` };
  }), [data, innerW, innerH]);
  const bucketAnchor = (index: number) => plotWrap.current?.querySelector<SVGRectElement>(`[data-hero-bucket="${index}"]`);

  // Position incident dots along the stream (clamped cleanly inside plot area with slight vertical stagger for same-bucket dots).
  const placedDots = useMemo(() => {
    const byBucket = new Map<number, number>();
    return data.dots.map((dot) => {
      const countInBucket = byBucket.get(dot.bucketIndex) ?? 0;
      byBucket.set(dot.bucketIndex, countInBucket + 1);
      const bucket = data.buckets[dot.bucketIndex];
      const streamY = yForFrac(data.scale.toFrac(bucket?.total ?? 0));
      const baseY = Math.min(margin.top + innerH - 10, Math.max(margin.top + 10, streamY));
      const yOffset = countInBucket === 0 ? 0 : (countInBucket % 2 === 1 ? -1 : 1) * Math.min(18, Math.ceil(countInBucket / 2) * 8);
      const cy = Math.min(margin.top + innerH - 8, Math.max(margin.top + 10, baseY + yOffset));
      const cx = xForFrac(dot.xFrac);
      const r = severityRadius[dot.severity] + (dot.isFlood ? 1.5 : 0);
      return { ...dot, cx, cy, r };
    });
  }, [data, innerW, innerH]);

  const dotTabKey = placedDots.find(({ key }) => key === activeDot)?.key ?? placedDots[0]?.key;
  const biggestPlaced = placedDots.find((dot) => dot.isBiggestStop) ?? null;

  const bounds = { from: toIso(data.windowStart), until: toIso(data.windowEnd) };
  const unit = mode === 'incidents' ? 'grouped incidents' : 'sensitive attempts';
  const inboxBase = (extra: Record<string, string> = {}) => activityLink({
    ...bounds,
    scope: 'sensitive',
    ...(range === '30' && { range: '30d' }),
    ...extra,
  });

  const bucketFilters = (from: HeroBucket, until = from) => ({
    from: from.startIso, until: until.endIso,
    ...(mode === 'incidents' && { groupFrom: bounds.from, groupUntil: bounds.until }),
  });

  function bucketModel(bucket: HeroBucket): ChartTooltipModel {
    const stopped = bucket.counts.blocked + bucket.counts.redacted;
    const stoppedShare = bucket.total > 0 ? Math.round((stopped / bucket.total) * 100) : 0;
    const periodWord = range === '24h' ? 'in 24 h' : range === '7' ? 'this week' : 'in 30 days';
    const isPeak = bucket.index === data.peakBucketIndex && bucket.total > 0;
    const totalAll = mode === 'incidents' ? data.totalIncidents : data.totalAttempts;
    const context = bucket.total === 0
      ? `No sensitive ${unit} in this ${range === '24h' ? 'hour' : 'day'}`
      : isPeak
        ? `Busiest ${range === '24h' ? 'hour' : 'day'} ${periodWord} · ${stoppedShare}% ${mode === 'incidents' ? 'with a stopped lead' : 'stopped'}`
        : `${formatNumber(bucket.total)} of ${formatNumber(totalAll)} ${unit} ${periodWord} · ${stoppedShare}% ${mode === 'incidents' ? 'with a stopped lead' : 'stopped'}`;

    const filters = bucketFilters(bucket);
    return formatChartTooltip({
      title: bucket.title,
      subtitle: chartRangeLabel(bucketFilters(bucket)),
      stacked: true,
      unit,
      rows: outcomeStackOrder.map((outcome) => ({
        label: outcomeNames[outcome],
        value: bucket.counts[outcome],
        marker: 'square',
        outcome,
      })),
      context,
      hint: bucket.total > 0 ? 'Click to inspect · Drag to filter range' : undefined,
      actions: bucket.total > 0 ? {
        inboxHref: inboxBase(filters),
        inboxLabel: 'Open in Inbox',
        ...(mode === 'attempts' && { filterHref: inboxBase({ ...filters, outcome: 'stopped' }), filterLabel: 'Filter stopped' }),
      } : undefined,
    });
  }

  function dotModel(dot: HeroDot): ChartTooltipModel {
    const lead = dot.incident.lead.event;
    const who = personName(lead);
    const eventHref = inboxBase({ event: lead.event_id, exact: '1' });
    const toolHref = inboxBase({ tool: dot.tool, reportedTool: '1' });
    return formatChartTooltip({
      title: dot.title,
      subtitle: `${label(dot.severity)} risk · ${outcomeNames[dot.outcome]} · ${formatDateTime(dot.occurredAt)} Athens`,
      rows: [
        {
          label: dot.tool,
          value: dot.attempts,
          unit: 'attempts',
          marker: 'dot',
          outcome: dot.outcome,
        },
      ],
      context: dot.isBiggestStop
        ? `Biggest stopped incident · ${who}${lead.department ? ` (${lead.department})` : ''}`
        : `${who}${lead.department ? ` · ${lead.department}` : ''}`,
      hint: 'Click to pin & open in Inbox',
      actions: {
        inboxHref: eventHref,
        inboxLabel: 'Open in Inbox',
        filterHref: toolHref,
        filterLabel: `Filter to ${dot.tool}`,
      },
    });
  }

  function bucketAtClientX(clientX: number): number {
    const rect = plotWrap.current?.getBoundingClientRect();
    if (!rect?.width) return 0;
    const x = (clientX - rect.left) * plotBox.width / rect.width;
    const elapsed = Math.max(0, Math.min(1, (x - margin.left) / innerW));
    const time = data.windowStart + elapsed * (data.windowEnd - data.windowStart);
    const index = data.buckets.findIndex((bucket) => time < bucket.end);
    return index < 0 ? bucketCount - 1 : index;
  }

  function inspectBucket(index: number, pin = false) {
    const anchor = bucketAnchor(index);
    if (!anchor) return;
    const model = bucketModel(data.buckets[index]);
    if (pin) {
      if (!model.actions) return;
      setHoverTip(null);
      setPinnedId(`bucket-${index}`);
      setPinnedTip({ anchor, model, placement: 'top', returnFocusTo: anchor });
    } else {
      setHoverBucket(index);
      setHoverTip({ anchor, model, placement: 'top' });
    }
  }

  function onPlotPointerMove(event: PointerEvent<SVGSVGElement>) {
    if (preview || hoverDotKey) return;
    const index = bucketAtClientX(event.clientX);
    if (brush?.dragging) {
      if (index !== brush.end) setBrush({ ...brush, end: index });
      setHoverTip(null);
    } else if (index !== hoverBucket) inspectBucket(index);
  }

  function onPlotPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (preview || event.button !== 0 || (event.target as Element).closest('[data-hero-dot]')) return;
    const index = bucketAtClientX(event.clientX);
    setBrush({ start: index, end: index, dragging: true });
  }

  function onPlotPointerUp(event: PointerEvent<SVGSVGElement>) {
    if (!brush?.dragging) return;
    const index = bucketAtClientX(event.clientX);
    if (index === brush.start) {
      setBrush(null);
      inspectBucket(index, true);
    } else {
      setBrush({ start: Math.min(brush.start, index), end: Math.max(brush.start, index), dragging: false });
    }
  }

  function onBucketKeys(event: KeyboardEvent<SVGRectElement>, index: number) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      inspectBucket(index, true);
      return;
    }
    if (event.key === 'Escape') {
      setBrush(null);
      brushOrigin.current = null;
      setHoverTip(null);
      return;
    }
    const next = chartKeyIndex(event.key, index, bucketCount);
    if (next === undefined) return;
    event.preventDefault();
    if (event.shiftKey) {
      const origin = brushOrigin.current ?? index;
      brushOrigin.current = origin;
      setBrush({ start: Math.min(origin, next), end: Math.max(origin, next), dragging: false });
    } else {
      brushOrigin.current = null;
    }
    bucketAnchor(next)?.focus({ preventScroll: true });
  }

  function pinDot(dot: typeof placedDots[number], element: HTMLElement | SVGElement) {
    const model = dotModel(dot);
    setHoverTip(null);
    setHoverDotKey(null);
    setPinnedId(dot.key);
    setPinnedTip({
      anchor: element,
      model,
      placement: 'top',
      returnFocusTo: element,
    });
  }

  function onDotKeys(event: KeyboardEvent<SVGGElement>, index: number, dot: typeof placedDots[number]) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      pinDot(dot, event.currentTarget);
      return;
    }
    if (event.key === 'Escape') {
      setHoverTip(null);
      setHoverDotKey(null);
      setPinnedTip(null);
      setPinnedId(null);
      return;
    }
    const nodes = Array.from(plotWrap.current?.querySelectorAll<SVGGElement>('[data-hero-dot]') ?? []);
    const next = chartKeyIndex(event.key, index, nodes.length);
    if (next !== undefined) {
      event.preventDefault();
      nodes[next]?.focus({ preventScroll: true });
    }

  }

  // Axis tick indices: clean, non-colliding x labels.
  const xTickStep = range === '24h' ? (innerW < 520 ? 6 : 4) : range === '30' ? (innerW < 520 ? 7 : 5) : 1;
  const xTicks = data.buckets.filter((_, i) => i === 0 || i === bucketCount - 1 || (i % xTickStep === 0 && i <= bucketCount - xTickStep + 1));

  // Active brush summary
  const brushRange = brush && !brush.dragging ? {
    from: data.buckets[brush.start],
    until: data.buckets[brush.end],
    total: data.buckets.slice(brush.start, brush.end + 1).reduce((acc, b) => acc + b.total, 0),
  } : null;

  // Compute callout position for the biggest stopped incident so it never clips off the edge.
  const callout = biggestPlaced ? (() => {
    const placeLeft = biggestPlaced.cx > margin.left + innerW * 0.56;
    const anchorX = placeLeft
      ? Math.max(margin.left + 12, biggestPlaced.cx - 42)
      : Math.min(plotBox.width - 16, biggestPlaced.cx + 42);
    const anchorY = Math.max(margin.top + 2, Math.min(margin.top + 42, biggestPlaced.cy - 14));
    return { placeLeft, anchorX, anchorY, dot: biggestPlaced };
  })() : null;

  const tableContent = <table>
    <caption className="sr-only">{unit} by outcome · {chartRangeLabel(bounds)}</caption>
    <thead><tr><th scope="col">Time (Athens)</th>
      {outcomeStackOrder.map((outcome) => <th scope="col" key={outcome}>{outcomeNames[outcome]}</th>)}
      <th scope="col">Total {unit}</th>
    </tr></thead>
    <tbody>{data.buckets.map((bucket) => <tr key={bucket.startIso}>
      <th scope="row">{bucket.title}</th>
      {outcomeStackOrder.map((outcome) => <td key={outcome}>{formatNumber(bucket.counts[outcome])}</td>)}
      <td>{formatNumber(bucket.total)}</td>
    </tr>)}</tbody>
  </table>;
  const title = data.totalAttempts
    ? `Sentinel stopped ${formatNumber(data.stoppedAttempts)} of ${formatNumber(data.totalAttempts)} sensitive ${pluralizeUnit(data.totalAttempts, 'attempts')}`
    : 'Sensitive activity over time';

  return (
    <section className="s-hero" data-tour="home-activity" aria-label={title}>
      <ChartHeader title={title}
        description={`${chartRangeLabel(bounds)} · Sentinel events · ${unit}${data.buckets.at(-1)?.partial ? ' · latest bucket partial' : ''}`}
        inbox={inboxBase()} table={table} toggle={events ? () => setTable((current) => !current) : undefined}
        controls={(
        <div className="s-hero-controls">
          <div className="s-hero-seg" role="group" aria-label="Hero time range">
            {rangeOptions.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={range === opt.value}
                aria-label={opt.label}
                onClick={() => setSetting('range', opt.value)}
              >
                {opt.short}
              </button>
            ))}
          </div>

          <div className="s-hero-seg" role="group" aria-label="Hero counting unit">
            {modeOptions.map((opt) => (
              <Tooltip key={opt.value} content={opt.value === 'incidents' ? 'Count grouped incidents so floods do not flatten baseline days' : 'Count every raw sensitive-data attempt'}>
                <button
                  type="button"
                  aria-pressed={mode === opt.value}
                  onClick={() => setSetting('mode', opt.value)}
                >
                  {opt.short}
                </button>
              </Tooltip>
            ))}
          </div>

        </div>
        )} />
      {stale && <ChartFreshness updatedAt={updatedAt} retry={retry} />}
      {pending ? (
        <ChartSkeleton label="Loading activity stream" />
      ) : error ? (
        <LoadError error={error} retry={retry} />
      ) : !data.totalAttempts ? (
        <p className="s-analysis-empty">No data in this range</p>
      ) : table ? (
        <div className="s-analysis-table" tabIndex={0} role="region" aria-label={`${unit} data table`}>{tableContent}</div>
      ) : (
        <div className="s-hero-plot-wrap" ref={plotWrap}>
          <svg
            className="s-hero-svg"
            viewBox={`0 0 ${plotBox.width} ${plotBox.height}`}
            role="group"
            aria-label="Outcome plot. Use arrow keys to inspect buckets and Shift with arrows to select a range."
            preserveAspectRatio="none"
            onPointerMove={onPlotPointerMove}
            onPointerDown={onPlotPointerDown}
            onPointerUp={onPlotPointerUp}
            onPointerCancel={() => { if (brush?.dragging) setBrush(null); }}
            onPointerLeave={() => {
              setHoverBucket(null);
              if (!hoverDotKey) setHoverTip(null);
              if (brush?.dragging) setBrush(null);
            }}
          >
            <defs>
              {(['redacted', 'logged'] as const).map((outcome) => (
                <pattern key={outcome} id={`${gradPrefix}-${outcome}`} width="6" height="6" patternUnits="userSpaceOnUse">
                  <rect width="6" height="6" fill={outcomeVar[outcome]} />
                  <path d="M-1 1L1 -1M0 6L6 0M5 7L7 5" stroke="var(--surface)" strokeWidth="1.5" />
                </pattern>
              ))}
            </defs>

            {/* Horizontal gridlines & y-axis labels */}
            {data.scale.ticks.map((tick) => {
              const y = yForFrac(tick.frac);
              return (
                <g key={`${tick.value}-${tick.frac}`}>
                  <line className="s-hero-gridline" x1={margin.left} y1={y} x2={plotBox.width - margin.right} y2={y} />
                  <text className="s-hero-axis-text" x={margin.left - 8} y={y + 4} textAnchor="end">
                    {formatCompact(tick.value)}
                  </text>
                </g>
              );
            })}

            {bands.map(({ outcome, area }) => (
              <path key={outcome} className="s-hero-band" d={area} style={{ d: `path("${area}")` } as CSSProperties}
                fill={outcome === 'redacted' || outcome === 'logged' ? `url(#${gradPrefix}-${outcome})` : outcomeVar[outcome]} />
            ))}
            {data.buckets.map((bucket) => (
              <rect key={bucket.startIso} className="s-hero-bucket-hit" data-hero-bucket={bucket.index}
                x={xForTime(bucket.start)} y={margin.top} width={Math.max(1, xForTime(bucket.end) - xForTime(bucket.start))} height={innerH}
                role="button" tabIndex={preview ? -1 : activeBucket === bucket.index ? 0 : -1}
                aria-label={`${bucket.title} · ${formatNumber(bucket.total)} ${pluralizeUnit(bucket.total, unit)}`}
                onFocus={() => { setActiveBucket(bucket.index); inspectBucket(bucket.index); }}
                onBlur={() => { setHoverBucket(null); setHoverTip(null); }}
                onClick={(event) => { if (event.detail === 0 && !preview) inspectBucket(bucket.index, true); }}
                onKeyDown={(event) => onBucketKeys(event, bucket.index)} />
            ))}

            {/* Brush selection overlay */}
            {brush && (() => {
              const x1 = xForTime(data.buckets[Math.min(brush.start, brush.end)].start);
              const x2 = xForTime(data.buckets[Math.max(brush.start, brush.end)].end);
              return (
                <rect
                  className="s-hero-brush-rect"
                  x={Math.min(x1, x2)}
                  y={margin.top}
                  width={Math.abs(x2 - x1)}
                  height={innerH}
                  rx="4"
                />
              );
            })()}

            {/* Active vertical crosshair */}
            {hoverBucket !== null && !brush?.dragging && (
              <line
                className="s-hero-crosshair"
                x1={xForBucket(hoverBucket)}
                y1={margin.top}
                x2={xForBucket(hoverBucket)}
                y2={margin.top + innerH}
              />
            )}

            {/* Leader line to the biggest stopped incident callout */}
            {callout && !preview && (
              <path
                className="s-hero-callout-line"
                d={`M${callout.dot.cx.toFixed(1)} ${(callout.dot.cy - callout.dot.r - 2).toFixed(1)} L${callout.anchorX.toFixed(1)} ${(callout.anchorY + 13).toFixed(1)}`}
              />
            )}

            {/* Overlaid incident dots (size = severity + flood halo, colour = outcome) */}
            {placedDots.map((dot, index) => {
              const isActive = hoverDotKey === dot.key || pinnedId === dot.key;
              const isFresh = dot.key === data.freshKey;
              return (
                <g
                  key={dot.key}
                  className={`s-hero-dot-group ${isFresh ? 'is-fresh' : ''}`}
                  data-hero-dot
                  data-hero-biggest-stop={dot.isBiggestStop || undefined}
                  data-outcome={dot.outcome}
                  data-active={isActive || undefined}
                  role="button"
                  tabIndex={!preview && dot.key === dotTabKey ? 0 : -1}
                  aria-label={`${isFresh ? 'New arrival: ' : ''}${dot.isBiggestStop ? 'Biggest stopped incident: ' : ''}${dot.title} · ${formatNumber(dot.attempts)} ${pluralizeUnit(dot.attempts, 'attempts')} · ${outcomeNames[dot.outcome]} · ${label(dot.severity)} risk`}
                  onPointerEnter={(event) => {
                    if (preview || brush?.dragging) return;
                    event.stopPropagation();
                    setHoverBucket(dot.bucketIndex);
                    setHoverDotKey(dot.key);
                    setHoverTip({ anchor: event.currentTarget, model: dotModel(dot), placement: 'top' });
                  }}
                  onPointerLeave={() => {
                    setHoverDotKey(null);
                    setHoverTip(null);
                  }}
                  onFocus={(event) => {
                    if (preview) return;
                    setActiveDot(dot.key);
                    setHoverBucket(dot.bucketIndex);
                    setHoverDotKey(dot.key);
                    setHoverTip({ anchor: event.currentTarget, model: dotModel(dot), placement: 'top' });
                  }}
                  onBlur={() => {
                    setHoverDotKey(null);
                    setHoverTip(null);
                  }}
                  onClick={(event) => {
                    if (preview) return;
                    event.stopPropagation();
                    pinDot(dot, event.currentTarget);
                  }}
                  onKeyDown={(event) => onDotKeys(event, index, dot)}
                >
                  {/* Generous >= 24px invisible hit target */}
                  <circle cx={dot.cx} cy={dot.cy} r={13} fill="transparent" />
                  {(dot.isFlood || dot.isBiggestStop) && (
                    <circle className="s-hero-dot-halo" cx={dot.cx} cy={dot.cy} r={dot.r + 5} />
                  )}
                  {/* The app's only glow: a ring that fades once around the newest arrival (VISUAL.md, moment 2). */}
                  {isFresh && <circle className="s-hero-fresh-ring" cx={dot.cx} cy={dot.cy} r={dot.r + 3} aria-hidden="true" />}
                  <circle className="s-hero-dot-core" cx={dot.cx} cy={dot.cy} r={isActive ? dot.r + 1.5 : dot.r} />
                </g>
              );
            })}

            {/* X-axis labels */}
            {xTicks.map((bucket) => (
              <text
                key={bucket.startIso}
                className="s-hero-axis-text"
                x={bucket.index === 0 ? xForTime(bucket.start) : bucket.index === bucketCount - 1 ? xForTime(bucket.end) : xForBucket(bucket.index)}
                y={plotBox.height - 5}
                textAnchor={bucket.index === 0 ? 'start' : bucket.index === bucketCount - 1 ? 'end' : 'middle'}
              >
                {bucket.axisLabel}{bucket.partial ? '*' : ''}
              </text>
            ))}
          </svg>

          {/* Biggest stopped incident annotation badge (clickable to pin popover) */}
          {callout && !preview && (
            <button
              type="button"
              className="s-hero-callout-btn"
              data-hero-callout
              style={{
                top: `${callout.anchorY}px`,
                ...(callout.placeLeft
                  ? { right: `${Math.max(10, plotBox.width - callout.anchorX)}px` }
                  : { left: `${Math.max(margin.left, callout.anchorX)}px` }),
              }}
              onClick={(event) => pinDot(callout.dot, event.currentTarget)}
            >
              <span className="s-hero-callout-dot" aria-hidden="true" />
              <strong>Biggest stop</strong>
              <span>
                {formatNumber(callout.dot.attempts)} {outcomeNames[callout.dot.outcome].toLowerCase()} → {callout.dot.tool}
              </span>
            </button>
          )}
        </div>
      )}

      {!pending && !error && !table && <div className="sr-only">{tableContent}</div>}
      {!!data.totalAttempts && <footer className="s-hero-foot">
        <div className="s-outcome-key" aria-label="Outcomes">
          <div>
            <strong>Stopped</strong>
            <ul className="s-outcome-legend">
              <li data-outcome="blocked"><span />Blocked</li>
              <li data-outcome="redacted"><span />Redacted</li>
            </ul>
          </div>
          <div>
            <strong>Delivery unconfirmed</strong>
            <ul className="s-outcome-legend">
              <li data-outcome="warned"><span />Warned</li>
              <li data-outcome="logged"><span />Logged</li>
            </ul>
          </div>
          <span className="s-hero-dot-key"><i aria-hidden="true" />Dots show selected incidents</span>
        </div>

        <div className="s-hero-legend-meta">
          {brushRange ? (
            <div className="s-hero-brush-bar" role="status">
              <span>
                {formatDay(brushRange.from.startIso)} {formatTime(brushRange.from.startIso)}–{formatDay(brushRange.until.endIso)} {formatTime(brushRange.until.endIso)} · {formatNumber(brushRange.total)} {pluralizeUnit(brushRange.total, unit)}
              </span>
              <Link to={inboxBase(bucketFilters(brushRange.from, brushRange.until))}>
                Filter Inbox <Icon name="arrow" />
              </Link>
              <button type="button" aria-label="Clear time selection" onClick={() => setBrush(null)}>
                <Icon name="close" />
              </button>
            </div>
          ) : (
            <>
              <span>Drag or use Shift + arrows to select a range</span>
            </>
          )}
        </div>
      </footer>}

      {!preview && (
        <ChartFloatingTooltip
          hover={hoverTip}
          pinned={pinnedTip}
          onClosePinned={() => {
            setPinnedTip(null);
            setPinnedId(null);
          }}
        />
      )}
    </section>
  );
}

export default defineWidget({
  type: 'hero-activity',
  title: 'Sensitive-data attempts over time',
  order: 0,
  category: 'Sensitive data',
  icon: 'insights',
  multiple: false,
  description: 'Live stacked outcome stream with incident dots, biggest-stop callout, and brush-to-filter.',
  sizes: { min: { w: 8, h: 6 }, default: { w: 12, h: 7 }, max: { w: 12, h: 10 } },
  presets: { S: { w: 8, h: 6 }, M: { w: 8, h: 7 }, L: { w: 12, h: 7 }, XL: { w: 12, h: 9 } },
  settings: heroSettings,
  useData: () => ({ activity: useActivity(), live: useLiveState() }),
  render: ({ activity, live }, { settings, setSetting, preview, width, height }) => {
    const range: HeroRange = settings.range === '7' || settings.range === '30' ? settings.range : '24h';
    const mode: HeroMode = settings.mode === 'incidents' ? 'incidents' : 'attempts';
    return (
      <HeroChartBody
        events={activity.data}
        pending={activity.isPending}
        error={activity.isError && !activity.data ? activity.error : null}
        retry={activity.refetch}
        range={range}
        mode={mode}
        setSetting={setSetting}
        preview={preview}
        cardWidth={width}
        cardHeight={height}
        stale={activity.isRefetchError || live.stale}
        updatedAt={Math.max(activity.dataUpdatedAt, live.lastSuccess)}
      />
    );
  },
});
