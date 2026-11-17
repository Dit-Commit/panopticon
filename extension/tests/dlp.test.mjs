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
