import { QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/api/client';
import { activityOptions, alertOptions, fillActivity, getProgress, shouldShowDemoMarker } from '../src/sentinel/data';

const validEvent = {
  event_id: 'event-1', seq: 1, event_type: 'taint_flow', action_taken: 'blocked',
  occurred_at: '2026-11-20T10:00:00Z', received_at: '2026-11-20T10:00:00Z', dlp_matches: null,
};
const page = (items: unknown[], next_cursor: string | null = null) => ({ items, next_cursor });
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function reply(json: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(json)));
}

afterEach(() => vi.unstubAllGlobals());

it('turns invalid JSON on an HTTP 200 into an ApiError', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>not JSON</html>', { status: 200 })));
  await expect(api('/events')).rejects.toMatchObject({ name: 'ApiError', status: 200, message: expect.stringContaining('invalid JSON') });
});

it('records a malformed event envelope as an activity query error', async () => {
  reply({ items: null, next_cursor: null });
  const cache = client();
  const query = activityOptions();
  await expect(cache.fetchQuery(query)).rejects.toBeInstanceOf(ApiError);
  expect(cache.getQueryState(query.queryKey)?.status).toBe('error');
});

it('rejects a malformed alert list pagination cursor at the fetch boundary', async () => {
  reply({ items: [], next_cursor: 27 });
  await expect(client().fetchQuery(alertOptions('new'))).rejects.toThrow('invalid list page');
});

it.each(['/agents', '/employees', '/ai-tools', '/mcp-servers', '/policies'])('rejects a null %s inventory', async (path) => {
  reply(null);
  await expect(api(path)).rejects.toThrow('invalid inventory list');
});

it('rejects an invalid tool discovery timestamp before chart code can format it', async () => {
  reply([{ name: 'Example tool', first_seen: 'invalid' }]);
  await expect(api('/ai-tools')).rejects.toThrow('invalid inventory list');
});

it('preserves last good activity data when a refresh contains a bad timestamp', async () => {
  const cache = client();
  const query = activityOptions();
  reply(page([validEvent]));
  await cache.fetchQuery(query);
  reply(page([{ ...validEvent, occurred_at: 'yesterday-ish' }]));
  await expect(cache.fetchQuery({ ...query, staleTime: 0 })).rejects.toThrow('invalid event or alert record');
  expect(cache.getQueryData(query.queryKey)).toEqual([validEvent]);
});

it('accepts a valid event page containing null DLP matches', async () => {
  const response = page([validEvent]);
  reply(response);
  await expect(api('/events')).resolves.toEqual(response);
});

it('rejects a bad timestamp in a directly opened event', async () => {
  reply({ ...validEvent, received_at: null });
  await expect(api('/events/event-1')).rejects.toThrow('invalid event or alert record');
});

it('stops paging if the next cursor repeats', async () => {
  reply(page([], 'same-cursor'));
  const cache = client();
  await cache.fetchQuery(activityOptions());
  await fillActivity(cache);
  expect(getProgress(cache, 'activity')).toMatchObject({ complete: false, failed: true });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('shows the demo marker when the server reports show_demo true', () => {
  expect(shouldShowDemoMarker({ show_demo: true }, [])).toBe(true);
});

it('shows the demo marker on an older server when demo sensors are present', () => {
  expect(shouldShowDemoMarker(undefined, [{ kind: 'extension' }, { kind: 'demo' }])).toBe(true);
});

it('honors the explicit server setting when demo data is off', () => {
  expect(shouldShowDemoMarker({ show_demo: false }, [{ kind: 'demo' }])).toBe(false);
});

it('withholds the demo marker when a legacy inventory contains only regular sensors', () => {
  expect(shouldShowDemoMarker(undefined, [{ kind: 'extension' }])).toBe(false);
});
