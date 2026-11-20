// Packs the browser extension (../extension) into the zip the dashboard offers for download:
//   public/downloads/panopticon-extension.zip   the extension's files (manifest.json at the top)
//   public/downloads/panopticon-extension.json  { version, files, bytes, sha256 } for the page
//
//   npm run pack-extension          rebuild both files after changing the extension
//   npm run pack-extension -- --check   exit 1 if the zip no longer matches ../extension
//   npm run pack-extension -- --store   the Chrome Web Store upload (extension/store/build/, not committed)
//
// Why a committed zip instead of building it in Docker: the dashboard image is built from
// dashboard/ alone, so ../extension isn't there at build time. A committed file works with any
// Docker or Podman, with `npm run dev` and offline; tests/extension-package.test.ts fails when
// the zip is out of date, naming this command.
//
// What goes in: every file of the extension except tests/ and dotfiles. Text files get LF line
// endings, so a Windows checkout (CRLF) and a Linux one pack the same content.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createZip, readZip } from './zip.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const EXTENSION_DIR = join(here, '..', '..', 'extension');
export const OUT_DIR = join(here, '..', 'public', 'downloads');
export const ZIP_NAME = 'panopticon-extension.zip';
export const META_NAME = 'panopticon-extension.json';
// The files sit at the top of the zip, no folder of their own: Windows "Extract All" and macOS
// Archive Utility already unpack into a folder named after the zip ("panopticon-extension"), so
// a folder inside would give panopticon-extension/panopticon-extension/manifest.json, and
// "Load unpacked" on the outer folder fails with "Manifest file is missing".
export const FOLDER = 'panopticon-extension'; // the folder unzipping creates; the one to pick in "Load unpacked"

const SKIP_TOP = new Set(['tests', 'store', 'docs']); // top-level folders not shipped (store/: the Web Store listing material; docs/: developer reference)

// The Chrome Web Store build (`--store`): the same files, with a manifest the store accepts.
//   - no "key": the store refuses it (it signs the extension with its own key, so the
//     published extension gets its own ID);
//   - none of the development-only addresses: the browser tests' page (:3100) and the desktop
//     agent's local port (:8897, which no code uses yet). A review asks to justify every
//     permission, and these would only be there for us.
// The dashboard's zip keeps the manifest as it is (the fixed "key" gives Load unpacked a fixed ID).
export const STORE_DIR = join(EXTENSION_DIR, 'store');
export const STORE_ZIP = join(STORE_DIR, 'build', 'panopticon-extension-chrome-web-store.zip');
const DEV_ONLY = /^https?:\/\/(localhost|127\.0\.0\.1):(3100|8897)\//;

// Chrome Web Store limits (developer.chrome.com, "Manifest file format" and the store's upload
// checks): the description, which becomes the listing's summary, at most 132 characters; the
// name at most 75. An upload over either is refused, so the build refuses first.
const STORE_MAX = { description: 132, name: 75 };

export function storeManifest(manifest) {
  for (const [field, max] of Object.entries(STORE_MAX)) {
    if (String(manifest[field] ?? '').length > max) throw new Error(`manifest ${field} is ${manifest[field].length} characters; the Chrome Web Store allows ${max}`);
  }
  const m = structuredClone(manifest);
  delete m.key;
  m.host_permissions = m.host_permissions.filter((p) => !DEV_ONLY.test(p));
  m.content_scripts = m.content_scripts.map((c) => ({ ...c, matches: c.matches.filter((p) => !DEV_ONLY.test(p)) })).filter((c) => c.matches.length);
  m.web_accessible_resources = m.web_accessible_resources.map((w) => ({ ...w, matches: w.matches.filter((p) => !DEV_ONLY.test(p)) }));
  return m;
}

/** extension/store/links.json: where the extension is published, once it is (null until then). */
export function storeLinks() {
  try {
    return JSON.parse(readFileSync(join(STORE_DIR, 'links.json'), 'utf8'));
  } catch {
    return { chrome_web_store_url: null };
  }
}
const SKIP_ANY = new Set(['__pycache__', 'node_modules']); // never shipped, at any depth
const TEXT = /\.(js|mjs|json|html|css|md|txt|svg)$/i;

function walk(dir, root) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.') || SKIP_ANY.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (dir === root && SKIP_TOP.has(name)) continue;
      out.push(...walk(path, root));
    } else out.push(path);
  }
  return out;
}

/** The zip's entries, built from the extension folder: [{ name, data }], sorted by name. */
export function extensionEntries(extDir = EXTENSION_DIR) {
  return walk(extDir, extDir)
    .map((path) => {
      const rel = relative(extDir, path).split(sep).join('/');
      let data = readFileSync(path);
      if (TEXT.test(path)) data = Buffer.from(data.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
      return { name: rel, data };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Names that differ between a zip's contents and the extension folder ([] = up to date). */
export function staleEntries(zip, extDir = EXTENSION_DIR) {
  const want = new Map(extensionEntries(extDir).map((e) => [e.name, e.data]));
  const have = new Map(readZip(zip).map((e) => [e.name, e.data]));
  const names = new Set([...want.keys(), ...have.keys()]);
  return [...names].filter((n) => !want.has(n) || !have.has(n) || !want.get(n).equals(have.get(n))).sort();
}

function main() {
  const zipPath = join(OUT_DIR, ZIP_NAME);
  if (process.argv.includes('--check')) {
    const stale = staleEntries(readFileSync(zipPath));
    if (stale.length) {
      console.error(`${ZIP_NAME} is out of date (${stale.length} file(s): ${stale.slice(0, 5).join(', ')}). Run: npm run pack-extension`);
      process.exit(1);
    }
    console.log(`${ZIP_NAME} matches ../extension`);
    return;
  }
  const entries = extensionEntries();
  const manifest = JSON.parse(entries.find((e) => e.name === 'manifest.json').data.toString('utf8'));
  if (process.argv.includes('--store')) {
    const store = entries.map((e) => (e.name === 'manifest.json' ? { name: e.name, data: Buffer.from(JSON.stringify(storeManifest(manifest), null, 2) + '\n') } : e));
    mkdirSync(dirname(STORE_ZIP), { recursive: true });
    writeFileSync(STORE_ZIP, createZip(store));
    console.log(`Chrome Web Store build: ${relative(process.cwd(), STORE_ZIP)} (version ${manifest.version}; upload this one)`);
    return;
  }
  const zip = createZip(entries);
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(zipPath, zip);
  const meta = {
    version: manifest.version,
    files: entries.length,
    bytes: zip.length,
    sha256: createHash('sha256').update(zip).digest('hex'),
    // The Browser extension page offers "Add to Chrome" when this is set (extension/store/links.json).
    chrome_web_store_url: storeLinks().chrome_web_store_url ?? null,
  };
  writeFileSync(join(OUT_DIR, META_NAME), JSON.stringify(meta, null, 2) + '\n');
  console.log(`${ZIP_NAME}: version ${meta.version}, ${meta.files} files, ${(meta.bytes / 1024).toFixed(1)} KB${meta.chrome_web_store_url ? `; store: ${meta.chrome_web_store_url}` : ''}`);
}

// Run as a command (not when a test imports it). By name: on Windows the drive letter's case can
// differ between import.meta.url and argv ("c:" vs "C:").
if (process.argv[1] && /pack-extension\.mjs$/.test(process.argv[1])) main();
