/**
 * The "Browser extension" page, the way a judge uses it: download the zip, unzip it, load the
 * folder into Chromium as an extension, and see it start. Plus the page's own parts.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium } from '@playwright/test';
import { expect, expectAccessible, expectNoSideScroll, open, test } from './helpers';
// @ts-expect-error plain ESM helper shared with scripts/pack-extension.mjs
import { readZip } from '../scripts/zip.mjs';
// @ts-expect-error plain ESM helpers
import { extensionEntries, storeManifest } from '../scripts/pack-extension.mjs';

/** Load an unpacked extension folder into a fresh Chromium; check it starts and its settings page works. */
async function expectExtensionRuns(folder: string) {
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`],
  });
  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
    expect(sw.url()).toMatch(/^chrome-extension:\/\/[a-p]{32}\/sw\.js$/);
    // On first install the extension opens its settings page by itself (sw.js onInstalled), as a
    // judge will see it. (Opening it from here too raced with that and failed now and then.)
    // It may open in a new tab or in the blank one already there, so look at every tab.
    const isOptions = (p: import('@playwright/test').Page) => p.url().endsWith('/options.html');
    await expect.poll(() => ctx.pages().some(isOptions), { timeout: 15_000 }).toBe(true);
    const options = ctx.pages().find(isOptions)!;
    await expect(options.getByRole('button', { name: 'Save and enroll' })).toBeVisible();
    await expect(options.locator('#server')).toHaveValue('http://localhost:3000');
  } finally {
    await ctx.close();
  }
}

/** Write zip-style entries ({ name, data }) into a new temporary folder; returns it. */
function writeFolder(files: { name: string; data: Buffer }[]) {
  const folder = join(mkdtempSync(join(tmpdir(), 'panopticon-ext-')), 'panopticon-extension');
  for (const { name, data } of files) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), data);
  }
  return folder;
}

/**
 * The real extension/bridge.js, run in the page with Chrome's extension APIs simulated: a
 * stand-in for the service worker that enrolls with this page's origin, and storage change
 * events. So these tests run the dashboard's side against the bridge's actual code: if either
 * changes the message format, they fail. (The service worker side of "connect" is tested in
 * extension/tests/browser/uploads.mjs, section 19, with the real extension.)
 */
const BRIDGE = readFileSync(new URL('../../extension/bridge.js', import.meta.url), 'utf8');
async function withExtension(page: import('@playwright/test').Page, opts: { enrolledAs?: string } = {}) {
  await page.addInitScript(
    ({ bridge, enrolledAs }) => {
      const state: Record<string, unknown> = enrolledAs
        ? { agent_id: 'a1', server_url: location.origin, employee_email: enrolledAs, status: 'ok', status_detail: 'enrolled' }
        : { status: 'not_enrolled' };
      const listeners: ((changes: object, area: string) => void)[] = [];
      (window as unknown as { __ext: object }).__ext = state;
      (window as unknown as { chrome: object }).chrome = {
        runtime: {
          getManifest: () => ({ version: '0.1.0' }),
          sendMessage: async (m: { type: string; email?: string; enroll_code?: string }) => {
            if (m.type === 'status') return { ...state };
            if (m.type === 'connect') {
              // Like the server with ENROLL_CODE set: this address needs a code (decision D3).
              if (m.email?.endsWith('@needs-code.test') && m.enroll_code !== 'letmein') {
                Object.assign(state, { agent_id: null, status: 'not_enrolled', status_detail: 'the server needs an enrollment code: enter the one from your IT team on the options page' });
              } else {
                Object.assign(state, { agent_id: 'a1', server_url: location.origin, employee_email: m.email, status: 'ok', status_detail: 'enrolled' });
              }
              listeners.forEach((fn) => fn({ agent_id: {} }, 'local'));
              return { status: state.status, status_detail: state.status_detail, agent_id: state.agent_id };
            }
            return {};
          },
        },
        storage: { onChanged: { addListener: (fn: (changes: object, area: string) => void) => listeners.push(fn) } },
      };
      // As Chrome runs it: once the page has loaded ("document_idle").
      window.addEventListener('load', () => new Function(bridge)());
    },
    { bridge: BRIDGE, enrolledAs: opts.enrolledAs },
  );
}

test('without the extension: install steps (download, unzip, load), accessible', async ({ page }) => {
  await open(page, '/extension', 'Browser extension');
  for (const step of ['Install the extension', 'Connect it to this server', 'Try it on an AI site']) {
    await expect(page.getByRole('heading', { level: 3, name: new RegExp(step) })).toBeVisible();
  }
  await expect(page.getByRole('link', { name: /Download panopticon-extension\.zip/ })).toBeVisible();
  await expect(page.getByText(/version \d+\.\d+\.\d+ · \d+ KB/)).toBeVisible();
  await expect(page.getByText('After installing, reload this page and connect with one click here.')).toBeVisible();
  // The fallback: enroll by hand with this page's own address.
  await page.getByText('Installed, but this page doesn’t see it? Enroll by hand').click();
  await expect(page.getByLabel('server address', { exact: true })).toHaveText(new URL(page.url()).origin);
  await expectNoSideScroll(page);
  await expectAccessible(page);
});

test('with the extension: it is detected, and "Connect this browser" enrolls it in one click', async ({ page }) => {
  await withExtension(page);
  await open(page, '/extension', 'Browser extension');
  await expect(page.getByRole('heading', { level: 3, name: /Installed \(version 0\.1\.0\)/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Download panopticon-extension\.zip/ })).toHaveCount(0); // nothing to install
  const email = page.getByLabel(/Work email/);
  await expect(email).not.toHaveValue(''); // an employee from the directory, ready to go
  const chosen = await email.inputValue();
  await page.getByRole('button', { name: 'Connect this browser' }).click();
  await expect(page.getByRole('heading', { level: 3, name: `Connected as ${chosen}` })).toBeVisible();
  await expect(page.getByText(/This browser reports to http:\/\/localhost:\d+ · online/)).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __ext: { server_url: string } }).__ext.server_url)).toBe(new URL(page.url()).origin);
  await expectAccessible(page);
});

test('already connected: shown as done; connecting as someone else asks in a browser dialog first', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'covered on desktop');
  await withExtension(page, { enrolledAs: 'first.person@example.com' });
  await open(page, '/extension', 'Browser extension');
  await expect(page.getByRole('heading', { level: 3, name: 'Connected as first.person@example.com' })).toBeVisible();
  await page.getByRole('button', { name: 'Connect as someone else' }).click();
  await page.getByLabel(/Work email/).fill('second.person@example.com');
  let asked = '';
  page.once('dialog', async (d) => { asked = d.message(); await d.accept(); });
  await page.getByRole('button', { name: 'Connect this browser' }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Connected as second.person@example.com' })).toBeVisible();
  expect(asked).toMatch(/connect this browser to .* as second\.person@example\.com/i);
});

test('a server that needs an enrollment code: the field appears, and the code is sent', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'covered on desktop');
  await withExtension(page);
  await open(page, '/extension', 'Browser extension');
  await page.getByLabel(/Work email/).fill('someone@needs-code.test');
  await page.getByRole('button', { name: 'Connect this browser' }).click();
  await expect(page.getByRole('status').filter({ hasText: /enrollment code/ })).toBeVisible();
  await page.getByLabel('Enrollment code').fill('letmein');
  await page.getByRole('button', { name: 'Connect this browser' }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Connected as someone@needs-code.test' })).toBeVisible();
});

test('the menu leads to it', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'the phone menu is covered elsewhere');
  await open(page, '/', 'Home');
  await page.getByLabel('More Sentinel options').click();
  await page.locator('.s-dock-menu').getByRole('link', { name: 'Browser extension' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Browser extension' })).toBeVisible();
});

test('enrolled browsers are listed live (mock data has two)', async ({ page }) => {
  await open(page, '/extension', 'Browser extension');
  const list = page.getByRole('list', { name: 'Enrolled browsers' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
});

test('copy buttons copy the value', async ({ page, context }, info) => {
  test.skip(info.project.name === 'phone', 'covered on desktop');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, '/extension', 'Browser extension');
  await page.getByRole('button', { name: 'Copy Chrome extensions address' }).click();
  await expect(page.getByRole('button', { name: 'Copy Chrome extensions address' })).toHaveText(/Copied/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('chrome://extensions');
});

test('the test file to upload holds the sample values', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'covered on desktop');
  await open(page, '/extension', 'Browser extension');
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Test file to upload/ }).click()]);
  expect(file.suggestedFilename()).toBe('panopticon-test-invoice.txt');
  const text = readFileSync(await file.path(), 'utf8');
  expect(text).toContain('GR16 0110 1250 0000 0001 2300 695');
  expect(text).toContain('4111 1111 1111 1111');
});

test('downloaded zip unzips into an extension Chromium loads and runs', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'covered on desktop');
  test.setTimeout(60_000);
  await open(page, '/extension', 'Browser extension');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Download panopticon-extension\.zip/ }).click()]);
  expect(download.suggestedFilename()).toBe('panopticon-extension.zip');

  // Unzip the way "Extract All" does: into a folder named after the zip, then "Load unpacked".
  const folder = writeFolder(readZip(readFileSync(await download.path())));
  try {
    expect(JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')).manifest_version).toBe(3);
    await expectExtensionRuns(folder);
  } finally {
    rmSync(dirname(folder), { recursive: true, force: true });
  }
});

test('the Chrome Web Store build (no key, no test addresses) loads and runs too', async ({}, info) => {
  test.skip(info.project.name === 'phone', 'covered on desktop');
  test.setTimeout(60_000);
  const files = (extensionEntries() as { name: string; data: Buffer }[]).map((e) =>
    e.name === 'manifest.json' ? { name: e.name, data: Buffer.from(JSON.stringify(storeManifest(JSON.parse(e.data.toString('utf8'))))) } : e,
  );
  const folder = writeFolder(files);
  try {
    expect('key' in JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))).toBe(false);
    await expectExtensionRuns(folder);
  } finally {
    rmSync(dirname(folder), { recursive: true, force: true });
  }
});

test('once published: "Add to Chrome" first, the zip as the fallback', async ({ page }) => {
  // ?mock=store: as if extension/store/links.json held the link (npm run pack-extension copies it
  // into the download's description). page.route can't do this: the mock service worker answers
  // the page's requests, and Playwright doesn't see requests a service worker handles.
  const store = 'https://chromewebstore.google.com/detail/panopticon/abcdefghijklmnopabcdefghijklmnop';
  await open(page, '/extension?mock=store', 'Browser extension');
  const add = page.getByRole('link', { name: /Add to Chrome/ });
  await expect(add).toHaveAttribute('href', store);
  await expect(add).toHaveAttribute('target', '_blank');
  await expect(page.getByRole('link', { name: /Download panopticon-extension\.zip/ })).toBeHidden(); // inside "install by hand"
  await page.getByText('Can’t use the store? Install it by hand').click();
  await expect(page.getByRole('link', { name: /Download panopticon-extension\.zip/ })).toBeVisible();
  await expectAccessible(page);
});
