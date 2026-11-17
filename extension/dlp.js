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

/** Luhn checksum (cards, and the AMKA's last digit). */
function luhnOk(digits) {
  if (!/^[0-9]+$/.test(digits)) return false;
  let total = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]); // from the right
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
  return digits.length >= 13 && digits.length <= 19 && '23456'.includes(digits[0]) && luhnOk(digits);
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

// ---------------------------------------------------------------- detectors

// A digit, then 12–18 more, each optionally preceded by a space or dash; not glued to other digits.
const CARD_CANDIDATE = /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g;
// Start of an IBAN: 2 letters + 2 digits, not preceded by a letter or digit.
const IBAN_START = /(?<![A-Za-z0-9])[A-Za-z]{2}[0-9]{2}/g;
const AFM_CANDIDATE = /(?<![0-9])[0-9]{9}(?![0-9])/g;
const AMKA_CANDIDATE = /(?<![0-9])[0-9]{11}(?![0-9])/g;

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
    const digits = m[0].replace(/[ -]/g, '');
    if (cardOk(digits)) found.push({ category: 'credit_card', value: digits, start: m.index, end: m.index + m[0].length });
  }
  return found;
}

/** From `start` (2 letters + 2 digits), take targetLen letters/digits with at most one space or dash between neighbours. */
function takeIbanCandidate(text, start, targetLen) {
  const chars = [text.slice(start, start + 4).toUpperCase()];
  let i = start + 4;
  for (let n = 0; n < targetLen - 4; n++) {
    if (i < text.length && (text[i] === ' ' || text[i] === '-')) i++;
    if (i >= text.length || !/[A-Za-z0-9]/.test(text[i])) return null;
    chars.push(text[i].toUpperCase());
    i++;
  }
  if (i < text.length && /[A-Za-z0-9]/.test(text[i])) return null; // must not continue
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
    const targetLen = IBAN_LENGTHS[m[0].slice(0, 2).toUpperCase()];
    if (targetLen) {
      const c = takeIbanCandidate(text, start, targetLen);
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

function digitMatches(text, candidate, ok, category) {
  const found = [];
  for (const m of text.matchAll(candidate)) {
    if (ok(m[0])) found.push({ category, value: m[0], start: m.index, end: m.index + m[0].length });
  }
  return found;
}

function apiKeyMatches(text) {
  const found = [];
  for (const pattern of API_KEY_PATTERNS) {
    for (const m of text.matchAll(pattern)) found.push({ category: 'api_key', value: m[0], start: m.index, end: m.index + m[0].length });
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
 * Drop a match only when it lies wholly inside a longer kept one (an AFM inside an IBAN).
 * Partial overlaps keep both; an api_key is never dropped. Result: text order, longer first. (A27)
 */
function dropOverlaps(matches) {
  const bestFirst = [...matches].sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const kept = [];
  for (const m of bestFirst) {
    if (m.category === 'api_key') {
      kept.push(m);
      continue;
    }
    const inside = kept.some((k) => k.start <= m.start && m.end <= k.end);
    if (!inside) kept.push(m);
  }
  return kept.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
}

/** Every tier-1 detector over the text, then dropOverlaps. */
function scan(text) {
  const t = String(text || '');
  return dropOverlaps([
    ...cardMatches(t),
    ...ibanMatches(t),
    ...digitMatches(t, AFM_CANDIDATE, afmOk, 'afm'),
    ...digitMatches(t, AMKA_CANDIDATE, amkaOk, 'amka'),
    ...apiKeyMatches(t),
    ...emailMatches(t),
  ]);
}

if (typeof module !== 'undefined') {
  module.exports = { scan, dropOverlaps, luhnOk, cardOk, ibanOk, afmOk, amkaOk, IBAN_LENGTHS };
}
