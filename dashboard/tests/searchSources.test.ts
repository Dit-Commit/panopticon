import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client';
import { keys } from '../src/api/hooks';
import { demoAction } from '../src/sentinel/search/demo';
import { emptyResults, emptySections, sectionMap, parseRecents, recordRecent, selectedIndex } from '../src/sentinel/search/recents';
import { activityPageBudget, alertPageBudget, cacheIsComplete, coverageMessages, inventoryCoverage, loadPages, warmSearch } from '../src/sentinel/search/sources';

describe('search source coverage', () => {
  it.each([alertPageBudget, activityPageBudget])('stops on a %d-page budget and reports partial coverage', async (budget) => {
    const fetchPage = vi.fn(async (cursor: string | null) => {
      const next = Number(cursor ?? 0) + 1;
      return { items: [next], next_cursor: String(next) };
    });
    expect(await loadPages(budget, fetchPage)).toEqual({
      items: Array.from({ length: budget }, (_, index) => index + 1), coverage: 'partial',
    });
    expect(fetchPage).toHaveBeenCalledTimes(budget);
  });

  it('follows an opaque cursor and reports ready when the source is exhausted', async () => {
    const fetchPage = vi.fn(async (cursor: string | null) =>
      cursor ? { items: ['next'], next_cursor: null } : { items: ['first'], next_cursor: 'x+/%' });
    expect(await loadPages(6, fetchPage)).toEqual({ items: ['first', 'next'], coverage: 'ready' });
    expect(fetchPage.mock.calls).toEqual([[null], ['x+/%']]);
  });

  it('retains successful pages when a subsequent request fails', async () => {
    const fetchPage = vi.fn(async (cursor: string | null) => {
      if (cursor) throw new ApiError(500, 'Unavailable');
      return { items: [1, 2], next_cursor: 'next' };
    });
    expect(await loadPages(3, fetchPage)).toEqual({ items: [1, 2], coverage: 'partial' });
  });

  it('surfaces a first-page failure as an unavailable source', async () => {
    const error = new ApiError(500, 'Unavailable');
    await expect(loadPages(3, async () => { throw error; })).rejects.toBe(error);
    expect(inventoryCoverage({ isError: true, isPending: false })).toBe('unavailable');
  });

  it('keeps stale inventory visible with a partial-coverage announcement', () => {
    expect(inventoryCoverage({ data: [], isError: true, isPending: false })).toBe('partial');
  });

  it('reports partial, loading and unavailable sources by name', () => {
    expect(coverageMessages([
      { name: 'sensors', coverage: 'ready' }, { name: 'resolved alerts', coverage: 'partial' },
      { name: '30-day activity', coverage: 'partial' }, { name: 'people', coverage: 'loading' },
      { name: 'policies', coverage: 'unavailable' },
    ])).toEqual(['Loading · people', 'Partial coverage · resolved alerts, 30-day activity', 'Unavailable · policies']);
  });

  it('ends early on a repeated cursor', async () => {
    const fetchPage = vi.fn(async () => ({ items: [1], next_cursor: 'repeated' }));
    expect((await loadPages(6, fetchPage)).coverage).toBe('partial');
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('warms only people and tools and reuses the inventory cache on repeat hover', async () => {
    const client = new QueryClient();
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]));
    try {
      warmSearch(client);
      await vi.waitFor(() => expect(client.isFetching()).toBe(0));
      expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual(['/api/ai-tools', '/api/employees']);
      expect(client.getQueryData(keys.employees({}))).toEqual([]);
      expect(client.getQueryData(keys.aiTools)).toEqual([]);
      warmSearch(client);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      fetch.mockRestore();
      client.clear();
    }
  });
});

describe('search cache completeness', () => {
  const progress = (complete: boolean) => ({ complete, cursor: complete ? null : 'c', oldest: null });
  it('does not treat a cached list as complete while progressive loading is still filling it', () => {
    expect(cacheIsComplete([1], false, progress(false))).toBe(false);
    expect(cacheIsComplete([1], false, undefined)).toBe(false);
  });
  it('treats the cache as complete only when progress says so and nothing failed', () => {
    expect(cacheIsComplete([1], false, progress(true))).toBe(true);
    expect(cacheIsComplete([1], true, progress(true))).toBe(false);
    expect(cacheIsComplete(undefined, false, progress(true))).toBe(false);
  });
});

describe('search recents', () => {
  it('accepts up to eight unique bounded IDs from the current session format', () => {
    const ids = ['recent', 'recent', 6, '', 'x'.repeat(1025), ...Array.from({ length: 12 }, (_, i) => `page:${i}`)];
    expect(parseRecents(JSON.stringify({ ids, version: 1 }))).toEqual(['recent', ...Array.from({ length: 7 }, (_, i) => `page:${i}`)]);
  });

  it('ignores a recents schema version it does not recognize', () => {
    expect(parseRecents('{"version":2,"ids":["page:logs"]}')).toEqual([]);
  });

  it('rejects malformed or oversized stored data', () => {
    expect(parseRecents('{')).toEqual([]);
    expect(parseRecents(JSON.stringify({ version: 1, ids: ['x'.repeat(16384)] }))).toEqual([]);
  });

  it('writes IDs under a versioned sessionStorage key, newest first', () => {
    const setItem = vi.fn();
    vi.stubGlobal('sessionStorage', { setItem });
    try {
      expect(recordRecent(['page:logs', 'page:home'], 'page:home')).toEqual(['page:home', 'page:logs']);
      expect(setItem).toHaveBeenCalledWith('sentinel.search.recents', '{"version":1,"ids":["page:home","page:logs"]}');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resolves recent IDs in saved order and skips deleted items', () => {
    const one = { id: 'one' };
    const two = { id: 'two' };
    const byId = new Map([[one.id, one], [two.id, two]]);
    expect(emptyResults(['three', 'two'], byId, [one])).toEqual([two, one]);
  });

  it('preserves selection by stable ID after a cache refresh reorders results', () => {
    const items = [{ id: 'one' }, { id: 'two' }];
    expect(selectedIndex(items, 'two')).toBe(1);
    expect(selectedIndex([...items].reverse(), 'two')).toBe(0);
  });
});

describe('search demo command', () => {
  it('offers Hide demo data when the server reports demo data is visible', () => {
    expect(demoAction({ show_demo: true }, null, false, false)).toMatchObject({ title: 'Hide demo data', next: false });
  });

  it('offers Show demo data when the server reports demo data is hidden', () => {
    expect(demoAction({ show_demo: false }, null, false, false)).toMatchObject({ title: 'Show demo data', next: true });
  });

  it('explains the manual setup on a server without the endpoint', () => {
    const command = demoAction(undefined, new ApiError(404, 'Missing endpoint'), false, true);
    expect(command.next).toBeUndefined();
    expect(command.description).toContain('does not provide a live demo data switch');
    expect(command.description).toContain('sample environment');
  });

  it('distinguishes a transient settings error from an unsupported endpoint', () => {
    const command = demoAction(undefined, new ApiError(503, 'Try again'), false, false);
    expect(command.description).toContain('settings are unavailable');
    expect(command.retry).toBe(true);
  });

  it('disables the command while checking for demo switch support', () => {
    expect(demoAction(undefined, null, true, false).disabled).toBe(true);
  });
});

describe('empty-query sections', () => {
  const mk = (id: string) => ({ id });
  const a = mk('a'); const b = mk('b'); const c = mk('c'); const d = mk('d');
  const byId = new Map([a, b, c, d].map((item) => [item.id, item]));
  it('lists Recent first (newest first, at most 5), then Go to, then Actions', () => {
    const sections = emptySections(['c', 'a'], byId, [a, b], [c, d]);
    expect(Object.keys(sections)).toEqual(['Recent', 'Go to', 'Actions']);
    expect(sections.Recent).toEqual([c, a]);
    const many = Array.from({ length: 8 }, (_, n) => mk(`r${n}`));
    expect(emptySections(many.map(({ id }) => id), new Map(many.map((item) => [item.id, item])), [], []).Recent).toHaveLength(5);
  });
  it('does not repeat a recent item in the defaults', () => {
    const sections = emptySections(['c', 'a'], byId, [a, b], [c, d]);
    expect(sections['Go to']).toEqual([b]);
    expect(sections.Actions).toEqual([d]);
  });
  it('skips headings with the arrow keys because they are not options', () => {
    const options = Object.values(emptySections(['c'], byId, [a], [d])).flat().map(({ id }) => ({ id }));
    expect(options.map(({ id }) => id)).toEqual(['c', 'a', 'd']);
    expect(selectedIndex(options, 'a')).toBe(1);
  });
});

describe('section headings', () => {
  it('are shown for an empty query and hidden when a query is typed', () => {
    const sections = { Recent: [{ id: 'a' }], 'Go to': [{ id: 'b' }], Actions: [] };
    expect([...sectionMap(sections, false)]).toEqual([['a', 'Recent'], ['b', 'Go to']]);
    expect(sectionMap(sections, true).size).toBe(0);
  });
});
