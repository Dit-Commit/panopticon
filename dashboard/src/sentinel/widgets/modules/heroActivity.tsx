import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import type { VirtualElement } from '@floating-ui/react';
import type { ActionTaken, Severity } from '../../../api/schema';
import { formatCompact, formatNumber, formatTime, label, useNow } from '../../../lib/format';
import { useActivity } from '../../data';
import { Icon } from '../../icons';
import { Metric } from '../../Metric';
import { outcomeNames, personName } from '../../model';
import { LoadError } from '../../presentation';
import { ChartFloatingTooltip, Tooltip, type ChartTooltipTarget } from '../../Tooltip';
import { formatChartTooltip, pluralizeUnit, type ChartTooltipModel } from '../../tooltipFormat';
import { activityLink } from '../../weekly';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget, type SettingField } from '../types';
import { buildHeroData, outcomeStackOrder, smoothLinePath, stackedBandPath, type HeroBucket, type HeroDot, type HeroMode, type HeroRange } from './heroData';
import './heroActivity.css';

const rangeOptions: { value: HeroRange; label: string; short: string }[] = [
  { value: '24h', label: 'Last 24 hours', short: '24 h' },
  { value: '7', label: 'Last 7 days', short: '7 d' },
  { value: '30', label: 'Last 30 days', short: '30 d' },
];

const modeOptions: { value: HeroMode; label: string; short: string }[] = [
  { value: 'attempts', label: 'All attempts', short: 'All attempts' },
  { value: 'incidents', label: 'Grouped incidents', short: 'Incidents' },
];

const heroSettings: SettingField[] = [
  { key: 'range', label: 'Time range', default: '24h', options: rangeOptions.map(({ value, label }) => ({ value, label })) },
  { key: 'mode', label: 'Series scale', default: 'attempts', options: modeOptions.map(({ value, label }) => ({ value, label })) },
];

const severityRadius: Record<Severity, number> = { critical: 6.5, high: 5.5, medium: 4.5, low: 3.5 };
const outcomeVar: Record<ActionTaken, string> = {
  blocked: 'var(--outcome-blocked)',
  redacted: 'var(--outcome-redacted)',
  warned: 'var(--outcome-warned)',
  logged: 'var(--outcome-logged)',
};

function virtualPoint(x: number, y: number): VirtualElement {
  return {
    getBoundingClientRect: () => ({
      width: 0,
      height: 0,
      x,
      y,
      top: y,
      left: x,
      right: x,
      bottom: y,
      toJSON: () => ({}),
    }),
  };
}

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
}) {
  const gradPrefix = useId().replace(/:/g, '');
  const now = useNow(30_000);
  const [table, setTable] = useState(false);
  const plotWrap = useRef<HTMLDivElement>(null);
  const [plotBox, setPlotBox] = useState({ width: Math.max(480, cardWidth - 36), height: 184 });
  const [hoverBucket, setHoverBucket] = useState<number | null>(null);
  const [hoverDotKey, setHoverDotKey] = useState<string | null>(null);
  const [hoverTip, setHoverTip] = useState<ChartTooltipTarget | null>(null);
  const [pinnedTip, setPinnedTip] = useState<ChartTooltipTarget | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [brush, setBrush] = useState<{ start: number; end: number; dragging: boolean } | null>(null);
  const seenKeys = useRef<Set<string>>(new Set());
  const [freshKeys, setFreshKeys] = useState<Set<string>>(new Set());

  useEffect(() => {
    const node = plotWrap.current;
    if (!node) return;
    const measure = () => {
      const w = Math.max(280, Math.round(node.clientWidth));
      const h = Math.max(136, Math.round(node.clientHeight));
      setPlotBox((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [table, pending, error]);

  const data = useMemo(
    () => buildHeroData(events ?? [], range, mode, now),
    [events, range, mode, now],
  );

  // Highlight newly arriving incidents on live polls.
  useEffect(() => {
    if (!data.dots.length) return;
    if (seenKeys.current.size === 0) {
      for (const dot of data.dots) seenKeys.current.add(dot.key);
      return;
    }
    const arrived: string[] = [];
    for (const dot of data.dots) {
      if (!seenKeys.current.has(dot.key)) {
        seenKeys.current.add(dot.key);
        arrived.push(dot.key);
      }
    }
    if (arrived.length) {
      setFreshKeys(new Set(arrived));
      const timer = window.setTimeout(() => setFreshKeys(new Set()), 800);
      return () => window.clearTimeout(timer);
    }
  }, [data.dots]);

  // Clear brush when range changes.
  useEffect(() => {
    setBrush(null);
    setPinnedTip(null);
    setPinnedId(null);
  }, [range, mode]);

  const margin = { top: 14, right: 16, bottom: 24, left: 42 };
  const innerW = Math.max(120, plotBox.width - margin.left - margin.right);
  const innerH = Math.max(80, plotBox.height - margin.top - margin.bottom);

  const bucketCount = data.buckets.length;
  const xForBucket = (index: number) =>
    bucketCount <= 1 ? margin.left + innerW / 2 : margin.left + (index / (bucketCount - 1)) * innerW;
  const xForFrac = (frac: number) => margin.left + frac * innerW;
  const yForFrac = (frac: number) => margin.top + (1 - frac) * innerH;

  // Build stacked area band geometry (smooth spline on total height; internal bands proportional to share).
  const bands = useMemo(() => {
    const cumulative: [number, number][][] = Array.from({ length: outcomeStackOrder.length + 1 }, () => []);
    for (let i = 0; i < data.buckets.length; i++) {
      const bucket = data.buckets[i];
      const x = xForBucket(i);
      const totalFrac = data.scale.toFrac(bucket.total);
      cumulative[0].push([x, yForFrac(0)]);
      let acc = 0;
      for (let s = 0; s < outcomeStackOrder.length; s++) {
        const val = bucket.counts[outcomeStackOrder[s]];
        acc += val;
        const share = bucket.total > 0 ? acc / bucket.total : 0;
        cumulative[s + 1].push([x, yForFrac(totalFrac * share)]);
      }
    }
    return outcomeStackOrder.map((outcome, s) => ({
      outcome,
      area: stackedBandPath(cumulative[s + 1], cumulative[s]),
      topLine: smoothLinePath(cumulative[s + 1]),
      hasData: data.buckets.some((bucket) => bucket.counts[outcome] > 0),
    }));
  }, [data, innerW, innerH]);

  const topContourPoints = useMemo<[number, number][]>(
    () => data.buckets.map((bucket, i) => [xForBucket(i), yForFrac(data.scale.toFrac(bucket.total))]),
    [data, innerW, innerH],
  );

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

  const biggestPlaced = placedDots.find((dot) => dot.isBiggestStop) ?? null;

  const inboxBase = (extra: Record<string, string> = {}) => activityLink({
    scope: 'sensitive',
    ...(range === '30' && { range: '30d' }),
    ...extra,
  });

  function bucketModel(bucket: HeroBucket): ChartTooltipModel {
    const stopped = bucket.counts.blocked + bucket.counts.redacted;
    const stoppedShare = bucket.total > 0 ? Math.round((stopped / bucket.total) * 100) : 0;
    const periodWord = range === '24h' ? 'in 24 h' : range === '7' ? 'this week' : 'in 30 days';
    const isPeak = bucket.index === data.peakBucketIndex && bucket.total > 0;
    const unit = mode === 'incidents' ? 'incidents' : 'attempts';
    const totalAll = mode === 'incidents' ? data.totalIncidents : data.totalAttempts;
    const context = bucket.total === 0
      ? `No sensitive ${unit} in this ${range === '24h' ? 'hour' : 'day'}`
      : isPeak
        ? `Busiest ${range === '24h' ? 'hour' : 'day'} ${periodWord} · ${stoppedShare}% stopped`
        : `${formatNumber(bucket.total)} of ${formatNumber(totalAll)} ${unit} ${periodWord} · ${stoppedShare}% stopped`;

    const filters = { from: bucket.startIso, until: bucket.endIso };
    return formatChartTooltip({
      title: bucket.title,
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
        filterHref: inboxBase({ ...filters, outcome: 'stopped' }),
        filterLabel: 'Filter stopped',
      } : undefined,
    });
  }

  function dotModel(dot: HeroDot): ChartTooltipModel {
    const lead = dot.incident.lead.event;
    const who = personName(lead);
    const eventHref = inboxBase({ event: lead.event_id });
    const toolHref = inboxBase({ tool: dot.tool });
    return formatChartTooltip({
      title: dot.title,
      subtitle: `${label(dot.severity)} risk · ${outcomeNames[dot.outcome]} · ${formatTime(dot.occurredAt)} Athens`,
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
    if (!rect) return 0;
    const rel = (clientX - rect.left - margin.left) / Math.max(1, innerW);
    const clamped = Math.max(0, Math.min(1, rel));
    return Math.round(clamped * (bucketCount - 1));
  }

  function onPlotPointerMove(event: PointerEvent<SVGSVGElement>) {
    if (preview) return;
    const idx = bucketAtClientX(event.clientX);
    if (brush?.dragging) {
      setBrush((prev) => (prev ? { ...prev, end: idx } : null));
      setHoverTip(null);
      return;
    }
    if (hoverDotKey) return;
    setHoverBucket(idx);
    const rect = plotWrap.current?.getBoundingClientRect();
    if (!rect) return;
    const [px, py] = topContourPoints[idx] ?? [xForBucket(idx), margin.top + innerH];
    setHoverTip({
      anchor: virtualPoint(rect.left + px, rect.top + Math.max(margin.top, py - 4)),
      model: bucketModel(data.buckets[idx]),
      placement: 'top',
    });
  }

  function onPlotPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (preview || event.button !== 0) return;
    if ((event.target as Element).closest('[data-hero-dot]')) return;
    const idx = bucketAtClientX(event.clientX);
    setBrush({ start: idx, end: idx, dragging: true });
  }

  function onPlotPointerUp(event: PointerEvent<SVGSVGElement>) {
    if (!brush?.dragging) return;
    const idx = bucketAtClientX(event.clientX);
    if (Math.abs(idx - brush.start) === 0) {
      // Single click on a bucket pins its inspector!
      setBrush(null);
      const bucket = data.buckets[idx];
      const model = bucketModel(bucket);
      if (!model.zero && model.actions && plotWrap.current) {
        const rect = plotWrap.current.getBoundingClientRect();
        const [px, py] = topContourPoints[idx] ?? [xForBucket(idx), margin.top + innerH];
        setHoverTip(null);
        setPinnedId(`bucket-${idx}`);
        setPinnedTip({
          anchor: virtualPoint(rect.left + px, rect.top + Math.max(margin.top, py - 4)),
          model,
          placement: 'top',
        });
      }
      return;
    }
    setBrush({ start: Math.min(brush.start, idx), end: Math.max(brush.start, idx), dragging: false });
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
      returnFocusTo: element instanceof HTMLElement ? element : null,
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
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const nodes = Array.from(plotWrap.current?.querySelectorAll<SVGGElement>('[data-hero-dot]') ?? []);
      const next = event.key === 'Home' ? 0
        : event.key === 'End' ? nodes.length - 1
          : Math.max(0, Math.min(nodes.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)));
      nodes[next]?.focus({ preventScroll: true });
    }
  }

  // Axis tick indices: clean, non-colliding x labels.
  const xTickStep = range === '24h' ? (innerW < 520 ? 6 : 4) : range === '30' ? (innerW < 520 ? 7 : 5) : 1;
  const xTicks = data.buckets.filter((_, i) => i === 0 || i === bucketCount - 1 || i % xTickStep === 0);

  // Active brush summary
  const brushRange = brush && !brush.dragging ? {
    from: data.buckets[brush.start],
    until: data.buckets[brush.end],
    total: data.buckets.slice(brush.start, brush.end + 1).reduce((acc, b) => acc + b.rawAttempts, 0),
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

  const periodNoun = range === '24h' ? 'in 24 h' : range === '7' ? 'in 7 days' : 'in 30 days';

  return (
    <section className="s-hero" data-tour="home-activity" aria-label="Sensitive-data attempts over time">
      <header className="s-hero-top">
        <div className="s-hero-headline">
          <div className="s-hero-kicker">
            <span className="s-hero-live"><i aria-hidden="true" />Live</span>
            <h2>Sensitive-data attempts over time</h2>
          </div>
          <div className="s-hero-figure-row">
            <span className="s-hero-figure">
              <Metric name={`hero-${range}`} value={data.totalAttempts} />
            </span>
            <span className="s-hero-figure-unit">
              {pluralizeUnit(data.totalAttempts, 'attempts')} {periodNoun}
            </span>
            {data.totalAttempts > 0 && (
              <span className="s-hero-stopped-pill">
                <i aria-hidden="true" />
                {data.stoppedPct}% stopped ({formatNumber(data.stoppedAttempts)})
              </span>
            )}
            <span className="s-hero-delta" data-dir={data.delta.direction}>
              {data.delta.label}
            </span>
            <span className="s-hero-subcount">
              · {formatNumber(data.totalIncidents)} {pluralizeUnit(data.totalIncidents, 'incidents')}
            </span>
          </div>
        </div>

        <div className="s-hero-controls">
          <div className="s-hero-seg" role="group" aria-label="Hero time range">
            {rangeOptions.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={range === opt.value}
                onClick={() => setSetting('range', opt.value)}
              >
                {opt.short}
              </button>
            ))}
          </div>

          <div className="s-hero-seg" role="group" aria-label="Hero scale mode">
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

          <div className="s-chart-actions">
            <Tooltip content={table ? 'View chart' : 'View as table'}>
              <button
                className="s-icon-button"
                type="button"
                aria-pressed={table}
                aria-label={table ? 'View chart' : 'View as table'}
                onClick={() => setTable((current) => !current)}
              >
                <Icon name={table ? 'insights' : 'table'} />
              </button>
            </Tooltip>
            <WidgetSettingsButton />
            <details
              className="s-chart-more"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector('summary')?.focus();
                }
              }}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
              }}
            >
              <Tooltip content="More chart actions">
                <summary className="s-icon-button" aria-label="More chart actions"><Icon name="more" /></summary>
              </Tooltip>
              <Link to={inboxBase()}>View in Inbox <Icon name="arrow" /></Link>
            </details>
          </div>
        </div>
      </header>

      {pending ? (
        <div className="s-analysis-empty s-chart-placeholder" role="status" aria-label="Loading activity stream">
          <div aria-hidden="true"><i /><i /><i /></div>
        </div>
      ) : error ? (
        <LoadError error={error} retry={retry} />
      ) : table ? (
        <div className="s-analysis-table" tabIndex={0} role="region" aria-label="Sensitive-data attempts data table">
          <table>
            <caption className="sr-only">Sensitive-data attempts by outcome over {periodNoun}</caption>
            <thead>
              <tr>
                <th scope="col">Time (Athens)</th>
                {outcomeStackOrder.map((o) => <th scope="col" key={o}>{outcomeNames[o]}</th>)}
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {data.buckets.map((bucket) => (
                <tr key={bucket.startIso}>
                  <th scope="row">{bucket.title}</th>
                  {outcomeStackOrder.map((o) => <td key={o}>{formatNumber(bucket.counts[o])}</td>)}
                  <td>{formatNumber(bucket.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="s-hero-plot-wrap" ref={plotWrap}>
          <svg
            className="s-hero-svg"
            viewBox={`0 0 ${plotBox.width} ${plotBox.height}`}
            role="img"
            aria-label={`Stacked outcome stream of ${formatNumber(data.totalAttempts)} sensitive-data attempts ${periodNoun}, ${data.stoppedPct}% stopped`}
            onPointerMove={onPlotPointerMove}
            onPointerDown={onPlotPointerDown}
            onPointerUp={onPlotPointerUp}
            onPointerLeave={() => {
              setHoverBucket(null);
              if (!hoverDotKey) setHoverTip(null);
              if (brush?.dragging) setBrush(null);
            }}
          >
            <defs>
              {outcomeStackOrder.map((outcome) => (
                <linearGradient key={outcome} id={`${gradPrefix}-${outcome}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={outcomeVar[outcome]} stopOpacity="0.28" />
                  <stop offset="100%" stopColor={outcomeVar[outcome]} stopOpacity="0.04" />
                </linearGradient>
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

            {/* Stacked smooth outcome area stream */}
            {bands.map((band) => band.hasData && (
              <g key={band.outcome}>
                <path d={band.area} fill={`url(#${gradPrefix}-${band.outcome})`} />
                <path className="s-hero-stream-top" d={band.topLine} stroke={outcomeVar[band.outcome]} />
              </g>
            ))}

            {/* Brush selection overlay */}
            {brush && (() => {
              const x1 = xForBucket(Math.min(brush.start, brush.end));
              const x2 = xForBucket(Math.max(brush.start, brush.end));
              return (
                <rect
                  className="s-hero-brush-rect"
                  x={Math.min(x1, x2)}
                  y={margin.top}
                  width={Math.max(4, Math.abs(x2 - x1))}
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
              const isFresh = freshKeys.has(dot.key);
              return (
                <g
                  key={dot.key}
                  className={`s-hero-dot-group ${isFresh ? 'is-fresh' : ''}`}
                  data-hero-dot
                  data-hero-biggest-stop={dot.isBiggestStop || undefined}
                  data-outcome={dot.outcome}
                  data-active={isActive || undefined}
                  role="button"
                  tabIndex={preview ? -1 : index === 0 ? 0 : -1}
                  aria-label={`${dot.isBiggestStop ? 'Biggest stopped incident: ' : ''}${dot.title} · ${formatNumber(dot.attempts)} ${pluralizeUnit(dot.attempts, 'attempts')} · ${outcomeNames[dot.outcome]} · ${label(dot.severity)} risk`}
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
                  <circle className="s-hero-dot-core" cx={dot.cx} cy={dot.cy} r={isActive ? dot.r + 1.5 : dot.r} />
                </g>
              );
            })}

            {/* X-axis labels */}
            {xTicks.map((bucket) => (
              <text
                key={bucket.startIso}
                className="s-hero-axis-text"
                x={xForBucket(bucket.index)}
                y={plotBox.height - 5}
                textAnchor={bucket.index === 0 ? 'start' : bucket.index === bucketCount - 1 ? 'end' : 'middle'}
              >
                {bucket.axisLabel}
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
              <strong>Biggest stop:</strong>
              <span>
                {formatNumber(callout.dot.attempts)} {outcomeNames[callout.dot.outcome].toLowerCase()} → {callout.dot.tool}
              </span>
            </button>
          )}
        </div>
      )}

      <footer className="s-hero-foot">
        <div className="s-outcome-key" aria-label="Outcomes">
          <div>
            <strong>Stopped</strong>
            <ul className="s-outcome-legend">
              <li data-outcome="blocked"><span />Blocked</li>
              <li data-outcome="redacted"><span />Redacted</li>
            </ul>
          </div>
          <div>
            <strong>Continued</strong>
            <ul className="s-outcome-legend">
              <li data-outcome="warned"><span />Warned</li>
              <li data-outcome="logged"><span />Logged</li>
            </ul>
          </div>
          <span className="s-hero-dot-key"><i aria-hidden="true" />Dot = incident (size = severity, halo = flood)</span>
        </div>

        <div className="s-hero-legend-meta">
          {brushRange ? (
            <div className="s-hero-brush-bar" role="status">
              <span>
                {brushRange.from.axisLabel}–{brushRange.until.axisLabel} · {formatNumber(brushRange.total)} {pluralizeUnit(brushRange.total, 'attempts')}
              </span>
              <Link to={inboxBase({ from: brushRange.from.startIso, until: brushRange.until.endIso })}>
                Filter Inbox <Icon name="arrow" />
              </Link>
              <button type="button" aria-label="Clear time selection" onClick={() => setBrush(null)}>
                <Icon name="close" />
              </button>
            </div>
          ) : (
            <>
              {data.scale.broken && <span className="s-broken-pill">Log scale</span>}
              <span>Drag to brush time range · Click any dot to inspect</span>
            </>
          )}
        </div>
      </footer>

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
  description: 'Live stacked outcome stream with incident dots, headline delta, biggest-stop callout, and brush-to-filter.',
  sizes: { min: { w: 8, h: 6 }, default: { w: 12, h: 7 }, max: { w: 12, h: 10 } },
  presets: { S: { w: 8, h: 6 }, M: { w: 8, h: 7 }, L: { w: 12, h: 7 }, XL: { w: 12, h: 9 } },
  settings: heroSettings,
  useData: () => useActivity(),
  render: (activity, { settings, setSetting, preview, width }) => {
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
      />
    );
  },
});
