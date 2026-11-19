/** What an analyst actually does, end to end in the browser (mock backend: these write). */
import { expect, open, test, usingMocks } from './helpers';

test.skip(!usingMocks, 'writes data; needs the mock backend');

test('the live feed grows on its own', async ({ page }) => {
  await open(page, '/', 'Overview');
  const rows = page.getByRole('list', { name: 'Newest events' }).getByRole('listitem');
  await expect(rows.first()).toBeVisible();
  const before = await rows.count();
  await expect.poll(() => rows.count(), { timeout: 30_000, intervals: [1000] }).toBeGreaterThan(before);
});

test('review an alert with a note, then undo', async ({ page }) => {
  await open(page, '/alerts', 'Alerts');
  const first = page.locator('main ul > li > button').first();
  const who = (await first.locator('span.font-medium').first().textContent())?.trim() ?? '';
  await first.click();

  const panel = page.getByRole('dialog');
  await expect(panel).toBeVisible();
  await panel.getByLabel('Note (optional)').fill('Spoke to the employee.');
  await panel.getByLabel('Your name').fill('e2e analyst');
  await panel.getByRole('button', { name: /Mark reviewed/ }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Marked as reviewed' })).toBeVisible();
  await expect(panel).toBeHidden();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Marked as reviewed' })).toBeHidden();

  await page.getByRole('button', { name: /^Reviewed/ }).click();
  await expect(page).toHaveURL(/status=reviewed/);
  expect(who.length).toBeGreaterThan(0);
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
  await page.getByLabel('Search').fill('ΑΦΜ');
  await expect(page).toHaveURL(/q=/, { timeout: 5_000 });
  await expect(page.locator('[role="status"][aria-label^="Loading"]')).toHaveCount(0);
  await expect(page.getByText(/ΑΦΜ \*+/).first()).toBeVisible(); // Greek renders
  await page.reload();
  await expect(page.getByLabel('Search')).toHaveValue('ΑΦΜ');
});

test('policies: set Finance to Block, see what applies, save', async ({ page }) => {
  await open(page, '/policies', 'Policies');
  await page.getByRole('navigation', { name: 'Policies' }).getByRole('button', { name: /^Finance/ }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Finance' })).toBeVisible();

  await page.getByRole('radio', { name: /^Block Stop the send/ }).check();
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  const applies = page.getByRole('complementary', { name: 'What actually applies' });
  await expect(applies.getByText('Block', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText(/Saved as version \d+/)).toBeVisible();
  await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
});

test('policies: an override field can go back to inheriting', async ({ page }) => {
  await open(page, '/policies', 'Policies');
  await page.getByRole('navigation', { name: 'Policies' }).getByRole('button', { name: /^Finance/ }).click();
  const inherit = page.getByLabel(/Use Everyone.s setting/).first(); // mode is overridden in the example
  await expect(inherit).not.toBeChecked();
  await inherit.check();
  await expect(page.getByText(/Inherited from Everyone/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(inherit).not.toBeChecked();
});

test('policies: add an override for a department', async ({ page }) => {
  await open(page, '/policies', 'Policies');
  await page.getByRole('button', { name: '+ Add override' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add an override' });
  await dialog.getByRole('combobox', { name: /Department/ }).selectOption('Legal');
  await dialog.getByRole('button', { name: 'Create override' }).click();
  await expect(page.getByText('Override for Legal created')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Legal' })).toBeVisible();
});

test('AI tools: sanction a tool', async ({ page }) => {
  await open(page, '/ai-tools', 'AI tools');
  const toggle = page.getByRole('switch', { name: 'ChatGPT is sanctioned' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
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
  await page.getByLabel('Search').fill(name);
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
  // Poll, don't read once: under load the old table, or a refresh of the new one, can be on screen.
  await expect
    .poll(async () => {
      const accounts = await page.locator('tbody tr td:nth-child(6)').allInnerTexts();
      return accounts.length > 0 && accounts.every((a) => a.includes('Personal'));
    })
    .toBe(true);
});

test('policies: add an MCP server to the allow list and save', async ({ page }) => {
  await open(page, '/policies', 'Policies');
  await page.getByLabel('Add an MCP server').fill('Linear');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove linear' })).toBeVisible();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText(/Saved as version/)).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'What actually applies' }).getByText('linear')).toBeVisible();
});

test('employees: open one and see devices and policy', async ({ page }) => {
  await open(page, '/employees', 'Employees');
  const first = page.locator('tbody a').first();
  const name = (await first.textContent())!.trim();
  await first.click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Devices/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Policy in effect' })).toBeVisible();
  await page.getByRole('link', { name: '← All employees' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Employees' })).toBeVisible();
});

test('analytics: the "which teams" card links to the matching logs', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'covered on desktop');
  await open(page, '/analytics', 'Analytics');
  await page.getByRole('link', { name: 'See the events →' }).click();
  await expect(page).toHaveURL(/event_type=dlp_match/);
  await expect(page).toHaveURL(/sanctioned=false/);
});
