import type { ActionTaken, Severity, StoredEvent } from '../../../api/schema';
import { formatDay, formatDayLong, formatTime, toIso } from '../../../lib/format';
import { emptyOutcomes, incidents, incidentTitle, isSensitive, outcomes, toolName, wasStopped, type Incident } from '../../model';

import { chartRange, filterChartEvents, linearShare } from '../../weekly';

export type HeroRange = '24h' | '7' | '30';
export type HeroMode = 'attempts' | 'incidents';

export type HeroBucket = {
  index: number;
  partial: boolean;
  start: number;
  end: number;
  startIso: string;
  endIso: string;
  axisLabel: string;
  title: string;
  counts: Record<ActionTaken, number>;
  total: number;
  eventIds: string[];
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
  /** The newest fresh arrival's own mark (dot key), if one is live. */
  freshKey: string | null;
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
        { value: Math.round(ceiling / 2), frac: linearShare(Math.round(ceiling / 2), ceiling) },
        { value: 0, frac: 0 },
      ]
      : [{ value: ceiling, frac: 1 }, { value: 0, frac: 0 }];
    return {
      broken: false,
      ceiling,
      regularCeiling: ceiling,
      ticks,
      toFrac: (value) => linearShare(value, ceiling),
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
  freshIds?: ReadonlySet<string>,
): HeroDataset {
  const bounds = chartRange(range === '24h' ? range : Number(range), now);
  const windowStart = bounds.starts[0];
  const windowEnd = Date.parse(bounds.until);
  const buckets: HeroBucket[] = bounds.starts.map((start, index) => {
    const end = bounds.ends[index];
    const startIso = toIso(start);
    const endIso = toIso(end);
    const partial = bounds.partial && index === bounds.starts.length - 1;
    const day = formatDayLong(startIso);
    const title = range === '24h' ? `${day} · ${formatTime(startIso)}–${formatTime(endIso)}` : day;
    return {
      index, start, end, startIso, endIso, partial,
      axisLabel: range === '24h' ? formatTime(startIso) : formatDay(startIso),
      title: `${title} · Athens${partial ? ' · partial' : ''}`,
      counts: emptyOutcomes(), total: 0, eventIds: [],
    };
  });
  const windowMs = windowEnd - windowStart;
  const inWindow = filterChartEvents(events, [], new URLSearchParams({ scope: 'sensitive', from: bounds.from, until: bounds.until }));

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
    if (mode === 'attempts') buckets[idx].eventIds.push(event.event_id);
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
      buckets[idx].eventIds.push(...incident.entries.map(({ event }) => event.event_id));
      buckets[idx].counts[outcome]++;
      buckets[idx].total++;
    }
  }

  // Build overlaid incident dots, always keeping the biggest stopped incident and highest-severity incidents.
  const makeDot = (incident: Incident): HeroDot => {
    const lead = incident.lead.event;
    const ts = Date.parse(lead.occurred_at);
    const bucketIndex = bucketIndexFor(ts);
    const rawFrac = (ts - windowStart) / Math.max(1, windowMs);
    const xFrac = rawFrac;
    return {
      key: lead.event_id,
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
      occurredAt: lead.occurred_at,
    };
  };
  const allDots = grouped.map(makeDot);

  const stoppedDots = allDots.filter((dot) => dot.isStopped);
  const biggestStop = stoppedDots.sort((a, b) =>
    b.attempts - a.attempts
    || severityRank[b.severity] - severityRank[a.severity]
    || b.occurredAt.localeCompare(a.occurredAt),
  )[0] ?? null;

  if (biggestStop) biggestStop.isBiggestStop = true;

  let freshDot: HeroDot | undefined;
  let newestSequence = -1;
  if (freshIds?.size) {
    for (const incident of grouped) {
      for (const entry of incident.entries) {
        if (!freshIds.has(entry.event.event_id) || entry.event.seq <= newestSequence) continue;
        newestSequence = entry.event.seq;
        freshDot = makeDot({ ...incident, lead: entry });
      }
    }
  }
  // Reserve a visible dot for the latest eligible arrival and retain the biggest stop.
  const prioritized = [...allDots].sort((a, b) =>
    Number(b.isFlood) - Number(a.isFlood)
    || severityRank[b.severity] - severityRank[a.severity]
    || b.attempts - a.attempts
    || b.occurredAt.localeCompare(a.occurredAt),
  );
  const dots = [biggestStop, freshDot?.key !== biggestStop?.key ? freshDot : undefined].filter((dot): dot is HeroDot => !!dot);
  const seenBuckets = new Set(dots.map(({ bucketIndex }) => bucketIndex));
  for (const dot of prioritized) {
    if (seenBuckets.has(dot.bucketIndex) || dots.some(({ incident }) => incident.key === dot.incident.key)) continue;
    seenBuckets.add(dot.bucketIndex);
    dots.push(dot);
    if (dots.length >= 16) break;
  }
  dots.sort((a, b) => a.xFrac - b.xFrac);

  const totals = buckets.map((bucket) => bucket.total);
  const peakBucketIndex = totals.reduce((best, value, idx) => (value > totals[best] ? idx : best), 0);
  const scale = buildHeroScale(totals, false);

  const totalAttempts = inWindow.length;
  const stoppedPct = totalAttempts > 0 ? Math.round((stoppedAttempts / totalAttempts) * 100) : 0;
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
    freshKey: freshDot?.key ?? null,
  };
}

export const outcomeStackOrder: ActionTaken[] = [...outcomes];


/** Poll arrivals use a sequence watermark and retain only a bounded set for the live highlight. */
export function heroArrivals(events: StoredEvent[], previousSeq: number | null, updatedAt: number) {
  let maxSeq = previousSeq ?? 0;
  const recent: StoredEvent[] = [];
  for (const event of events) {
    maxSeq = Math.max(maxSeq, event.seq);
    if (previousSeq === null || event.seq <= previousSeq || !isSensitive(event)) continue;
    const received = Date.parse(event.received_at);
    if (received >= updatedAt - 60_000 && received <= updatedAt) recent.push(event);
  }
  recent.sort((a, b) => b.seq - a.seq);
  return { maxSeq, ids: new Set(recent.slice(0, 16).map(({ event_id }) => event_id)) };
}

// ---- R4: stacked daily areas -------------------------------------------------------------------------------------

export type Pt = { x: number; y: number };

/**
 * Monotone cubic interpolation (Fritsch-Carlson, the same curve as d3's curveMonotoneX), one cubic per interval,
 * so a curve never overshoots the data between two points. Returns the start point and one `C` command per interval.
 */
export function monotoneSegments(points: Pt[]): { start: string; segments: string[] } {
  const n = points.length;
  const f = (value: number) => value.toFixed(1);
  if (!n) return { start: '', segments: [] };
  const start = `M${f(points[0].x)} ${f(points[0].y)}`;
  if (n === 1) return { start, segments: [] };
  const dx = points.slice(1).map((p, i) => p.x - points[i].x);
  const slope = points.slice(1).map((p, i) => dx[i] === 0 ? 0 : (p.y - points[i].y) / dx[i]);
  const tangent = points.map((_, i) => {
    if (i === 0) return slope[0];
    if (i === n - 1) return slope[n - 2];
    if (slope[i - 1] * slope[i] <= 0) return 0; // a local extremum stays flat: no overshoot
    const w1 = 2 * dx[i] + dx[i - 1];
    const w2 = dx[i] + 2 * dx[i - 1];
    return (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i]);
  });
  const segments = dx.map((width, i) => {
    const a = points[i];
    const b = points[i + 1];
    return `C${f(a.x + width / 3)} ${f(a.y + tangent[i] * width / 3)} ${f(b.x - width / 3)} ${f(b.y - tangent[i + 1] * width / 3)} ${f(b.x)} ${f(b.y)}`;
  });
  return { start, segments };
}

export type CapScale = {
  ceiling: number;
  capped: boolean;
  /** Real value of the capped (today) bucket, when the axis was capped. */
  capValue: number | null;
  ticks: { value: number; frac: number }[];
  toFrac: (value: number) => number;
};

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Linear y scale for daily buckets. When the newest (partial) day is more than 2.5x the median of the other days,
 * the axis is capped at about 1.4x the largest other day and that day is drawn as a capped marker. No broken axis.
 */
export function capScale(totals: number[], lastIsPartial: boolean): CapScale {
  const others = lastIsPartial ? totals.slice(0, -1) : totals;
  const last = totals.at(-1) ?? 0;
  const mid = others.length >= 3 ? median(others) : 0;
  const capped = lastIsPartial && mid > 0 && last > 2.5 * mid;
  const ceiling = niceCeiling(capped ? Math.max(1, Math.max(...others) * 1.4) : Math.max(1, ...totals));
  const half = Math.round(ceiling / 2);
  const ticks = ceiling >= 4 ? [{ value: ceiling, frac: 1 }, { value: half, frac: half / ceiling }, { value: 0, frac: 0 }]
    : [{ value: ceiling, frac: 1 }, { value: 0, frac: 0 }];
  return { ceiling, capped, capValue: capped ? last : null, ticks, toFrac: (value) => Math.max(0, Math.min(1, value / ceiling)) };
}

/** Stopped attempts in the window against the window of the same length just before it; null when that earlier window is not covered by loaded events. */
export function stoppedDelta(events: StoredEvent[], range: HeroRange, now: number, loadedFrom: number | null) {
  if (range === '24h') return null;
  const days = Number(range);
  const current = chartRange(days, now);
  const from = Date.parse(current.from);
  const previousFrom = from - days * 86_400_000;
  if (loadedFrom === null || loadedFrom > previousFrom + 3_600_000) return null;
  let now_ = 0;
  let before = 0;
  for (const event of events) {
    if (!isSensitive(event) || !wasStopped(event)) continue;
    const time = Date.parse(event.occurred_at);
    if (time >= from) now_++;
    else if (time >= previousFrom) before++;
  }
  return { diff: now_ - before, before };
}
