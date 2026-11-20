/**
 * The one live source of new events for the whole dashboard (VISUAL.md, cinematic moment 2).
 *
 * WorkspaceLayout bootstraps the 30-day activity history once (activityOptions), then this
 * source asks the server every 2 s for events above a `seq` watermark while the tab is
 * visible. Every widget reads the same cache and the same short-lived "fresh" set, so there
 * is exactly one poll chain no matter how many widgets are on screen.
 *
 * Rules (each has a test in tests/liveActivity.test.ts):
 * - drain every `next_cursor` page of a delta before advancing the watermark: the server sorts
 *   by occurred_at, not seq, so page one's maximum can skip the rest of a burst;
 * - dedupe by event_id (within a delta and across recent deltas);
 * - a failed page keeps the watermark and the data, marks the source stale and backs off;
 * - hidden tab: no requests; on return, one catch-up poll before the loop rearms;
 * - silent (merge without toasts or marks) after a long gap: laptop sleep, long hidden tab.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, ApiError, qs } from '../api/client';
import { keys } from '../api/hooks';
import type { EventPage, StoredEvent } from '../api/schema';
import { activityKey, activityOptions, activityFrom, fillActivity, FILL_DELAY_MS, reviewKey, useProgress } from './data';
import { dataCategories, dataName, outcomeNames, personName, wasStopped } from './model';

export const LIVE_INTERVAL_MS = 2_000;
/** A gap longer than this (sleep, long hidden tab) merges silently. */
export const LONG_GAP_MS = 60_000;
/** Backoff ceiling after repeated failures. */
export const MAX_BACKOFF_MS = 30_000;
/** How long the newest arrival keeps its own mark in the hero and Inbox. */
export const FRESH_MS = 8_000;
/** Arrivals within this window fold into one toast. */
export const GROUP_MS = 4_000;
/** The live toast closes this long after the last arrival (Marios, Fri 20: 6 s, like an Undo notice). */
export const TOAST_MS = 6_000;
/** Freshness by received_at: normal polls, and the catch-up after a short hidden spell. */
export const RECENT_MS = 60_000;
export const CATCH_UP_RECENT_MS = 20_000;

export type DeltaParams = { after_seq: number; from: string; cursor: string | null };
export type FetchPage = (params: DeltaParams, signal: AbortSignal) => Promise<EventPage>;

/** Follows every cursor with the same after_seq and from; returns deduped events above `after`. */
export async function drainDelta(fetchPage: FetchPage, after: number, from: string, signal: AbortSignal) {
  const byId = new Map<string, StoredEvent>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: EventPage = await fetchPage({ after_seq: after, from, cursor }, signal);
    for (const event of page.items) if (event.seq > after) byId.set(event.event_id, event);
    cursor = page.next_cursor;
    if (cursor) {
      if (cursors.has(cursor)) throw new ApiError(200, 'The server returned a repeated page cursor.');
      cursors.add(cursor);
    }
  } while (cursor);
  return [...byId.values()];
}

export type LiveBatch = {
  events: StoredEvent[];
  /** Merge only: no toast, no fresh mark. */
  silent: boolean;
  /** First poll after the tab came back. */
  catchUp: boolean;
  at: number;
};
export type LiveStatus = { stale: boolean; lastSuccess: number; failures: number };
export type Visibility = { hidden: () => boolean; subscribe: (listener: () => void) => () => void };

const documentVisibility: Visibility = {
  hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  subscribe: (listener) => {
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  },
};

export type LiveSourceOptions = {
  fetchPage: FetchPage;
  from: () => string;
  onBatch: (batch: LiveBatch) => void;
  onStatus?: (status: LiveStatus) => void;
  visibility?: Visibility;
  interval?: number;
  now?: () => number;
};

export class LiveSource {
  private watermark = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private controller: AbortController | undefined;
  private running = false;
  private inFlight = false;
  private failures = 0;
  private lastSuccess = 0;
  private hiddenSince: number | null = null;
  private pendingCatchUp = false;
  private delivered = new Set<string>();
  private unsubscribe: (() => void) | undefined;
  private readonly options: Required<Omit<LiveSourceOptions, 'onStatus'>> & Pick<LiveSourceOptions, 'onStatus'>;

  constructor(options: LiveSourceOptions) {
    this.options = { visibility: documentVisibility, interval: LIVE_INTERVAL_MS, now: Date.now, ...options };
  }

  get seq() { return this.watermark; }

  /** Starts after the silent bootstrap, from the highest seq the history holds. */
  start(watermark: number) {
    if (this.running) return;
    this.running = true;
    this.watermark = watermark;
    this.lastSuccess = this.options.now();
    this.unsubscribe = this.options.visibility.subscribe(() => this.onVisibility());
    if (this.options.visibility.hidden()) this.hiddenSince = this.options.now();
    else this.schedule(this.options.interval);
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.controller?.abort();
    this.unsubscribe?.();
  }

  /** Raise the watermark after a full history reload (never lowers it). */
  seed(seq: number) { this.watermark = Math.max(this.watermark, seq); }

  private onVisibility() {
    if (!this.running) return;
    if (this.options.visibility.hidden()) {
      this.hiddenSince = this.options.now();
      clearTimeout(this.timer);
      this.timer = undefined;
      return;
    }
    if (this.hiddenSince === null) return;
    this.pendingCatchUp = true;
    this.hiddenSince = null;
    clearTimeout(this.timer);
    if (!this.inFlight) void this.tick();
  }

  private schedule(delay: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), delay);
  }

  private async tick() {
    this.timer = undefined;
    if (!this.running || this.inFlight || this.options.visibility.hidden()) return;
    const { now, interval } = this.options;
    const catchUp = this.pendingCatchUp;
    this.pendingCatchUp = false;
    const started = now();
    const silent = started - this.lastSuccess > LONG_GAP_MS;
    this.inFlight = true;
    this.controller = new AbortController();
    try {
      const events = await drainDelta(this.options.fetchPage, this.watermark, this.options.from(), this.controller.signal);
      if (!this.running) return;
      const unseen = events.filter((event) => !this.delivered.has(event.event_id));
      for (const event of unseen) this.delivered.add(event.event_id);
      if (this.delivered.size > 2_000) this.delivered = new Set([...this.delivered].slice(-1_000));
      this.watermark = Math.max(this.watermark, ...events.map((event) => event.seq));
      this.failures = 0;
      this.lastSuccess = now();
      if (unseen.length) this.options.onBatch({ events: unseen, silent, catchUp, at: this.lastSuccess });
      this.options.onStatus?.({ stale: false, lastSuccess: this.lastSuccess, failures: 0 });
    } catch (error) {
      if (!this.running || (error instanceof DOMException && error.name === 'AbortError')) return;
      this.failures++;
      // A failed catch-up is retried as one.
      this.pendingCatchUp ||= catchUp;
      this.options.onStatus?.({ stale: true, lastSuccess: this.lastSuccess, failures: this.failures });
    } finally {
      this.inFlight = false;
    }
    if (!this.running || this.options.visibility.hidden()) return;
    if (this.pendingCatchUp && !this.failures) { void this.tick(); return; }
    this.schedule(Math.min(MAX_BACKOFF_MS, interval * 2 ** this.failures));
  }
}

/** Adds new events to the history by event_id and drops what fell out of the 30-day window. */
export function mergeActivity(history: StoredEvent[] | undefined, events: StoredEvent[], from: string) {
  const byId = new Map((history ?? []).map((event) => [event.event_id, event]));
  for (const event of events) byId.set(event.event_id, event);
  return [...byId.values()]
    .filter((event) => event.occurred_at >= from)
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.seq - a.seq);
}

export const maxSeq = (events: StoredEvent[] | undefined) => (events ?? []).reduce((top, event) => Math.max(top, event.seq), 0);

/** The events of a batch that deserve a mark: not silent and received recently. */
export function freshEvents(batch: LiveBatch) {
  if (batch.silent) return [];
  const window = batch.catchUp ? CATCH_UP_RECENT_MS : RECENT_MS;
  return batch.events.filter((event) => {
    const received = Date.parse(event.received_at);
    return received >= batch.at - window && received <= batch.at + 5_000;
  });
}

/** Toast-worthy: stopped (blocked or redacted) with a DLP category. */
export const toastEligible = (event: StoredEvent) => wasStopped(event) && !!event.dlp_matches?.length;

/** Short, singular names for one attempt (the toast); everything else uses dataName. */
const attemptNames: Record<string, string> = {
  iban: 'IBAN', api_key: 'API key', afm: 'AFM', amka: 'AMKA', credit_card: 'Card number', email: 'Email address',
  person_name: 'Person name', phone: 'Phone number',
};

export function attemptSummary(event: StoredEvent) {
  const first = dataCategories(event)[0] ?? 'sensitive_file';
  const category = attemptNames[first] ?? dataName(first);
  const tool = event.ai_tool || event.domain || 'an AI tool';
  const person = event.employee_name || event.hostname || personName(event);
  return `${category} to ${tool} · ${person}`;
}

/** The toast as two lines: a headline (outcome word + what went where) and a muted detail (who). */
export function toastParts(count: number, latest: StoredEvent) {
  const first = dataCategories(latest)[0] ?? 'sensitive_file';
  const category = attemptNames[first] ?? dataName(first);
  const tool = latest.ai_tool || latest.domain || 'an AI tool';
  const person = latest.employee_name || latest.hostname || personName(latest);
  return count === 1
    ? { outcome: outcomeNames[latest.action_taken], headline: `${category} → ${tool}`, who: person }
    : { outcome: `${count} stopped`, headline: `latest: ${category} → ${tool}`, who: person };
}

export type ArrivalToast = { id: number; count: number; latest: StoredEvent; text: string };

export function toastText(count: number, latest: StoredEvent) {
  return count === 1
    ? `${outcomeNames[latest.action_taken]}: ${attemptSummary(latest)}`
    : `${count} sensitive attempts stopped · Latest: ${attemptSummary(latest)}`;
}

// ---------------------------------------------------------------- shared live state

export type LiveState = {
  /** event_id → expiry (ms). */
  fresh: ReadonlyMap<string, number>;
  freshIds: ReadonlySet<string>;
  stale: boolean;
  lastSuccess: number;
  toast: ArrivalToast | null;
  announcement: string;
};

/** Holds fresh marks, the grouped toast and the stale flag; timers drive expiry. */
export class LiveStore {
  private state: LiveState = { fresh: new Map(), freshIds: new Set(), stale: false, lastSuccess: 0, toast: null, announcement: '' };
  private listeners = new Set<() => void>();
  private freshTimer: ReturnType<typeof setTimeout> | undefined;
  private groupTimer: ReturnType<typeof setTimeout> | undefined;
  private dismissTimer: ReturnType<typeof setTimeout> | undefined;
  private groupOpenUntil = 0;
  private toastCounter = 0;
  private held = false;
  constructor(private readonly now: () => number = Date.now) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  get = () => this.state;

  private set(patch: Partial<LiveState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  status(status: LiveStatus) {
    if (status.stale !== this.state.stale || status.lastSuccess !== this.state.lastSuccess) {
      this.set({ stale: status.stale, lastSuccess: status.lastSuccess });
    }
  }

  /** Marks the newest fresh event for FRESH_MS (one mark: the newest by seq). */
  arrive(events: StoredEvent[]) {
    if (!events.length) return;
    const now = this.now();
    const fresh = new Map([...this.state.fresh].filter(([, expiry]) => expiry > now));
    for (const event of events) fresh.set(event.event_id, now + FRESH_MS);
    this.set({ fresh, freshIds: new Set(fresh.keys()) });
    this.armFresh();
    const eligible = events.filter(toastEligible).sort((a, b) => a.seq - b.seq);
    if (eligible.length) this.group(eligible, now);
  }

  private armFresh() {
    clearTimeout(this.freshTimer);
    const next = Math.min(...this.state.fresh.values());
    if (!Number.isFinite(next)) return;
    this.freshTimer = setTimeout(() => {
      const now = this.now();
      const fresh = new Map([...this.state.fresh].filter(([, expiry]) => expiry > now));
      this.set({ fresh, freshIds: new Set(fresh.keys()) });
      this.armFresh();
    }, Math.max(0, next - this.now()));
  }

  private group(events: StoredEvent[], now: number) {
    const latest = events.at(-1)!;
    const current = this.state.toast;
    const folding = current && now < this.groupOpenUntil;
    const count = (folding ? current.count : 0) + events.length;
    const id = folding ? current.id : ++this.toastCounter;
    this.groupOpenUntil = now + GROUP_MS;
    this.set({ toast: { id, count, latest, text: toastText(count, latest) } });
    // One announcement per burst, when it has settled.
    clearTimeout(this.groupTimer);
    this.groupTimer = setTimeout(() => {
      const toast = this.state.toast;
      if (toast) this.set({ announcement: toast.text });
    }, GROUP_MS);
    this.armDismiss();
  }

  private armDismiss() {
    clearTimeout(this.dismissTimer);
    if (this.held) return;
    this.dismissTimer = setTimeout(() => this.dismiss(), TOAST_MS);
  }

  /** Keep the toast while it is hovered or focused. */
  hold(held: boolean) {
    this.held = held;
    if (held) clearTimeout(this.dismissTimer);
    else if (this.state.toast) this.armDismiss();
  }

  dismiss() {
    clearTimeout(this.dismissTimer);
    this.held = false;
    if (this.state.toast) this.set({ toast: null });
  }

  reset() {
    for (const timer of [this.freshTimer, this.groupTimer, this.dismissTimer]) clearTimeout(timer);
    this.groupOpenUntil = 0;
    this.held = false;
    this.state = { fresh: new Map(), freshIds: new Set(), stale: false, lastSuccess: 0, toast: null, announcement: '' };
  }
}

export const liveStore = new LiveStore();

export function useLiveState() {
  return useSyncExternalStore(liveStore.subscribe, liveStore.get, liveStore.get);
}

/** What WorkspaceLayout does with each batch: merge, refresh Open alerts once, mark, toast. */
export function applyBatch(client: QueryClient, batch: LiveBatch, from: string, store: LiveStore = liveStore) {
  client.setQueryData<StoredEvent[]>(activityKey, (history) => mergeActivity(history, batch.events, from));
  for (const event of batch.events) client.setQueryData(keys.event(event.event_id), event);
  const knownAlerts = new Set((client.getQueryData<{ id: string }[]>(reviewKey('new')) ?? []).map(({ id }) => id));
  if (batch.events.some((event) => event.alert_id && !knownAlerts.has(event.alert_id))) {
    void client.invalidateQueries({ queryKey: reviewKey('new') });
  }
  store.arrive(freshEvents(batch));
}

/** Mounted once, in WorkspaceLayout. */
export function useLiveActivity() {
  const client = useQueryClient();
  const history = useQuery(activityOptions());
  const ready = history.isSuccess;
  const progress = useProgress('activity');
  const incomplete = ready && !!progress && !progress.complete && !progress.failed;
  // The rest of the 30 days is read once the first screen is quiet (never in parallel with it).
  useEffect(() => {
    if (!incomplete) return;
    const timer = setTimeout(() => void fillActivity(client), FILL_DELAY_MS);
    return () => clearTimeout(timer);
  }, [client, incomplete]);
  useEffect(() => {
    if (!ready) return;
    const source = new LiveSource({
      fetchPage: ({ after_seq, from, cursor }, signal) => api<EventPage>(`/events${qs({ after_seq, from, limit: 200, cursor })}`, { signal }),
      from: activityFrom,
      onBatch: (batch) => applyBatch(client, batch, activityFrom()),
      onStatus: (status) => liveStore.status(status),
    });
    source.start(maxSeq(client.getQueryData<StoredEvent[]>(activityKey)));
    // A full reload of the history (demo mode, invalidation) only ever raises the watermark.
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && event.query.queryKey[1] === activityKey[1] && event.action.type === 'success') {
        source.seed(maxSeq(event.query.state.data as StoredEvent[] | undefined));
      }
    });
    return () => { unsubscribe(); source.stop(); };
  }, [client, ready]);
}

/** Inbox link for the exact attempt: its alert when it has one, else the event in Stopped today. */
export function attemptLink(event: StoredEvent) {
  if (event.alert_id) return `/alerts?${new URLSearchParams({ view: 'new', id: event.alert_id })}`;
  return `/alerts?${new URLSearchParams({ view: 'stopped', event: event.event_id })}`;
}
