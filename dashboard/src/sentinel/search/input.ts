import { parseFilters } from './filters';

export const searchInputLimit = 512;

export function searchText(text: string, paste = false) {
  const { rest, filters } = parseFilters(text.slice(0, searchInputLimit), paste);
  const input = filters.length && !rest.trim() ? '' : rest;
  return { input, committed: filters, parsed: parseFilters(input) };
}

export function insertPastedText(text: string, pasted: string, from: number | null, to: number | null) {
  return text.slice(0, from ?? 0) + pasted + text.slice(to ?? text.length);
}

/**
 * The key of a shortcut on any layout, lowercased: on Greek (or Cyrillic…) the K key reports 'κ', so a
 * non-Latin letter falls back to the physical key (KeyK → 'k'). Latin layouts keep their own letter, and
 * symbols and named keys ('/', '?', 'Enter') pass through.
 */
export function shortcutKey(event: { key: string; code: string }) {
  return /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
}

/** Some IMEs report 229 on the confirmation key even when isComposing is false. */
export function imeKey(event: { isComposing: boolean; keyCode: number }, composing = false) {
  return composing || event.isComposing || event.keyCode === 229;
}
