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

test('dark mode: the event drawer, the inbox detail and the policy preview dialog are accessible', async ({ page }) => {
  test.slow(); // three pages and three axe scans: ~15 s alone, past 45 s under the full parallel suite
  await dark(page);
  await open(page, '/logs', 'Logs');
  await page.locator('tbody button').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectAccessibleHere(page);
  await page.keyboard.press('Escape');

  await open(page, '/alerts', 'Inbox');
  await page.getByRole('list', { name: 'Incidents' }).locator('li > button').first().click();
  await expect(page.getByRole('region', { name: 'Incident details' }).getByRole('heading', { level: 2 })).toBeVisible();
  await expectAccessibleHere(page);

  await open(page, '/policies', 'Policies');
  await page.getByRole('radio', { name: /^Block/ }).check();
  await page.getByRole('button', { name: 'Preview changes' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectAccessibleHere(page);
});

test('the OS dark preference is followed when nothing is stored', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await open(page, '/', 'Home');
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
  await page.getByRole('link', { name: 'Go to Home' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
});

test('unknown status and severity in the Inbox link fall back cleanly', async ({ page }) => {
  await open(page, '/alerts?status=%3Cscript%3E&severity=bogus', 'Inbox');
});

test('an unknown event id in a Logs link opens a drawer that says so', async ({ page }) => {
  await open(page, '/logs?event=00000000-0000-4000-8000-000000000000', 'Logs');
  await expect(page.getByRole('dialog').getByText(/not found|couldn.t load|no longer/i).first()).toBeVisible();
});

// ---------------------------------------------------------------- Policies

test('policies: leaving with unsaved edits asks; "stay" keeps them, "leave" goes', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'the sidebar is the desktop path; same blocker on phones');
  await open(page, '/policies', 'Policies');
  await page.getByRole('radio', { name: /^Block/ }).check();
  await expect(page.getByText(/unsaved change to/)).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Inbox/ });

  // Wait for each question itself: "still on /policies" is true before the question even shows,
  // so a handler registered for the second click could otherwise get the first question. The
  // click finishes only once the question is answered, hence answer first, then await it.
  const revealDock = () => page.mouse.move(600, 850); // the dock hides while the page is scrolled
  await revealDock();
  let asked = page.waitForEvent('dialog');
  let clicked = nav.click();
  await (await asked).dismiss();
  await clicked;
  await expect(page).toHaveURL(/\/policies/);
  await expect(page.getByRole('radio', { name: /^Block/ })).toBeChecked();

  await revealDock();
  asked = page.waitForEvent('dialog');
  clicked = nav.click();
  await (await asked).accept();
  await clicked;
  await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
});

test("policies: an override can't suggest a tool its department blocks", async ({ page }) => {
  await open(page, '/policies', 'Policies');
  await page.getByRole('navigation', { name: 'Choose policy scope' }).getByRole('button', { name: /^Finance/ }).click();
  // Finance blocks DeepSeek and Gemini and inherits the suggestion; override it with Gemini.
  await page.locator('#policy-field-approved_alternative').getByRole('button', { name: 'Override here' }).click();
  await page.locator('#policy-approved-alternative').selectOption('Gemini');
  await expect(page.getByText(/Gemini is blocked/)).toBeVisible();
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

test('login on: Explore as analyst signs in with the demo account', async ({ page }) => {
  await page.goto('/?mock=login');
  await page.getByRole('button', { name: 'Explore as analyst' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
});

test('login on: an analyst sees pseudonyms and cannot reveal; sign out returns to the sign-in page', async ({ page }, info) => {
  await page.goto('/employees?mock=login');
  await signIn(page, 'analyst', 'analyst-demo');
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
  const first = page.locator('tbody a').first();
  await expect(first).toHaveText(/^emp-[0-9a-f]{4}$/);
  await first.click();
  await expect(page.getByText('Email hidden (pseudonymized)')).toBeVisible();
  await expect(page.getByText('Only a reviewer can see who this is.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reveal name' })).toHaveCount(0);

  await page.getByLabel('More Sentinel options').click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('Your session ended')).toHaveCount(0); // a sign-out on purpose isn't an expiry
});

test('login on: reviewing an alert records the signed-in user, with no name box', async ({ page }) => {
  await page.goto('/alerts?mock=login');
  await signIn(page, 'reviewer', 'reviewer-demo');
  await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
  await page.getByRole('list', { name: 'Incidents' }).locator('li > button').first().click();
  const panel = page.getByRole('region', { name: 'Incident details' });
  await expect(panel.getByText('Recorded as reviewed by')).toBeVisible();
  await expect(panel.getByLabel('Your name')).toHaveCount(0);
  const title = (await panel.getByRole('heading', { level: 2 }).first().innerText()).trim();
  await panel.getByRole('button', { name: /Resolve alert/ }).click();
  // The resolved incident leaves the open queue; it is in the Resolved tab, signed with the user's name.
  await page.getByRole('navigation', { name: 'Inbox views' }).getByRole('button', { name: /^Resolved/ }).click();
  await page.getByLabel('Search inbox').fill(title);
  const rows = page.getByRole('list', { name: 'Incidents' }).locator('li > button');
  await expect(rows.first()).toBeVisible();
  let signed = false;
  for (let i = 0; i < (await rows.count()) && !signed; i++) {
    await rows.nth(i).click();
    signed = (await panel.getByText(/Reviewed by reviewer/).count()) > 0;
  }
  expect(signed, 'one resolved incident with this title is signed by the logged-in reviewer').toBe(true);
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
  // Clicking makes a request; a background refresh may hit the 401 first and leave the page, so the
  // click is allowed to miss. Either way the result must be the sign-in page.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Inbox/ }).click({ timeout: 3_000 }).catch(() => {});
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('Your session ended')).toBeVisible();
});

test('login off (the default): no sign-in page and no account box', async ({ page }) => {
  await open(page, '/?mock=nologin', 'Home');
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
});
