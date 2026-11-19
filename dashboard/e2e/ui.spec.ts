/**
 * The app's frame: first-visit tour, sidebar (collapse, groups), the demo-data panel, "How it
 * works" on each page, and layouts at the widths browser zoom produces.
 */
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { PAGES, expect, expectNoSideScroll, open, test, usingMocks } from './helpers';

/** A person, not an automated browser: the tour only starts by itself for people. */
async function asPerson(page: Page) {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
}

async function expectAccessibleIn(page: Page, selector: string) {
  const r = await new AxeBuilder({ page }).include(selector).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`);
  expect(bad, 'accessibility violations').toEqual([]);
}

test.describe('first-visit tour', () => {
  test('starts by itself once, steps forward and back across pages, and finishes', async ({ page }) => {
    test.slow(); // 12 steps over five pages
    await asPerson(page);
    await page.goto('/');
    const tour = page.getByTestId('tour');
    await expect(tour.getByText('Step 1 of 12')).toBeVisible();
    await expect(tour.getByRole('heading', { name: 'Welcome to Panopticon' })).toBeVisible();
    await expect(tour.getByRole('button', { name: '← Back' })).toBeDisabled();
    await expectAccessibleIn(page, '[data-testid="tour"]');

    const next = tour.getByRole('button', { name: 'Next →' });
    for (let i = 2; i <= 5; i++) {
      await next.click();
      await expect(tour.getByText(`Step ${i} of 12`)).toBeVisible();
    }
    await expect(page).toHaveURL(/\/alerts$/); // step 5 opened Alerts
    await tour.getByRole('button', { name: '← Back' }).click();
    await expect(tour.getByText('Step 4 of 12')).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    await page.keyboard.press('ArrowRight');
    await expect(tour.getByText('Step 5 of 12')).toBeVisible();

    for (let i = 6; i <= 12; i++) await next.click();
    await expect(tour.getByText('Step 12 of 12')).toBeVisible();
    await tour.getByRole('button', { name: 'Finish' }).click();
    await expect(tour).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForTimeout(1200); // past the auto-start delay
    await expect(tour).toHaveCount(0);
  });

  test('closing it early says where it went; it opens again from the sidebar or menu', async ({ page }, info) => {
    await asPerson(page);
    await page.goto('/');
    const tour = page.getByTestId('tour');
    await expect(tour).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tour).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'Tour closed' })).toBeVisible();

    if (info.project.name === 'phone') await page.getByRole('button', { name: /Menu/ }).click();
    await page.getByRole('button', { name: 'Take the tour' }).filter({ visible: true }).click();
    await expect(tour.getByText('Step 1 of 12')).toBeVisible();
    await tour.getByRole('button', { name: 'Skip tour' }).click();
    await expect(tour).toHaveCount(0);
  });

  test('?tour=1 starts it on demand; automated browsers never get it by themselves', async ({ page }) => {
    await open(page, '/', 'Overview');
    await page.waitForTimeout(1200);
    await expect(page.getByTestId('tour')).toHaveCount(0);
    await page.goto('/?tour=1');
    await expect(page.getByTestId('tour').getByText('Step 1 of 12')).toBeVisible();
  });
});

test.describe('sidebar', () => {
  test('collapses to icons, keeps every link named, and remembers it', async ({ page }, info) => {
    test.skip(info.project.name === 'phone', 'desktop sidebar');
    await open(page, '/', 'Overview');
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect.poll(() => page.locator('aside').evaluate((e) => e.getBoundingClientRect().width)).toBeLessThan(80);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Main' });
    for (const p of PAGES) await expect(nav.getByRole('link', { name: p.heading, exact: true })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Browser extension' })).toBeVisible();
    await expectAccessibleIn(page, 'aside');
    await nav.getByRole('link', { name: 'Alerts', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  });

  test('phone menu: slides in, Escape closes it and focus goes back to Menu', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'phone menu');
    await open(page, '/', 'Overview');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav).toBeHidden();
    await page.getByRole('button', { name: /Menu/ }).click();
    await expect(nav).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();
    await expect(page.getByRole('button', { name: /Menu/ })).toBeFocused();
  });
});

test.describe('demo data', () => {
  test.skip(!usingMocks, 'needs the mock data (which has a demo agent)');

  test('the sidebar says demo data is on; the panel lists what is simulated and how to switch it off', async ({ page }, info) => {
    await open(page, '/', 'Overview');
    if (info.project.name === 'phone') await page.getByRole('button', { name: /Menu/ }).click();
    await page.getByRole('button', { name: /Demo data: on/ }).filter({ visible: true }).click();
    const panel = page.getByRole('dialog', { name: 'Demo data' });
    await expect(panel.getByText('Simulated data is on.')).toBeVisible();
    await expect(panel.getByText(/Demo traffic/)).toBeVisible();
    // Today's server has no switch (GET /api/demo → 404): the panel says so and gives the steps.
    await expect(panel.getByText(/doesn’t have the one-click switch yet/)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Switch off demo data' })).toHaveCount(0);
    await expect(panel.getByText('SEED_DEMO=false')).toBeVisible();
    await expect(panel.getByText('docker compose up --build -d db server dashboard')).toBeVisible();
    // Full screen width on a phone, even when opened from the (transformed) menu.
    const width = await panel.evaluate((e) => e.getBoundingClientRect().width);
    expect(width).toBeGreaterThanOrEqual(Math.min(576, page.viewportSize()!.width) - 1);
    await expectAccessibleIn(page, '[role="dialog"]');
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  });

  test('with the proposed server switch: one click (and a confirmation) turns the demo data off', async ({ page }, info) => {
    await open(page, '/?mock=demoswitch', 'Overview'); // the mock plays GET /api/demo + POST /api/demo/stop
    const menu = async () => {
      if (info.project.name === 'phone') await page.getByRole('button', { name: /Menu/ }).click();
    };
    await menu();
    await page.getByRole('button', { name: /Demo data: on/ }).filter({ visible: true }).click();
    const panel = page.getByRole('dialog', { name: 'Demo data' });
    await expect(panel.getByText('SEED_DEMO=false')).toHaveCount(0); // no commands: there's a button
    await panel.getByRole('button', { name: 'Switch off demo data' }).click();

    // It asks first, and Cancel changes nothing.
    const confirm = panel.getByRole('group', { name: 'Confirm switching off demo data' });
    await expect(confirm.getByText(/Real sensors and what they reported stay/)).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(panel.getByText('Simulated data is on.')).toBeVisible();

    await panel.getByRole('button', { name: 'Switch off demo data' }).click();
    await confirm.getByRole('button', { name: 'Yes, switch it off' }).click();
    await expect(panel.getByText('Only real data.')).toBeVisible();
    await page.keyboard.press('Escape'); // closes the panel; on a phone the menu under it stays open
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Real data only/ }).filter({ visible: true })).toBeVisible();
    if (info.project.name === 'phone') await page.keyboard.press('Escape'); // and the menu

    // No demo-agent event is left. Moving inside the app: a reload would restart the mock server.
    await menu();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Logs', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Logs' })).toBeVisible();
    if (info.project.name === 'phone') await page.getByRole('button', { name: /More filters/ }).click();
    // By role: getByLabel('Source') also matches "Data category" (its option "Source code").
    await page.getByRole('combobox', { name: 'Source', exact: true }).selectOption('demo');
    await expect(page.getByText('No events match these filters')).toBeVisible();
  });
});

test('"How it works" opens on any page and stays open after a reload', async ({ page }) => {
  await open(page, '/logs', 'Logs');
  const button = page.getByRole('button', { name: 'How it works' });
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await button.click();
  await expect(page.getByRole('region', { name: 'How Logs works' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('region', { name: 'How Logs works' })).toBeVisible();
  // "Hide" in the panel closes it, like the button in the header.
  await page.getByRole('region', { name: 'How Logs works' }).getByRole('button', { name: 'Hide' }).click();
  await expect(page.getByRole('region', { name: 'How Logs works' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'How it works' })).toHaveAttribute('aria-expanded', 'false');
});

test('"How it works" panels are accessible, light and dark', async ({ page }) => {
  for (const theme of ['light', 'dark']) {
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    await open(page, '/', 'Overview');
    await expectAccessibleIn(page, '[data-tour="how"]');
  }
});

test('Overview explains itself on a first visit, with the way to try it', async ({ page }) => {
  await open(page, '/', 'Overview');
  const how = page.getByRole('region', { name: 'How Panopticon works' });
  await expect(how.getByRole('listitem')).toHaveCount(5);
  await expect(how.getByText('IBAN 35 + ChatGPT 30 = 65 → High → alert')).toBeVisible();
  await expect(how).toBeVisible();
  await expect(how.getByRole('link', { name: 'Get the browser extension' })).toHaveAttribute('href', '/extension');
  await how.getByRole('button', { name: 'Take the 1-minute tour' }).click();
  await expect(page.getByTestId('tour').getByText('Step 1 of 12')).toBeVisible();
});

test('logs on a phone: the less used filters fold away until asked for', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone layout');
  await open(page, '/logs', 'Logs');
  await expect(page.getByLabel('Account')).toBeHidden();
  await page.getByRole('button', { name: 'More filters (6)' }).click();
  await expect(page.getByLabel('Account')).toBeVisible();
});

// Browser zoom: 200% on a 1366 px laptop is 683 px; 1024 px is where the sidebar appears.
for (const width of [683, 1024]) {
  for (const p of [...PAGES, { path: '/extension', heading: 'Browser extension' }]) {
    test(`${width} px: ${p.heading} has no sideways scroll`, async ({ page }, info) => {
      test.skip(info.project.name === 'phone', 'sets its own width');
      await page.setViewportSize({ width, height: 800 });
      await open(page, p.path, p.heading);
      await expectNoSideScroll(page);
    });
  }
}
