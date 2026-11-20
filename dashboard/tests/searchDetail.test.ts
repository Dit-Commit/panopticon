import { describe, expect, it } from 'vitest';
import { detailLine } from '../src/sentinel/search/detail';
import type { SearchItem } from '../src/sentinel/search/index';

const uuid = '3f2b8c1e-5a4d-4e0b-9c7a-1d2e3f4a5b6c';
const base = { id: 'x', title: 'T' } as const;
const incident = (name: string | null, at: string) => ({
  ...base, kind: 'Incident', members: [{ event: { employee_name: name, hostname: 'laptop-1', occurred_at: at } }],
}) as unknown as SearchItem;

describe('search result detail line', () => {
  const now = Date.parse('2026-11-20T12:00:00Z');
  it('shows person and time for an incident', () => {
    expect(detailLine(incident('Maria Papadopoulou', '2026-11-20T10:00:00Z'), now)?.replace(/\s/g, ' ')).toBe('Maria Papadopoulou · 2 h ago');
  });
  it('falls back to the hostname when the incident has no person', () => {
    expect(detailLine(incident(null, '2026-11-20T11:59:00Z'), now)?.replace(/\s/g, ' ')).toBe('laptop-1 · 1 min ago');
  });
  it('prefers the item detail over its identifier', () => {
    expect(detailLine({ ...base, kind: 'Person', identifier: uuid, detail: 'Finance · risk 40' }, now)).toBe('Finance · risk 40');
  });
  it('never shows a UUID as the second line', () => {
    expect(detailLine({ ...base, kind: 'Policy', identifier: uuid }, now)).toBeUndefined();
  });
  it('still shows a readable identifier such as a domain', () => {
    expect(detailLine({ ...base, kind: 'AI tool', identifier: 'chatgpt.com' }, now)).toBe('chatgpt.com');
  });
});
