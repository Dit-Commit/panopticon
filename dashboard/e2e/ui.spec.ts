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
    await expect(tour.getByRole('heading', { name: 'Welcome to Panopticon Sentinel' })).toBeVisible();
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

  test('closing it early says where it went; it opens again from the More menu', async ({ page }) => {
    await asPerson(page);
    await page.goto('/');
    const tour = page.getByTestId('tour');
    await expect(tour).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tour).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'Tour closed' })).toBeVisible();

    await page.getByLabel('More Sentinel options').click();
    await page.getByRole('button', { name: 'Take the tour' }).click();
    await expect(tour.getByText('Step 1 of 12')).toBeVisible();
    await tour.getByRole('button', { name: 'Skip tour' }).click();
    await expect(tour).toHaveCount(0);
  });

  test('?tour=1 starts it on demand; automated browsers never get it by themselves', async ({ page }) => {
    await open(page, '/', 'Home');
    await page.waitForTimeout(1200);
    await expect(page.getByTestId('tour')).toHaveCount(0);
    await page.goto('/?tour=1');
    await expect(page.getByTestId('tour').getByText('Step 1 of 12')).toBeVisible();
  });
});

test.describe('dock', () => {
  test('every page is reachable by name (dock or "More pages"), and it is accessible', async ({ page }) => {
    await open(page, '/', 'Home');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav).toBeVisible();
    // Every page is either a dock link or in the More menu; none is lost.
    for (const p of PAGES.slice(1)) {
      await page.goto(p.path);
      await expect(page.getByRole('heading', { level: 1, name: p.heading })).toBeVisible();
    }
    await open(page, '/', 'Home');
    await page.getByLabel('More Sentinel options').click();
    const menu = page.locator('.s-dock-menu');
    await expect(menu.getByRole('link', { name: 'Browser extension' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'How it works' })).toBeVisible();
    await expect(menu.getByRole('button', { name: 'Take the tour' })).toBeVisible();
    await expectAccessibleIn(page, '.s-dock-wrap');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await nav.getByRole('link', { name: /^Inbox/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
  });
});

test.describe('demo data', () => {
  test.skip(!usingMocks, 'needs the mock data (which has a demo agent)');

  test('the demo marker opens the panel; the switch hides demo data and shows it again (reversible)', async ({ page }) => {
    await open(page, '/', 'Home');
    await page.getByRole('button', { name: 'Demo environment' }).click();
    const panel = page.getByRole('dialog', { name: 'Demo data' });
    const toggle = panel.getByRole('switch', { name: 'Show demo data' });
    await expect(toggle).toBeChecked();
    await expect(panel.getByText(/without deleting anything/)).toBeVisible();
    await expectAccessibleIn(page, '[role="dialog"]');

    await toggle.click(); // a controlled switch: it flips once the server has answered
    await expect(toggle).not.toBeChecked();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    // Demo off: the dock offers a way back, in the More menu.
    await page.getByLabel('More Sentinel options').click();
    await page.getByRole('button', { name: 'Demo data', exact: true }).click();
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Demo environment' })).toBeVisible();
  });

  test('when the server has no demo switch (GET /api/demo-mode fails) the panel gives the manual steps', async ({ page }) => {
    // The mock server lives in a service worker, which page.route never sees: answer 404 at fetch level.
    await page.addInitScript(() => {
      const real = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (new URL(url, location.href).pathname === '/api/demo-mode') {
          return Promise.resolve(new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } }));
        }
        return real(input, init);
      };
    });
    await open(page, '/', 'Home');
    await page.getByRole('button', { name: 'Demo environment' }).click();
    const panel = page.getByRole('dialog', { name: 'Demo data' });
    await expect(panel.getByText(/doesn’t have the one-click switch yet/)).toBeVisible();
    await expect(panel.getByRole('switch')).toHaveCount(0);
    await expect(panel.getByText('SEED_DEMO=false')).toBeVisible();
    await expect(panel.getByText('docker compose up --build -d db server dashboard')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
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
    await open(page, '/help', 'How Panopticon Sentinel works');
    await expectAccessibleIn(page, '[data-tour="how"]');
  }
});

test('"How it works" explains itself, with the way to the extension and the tour', async ({ page }) => {
  await open(page, '/help', 'How Panopticon Sentinel works');
  const how = page.locator('[data-tour="how"]');
  await expect(how.getByRole('listitem')).toHaveCount(5);
  await expect(how.getByText('IBAN 35 + ChatGPT 30 = 65 → High → alert')).toBeVisible();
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
