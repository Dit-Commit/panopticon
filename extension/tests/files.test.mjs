// node --test tests/   File uploads: text out of files (files.js) and the upload event (events.js).
// Office files and small PDFs are built here; tests/fixtures/chrome-print.pdf is a real
// Chromium "print to PDF" (subset fonts, ToUnicode maps, kerning moves between runs).
// Published test values only (card 4111 1111 1111 1111, IBAN GR16 0110 1250 0000 0001 2300 695).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { deflateRawSync, deflateSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const { fileText, sniffBytes, parseCMap, FILE_LIMITS } = require('../files.js');
const { scan } = require('../dlp.js');
const { countByCategory, uploadEvent } = require('../events.js');

const IBAN = 'GR16 0110 1250 0000 0001 2300 695';
const CARD = '4111 1111 1111 1111';
const cats = (text) => countByCategory(scan(text)).map((c) => c.category).sort();
const blob = (data, type = '') => new Blob([data], { type });

// ---------------------------------------------------------------- tiny zip writer

function crc32(buf) {
  let c;
  let crc = 0xffffffff;
  for (const b of buf) {
    c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** entries: { name: text } → a zip with deflated entries. `declare` overrides an entry's stated size. */
function zip(entries, { declare = {} } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text, 'utf8');
    const comp = deflateRawSync(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, comp);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(declare[name] ?? data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const docx = (paragraphs) =>
  zip({
    '[Content_Types].xml': '<Types/>',
    'word/document.xml': `<?xml version="1.0"?><w:document ${W}><w:body>${paragraphs
      .map((runs) => `<w:p>${runs.map((r) => `<w:r><w:t xml:space="preserve">${r}</w:t></w:r>`).join('')}</w:p>`)
      .join('')}</w:body></w:document>`,
  });

// ---------------------------------------------------------------- tiny PDF writer

/** A one-page PDF. `content` is the page's content stream; `fonts` maps /F1 → extra objects. */
function pdf(content, { compress = true, toUnicode = null } = {}) {
  const objs = [];
  const add = (body) => objs.push(body) && objs.length;
  const stream = (dict, data) => {
    const bytes = compress ? deflateSync(Buffer.from(data, 'latin1')) : Buffer.from(data, 'latin1');
    return Buffer.concat([Buffer.from(`<< ${dict} ${compress ? '/Filter /FlateDecode ' : ''}/Length ${bytes.length} >>\nstream\n`, 'latin1'), bytes, Buffer.from('\nendstream')]);
  };
  const catalog = add('<< /Type /Catalog /Pages 2 0 R >>');
  add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>');
  add(stream('', content));
  if (toUnicode) {
    add('<< /Type /Font /Subtype /Type0 /BaseFont /Sub /Encoding /Identity-H /ToUnicode 6 0 R >>');
    add(stream('', toUnicode));
  } else {
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  }
  const parts = [Buffer.from('%PDF-1.7\n', 'latin1')];
  for (let i = 0; i < objs.length; i++) {
    const body = objs[i];
    parts.push(Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'), Buffer.from('\nendobj\n', 'latin1'));
  }
  parts.push(Buffer.from(`trailer << /Root ${catalog} 0 R >>\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------- tests

test('sniff: chosen by the first bytes, never the name', () => {
  assert.equal(sniffBytes(Buffer.from('%PDF-1.7')), 'pdf');
  assert.equal(sniffBytes(Buffer.from([0x50, 0x4b, 3, 4])), 'zip');
  assert.equal(sniffBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10])), 'image');
  assert.equal(sniffBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image');
  assert.equal(sniffBytes(Buffer.from('iban,name\nGR16,Μαρία')), 'text');
  assert.equal(sniffBytes(Buffer.from([0, 1, 2, 3, 0, 9])), 'binary');
});

test('text, CSV and UTF-16 files are read as text', async () => {
  const csv = await fileText(blob(`name,iban\nΜαρία,${IBAN}\n`, 'text/csv'));
  assert.equal(csv.scanned, true);
  assert.deepEqual(cats(csv.text), ['iban']);
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`card ${CARD}`, 'utf16le')]);
  assert.deepEqual(cats((await fileText(blob(utf16))).text), ['credit_card']);
});

test('DOCX: runs are joined inside a paragraph, so a split card number is still found', async () => {
  const file = docx([['Τιμολόγιο'], ['Card ', '4111 11', '11 1111 1111'], [`IBAN ${IBAN}`]]);
  const r = await fileText(blob(file));
  assert.equal(r.scanned, true);
  assert.equal(r.kind, 'docx');
  assert.deepEqual(cats(r.text), ['credit_card', 'iban']);
  assert.match(r.text, /Τιμολόγιο/);
});

test('XLSX: shared strings and numeric cells; PPTX: slide text in order', async () => {
  const xlsx = zip({
    'xl/workbook.xml': '<workbook/>',
    'xl/sharedStrings.xml': `<sst><si><t>IBAN</t></si><si><t>${IBAN}</t></si><si><t>ΑΦΜ</t></si></sst>`,
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>123456783</v></c></row></sheetData></worksheet>',
  });
  const x = await fileText(blob(xlsx));
  assert.equal(x.kind, 'xlsx');
  assert.deepEqual(cats(x.text), ['afm', 'iban']);
  // A bare 9-digit number with no ΑΦΜ word near it is not an ΑΦΜ (agent A115).
  const bare = zip({
    'xl/workbook.xml': '<workbook/>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="B1"><v>123456783</v></c></row></sheetData></worksheet>',
  });
  assert.deepEqual(cats((await fileText(blob(bare))).text), []);

  const pptx = zip({
    'ppt/presentation.xml': '<presentation/>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>second</a:t></a:r></a:p></p:sld>',
    'ppt/slides/slide10.xml': `<p:sld><a:p><a:r><a:t>key sk-proj-abc123def456ghi789jkl012</a:t></a:r></a:p></p:sld>`,
  });
  const p = await fileText(blob(pptx));
  assert.equal(p.kind, 'pptx');
  assert.ok(p.text.indexOf('second') < p.text.indexOf('sk-proj'));
  assert.deepEqual(cats(p.text), ['api_key']);
});

test('zip limits: a declared zip bomb, a DOCTYPE and a non-Office zip are not scanned', async () => {
  const bomb = zip({ 'word/document.xml': '<w:document/>' }, { declare: { 'word/document.xml': FILE_LIMITS.maxUnzippedBytes + 1 } });
  assert.equal((await fileText(blob(bomb))).scanned, false);
  const doctype = zip({ 'word/document.xml': '<!DOCTYPE x [<!ENTITY a "aaaa">]><w:document><w:p><w:t>&a;</w:t></w:p></w:document>' });
  assert.equal((await fileText(blob(doctype))).reason, 'doctype');
  const other = zip({ 'readme.txt': 'hello' });
  assert.equal((await fileText(blob(other))).scanned, false);
});

test('PDF: literal strings in a compressed content stream (standard font)', async () => {
  const file = pdf(`BT /F1 12 Tf 72 700 Td (Wire to ${IBAN}) Tj 0 -14 Td (card \\050test\\051: ${CARD}) Tj ET`);
  const r = await fileText(blob(file));
  assert.equal(r.scanned, true, r.reason);
  assert.deepEqual(cats(r.text), ['credit_card', 'iban']);
  assert.match(r.text, /card \(test\)/);
});

test('PDF: hex strings decoded through the font ToUnicode map, kerning moves are not spaces', async () => {
  // Glyph ids 0x10.. for the digits 0-9 and "A" (0x20), mapped by a bfrange and a bfchar.
  const cmap = 'begincmap\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n1 beginbfrange <0010> <0019> <0030> endbfrange\n1 beginbfchar <0020> <0041> endbfchar\nendcmap';
  const glyphs = (digits) => digits.split('').map((d) => (0x10 + Number(d)).toString(16).padStart(4, '0')).join('');
  const content = `BT /F1 10 Tf 1 0 0 1 50 700 Tm <${glyphs('41')}> Tj 9.5 0 Td <${glyphs('11111111111111')}> Tj 80 0 Td <0020> Tj ET`;
  const r = await fileText(blob(pdf(content, { toUnicode: cmap })));
  assert.equal(r.scanned, true, r.reason);
  assert.match(r.text, /4111111111111111 A/);
  assert.deepEqual(cats(r.text), ['credit_card']);
});

test('PDF printed by Chromium (real-world fixture)', async () => {
  const r = await fileText(blob(readFileSync(new URL('./fixtures/chrome-print.pdf', import.meta.url))));
  assert.equal(r.scanned, true, r.reason);
  assert.match(r.text, /Πελάτες Q3/);
  assert.match(r.text, new RegExp(IBAN));
  assert.match(r.text, new RegExp(CARD));
  assert.deepEqual(cats(r.text), ['afm', 'credit_card', 'email', 'iban']);
});

test('not scanned: images, unknown binary, over 10 MB, PDF without a text layer', async () => {
  const png = await fileText(blob(Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0])));
  assert.equal(png.scanned, false);
  assert.match(png.reason, /image/);
  assert.equal((await fileText(blob(Buffer.from([0, 0, 0, 1, 2, 0])))).scanned, false);
  const big = { size: FILE_LIMITS.maxFileBytes + 1, arrayBuffer: async () => new ArrayBuffer(0) };
  assert.match((await fileText(big)).reason, /10 MB/);
  const empty = await fileText(blob(pdf('q 100 0 0 100 0 0 cm /Im1 Do Q')));
  assert.equal(empty.reason, 'no text layer');
});

test('parseCMap: bfchar and bfrange, one- and two-byte codes', () => {
  const two = parseCMap('1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0003> <0020> <0024> <0041> endbfchar 1 beginbfrange <0010> <0012> [<0031> <0032> <0033>] endbfrange');
  assert.equal(two.bytes, 2);
  assert.equal(two.map.get(0x24), 'A');
  assert.equal(two.map.get(0x11), '2');
  const one = parseCMap('1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfrange <30> <39> <0030> endbfrange');
  assert.equal(one.bytes, 1);
  assert.equal(one.map.get(0x35), '5');
});

test('upload event: counts, masked snippet and hash when data was found; nothing raw', async () => {
  const text = `Client IBAN ${IBAN}`;
  const matches = scan(text);
  const ev = await uploadEvent({
    tool: 'ChatGPT', domain: 'chatgpt.com', action: 'blocked', scanned: true, text, matches,
    file: { name: 'clients.csv', size: 1234, type: 'text/csv' }, hashKey: '00'.repeat(32),
  });
  assert.equal(ev.event_type, 'upload');
  assert.deepEqual(ev.upload, { file_name: 'clients.csv', size_bytes: 1234, scanned: true, mime_type: 'text/csv' });
  assert.deepEqual(ev.dlp_matches, [{ category: 'iban', count: 1 }]);
  assert.match(ev.redacted_snippet, /GR16 \*{4}/);
  assert.ok(!JSON.stringify(ev).includes('0110 1250'));
  assert.match(ev.content_hash, /^hmac:[0-9a-f]{64}$/);

  const clean = await uploadEvent({ tool: 'ChatGPT', domain: 'chatgpt.com', action: 'blocked', scanned: false, file: { name: 'x.png', size: 9 }, hashKey: null });
  assert.deepEqual(clean.dlp_matches, []);
  assert.equal(clean.redacted_snippet, null);
  assert.equal(clean.content_hash, null);
  assert.equal(clean.upload.scanned, false);
});

test('text past the 2M-character limit: "not scanned" but partial, with the first part to decide on (never a cut-off result that looks clean)', async () => {
  // A card on the first line, then filler past the limit, then an IBAN at the very end.
  const long = `${CARD}\n${'x'.repeat(FILE_LIMITS.maxTextChars)}\n${IBAN}`;
  const r = await fileText(blob(long));
  assert.equal(r.scanned, false); // never claimed as fully checked
  assert.equal(r.partial, true);
  assert.match(r.reason, /too long/);
  assert.equal(r.text.length, FILE_LIMITS.maxTextChars);
  assert.deepEqual(cats(r.text), ['credit_card']); // the card in the first part is there to decide on; the unread IBAN is not
  // The same for an Office file whose text is over the limit.
  const big = await fileText(blob(docx([[`${IBAN} ${'x'.repeat(FILE_LIMITS.maxTextChars + 10)}`]])));
  assert.equal(big.scanned, false);
  assert.equal(big.partial, true);
  assert.deepEqual(cats(big.text), ['iban']);
  // Just under the limit is still read in full.
  const ok = await fileText(blob(`${'y'.repeat(FILE_LIMITS.maxTextChars - 40)}\n${CARD}`));
  assert.equal(ok.scanned, true);
  assert.equal(ok.partial, false);
  assert.deepEqual(cats(ok.text), ['credit_card']);
  // An unreadable file is not partial.
  const img = await fileText(blob(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])));
  assert.equal(img.scanned, false);
  assert.equal(img.partial, false);
});
