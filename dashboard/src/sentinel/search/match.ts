import { compileFilters, makeFilter, normalize, type DraftFilter, type SearchFilter } from './filters';
import { metadataSeparator, type SearchIndex, type SearchItem, type SearchText } from './index';

export const resultLimit = 12;
const incidentLimit = 4;
type Candidate = { item: SearchItem; score: number; members?: SearchItem['members'] };

/** A single insertion, deletion, replacement or adjacent transposition. */
function oneEdit(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length && a[i] === b[i + 1] && a[i + 1] === b[i]) i += 2;
  else if (a.length === b.length) i++;
  return a.slice(i + Number(a.length > b.length)) === b.slice(i + Number(b.length > a.length));
}

function termScorer(term: string, vocabulary: SearchIndex['wordsByLength']) {
  // Compare each distinct token at most once, even if thousands of rows share it.
  const fuzzy = new Set<string>();
  if (term.length >= 4) {
    for (let length = term.length - 1; length <= term.length + 1; length++) {
      for (const word of vocabulary.get(length) ?? []) {
        if (word !== term && oneEdit(term, word)) fuzzy.add(word);
      }
    }
  }
  const isNear = (word: string) => fuzzy.has(word);
  return ({ title, primaryWords, metadata, words }: SearchText) => {
    if (title.includes(term)) return 100;
    if (metadata.includes(term)) return 60;
    if (!fuzzy.size) return 0;
    if (primaryWords.some(isNear)) return 47;
    return words.some(isNear) ? 12 : 0;
  };
}

function compare(a: Candidate, b: Candidate) {
  return b.score - a.score || Number(a.item.kind === 'Incident') - Number(b.item.kind === 'Incident')
    || a.item.title.localeCompare(b.item.title) || a.item.id.localeCompare(b.item.id);
}

function insert(list: Candidate[], candidate: Candidate) {
  if (list.length === resultLimit && compare(candidate, list[list.length - 1]) >= 0) return;
  const at = list.findIndex((entry) => compare(candidate, entry) < 0);
  list.splice(at === -1 ? list.length : at, 0, candidate);
  if (list.length > resultLimit) list.pop();
}

function ranker(phrase: string, vocabulary: SearchIndex['wordsByLength']) {
  const scorers = [...new Set(phrase.split(' '))].map((term) => termScorer(term, vocabulary));
  const exactMetadata = metadataSeparator + phrase + metadataSeparator;
  return (entry: SearchText) => {
    if (entry.title === phrase) return 1000;
    if (entry.title.startsWith(phrase)) return 800;
    if (entry.title.includes(phrase)) return 700;
    if (entry.metadata.includes(exactMetadata)) return 400;
    let total = 0;
    for (const score of scorers) {
      const term = score(entry);
      if (!term) return 0;
      total += term;
    }
    return total / scorers.length;
  };
}

export function match(index: SearchIndex, query: string, filters: SearchFilter[], now = Date.now()) {
  const phrase = normalize(query.replaceAll(metadataSeparator, ' '));
  const rank = phrase ? ranker(phrase, index.wordsByLength) : undefined;
  const accepts = filters.length ? compileFilters(filters, now) : undefined;
  const primary: Candidate[] = [];
  const incidents: Candidate[] = [];
  let total = 0;
  for (const entry of index.entries) {
    let score = rank?.(entry) ?? 1;
    if (!score) continue;
    let members = entry.item.members;
    if (accepts && entry.members) {
      members = [];
      score = 0;
      for (const member of entry.members) {
        if (!accepts(member.facets)) continue;
        const memberScore = rank?.(member.text) ?? 1;
        if (!memberScore) continue;
        score = Math.max(score, memberScore);
        members.push(member.entry);
      }
      if (!members.length) continue;
    } else if (accepts && !accepts(entry.facets)) continue;
    total++;
    insert(members ? incidents : primary, { item: entry.item, score, members });
  }
  return {
    total,
    results: [...primary, ...incidents.slice(0, primary.length ? incidentLimit : resultLimit)].sort(compare).slice(0, resultLimit),
  };
}

export function filterSuggestions(index: SearchIndex, draft: DraftFilter | undefined) {
  if (!draft) return [];
  const needle = normalize(draft.value);
  const choices = index.values[draft.field];
  const primary: string[] = [];
  const aliases: string[] = [];
  for (const [key, choice] of choices) {
    if (key === needle) primary.unshift(choice.value);
    else if (key.startsWith(needle)) {
      const list = choice.primary ? primary : aliases;
      if (list.length < resultLimit) list.push(choice.value);
    }
  }
  return [...primary, ...aliases].slice(0, resultLimit).map((value) => makeFilter(draft.field, value));
}
