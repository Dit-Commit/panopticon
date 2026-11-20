import { athensStartOfDay } from '../../lib/format';
import { fold } from './fold';

export const fixedValues = {
  status: ['new', 'reviewed', 'dismissed'],
  outcome: ['blocked', 'redacted', 'warned', 'logged'],
  sensor: ['edr', 'agent', 'extension'],
} as const;

export type Field = 'dept' | 'tool' | 'person' | keyof typeof fixedValues;
type DateWord = 'today' | '7d' | '30d';
export type Facets = Partial<Record<Field, string[]>> & { time?: number };
export type SearchFilter = { field: Field | 'date'; value: string; key: string };
export type DraftFilter = { field: Field; value: string; start: number; end: number };
const fields = new Set<string>(['dept', 'tool', 'person', ...Object.keys(fixedValues)]);
const dateOffsets: Record<DateWord, number> = { today: 0, '7d': -6, '30d': -29 };

/** The comparison key for search: case, accents and alphabet ignored (see fold.ts), whitespace collapsed. */
export function normalize(text: string) {
  return fold(text).text.trim().replace(/\s+/g, ' ');
}

export function makeFilter(field: SearchFilter['field'], value: string): SearchFilter {
  return { field, value, key: `${field}:${normalize(value)}` };
}

export function filterLabel({ field, value }: SearchFilter) {
  return field === 'date' ? value : `${field}:${/[\s"\\]/.test(value) ? JSON.stringify(value) : value}`;
}

function unquote(value: string) {
  return value.replace(/^"/, '').replace(/"$/, '').replace(/\\(["\\])/g, '$1');
}

/** Commit delimited tokens while typing, or the final token as well on paste/Enter. */
export function parseFilters(text: string, commitLast = false) {
  const filters: SearchFilter[] = [];
  let draft: DraftFilter | undefined;
  let rest = '';
  let offset = 0;
  const tokens = /(?:[^\s"]+|"(?:\\.|[^"\\])*(?:"|$))+/g;
  for (const token of text.matchAll(tokens)) {
    const raw = token[0];
    const start = token.index;
    const end = start + raw.length;
    const complete = commitLast || end < text.length;
    const colon = raw.indexOf(':');
    const name = normalize(colon === -1 ? raw : raw.slice(0, colon));
    const field = name as Field;
    let filter: SearchFilter | undefined;
    if (colon >= 0 && fields.has(field)) {
      const rawValue = raw.slice(colon + 1);
      const value = unquote(rawValue).trim();
      const allowed = fixedValues[field as keyof typeof fixedValues] as readonly string[] | undefined;
      const balanced = !rawValue.startsWith('"') || /^"(?:\\.|[^"\\])*"$/.test(rawValue);
      if (!complete) draft = { field, value, start, end };
      else if (value && balanced && (!allowed || allowed.includes(normalize(value)))) filter = makeFilter(field, value);
    } else if (complete && colon === -1 && Object.hasOwn(dateOffsets, name)) {
      filter = makeFilter('date', name);
    }
    rest += text.slice(offset, start);
    if (filter) filters.push(filter);
    else rest += raw;
    offset = end;
  }
  rest += text.slice(offset);
  return { filters, draft, rest, text: (draft ? rest.slice(0, -(draft.end - draft.start)) : rest).trim() };
}

export function addFilters(existing: SearchFilter[], added: SearchFilter[]) {
  return Array.from(new Map([...existing, ...added].map((filter) => [filter.key, filter])).values());
}

export function compileFilters(filters: SearchFilter[], now: number) {
  const values: [Field, string][] = [];
  let since: number | undefined;
  for (const filter of filters) {
    if (filter.field === 'date') {
      const start = athensStartOfDay(now, dateOffsets[filter.value as DateWord]);
      since = Math.max(since ?? start, start);
    } else values.push([filter.field, normalize(filter.value)]);
  }
  return (facets: Facets) =>
    (since === undefined || (facets.time !== undefined && facets.time >= since && facets.time <= now))
    && values.every(([field, value]) => facets[field]?.includes(value));
}

export function normalizeFacets(facets: Facets): Facets {
  const normalized: Facets = { time: facets.time };
  for (const field of fields as Set<Field>) {
    if (facets[field]) normalized[field] = [...new Set(facets[field].map(normalize).filter(Boolean))];
  }
  return normalized;
}
