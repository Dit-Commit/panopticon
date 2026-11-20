/** What an analyst actually does, end to end in the browser (mock backend: these write). */
import type { Page } from '@playwright/test';
import { expect, open, test, usingMocks } from './helpers';

test.skip(!usingMocks, 'writes data; needs the mock backend');

test('Home opens the weekly activity in Inbox', async ({ page }) => {
  await open(page, '/?ws=insights', 'Home');
  // The first chart's "More chart actions" menu links to the Inbox activity view.
  await page.getByLabel('More chart actions').first().click();
  await page.getByRole('link', { name: 'View in Inbox' }).first().click();
  await expect(page).toHaveURL(/view=activity/);
  await expect(page.getByRole('list', { name: 'Incidents' }).getByRole('listitem').first()).toBeVisible();
});

test('review an alert with a note, then undo', async ({ page }, info) => {
  await open(page, '/alerts', 'Inbox');
  const row = page.getByRole('list', { name: 'Incidents' }).getByRole('button').first();
  await row.click();
  const panel = page.getByRole('region', { name: 'Incident details' });
  await panel.getByRole('button', { name: 'Add note' }).click();
  await panel.getByLabel('Review note').fill('Spoke to the employee.');
  await panel.getByRole('button', { name: /Resolve alert/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Alert resolved' })).toBeVisible();
  await page.getByRole('button', { name: /^Undo/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Decision undone' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Inbox views' }).getByRole('button', { name: /^Resolved/ }).click();
  await expect(page).toHaveURL(/view=reviewed/);
  if (info.project.name === 'desktop') await expect(panel).toBeVisible();
});

test('logs: filter by severity, open details, close with Escape, export CSV', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'covered on desktop');
  await open(page, '/logs', 'Logs');
  await page.getByRole('button', { name: 'Critical', exact: true }).click();
  await expect(page).toHaveURL(/severity=critical/);
  await expect(page.locator('[role="status"][aria-label^="Loading"]')).toHaveCount(0);
  // Poll, don't read once: under load the old table, or a refresh of the new one, can be on screen.
  await expect
    .poll(async () => [...new Set((await page.locator('tbody tr td:nth-child(2)').allTextContents()).map((s) => s.trim()))])
    .toEqual(['Critical']);

  const openButton = page.locator('tbody button').first();
  await openButton.click();
  const drawer = page.getByRole('dialog', { name: 'Event details' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('Masked snippet').or(drawer.getByText('Who and where')).first()).toBeVisible();
  await expect(page).toHaveURL(/event=/);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(openButton).toBeFocused(); // focus returns to what opened it

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Export CSV/ }).click()]);
  expect(download.suggestedFilename()).toMatch(/^panopticon-events-.*\.csv$/);
});

test('logs: search narrows results and the URL keeps the filters', async ({ page }) => {
  await open(page, '/logs', 'Logs');
  await page.getByLabel('Search', { exact: true }).fill('ΑΦΜ'); // not the global "Search Sentinel" box
  await expect(page).toHaveURL(/q=/, { timeout: 5_000 });
  await expect(page.locator('[role="status"][aria-label^="Loading"]')).toHaveCount(0);
  await expect(page.getByText(/ΑΦΜ \*+/).first()).toBeVisible(); // Greek renders
  await page.reload();
  await expect(page.getByLabel('Search', { exact: true })).toHaveValue('ΑΦΜ');
});

const scope = (page: Page, name: RegExp) =>
  page.getByRole('navigation', { name: 'Choose policy scope' }).getByRole('button', { name });

test('policies: set Finance to Block, see what applies, save', async ({ page }) => {
  await open(page, '/policies', 'Policies');
  await scope(page, /^Finance/).click();
  await expect(page.getByRole('heading', { level: 2, name: /^Finance/ })).toBeVisible();

  await page.getByRole('radio', { name: /^Block/ }).check();
  await expect(page.getByText(/unsaved change to/)).toBeVisible();
  await expect(page.getByLabel('Effective policy summary').getByText('Block', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText(/Saved Finance policy \(v\d+\)/)).toBeVisible();
  await expect(page.getByText(/unsaved change to/)).toHaveCount(0);
});

test('policies: an override field can go back to inheriting', async ({ page }) => {
  await open(page, '/policies', 'Policies');
  await scope(page, /^Finance/).click();
  const reset = page.getByRole('button', { name: 'Reset to inherited' }).first(); // mode is overridden in the example
  await expect(reset).toBeVisible();
  await reset.click();
  await expect(page.getByText(/Inherited from/).first()).toBeVisible();
  await expect(page.getByText(/unsaved change to/)).toBeVisible();
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByText(/unsaved change to/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reset to inherited' }).first()).toBeVisible();
});

test('policies: add an override for a department', async ({ page }) => {
  await open(page, '/policies', 'Policies');
  // A department without its own policy yet inherits everything; the first change creates the override.
  await scope(page, /^Legal/).click();
  await expect(page.getByText(/Inheriting all settings from/)).toBeVisible();
  await page.locator('#policy-field-mode').getByRole('button', { name: 'Override here' }).click();
  await page.getByRole('radio', { name: /^Block/ }).check();
  await page.getByRole('button', { name: 'Create & save override' }).click();
  await expect(page.getByText(/Created override for Legal/)).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: /^Legal/ })).toBeVisible();
});

test('AI tools: approve a tool, then undo', async ({ page }) => {
  await open(page, '/ai-tools?filter=all&tool=ChatGPT', 'AI tools');
  const panel = page.getByRole('region', { name: 'Tool details' });
  await panel.getByRole('button', { name: 'Approve tool' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm approval' }).click();
  await expect(panel.getByRole('button', { name: 'Withdraw approval' })).toBeVisible();
  await page.getByRole('button', { name: /^Undo/ }).click();
  await expect(panel.getByRole('button', { name: 'Approve tool' })).toBeVisible();
});

test('MCP servers: allow a flagged server, it moves onto the allow list', async ({ page }) => {
  await open(page, '/mcp-servers?status=not_allowed', 'MCP servers');
  const allow = page.getByRole('button', { name: /^Allow / }).first();
  await expect(allow).toBeVisible();
  const name = (await allow.textContent())!.replace(/^Allow\s*/, '').trim();
  await allow.click();
  await expect(page.getByRole('button', { name: `Allow ${name}`, exact: true })).toHaveCount(0);
  // Mock data lives in the page, so stay in the app (no reload) to see the change.
  await page.getByLabel('Allow list').selectOption('allowed');
  await page.getByLabel('Search', { exact: true }).fill(name);
  await expect(page.getByRole('rowheader', { name: new RegExp(name) }).first()).toBeVisible();
});

test('logs: filter by account', async ({ page }, info) => {
  await open(page, '/logs', 'Logs');
  // Phones fold the less used filters away.
  if (info.project.name === 'phone') await page.getByRole('button', { name: /More filters/ }).click();
  await page.getByLabel('Account').selectOption('personal');
  await expect(page).toHaveURL(/account=personal/);
  const rows = page.locator('tbody tr');
  await expect(rows.first()).toBeVisible();
  const column = (await page.locator('thead th').allInnerTexts()).findIndex((t) => t.trim() === 'Account') + 1;
  expect(column, 'the Account column exists').toBeGreaterThan(0);
  // Poll, don't read once: under load the old table, or a refresh of the new one, can be on screen.
  await expect
    .poll(async () => {
      const accounts = await page.locator(`tbody tr td:nth-child(${column})`).allInnerTexts();
      return accounts.length > 0 && accounts.every((a) => a.includes('Personal'));
    })
    .toBe(true);
});

test('policies: add an MCP server to the allow list and save', async ({ page }) => {
  await open(page, '/policies', 'Policies');
  await page.getByLabel('Add MCP server name, host, or package').fill('Linear');
  await page.getByRole('button', { name: 'Add server' }).click();
  await expect(page.getByRole('button', { name: 'Remove linear' })).toBeVisible();
  await page.getByRole('button', { name: 'Save changes' }).click(); // the default policy asks first
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm & save' }).click();
  await expect(page.getByText(/Saved .* policy \(v\d+\)/)).toBeVisible();
  await expect(page.getByLabel('Allowed MCP server entries').getByText('linear')).toBeVisible();
});

test('employees: open one and see devices and policy', async ({ page }) => {
  await open(page, '/employees', 'People');
  const first = page.locator('tbody a').first();
  const name = (await first.textContent())!.trim();
  await first.click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Devices/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Policy in effect' })).toBeVisible();
  await page.getByRole('link', { name: '← All people' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
});

test('Insights workspace (via /analytics redirect) switches a chart between plot and keyboard-accessible data', async ({ page }) => {
  await open(page, '/analytics', 'Home');
  await expect(page).toHaveURL(/\?ws=analysis/);
  await expect(page.getByRole('tab', { name: 'Analysis', selected: true })).toBeVisible();
  const heat = page.getByRole('article', { name: 'Activity by hour' });
  const toggle = heat.getByRole('button', { name: 'View as table' });
  await toggle.click();
  await expect(heat.getByRole('columnheader', { name: '00:00' })).toBeVisible();
  const table = heat.getByRole('region', { name: 'Activity by hour data table' });
  await table.focus();
  await expect(table).toBeFocused();
  await heat.getByRole('button', { name: 'View chart' }).click();
  await expect(heat.getByRole('group', { name: /Chart/ })).toBeVisible();
});

test('G then D in the Inbox goes to Devices and never dismisses', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'keyboard shortcuts are a desktop feature');
  const writes: string[] = [];
  page.on('request', (request) => { if (request.method() === 'PATCH') writes.push(request.url()); });
  await open(page, '/alerts?view=new&sort=risk', 'Inbox');
  await expect(page.getByRole('button', { name: /Resolve alert/ })).toBeVisible();
  await page.keyboard.press('g');
  await page.keyboard.press('d');
  await expect(page.getByRole('heading', { level: 1, name: 'Devices' })).toBeVisible();
  await expect(page.locator('#main')).toBeFocused();
  expect(writes).toEqual([]);
});

test('design URL choices persist, and workspaces stay independent', async ({ page }, info) => {
  // Colour themes were removed (Slate only); an old ?theme= link must not break anything.
  await open(page, '/?theme=graphite&dock=left&density=compact', 'Home');
  await expect(page.locator('html')).toHaveAttribute('data-sentinel-theme', 'slate');
  await expect(page.locator('.s-shell')).toHaveAttribute('data-dock', info.project.name === 'phone' ? 'bottom' : 'left');
  await expect(page.locator('.s-shell')).toHaveAttribute('data-density', 'compact');
  await page.getByRole('tab', { name: 'Analysis' }).click();
  await expect(page).toHaveURL(/\?ws=analysis/);
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Analysis', selected: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Overview' }).click();
  await expect(page.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
  await page.getByLabel('More Sentinel options').click();
  await page.getByRole('button', { name: 'Design', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Design' });
  await expect(panel.getByLabel('Card density')).toHaveValue('compact');
  await panel.getByLabel('Card density').selectOption('comfortable');
  await expect(page.locator('.s-shell')).toHaveAttribute('data-density', 'comfortable');
});

test('bottom dock reveals on pointer and never hides while focused', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'Pointer behaviour is tested on desktop.');
  await open(page, '/', 'Home');
  const dock = page.locator('.s-dock-wrap');
  await page.mouse.move(12, 100);
  await page.evaluate(() => window.scrollTo(0, 210));
  await expect(dock).toHaveAttribute('data-hidden', 'true');
  await page.mouse.move(12, 850);
  await expect(dock).not.toHaveAttribute('data-hidden', 'true');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Home' }).focus();
  await page.mouse.move(12, 100);
  await page.evaluate(() => window.scrollTo(0, 350));
  await expect(dock).not.toHaveAttribute('data-hidden', 'true');
});
