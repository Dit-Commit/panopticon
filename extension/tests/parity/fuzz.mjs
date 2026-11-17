// Texts for the agent-parity fixture (see refresh.sh): the recorded agent test texts, the
// shared prompts, then `count` random texts built from the pieces the DLP rules care about.
//   node fuzz.mjs <recorded.json> <prompts.jsonl> <out.json> <count> [seed] [max-length]
// Seeded (mulberry32), so the same arguments give the same texts.
import { readFileSync, writeFileSync } from 'node:fs';
const [, , recorded, prompts, out, nArg, seedArg, maxArg] = process.argv;
let seed = Number(seedArg || 1) >>> 0;
const maxLength = Number(maxArg || Infinity);
const rnd = () => { // mulberry32
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (a) => a[Math.floor(rnd() * a.length)];
const VALUES = ['4111111111111111', '5500005555555559', '378282246310005', '4111111111111112', 'GR1601101250000000012300695',
  'DE89370400440532013000', 'gb82west12345698765432', '123456783', '123456784', '090000045', '15038500003', '01010000000', '31028500003',
  '0', '1', '12', '42', '2024', '10', '000', '999999999999'];
const SEPS = [' ', '-', '.', ' ', ' ', '\t', '–', ',', '  ', '. ', '\n', '/', ''];
const ZWS = ['​', '‌', '‍', '﻿'];
const WORDS = ['ΑΦΜ', 'Α.Φ.Μ.', 'α.φ.μ', 'AFM', 'a.f.m.', 'VAT', 'vat', 'TIN', 'Tax ID', 'tax-id', 'TAX  number', 'φορολογικός', 'ΦΟΡΟΛΟΓΙΚΟΥ',
  'ΑΜΚΑ', 'Α.Μ.Κ.Α.', 'a.m.k.a', 'AMKA', 'SSN', 'social security', 'κοινωνικής ασφάλισης', 'ΚΟΙΝΩΝΙΚΗΣ ΑΣΦΑΛΙΣΗΣ', 'κοινωνική ασφάλιση',
  'άφμ', 'αφ́μ', 'SAFMODE', 'vatican', 'ssnx', 'xssn', 'Ο πελάτης', 'IBAN', 'card', 'Paid', 'v', 'items', 'έχει', 'ΑΦΜ:', 'AFM=',
  'x́ssn', 'İ', 'ς', 'ΣΣΝ', '😀', 'a', 'Z', '_', '½', '²', '٤'];
const PUNCT = [' ', ' ', ' ', '\n', ': ', ', ', '. ', '.', ',', '(', ')', '"', '#', '1. ', 'GR', 'sk-', '@'];
const FW = (s) => s.replace(/[0-9A-Za-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));

function grouped(v) {
  // Split into random groups with random separators and sprinkle zero-width characters.
  let s = '';
  const sep = pick(SEPS);
  const mixed = rnd() < 0.3;
  for (let i = 0; i < v.length; i++) {
    s += v[i];
    if (i < v.length - 1) {
      if (rnd() < 0.25) s += mixed ? pick(SEPS) : sep;
      if (rnd() < 0.05) s += pick(ZWS);
    }
  }
  return s;
}
const styles = [
  (v) => v,
  (v) => v.replace(/(.{4})(?!$)/g, '$1 '),
  (v) => v.replace(/(.{4})(?!$)/g, '$1.'),
  (v) => v.replace(/(.{4})(?!$)/g, '$1-'),
  (v) => (v.length === 9 ? `${v.slice(0, 3)}${pick(SEPS)}${v.slice(3, 6)}${pick(SEPS)}${v.slice(6)}` : v),
  (v) => (v.length === 9 ? v.replace(/(\d{3})(?!$)/g, `$1${pick([' ', '.', '-'])}`) : v),
  (v) => (v.length === 11 ? `${v.slice(0, 6)}${pick(SEPS)}${v.slice(6)}` : v),
  grouped,
  (v) => FW(v),
];
function piece() {
  const r = rnd();
  if (r < 0.4) return pick(styles)(pick(VALUES));
  if (r < 0.7) return rnd() < 0.15 ? FW(pick(WORDS)) : pick(WORDS);
  if (r < 0.8) return pick(ZWS);
  if (r < 0.9) return String(Math.floor(rnd() * 1000));
  return 'x'.repeat(Math.floor(rnd() * 45));
}
// Very long texts (the agent's speed tests) are left out to keep the fixture small.
const texts = new Set(JSON.parse(readFileSync(recorded, 'utf8')).filter((t) => t.length <= maxLength));
for (const l of readFileSync(prompts, 'utf8').split('\n').filter(Boolean)) texts.add(JSON.parse(l).text);
const target = texts.size + Number(nArg || 0);
while (texts.size < target) {
  let t = '';
  const k = 1 + Math.floor(rnd() * 8);
  for (let i = 0; i < k; i++) t += piece() + pick(PUNCT);
  texts.add(t);
}
writeFileSync(out, JSON.stringify([...texts]));
