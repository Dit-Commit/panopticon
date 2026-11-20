/**
 * The search key of a text: lowercase, accents stripped, Greek written in Latin letters, so a name
 * or term matches whichever alphabet it is typed or stored in: "μαρια", "Μαρία" and "Maria" are
 * all "maria"; "ΑΦΜ" is "afm" (the category id); "Παπαδοπούλου" is "papadopoulou".
 *
 * Greek follows ELOT 743 (the transliteration on Greek passports): ου → ou, αυ/ευ/ηυ → av/ev/iv
 * before a vowel or voiced consonant and af/ef/if before θ κ ξ π σ τ φ χ ψ or at the end,
 * γ before γ/ξ/χ → n, θ → th, χ → ch, ψ → ps, η/ι → i, υ → y, ω → o; μπ and ντ stay mp and nt.
 * A diaeresis (ϊ, ϋ) breaks a pair: "αϋ" is "ay". The server's search_fold() (migration 015) does
 * the same, so a search finds the same rows in the browser and in Postgres.
 *
 * `from[i]` is the index in the original text of output character i, for highlighting.
 */
const single: Record<string, string> = {
  α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k', λ: 'l', μ: 'm', ν: 'n',
  ξ: 'x', ο: 'o', π: 'p', ρ: 'r', σ: 's', ς: 's', τ: 't', υ: 'y', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o',
};
const voiceless = new Set('θκξπσςτφχψ');

type Unit = { char: string; at: number; diaeresis: boolean };

export function fold(text: string): { text: string; from: number[] } {
  const units: Unit[] = [];
  let at = 0;
  for (const original of text) {
    const parts = original.normalize('NFD');
    const diaeresis = parts.includes('̈');
    for (const char of parts.replace(/\p{M}/gu, '').toLowerCase()) units.push({ char, at, diaeresis });
    at += original.length;
  }
  let out = '';
  const from: number[] = [];
  const emit = (latin: string, source: number) => {
    out += latin;
    for (let i = 0; i < latin.length; i++) from.push(source);
  };
  for (let k = 0; k < units.length; k++) {
    const { char, at: source } = units[k];
    const next = units[k + 1];
    const pair = next && !next.diaeresis ? next.char : undefined;
    if (pair === 'υ' && (char === 'α' || char === 'ε' || char === 'η')) {
      const after = units[k + 2]?.char;
      emit(single[char], source);
      emit(after === undefined || !(after in single) || voiceless.has(after) ? 'f' : 'v', next.at);
      k++;
    } else if (pair === 'υ' && char === 'ο') {
      emit('o', source);
      emit('u', next.at);
      k++;
    } else if (char === 'γ' && (pair === 'γ' || pair === 'ξ' || pair === 'χ')) {
      emit('n', source);
    } else {
      emit(single[char] ?? char, source);
    }
  }
  return { text: out, from };
}
