// dlp.js — tier 1 detection: a regex finds candidates, a checksum confirms them.
//
// This is a line-for-line port of the desktop agent's Python:
//   agent/panopticon_agent/dlp/__init__.py  (detectors, scan, dropOverlaps)
//   agent/panopticon_agent/dlp/validators.py (luhn, card, IBAN, AFM, AMKA)
// Both sensors must find exactly the same things, so when the agent team changes a
// rule, change it here too and run `node --test tests/` (same test values).
//
// scan(text) returns matches: { category, value, start, end }. `value` is the raw
// sensitive value (normalised: card digits only, IBAN in capitals, email lowercase).
// It never leaves the page: events.js turns matches into counts, a masked snippet and
// a keyed hash, and only those go to the service worker.
//
// Plain script (no module): defines globals for content.js; exports for Node at the end.

// ---------------------------------------------------------------- validators

/**
 * The value of one decimal digit of any script ("٤" → 4), like Python's int(). Unicode
 * keeps each script's digits 0–9 in one contiguous run, so the value is the distance from
 * the start of the run, mod 10 (runs of several sets, like the math digits, are 10 apart).
 */
function digitValue(ch) {
  let cp = ch.codePointAt(0);
  if (cp >= 48 && cp <= 57) return cp - 48;
  let steps = 0;
  while (steps < 60 && /^\p{Nd}$/u.test(String.fromCodePoint(cp - 1))) {
    cp--;
    steps++;
  }
  return steps % 10;
}

/** Luhn checksum (cards, and the AMKA's last digit). Digits of any script, as the agent's str.isdigit()/int(). */
function luhnOk(digits) {
  if (!/^\p{Nd}+$/u.test(digits)) return false;
  const chars = [...digits];
  let total = 0;
  for (let i = 0; i < chars.length; i++) {
    let d = digitValue(chars[chars.length - 1 - i]); // from the right
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
  }
  return total % 10 === 0;
}

/** 13–19 digits, starts with 2–6 (Mastercard, Amex, Visa, Discover), passes Luhn. */
function cardOk(digits) {
  const length = [...digits].length; // in characters, as Python's len()
  return length >= 13 && length <= 19 && '23456'.includes(digits[0]) && luhnOk(digits);
}

// IBAN length by country code. Copied from the agent (validators.py), which took it from
// the SWIFT registry table; GR, DE, GB, FR, IT, ES, NL, BE, NO, MT, CH, PL, CY spot-checked.
const IBAN_LENGTHS = {
  AL: 28, AD: 24, AT: 20, AZ: 28, BH: 22, BY: 28, BE: 16, BA: 20, BR: 29, BG: 22, BI: 27, CR: 22,
  HR: 21, CY: 28, CZ: 24, DK: 18, DJ: 27, DO: 28, TL: 23, EG: 29, SV: 28, EE: 20, FK: 18, FO: 18,
  FI: 18, FR: 27, GE: 22, DE: 22, GI: 23, GR: 27, GL: 18, GT: 28, HN: 28, HU: 28, IS: 26, IQ: 23,
  IE: 22, IL: 23, IT: 27, JO: 30, KZ: 20, XK: 20, KW: 30, LV: 21, LB: 28, LY: 25, LI: 21, LT: 20,
  LU: 20, MT: 31, MR: 27, MU: 30, MC: 27, MD: 24, MN: 20, ME: 22, NL: 18, NI: 28, MK: 19, NO: 15,
  OM: 23, PK: 24, PS: 29, PL: 28, PT: 25, QA: 29, RO: 24, RU: 33, LC: 32, SM: 27, ST: 25, SA: 24,
  RS: 22, SC: 31, SK: 24, SI: 19, SO: 23, ES: 24, SD: 18, SE: 24, CH: 21, TN: 24, TR: 26, UA: 29,
  AE: 23, GB: 22, VA: 22, VG: 24, YE: 30,
};

/** Normalised IBAN (capitals, no spaces): known country at its exact length, ISO 13616 mod-97 == 1. */
function ibanOk(iban) {
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]+$/.test(iban)) return false;
  if (iban.length !== IBAN_LENGTHS[iban.slice(0, 2)]) return false;
  // Move the first 4 characters to the end, read letters as 10..35, and take the big
  // number mod 97 one digit at a time (no BigInt needed).
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const piece = /[0-9]/.test(ch) ? ch : String(parseInt(ch, 36));
    for (const digit of piece) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/** AFM (Greek tax number): 9 digits, not all zeros; weighted sum mod 11 mod 10 == last digit. Unverified against AADE, same as the agent. */
function afmOk(digits) {
  if (!/^[0-9]{9}$/.test(digits) || digits === '000000000') return false;
  let total = 0;
  for (let i = 0; i < 8; i++) total += Number(digits[i]) * 2 ** (8 - i);
  return (total % 11) % 10 === Number(digits[8]);
}

/** AMKA (Greek social security number): 11 digits, DDMMYY date first, Luhn over all 11. Unverified against IDIKA, same as the agent. */
function amkaOk(digits) {
  if (!/^[0-9]{11}$/.test(digits)) return false;
  const day = Number(digits.slice(0, 2));
  const month = Number(digits.slice(2, 4));
  const year = 2000 + Number(digits.slice(4, 6)); // the agent puts the year in the 2000s too
  const d = new Date(Date.UTC(year, month - 1, day));
  const realDate = d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
  return realDate && luhnOk(digits);
}

// ---------------------------------------------------------------- what may sit inside a number
//
// T28, A114, narrowed by A117 (agent/docs/DECISIONS.md). Separators are allowed by wider
// candidate patterns, never by scanning a cleaned-up copy, so start/end stay positions in
// the text as typed and masking needs no change. `value` has the separators taken out.

// Between the groups of an IBAN, ΑΦΜ or ΑΜΚΑ: space, no-break space, narrow no-break
// space, tab, "-", en dash, ".". Never a line break: separate JSON fields are joined
// with "\n", and two numbers from two fields must not become one.
const SEPARATORS = '   \t-–.';
// Zero-width space, non-joiner, joiner, BOM: allowed anywhere inside a number, dropped from the value.
const ZERO_WIDTH = '​‌‍﻿';

// The same sets as regex classes ("-" last, so it is literal).
const SEP = '[ \\u00a0\\u202f\\t\\u2013.-]';
const ZW = '[\\u200b\\u200c\\u200d\\ufeff]';
// The gap between two characters of an IBAN: zero-width characters anywhere, at most two separators.
const GAP = `${ZW}*(?:${SEP}${ZW}*){0,2}`;

/** Full-width digits and Latin letters (U+FF10–19, FF21–3A, FF41–5A) to ASCII, one for one, so positions don't move. Not NFKC: it can change the length. */
function toAscii(text) {
  return text.replace(/[０-９Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/** The typed value with separators and zero-width characters taken out. */
function withoutGaps(raw) {
  let out = '';
  for (const ch of raw) if (!SEPARATORS.includes(ch) && !ZERO_WIDTH.includes(ch)) out += ch;
  return out;
}

// Boundaries: a zero-width character next to a digit still counts as part of the number,
// so "123456783​000" is one longer number, not an ΑΦΜ (A117).

/** The first character before `start` that is not zero-width ('' at the start). With `sep`, step over one `sep` too. */
function charBefore(text, start, sep = '') {
  let i = start - 1;
  while (i >= 0 && ZERO_WIDTH.includes(text[i])) i--;
  if (sep && i >= 0 && text[i] === sep) {
    i--;
    while (i >= 0 && ZERO_WIDTH.includes(text[i])) i--;
  }
  return i >= 0 ? charBeforeAt(text, i + 1) : ''; // the whole character (an emoji or a math digit is two UTF-16 units)
}

/** Like charBefore, looking right from `end` (one past the last character). */
function charAfter(text, end, sep = '') {
  let i = end;
  while (i < text.length && ZERO_WIDTH.includes(text[i])) i++;
  if (sep && i < text.length && text[i] === sep) {
    i++;
    while (i < text.length && ZERO_WIDTH.includes(text[i])) i++;
  }
  return i < text.length ? charAt(text, i) : '';
}

const isAsciiDigit = (ch) => ch !== undefined && ch.length === 1 && ch >= '0' && ch <= '9';
const isAsciiAlnum = (ch) => ch !== undefined && /^[A-Za-z0-9]$/.test(ch);
const isDecimal = (ch) => ch !== undefined && /^\p{Nd}$/u.test(ch); // Python's str.isdecimal(), what \d matches there

// ---------------------------------------------------------------- detectors

// Card: 13–19 digits, zero-width characters anywhere, at most ONE separator between two
// digits. Either "spaced" (space, U+00A0, U+202F, "-", en dash, mixed freely) or "dotted"
// ("." only, every separator in the card). No tab and no ". ": those let a card run into
// the number next to it ("1. <card>", "<card>. 123", TSV columns) (A117).
// \p{Nd} is what the agent's \d matches (Python's \d is any script's decimal digit).
const ND = '\\p{Nd}';
const cardShape = (sepClass) => `${ND}(?:${ZW}*(?:${sepClass}${ZW}*)?${ND}){12,18}`;
const CARD_CANDIDATE = new RegExp(
  `(?<!${ND})(?:${cardShape('[ \\u00a0\\u202f\\u2013-]')}|${cardShape('\\.')})(?!${ZW}*${ND})`,
  'gu',
);

// Start of an IBAN: 2 letters + 2 digits, a gap allowed between any two ("GR 16 …").
const IBAN_START = new RegExp(`(?<![A-Za-z0-9])[A-Za-z]${GAP}[A-Za-z]${GAP}[0-9]${GAP}[0-9]`, 'g');

// ΑΦΜ: 9 digits; ΑΜΚΑ: 11 digits. Since agent T37 (A125, widens A117) in ANY grouping
// ("0620 2786 5", "06.20.27.86.5", "0 6 2 0 2 7 8 6 5"), as long as at most one separator
// sits between two digits and every separator in the number is the same character
// (oneKindOfSeparator). Zero-width characters anywhere. The context word, the decimal rule
// and the continuation rule (digitMatches) keep phone-like numbers out.
// Port of AFM_CANDIDATE / AMKA_CANDIDATE / _one_kind_of_separator in agent dlp/__init__.py.
const anyGrouping = (n) => `[0-9](?:${ZW}*(?:${SEP}${ZW}*)?[0-9]){${n - 1}}`;
const NO_DIGIT_AFTER = `(?!${ZW}*[0-9])`;
const AFM_CANDIDATE = new RegExp(`(?<![0-9])${anyGrouping(9)}${NO_DIGIT_AFTER}`, 'g');
const AMKA_CANDIDATE = new RegExp(`(?<![0-9])${anyGrouping(11)}${NO_DIGIT_AFTER}`, 'g');

// A tab is not among A125's separators: it counts only in the groupings A114 allowed with it.
const TAB_GROUPINGS = { afm: '3,3,3', amka: '6,5' };
const groupLengths = (raw) => raw.split(new RegExp(SEP)).map((g) => withoutGaps(g).length).join(',');

/** The one separator a typed ΑΦΜ / ΑΜΚΑ uses; null if none; false if it mixes two kinds, or a tab outside 3-3-3 / 6-5. */
function oneKindOfSeparator(raw, category) {
  const kinds = new Set([...raw].filter((ch) => SEPARATORS.includes(ch)));
  if (kinds.size === 0) return null;
  if (kinds.size > 1) return false;
  const [sep] = kinds;
  if (sep === '\t' && groupLengths(raw) !== TAB_GROUPINGS[category]) return false;
  return sep;
}

const KEY_BEFORE = '(?<![A-Za-z0-9_-])';
const KEY_AFTER = '(?![A-Za-z0-9_-])';
// Known prefixes only (agent decision A18): no entropy rule.
const API_KEY_PATTERNS = [
  new RegExp(KEY_BEFORE + 'sk-(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{20,}' + KEY_AFTER, 'g'), // OpenAI, sk-ant-, sk-proj-
  new RegExp(KEY_BEFORE + 'AKIA[0-9A-Z]{16}' + KEY_AFTER, 'g'), // AWS access key id
  new RegExp(KEY_BEFORE + 'ghp_[A-Za-z0-9]{36}' + KEY_AFTER, 'g'), // GitHub classic PAT
  new RegExp(KEY_BEFORE + 'github_pat_[A-Za-z0-9_]{20,}' + KEY_AFTER, 'g'), // GitHub fine-grained
  new RegExp(KEY_BEFORE + 'xox[bap]-[A-Za-z0-9-]{20,}' + KEY_AFTER, 'g'), // Slack
  new RegExp(KEY_BEFORE + 'AIza[A-Za-z0-9_-]{35}' + KEY_AFTER, 'g'), // Google API key
];

// Email: local part, @, labels, 2–63 letter TLD. Same shape as the agent (A23, A26).
const EMAIL_CANDIDATE = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}/g;

function cardMatches(text) {
  const found = [];
  for (const m of text.matchAll(CARD_CANDIDATE)) {
    if (isDecimal(charBefore(text, m.index))) continue; // a digit before it through zero-width characters
    const digits = withoutGaps(m[0]);
    if (cardOk(digits)) found.push({ category: 'credit_card', value: digits, start: m.index, end: m.index + m[0].length });
  }
  return found;
}

/** Index after zero-width characters and at most two separators; null if a third separator follows. */
function skipGap(text, i) {
  let separators = 0;
  while (i < text.length) {
    if (ZERO_WIDTH.includes(text[i])) i++;
    else if (SEPARATORS.includes(text[i])) {
      if (++separators > 2) return null;
      i++;
    } else break;
  }
  return i;
}

/** From the IBAN start text[start:endOfStart], take letters/digits up to targetLen with a gap allowed before each. */
function takeIbanCandidate(text, start, endOfStart, targetLen) {
  const chars = [withoutGaps(text.slice(start, endOfStart)).toUpperCase()];
  let i = endOfStart;
  for (let n = 0; n < targetLen - 4; n++) {
    const next = skipGap(text, i);
    if (next === null) return null;
    i = next;
    if (i >= text.length || !isAsciiAlnum(text[i])) return null;
    chars.push(text[i].toUpperCase());
    i++;
  }
  if (i < text.length && isAsciiAlnum(text[i])) return null; // must not continue
  if (isAsciiDigit(charAfter(text, i))) return null; // nor through zero-width characters
  return { value: chars.join(''), end: i };
}

function ibanMatches(text) {
  const found = [];
  let pos = 0;
  for (;;) {
    IBAN_START.lastIndex = pos;
    const m = IBAN_START.exec(text);
    if (!m) break;
    const start = m.index;
    const targetLen = IBAN_LENGTHS[withoutGaps(m[0]).slice(0, 2).toUpperCase()];
    if (targetLen && !isAsciiDigit(charBefore(text, start))) {
      const c = takeIbanCandidate(text, start, start + m[0].length, targetLen);
      if (c && ibanOk(c.value)) {
        found.push({ category: 'iban', value: c.value, start, end: c.end });
        pos = c.end;
        continue;
      }
    }
    pos = start + 1;
  }
  return found;
}

// ---------------------------------------------------------------- ΑΦΜ and ΑΜΚΑ context words
//
// About 1 in 11 random 9-digit numbers passes the ΑΦΜ check, so a bare number is too weak
// a signal: an ΑΦΜ or ΑΜΚΑ counts only with one of ITS OWN category's words within 40
// characters before it or 20 after it, and not as part of a decimal number (T29, A115;
// words extended in T32, A119).

const CONTEXT_BEFORE = 40;
const CONTEXT_AFTER = 20;

// Python's \s (str.isspace()), so "tax\s+id" means exactly what it means in the agent.
const PY_SPACE = '[\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
// Words in folded form (lowercase, no accents, final ς as σ). Each dot optional.
const AFM_WORDS_LIST = ['α\\.?φ\\.?μ\\.?', 'a\\.?f\\.?m\\.?', 'vat', 'tin', `tax(?:${PY_SPACE}+|-)id`, `tax${PY_SPACE}+number`, 'φορολογικ'];
const AMKA_WORDS_LIST = [
  'α\\.?μ\\.?κ\\.?α\\.?', 'a\\.?m\\.?k\\.?a\\.?', 'ssn', `social${PY_SPACE}+security`,
  `κοινωνικησ${PY_SPACE}+ασφαλισησ`, `κοινωνικη${PY_SPACE}+ασφαλιση`,
];
// A letter of any script (Python's [^\W\d_]). A whole word has none right before or after
// it, except the stem "φορολογικ", which takes any ending. Since agent T61 (B65): a word whose
// last dot is optional ("α.φ.μ.") may not be followed by a dot and a letter either ("a.f.m.x"),
// and a digit glued to a word counts only as the number's own first digit (hasContextWord).
const LETTER = '[\\p{L}\\p{Nl}\\p{No}]';
const wordEnd = (w) => (w === 'φορολογικ' ? '' : w.endsWith('\\.?') ? `(?!\\.?${LETTER})` : `(?!${LETTER})`);
const wordPattern = (words) => new RegExp(words.map((w) => `(?<!${LETTER})(?:${w})${wordEnd(w)}`).join('|'), 'gu');
const AFM_WORDS = wordPattern(AFM_WORDS_LIST);
const AMKA_WORDS = wordPattern(AMKA_WORDS_LIST);

const isCombiningMark = (ch) => /^\p{Mn}$/u.test(ch);

/**
 * The text lowercase without accents, plus where each folded character came from.
 * "ά" → "α" (NFD, keep the letter); a separate combining mark ("α" + U+0301) is left out
 * so "άφμ" reads as "αφμ"; origin/ends map folded positions back to the text.
 */
function fold(text) {
  let folded = '';
  const origin = [];
  const ends = [];
  let i = 0;
  for (const ch of text) {
    const at = i;
    i += ch.length;
    if (isCombiningMark(ch)) continue;
    const base = String.fromCodePoint(ch.normalize('NFD').codePointAt(0));
    let lower = base.toLowerCase();
    if ([...lower].length !== 1) lower = base; // "İ" lowercases to two characters
    if (lower === 'ς') lower = 'σ';
    for (let k = 0; k < lower.length; k++) {
      origin.push(at);
      ends.push(i);
    }
    folded += lower;
  }
  return { folded, origin, ends };
}

// The window is counted in characters (code points), as in Python, not in UTF-16 units:
// an emoji is one character to the agent, so it must be one here too.
const charBeforeAt = (text, i) => (i >= 2 && /[\udc00-\udfff]/.test(text[i - 1]) && /[\ud800-\udbff]/.test(text[i - 2]) ? text.slice(i - 2, i) : text.slice(i - 1, i));
const charAt = (text, i) => String.fromCodePoint(text.codePointAt(i));
function back(text, i, n) {
  for (let k = 0; k < n && i > 0; k++) i -= charBeforeAt(text, i).length;
  return i;
}
function forward(text, i, n) {
  for (let k = 0; k < n && i < text.length; k++) i += charAt(text, i).length;
  return i;
}

/** True if one of `words` lies wholly within 40 characters before `start` or 20 after `end`. Reads only that window. */
function hasContextWord(text, start, end, words) {
  const low = back(text, start, CONTEXT_BEFORE);
  const high = forward(text, end, CONTEXT_AFTER);
  // One extra character each side (and the combining marks before it) for the whole-word check.
  let sliceStart = low;
  while (sliceStart > 0 && isCombiningMark(charBeforeAt(text, sliceStart))) sliceStart -= charBeforeAt(text, sliceStart).length;
  sliceStart = back(text, sliceStart, 1);
  let sliceEnd = high;
  while (sliceEnd < text.length && isCombiningMark(charAt(text, sliceEnd))) sliceEnd += charAt(text, sliceEnd).length;
  sliceEnd = forward(text, sliceEnd, 1);
  const { folded, origin, ends } = fold(text.slice(sliceStart, sliceEnd));
  const first = low - sliceStart;
  const last = high - sliceStart;
  for (const w of folded.matchAll(words)) {
    const wordStart = origin[w.index];
    const wordStop = ends[w.index + w[0].length - 1];
    if (!(first <= wordStart && wordStop <= last)) continue;
    // A digit glued to the word's end must be the number's own first digit: "ΑΦΜ123456783"
    // counts, "vat1 123456783" does not (agent T61, B65).
    const after = w.index + w[0].length;
    if (after < folded.length && isDecimal(charAt(folded, after)) && sliceStart + origin[after] !== start) continue;
    return true;
  }
  return false;
}

/** A digit and "." or "," right before the number, or "." or "," and a digit right after: "37.123456783", "123456783,50". */
function nextToDecimal(text, start, end) {
  for (const mark of '.,') {
    if (charBefore(text, start) === mark && isAsciiDigit(charBefore(text, start, mark))) return true;
    if (charAfter(text, end) === mark && isAsciiDigit(charAfter(text, end, mark))) return true;
  }
  return false;
}

function digitMatches(text, candidate, ok, category, words) {
  const found = [];
  for (const m of text.matchAll(candidate)) {
    const start = m.index;
    const end = start + m[0].length;
    if (isAsciiDigit(charBefore(text, start))) continue; // part of a longer number
    const sep = oneKindOfSeparator(m[0], category);
    if (sep === false) continue; // two kinds of separator, or a tab outside 3-3-3 / 6-5 (A125)
    // Grouped form: the same separator plus a digit must not continue it ("10.123.456.783", an IP).
    if (sep !== null && (isAsciiDigit(charBefore(text, start, sep)) || isAsciiDigit(charAfter(text, end, sep)))) continue;
    if (nextToDecimal(text, start, end)) continue;
    const value = withoutGaps(m[0]);
    if (ok(value) && hasContextWord(text, start, end, words)) found.push({ category, value, start, end });
  }
  return found;
}

function apiKeyMatches(text) {
  const found = [];
  for (const pattern of API_KEY_PATTERNS) {
    for (const m of text.matchAll(pattern)) {
      // The "before" rule also looks through zero-width characters: "GR\u200csk-…" is not a key
      // start (agent T37, A125 row 4: _api_key_matches). charBefore() steps over them.
      if (/^[A-Za-z0-9_-]$/.test(charBefore(text, m.index))) continue;
      found.push({ category: 'api_key', value: m[0], start: m.index, end: m.index + m[0].length });
    }
  }
  return found;
}

function emailMatches(text) {
  const found = [];
  for (const m of text.matchAll(EMAIL_CANDIDATE)) {
    found.push({ category: 'email', value: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });
  }
  return found;
}

/**
 * Drop a match only when it lies wholly inside a longer one (an ΑΦΜ inside an IBAN), or has
 * the same span as one handed over before it. Partial overlaps keep both; an api_key is never
 * dropped. One sort and one pass (A119): text order, longer first at the same start, and a
 * match is inside an earlier one exactly when its end is at or before the largest end so far.
 */
function dropOverlaps(matches) {
  const ordered = [...matches].sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start)); // stable
  const kept = [];
  let largestEnd = -1;
  for (const m of ordered) {
    if (m.category === 'api_key' || m.end > largestEnd) kept.push(m);
    largestEnd = Math.max(largestEnd, m.end);
  }
  return kept;
}

/** Full-width to ASCII (same length, so positions hold for the text as given), every tier-1 detector, then dropOverlaps. */
function scan(text) {
  const t = toAscii(String(text || ''));
  return dropOverlaps([
    ...cardMatches(t),
    ...ibanMatches(t),
    ...digitMatches(t, AFM_CANDIDATE, afmOk, 'afm', AFM_WORDS),
    ...digitMatches(t, AMKA_CANDIDATE, amkaOk, 'amka', AMKA_WORDS),
    ...apiKeyMatches(t),
    ...emailMatches(t),
  ]);
}

if (typeof module !== 'undefined') {
  module.exports = { scan, dropOverlaps, luhnOk, cardOk, ibanOk, afmOk, amkaOk, IBAN_LENGTHS };
}
