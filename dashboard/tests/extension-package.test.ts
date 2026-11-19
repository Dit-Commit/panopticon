/**
 * The extension download the dashboard offers (public/downloads/panopticon-extension.zip) must be
 * the extension as it is in ../extension. When this fails after an extension change, run
 * `npm run pack-extension` in dashboard/ and commit the two files it writes.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM helpers shared with scripts/pack-extension.mjs
import { EXTENSION_DIR, FOLDER, META_NAME, OUT_DIR, ZIP_NAME, staleEntries, storeLinks, storeManifest } from '../scripts/pack-extension.mjs';
// @ts-expect-error plain ESM helper
import { readZip } from '../scripts/zip.mjs';

const zip = readFileSync(join(OUT_DIR, ZIP_NAME));
const entries: { name: string; data: Buffer }[] = readZip(zip);
const names = new Set(entries.map((e) => e.name));
const manifest = JSON.parse(readFileSync(join(EXTENSION_DIR, 'manifest.json'), 'utf8'));

describe('extension download', () => {
  it('matches the extension folder (run `npm run pack-extension` if not)', () => {
    expect(staleEntries(zip), 'files in the zip that differ from ../extension').toEqual([]);
  });

  it('has manifest.json at the top, so "Extract All" gives one folder Chrome can load; no tests inside', () => {
    // Windows and macOS unzip into a folder named after the zip (FOLDER); a folder inside the
    // zip would nest a second one, and "Load unpacked" on the outer one fails.
    expect(FOLDER).toBe(ZIP_NAME.replace(/\.zip$/, ''));
    expect(names.has('manifest.json')).toBe(true);
    expect([...names].some((n) => n.startsWith(`${FOLDER}/`))).toBe(false);
    expect([...names].some((n) => n.startsWith('tests/') || n.includes('__pycache__'))).toBe(false);
  });

  it('contains every file the manifest names', () => {
    const named: string[] = [
      'manifest.json',
      manifest.background.service_worker,
      manifest.options_page,
      ...manifest.content_scripts.flatMap((c: { js: string[] }) => c.js),
      ...manifest.web_accessible_resources.flatMap((w: { resources: string[] }) => w.resources),
      ...Object.values(manifest.icons as Record<string, string>),
      ...Object.values(manifest.action.default_icon as Record<string, string>),
    ];
    const missing = named.filter((f) => !names.has(f));
    expect(missing).toEqual([]);
  });

  it('has a description file that matches the zip (version, size, hash, store link)', () => {
    const meta = JSON.parse(readFileSync(join(OUT_DIR, META_NAME), 'utf8'));
    expect(meta.version).toBe(manifest.version);
    expect(meta.bytes).toBe(zip.length);
    expect(meta.files).toBe(entries.length);
    expect(meta.sha256).toBe(createHash('sha256').update(zip).digest('hex'));
    expect(meta.chrome_web_store_url).toBe(storeLinks().chrome_web_store_url ?? null); // extension/store/links.json
  });

  it('leaves the Web Store listing material (extension/store/) out of the download', () => {
    expect([...names].some((n) => n.startsWith('store/'))).toBe(false);
  });
});

describe('Chrome Web Store build', () => {
  const store = storeManifest(manifest);
  const patterns = [
    ...store.host_permissions,
    ...store.content_scripts.flatMap((c: { matches: string[] }) => c.matches),
    ...store.web_accessible_resources.flatMap((w: { matches: string[] }) => w.matches),
  ];

  it('has no "key" (the store refuses it) and no development-only addresses', () => {
    expect('key' in store).toBe(false);
    expect(patterns.filter((p) => /:(3100|8897)\//.test(p))).toEqual([]);
  });

  it('keeps everything else: the AI sites, the dashboard, the one-click bridge', () => {
    expect(store.host_permissions).toContain('http://localhost:3000/*');
    expect(store.host_permissions).toContain('http://127.0.0.1:3000/*'); // docs/TESTING.md uses 127.0.0.1
    expect(store.host_permissions).toContain('https://chatgpt.com/*');
    const bridge = store.content_scripts.find((c: { js: string[] }) => c.js.includes('bridge.js'));
    expect(bridge.matches).toEqual(['http://localhost:3000/*', 'http://127.0.0.1:3000/*']);
    expect(store.permissions).toEqual(manifest.permissions);
  });

  it('fits the store limits, and refuses to build when it would not', () => {
    expect(store.description.length).toBeLessThanOrEqual(132);
    expect(store.name.length).toBeLessThanOrEqual(75);
    expect(() => storeManifest({ ...manifest, description: 'x'.repeat(133) })).toThrow(/132/);
  });
});
