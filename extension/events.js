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

// Letters/digits left visible at the (start, end) of a masked match, per category (agent
// events.py VISIBLE_ENDS, decisions A19/A25/A93; T55/T56 for the last two).
// "GR16 **** **** **** 4421", "**** **** **** 1234", "*******42", "sk-****…a9f2".
// The extension finds only the first six; the rest keep the table the same as the agent's.
const VISIBLE_ENDS = {
  iban: [4, 4], credit_card: [0, 4], afm: [0, 2], amka: [0, 2],
  api_key: [2, 4], // with a known prefix: the first 2 are part of it (sk, AK, gh, gi, xo, AI)
  person_name: [0, 0], phone: [0, 2], codename: [0, 0], confidential_doc: [0, 0],
};
// An api_key with no known prefix (the entropy rule, agent T58): its first characters are secret.
const UNKNOWN_KEY_VISIBLE_ENDS = [0, 4];
const DEFAULT_VISIBLE_ENDS = [0, 4]; // email and anything new
const FULL_MASK_FACTOR = 2; // a short match (≤ 2 × visible) is masked completely
// dlp.js's KNOWN_KEY_PREFIXES: a global in the browser, required in Node tests.
const knownKeyPrefixes = () => (typeof KNOWN_KEY_PREFIXES !== 'undefined' ? KNOWN_KEY_PREFIXES : require('./dlp.js').KNOWN_KEY_PREFIXES);

/** (visible at start, visible at end) for one match (agent events.py _visible_ends). */
function visibleEnds(match) {
  if (match.category === 'api_key' && !knownKeyPrefixes().some((p) => String(match.value).startsWith(p))) return UNKNOWN_KEY_VISIBLE_ENDS;
  return VISIBLE_ENDS[match.category] || DEFAULT_VISIBLE_ENDS;
}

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
  const [keepStart, keepEnd] = visibleEnds(match);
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

/**
 * upload event for one file the employee attached or the page sent. Every upload is reported
 * (the server scores "a file was sent" on its own); when the file was read, the matches it
 * holds count, are hashed and masked in the snippet the same way as dlp_match.
 */
async function uploadEvent({ tool, domain, action, file, scanned, text = '', matches = [], alsoMask = [], hashKey }) {
  const upload = {
    file_name: String(file.name || 'unnamed').slice(0, 255),
    size_bytes: Math.max(0, Math.floor(file.size || 0)),
    scanned: !!scanned,
  };
  if (file.type) upload.mime_type = String(file.type).slice(0, 127);
  return {
    ...baseEvent('upload', { tool, domain, action }),
    upload,
    dlp_matches: countByCategory(matches),
    redacted_snippet: matches.length ? redactedSnippet(text, [...matches, ...alsoMask]) : null,
    content_hash: matches.length && hashKey ? await contentHash(matches, hashKey) : null,
  };
}

// ---------------------------------------------------------------- request bodies (hook.js)

// dlp.js's scan(): a global in the browser, required in Node tests.
const scanText = (t) => (typeof scan === 'function' ? scan : require('./dlp.js').scan)(t);

/** Form-encoded ("a=1&b=%CE%91"): Gemini sends prompts this way. Everything else is scanned as written (JSON, text). */
const isFormBody = (contentType, body) =>
  /x-www-form-urlencoded/i.test(contentType || '') || (!contentType && /^[\w.%-]+=[^&]*(&[\w.%-]+=[^&]*)*$/.test(body) && /%[0-9A-F]{2}/i.test(body));

const MAX_JSON_DEPTH = 4; // JSON inside a JSON string (Gemini's f.req) is opened this many levels deep

/** The parsed value if `s` is a JSON object or array, else undefined. */
function parseJson(s) {
  if (!/^\s*[[{]/.test(s)) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/**
 * Every string value inside parsed JSON, in order. Keys, numbers and booleans are left out:
 * telemetry floats such as 2.1234567890127587 are not card numbers, and the snippet should
 * show what the employee wrote, not the request's structure.
 */
function jsonStrings(value, out = [], depth = 0) {
  if (typeof value === 'string') {
    const inner = depth < MAX_JSON_DEPTH ? parseJson(value) : undefined;
    if (inner === undefined) out.push(value);
    else jsonStrings(inner, out, depth + 1);
  } else if (Array.isArray(value)) {
    for (const v of value) jsonStrings(v, out, depth);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) jsonStrings(v, out, depth);
  }
  return out;
}

/**
 * The text to scan in a request body. Form bodies are decoded first, so "GR16%200110…" is
 * seen as "GR16 0110…". JSON (the body, or a form value) is reduced to its string values.
 * Anything else is scanned as written.
 */
function bodyText(body, contentType) {
  let pieces = [body];
  if (isFormBody(contentType, body)) {
    try {
      pieces = [...new URLSearchParams(body).values()];
    } catch {
      /* scan as written */
    }
  }
  return pieces
    .flatMap((p) => {
      const json = parseJson(p);
      return json === undefined ? [p] : jsonStrings(json);
    })
    .join('\n');
}

// One JSON string literal, escapes included. Outside literals JSON has no quotes, so a
// left-to-right scan over valid JSON finds exactly the literals.
const JSON_STRING = /"(?:[^"\\]|\\.)*"/g;

/** Mask inside each string literal of a JSON text; numbers, keys' layout and spacing stay byte for byte. */
function maskJsonText(json, depth, select) {
  return json.replace(JSON_STRING, (literal) => {
    let s;
    try {
      s = JSON.parse(literal);
    } catch {
      return literal;
    }
    const masked = maskString(s, depth, select);
    return masked === s ? literal : JSON.stringify(masked);
  });
}

/** A plain string, or a string that is itself JSON. `select(matches)` picks what to mask (all when not given). */
function maskString(s, depth = 0, select) {
  if (depth < MAX_JSON_DEPTH && parseJson(s) !== undefined) return maskJsonText(s, depth + 1, select);
  const found = scanText(s);
  return maskText(s, select ? select(found) : found);
}

/**
 * The same body with matches masked, in the body's own encoding (form values are masked one by
 * one, then re-encoded). `select(matches)` picks which to mask; content.js passes the policy's
 * own split (policy.js splitByPolicy), so what is sent on redact masks exactly the policy's
 * categories, as the agent does (A46: "other categories stay as sent"). The event's snippet
 * still masks everything.
 */
function maskBody(body, contentType, select) {
  if (!isFormBody(contentType, body)) return maskString(body, 0, select);
  const params = new URLSearchParams(body);
  const out = new URLSearchParams();
  for (const [k, v] of params) out.append(k, maskString(v, 0, select));
  return out.toString();
}

if (typeof module !== 'undefined') {
  module.exports = { countByCategory, maskText, redactedSnippet, contentHash, nowIso, baseEvent, dlpMatchEvent, uploadEvent, bodyText, maskBody, VISIBLE_ENDS };
}
