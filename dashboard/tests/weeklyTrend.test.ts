import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const store = new Map<string, string>();
  Object.assign(globalThis, {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value), clear: () => store.clear() },
  });
});
import type { StoredEvent } from '../src/api/schema';
import { trendHeadline, weekDelta, weeklyTotals } from '../src/sentinel/widgets/modules/weeklyTrend';

// Friday 20 Nov 2026 12:00 UTC; the Athens week started Monday 16 Nov.
const now = Date.parse('2026-11-20T12:00:00Z');
const ev = (id: string, at: string, action: StoredEvent['action_taken'] = 'blocked'): StoredEvent => ({
  event_id: id, occurred_at: at, received_at: at, event_type: 'dlp_match', seq: 1, agent_id: 's', hostname: 'h', employee_id: 'e', employee_name: 'E',
  department: 'Eng', source: 'extension', ai_tool: 'ChatGPT', domain: 'chatgpt.com', alert_id: null, severity: 'high', risk_score: 70,
  action_taken: action, dlp_matches: [{ category: 'iban', count: 1 }],
});

describe('weekly trend', () => {
  it('ends with the current partial week and only includes weeks inside the loaded history', () => {
    const weeks = weeklyTotals([], now);
    expect(weeks.at(-1)!.current).toBe(true);
    expect(weeks.length).toBeGreaterThanOrEqual(2);
    expect(weeks.length).toBeLessThanOrEqual(9);
    expect(weeks.filter((week) => week.current)).toHaveLength(1);
  });
  it('splits a week by outcome', () => {
    const weeks = weeklyTotals([ev('a', '2026-11-17T10:00:00Z'), ev('b', '2026-11-18T10:00:00Z', 'warned')], now);
    expect(weeks.at(-1)!.counts).toEqual([1, 0, 1, 0]);
    expect(weeks.at(-1)!.total).toBe(2);
  });
  it('compares this week so far with the same stretch of last week, not the whole of it', () => {
    const events = [ev('a', '2026-11-17T10:00:00Z'), ev('b', '2026-11-18T10:00:00Z'),
      ev('c', '2026-11-10T10:00:00Z'), ev('late', '2026-11-15T10:00:00Z')];
    expect(weekDelta(events, now)).toEqual({ current: 2, previous: 1, diff: 1, known: true });
  });
  it('while history is partial, drops weeks that are not fully loaded and omits the delta', () => {
    const loadedFrom = Date.parse('2026-11-18T00:00:00Z'); // only this week's newest page has arrived
    const weeks = weeklyTotals([ev('a', '2026-11-19T10:00:00Z')], now, 9, 30, loadedFrom);
    expect(weeks).toHaveLength(1);
    expect(weeks[0].current).toBe(true);
    const delta = weekDelta([ev('a', '2026-11-19T10:00:00Z')], now, loadedFrom);
    expect(delta.known).toBe(false);
  });
  it('when history is complete, keeps every week and the delta', () => {
    expect(weeklyTotals([], now, 9, 30, 0).length).toBeGreaterThan(1);
    expect(weekDelta([], now, 0).known).toBe(true);
  });
  it('words the headline with a signed difference and omits it when unknown', () => {
    expect(trendHeadline(38, 12)).toBe('38 this week · +12 vs last week');
    expect(trendHeadline(5, -3)).toBe('5 this week · −3 vs last week');
    expect(trendHeadline(5, null)).toBe('5 this week');
  });
});
