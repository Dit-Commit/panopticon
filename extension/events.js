// events.js — turns scan() matches into the three things the server may see: counts per
// category, a masked snippet and a keyed hash. Port of agent/panopticon_agent/events.py.
//
// Raw text and match values are used here only in memory, to mask and to hash. Nothing
// here logs them, and the event objects built here never contain them.
//
// Plain script: globals for content.js; exports for Node at the end.

const CONTEXT_CHARS = 40; // agent-event.schema.json: "Up to 40 characters of context around the first match"
const MAX_SNIPPET = 160; // agent-event.schema.json: redacted_snippet maxLength
const HASH_PREFIX = 'hmac:';

// Letters/digits left visible at the (start, end) of a masked match, per category (agent decision A19/A25).
// "GR16 **** **** **** 4421", "**** **** **** 1234", "*******42", "sk-****…a9f2".
const VISIBLE_ENDS = { iban: [4, 4], credit_card: [0, 4], afm: [0, 2], amka: [0, 2], api_key: [2, 4] };
const DEFAULT_VISIBLE_ENDS = [0, 4]; // email and anything new
const FULL_MASK_FACTOR = 2; // a short match (≤ 2 × visible) is masked completely

const isAlnum = (ch) => /[\p{L}\p{N}]/u.test(ch); // Python's str.isalnum(): Greek letters count

/** [{category, count}] in order of first appearance. */
function countByCategory(matches) {
  const counts = new Map();
  for (const m of matches) counts.set(m.category, (counts.get(m.category) || 0) + 1);
  return [...counts].map(([category, count]) => ({ category, count }));
}

/** The positions one match masks, judged on the ORIGINAL text: only letters/digits, keeping the visible ends. */
function positionsToMask(text, match) {
  const positions = [];
  for (let i = match.start; i < match.end; i++) if (isAlnum(text[i])) positions.push(i);
  const [keepStart, keepEnd] = VISIBLE_ENDS[match.category] || DEFAULT_VISIBLE_ENDS;
  if (positions.length <= FULL_MASK_FACTOR * (keepStart + keepEnd)) return positions;
  return positions.slice(keepStart, positions.length - keepEnd);
}

/** The whole text with every match masked in place (same length). Used for redact. */
function maskText(text, matches) {
  const hidden = new Set();
  for (const m of matches) {
    if (m.start < 0 || m.start >= m.end || m.end > text.length) throw new RangeError('match positions out of range');
    for (const p of positionsToMask(text, m)) hidden.add(p);
  }
  let out = '';
  for (let i = 0; i < text.length; i++) out += hidden.has(i) ? '*' : text[i];
  return out;
}

/** Mask every match, then cut 40 characters each side of the first match. Never longer than 160. */
function redactedSnippet(text, matches) {
  const masked = maskText(text, matches);
  const first = matches.reduce((a, b) => (b.start < a.start ? b : a));
  const begin = Math.max(0, first.start - CONTEXT_CHARS);
  return masked.slice(begin, first.end + CONTEXT_CHARS).slice(0, MAX_SNIPPET);
}

const hexToBytes = (hex) => Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
const bytesToHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** "hmac:" + HMAC-SHA256 hex of the values, sorted and joined with "\n", keyed with the 32-byte hash_key. */
async function contentHash(matches, hashKeyHex) {
  const subtle = (globalThis.crypto || {}).subtle;
  const key = await subtle.importKey('raw', hexToBytes(hashKeyHex), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const message = new TextEncoder().encode(matches.map((m) => m.value).sort().join('\n'));
  return HASH_PREFIX + bytesToHex(await subtle.sign('HMAC', key, message));
}

/** UTC to the second, ending in Z. */
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * The body of an event as the content script hands it to the service worker, which adds
 * event_id, agent_id and policy_version. `kind` is the contract event_type.
 */
function baseEvent(kind, { tool, domain, action }) {
  return {
    occurred_at: nowIso(),
    event_type: kind,
    ai_tool: tool,
    domain,
    process: navigator.userAgentData && navigator.userAgentData.brands.some((b) => /Edge/i.test(b.brand)) ? 'msedge' : 'chrome',
    action_taken: action,
    dlp_matches: [],
    redacted_snippet: null,
    content_hash: null,
  };
}

/** dlp_match event: counts and hash from `matches`; `alsoMask` (categories the policy ignores) is masked in the snippet only. */
async function dlpMatchEvent({ tool, domain, action, text, matches, alsoMask = [], hashKey }) {
  if (matches.length === 0) throw new Error('dlp_match needs at least one match');
  return {
    ...baseEvent('dlp_match', { tool, domain, action }),
    dlp_matches: countByCategory(matches),
    redacted_snippet: redactedSnippet(text, [...matches, ...alsoMask]),
    content_hash: await contentHash(matches, hashKey),
  };
}

// ---------------------------------------------------------------- request bodies (hook.js)

// dlp.js's scan(): a global in the browser, required in Node tests.
const scanText = (t) => (typeof scan === 'function' ? scan : require('./dlp.js').scan)(t);

/** Form-encoded ("a=1&b=%CE%91"): Gemini sends prompts this way. Everything else is scanned as written (JSON, text). */
const isFormBody = (contentType, body) =>
  /x-www-form-urlencoded/i.test(contentType || '') || (!contentType && /^[\w.%-]+=[^&]*(&[\w.%-]+=[^&]*)*$/.test(body) && /%[0-9A-F]{2}/i.test(body));

/**
 * The text to scan in a request body. Form bodies are decoded first, so "GR16%200110…" is
 * seen as "GR16 0110…". JSON stays as is: digits and Greek letters survive JSON escaping.
 */
function bodyText(body, contentType) {
  if (!isFormBody(contentType, body)) return body;
  try {
    return [...new URLSearchParams(body).values()].join('\n');
  } catch {
    return body;
  }
}

/** The same body with every match masked, in the body's own encoding (form values are masked one by one, then re-encoded). */
function maskBody(body, contentType) {
  if (!isFormBody(contentType, body)) return maskText(body, scanText(body));
  const params = new URLSearchParams(body);
  const out = new URLSearchParams();
  for (const [k, v] of params) out.append(k, maskText(v, scanText(v)));
  return out.toString();
}

if (typeof module !== 'undefined') {
  module.exports = { countByCategory, maskText, redactedSnippet, contentHash, nowIso, baseEvent, dlpMatchEvent, bodyText, maskBody, VISIBLE_ENDS };
}
