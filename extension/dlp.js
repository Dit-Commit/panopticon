// dlp.js — tier 1 detection: a regex finds candidates, a checksum confirms them.
//
// This is a line-for-line port of the desktop agent's Python:
//   agent/panopticon_agent/dlp/__init__.py  (detectors, scan, dropOverlaps)
//   agent/panopticon_agent/dlp/validators.py (luhn, card, IBAN, AFM, AMKA)
// Both sensors must find exactly the same things, so when the agent team changes a
// rule, change it here too and run `node --test tests/` (same test values).
//
// Follows the agent's rules up to T61 (Thu 19 Nov): separators and full-width digits (T28),
// ΑΦΜ/ΑΜΚΑ context words and groupings (T29, T32, T37, T61), emails (T35), the other
// readings: look-alikes, percent-encoded, base64 (T37, T61), keys with zero-width characters
// (T37) and keys without a known prefix (T58). Left out on purpose: the agent's windowed
// search of long number runs (T38: same results, it only keeps Python's proxy responsive),
// codenames (T55) and document fingerprints (T56) (the contract lets the extension ignore
// them). One difference that isn't a rule: chainEnd() remembers where look-alike chains end,
// which keeps chain-forming text linear here (the agent's version is quadratic on it).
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
// The agent searches long number runs in windows (T38, A127) so no single regex call holds
// Python's lock for long; its comments state the results are the same as one search over
// the whole text, which is what this does.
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

// API keys (A18, A22). Since T37 (A125 row 4) zero-width characters may sit anywhere inside
// a key's prefix and body; the "after" side looks past them, and the "before" side is
// checked through them in apiKeyMatches. Port of _key_prefix / _key_body / API_KEY_PATTERNS.
const KEY_CHARS_AROUND = 'A-Za-z0-9_-';
const KEY_AFTER = `(?!${ZW}*[${KEY_CHARS_AROUND}])`;
const reEscape = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
/** "sk-" → s, ZW*, k, ZW*, - with the "before" rule as a lookbehind after the first letter (same meaning, faster). */
function keyPrefix(prefix) {
  const first = reEscape(prefix[0]);
  return first + `(?<![${KEY_CHARS_AROUND}]${first})` + [...prefix.slice(1)].map((ch) => `${ZW}*${reEscape(ch)}`).join('');
}
const keyBody = (charClass, count) => `(?:${ZW}*${charClass})${count}`;
const API_KEY_PATTERNS = [
  // sk- (OpenAI, sk-ant-, sk-proj-): 20+ key characters, at least one a digit
  new RegExp(keyPrefix('sk-') + `(?=(?:${ZW}|[A-Za-z0-9_-])*[0-9])` + keyBody('[A-Za-z0-9_-]', '{20,}') + KEY_AFTER, 'g'),
  new RegExp(keyPrefix('AKIA') + keyBody('[0-9A-Z]', '{16}') + KEY_AFTER, 'g'), // AWS access key id
  new RegExp(keyPrefix('ghp_') + keyBody('[A-Za-z0-9]', '{36}') + KEY_AFTER, 'g'), // GitHub classic PAT
  new RegExp(keyPrefix('github_pat_') + keyBody('[A-Za-z0-9_]', '{20,}') + KEY_AFTER, 'g'), // GitHub fine-grained
  new RegExp(keyPrefix('xox') + `${ZW}*[bap]${ZW}*-` + keyBody('[A-Za-z0-9-]', '{20,}') + KEY_AFTER, 'g'), // Slack
  new RegExp(keyPrefix('AIza') + keyBody('[A-Za-z0-9_-]', '{35}') + KEY_AFTER, 'g'), // Google API key
];
// The same prefixes as plain text: events.js shows a key's first 2 characters only when it
// starts with one of them (A25); a key found by the entropy rule (T58) shows none.
const KNOWN_KEY_PREFIXES = ['sk-', 'AKIA', 'ghp_', 'github_pat_', 'xox', 'AIza'];

// Email: local part, @, labels, 2–63 letter TLD. Same shape as the agent (A23, A26).
const EMAIL_CANDIDATE = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}/g;
// Last domain labels that are file extensions, not top-level domains: "a@2x.png" (A122, B13).
const FILE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'js', 'css', 'json', 'md', 'txt', 'py', 'zip', 'git']);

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
      if (c && ibanOk(c.value)) found.push({ category: 'iban', value: c.value, start, end: c.end });
    }
    // One position on, after a match too (agent A122, B12): jumping past a match let a
    // reference that passes mod-97 by chance hide a real IBAN starting inside it
    // ("BE90 1234 5678 GR16 0110 …"). Overlaps then go to dropOverlaps.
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
const PY_SPACE_CHARS = '\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const PY_SPACE = `[${PY_SPACE_CHARS}]`;
const PY_NON_SPACE = `[^${PY_SPACE_CHARS}]`; // Python's \S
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
// Python's [^\W_]: a letter or digit of any script (str.isalnum()).
const ALNUM = '[\\p{L}\\p{N}]';
const wordEnd = (w) => (w === 'φορολογικ' ? '' : w.endsWith('\\.?') ? `(?!\\.?${LETTER})` : `(?!${LETTER})`);
const wordPattern = (words) => new RegExp(words.map((w) => `(?<!${LETTER})(?:${w})${wordEnd(w)}`).join('|'), 'gu');
const AFM_WORDS = wordPattern(AFM_WORDS_LIST);
const AMKA_WORDS = wordPattern(AMKA_WORDS_LIST);

const isCombiningMark = (ch) => /^\p{Mn}$/u.test(ch);

/**
 * The text lowercase without accents, plus where each folded character came from.
 * "ά" → "α" (NFD, keep the letter); a separate combining mark ("α" + U+0301) is left out
 * so "άφμ" reads as "αφμ"; origin/ends map folded positions back to the text.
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

/**
 * ΑΦΜ / ΑΜΚΑ candidates that pass every rule. `raw` is given only for the look-alike pass:
 * `text` is then the look-alike copy and `raw` the text as given (same length). Context words
 * are read in `raw` (the copy turns Greek "ΑΦΜ" into "AΦM", which is no word), and a
 * candidate that reads the same in both is skipped: the raw pass already judged it.
 */
function digitMatches(text, candidate, ok, category, words, raw = null) {
  const contextText = raw === null ? text : raw;
  const found = [];
  for (const m of text.matchAll(candidate)) {
    const start = m.index;
    const end = start + m[0].length;
    if (raw !== null && raw.slice(start, end) === m[0]) continue;
    const value = withoutGaps(m[0]);
    if (!ok(value)) continue;
    if (isAsciiDigit(charBefore(text, start))) continue; // part of a longer number
    const sep = oneKindOfSeparator(m[0], category);
    if (sep === false) continue; // two kinds of separator, or a tab outside 3-3-3 / 6-5 (A125)
    // Grouped form: the same separator plus a digit must not continue it ("10.123.456.783", an IP).
    if (sep !== null && (isAsciiDigit(charBefore(text, start, sep)) || isAsciiDigit(charAfter(text, end, sep)))) continue;
    if (nextToDecimal(text, start, end)) continue;
    if (hasContextWord(contextText, start, end, words)) found.push({ category, value, start, end });
  }
  return found;
}

/** Keys with a known prefix; the value is the key as written without zero-width characters (A125 row 4). */
function apiKeyMatches(text) {
  const found = [];
  for (const pattern of API_KEY_PATTERNS) {
    for (const m of text.matchAll(pattern)) {
      // A key character right before it through zero-width characters ("task​sk-…"):
      // the same "before" rule as keyPrefix's lookbehind, which sees only the next character.
      if (/^[A-Za-z0-9_-]$/.test(charBefore(text, m.index))) continue;
      const value = [...m[0]].filter((ch) => !ZERO_WIDTH.includes(ch)).join('');
      found.push({ category: 'api_key', value, start: m.index, end: m.index + m[0].length });
    }
  }
  return found;
}

// ---------------------------------------------------------------- api_key with no known prefix (agent T58)
//
// A token of 32+ key characters counts as an api_key when a key word ends at most 20
// characters before it, it holds a digit, it isn't a URL path, a git hash or a UUID, and it
// looks random: Shannon entropy above 4.0 bits per character (3.0 when hex only).
// "=" is not a key character, so "api_key=Zx8…" keeps the word and the token apart.
// Port of _entropy_key_matches and its helpers.
const ENTROPY_KEY_CHARS = 'A-Za-z0-9_+/-';
const MIN_ENTROPY_KEY_LENGTH = 32;
const ENTROPY_KEY_CANDIDATE = new RegExp(`(?<![${ENTROPY_KEY_CHARS}])[${ENTROPY_KEY_CHARS}]{${MIN_ENTROPY_KEY_LENGTH},}(?![${ENTROPY_KEY_CHARS}])`, 'g');
const KEY_WORD_GAP = 20;
const KEY_WORDS_LIST = ['key', 'secret', 'token', 'password', 'κλειδι'];
const KEY_WORDS = wordPattern(KEY_WORDS_LIST);
const LONGEST_KEY_WORD = Math.max(...KEY_WORDS_LIST.map((w) => w.length));
const ENTROPY_BITS = 4.0;
const ENTROPY_BITS_HEX = 3.0;
const HEX_ONLY = /^[0-9A-Fa-f]+$/;
const GIT_HASH_LENGTHS = [40, 64];
const UUID_RE = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
const URL_MIN_SLASHES = 3;

/** Bits per character: -Σ p·log2 p over how often each character occurs. */
function shannonEntropy(token) {
  const counts = new Map();
  const chars = [...token];
  for (const ch of chars) counts.set(ch, (counts.get(ch) || 0) + 1);
  let bits = 0;
  for (const c of counts.values()) bits -= (c / chars.length) * Math.log2(c / chars.length);
  return bits;
}

/** A key word ends at most KEY_WORD_GAP characters (code points, as in Python) before `start`. */
function keyWordBefore(text, start) {
  const low = back(text, start, KEY_WORD_GAP + LONGEST_KEY_WORD + 1);
  const { folded, ends } = fold(text.slice(low, start));
  for (const w of folded.matchAll(KEY_WORDS)) {
    const wordEnd = low + ends[w.index + w[0].length - 1];
    const gap = [...text.slice(wordEnd, start)].length;
    if (gap <= KEY_WORD_GAP && !(w.index === 0 && low > 0)) return true;
  }
  return false;
}

/** A URL or path, not a key: the token starts at the "//" of a "://", or holds 3+ "/". */
const looksLikeUrl = (text, start, token) => text.slice(Math.max(0, start - 1), start + 2) === '://' || token.split('/').length - 1 >= URL_MIN_SLASHES;

function entropyKeyMatches(text) {
  const found = [];
  for (const m of text.matchAll(ENTROPY_KEY_CANDIDATE)) {
    if (!keyWordBefore(text, m.index)) continue;
    const token = m[0];
    if (!/[0-9]/.test(token) || looksLikeUrl(text, m.index, token)) continue;
    const hexOnly = HEX_ONLY.test(token);
    if (hexOnly && GIT_HASH_LENGTHS.includes(token.length)) continue;
    if (UUID_RE.test(token)) continue;
    if (shannonEntropy(token) > (hexOnly ? ENTROPY_BITS_HEX : ENTROPY_BITS)) {
      found.push({ category: 'api_key', value: token, start: m.index, end: m.index + token.length });
    }
  }
  return found;
}

/**
 * The B13 false-alarm rules for an email hit (agent _is_email, A122): not when the last
 * label is a file extension ("a@2x.png"), when ":" and a non-space follow (an SSH remote
 * "git@github.com:org/repo.git"), or when the local part has no letter or digit or starts
 * or ends with ".".
 */
function isEmail(text, local, domain, end) {
  if (FILE_EXTENSIONS.has(domain.slice(domain.lastIndexOf('.') + 1).toLowerCase())) return false;
  if (text[end] === ':' && end + 1 < text.length && !new RegExp(`^${PY_SPACE}$`).test(text[end + 1])) return false;
  if (!/[A-Za-z0-9]/.test(local)) return false;
  if (local.startsWith('.') || local.endsWith('.')) return false;
  return true;
}

function emailMatches(text) {
  const found = [];
  for (const m of text.matchAll(EMAIL_CANDIDATE)) {
    const at = m[0].indexOf('@');
    const end = m.index + m[0].length;
    if (isEmail(text, m[0].slice(0, at), m[0].slice(at + 1), end)) {
      found.push({ category: 'email', value: m[0].toLowerCase(), start: m.index, end });
    }
  }
  return found;
}

/**
 * Drop a match only when it lies wholly inside a longer one (an ΑΦΜ inside an IBAN), or has
 * the same span as one handed over before it. Partial overlaps keep both; an api_key is never
 * dropped. One sort and one pass (A119): text order, longer first at the same start, and a
 * match is inside an earlier one exactly when its end is at or before the largest end so far.
 * (The agent also never drops a confidential_doc, T56; the extension doesn't produce those.)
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

/** Every tier-1 detector over `text`, positions in `text`, overlaps not yet resolved. `raw`: see digitMatches. */
function tier1(text, raw = null) {
  return [
    ...cardMatches(text),
    ...ibanMatches(text),
    ...digitMatches(text, AFM_CANDIDATE, afmOk, 'afm', AFM_WORDS, raw),
    ...digitMatches(text, AMKA_CANDIDATE, amkaOk, 'amka', AMKA_WORDS, raw),
    ...apiKeyMatches(text),
    ...entropyKeyMatches(text),
    ...emailMatches(text),
  ];
}

/** Each (category, start, end) once, the first seen: the raw pass comes first (agent _without_repeats). */
function withoutRepeats(matches) {
  const seen = new Set();
  return matches.filter((m) => {
    const key = `${m.category}|${m.start}|${m.end}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** No api_key wholly inside another api_key: one key found by two rules counts once (agent _without_nested_keys, T58). */
function withoutNestedKeys(matches) {
  const keys = matches.filter((m) => m.category === 'api_key').sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const nested = new Set();
  let largestEnd = -1;
  for (const m of keys) {
    if (m.end <= largestEnd) nested.add(m);
    largestEnd = Math.max(largestEnd, m.end);
  }
  return matches.filter((m) => !nested.has(m));
}

/**
 * `kept` plus every credit_card or iban from `matches` wholly inside a kept email, sorted as
 * dropOverlaps sorts (agent _add_back_inside_emails, A122): "4111-1111-1111-1111@example.com"
 * must reach the policy as a card, not as an email only.
 */
function addBackInsideEmails(matches, kept) {
  const emails = kept.filter((m) => m.category === 'email');
  if (!emails.length) return kept;
  const keyOf = (m) => `${m.category}|${m.value}|${m.start}|${m.end}`;
  const keptKeys = new Set(kept.map(keyOf));
  const emailStarts = emails.map((e) => e.start); // kept emails never overlap, so their ends rise too
  const added = [];
  for (const m of matches) {
    if ((m.category !== 'credit_card' && m.category !== 'iban') || keptKeys.has(keyOf(m))) continue;
    const i = bisectRight(emailStarts, m.start) - 1; // the last kept email starting at or before it
    if (i >= 0 && m.end <= emails[i].end) added.push(m);
  }
  if (!added.length) return kept;
  return [...kept, ...added].sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
}

/** Python's bisect.bisect_right / bisect_left on a sorted array of numbers. */
function bisectRight(arr, x) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (x < arr[mid]) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
function bisectLeft(arr, x) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The text with its UTF-16 units in reverse order, so index i of it is index n-1-i of the text (agent text[::-1]). */
const reversed = (s) => s.split('').reverse().join('');

// ---------------------------------------------------------------- reading 2: look-alike characters (agent T37, A125 row 6; A132; T61)
//
// A same-length copy: (a) Greek and Cyrillic letters that look like a Latin letter become
// that letter, everywhere; (b) "O", "o" → "0" and "l", "I", "|" → "1", but only in a chain
// that holds a real digit: digits and these characters joined inside a token by zero-width
// characters and at most two of "-", "–", "." (a piece reached across one of those must not
// be glued to a letter, T61), or across one whitespace separator into a whole token of 4+
// look-alikes ("4lll llll llll llll"). So "GRl6" and "Model O3" convert, "Hello", "0874 or",
// "0874-or" and "4111 lol" don't. Matches found in the copy are kept only where its
// characters differ from the text. Port of _lookalike_copy, _changed_stretches,
// _lookalike_matches. Python's possessive repeats ("*+", "++") are written as
// (?=(X+))\1, which matches the same and never gives back (JS has no possessive repeats).

const LOOKALIKE_LETTERS = {
  // Greek capitals
  'Α': 'A', 'Β': 'B', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H', 'Ι': 'I', 'Κ': 'K',
  'Μ': 'M', 'Ν': 'N', 'Ο': 'O', 'Ρ': 'P', 'Τ': 'T', 'Υ': 'Y', 'Χ': 'X',
  // Greek lowercase
  'ο': 'o', 'α': 'a', 'ι': 'i', 'κ': 'k', 'ν': 'v', 'ρ': 'p', 'χ': 'x',
  // Cyrillic capitals
  'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O',
  'Р': 'P', 'С': 'C', 'Т': 'T', 'Х': 'X', 'У': 'Y', 'Ѕ': 'S', 'І': 'I', 'Ј': 'J',
  // Cyrillic lowercase
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y',
  'ѕ': 's', 'і': 'i', 'ј': 'j',
};
const LOOKALIKE_LETTER = new RegExp(`[${Object.keys(LOOKALIKE_LETTERS).join('')}]`, 'g');
const LOOKALIKE_DIGITS = { O: '0', o: '0', l: '1', I: '1', '|': '1' };

const LOOKALIKE_CLASS = '[OolI|]';
const IN_SEP = '[\\u2013.-]'; // the separators that aren't whitespace
const WS_SEP = '[ \\u00a0\\u202f\\t]'; // the separators that are
const IN_GAP = `${ZW}*(?:${IN_SEP}${ZW}*){0,2}`;
const IN_SEP_GAP = `${ZW}*(?:${IN_SEP}${ZW}*){1,2}`;
const WS_GAP = `${ZW}*${WS_SEP}${ZW}*`;
const LOOKALIKE_TOKEN = `(?:${ZW}*${LOOKALIKE_CLASS}){4,}${ZW}*(?!${ZW}*${ALNUM})`;
const CHAIN_PIECE = '[0-9OolI|]';
const NO_LETTER_AFTER = `(?!${LETTER})`;
// The agent's _CHAIN is (?:step1|step2|step3)*+ : steps repeated while one matches, never
// giving back. CHAIN_STEP is one step; chainEnd() repeats it. One group: \1 is the
// possessive run of pieces in the second alternative.
const CHAIN_STEP = new RegExp(
  `(?:${ZW}*${CHAIN_PIECE}+` +
    `|${IN_SEP_GAP}(?=(${CHAIN_PIECE}+))\\1${NO_LETTER_AFTER}` +
    `|${WS_GAP}${LOOKALIKE_TOKEN}(?:${WS_GAP}[0-9]${CHAIN_PIECE}*)?)`,
  'uy',
);

/**
 * Where _CHAIN.match(s, p) ends. With nothing after the repeat, a possessive repeat and a
 * plain one give the same match: take the first step that matches, again and again. Where a
 * chain ends from a position never depends on how it got there, so `memo` remembers it for
 * every position passed: on text like "l1O0 Il|o " repeated, every seed's chain read back
 * runs to the start of the text, which made the agent's version quadratic (200 KB: 82 s,
 * measured); with the memo each position is read once. Same results, linear.
 */
function chainEnd(s, p, memo) {
  const passed = [];
  let q = p;
  for (;;) {
    if (memo && memo[q] >= 0) {
      q = memo[q];
      break;
    }
    CHAIN_STEP.lastIndex = q;
    const step = CHAIN_STEP.exec(s);
    if (!step || step[0].length === 0) break;
    passed.push(q);
    q += step[0].length;
  }
  if (memo) for (const x of passed) memo[x] = q;
  return q;
}
// Group 1: the possessive look-alike run; group 2 ("token"): a 4+ look-alike token before a digit.
const CHAIN_SEED = new RegExp(
  `${LOOKALIKE_CLASS}(?=${ZW}*[0-9])` +
    `|(?<!${LETTER})(?=(${LOOKALIKE_CLASS}+))\\1(?=${IN_SEP_GAP}[0-9])` +
    `|[0-9](?=${IN_GAP}${LOOKALIKE_CLASS})` +
    `|[0-9](?=${WS_GAP}${LOOKALIKE_TOKEN})` +
    `|(?<token>(?<!${PY_NON_SPACE})${LOOKALIKE_TOKEN}${WS_GAP}[0-9])`,
  'gu',
);

const translateChars = (s, map) => s.replace(new RegExp(`[${Object.keys(map).map(reEscape).join('')}]`, 'g'), (ch) => map[ch]);

/** The copy (steps a and b, same length) and the [start, end) stretches where step b changed something. */
function lookalikeCopy(text) {
  const letters = translateChars(text, LOOKALIKE_LETTERS);
  const backwards = reversed(letters);
  const n = letters.length;
  const pieces = [];
  const chains = [];
  const memo = new Int32Array(n + 1).fill(-1); // chain ends read back, by position in `backwards`
  let done = 0;
  for (;;) {
    CHAIN_SEED.lastIndex = done;
    const seed = CHAIN_SEED.exec(letters);
    if (!seed) break;
    const at = seed.index;
    // The chain left of the seed is read on the reversed text: position n - at there is the
    // character just left of `at`; a match there that ends at e covers letters[n - e:at].
    const left = Math.max(done, n - chainEnd(backwards, n - at, memo));
    const right = chainEnd(letters, seed.groups.token !== undefined ? seed.index + seed[0].length : at + 1, null);
    pieces.push(letters.slice(done, left));
    pieces.push(translateChars(letters.slice(left, right), LOOKALIKE_DIGITS));
    chains.push([left, right]);
    done = right;
  }
  pieces.push(letters.slice(done));
  return { copy: pieces.join(''), chains };
}

// Only the stretch around each changed character is scanned: 110 characters each side (not
// counting zero-width ones), then on to the next whitespace, never across a line break
// (the longest whitespace-holding match, an IBAN, is at most 100 characters). The rest of the
// copy becomes line breaks, which no detector takes.
const LOOKALIKE_WINDOW = 110;
const REACH = new RegExp(`(?:${ZW}*[^\\n\\u200b\\u200c\\u200d\\ufeff]){0,${LOOKALIKE_WINDOW}}${PY_NON_SPACE}*`, 'y');
// A stretch is scanned only if it holds something every match needs: a digit, "@", or the
// start of one of the other key prefixes.
const ANCHOR = new RegExp(['[0-9@]', ...['AKIA', 'ghp_', 'github_pat_', 'xox', 'AIza'].map(keyPrefix)].join('|'), 'g');

/** The stretches of the copy to scan, sorted, not touching (agent _changed_stretches). */
function changedStretches(text, copy, chains) {
  const n = copy.length;
  const backwardsText = reversed(text);
  const backwardsCopy = reversed(copy);
  const chainStarts = chains.map(([start]) => start);
  let nextLetter = -1; // -1: not searched yet; n: none left

  const firstChanged = (at) => {
    const found = [];
    if (nextLetter < at) {
      LOOKALIKE_LETTER.lastIndex = at;
      const m = LOOKALIKE_LETTER.exec(text);
      nextLetter = m ? m.index : n;
    }
    if (nextLetter < n) found.push(nextLetter);
    const i = bisectRight(chainStarts, at) - 1;
    if (i >= 0 && chains[i][1] > at) found.push(at);
    else if (i + 1 < chains.length) found.push(chains[i + 1][0]);
    return found.length ? Math.min(...found) : null;
  };
  const lastChanged = (lo, hi) => {
    let last = lo;
    const idx = backwardsText.slice(n - hi, n - lo).search(new RegExp(LOOKALIKE_LETTER.source));
    if (idx >= 0) last = Math.max(last, hi - 1 - idx);
    const i = bisectLeft(chainStarts, hi) - 1;
    if (i >= 0 && chains[i][1] > lo) last = Math.max(last, Math.min(chains[i][1], hi) - 1);
    return last;
  };
  const reachRight = (c) => {
    REACH.lastIndex = c;
    return c + REACH.exec(copy)[0].length;
  };
  const reachLeft = (c) => {
    REACH.lastIndex = n - 1 - c;
    return n - (n - 1 - c + REACH.exec(backwardsCopy)[0].length);
  };
  // Python's _ANCHOR.search(copy, start, end): a match starting at or after `start` and ending
  // by `end`. Only the stretch is copied, plus the one character before it that the key
  // prefixes' lookbehind reads (copying copy[0:end] for every stretch was quadratic).
  const hasAnchor = (start, end) => {
    const from = Math.max(0, start - 1);
    ANCHOR.lastIndex = start - from;
    return ANCHOR.exec(copy.slice(from, end)) !== null;
  };

  const stretches = [];
  let at = 0;
  let c;
  while ((c = firstChanged(at)) !== null) {
    const start = reachLeft(c);
    let end = reachRight(c);
    let last;
    while ((last = lastChanged(c, end)) > c) {
      c = last;
      end = reachRight(c);
    }
    if (hasAnchor(start, end)) stretches.push([start, end]);
    at = end;
  }
  // Merge stretches that overlap or touch (one can reach back past the one before it).
  const merged = [];
  for (const [start, end] of stretches.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (merged.length && start <= merged[merged.length - 1][1]) merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** Matches in the look-alike copy that the raw pass could not have found (their characters differ from the text). */
function lookalikeMatches(text) {
  const { copy, chains } = lookalikeCopy(text);
  if (copy === text) return [];
  const pieces = [];
  let done = 0;
  for (const [start, end] of changedStretches(text, copy, chains)) {
    pieces.push('\n'.repeat(start - done), copy.slice(start, end));
    done = end;
  }
  if (done === 0) return [];
  pieces.push('\n'.repeat(copy.length - done));
  const scanned = pieces.join('');
  return tier1(scanned, text).filter((m) => text.slice(m.start, m.end) !== copy.slice(m.start, m.end));
}

// ---------------------------------------------------------------- reading 3: percent-encoded text (agent T37, A125 row 2)
//
// "4111%201111%201111%201111", or a whole prompt run through encodeURIComponent. Decoded as
// Python's urllib.parse.unquote_plus does: a run of "%xx" bytes is UTF-8 (a bad byte becomes
// U+FFFD), "+" is a space. Every character of the copy remembers the stretch of the text it
// came from, so a match is reported over the encoded form. One level only.

const PERCENT_BYTE = /%[0-9A-Fa-f]{2}/;
const PERCENT_RUN = /(?:%[0-9A-Fa-f]{2})+/g;

/** A decoded copy as pieces: the k-th character of a piece came from raw[rawStart + step·k, + step). */
class DecodedCopy {
  constructor() {
    this.parts = [];
    this.copyStarts = [];
    this.rawStarts = [];
    this.steps = [];
    this.single = []; // a piece of one character (it may be two UTF-16 units)
    this.length = 0;
  }
  add(piece, rawStart, step, single = false) {
    this.parts.push(piece);
    this.copyStarts.push(this.length);
    this.rawStarts.push(rawStart);
    this.steps.push(step);
    this.single.push(single);
    this.length += piece.length;
  }
  text() {
    return this.parts.join('');
  }
  /** The stretch of the text copy[start:end] came from: first raw character of its first character to the last of its last. */
  rawSpan(start, end) {
    const [first] = this.rawOf(start);
    const [lastStart, lastStep] = this.rawOf(end - 1);
    return [first, lastStart + lastStep];
  }
  rawOf(i) {
    const k = bisectRight(this.copyStarts, i) - 1;
    const step = this.steps[k];
    if (this.single[k]) return [this.rawStarts[k], step];
    return [this.rawStarts[k] + step * (i - this.copyStarts[k]), step];
  }
}

/** UTF-8 byte groups as the agent's _UTF8_CHAR splits them: one valid sequence, or one bad byte. */
function utf8Groups(bytes) {
  const groups = [];
  const cont = (i) => i < bytes.length && bytes[i] >= 0x80 && bytes[i] <= 0xbf;
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    let len = 1;
    if (b >= 0xc2 && b <= 0xdf && cont(i + 1)) len = 2;
    else if (b >= 0xe0 && b <= 0xef && cont(i + 1) && cont(i + 2)) len = 3;
    else if (b >= 0xf0 && b <= 0xf4 && cont(i + 1) && cont(i + 2) && cont(i + 3)) len = 4;
    groups.push([i, len]);
    i += len;
  }
  return groups;
}

function decodePercentRun(run, rawStart, copy) {
  const bytes = Uint8Array.from(run.slice(1).split('%'), (h) => parseInt(h, 16));
  if (bytes.every((b) => b < 0x80)) {
    // One byte, one character, three raw characters each. (A decoder, not fromCharCode(...bytes):
    // a long encoded prompt has more bytes than a function call takes arguments.)
    copy.add(new TextDecoder('windows-1252').decode(bytes), rawStart, 3);
    return;
  }
  // A bad sequence becomes U+FFFD, as errors="replace". ignoreBOM keeps a U+FEFF (an encoded
  // byte order mark) as a character, as Python's decode does; by default TextDecoder drops it.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  for (const [at, len] of utf8Groups(bytes)) {
    const s = decoder.decode(bytes.subarray(at, at + len));
    copy.add(String.fromCodePoint(s.codePointAt(0)), rawStart + 3 * at, 3 * len, true); // its first character, as [:1]
  }
}

function percentDecoded(text) {
  const copy = new DecodedCopy();
  let done = 0;
  for (const m of text.matchAll(PERCENT_RUN)) {
    if (m.index > done) copy.add(text.slice(done, m.index).replace(/\+/g, ' '), done, 1);
    decodePercentRun(m[0], m.index, copy);
    done = m.index + m[0].length;
  }
  if (done < text.length) copy.add(text.slice(done).replace(/\+/g, ' '), done, 1);
  return copy;
}

/** Matches in the percent-decoded copy, at raw positions. Nothing when the text holds no "%" + two hex digits. */
function percentMatches(text) {
  if (!PERCENT_BYTE.test(text)) return [];
  const copy = percentDecoded(text);
  return tier1(toAscii(copy.text())).map((m) => {
    const [start, end] = copy.rawSpan(m.start, m.end);
    return { category: m.category, value: m.value, start, end };
  });
}

// ---------------------------------------------------------------- reading 4: base64 runs (agent T37, A125 row 3; T61)
//
// A run of 20+ base64 characters (standard or URL-safe alphabet) is decoded; if it is clean
// UTF-8 text, it is scanned and every match is reported at the span of the whole run, so
// redaction replaces the whole blob. A run glued to a URL path ("x.com/<blob>") is tried from
// just after each of its first 8 "/". One level only.

const BASE64_MIN_RUN = 20;
const BASE64_RUN = new RegExp(`(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{${BASE64_MIN_RUN},}={0,2}`, 'g');
const NOT_TEXT = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;
const BASE64_SLASH_TRIES = 8;
const utf8Strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }); // keeps a leading U+FEFF, as Python does

/** The decoded text of a base64 run, or null: mixed alphabets, a bad length, not clean UTF-8 text. */
function base64Text(run) {
  const body = run.replace(/=+$/, '');
  const standard = /[+/]/.test(body);
  const urlSafe = /[-_]/.test(body);
  if (standard && urlSafe) return null;
  if (body.length % 4 === 1) return null; // a last group of one character carries no whole byte
  const padded = (urlSafe ? body.replace(/-/g, '+').replace(/_/g, '/') : body) + '='.repeat((4 - (body.length % 4)) % 4);
  let decoded;
  try {
    const binary = atob(padded);
    decoded = utf8Strict.decode(Uint8Array.from(binary, (ch) => ch.charCodeAt(0)));
  } catch {
    return null;
  }
  return NOT_TEXT.test(decoded) ? null : decoded;
}

/** [where its base64 text starts, the text]: the whole run, else after one of its first 8 "/"; null if none. */
function base64Part(run) {
  const whole = base64Text(run);
  if (whole !== null) return [0, whole];
  let slash = -1;
  for (let k = 0; k < BASE64_SLASH_TRIES; k++) {
    slash = run.indexOf('/', slash + 1);
    if (slash === -1 || run.length - (slash + 1) < BASE64_MIN_RUN) return null;
    const decoded = base64Text(run.slice(slash + 1));
    if (decoded !== null) return [slash + 1, decoded];
  }
  return null;
}

function base64Matches(text) {
  const found = [];
  for (const run of text.matchAll(BASE64_RUN)) {
    const part = base64Part(run[0]);
    if (!part) continue;
    const [skip, decoded] = part;
    for (const m of tier1(toAscii(decoded))) {
      found.push({ category: m.category, value: m.value, start: run.index + skip, end: run.index + run[0].length });
    }
  }
  return found;
}

/**
 * Every tier-1 detector over the text and over three other readings of it (look-alikes,
 * percent-decoded, base64), then repeats and nested keys out, dropOverlaps, and a card or
 * IBAN wholly inside a kept email added back (agent scan(), A122, A125). Full-width to
 * ASCII first (same length, so positions hold for the text as given). Sorted by start, then
 * longer first. The agent's codenames (T55) and document fingerprints (T56) are left out:
 * the contract lets the extension ignore them.
 */
function scan(text) {
  const t = toAscii(String(text || ''));
  const matches = withoutNestedKeys(withoutRepeats([...tier1(t), ...lookalikeMatches(t), ...percentMatches(t), ...base64Matches(t)]));
  return addBackInsideEmails(matches, dropOverlaps(matches));
}

if (typeof module !== 'undefined') {
  module.exports = { scan, dropOverlaps, luhnOk, cardOk, ibanOk, afmOk, amkaOk, IBAN_LENGTHS, KNOWN_KEY_PREFIXES };
}
