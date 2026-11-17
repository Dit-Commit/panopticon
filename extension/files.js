// files.js — the text inside a file the employee attaches, so dlp.js can scan it.
//
// Browser port of the desktop agent's agent/panopticon_agent/extract/files.py (T12), minus
// OCR: the extension has no tesseract. Same rules:
//   - the reader is chosen by the file's first bytes ("magic bytes"), never by its name;
//   - plain text, CSV, JSON, code: decoded as UTF-8 (or UTF-16 with a BOM);
//   - DOCX / XLSX / PPTX: zip files of XML, unzipped with the browser's DecompressionStream;
//   - PDF: the text layer, decoded through each font's ToUnicode map where it has one;
//   - images and anything else: not scanned. The caller reports scanned: false and the
//     policy's fail_mode decides, exactly like the agent.
// An uploaded file is untrusted, so the agent's limits apply: 10 MB per file, 50 MB unzipped
// (zip bombs), 2000 zip entries, 2 M characters of text, 3 s per file, and any XML with a
// DOCTYPE is refused (entity expansion).
//
// fileText(blob) never throws: a broken file costs one "not scanned", never the page.
// Nothing here logs content.
//
// Plain script: globals for content.js; exports for the Node tests at the end.

const FILE_LIMITS = {
  maxFileBytes: 10 * 1024 * 1024,
  maxUnzippedBytes: 50 * 1024 * 1024,
  maxZipEntries: 2000,
  maxTextChars: 2_000_000,
  budgetMs: 3000,
};

class NotScanned extends Error {}

/** What a file is, from its first bytes: pdf | zip | image | text | binary. */
function sniffBytes(head) {
  const b = head;
  const starts = (...sig) => sig.every((v, i) => b[i] === v);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'pdf'; // %PDF-
  if (starts(0x50, 0x4b, 0x03, 0x04)) return 'zip';
  if (starts(0x89, 0x50, 0x4e, 0x47) || starts(0xff, 0xd8, 0xff) || starts(0x47, 0x49, 0x46, 0x38)) return 'image';
  if (starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image'; // RIFF....WEBP
  if (starts(0xff, 0xfe) || starts(0xfe, 0xff)) return 'text'; // UTF-16 BOM
  return looksLikeText(b) ? 'text' : 'binary';
}

/** No NUL bytes, and valid UTF-8 apart from a character cut off at the end of the sample. */
function looksLikeText(sample) {
  if (sample.length === 0) return true;
  if (sample.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: true });
    return true;
  } catch {
    return false;
  }
}

function decodeText(u8) {
  if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8.subarray(2));
  if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8.subarray(2));
  return new TextDecoder('utf-8').decode(u8);
}

// ---------------------------------------------------------------- inflate

/** Inflate with the browser's DecompressionStream, stopping past budget.left bytes. */
async function inflate(data, format, budget, lenient = false) {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream(format)).getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > budget.left) {
        reader.cancel().catch(() => {});
        throw new NotScanned('too big unpacked');
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof NotScanned) throw e;
    // PDF streams often carry a byte or two after the compressed data. Keep what came out.
    if (!lenient || total === 0) throw new NotScanned('corrupt compressed data');
  }
  budget.left -= total;
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

// ---------------------------------------------------------------- zip (DOCX / XLSX / PPTX)

function zipEntries(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new NotScanned('no zip directory');
  const count = dv.getUint16(eocd + 10, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (count > FILE_LIMITS.maxZipEntries) throw new NotScanned('too many zip entries');
  const entries = [];
  let declared = 0;
  let p = cdOffset;
  const names = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) throw new NotScanned('bad zip directory');
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    if (compSize === 0xffffffff || size === 0xffffffff || local === 0xffffffff) throw new NotScanned('zip64');
    entries.push({ name: names.decode(u8.subarray(p + 46, p + 46 + nameLen)), method, compSize, size, local });
    declared += size;
    p += 46 + nameLen + extraLen + commentLen;
  }
  // Like the agent: every entry counts, not only the ones we read.
  if (declared > FILE_LIMITS.maxUnzippedBytes) throw new NotScanned('too big unzipped');
  return entries;
}

async function zipRead(u8, entry, budget) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const l = entry.local;
  if (l + 30 > u8.length || dv.getUint32(l, true) !== 0x04034b50) throw new NotScanned('bad zip entry');
  const start = l + 30 + dv.getUint16(l + 26, true) + dv.getUint16(l + 28, true);
  const data = u8.subarray(start, start + entry.compSize);
  if (entry.method === 0) {
    if (data.length > budget.left) throw new NotScanned('too big unzipped');
    budget.left -= data.length;
    return data;
  }
  if (entry.method !== 8) throw new NotScanned('zip compression method');
  return inflate(data, 'deflate-raw', budget);
}

const XML_ENTITY = /&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi;
const NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function decodeXml(s) {
  return s.replace(XML_ENTITY, (_m, e) => {
    if (e[0] !== '#') return NAMED[e.toLowerCase()];
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

/**
 * The text of every <tag> element, one line per <para> element. Runs inside a paragraph are
 * joined without a separator: Word splits text into runs anywhere (spell check, formatting),
 * even inside a card number.
 */
function xmlText(xml, tag, para) {
  if (/<!DOCTYPE/i.test(xml)) throw new NotScanned('doctype');
  const t = new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([^<]*)</(?:\\w+:)?${tag}>`, 'g');
  const parts = para ? xml.split(new RegExp(`</(?:\\w+:)?${para}>`)) : [xml];
  return parts
    .map((p) => [...p.matchAll(t)].map((m) => decodeXml(m[1])).join(''))
    .filter(Boolean)
    .join('\n');
}

const numbered = (entries, re) =>
  entries
    .map((e) => ({ e, m: re.exec(e.name) }))
    .filter((x) => x.m)
    .sort((a, b) => Number(a.m[1]) - Number(b.m[1]))
    .map((x) => x.e);

async function officeText(u8, budget) {
  const entries = zipEntries(u8);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const read = async (e) => decodeText(await zipRead(u8, e, budget));
  if (byName.has('word/document.xml')) {
    const parts = ['word/document.xml', ...entries.filter((e) => /^word\/(header|footer)\d*\.xml$/.test(e.name)).map((e) => e.name)];
    const out = [];
    for (const n of parts) out.push(xmlText(await read(byName.get(n)), 't', 'p'));
    return { kind: 'docx', text: out.join('\n') };
  }
  if (byName.has('ppt/presentation.xml')) {
    const out = [];
    for (const e of numbered(entries, /^ppt\/slides\/slide(\d+)\.xml$/)) out.push(xmlText(await read(e), 't', 'p'));
    return { kind: 'pptx', text: out.join('\n') };
  }
  if (byName.has('xl/workbook.xml')) {
    const out = [];
    if (byName.has('xl/sharedStrings.xml')) out.push(xmlText(await read(byName.get('xl/sharedStrings.xml')), 't', 'si'));
    for (const e of numbered(entries, /^xl\/worksheets\/sheet(\d+)\.xml$/)) {
      const xml = await read(e);
      if (/<!DOCTYPE/i.test(xml)) throw new NotScanned('doctype');
      for (const c of xml.matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        if (!c[2] || /\bt="s"/.test(c[1])) continue; // t="s": an index into the shared strings, already read
        for (const v of c[2].matchAll(/<(?:\w+:)?(?:v|t)(?:\s[^>]*)?>([^<]*)</g)) out.push(decodeXml(v[1]));
      }
    }
    return { kind: 'xlsx', text: out.join('\n') };
  }
  throw new NotScanned('zip that is not an Office file');
}

// ---------------------------------------------------------------- PDF

/** Bytes → a string with one char per byte, so offsets match. */
function binaryString(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return s;
}
const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

/** Every "N G obj … endobj" in the file and in its object streams: Map("N G" → { dict, stream }). */
async function pdfObjects(u8, src, budget, deadline) {
  const objs = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length;
    const end = src.indexOf('endobj', start);
    if (end < 0) break;
    const body = src.slice(start, end);
    const s = body.search(/\bstream\r?\n/);
    const obj = { dict: s < 0 ? body : body.slice(0, s), raw: null };
    if (s >= 0) {
      const dataStart = start + s + body.slice(s).match(/^stream\r?\n/)[0].length;
      const len = /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(obj.dict); // a direct number, not "12 0 R"
      let dataEnd = len ? dataStart + Number(len[1]) : -1;
      if (dataEnd < 0 || dataEnd > end) dataEnd = src.lastIndexOf('endstream', end);
      obj.raw = u8.subarray(dataStart, Math.max(dataStart, dataEnd));
    }
    objs.set(`${m[1]} ${m[2]}`, obj);
    re.lastIndex = end;
  }
  // Object streams (PDF 1.5+): many small objects packed into one compressed stream.
  for (const [, o] of [...objs]) {
    if (Date.now() > deadline) throw new NotScanned('too slow');
    if (!/\/Type\s*\/ObjStm/.test(o.dict)) continue;
    const data = await pdfStream(o, budget);
    if (!data) continue;
    const text = binaryString(data);
    const n = Number(/\/N\s+(\d+)/.exec(o.dict)?.[1] || 0);
    const first = Number(/\/First\s+(\d+)/.exec(o.dict)?.[1] || 0);
    const nums = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const num = nums[2 * i];
      const off = first + nums[2 * i + 1];
      const next = i + 1 < n ? first + nums[2 * i + 3] : text.length;
      if (!objs.has(`${num} 0`)) objs.set(`${num} 0`, { dict: text.slice(off, next), raw: null });
    }
  }
  return objs;
}

/** A stream's bytes, decoded when its only filter is FlateDecode; null for other filters (images). */
async function pdfStream(obj, budget) {
  if (!obj || !obj.raw) return null;
  const filter = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(obj.dict)?.[1] ?? '';
  const names = filter.match(/\/\w+/g) ?? [];
  if (names.length === 0) {
    if (obj.raw.length > budget.left) throw new NotScanned('too big');
    budget.left -= obj.raw.length;
    return obj.raw;
  }
  if (names.length !== 1 || names[0] !== '/FlateDecode') return null;
  try {
    return await inflate(obj.raw, 'deflate', budget, true);
  } catch (e) {
    if (e instanceof NotScanned && e.message === 'too big unpacked') throw e;
    return null;
  }
}

const ref = (s) => {
  const m = /^\s*(\d+)\s+(\d+)\s+R/.exec(s);
  return m ? `${m[1]} ${m[2]}` : null;
};
/** The value after /Key in a dict: a reference "N G", or the inline text up to the next key. */
function dictValue(dict, key) {
  const i = dict.search(new RegExp(`/${key}(?![A-Za-z0-9])`));
  if (i < 0) return null;
  return dict.slice(i + key.length + 1);
}
/** A sub-dictionary << … >> starting at the beginning of `s` (nesting respected). */
function takeDict(s) {
  const start = s.indexOf('<<');
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < s.length - 1; i++) {
    if (s[i] === '<' && s[i + 1] === '<') {
      depth++;
      i++;
    } else if (s[i] === '>' && s[i + 1] === '>') {
      depth--;
      i++;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

/** ToUnicode CMap → { bytes: code length, map: Map(code → text) }. */
function parseCMap(text) {
  const map = new Map();
  const hex = (h) => parseInt(h, 16);
  const utf16 = (h) => {
    let out = '';
    for (let i = 0; i + 4 <= h.length; i += 4) out += String.fromCharCode(hex(h.slice(i, i + 4)));
    if (h.length === 2) out = String.fromCharCode(hex(h));
    return out;
  };
  const space = /begincodespacerange\s*<([0-9a-fA-F]+)>/.exec(text);
  const bytes = space ? space[1].length / 2 : 2;
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(hex(m[1]), utf16(m[2]));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const lo = hex(m[1]);
      const hi = Math.min(hex(m[2]), lo + 65535);
      if (m[3][0] === '[') {
        const items = [...m[3].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => utf16(x[1]));
        for (let c = lo; c <= hi && c - lo < items.length; c++) map.set(c, items[c - lo]);
      } else {
        const base = m[3].slice(1, -1);
        const first = utf16(base);
        const last = first.charCodeAt(first.length - 1);
        for (let c = lo; c <= hi; c++) map.set(c, first.slice(0, -1) + String.fromCharCode(last + (c - lo)));
      }
    }
  }
  return { bytes, map };
}

/** A literal string's bytes, escapes resolved. `s` starts after "(", returns [bytes, end index]. */
function readLiteral(s, i) {
  let depth = 1;
  let out = '';
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      const n = s[++i];
      const esc = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }[n];
      if (esc !== undefined) out += esc;
      else if (/[0-7]/.test(n)) {
        let oct = n;
        while (oct.length < 3 && /[0-7]/.test(s[i + 1])) oct += s[++i];
        out += String.fromCharCode(parseInt(oct, 8) & 0xff);
      } else if (n === '\r') {
        if (s[i + 1] === '\n') i++;
      } else if (n !== '\n') out += n;
    } else if (c === '(') {
      depth++;
      out += c;
    } else if (c === ')') {
      if (--depth === 0) return [out, i + 1];
      out += c;
    } else out += c;
  }
  return [out, i];
}

// A glyph is about half an em wide. Producers like Chrome and Word move the text position
// between runs (kerning) without a space glyph, often inside a word or number; a move counts
// as a word break only when it clearly goes past where the shown text ended.
const GLYPH_EM = 0.5;
const SPACE_EM = 0.3;

/** Text shown by one content stream, with fonts: Map(resource name → cmap or null). */
function contentText(src, fonts) {
  const out = [];
  let font = null;
  let size = 12;
  let run = 0; // estimated width of the text shown since the last move, in text-space units
  const operands = [];
  const show = (bytes) => {
    if (!font) {
      out.push(bytes); // no ToUnicode: standard encodings put digits and Latin letters at their ASCII codes
      run += bytes.length * size * GLYPH_EM;
      return;
    }
    let s = '';
    for (let i = 0; i + font.bytes <= bytes.length; i += font.bytes) {
      let code = 0;
      for (let k = 0; k < font.bytes; k++) code = code * 256 + bytes.charCodeAt(i + k);
      s += font.map.get(code) ?? '';
      run += size * GLYPH_EM;
    }
    out.push(s);
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '(') {
      const [str, end] = readLiteral(src, i + 1);
      operands.push({ str });
      i = end;
    } else if (c === '<' && src[i + 1] !== '<') {
      const end = src.indexOf('>', i);
      const h = src.slice(i + 1, end < 0 ? src.length : end).replace(/\s/g, '');
      let str = '';
      for (let k = 0; k < h.length; k += 2) str += String.fromCharCode(parseInt(h.slice(k, k + 2).padEnd(2, '0'), 16));
      operands.push({ str });
      i = end < 0 ? src.length : end + 1;
    } else if (c === '[') {
      operands.push({ arr: true });
      i++;
    } else if (c === ']') {
      const items = [];
      while (operands.length && !operands[operands.length - 1].arr) items.unshift(operands.pop());
      operands.pop();
      operands.push({ items });
      i++;
    } else if (c === '/') {
      const m = /^\/[^\s/<>[\]()%{}]*/.exec(src.slice(i, i + 128));
      operands.push({ name: m[0].slice(1) });
      i += m[0].length;
    } else if (c === '%') {
      const nl = src.slice(i).search(/[\r\n]/);
      i = nl < 0 ? src.length : i + nl;
    } else if (/\s/.test(c)) {
      i++;
    } else {
      const m = /^[^\s/<>[\]()%{}]+/.exec(src.slice(i, i + 64));
      const tok = m ? m[0] : c;
      i += tok.length;
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) {
        operands.push({ num: Number(tok) });
        continue;
      }
      // An operator: act on the text ones, drop the operands.
      if (tok === 'Tf') {
        const name = operands.find((o) => o.name !== undefined)?.name;
        font = name !== undefined && fonts.has(name) ? fonts.get(name) : null;
        size = Math.abs(operands.find((o) => o.num !== undefined)?.num ?? size) || 12;
      } else if (tok === 'Tj') {
        const s = operands.find((o) => o.str !== undefined);
        if (s) show(s.str);
      } else if (tok === "'" || tok === '"') {
        out.push('\n');
        const s = operands.reverse().find((o) => o.str !== undefined);
        if (s) show(s.str);
      } else if (tok === 'TJ') {
        const arr = operands.find((o) => o.items);
        for (const it of arr ? arr.items : []) {
          if (it.str !== undefined) show(it.str);
          else if (it.num !== undefined) {
            if (it.num < -200) out.push(' '); // thousandths of an em: a gap this big is a word break
            run -= (it.num / 1000) * size;
          }
        }
      } else if (tok === 'T*' || tok === 'ET') {
        out.push('\n');
        run = 0;
      } else if (tok === 'Td' || tok === 'TD') {
        const [tx = 0, ty = 0] = operands.filter((o) => o.num !== undefined).map((o) => o.num);
        if (ty !== 0) out.push('\n');
        else if (tx - run > size * SPACE_EM || tx < 0) out.push(' ');
        run = 0;
      } else if (tok === 'Tm') {
        out.push('\n');
        run = 0;
      }
      operands.length = 0;
    }
  }
  return out.join('');
}

async function pdfText(u8, budget, deadline) {
  const src = binaryString(u8);
  if (/\/Encrypt\s/.test(src.slice(-4096)) || /\/Encrypt\s+\d+\s+\d+\s+R/.test(src)) throw new NotScanned('encrypted pdf');
  const objs = await pdfObjects(u8, src, budget, deadline);
  const get = (r) => (r ? objs.get(r) : undefined);

  const cmaps = new Map(); // font object id → cmap
  const fontCMap = async (fontRef) => {
    if (cmaps.has(fontRef)) return cmaps.get(fontRef);
    const f = get(fontRef);
    const tu = f && dictValue(f.dict, 'ToUnicode');
    const stream = tu ? await pdfStream(get(ref(tu)), budget) : null;
    const cmap = stream ? parseCMap(binaryString(stream)) : null;
    cmaps.set(fontRef, cmap);
    return cmap;
  };
  const resourcesOf = (page) => {
    for (let o = page, hops = 0; o && hops < 20; hops++) {
      const r = dictValue(o.dict, 'Resources');
      if (r) return ref(r) ? get(ref(r))?.dict ?? '' : takeDict(r) ?? '';
      o = get(ref(dictValue(o.dict, 'Parent') ?? ''));
    }
    return '';
  };

  const pages = [...objs.values()].filter((o) => /\/Type\s*\/Page(?![s\w])/.test(o.dict));
  const text = [];
  let chars = 0;
  for (const page of pages) {
    if (Date.now() > deadline) throw new NotScanned('too slow');
    const res = resourcesOf(page);
    const fontVal = dictValue(res, 'Font');
    const fontDict = fontVal ? (ref(fontVal) ? get(ref(fontVal))?.dict ?? '' : takeDict(fontVal) ?? '') : '';
    const fonts = new Map();
    for (const m of fontDict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+\s+\d+)\s+R/g)) fonts.set(m[1], await fontCMap(m[2]));
    const contents = dictValue(page.dict, 'Contents') ?? '';
    const refs = contents.trimStart().startsWith('[')
      ? [...contents.slice(0, contents.indexOf(']') + 1).matchAll(/(\d+\s+\d+)\s+R/g)].map((m) => m[1])
      : [ref(contents)].filter(Boolean);
    const streams = [];
    for (const r of refs) {
      const data = await pdfStream(get(r), budget);
      if (data) streams.push(binaryString(data));
    }
    const t = contentText(streams.join('\n'), fonts);
    text.push(t);
    chars += t.length;
    if (chars > FILE_LIMITS.maxTextChars) break; // enough to decide on: fileText() treats the rest as unread
  }
  const all = text.join('\n');
  // A PDF of scanned pages has no text layer; the agent would OCR it, the extension can't.
  if (!/[\p{L}\p{N}]/u.test(all)) throw new NotScanned('no text layer');
  return all;
}

// ---------------------------------------------------------------- entry point

/**
 * fileText(blob) → { scanned, partial, kind, text, reason }
 *   scanned true: `text` is everything dlp.scan() should read.
 *   scanned false: `reason` says why (image, too big, encrypted, …); fail_mode decides.
 *   partial true (with scanned false): the text is longer than the limit; `text` holds the
 *     first maxTextChars characters. Data found there decides; a clean first part doesn't
 *     clear the file, so then fail_mode decides.
 */
async function fileText(blob) {
  const deadline = Date.now() + FILE_LIMITS.budgetMs;
  let kind = 'unknown';
  try {
    if (blob.size > FILE_LIMITS.maxFileBytes) throw new NotScanned('over 10 MB');
    const u8 = new Uint8Array(await blob.arrayBuffer());
    kind = sniffBytes(u8.subarray(0, 8192));
    const budget = { left: FILE_LIMITS.maxUnzippedBytes };
    let text;
    if (kind === 'text') text = decodeText(u8);
    else if (kind === 'zip') {
      const office = await officeText(u8, budget);
      kind = office.kind;
      text = office.text;
    } else if (kind === 'pdf') text = await pdfText(u8, budget, deadline);
    else if (kind === 'image') throw new NotScanned('image (the extension can’t read text in images)');
    else throw new NotScanned('unknown file type');
    if (Date.now() > deadline) throw new NotScanned('too slow');
    // Text past the limit isn't read (in the browser a full scan would freeze the AI site's
    // tab: about 1.7 s per 2M characters). Never a partial result that looks clean (the agent's
    // rule, extract/files.py): the file is "not scanned", with `partial` set and the first
    // part in `text`. content.js decides on what that part contains, and only when it is clean
    // does the unread rest make it a failed scan for fail_mode.
    if (text.length > FILE_LIMITS.maxTextChars) {
      return { scanned: false, partial: true, kind, text: text.slice(0, FILE_LIMITS.maxTextChars), reason: 'text too long to check in full' };
    }
    return { scanned: true, partial: false, kind, text, reason: null };
  } catch (e) {
    return { scanned: false, partial: false, kind, text: '', reason: e instanceof NotScanned ? e.message : 'could not read the file' };
  }
}

/** Kinds whose content the extension can rewrite with values masked (redact). */
const MASKABLE_KINDS = ['text'];

if (typeof module !== 'undefined') {
  module.exports = { fileText, sniffBytes, parseCMap, contentText, xmlText, FILE_LIMITS, MASKABLE_KINDS, bytesOf };
}
