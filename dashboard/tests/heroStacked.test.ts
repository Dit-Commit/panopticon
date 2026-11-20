import { describe, expect, it } from 'vitest';
import { capScale, monotoneSegments, stoppedDelta } from '../src/sentinel/widgets/modules/heroData';
import type { StoredEvent } from '../src/api/schema';

describe('monotone cubic segments', () => {
  const numbers = (segment: string) => segment.slice(1).split(' ').map(Number);
  it('never leaves the range of the two points it joins (no overshoot) even next to a spike', () => {
    const points = [0, 1, 2, 3, 4].map((x, i) => ({ x: x * 10, y: [10, 10, 2, 10, 10][i] }));
    const { segments } = monotoneSegments(points);
    segments.forEach((segment, i) => {
      const [, c1y, , c2y] = numbers(segment);
      const low = Math.min(points[i].y, points[i + 1].y);
      const high = Math.max(points[i].y, points[i + 1].y);
      expect(c1y).toBeGreaterThanOrEqual(low - 0.1);
      expect(c1y).toBeLessThanOrEqual(high + 0.1);
      expect(c2y).toBeGreaterThanOrEqual(low - 0.1);
      expect(c2y).toBeLessThanOrEqual(high + 0.1);
    });
  });
  it('returns one cubic per interval and nothing for a single point', () => {
    expect(monotoneSegments([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }]).segments).toHaveLength(2);
    expect(monotoneSegments([{ x: 0, y: 5 }]).segments).toEqual([]);
  });
});

describe('capped axis for a live burst today', () => {
  it('caps at about 1.4x the largest other day and keeps the real value for the label', () => {
    const scale = capScale([18, 22, 20, 19, 21, 120], true);
    expect(scale.capped).toBe(true);
    expect(scale.capValue).toBe(120);
    expect(scale.ceiling).toBeLessThanOrEqual(40);
    expect(scale.ceiling).toBeGreaterThanOrEqual(22 * 1.4);
    expect(scale.toFrac(120)).toBe(1);
  });
  it('does not cap when today is within 2.5x the median, or is not partial', () => {
    expect(capScale([20, 22, 20, 19, 21, 40], true).capped).toBe(false);
    expect(capScale([18, 22, 20, 19, 21, 120], false).capped).toBe(false);
  });
});

describe('stopped delta against the previous period', () => {
  const now = Date.parse('2026-11-20T12:00:00Z');
  const ev = (id: string, at: string, action: StoredEvent['action_taken'] = 'blocked') => ({
    event_id: id, occurred_at: at, received_at: at, event_type: 'dlp_match', seq: 1, agent_id: 's', hostname: 'h', employee_id: 'e', employee_name: 'E',
    department: 'Eng', source: 'extension', ai_tool: 'ChatGPT', domain: 'chatgpt.com', alert_id: null, severity: 'high', risk_score: 70,
    action_taken: action, dlp_matches: [{ category: 'iban', count: 1 }],
  }) as StoredEvent;
  const events = [ev('a', '2026-11-19T10:00:00Z'), ev('b', '2026-11-18T10:00:00Z'), ev('c', '2026-11-10T10:00:00Z'), ev('w', '2026-11-19T11:00:00Z', 'warned')];
  it('compares the last 7 days with the 7 before when history reaches back', () => {
    expect(stoppedDelta(events, '7', now, Date.parse('2026-10-25T00:00:00Z'))).toEqual({ diff: 1, before: 1 });
  });
  it('is null when the earlier period is not loaded, for 30 d and for 24 h', () => {
    expect(stoppedDelta(events, '7', now, Date.parse('2026-11-18T00:00:00Z'))).toBeNull();
    expect(stoppedDelta(events, '30', now, Date.parse('2026-10-01T00:00:00Z'))).toBeNull();
    expect(stoppedDelta(events, '24h', now, 0)).toBeNull();
  });
});

import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
void vi;
describe('arrival toast parts and countdown bar', () => {
  it('splits the toast into an outcome word, a headline and who', async () => {
    const { toastParts } = await import('../src/sentinel/liveActivity');
    const event = { action_taken: 'blocked', ai_tool: 'Mock AI', employee_name: 'Demo Workstation', dlp_matches: [{ category: 'iban', count: 1 }] } as StoredEvent;
    expect(toastParts(1, event)).toEqual({ outcome: 'Blocked', headline: 'IBAN → Mock AI', who: 'Demo Workstation' });
    expect(toastParts(3, event).outcome).toBe('3 stopped');
  });
  it('runs the countdown for the toast lifetime, pauses on hover or focus, and keeps the glass class names', () => {
    const css = readFileSync('src/sentinel/workspace.css', 'utf8');
    expect(css).toMatch(/\.s-toast-timer \{[^}]*animation: s-toast-countdown var\(--toast-ms, 6s\) linear forwards/);
    expect(css).toMatch(/\.s-live-toast:is\(:hover, :focus-within\) \.s-toast-timer \{ animation-play-state: paused/);
    const tsx = readFileSync('src/sentinel/LiveToast.tsx', 'utf8');
    expect(tsx).toContain('className="s-toast s-live-toast"');
    expect(tsx).toContain('TOAST_MS');
  });
});
