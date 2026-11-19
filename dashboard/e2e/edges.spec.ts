/**
 * Edge cases and regressions from the 2026-11-18 review: dark mode everywhere, bad links,
 * unsaved edits, inherited policy contradictions, small screens, and dashboard login (D4).
 * Mock backend only (?mock= switches, writes).
 */
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, expectNoSideScroll, open, PAGES, test, usingMocks } from './helpers';

test.skip(!usingMocks, 'needs the mock backend');

const dark = (page: Page) => page.addInitScript(() => localStorage.setItem('theme', 'dark'));
async function expectAccessibleHere(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const bad = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  expect(bad, 'accessibility violations').toEqual([]);
}

// ---------------------------------------------------------------- dark mode, every page and dialog

for (const p of PAGES) {
  test(`dark mode: ${p.heading} is accessible (contrast included)`, async ({ page }) => {
    await dark(page);
    await open(page, p.path, p.heading);
    await expectAccessibleHere(page);
  });
}

test('dark mode: the event drawer, the alert drawer and the add-override dialog are accessible', async ({ page }) => {
  test.slow(); // three pages and three axe scans: ~15 s alone, past 45 s under the full parallel suite
  await dark(page);
  await open(page, '/logs', 'Logs');
  await page.locator('tbody button').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectAccessibleHere(page);
  await page.keyboard.press('Escape');

  await open(page, '/alerts', 'Alerts');
  await page.locator('main ul > li > button').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectAccessibleHere(page);
  await page.keyboard.press('Escape');

  await open(page, '/policies', 'Policies');
  await page.getByRole('radio', { name: /^Block Stop the send/ }).check();
  await page.getByRole('button', { name: '+ Add override' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectAccessibleHere(page);
});

test('the OS dark preference is followed when nothing is stored', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await open(page, '/', 'Overview');
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);
});

// ---------------------------------------------------------------- bad links never blank the app

test('a malformed custom date in a link is ignored, not a crash', async ({ page }) => {
  await open(page, '/logs?range=custom&from_date=not-a-date&to_date=2026-02-30', 'Logs');
  await expect(page.getByText('Couldn’t load this')).toHaveCount(0);
});

test('a malformed "from" in a link shows a dash, not a crash', async ({ page }) => {
  await page.goto('/logs?from=garbage');
  await expect(page.getByRole('heading', { level: 1, name: 'Logs' })).toBeVisible();
  await expect(page.getByText('Since —')).toBeVisible();
});

test('an unknown address says so, with a way back', async ({ page }) => {
  await open(page, '/no-such-page', 'Page not found');
  await expect(page.getByText('Nothing at this address')).toBeVisible();
  await page.getByRole('link', { name: 'Go to Overview' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
});

test('unknown status and severity in the Alerts link fall back cleanly', async ({ page }) => {
  await open(page, '/alerts?status=%3Cscript%3E&severity=bogus', 'Alerts');
});

test('an unknown event id in a Logs link opens a drawer that says so', async ({ page }) => {
  await open(page, '/logs?event=00000000-0000-4000-8000-000000000000', 'Logs');
  await expect(page.getByRole('dialog').getByText(/not found|couldn.t load|no longer/i).first()).toBeVisible();
});

// ---------------------------------------------------------------- Policies

test('policies: leaving with unsaved edits asks; "stay" keeps them, "leave" goes', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'the sidebar is the desktop path; same blocker on phones');
  await open(page, '/policies', 'Policies');
  await page.getByRole('radio', { name: /^Block Stop the send/ }).check();
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Alerts', exact: true });

  // Wait for each question itself: "still on /policies" is true before the question even shows,
  // so a handler registered for the second click could otherwise get the first question. The
  // click finishes only once the question is answered, hence answer first, then await it.
  let asked = page.waitForEvent('dialog');
  let clicked = nav.click();
  await (await asked).dismiss();
  await clicked;
  await expect(page).toHaveURL(/\/policies/);
  await expect(page.getByRole('radio', { name: /^Block Stop the send/ })).toBeChecked();

  asked = page.waitForEvent('dialog');
  clicked = nav.click();
  await (await asked).accept();
  await clicked;
  await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
});

test("policies: an override can't suggest a tool its department blocks", async ({ page }) => {
  await open(page, '/policies', 'Policies');
  await page.getByRole('navigation', { name: 'Policies' }).getByRole('button', { name: /^Finance/ }).click();
  // Finance blocks DeepSeek and Gemini and inherits the suggestion; override it with Gemini.
  await page.locator('#inherit-approved_alternative').uncheck();
  await page.locator('#alt').selectOption('Gemini');
  await expect(page.getByText(/\(Gemini\) is blocked/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled();
});

// ---------------------------------------------------------------- keyboard and small screens

test('a drawer keeps Tab inside it', async ({ page }, info) => {
  test.skip(info.project.name === 'phone');
  await open(page, '/logs', 'Logs');
  await page.locator('tbody button').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press(i % 3 === 0 ? 'Shift+Tab' : 'Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  }
});

for (const p of PAGES) {
  test(`320 px: ${p.heading} has no sideways scroll`, async ({ page }, info) => {
    test.skip(info.project.name === 'desktop');
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, p.path, p.heading);
    await expectNoSideScroll(page);
  });
}

// ---------------------------------------------------------------- dashboard login (D4)

async function signIn(page: Page, user: string, password: string) {
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('login on: sign-in page first; a wrong password says so', async ({ page }) => {
  await page.goto('/?mock=login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  await signIn(page, 'analyst', 'wrong');
  await expect(page.getByRole('alert')).toHaveText(/Wrong username or password/);
  await expectAccessibleHere(page);
});

test('login on: an analyst sees pseudonyms and cannot reveal; sign out returns to the sign-in page', async ({ page }, info) => {
  await page.goto('/employees?mock=login');
  await signIn(page, 'analyst', 'analyst-demo');
  await expect(page.getByRole('heading', { level: 1, name: 'Employees' })).toBeVisible();
  const first = page.locator('tbody a').first();
  await expect(first).toHaveText(/^emp-[0-9a-f]{4}$/);
  await first.click();
  await expect(page.getByText('Email hidden (pseudonymized)')).toBeVisible();
  await expect(page.getByText('Only a reviewer can see who this is.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reveal name' })).toHaveCount(0);

  if (info.project.name === 'phone') await page.getByRole('button', { name: /Menu/ }).click();
  await page.getByRole('button', { name: 'Sign out' }).filter({ visible: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('Your session ended')).toHaveCount(0); // a sign-out on purpose isn't an expiry
});

test('login on: reviewing an alert records the signed-in user, with no name box', async ({ page }) => {
  await page.goto('/alerts?mock=login');
  await signIn(page, 'reviewer', 'reviewer-demo');
  await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
  await page.locator('main ul > li > button').first().click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByText('Recorded as reviewed by')).toBeVisible();
  await expect(panel.getByLabel('Your name')).toHaveCount(0);
  await panel.getByRole('button', { name: /Mark reviewed/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Marked as reviewed' })).toBeVisible();
  await page.getByRole('button', { name: /^Reviewed/ }).click();
  await expect(page.getByText(/by reviewer/).first()).toBeVisible();
});

test('login on: a reviewer reveals a name (asked first); a lost session goes back to sign-in', async ({ page }, info) => {
  await page.goto('/employees?mock=login');
  await signIn(page, 'reviewer', 'reviewer-demo');
  await page.locator('tbody a').first().click();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Reveal name' }).click();
  await expect(page.getByText(/this reveal was logged under your name/)).toBeVisible();

  // The session ends elsewhere (another tab signed out, expiry): the next request is a 401.
  await page.evaluate(() => sessionStorage.removeItem('panopticon-mock-user'));
  if (info.project.name === 'phone') await page.getByRole('button', { name: /Menu/ }).click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Alerts', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('Your session ended')).toBeVisible();
});

test('login off (the default): no sign-in page and no account box', async ({ page }) => {
  await open(page, '/?mock=nologin', 'Overview');
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
});
