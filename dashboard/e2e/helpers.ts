import { expect, test as base, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/** Tests that need the mock backend (?mock= switches, writes, the moving live feed). */
export const usingMocks = !process.env.PW_BASE_URL || process.env.PW_MOCKS === '1';

export const PAGES = [
  { path: '/', heading: 'Overview', name: 'overview' },
  { path: '/alerts', heading: 'Alerts', name: 'alerts' },
  { path: '/logs', heading: 'Logs', name: 'logs' },
  { path: '/policies', heading: 'Policies', name: 'policies' },
  { path: '/endpoints', heading: 'Endpoints', name: 'endpoints' },
  { path: '/analytics', heading: 'Analytics', name: 'analytics' },
  { path: '/ai-tools', heading: 'AI tools', name: 'ai-tools' },
  { path: '/mcp-servers', heading: 'MCP servers', name: 'mcp-servers' },
  { path: '/employees', heading: 'Employees', name: 'employees' },
] as const;

/** Every test fails on an uncaught page error or a console error. */
export const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() !== 'error') return;
        const t = m.text();
        // A deliberate 500 from ?mock=error, a 404 test, or a 401 before signing in (login tests) is expected noise.
        if (/status of (401|404|409|500)/.test(t)) return;
        errors.push(`console: ${t}`);
      });
      await use(errors);
      expect(errors, 'errors in the browser console').toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

/** Open a page and wait until its data has loaded (no skeletons left). */
export async function open(page: Page, path: string, heading?: string) {
  await page.goto(path);
  // 20 s, not the usual 10: the first visit of a lazy page (Analytics: Recharts) has the dev
  // server compile it, ~7 s cold, longer while every worker starts at once. Builds are fast.
  if (heading) await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[role="status"][aria-label^="Loading"]')).toHaveCount(0);
}

/** axe-core WCAG 2.1 A/AA scan; serious and critical problems fail the test. */
export async function expectAccessible(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const bad = result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${v.impact}): ${v.help} → ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  expect(bad, 'accessibility violations').toEqual([]);
}

/** Nothing wider than the screen: the page itself never scrolls sideways. */
export async function expectNoSideScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    width: window.innerWidth,
  }));
  expect(scroll, 'page is wider than the screen').toBeLessThanOrEqual(width + 1);
}
