import { QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import {
  activityKey, activityOptions, alertOptions, fillActivity, fillAlerts, getProgress, partialNote, reviewKey, warmFor,
  type Progress, waitingForHistory,
} from '../src/sentinel/data';
import type { StoredEvent } from '../src/api/schema';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const ev = (n: number, daysAgo: number) => ({
  event_id: `e${n}`, seq: n, event_type: 'dlp_match', action_taken: 'blocked',
  occurred_at: iso(Date.now() - daysAgo * DAY), received_at: iso(Date.now() - daysAgo * DAY), dlp_matches: null,
});
const alert = (n: number) => ({ id: `a${n}`, status: 'new', event: ev(n, 0), reviewed_at: null });
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

/** Serves /events as pages by cursor "p2", "p3", …; each page is [events]. Returns the call log. */
function serve(pages: unknown[][], gate?: Promise<void>[]) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    const cursor = new URL(url, 'http://x').searchParams.get('cursor');
    const index = cursor ? Number(cursor.slice(1)) - 1 : 0;
    await gate?.[index];
    return Response.json({ items: pages[index], next_cursor: index + 1 < pages.length ? `p${index + 2}` : null });
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

it('has the first page in the cache while the next page is still on its way', async () => {
  let release!: () => void;
  const second = new Promise<void>((resolve) => { release = resolve; });
  serve([[ev(1, 0)], [ev(2, 1)]], [Promise.resolve(), second]);
  const cache = client();
  await cache.fetchQuery(activityOptions());
  expect(cache.getQueryData<StoredEvent[]>(activityKey)?.map((e) => e.event_id)).toEqual(['e1']);
  const filling = fillActivity(cache);
  await Promise.resolve();
  expect(getProgress(cache, 'activity')?.complete).toBe(false);
  release();
  await filling;
  expect(cache.getQueryData<StoredEvent[]>(activityKey)).toHaveLength(2);
});

it('paints each page of a full refresh only at the end, so a complete list never shrinks', async () => {
  serve([[ev(1, 0)], [ev(2, 9)]]);
  const cache = client();
  await cache.fetchQuery(activityOptions());
  await fillActivity(cache);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  serve([[ev(1, 0)], [ev(2, 9)]], [Promise.resolve(), gate]);
  const refresh = cache.fetchQuery({ ...activityOptions(), staleTime: 0 });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(cache.getQueryData<StoredEvent[]>(activityKey)).toHaveLength(2);
  release();
  await refresh;
  expect(cache.getQueryData<StoredEvent[]>(activityKey)).toHaveLength(2);
});

it('reads only the newest page and leaves the rest to the background', async () => {
  const calls = serve([[ev(1, 0)], [ev(2, 3)], [ev(3, 9)], [ev(4, 12)], [ev(5, 20)]]);
  const cache = client();
  const data = await cache.fetchQuery(activityOptions());
  expect(calls).toHaveLength(1);
  expect(data.map((e) => e.event_id)).toEqual(['e1']);
  expect(getProgress(cache, 'activity')).toMatchObject({ complete: false, cursor: 'p2' });
});

it('background paging completes and merges without duplicates', async () => {
  const calls = serve([[ev(1, 0)], [ev(2, 9)], [ev(3, 12), ev(2, 9)], [ev(4, 20)]]);
  const cache = client();
  await cache.fetchQuery(activityOptions());
  expect(calls).toHaveLength(1);
  await fillActivity(cache);
  expect(calls).toHaveLength(4);
  expect(cache.getQueryData<StoredEvent[]>(activityKey)?.map((e) => e.event_id)).toEqual(['e1', 'e2', 'e3', 'e4']);
  expect(getProgress(cache, 'activity')).toMatchObject({ complete: true, cursor: null });
});

it('runs one background chain however many callers ask', async () => {
  const calls = serve([[ev(1, 0)], [ev(2, 9)], [ev(3, 12)]]);
  const cache = client();
  await cache.fetchQuery(activityOptions());
  await Promise.all([fillActivity(cache), fillActivity(cache), fillActivity(cache)]);
  expect(calls).toHaveLength(3);
});

it('marks a failed background page as failed and keeps what loaded', async () => {
  serve([[ev(1, 0)], [ev(2, 9)], [ev(3, 12)]]);
  const cache = client();
  await cache.fetchQuery(activityOptions());
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"down"}', { status: 500 })));
  await fillActivity(cache);
  expect(getProgress(cache, 'activity')).toMatchObject({ complete: false, failed: true });
  expect(cache.getQueryData<StoredEvent[]>(activityKey)).toHaveLength(1);
});

it('warm-up and a consumer share one request chain', async () => {
  const calls = serve([[ev(1, 0)]]);
  const cache = client();
  warmFor(cache, '/');
  await cache.fetchQuery(activityOptions());
  expect(calls.filter((url) => url.startsWith('/api/events'))).toHaveLength(1);
});

it('starts the Home requests at once, without waiting for any answer', () => {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn((url: string) => { calls.push(url); return new Promise(() => {}); }));
  warmFor(client(), '/');
  expect(calls.map((url) => url.split('?')[0])).toEqual(expect.arrayContaining(['/api/events', '/api/alerts', '/api/ai-tools']));
});

it('reads only the first page of open alerts and reports that more exist', async () => {
  const calls = serve([[alert(1), alert(2)], [alert(3)]]);
  const cache = client();
  const list = await cache.fetchQuery(alertOptions('new'));
  expect(list).toHaveLength(2);
  expect(calls).toHaveLength(1);
  expect(getProgress(cache, 'alerts:new')).toMatchObject({ complete: false, cursor: 'p2' });
});

it('reads the remaining alert pages when the Inbox asks', async () => {
  const calls = serve([[alert(1)], [alert(2)], [alert(3)]]);
  const cache = client();
  await cache.fetchQuery(alertOptions('new'));
  await fillAlerts(cache, 'new');
  expect(calls).toHaveLength(3);
  expect(cache.getQueryData<{ id: string }[]>(reviewKey('new'))?.map((a) => a.id)).toEqual(['a1', 'a2', 'a3']);
  expect(getProgress(cache, 'alerts:new')?.complete).toBe(true);
});

it('a list with no further page is complete at once', async () => {
  serve([[alert(1)]]);
  const cache = client();
  await cache.fetchQuery(alertOptions('new'));
  expect(getProgress(cache, 'alerts:new')?.complete).toBe(true);
});

it('says "Partial: N of M days" only while less than the shown range has loaded', () => {
  const now = Date.now();
  const at = (days: number): Progress => ({ complete: false, cursor: 'c', oldest: iso(now - days * DAY) });
  expect(partialNote(at(10), 30, now)).toContain('Partial: 10 of 30 days');
  expect(partialNote(at(10), 7, now)).toBeNull();
  expect(partialNote({ ...at(10), complete: true }, 30, now)).toBeNull();
  expect(partialNote(undefined, 30, now)).toBeNull();
});

it('keeps a chart waiting until history covers its range, unless paging finished or failed', () => {
  const now = Date.now();
  const at = (days: number): Progress => ({ complete: false, cursor: 'c', oldest: iso(now - days * DAY) });
  expect(waitingForHistory(at(3), 7, now)).toBe(true); // first page reached back 3 days: a 7-day chart waits
  expect(waitingForHistory(at(10), 7, now)).toBe(false); // 7 days covered while more is still coming
  expect(waitingForHistory(at(10), 30, now)).toBe(true);
  expect(waitingForHistory({ ...at(3), failed: true }, 7, now)).toBe(false); // show what loaded, with the note
  expect(waitingForHistory({ ...at(3), complete: true, cursor: null }, 30, now)).toBe(false);
  expect(waitingForHistory(undefined, 7, now)).toBe(false); // no first page yet: the query's own pending covers it
});
