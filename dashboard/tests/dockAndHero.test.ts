import { describe, expect, it } from 'vitest';
import type { StoredEvent } from '../src/api/schema';
import { defaultDockState, dockStore, maxDockVisible, readDockState, visibleDockItems } from '../src/sentinel/dockStore';
import { buildHeroData, buildHeroScale } from '../src/sentinel/widgets/modules/heroData';

describe('dockStore', () => {
  it('never hides Home or Inbox and enforces the 7-item visible cap', () => {
    dockStore.resetForTest(defaultDockState());
    expect(dockStore.setVisible('home', false)).toBe(false);
    expect(dockStore.setVisible('inbox', false)).toBe(false);
    // Default has 6 visible; enabling 1 more reaches cap 7, enabling 8th fails.
    expect(dockStore.setVisible('logs', true)).toBe(true);
    expect(visibleDockItems(dockStore.get()).length).toBe(maxDockVisible);
    expect(dockStore.setVisible('mcp', true)).toBe(false);
  });

  it('reorders items, hides People, and resets cleanly', () => {
    dockStore.resetForTest(defaultDockState());
    expect(dockStore.setVisible('people', false)).toBe(true);
    dockStore.move('inbox', 0);
    const vis = visibleDockItems(dockStore.get()).map((item) => item.id);
    expect(vis[0]).toBe('inbox');
    expect(vis).not.toContain('people');

    const restore = dockStore.reset();
    expect(dockStore.isDefault()).toBe(true);
    restore();
    expect(visibleDockItems(dockStore.get())[0].id).toBe('inbox');
  });

  it('sanitizes malformed or cap-exceeding persisted dock state', () => {
    const parsed = readDockState(JSON.stringify({
      version: 1,
      order: ['inbox', 'home', 'tools', 'people', 'devices', 'policies', 'logs', 'mcp'],
      hidden: ['home'], // must be rejected because home is pinned
    }));
    expect(parsed.hidden).not.toContain('home');
    expect(visibleDockItems(parsed).length).toBeLessThanOrEqual(maxDockVisible);
  });
});

function makeEvent(id: string, occurred_at: string, action_taken: StoredEvent['action_taken'], severity: StoredEvent['severity'] = 'high', ai_tool = 'Demo Translator', source: StoredEvent['source'] = 'demo'): StoredEvent {
  return {
    event_id: id,
    seq: 1,
    agent_id: 'a-1',
    hostname: 'demo-workstation',
    employee_id: null,
    employee_name: 'Demo Workstation',
    department: 'Demo',
    occurred_at,
    received_at: occurred_at,
    source,
    event_type: 'dlp_match',
    ai_tool,
    domain: 'demo.example',
    action_taken,
    severity,
    risk_score: severity === 'critical' ? 88 : 65,
    dlp_matches: [{ category: 'iban', count: 1 }],
  };
}

describe('heroData', () => {
  it('activates a continuous log scale without a break band when one flood bucket dwarfs regular buckets', () => {
    const scale = buildHeroScale([2, 3, 1, 4, 2, 5, 560], true);
    expect(scale.broken).toBe(true);
    expect(scale.breakBand).toBeNull();
    // Baseline value 3 stays clearly visible (> 10% height) rather than < 1%.
    expect(scale.toFrac(3)).toBeGreaterThan(0.1);
    expect(scale.toFrac(560)).toBeGreaterThan(0.8);
  });

  it('builds 24h buckets, truthful totals, and identifies the biggest stopped incident', () => {
    const now = Date.parse('2026-11-19T21:30:00Z');
    const events: StoredEvent[] = [
      ...Array.from({ length: 15 }, (_, i) => makeEvent(`b-${i}`, '2026-11-19T20:15:00Z', 'blocked', 'critical', 'Demo Translator')),
      makeEvent('w-1', '2026-11-19T14:10:00Z', 'warned', 'high', 'ChatGPT', 'extension'),
      makeEvent('l-1', '2026-11-19T10:05:00Z', 'logged', 'medium', 'Claude', 'extension'),
    ];
    const data = buildHeroData(events, '24h', 'attempts', now);
    expect(data.buckets).toHaveLength(24);
    expect(data.totalAttempts).toBe(17);
    expect(data.stoppedAttempts).toBe(15);
    expect(data.stoppedPct).toBe(88);
    expect(data.biggestStop?.tool).toBe('Demo Translator');
    expect(data.biggestStop?.attempts).toBe(15);
    expect(data.biggestStop?.isBiggestStop).toBe(true);
  });
});
