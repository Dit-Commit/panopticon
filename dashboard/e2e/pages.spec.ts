/**
 * Every page, at desktop and phone size, against mocks or a live stack:
 * loads without errors, has its heading, no error state, accessible, no sideways scroll.
 */
import { mkdirSync } from 'node:fs';
import { expect, expectAccessible, expectNoSideScroll, open, PAGES, test } from './helpers';

for (const p of PAGES) {
  test(`${p.heading} loads`, async ({ page }, info) => {
    await open(page, p.path, p.heading);
    await expect(page.getByText('Couldn’t load this')).toHaveCount(0);
    await expectNoSideScroll(page);
    await expectAccessible(page);

    if (process.env.SCREENSHOTS) {
      mkdirSync('../docs/screenshots', { recursive: true });
      await page.waitForTimeout(600); // let charts finish drawing
      // The window, not the full page: the dock floats, so a full-page capture paints it over the middle.
      await page.screenshot({ path: `../docs/screenshots/${p.name}-${info.project.name}.png` });
    }
  });
}

test('every nav or command links to its page', async ({ page }) => {
  await open(page, '/', 'Home');
  for (const p of PAGES.slice(1)) {
    if (['/logs', '/mcp-servers'].includes(p.path)) {
      await page.getByRole('button', { name: 'Open command palette' }).click();
      await page.getByRole('combobox', { name: /Search pages/ }).fill(p.path === '/logs' ? 'Event logs' : p.heading);
      await page.keyboard.press('Enter');
    } else {
      // A link's name can carry a count after the page name (Inbox, 8 open incidents).
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: new RegExp(`^${p.heading}\\b`) }).click();
    }
    await expect(page.getByRole('heading', { level: 1, name: p.heading })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${p.path}$`));
  }
});

test('an unknown address shows "Page not found"', async ({ page }) => {
  await open(page, '/no-such-page', 'Page not found');
});

test('the skip link is the first thing Tab reaches', async ({ page }) => {
  await open(page, '/', 'Home');
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
});

test('dark theme switches and survives a reload', async ({ page }, info) => {
  await open(page, '/', 'Home');
  if (info.project.name === 'phone') await page.getByLabel('More Sentinel options').click();
  const toggle = page.getByRole('button', { name: /Switch to (dark|light) theme/ }).filter({ visible: true }).first();
  const wasDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  await toggle.click();
  await expect(page.locator('html')).toHaveClass(wasDark ? /^(?!.*dark)/ : /dark/);
  await page.reload();
  const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  expect(isDark).toBe(!wasDark);
  if (!wasDark && info.project.name === 'desktop') await expectAccessible(page); // contrast in dark mode too
});
