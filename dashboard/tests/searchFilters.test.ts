import { describe, expect, it } from 'vitest';
import { addFilters, compileFilters, filterLabel, makeFilter, parseFilters } from '../src/sentinel/search/filters';
import { imeKey, insertPastedText, searchInputLimit, searchText, shortcutKey } from '../src/sentinel/search/input';
import { highlight } from '../src/sentinel/search/highlight';
import { fold } from '../src/sentinel/search/fold';
import { buildIndex } from '../src/sentinel/search/index';
import { match } from '../src/sentinel/search/match';

describe('search filter parsing', () => {
  it('extracts colon filters while preserving the free text between them', () => {
    const input = parseFilters('bank dept:Finance tool:ChatGPT account today', true);
    expect(input.text).toBe('bank   account');
    expect(input.filters.map((filter) => filter.key)).toEqual(['dept:finance', 'tool:chatgpt', 'date:today']);
  });

  it('parses quoted Greek names as one accent-insensitive value', () => {
    const input = parseFilters('person:"Μαρία Γεώργιος" ', false);
    expect(input.filters).toEqual([{ field: 'person', key: 'person:maria georgios', value: 'Μαρία Γεώργιος' }]);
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

/** Shared with the server's search_fold() test (server/tests/api_dashboard_test.go): keep them in step. */
const foldCases: [string, string][] = [
  ['Μαρία', 'maria'], ['ΜΑΡΙΑ', 'maria'], ['Παπαδοπούλου', 'papadopoulou'], ['Γιώργος', 'giorgos'], ['Σοφία', 'sofia'],
  ['Ευάγγελος', 'evangelos'], ['Ελευθερία', 'eleftheria'], ['Ευστάθιος', 'efstathios'], ['Αντωνίου', 'antoniou'],
  ['Χρήστος', 'christos'], ['Ψαρράς', 'psarras'], ['Θεοδώρου', 'theodorou'], ['Λάμπρου', 'lamprou'], ['Κυριάκος', 'kyriakos'],
  ['Αλέξανδρος', 'alexandros'], ['ΑΦΜ', 'afm'], ['ΑΜΚΑ', 'amka'], ['Αϋπνία', 'aypnia'], ['πελάτες', 'pelates'],
  ['José Müller', 'jose muller'], ['FIN-LAPTOP-07', 'fin-laptop-07'],
];

describe('search across alphabets', () => {
  it('folds Greek to Latin like Greek passports (ELOT 743), and Latin to plain lowercase', () => {
    for (const [text, key] of foldCases) expect(fold(text).text, text).toBe(key);
  });

  it('finds a Latin-stored name typed in Greek and a Greek-stored name typed in Latin', () => {
    const index = buildIndex([
      { id: 'person:1', kind: 'Person', title: 'Maria Papadopoulou' },
      { id: 'person:2', kind: 'Person', title: 'Γιώργος Νικολάου' },
    ]);
    const titles = (query: string) => match(index, query, []).results.map(({ item }) => item.title);
    for (const query of ['μαρια', 'Μαρία', 'παπαδοπ', 'maria']) expect(titles(query), query).toEqual(['Maria Papadopoulou']);
    for (const query of ['giorgos', 'nikolaou', 'γιωργος', 'ΓΙΏΡΓΟΣ']) expect(titles(query), query).toEqual(['Γιώργος Νικολάου']);
  });

  it('highlights the matched letters in the original alphabet', () => {
    expect(highlight('Μαρία Παπαδοπούλου', 'maria')).toEqual([{ text: 'Μαρία', hit: true }, { text: ' Παπαδοπούλου', hit: false }]);
    expect(highlight('Maria Papadopoulou', 'παπαδ')).toEqual([{ text: 'Maria ', hit: false }, { text: 'Papad', hit: true }, { text: 'opoulou', hit: false }]);
    // θ is two letters in the key ("th") but one in the title.
    expect(highlight('Θεοδώρου', 'theo')).toEqual([{ text: 'Θεο', hit: true }, { text: 'δώρου', hit: false }]);
  });
});
