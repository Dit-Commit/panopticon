import { describe, expect, it } from 'vitest';
import {
  athensDateInputToUtc,
  athensStartOfDay,
  athensStartOfWeek,
  employeeLabel,
  formatBytes,
  formatCompact,
  formatDateTime,
  formatDayLong,
  label,
  riskLevel,
  sanctionedLabel,
  timeAgo,
  toIso,
  validDateInput,
} from '../src/lib/format';

// Review 2026-11-18: a bad date in a shared link used to throw (Invalid time value) and blank the app.
describe('bad dates never throw', () => {
  it('accepts only real calendar dates from a date input', () => {
    expect(validDateInput('2026-11-18')).toBe('2026-11-18');
    expect(validDateInput('2028-02-29')).toBe('2028-02-29');
    for (const bad of ['not-a-date', '2026-02-30', '2026-13-01', '2026-1-1', '', null, undefined, '2026-11-18T00:00']) {
      expect(validDateInput(bad)).toBeNull();
    }
  });

  it('formats an invalid date as a dash', () => {
    expect(formatDateTime('garbage')).toBe('—');
    expect(formatDayLong('2026-99-99')).toBe('—');
    expect(timeAgo('nope')).toBe('—');
  });
});

const at = (iso: string) => Date.parse(iso);

describe('Athens time (contract decision D8)', () => {
  it('starts "today" at 00:00 Athens in winter (UTC+2)', () => {
    expect(toIso(athensStartOfDay(at('2026-11-16T10:00:00Z')))).toBe('2026-11-15T22:00:00Z');
  });

  it('starts "today" at 00:00 Athens in summer (UTC+3)', () => {
    expect(toIso(athensStartOfDay(at('2026-07-01T10:00:00Z')))).toBe('2026-06-30T21:00:00Z');
  });

  it('treats 23:30 UTC as the next Athens day', () => {
    expect(toIso(athensStartOfDay(at('2026-11-16T23:30:00Z')))).toBe('2026-11-16T22:00:00Z');
  });

  it('steps over the October DST change by calendar day, not 24 h', () => {
    const sat = at('2026-10-24T12:00:00Z');
    expect(toIso(athensStartOfDay(sat, 1))).toBe('2026-10-24T21:00:00Z'); // Sun 25 Oct 00:00 EEST
    expect(toIso(athensStartOfDay(sat, 2))).toBe('2026-10-25T22:00:00Z'); // Mon 26 Oct 00:00 EET
  });

  it('starts the week on Monday', () => {
    // Sunday 22 Nov 2026 → Monday 16 Nov
    expect(toIso(athensStartOfWeek(at('2026-11-22T18:00:00Z')))).toBe('2026-11-15T22:00:00Z');
    // Monday itself
    expect(toIso(athensStartOfWeek(at('2026-11-16T08:00:00Z')))).toBe('2026-11-15T22:00:00Z');
  });

  it('reads <input type="date"> values as Athens dates', () => {
    expect(toIso(athensDateInputToUtc('2026-12-01'))).toBe('2026-11-30T22:00:00Z');
    expect(toIso(athensDateInputToUtc('2026-12-01', 1))).toBe('2026-12-01T22:00:00Z');
  });

  it('formats timestamps the contract way: UTC, seconds, Z', () => {
    expect(toIso(at('2026-11-16T10:00:00.123Z'))).toBe('2026-11-16T10:00:00Z');
  });
});

describe('relative time', () => {
  const now = at('2026-11-16T10:00:00Z');
  it.each([
    ['2026-11-16T09:59:55Z', 'just now'],
    ['2026-11-16T09:59:30Z', '30 s ago'],
    ['2026-11-16T09:58:00Z', '2 min ago'],
    ['2026-11-16T07:00:00Z', '3 h ago'],
    ['2026-11-12T10:00:00Z', '4 d ago'],
  ])('%s → %s', (iso, text) => expect(timeAgo(iso, now)).toBe(text));

  it('never shows a negative time for a sensor clock running fast', () => {
    expect(timeAgo('2026-11-16T10:05:00Z', now)).toBe('just now');
  });

  it('says "never" for no timestamp', () => expect(timeAgo(null, now)).toBe('never'));
});

describe('labels and numbers', () => {
  it('uses the same severity bands as the server', () => {
    expect([0, 24, 25, 49, 50, 74, 75, 100].map(riskLevel)).toEqual([
      'low', 'low', 'medium', 'medium', 'high', 'high', 'critical', 'critical',
    ]);
  });

  it('shows the contract rules for unknown values', () => {
    expect(employeeLabel(null)).toBe('Unknown employee');
    expect(sanctionedLabel(null)).toBe('Not in catalog');
    expect(sanctionedLabel(true)).toBe('Sanctioned');
  });

  it('turns enum values into readable labels', () => {
    expect(label('afm')).toBe('AFM');
    expect(label('dlp_match')).toBe('Sensitive data');
    expect(label('some_new_value')).toBe('Some new value');
  });

  it('formats sizes and counts', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(48_213)).toBe('47.1 KB');
    expect(formatCompact(1_284)).toBe('1,284');
    expect(formatCompact(12_900)).toBe('12.9K');
  });

  it('picks K or M after rounding, so a value just under a million reads 1M, not 1000K', () => {
    expect(formatCompact(9_999)).toBe('9,999');
    expect(formatCompact(10_000)).toBe('10K');
    expect(formatCompact(999_940)).toBe('999.9K');
    expect(formatCompact(999_960)).toBe('1M');
    expect(formatCompact(1_000_000)).toBe('1M');
    expect(formatCompact(4_240_000)).toBe('4.2M');
    expect(formatCompact(999_960_000)).toBe('1B');
    expect(formatCompact(1_500_000_000)).toBe('1.5B');
  });
});
