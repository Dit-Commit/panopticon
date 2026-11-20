import { normalize } from './filters';
import { fold } from './fold';

/**
 * Split a title into plain and matched parts for medium-weight emphasis. Compares the way the search
 * does (case, accents and alphabet ignored: "maria" marks "Μαρία"), then maps each matched
 * character back to the title through fold's offsets.
 */
export type Piece = { text: string; hit: boolean };

export function highlight(title: string, query: string): Piece[] {
  const terms = [...new Set(normalize(query).split(' ').filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!terms.length) return [{ text: title, hit: false }];
  const { text: key, from } = fold(title);
  const marked = new Array<boolean>(title.length).fill(false);
  for (const term of terms) {
    for (let at = key.indexOf(term); at !== -1; at = key.indexOf(term, at + term.length)) {
      for (let i = at; i < at + term.length; i++) {
        const start = from[i];
        const char = String.fromCodePoint(title.codePointAt(start)!);
        marked.fill(true, start, start + char.length);
      }
    }
  }
  const pieces: Piece[] = [];
  for (let i = 0; i < title.length; i++) {
    const last = pieces[pieces.length - 1];
    if (last && last.hit === marked[i]) last.text += title[i];
    else pieces.push({ text: title[i], hit: marked[i] });
  }
  return pieces;
}
