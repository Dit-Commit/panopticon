import { afterAll, beforeAll, expect, it } from 'vitest';
import { setupServer } from 'msw/node';
import type { EventPage } from '../src/api/schema';
import { drainDelta } from '../src/sentinel/liveActivity';

// The handlers read ?mock= from the page URL and resolve relative paths against it.
(globalThis as { location?: URL }).location = new URL('http://localhost/');
const { handlers } = await import('../src/mocks/handlers');
const { db, generateDemoArrival, live } = await import('../src/mocks/db');
const server = setupServer(...handlers);
beforeAll(() => { live.quiet = true; server.listen({ onUnhandledFrame: 'error' }); });
afterAll(() => { live.quiet = false; server.close(); });

const BASE = 'http://localhost/api';
const fetchPage = async ({ after_seq, from, cursor }: { after_seq: number; from: string; cursor: string | null }) => {
  const params = new URLSearchParams({ after_seq: String(after_seq), from, limit: '2' });
  if (cursor) params.set('cursor', cursor);
  return (await fetch(`${BASE}/events?${params}`)).json() as Promise<EventPage>;
};

it('the mock delta pages with cursors and drains to every new event', async () => {
  const top = Math.max(...db.events.map((e) => e.seq));
  const ids = Array.from({ length: 5 }, () => generateDemoArrival().event_id);
  const first = await fetchPage({ after_seq: top, from: '2000-01-01T00:00:00Z', cursor: null });
  expect(first.items).toHaveLength(2);
  expect(first.next_cursor).not.toBeNull();
  const all = await drainDelta(fetchPage, top, '2000-01-01T00:00:00Z', new AbortController().signal);
  expect(all.map((e) => e.event_id).sort()).toEqual([...ids].sort());
});

it('a demo arrival is a blocked IBAN to Mock AI from the demo workstation with an Open alert', () => {
  const event = generateDemoArrival();
  expect(event).toMatchObject({ action_taken: 'blocked', ai_tool: 'Mock AI', employee_name: 'Demo Workstation', dlp_matches: [{ category: 'iban', count: 1 }] });
  expect(db.alerts.find((alert) => alert.id === event.alert_id)?.status).toBe('new');
});
