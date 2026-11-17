/**
 * The mock data (npm run dev, the e2e tests) must look the same whatever time it is. db.ts builds
 * it once, when it loads, from seeded random numbers and the current clock.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Load the mock data fresh, as if the page were opened at `iso`. */
async function mockDataAt(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
  vi.resetModules();
  const mod = await import('../src/mocks/db');
  vi.useRealTimers();
  return mod;
}

afterEach(() => vi.useRealTimers());

// Every hour of one day (Athens is UTC+2 in November), plus a few other dates.
const MOMENTS = [
  ...Array.from({ length: 24 }, (_, h) => `2026-11-18T${String(h).padStart(2, '0')}:17:00Z`),
  '2026-11-16T09:00:00Z',
  '2026-12-31T23:59:00Z',
  '2027-03-01T12:30:00Z',
];

describe('mock MCP inventory', () => {
  it('is the same at any time of day, with servers both on and off the allow list', async () => {
    const shapes = new Set<string>();
    for (const at of MOMENTS) {
      const { db, mcpServersView } = await mockDataAt(at);
      const servers = mcpServersView();
      const list = db.policies.find((p) => p.scope === 'default')?.allowed_mcp_servers ?? [];
      const off = servers.filter((s) => ![s.name, s.transport !== 'stdio' ? s.target : ''].some((k) => k && list.includes(k.toLowerCase())));
      expect(servers.length, `servers at ${at}`).toBeGreaterThanOrEqual(5);
      expect(off.length, `servers off the allow list at ${at}`).toBeGreaterThanOrEqual(3);
      expect(servers.length - off.length, `servers on the allow list at ${at}`).toBeGreaterThanOrEqual(1);
      shapes.add(servers.map((s) => `${s.client}/${s.name}/${s.device_count}`).join(','));
    }
    expect(shapes.size, 'the inventory should not depend on the clock').toBe(1);
  });
});

describe('mock event history', () => {
  it('has the same events and alerts at any time of day (only their timestamps move)', async () => {
    const histories = new Set<string>();
    const alertCounts = new Set<number>();
    for (const at of MOMENTS) {
      const { db } = await mockDataAt(at);
      // What each event is, without when: sorted, because which day a time lands on may shift.
      const what = db.events.map((e) => [e.event_type, e.severity, e.action_taken, e.ai_tool, e.hostname, e.risk_score].join('/')).sort();
      histories.add(what.join('\n'));
      alertCounts.add(db.alerts.length);
      expect(db.alerts.some((a) => a.status === 'new'), `some open alerts at ${at}`).toBe(true);
    }
    expect(histories.size, 'the history should not depend on the clock').toBe(1);
    expect(alertCounts.size).toBe(1);
  });
});
