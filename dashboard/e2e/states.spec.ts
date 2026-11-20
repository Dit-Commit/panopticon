/** Error and empty states on every page (mock backend only: uses ?mock=error and ?mock=empty). */
import { expect, open, PAGES, test, usingMocks } from './helpers';

test.skip(!usingMocks, 'needs the mock backend');
test.describe.configure({ mode: 'parallel' });

for (const p of PAGES) {
  test(`${p.heading}: server error shows a message and Retry`, async ({ page }) => {
    await page.goto(`${p.path}?mock=error`);
    await expect(page.getByRole('heading', { level: 1, name: p.heading })).toBeVisible();
    await expect(page.getByText('Couldn’t load this').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Mock failure/).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry' }).first()).toBeVisible();
  });
}

const EMPTY: Record<string, RegExp> = {
  '/': /No incidents in this range/,
  '/alerts': /The queue is empty/,
  '/logs': /No events in the last 7 days/,
  '/endpoints': /No sensors enrolled yet/,
  '/?ws=analysis': /No data in this range/,
  '/ai-tools': /The catalog is empty/,
  '/mcp-servers': /No MCP servers reported/,
  '/employees': /No employees yet/,
};

for (const [path, text] of Object.entries(EMPTY)) {
  test(`${path}: empty data shows an empty state`, async ({ page }) => {
    await open(page, `${path}${path.includes('?') ? '&' : '?'}mock=empty`);
    await expect(page.getByText(text).first()).toBeVisible();
    await expect(page.getByText('Couldn’t load this')).toHaveCount(0);
  });
}
