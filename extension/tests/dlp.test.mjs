// node --test tests/   (Node 20+). Runs the shared prompt set and the masking/hash rules.
// Same test values as the desktop agent's tests (published test numbers, nobody's real data).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';

const require = createRequire(import.meta.url);
const { scan, luhnOk, cardOk, ibanOk, afmOk, amkaOk, dropOverlaps } = require('../dlp.js');
const { maskText, redactedSnippet, countByCategory, contentHash } = require('../events.js');
const { decide, splitByPolicy } = require('../policy.js');
const { siteFor, toolFromPolicy } = require('../sites.js');

const counts = (text) => countByCategory(scan(text));

test('validators', () => {
  assert.equal(luhnOk('4111111111111111'), true);
  assert.equal(luhnOk('4111111111111112'), false);
  assert.equal(cardOk('4111111111111111'), true);
  assert.equal(cardOk('1111111111111117'), false); // starts with 1
  assert.equal(ibanOk('GR1601101250000000012300695'), true);
  assert.equal(ibanOk('GR1601101250000000012300696'), false);
  assert.equal(ibanOk('XX1601101250000000012300695'), false); // unknown country
  assert.equal(afmOk('123456783'), true);
  assert.equal(afmOk('123456784'), false);
  assert.equal(amkaOk('15038500003'), true);
  assert.equal(amkaOk('31028500003'), false); // 31 February
});

const prompts = readFileSync(new URL('./prompts.jsonl', import.meta.url), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l));
for (const p of prompts) {
  test(`prompt: ${p.name}`, () => assert.deepEqual(counts(p.text), p.expect));
}

test('match positions cover the raw text, spaces included', () => {
  const text = 'pay GR16 0110 1250 0000 0001 2300 695 now';
  const [m] = scan(text);
  assert.equal(text.slice(m.start, m.end), 'GR16 0110 1250 0000 0001 2300 695');
  assert.equal(m.value, 'GR1601101250000000012300695');
});

test('a 9-digit run inside an IBAN is not also an AFM (overlap dropped)', () => {
  const inner = { category: 'afm', value: '123456783', start: 10, end: 19 };
  const outer = { category: 'iban', value: 'x', start: 4, end: 31 };
  assert.deepEqual(dropOverlaps([inner, outer]).map((m) => m.category), ['iban']);
});

test('masking keeps the shape and the visible ends', () => {
  assert.equal(maskText('card 4111 1111 1111 1111 exp 09/28', scan('card 4111 1111 1111 1111 exp 09/28')), 'card **** **** **** 1111 exp 09/28');
  const iban = 'GR16 0110 1250 0000 0001 2300 695';
  const masked = maskText(iban, scan(iban));
  assert.ok(masked.startsWith('GR16 ') && masked.endsWith('0 695'), masked);
  assert.equal(masked.replace(/[^*]/g, '').length, 19); // 27 letters/digits − 4 − 4
  assert.equal(maskText('ΑΦΜ 123456783', scan('ΑΦΜ 123456783')), 'ΑΦΜ *******83');
  assert.equal(maskText('key sk-proj-Tq8vX2mN4pL7rK9sW3eY6uB1cD5fG0hJ', scan('key sk-proj-Tq8vX2mN4pL7rK9sW3eY6uB1cD5fG0hJ')).endsWith('G0hJ'), true);
  assert.equal(maskText('a@example.com', scan('a@example.com')), '*@******e.com'); // email: default ends (0, 4): the last 4 letters/digits stay
});

test('snippet: 40 characters of context each side, never over 160', () => {
  const text = 'x'.repeat(100) + ' 4111 1111 1111 1111 ' + 'y'.repeat(100);
  const s = redactedSnippet(text, scan(text));
  assert.equal(s.length, 40 + 19 + 40); // the spaces around the card are part of the 40-character context
  assert.ok(s.includes('**** **** **** 1111'));
  const long = 'z'.repeat(10) + ' ' + '4111 1111 1111 1111 '.repeat(20);
  assert.ok(redactedSnippet(long, scan(long)).length <= 160);
});

test('content hash matches HMAC-SHA256 over sorted values', async () => {
  const key = '9670911603250151debb67a2bb0ff78800c0ec2e831b4881e56cca199ea03c33';
  const text = 'ΑΦΜ 123456783 και IBAN GR16 0110 1250 0000 0001 2300 695';
  const h = await contentHash(scan(text), key);
  const expected = createHmac('sha256', Buffer.from(key, 'hex')).update(['123456783', 'GR1601101250000000012300695'].sort().join('\n')).digest('hex');
  assert.equal(h, 'hmac:' + expected);
});

const policy = {
  policy_version: 4, mode: 'warn', fail_mode: 'closed', allowed_ai_tools: ['Microsoft Copilot'], blocked_ai_tools: ['DeepSeek'],
  dlp_categories: ['iban', 'credit_card', 'afm', 'amka', 'api_key'],
  ai_tool_domains: { ChatGPT: ['chatgpt.com', 'chat.openai.com'], DeepSeek: ['chat.deepseek.com'] }, heartbeat_seconds: 30, coach_message: 'No.',
};

test('decide follows the agent’s four rules', () => {
  assert.equal(decide(policy, 'DeepSeek', []), 'blocked');
  assert.equal(decide(policy, 'ChatGPT', [], true), 'blocked'); // fail closed
  assert.equal(decide({ ...policy, fail_mode: 'open' }, 'ChatGPT', [], true), 'logged');
  assert.equal(decide(policy, 'ChatGPT', ['iban']), 'warned');
  assert.equal(decide({ ...policy, mode: 'redact' }, 'ChatGPT', ['afm']), 'redacted');
  assert.equal(decide(policy, 'Microsoft Copilot', ['iban']), 'warned'); // allowed tools still get data checks
  assert.equal(decide(policy, 'ChatGPT', ['email']), 'logged'); // category not in the policy
  assert.equal(decide(policy, 'ChatGPT', []), 'logged');
});

test('splitByPolicy keeps unlisted categories for masking only', () => {
  const { listed, other } = splitByPolicy(policy, scan('a@example.com and GR16 0110 1250 0000 0001 2300 695'));
  assert.deepEqual(listed.map((m) => m.category), ['iban']);
  assert.deepEqual(other.map((m) => m.category), ['email']);
});

test('sites: host → site and policy → tool name', () => {
  assert.equal(siteFor('chat.openai.com').tool, 'ChatGPT');
  assert.equal(siteFor('localhost:3100').tool, 'Test chat');
  assert.equal(siteFor('example.com'), null);
  assert.equal(toolFromPolicy(policy, 'chatgpt.com'), 'ChatGPT');
  assert.equal(toolFromPolicy(policy, 'localhost:3100'), null);
});

// ---------------------------------------------------------------- request bodies (hook.js path)

const { bodyText, maskBody } = require('../events.js');
const { looksLikeSend } = require('../sites.js');

test('JSON bodies (ChatGPT, Claude): only string values are scanned, masked in place', () => {
  const body = '{"model":"gpt-x","id":12345678901234567890,"messages":[{"content":{"parts":["Στείλε στο GR16 0110 1250 0000 0001 2300 695"]}}]}';
  assert.equal(bodyText(body, 'application/json'), 'gpt-x\nΣτείλε στο GR16 0110 1250 0000 0001 2300 695');
  assert.deepEqual(countByCategory(scan(bodyText(body, 'application/json'))), [{ category: 'iban', count: 1 }]);
  const masked = maskBody(body, 'application/json');
  assert.doesNotThrow(() => JSON.parse(masked)); // still valid JSON
  assert.ok(masked.includes('GR16 **** ') && !masked.includes('0110 1250'));
  assert.ok(masked.includes('"id":12345678901234567890')); // numbers untouched, byte for byte
});

test('redact masks only the policy\'s categories in what is sent (agent A46); others stay as written', () => {
  const prompt = 'Card 4111 1111 1111 1111, write to anna@example.com';
  // The policy's own split (as content.js passes it); this policy doesn't list email.
  const only = (ms) => splitByPolicy({ dlp_categories: ['credit_card', 'iban'] }, ms).listed;
  // JSON body
  const json = maskBody(JSON.stringify({ messages: [prompt] }), 'application/json', only);
  assert.ok(json.includes('**** **** **** 1111') && json.includes('anna@example.com'), json);
  // Form body (Gemini), with the prompt as JSON inside a form value
  const form = new URLSearchParams(maskBody(new URLSearchParams({ 'f.req': JSON.stringify([[prompt]]) }).toString(), 'application/x-www-form-urlencoded', only));
  assert.ok(form.get('f.req').includes('**** **** **** 1111') && form.get('f.req').includes('anna@example.com'), form.get('f.req'));
  // Plain text
  const text = maskBody(prompt, 'text/plain', only);
  assert.equal(text, 'Card **** **** **** 1111, write to anna@example.com');
  // Without a list, everything found is masked (unchanged default)
  assert.ok(!maskBody(prompt, 'text/plain').includes('anna@example.com'));
});

test('telemetry numbers are not card numbers (ChatGPT web vitals)', () => {
  // A float whose decimals are 16 digits that happen to pass Luhn.
  const body = '{"events":[{"target":"composer_prompt"},{"values":[2.4123456789017587]},{"metric":"web.vitals.soft_navigation"}]}';
  assert.deepEqual(scan(bodyText(body, 'application/json')), []);
  assert.equal(maskBody(body, 'application/json'), body);
});

test('form bodies (Gemini) are decoded before scanning and re-encoded after masking', () => {
  const prompt = '[["Ο ΑΦΜ μου είναι 123456783"]]';
  const body = new URLSearchParams({ 'f.req': prompt, at: 'token123' }).toString();
  assert.ok(body.includes('%')); // really encoded
  assert.deepEqual(countByCategory(scan(bodyText(body, 'application/x-www-form-urlencoded;charset=UTF-8'))), [{ category: 'afm', count: 1 }]);
  assert.deepEqual(countByCategory(scan(bodyText(body, ''))), [{ category: 'afm', count: 1 }]); // detected without a content type too
  const masked = new URLSearchParams(maskBody(body, 'application/x-www-form-urlencoded'));
  assert.equal(masked.get('f.req'), '[["Ο ΑΦΜ μου είναι *******83"]]');
  assert.equal(masked.get('at'), 'token123'); // other fields untouched
});

test('generic send-button labels', () => {
  for (const yes of ['Send message', 'send-button', 'Submit', 'Αποστολή', 'Ask']) assert.equal(looksLikeSend(yes), true, yes);
  for (const no of ['Sender settings', 'Attach file', 'New chat', 'Voice mode']) assert.equal(looksLikeSend(no), false, no);
});

// ---- Agent rule changes T28, T29, T32 (agent/docs/DLP-CHANGES-FOR-EXTENSION.md) ----

const cats = (text) => scan(text).map((m) => m.category);
const values = (text) => scan(text).map((m) => m.value);

test('full-width digits are read as ASCII, positions unchanged (T28)', () => {
  const text = 'card ４１１１ １１１１ １１１１ １１１１ ok';
  const [m] = scan(text);
  assert.equal(m.value, '4111111111111111');
  assert.equal(text.slice(m.start, m.end), '４１１１ １１１１ １１１１ １１１１');
});

test('card separators: one of space/nbsp/dash/en dash, or dots only; never tab or ". " (A117)', () => {
  for (const ok of ['4111 1111-1111 1111', '4111 1111 1111–1111', '4111.1111.1111.1111', '4111​111111111111'])
    assert.deepEqual(values(ok), ['4111111111111111'], JSON.stringify(ok));
  for (const no of ['4111\t1111\t1111\t1111', '4111  1111  1111  1111', '4111. 1111. 1111. 1111', '4111 1111.1111 1111', '4111\n1111\n1111\n1111'])
    assert.deepEqual(cats(no), [], JSON.stringify(no));
});

test('a card never swallows the number next to it (T28 review cases)', () => {
  for (const text of ['Paid with 4111 1111 1111 1111. 123 left.', '1. 4111 1111 1111 1111', 'v2024.4111 1111 1111 1111',
    '1\t4111 1111 1111 1111\tPaid', 'Card 4111111111111111. 42 items.'])
    assert.deepEqual(values(text), ['4111111111111111'], JSON.stringify(text));
  assert.deepEqual(cats('4111111111111111​12345'), []); // zero-width glues: one longer number
});

test('IBAN: separators after the country code, tabs and dots allowed (A114)', () => {
  for (const text of ['GR 16 0110 1250 0000 0001 2300 695', 'GR16\t0110\t1250\t0000\t0001\t2300\t695', 'GR16.0110.1250.0000.0001.2300.695'])
    assert.deepEqual(values(text), ['GR1601101250000000012300695'], JSON.stringify(text));
  assert.deepEqual(cats('GR16 0110 1250 0000 0001 2300\n695'), []); // never across a line break
});

test('ΑΦΜ and ΑΜΚΑ need their own context word nearby (T29, A115)', () => {
  assert.deepEqual(cats('123456783'), []); // bare number: not an ΑΦΜ any more
  assert.deepEqual(cats('order 15038500003 shipped'), []);
  for (const text of ['ΑΦΜ 123456783', 'Α.Φ.Μ.: 123456783', 'VAT 123456783', 'Tax-ID 123456783', 'ο φορολογικός αριθμός 123456783',
    'ΑΦΜ123456783', 'άφμ 123456783', '123456783 (A.F.M.)'])
    assert.deepEqual(cats(text), ['afm'], JSON.stringify(text));
  for (const text of ['ΑΜΚΑ 15038500003', 'SSN 150385-00003', 'αριθμός κοινωνικής ασφάλισης 15038500003'])
    assert.deepEqual(cats(text), ['amka'], JSON.stringify(text));
  assert.deepEqual(cats('ΑΜΚΑ 123456783'), []); // the other category's word does not count
  assert.deepEqual(cats('SAFMODE 123456783'), []); // not a whole word
  assert.deepEqual(cats(`ΑΦΜ ${'x'.repeat(40)} 123456783`), []); // more than 40 characters away
});

test('ΑΦΜ groupings: 3-3-3 with the same separator; decimals and longer runs dropped (A115, A117)', () => {
  for (const text of ['ΑΦΜ 123 456 783', 'ΑΦΜ 123-456-783', 'ΑΦΜ 123.456.783']) assert.deepEqual(values(text), ['123456783'], text);
  for (const text of ['ΑΦΜ 123 456-783', 'ΑΦΜ 10.123.456.783', 'ΑΦΜ 37.123456783', 'ΑΦΜ 123456783,50', 'ΑΦΜ 123456783​000'])
    assert.deepEqual(cats(text), [], JSON.stringify(text));
  assert.deepEqual(cats('ΑΦΜ 123456783.'), ['afm']); // a sentence-ending dot is fine
});

test('overlaps: one pass gives the same answer, api_key always kept (A119)', () => {
  const many = Array.from({ length: 20000 }, (_, i) => ({ category: 'email', value: 'x', start: i, end: i + 2 }));
  const t = Date.now();
  assert.equal(dropOverlaps(many).length, 20000); // partial overlaps all kept
  assert.ok(Date.now() - t < 1000, 'linear');
  const key = { category: 'api_key', value: 'k', start: 5, end: 10 };
  const outer = { category: 'email', value: 'e', start: 0, end: 20 };
  assert.deepEqual(dropOverlaps([key, outer]).map((m) => m.category), ['email', 'api_key']);
});

// ---- Agent rule changes T35, T37, T58, T61 (ported Thu 19 Nov) ----

test('other readings: percent-encoded and base64 text is decoded and scanned, reported over the encoded form (T37)', () => {
  const pct = 'Use%20sk-ant-api03-TEST0000example0000KEY0000%20now';
  const [key] = scan(pct);
  assert.equal(key.category, 'api_key');
  assert.equal(key.value, 'sk-ant-api03-TEST0000example0000KEY0000');
  assert.equal(pct.slice(key.start, key.end), 'sk-ant-api03-TEST0000example0000KEY0000');
  assert.deepEqual(cats('%CE%91%CE%A6%CE%9C%20123456783'), ['afm']); // "ΑΦΜ 123456783", encoded
  const blob = Buffer.from('Το IBAN είναι GR16 0110 1250 0000 0001 2300 695.').toString('base64');
  const text = `Decode this: ${blob}`;
  const [iban] = scan(text);
  assert.equal(iban.value, 'GR1601101250000000012300695');
  assert.equal(text.slice(iban.start, iban.end), blob); // the whole blob is masked
  assert.deepEqual(cats('100% sure, 50% off'), []); // a % without two hex digits is not encoding
});

test('look-alike characters next to digits are read as digits; ordinary words are not (T37, A132, T61)', () => {
  assert.deepEqual(values('4lll llll llll llll'), ['4111111111111111']);
  assert.deepEqual(values('ΑΦΜ l23456783'), ['123456783']);
  assert.deepEqual(values('GRl6 ΟllΟ l250 0000 000l 2300 695'), ['GR1601101250000000012300695']);
  for (const text of ['Hello world 2024', '0874 or 1234', '0874-or', '4111 lol']) assert.deepEqual(cats(text), [], text);
});

test('emails: file names, SSH remotes and empty local parts are not emails; a card typed as one still counts (T35, A122)', () => {
  for (const text of ['icon@2x.png', 'git@github.com:org/repo.git', '---@example.com', '.jane@example.com', 'jane.@example.com'])
    assert.deepEqual(cats(text), [], text);
  assert.deepEqual(cats('To jane@example.com: hi'), ['email']);
  assert.deepEqual(cats('4111-1111-1111-1111@example.com').sort(), ['credit_card', 'email']);
});

test('an IBAN starting inside an IBAN-shaped reference is found too (A122)', () => {
  // "BE90 1234 5678 GR16" passes the Belgian mod-97 check by chance; the scan used to jump past
  // it and miss the real GR16 IBAN that starts inside it. Both are reported, as by the agent.
  assert.deepEqual(values('BE90 1234 5678 GR16 0110 1250 0000 0001 2300 695'), ['BE9012345678GR16', 'GR1601101250000000012300695']);
});

test('API keys: zero-width characters inside are found and left out of the value (T37)', () => {
  const key = 'sk-proj-Zx8kP2mQ9vL4nR7wT1yB6cF3hJ5sD0gA​8eN2uX4z123';
  const found = scan(`api_key = "${key}"`);
  assert.equal(found.length, 1); // one key, not also a shorter one from the entropy rule
  assert.equal(found[0].value, key.replace('​', ''));
});

test('keys with no known prefix: a random token after a key word; not hashes, UUIDs or URLs (T58)', () => {
  const token = 'Zx8kP2mQ9vL4nR7wT1yB6cF3hJ5sD0gA8eN2uX4z';
  assert.deepEqual(values(`secret: ${token}`), [token]);
  assert.deepEqual(cats(token), []); // no key word before it
  assert.deepEqual(cats(`token ${'9f86d081884c7d659a2feaa0c55ad015a3bf4f1b'}`), []); // a git hash
  assert.deepEqual(cats('key 123e4567-e89b-12d3-a456-426614174000'), []); // a UUID
  assert.deepEqual(cats('token https://example.com/api/v2/orgs/abc123/members/def456/x'), []);
  // Masked with nothing visible at the start: its first characters are as secret as the rest.
  const text = `secret: ${token}`;
  assert.equal(maskText(text, scan(text)), `secret: ${'*'.repeat(token.length - 4)}${token.slice(-4)}`);
  // A known prefix still shows its first 2 (part of the fixed prefix).
  assert.ok(maskText('sk-proj-Tq8vX2mN4pL7rK9sW3eY6uB1cD5fG0hJ', scan('sk-proj-Tq8vX2mN4pL7rK9sW3eY6uB1cD5fG0hJ')).startsWith('sk-*'));
});

test('look-alike chains stay linear: 200 KB of chain-forming text scans fast (the agent\'s version takes over a minute)', () => {
  const t = Date.now();
  scan('l1O0 Il|o '.repeat(20000));
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t} ms`);
});

// Every case the agent's own scan() was run on (tests/parity/refresh.sh): the same matches,
// values and positions. When this fails after an agent change, port the change into dlp.js.
const parity = JSON.parse(readFileSync(new URL('./agent-parity.json', import.meta.url), 'utf8'));
test(`same results as the agent's scan() on ${parity.cases.length} texts`, () => {
  const wrong = [];
  for (const [text, expected] of parity.cases) {
    const got = scan(text).map((m) => [m.category, m.value, m.start, m.end]);
    if (JSON.stringify(got) !== JSON.stringify(expected)) wrong.push({ text, expected, got });
  }
  assert.deepEqual(wrong.slice(0, 5), []);
});
