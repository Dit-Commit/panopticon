import { describe, expect, it } from 'vitest';
import { addFilters, compileFilters, filterLabel, makeFilter, parseFilters } from '../src/sentinel/search/filters';
import { imeKey, insertPastedText, searchInputLimit, searchText, shortcutKey } from '../src/sentinel/search/input';
import { highlight } from '../src/sentinel/search/highlight';

describe('search filter parsing', () => {
  it('extracts colon filters while preserving the free text between them', () => {
    const input = parseFilters('bank dept:Finance tool:ChatGPT account today', true);
    expect(input.text).toBe('bank   account');
    expect(input.filters.map((filter) => filter.key)).toEqual(['dept:finance', 'tool:chatgpt', 'date:today']);
  });

  it('parses quoted Greek names as one accent-insensitive value', () => {
    const input = parseFilters('person:"Μαρία Γεώργιος" ', false);
    expect(input.filters).toEqual([{ field: 'person', key: 'person:μαρια γεωργιοσ', value: 'Μαρία Γεώργιος' }]);
  });

  it('keeps the open colon token available for autocomplete', () => {
    const input = parseFilters('tool:ChatGPT payment status:rev');
    expect(input.text).toBe('payment');
    expect(input.draft).toEqual({ field: 'status', value: 'rev', start: 21, end: 31 });
    expect(input.filters.map((filter) => filter.field)).toEqual(['tool']);
  });

  it('commits each supported status, outcome, sensor and date word', () => {
    const words = 'status:new status:reviewed status:dismissed outcome:blocked outcome:redacted outcome:warned outcome:logged sensor:edr sensor:agent sensor:extension today 7d 30d';
    expect(parseFilters(words, true).filters.map(filterLabel).join(' ')).toBe(words);
  });

  it('keeps invalid enums, empty filters and unknown colon words in the query', () => {
    const raw = 'owner:Maria status:closed sensor:demo outcome:sent person: https://chatgpt.com';
    expect(parseFilters(raw, true)).toMatchObject({ text: raw, filters: [] });
  });

  it('preserves an unfinished quote when pasting', () => {
    const input = parseFilters('person:"Maria Doe', true);
    expect(input).toMatchObject({ text: 'person:"Maria Doe', filters: [] });
  });

  it('round-trips a filter with quotes and backslashes in its value', () => {
    const chip = makeFilter('tool', 'Tool "A"\\B');
    expect(parseFilters(filterLabel(chip), true).filters).toEqual([chip]);
  });

  it('deduplicates chips by normalized value', () => {
    expect(addFilters([makeFilter('person', 'Μαρία')], [makeFilter('person', 'μαρια')])).toHaveLength(1);
  });

  it('applies multiple filters to the same set of facets', () => {
    const accepts = compileFilters(parseFilters('dept:Finance status:reviewed', true).filters, Date.now());
    expect(accepts({ dept: ['finance'], status: ['reviewed'] })).toBe(true);
    expect(accepts({ dept: ['finance'], status: ['new'] })).toBe(false);
  });

  it('starts today at Athens midnight on the spring clock-change date', () => {
    const accepts = compileFilters([makeFilter('date', 'today')], Date.parse('2026-03-29T13:00:00Z'));
    expect(accepts({ time: Date.parse('2026-03-28T22:00:00Z') })).toBe(true);
    expect(accepts({ time: Date.parse('2026-03-28T21:59:59Z') })).toBe(false);
  });

  it('combines date words by taking the narrower calendar window', () => {
    const now = Date.parse('2026-11-20T12:00:00Z');
    const accepts = compileFilters(parseFilters('7d 30d', true).filters, now);
    expect(accepts({ time: Date.parse('2026-11-13T22:00:00Z') })).toBe(true);
    expect(accepts({ time: Date.parse('2026-11-13T21:59:59Z') })).toBe(false);
  });
});

describe('search input', () => {
  it('passes the first character through the dock unchanged', () => {
    expect(searchText('Μ')).toMatchObject({ input: 'Μ', parsed: { text: 'Μ' } });
  });

  it('turns a complete pasted filter into a chip without a trailing space', () => {
    expect(searchText('customer dept:Finance', true)).toMatchObject({
      parsed: { text: 'customer' }, committed: [{ key: 'dept:finance' }],
    });
  });

  it('leaves an empty text field after the last word turns into a chip', () => {
    expect(searchText('status:new ').input).toBe('');
  });

  it('replaces only the selected range when pasting into the palette', () => {
    expect(insertPastedText('old bank', 'new', 0, 3)).toBe('new bank');
  });

  it('bounds text passed from the dock', () => {
    expect(searchText('a'.repeat(searchInputLimit + 25)).input).toHaveLength(searchInputLimit);
  });

  it('ignores confirmation keys while an IME composition is active', () => {
    expect(imeKey({ isComposing: false, keyCode: 13 }, true)).toBe(true);
    expect(imeKey({ isComposing: true, keyCode: 13 })).toBe(true);
  });

  it('recognizes the legacy IME confirmation key', () => {
    expect(imeKey({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(imeKey({ isComposing: false, keyCode: 13 })).toBe(false);
  });
});

describe('Greek search', () => {
  it('opens the palette with Ctrl+K while the Greek layout is active', () => {
    expect(shortcutKey({ key: 'κ', code: 'KeyK' })).toBe('k');
    expect(shortcutKey({ key: 'K', code: 'KeyK' })).toBe('k');
    // A Latin layout keeps its own letter (Dvorak's K sits on the physical V key).
    expect(shortcutKey({ key: 'k', code: 'KeyV' })).toBe('k');
  });

  it('reads the single-letter shortcuts on the Greek layout too (Inbox j/k/e/d, g then a page, u, Ctrl+Z)', () => {
    const greek: [string, string, string][] = [['ξ', 'KeyJ', 'j'], ['κ', 'KeyK', 'k'], ['ε', 'KeyE', 'e'], ['δ', 'KeyD', 'd'],
      ['γ', 'KeyG', 'g'], ['θ', 'KeyU', 'u'], ['ζ', 'KeyZ', 'z'], ['Ξ', 'KeyJ', 'j']];
    for (const [key, code, letter] of greek) expect(shortcutKey({ key, code })).toBe(letter);
    // Symbols and named keys pass through unchanged.
    expect(shortcutKey({ key: '/', code: 'Slash' })).toBe('/');
    expect(shortcutKey({ key: '?', code: 'Slash' })).toBe('?');
    expect(shortcutKey({ key: 'Enter', code: 'Enter' })).toBe('enter');
  });

  it('marks a match typed without accents, in capitals or with a final sigma', () => {
    expect(highlight('Μαρία Παπαδοπούλου', 'μαρια')).toEqual([{ text: 'Μαρία', hit: true }, { text: ' Παπαδοπούλου', hit: false }]);
    expect(highlight('Μαρία Παπαδοπούλου', 'ΠΑΠΑΔΟΠΟΥΛΟΥ')).toEqual([{ text: 'Μαρία ', hit: false }, { text: 'Παπαδοπούλου', hit: true }]);
    expect(highlight('Γιώργος Νικολάου', 'γιωργοσ')).toEqual([{ text: 'Γιώργος', hit: true }, { text: ' Νικολάου', hit: false }]);
  });
});
