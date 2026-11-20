import { normalize } from './filters';

/** Split a title into plain and matched parts for medium-weight emphasis. Case- and accent-insensitive (as the search is), whole-string offsets only. */
export type Piece = { text: string; hit: boolean };

export function highlight(title: string, query: string): Piece[] {
  const terms = [...new Set(normalize(query).split(' ').filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!terms.length) return [{ text: title, hit: false }];
  // Fold one character at a time (μαρια marks Μαρία) so offsets still line up with the title.
  const lower = [...title].map((char) => char.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ς', 'σ')).join('');
  if (lower.length !== title.length) return [{ text: title, hit: false }]; // special-casing changed offsets: skip rather than mis-mark
  const marked = new Array<boolean>(title.length).fill(false);
  for (const term of terms) {
    for (let at = lower.indexOf(term); at !== -1; at = lower.indexOf(term, at + term.length)) marked.fill(true, at, at + term.length);
  }
  const pieces: Piece[] = [];
  for (let i = 0; i < title.length; i++) {
    const last = pieces[pieces.length - 1];
    if (last && last.hit === marked[i]) last.text += title[i];
    else pieces.push({ text: title[i], hit: marked[i] });
  }
  return pieces;
}
