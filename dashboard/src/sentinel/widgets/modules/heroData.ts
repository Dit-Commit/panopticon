import type { ActionTaken, Severity, StoredEvent } from '../../../api/schema';
import { athensStartOfDay, athensStartOfHour, formatDay, formatDayLong, formatNumber, formatTime, toIso } from '../../../lib/format';
import { emptyOutcomes, incidents, incidentTitle, isSensitive, outcomes, toolName, wasStopped, type Incident } from '../../model';

export type HeroRange = '24h' | '7' | '30';
export type HeroMode = 'attempts' | 'incidents';

export type HeroBucket = {
  index: number;
  start: number;
  end: number;
  startIso: string;
  endIso: string;
  axisLabel: string;
  title: string;
  counts: Record<ActionTaken, number>;
  total: number;
  rawAttempts: number;
};

export type HeroDot = {
  key: string;
  incident: Incident;
  title: string;
  tool: string;
  severity: Severity;
  outcome: ActionTaken;
  attempts: number;
  bucketIndex: number;
  xFrac: number;
  isStopped: boolean;
  isFlood: boolean;
  isBiggestStop: boolean;
  occurredAt: string;
};

export type HeroScale = {
  broken: boolean;
  ceiling: number;
  regularCeiling: number;
  ticks: { value: number; frac: number }[];
  /** Maps a bucket total into normalized [0..1] plot height (0 = baseline, 1 = top). */
  toFrac: (value: number) => number;
  breakBand: [number, number] | null;
};

export type HeroDataset = {
  range: HeroRange;
  mode: HeroMode;
  windowStart: number;
  windowEnd: number;
  buckets: HeroBucket[];
  dots: HeroDot[];
  biggestStop: HeroDot | null;
  scale: HeroScale;
  totalAttempts: number;
  totalIncidents: number;
  stoppedAttempts: number;
  stoppedPct: number;
  peakBucketIndex: number;
  delta: {
    previousTotal: number;
    diff: number;
    pct: number | null;
    label: string;
    direction: 'up' | 'down' | 'flat';
  };
};

const severityRank: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1 };

function niceCeiling(value: number): number {
  if (value <= 1) return 1;
  if (value <= 4) return Math.ceil(value);
  const mag = 10 ** Math.floor(Math.log10(value));
  const scaled = value / mag;
  const nice = scaled <= 1.2 ? 1.2 : scaled <= 1.5 ? 1.5 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 3 ? 3 : scaled <= 4 ? 4 : scaled <= 5 ? 5 : scaled <= 6 ? 6 : scaled <= 8 ? 8 : 10;
  return Math.ceil(nice * mag);
}

export function buildHeroScale(totals: number[], allowBroken: boolean): HeroScale {
  const max = Math.max(1, ...totals);
  const nonZero = totals.filter((value) => value > 0).sort((a, b) => b - a);
  // Look at non-flood buckets (< 20% of peak) to detect when a burst flattens regular activity.
  const regularBuckets = nonZero.filter((value) => value < max * 0.2);
  const regularPeak = regularBuckets[0] ?? 0;
  const broken = allowBroken && regularBuckets.length >= 2 && regularPeak > 0 && max > regularPeak * 5 && max >= 50;

  if (!broken) {
    const ceiling = niceCeiling(max);
    const ticks = ceiling >= 4
      ? [
        { value: ceiling, frac: 1 },
        { value: Math.round(ceiling / 2), frac: 0.5 },
        { value: 0, frac: 0 },
      ]
      : [{ value: ceiling, frac: 1 }, { value: 0, frac: 0 }];
    return {
      broken: false,
      ceiling,
      regularCeiling: ceiling,
      ticks,
      toFrac: (value) => (value <= 0 ? 0 : Math.min(1, value / ceiling)),
      breakBand: null,
    };
  }

  // Smooth continuous log1p scale when a burst dwarfs baseline buckets — no broken-axis line in the middle.
  const regularCeiling = niceCeiling(Math.max(regularPeak, 5));
  const ceiling = niceCeiling(max);
  const k = Math.max(2, regularPeak * 0.65);
  const denom = Math.log1p(ceiling / k);

  const toFrac = (value: number) => {
    if (value <= 0) return 0;
    return Math.min(1, Math.log1p(value / k) / denom);
  };

  const rawTicks = [0, regularCeiling, niceCeiling(Math.sqrt(regularCeiling * ceiling)), ceiling];
  const uniqueTicks = Array.from(new Set(rawTicks)).sort((a, b) => b - a);
  // Keep ticks well-separated vertically (>= 16% apart) so labels never collide.
  const ticks: { value: number; frac: number }[] = [];
  for (const value of uniqueTicks) {
    const frac = toFrac(value);
    if (ticks.every((existing) => Math.abs(existing.frac - frac) >= 0.16)) {
      ticks.push({ value, frac });
    }
  }
  if (!ticks.some((t) => t.value === 0)) ticks.push({ value: 0, frac: 0 });

  return {
    broken: true,
    ceiling,
    regularCeiling,
    ticks,
    toFrac,
    breakBand: null,
  };
}

export function buildHeroData(
  events: StoredEvent[],
  range: HeroRange,
  mode: HeroMode,
  now = Date.now(),
): HeroDataset {
  const todayStart = athensStartOfDay(now, 0);
  const buckets: HeroBucket[] = [];
  let windowStart: number;
  let windowEnd: number;

  if (range === '24h') {
    const currentHour = athensStartOfHour(now);
    windowStart = currentHour - 23 * 3_600_000;
    windowEnd = currentHour + 3_600_000;
    for (let i = 0; i < 24; i++) {
      const start = windowStart + i * 3_600_000;
      const end = start + 3_600_000;
      const startIso = toIso(start);
      const endIso = toIso(end);
      const dayPrefix = start >= todayStart ? 'Today' : 'Yesterday';
      const hh = formatTime(startIso);
      const nextHh = formatTime(endIso);
      buckets.push({
        index: i,
        start,
        end,
        startIso,
        endIso,
        axisLabel: hh,
        title: `${dayPrefix} ${hh}–${nextHh}, Athens`,
        counts: emptyOutcomes(),
        total: 0,
        rawAttempts: 0,
      });
    }
  } else {
    const dayCount = range === '30' ? 30 : 7;
    windowStart = athensStartOfDay(now, -(dayCount - 1));
    windowEnd = athensStartOfDay(now, 1);
    for (let i = 0; i < dayCount; i++) {
      const start = athensStartOfDay(now, i - dayCount + 1);
      const end = athensStartOfDay(now, i - dayCount + 2);
      const startIso = toIso(start);
      const endIso = toIso(end);
      buckets.push({
        index: i,
        start,
        end,
        startIso,
        endIso,
        axisLabel: i === dayCount - 1 ? 'Today' : formatDay(startIso),
        title: `${formatDayLong(startIso)}, Athens`,
        counts: emptyOutcomes(),
        total: 0,
        rawAttempts: 0,
      });
    }
  }

  const windowMs = windowEnd - windowStart;
  const prevStart = windowStart - windowMs;
  const sensitiveEvents = events.filter(isSensitive);

  const inWindow: StoredEvent[] = [];
  let previousTotal = 0;

  for (const event of sensitiveEvents) {
    const ts = Date.parse(event.occurred_at);
    if (ts >= windowStart && ts < windowEnd) {
      inWindow.push(event);
    } else if (ts >= prevStart && ts < windowStart) {
      previousTotal++;
    }
  }

  const bucketIndexFor = (ts: number) => {
    for (let i = buckets.length - 1; i >= 0; i--) {
      if (ts >= buckets[i].start) return i;
    }
    return 0;
  };

  const grouped = incidents(inWindow.map((event) => ({ event })));
  let stoppedAttempts = 0;

  for (const event of inWindow) {
    const idx = bucketIndexFor(Date.parse(event.occurred_at));
    buckets[idx].rawAttempts++;
    if (wasStopped(event)) stoppedAttempts++;
    if (mode === 'attempts') {
      buckets[idx].counts[event.action_taken]++;
      buckets[idx].total++;
    }
  }

  if (mode === 'incidents') {
    for (const incident of grouped) {
      const idx = bucketIndexFor(Date.parse(incident.last));
      const outcome = incident.lead.event.action_taken;
      buckets[idx].counts[outcome]++;
      buckets[idx].total++;
    }
  }

  // Build overlaid incident dots, always keeping the biggest stopped incident and highest-severity incidents.
  const allDots: HeroDot[] = grouped.map((incident) => {
    const ts = Date.parse(incident.last);
    const bucketIndex = bucketIndexFor(ts);
    const rawFrac = (ts - windowStart) / Math.max(1, windowMs);
    const xFrac = Math.max(0.025, Math.min(0.975, rawFrac));
    const lead = incident.lead.event;
    return {
      key: incident.key,
      incident,
      title: incidentTitle(incident),
      tool: toolName(lead),
      severity: lead.severity,
      outcome: lead.action_taken,
      attempts: incident.entries.length,
      bucketIndex,
      xFrac,
      isStopped: wasStopped(lead),
      isFlood: incident.entries.length >= 10,
      isBiggestStop: false,
      occurredAt: incident.last,
    };
  });

  const stoppedDots = allDots.filter((dot) => dot.isStopped);
  const biggestStop = stoppedDots.sort((a, b) =>
    b.attempts - a.attempts
    || severityRank[b.severity] - severityRank[a.severity]
    || b.occurredAt.localeCompare(a.occurredAt),
  )[0] ?? null;

  if (biggestStop) biggestStop.isBiggestStop = true;

  // Keep at most 1 prominent dot per time bucket (always including biggestStop) so dots never pile up.
  const prioritized = [...allDots].sort((a, b) =>
    Number(b.isBiggestStop) - Number(a.isBiggestStop)
    || Number(b.isFlood) - Number(a.isFlood)
    || severityRank[b.severity] - severityRank[a.severity]
    || b.attempts - a.attempts
    || b.occurredAt.localeCompare(a.occurredAt),
  );
  const seenBuckets = new Set<number>();
  const dots: HeroDot[] = [];
  for (const dot of prioritized) {
    if (seenBuckets.has(dot.bucketIndex) && !dot.isBiggestStop) continue;
    seenBuckets.add(dot.bucketIndex);
    dots.push(dot);
    if (dots.length >= 16) break;
  }
  dots.sort((a, b) => a.xFrac - b.xFrac);

  const totals = buckets.map((bucket) => bucket.total);
  const peakBucketIndex = totals.reduce((best, value, idx) => (value > totals[best] ? idx : best), 0);
  const scale = buildHeroScale(totals, mode === 'attempts');

  const totalAttempts = inWindow.length;
  const stoppedPct = totalAttempts > 0 ? Math.round((stoppedAttempts / totalAttempts) * 100) : 0;
  const diff = totalAttempts - previousTotal;
  const pct = previousTotal > 0 ? Math.round((diff / previousTotal) * 100) : null;
  const periodName = range === '24h' ? 'prior 24 h' : range === '7' ? 'prior 7 d' : 'prior 30 d';
  const sign = diff > 0 ? '+' : diff < 0 ? '−' : '';
  const deltaLabel = previousTotal === 0
    ? totalAttempts > 0 ? `+${formatNumber(totalAttempts)} vs 0 in ${periodName}` : `0 vs ${periodName}`
    : pct !== null && Math.abs(pct) <= 400
      ? `${sign}${Math.abs(pct)}% vs ${periodName}`
      : `${sign}${formatNumber(Math.abs(diff))} vs ${periodName} (was ${formatNumber(previousTotal)})`;

  return {
    range,
    mode,
    windowStart,
    windowEnd,
    buckets,
    dots,
    biggestStop,
    scale,
    totalAttempts,
    totalIncidents: grouped.length,
    stoppedAttempts,
    stoppedPct,
    peakBucketIndex,
    delta: {
      previousTotal,
      diff,
      pct,
      label: deltaLabel,
      direction: diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat',
    },
  };
}

/** Monotone cubic Catmull-Rom / Fritsch-Carlson spline path for smooth, non-overshooting area streams. */
export function smoothLinePath(points: [number, number][]): string {
  if (!points.length) return '';
  if (points.length === 1) return `M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`;
  const n = points.length;
  const dxs: number[] = [];
  const dys: number[] = [];
  const ms: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = points[i + 1][0] - points[i][0];
    const dy = points[i + 1][1] - points[i][1];
    dxs.push(dx);
    dys.push(dy);
    ms.push(dx === 0 ? 0 : dy / dx);
  }
  const c1s: number[] = [ms[0]];
  for (let i = 0; i < dxs.length - 1; i++) {
    const m = ms[i];
    const mNext = ms[i + 1];
    if (m * mNext <= 0) {
      c1s.push(0);
    } else {
      const dx = dxs[i];
      const dxNext = dxs[i + 1];
      const common = dx + dxNext;
      c1s.push((3 * common) / ((common + dxNext) / m + (common + dx) / mNext));
    }
  }
  c1s.push(ms[ms.length - 1]);

  let d = `M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const dx = (x1 - x0) / 3;
    const cp1x = x0 + dx;
    const cp1y = y0 + c1s[i] * dx;
    const cp2x = x1 - dx;
    const cp2y = y1 - c1s[i + 1] * dx;
    d += ` C${cp1x.toFixed(1)} ${cp1y.toFixed(1)} ${cp2x.toFixed(1)} ${cp2y.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }
  return d;
}

export function stackedBandPath(top: [number, number][], bottom: [number, number][]): string {
  if (!top.length || top.length !== bottom.length) return '';
  const topLine = smoothLinePath(top);
  const revBottom = [...bottom].reverse();
  const bottomLine = smoothLinePath(revBottom);
  return `${topLine} L${revBottom[0][0].toFixed(1)} ${revBottom[0][1].toFixed(1)} ${bottomLine.slice(1)} Z`;
}

export const outcomeStackOrder: ActionTaken[] = [...outcomes];
