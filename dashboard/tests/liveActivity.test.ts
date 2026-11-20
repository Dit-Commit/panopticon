import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventPage, StoredEvent } from '../src/api/schema';
import { activityKey, reviewKey } from '../src/sentinel/data';
import {
  applyBatch, attemptLink, drainDelta, FRESH_MS, freshEvents, GROUP_MS, LiveSource, TOAST_MS, LiveStore, LONG_GAP_MS, maxSeq, mergeActivity,
  toastText, type DeltaParams, type LiveBatch, type Visibility,
} from '../src/sentinel/liveActivity';

const T0 = Date.parse('2026-11-20T10:00:00Z');
const FROM = '2026-10-22T22:00:00Z';

function event(id: string, seq: number, extra: Partial<StoredEvent> = {}): StoredEvent {
  const at = new Date(Date.now()).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return {
    event_id: id, seq, event_type: 'dlp_match', action_taken: 'blocked', occurred_at: at, received_at: at,
    dlp_matches: [{ category: 'iban', count: 1 }], ai_tool: 'Mock AI', domain: 'mock-ai.local',
    employee_name: 'Demo Workstation', hostname: 'demo-linux-01', source: 'agent', severity: 'high', risk_score: 65, alert_id: null,
    ...extra,
  } as StoredEvent;
}

function visibility(): Visibility & { set: (hidden: boolean) => void } {
  let hidden = false;
  const listeners = new Set<() => void>();
  return {
    hidden: () => hidden,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    set: (value) => { hidden = value; listeners.forEach((listener) => listener()); },
  };
}

/** A fake server: `pages(after)` returns the pages the delta should see. */
function source(pages: (params: DeltaParams) => EventPage | Error, vis = visibility()) {
  const calls: DeltaParams[] = [];
  const batches: LiveBatch[] = [];
  const statuses: boolean[] = [];
  const live = new LiveSource({
    fetchPage: async (params) => {
      calls.push(params);
      const page = pages(params);
      if (page instanceof Error) throw page;
      return page;
    },
    from: () => FROM,
    onBatch: (batch) => batches.push(batch),
    onStatus: (status) => statuses.push(status.stale),
    visibility: vis,
    now: () => Date.now(),
  });
  return { live, calls, batches, statuses, vis };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); });
afterEach(() => { vi.useRealTimers(); });

describe('live source', () => {
  it('drains every cursor page of a burst before advancing the watermark', async () => {
    // occurred_at order puts the highest seq on the second page.
    const s = source(({ after_seq, cursor }) => after_seq !== 10 ? { items: [], next_cursor: null }
      : cursor === null ? { items: [event('a', 12), event('b', 11)], next_cursor: 'p2' } : { items: [event('c', 14), event('d', 13)], next_cursor: null });
    s.live.start(10);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(s.calls.map((call) => [call.after_seq, call.cursor, call.from])).toEqual([[10, null, FROM], [10, 'p2', FROM]]);
    expect(s.batches).toHaveLength(1);
    expect(s.batches[0].events.map((e) => e.event_id).sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(s.live.seq).toBe(14);
    s.live.stop();
  });

  it('delivers a repeated event_id once, within a delta and across deltas', async () => {
    let poll = 0;
    const s = source(({ cursor }) => {
      if (cursor === null) poll++;
      if (poll === 1) return cursor === null ? { items: [event('same', 5)], next_cursor: 'p2' } : { items: [event('same', 5)], next_cursor: null };
      return { items: [event('same', 5), event('next', 6)], next_cursor: null };
    });
    s.live.start(4);
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(s.batches.map((batch) => batch.events.map((e) => e.event_id))).toEqual([['same'], ['next']]);
    s.live.stop();
  });

  it('keeps the watermark and reports stale when a second page fails, then retries from it', async () => {
    let fail = true;
    const s = source(({ cursor }) => cursor === null ? { items: [event('a', 21)], next_cursor: 'p2' }
      : fail ? new Error('offline') : { items: [event('b', 22)], next_cursor: null });
    s.live.start(20);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(s.live.seq).toBe(20);
    expect(s.batches).toHaveLength(0);
    expect(s.statuses).toEqual([true]);
    fail = false;
    await vi.advanceTimersByTimeAsync(4_000); // one backoff step: 2 s × 2
    expect(s.calls.at(-2)).toMatchObject({ after_seq: 20, cursor: null });
    expect(s.batches[0].events.map((e) => e.event_id).sort()).toEqual(['a', 'b']);
    expect(s.live.seq).toBe(22);
    expect(s.statuses.at(-1)).toBe(false);
    s.live.stop();
  });

  it('sends no request while the tab is hidden and one catch-up on return', async () => {
    const s = source(() => ({ items: [], next_cursor: null }));
    s.live.start(1);
    s.vis.set(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.calls).toHaveLength(0);
    s.vis.set(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(s.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.calls).toHaveLength(2);
    s.live.stop();
  });

  it('marks the catch-up after a short hidden spell, and merges silently after a long one', async () => {
    let seq = 1;
    const s = source(({ after_seq }) => ({ items: after_seq < seq ? [event(`e${seq}`, seq)] : [], next_cursor: null }));
    s.live.start(1);
    s.vis.set(true);
    await vi.advanceTimersByTimeAsync(10_000);
    seq = 2;
    s.vis.set(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.batches.at(-1)).toMatchObject({ catchUp: true, silent: false });
    s.vis.set(true);
    await vi.advanceTimersByTimeAsync(LONG_GAP_MS + 5_000);
    seq = 3;
    s.vis.set(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.batches.at(-1)).toMatchObject({ catchUp: true, silent: true });
    s.live.stop();
  });

  it('merges silently after a long sleep while visible', async () => {
    const s = source(({ after_seq }) => ({ items: after_seq < 2 ? [event('late', 2)] : [], next_cursor: null }));
    s.live.start(1);
    // The laptop sleeps: the clock jumps without timers running.
    vi.setSystemTime(T0 + LONG_GAP_MS + 10_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(s.batches[0]).toMatchObject({ silent: true, catchUp: false });
    expect(freshEvents(s.batches[0])).toEqual([]);
    s.live.stop();
  });

  it('starts from the bootstrap watermark, so the history itself is never announced', async () => {
    const history = [event('old', 7), event('older', 3)];
    const s = source(({ after_seq }) => ({ items: [...history, event('new', 8)].filter((e) => e.seq > after_seq), next_cursor: null }));
    s.live.start(maxSeq(history));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(s.batches.map((batch) => batch.events.map((e) => e.event_id))).toEqual([['new']]);
    s.live.stop();
  });

  it('rejects a repeated cursor instead of looping', async () => {
    const fetchPage = vi.fn(async () => ({ items: [], next_cursor: 'loop' }));
    await expect(drainDelta(fetchPage, 0, FROM, new AbortController().signal)).rejects.toThrow('repeated page cursor');
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });
});

describe('merging into the activity history', () => {
  it('replaces by event_id, sorts newest first and prunes past the 30-day boundary', () => {
    const old = event('gone', 1, { occurred_at: '2026-10-01T00:00:00Z' });
    const kept = event('kept', 2, { occurred_at: '2026-11-19T00:00:00Z' });
    const merged = mergeActivity([old, kept], [event('kept', 2, { occurred_at: '2026-11-19T00:00:00Z', alert_id: 'x' }), event('new', 3)], FROM);
    expect(merged.map((e) => e.event_id)).toEqual(['new', 'kept']);
    expect(merged[1].alert_id).toBe('x');
  });

  it('refreshes the Open queue once per batch with unseen alerts', () => {
    const client = new QueryClient();
    client.setQueryData(activityKey, []);
    client.setQueryData(reviewKey('new'), [{ id: 'known' }]);
    const spy = vi.spyOn(client, 'invalidateQueries');
    const store = new LiveStore();
    applyBatch(client, { events: [event('a', 1, { alert_id: 'n1' }), event('b', 2, { alert_id: 'n2' })], silent: false, catchUp: false, at: Date.now() }, FROM, store);
    applyBatch(client, { events: [event('c', 3, { alert_id: 'known' }), event('d', 4)], silent: false, catchUp: false, at: Date.now() }, FROM, store);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(client.getQueryData<StoredEvent[]>(activityKey)?.map((e) => e.event_id)).toEqual(['d', 'c', 'b', 'a']);
    store.reset();
  });

  it('only marks events received recently, with a tighter window after a catch-up', () => {
    const at = Date.now();
    const recent = event('recent', 1, { received_at: new Date(at - 10_000).toISOString() });
    const minute = event('minute', 2, { received_at: new Date(at - 40_000).toISOString() });
    expect(freshEvents({ events: [recent, minute], silent: false, catchUp: false, at }).map((e) => e.event_id)).toEqual(['recent', 'minute']);
    expect(freshEvents({ events: [recent, minute], silent: false, catchUp: true, at }).map((e) => e.event_id)).toEqual(['recent']);
  });
});

describe('fresh marks and the grouped toast', () => {
  it('keeps a fresh mark for about 8 s', async () => {
    const store = new LiveStore();
    store.arrive([event('a', 1, { action_taken: 'warned' })]);
    expect(store.get().freshIds.has('a')).toBe(true);
    await vi.advanceTimersByTimeAsync(FRESH_MS - 1);
    expect(store.get().freshIds.has('a')).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(store.get().freshIds.size).toBe(0);
  });

  it('shows the first stopped sensitive attempt immediately', () => {
    const store = new LiveStore();
    store.arrive([event('a', 1)]);
    expect(store.get().toast?.text).toBe('Blocked: IBAN to Mock AI · Demo Workstation');
    store.reset();
  });

  it('folds arrivals within 4 s into one toast that names the latest', async () => {
    const store = new LiveStore();
    store.arrive([event('a', 1)]);
    const id = store.get().toast?.id;
    await vi.advanceTimersByTimeAsync(3_000);
    store.arrive([event('b', 2, { dlp_matches: [{ category: 'afm', count: 1 }] }), event('c', 3)]);
    expect(store.get().toast).toMatchObject({ id, count: 3, text: '3 sensitive attempts stopped · Latest: IBAN to Mock AI · Demo Workstation' });
    expect(store.get().toast?.latest.event_id).toBe('c');
    store.reset();
  });

  it('starts a new toast after the 4 s window', async () => {
    const store = new LiveStore();
    store.arrive([event('a', 1)]);
    const first = store.get().toast?.id;
    await vi.advanceTimersByTimeAsync(GROUP_MS + 1);
    store.arrive([event('b', 2, { action_taken: 'redacted' })]);
    expect(store.get().toast).toMatchObject({ count: 1, text: 'Redacted: IBAN to Mock AI · Demo Workstation' });
    expect(store.get().toast?.id).not.toBe(first);
    store.reset();
  });

  it('announces a burst once, after it settles', async () => {
    const store = new LiveStore();
    const announcements: string[] = [];
    store.subscribe(() => { const text = store.get().announcement; if (text && text !== announcements.at(-1)) announcements.push(text); });
    store.arrive([event('a', 1)]);
    await vi.advanceTimersByTimeAsync(1_000);
    store.arrive([event('b', 2)]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(announcements).toEqual([]);
    await vi.advanceTimersByTimeAsync(GROUP_MS);
    expect(announcements).toEqual(['2 sensitive attempts stopped · Latest: IBAN to Mock AI · Demo Workstation']);
    store.reset();
  });

  it('does not toast warned, logged or non-DLP arrivals', () => {
    const store = new LiveStore();
    store.arrive([event('w', 1, { action_taken: 'warned' }), event('t', 2, { event_type: 'taint_flow', dlp_matches: [] })]);
    expect(store.get().toast).toBeNull();
    expect(store.get().freshIds.size).toBe(2);
    store.reset();
  });

  it('stays while held and dismisses on request', async () => {
    const store = new LiveStore();
    store.arrive([event('a', 1)]);
    store.hold(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.get().toast).not.toBeNull();
    store.dismiss();
    expect(store.get().toast).toBeNull();
    store.reset();
  });

  it('closes the live toast 6 s after the last arrival', async () => {
    const store = new LiveStore();
    store.arrive([event('a', 1)]);
    await vi.advanceTimersByTimeAsync(TOAST_MS - 1);
    expect(store.get().toast).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(store.get().toast).toBeNull();
    expect(TOAST_MS).toBe(6_000);
  });

  it('dismisses itself after the burst has been quiet', async () => {
    const store = new LiveStore();
    store.arrive([event('a', 1)]);
    await vi.advanceTimersByTimeAsync(GROUP_MS + FRESH_MS);
    expect(store.get().toast).toBeNull();
  });

  it('opens the exact attempt: its alert, or the event in Stopped today', () => {
    expect(attemptLink(event('e1', 1, { alert_id: 'al1' }))).toBe('/alerts?view=new&id=al1');
    expect(attemptLink(event('e2', 2))).toBe('/alerts?view=stopped&event=e2');
    expect(toastText(1, event('k', 1, { dlp_matches: [{ category: 'api_key', count: 1 }], ai_tool: null, domain: 'chat.example' })))
      .toBe('Blocked: API key to chat.example · Demo Workstation');
  });
});
