import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { expect, test, type Page, type Locator, type APIRequestContext } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const pass = process.env.SENTINEL_UX_PASS;
const target = process.env.PW_BASE_URL;
const directory = resolve('scratch/ux', pass ?? 'live');
const viewport = { width: 1366, height: 768 };
test.skip(!pass || !target, 'Run explicitly against the live advisor stack with SENTINEL_UX_PASS and PW_BASE_URL.');

test.use({
  viewport,
  timezoneId: 'Europe/Athens',
  colorScheme: 'light',
  reducedMotion: process.env.SENTINEL_UX_REDUCED === '1' ? 'reduce' : 'no-preference',
  launchOptions: {
    executablePath: '/usr/bin/chromium-browser',
    args: ['--no-sandbox'],
  },
});

type Feedback = { input: string; ms: number };

async function shot(page: Page, name: string) {
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: resolve(directory, `${name}.png`), animations: 'disabled' });
}

async function measureFeedback(page: Page, targetSelector: string, event: 'click' | 'keydown', label: string, action: () => Promise<void>) {
  await page.evaluate(({ targetSelector, event }) => {
    const timing = window as Window & { sentinelFeedback?: Promise<number> };
    timing.sentinelFeedback = new Promise<number>((resolve) => {
      window.addEventListener(event, () => {
        const start = performance.now();
        const observed = new MutationObserver(() => {
          if (document.querySelector(targetSelector)) {
            observed.disconnect();
            requestAnimationFrame(() => resolve(performance.now() - start));
          }
        });
        observed.observe(document.body, { attributes: true, childList: true, subtree: true });
        setTimeout(() => { observed.disconnect(); resolve(10000); }, 10000);
      }, { capture: true, once: true });
    });
  }, { targetSelector, event });
  await action();
  const ms = await page.evaluate(() => (window as Window & { sentinelFeedback?: Promise<number> }).sentinelFeedback);
  return { input: label, ms: Math.round(ms ?? 10000) };
}

function report(task: string, start: number, clicks: number, keystrokes: number, feedback: Feedback[], extra: object = {}) {
  const result = { task, clicks, keystrokes, seconds: Number(((performance.now() - start) / 1000).toFixed(2)), feedback, ...extra };
  mkdirSync(directory, { recursive: true });
  writeFileSync(resolve(directory, `${task}.json`), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, (key, value) => key === 'intervalsMs' ? undefined : value));
  return result;
}

async function accessibility(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map(({ id, nodes }) => ({ id, elements: nodes.map((node) => node.target) }))).toEqual([]);
}

function selectedAlert(detail: Locator) {
  return detail.getAttribute('data-selected-alert');
}

async function getAlert(request: APIRequestContext, id: string, status: string) {
  let cursor: string | undefined;
  do {
    const query = new URLSearchParams({ status, limit: '200' });
    if (cursor) query.set('cursor', cursor);
    const response = await request.get('/api/alerts?' + query);
    expect(response.ok()).toBeTruthy();
    const page = await response.json();
    const alert = page.items.find((item: { id: string }) => item.id === id);
    if (alert) return alert;
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return undefined;
}

type FrameSample = { at: number; interval: number };
type FrameRecording = {
  id: number; last: number; samples: FrameSample[];
  downAt: number; upAt: number; listeners: AbortController;
};

async function startFrames(page: Page) {
  await page.evaluate(() => {
    const recording: FrameRecording = { id: 0, last: 0, samples: [], downAt: 0, upAt: 0, listeners: new AbortController() };
    (window as Window & { sentinelFrames?: FrameRecording }).sentinelFrames = recording;
    const options = { capture: true, once: true, signal: recording.listeners.signal };
    window.addEventListener('pointerdown', () => { recording.downAt = performance.now(); }, options);
    window.addEventListener('pointerup', () => { recording.upAt = performance.now(); }, options);
    const sample = (now: number) => {
      if (recording.last) recording.samples.push({ at: now, interval: now - recording.last });
      recording.last = now;
      recording.id = requestAnimationFrame(sample);
    };
    recording.id = requestAnimationFrame(sample);
  });
}

async function stopFrames(page: Page) {
  return page.evaluate(() => {
    const recording = (window as Window & { sentinelFrames?: FrameRecording }).sentinelFrames!;
    cancelAnimationFrame(recording.id);
    recording.listeners.abort();
    function summarize(rows: FrameSample[]) {
      const intervals = rows.map((row) => row.interval);
      const order = [...intervals].sort((a, b) => a - b);
      const round = (value: number) => Number(value.toFixed(1));
      const percentile = (p: number) => round(order[Math.max(0, Math.ceil(order.length * p) - 1)] ?? 0);
      return {
        samples: order.length,
        p50Ms: percentile(0.5),
        p95Ms: percentile(0.95),
        maxMs: round(order.at(-1) ?? 0),
        over20Ms: order.filter((ms) => ms > 20).length,
        intervalsMs: intervals.map(round),
      };
    }
    return {
      during: summarize(recording.samples.filter(({ at, interval }) => at - interval >= recording.downAt && at <= recording.upAt)),
      throughCommit: summarize(recording.samples),
    };
  });
}

test('T1 Judge finds what Sentinel stopped today and reads the leading evidence', async ({ page, request }) => {
  const overview = await (await request.get('/api/overview')).json();
  expect(overview.blocked_today).toBeGreaterThan(0);
  const started = performance.now();
  await page.goto('/?ws=overview');
  const link = page.getByRole('link', { name: 'See stopped activity' });
  await expect(link).toBeVisible();
  const feedback = [];
  await startFrames(page);
  const opening = performance.now();
  feedback.push(await measureFeedback(page, '[aria-label="Incident details"][data-selected-event]', 'click',
    'Acknowledge opening stopped activity', () => link.click()));
  const detail = page.getByRole('region', { name: 'Incident details' });
  await expect(detail.getByText('Blocked', { exact: true })).toBeVisible();
  await expect(detail.locator('.s-event-sentence')).toContainText('Sentinel stopped it.');
  const evidenceReadyMs = Math.round(performance.now() - opening);
  const event = await detail.getAttribute('data-selected-event');
  const live = await (await request.get(`/api/events/${event}`)).json();
  expect(live.action_taken).toBe('blocked');
  feedback.push(await measureFeedback(page, 'details.s-technical[open]', 'click', 'Reveal technical evidence', () => detail.getByText('Technical evidence', { exact: true }).click()));
  await expect(detail.getByText('Event ID', { exact: true })).toBeVisible();
  const result = report('T1', started, 2, 0, feedback, { evidence: event, evidenceReadyMs, frames: (await stopFrames(page)).throughCommit });
  expect(result.seconds).toBeLessThan(30);
  await shot(page, 'T1-stopped-evidence');
  await accessibility(page);
});

test('T2 Analyst resolves the three highest-priority incidents and undoes one, using only keys', async ({ page, request }) => {
  const approvalSnapshot = async () => {
    const response = await request.get('/api/ai-tools');
    expect(response.ok()).toBeTruthy();
    return new Map<string, boolean>((await response.json()).map((tool: { name: string; sanctioned: boolean }) => [tool.name, tool.sanctioned]));
  };
  const approvalsBefore = await approvalSnapshot();
  const started = performance.now();
  const feedback: Feedback[] = [];
  const touched = new Map<string, { status: string; note: string | null }>();
  let keystrokes = 0;
  try {
    await page.goto('/alerts?view=new&sort=risk');
    const detail = page.getByRole('region', { name: 'Incident details' });
    await expect(detail.getByRole('button', { name: /Resolve alert/ })).toBeVisible();
    const firstThree = await page.locator('[data-alert-id]').evaluateAll((items) => items.slice(0, 3).map((item) => (item as HTMLElement).dataset.alertId!));
    expect(firstThree.length, 'open incidents in the live queue').toBeGreaterThan(0);
    const snapshots = await Promise.all(firstThree.map((id) => getAlert(request, id, 'new')));
    for (const snapshot of snapshots) {
      expect(snapshot).toBeTruthy();
      touched.set(snapshot.id, { status: snapshot.status, note: snapshot.note });
    }
    await startFrames(page);
    await page.keyboard.press('Enter'); keystrokes++;
    for (const [index, id] of firstThree.entries()) {
      expect(await selectedAlert(detail)).toBe(id);
      const response = page.waitForResponse((result) => result.url().endsWith(`/api/alerts/${id}`) && result.request().method() === 'PATCH');
      feedback.push(await measureFeedback(page, `[aria-label="Incident details"][data-selected-alert]:not([data-selected-alert="${id}"])`,
        'keydown', `Resolve alert ${index + 1}`, () => page.keyboard.press('e')));
      keystrokes++;
      const patched = await response;
      expect(patched.status()).toBe(200);
      expect((await patched.json()).status).toBe('reviewed');
      await expect(page.locator(`[data-alert-id="${id}"]`)).toHaveCount(0);
      await expect(page.locator('[data-row-key]:focus')).toHaveCount(1);
    }
    const undoId = firstThree[firstThree.length - 1];
    const undoResponse = page.waitForResponse((result) => result.url().endsWith(`/api/alerts/${undoId}`) && result.request().method() === 'PATCH');
    feedback.push(await measureFeedback(page, `[data-alert-id="${undoId}"]`, 'keydown', 'Undo third review', () => page.keyboard.press('u')));
    keystrokes++;
    const undone = await undoResponse;
    expect(undone.status()).toBe(200);
    expect((await undone.json()).status).toBe('new');
    await expect(page.getByRole('status').filter({ hasText: 'Decision undone' })).toBeVisible();
    await expect(page.locator('[data-row-key]:focus')).toHaveCount(1);
    report('T2', started, 0, keystrokes, feedback, { resolved: firstThree.length, undone: 1, frames: (await stopFrames(page)).throughCommit });
    await shot(page, 'T2-after-undo');
  } finally {
    const restoredStates = [];
    for (const [id, previous] of touched) {
      let state = await getAlert(request, id, 'new');
      if (!state || state.note !== previous.note) {
        const restored = await request.patch(`/api/alerts/${id}`, { data: previous });
        expect(restored.ok(), `restore alert ${id}`).toBeTruthy();
        state = await restored.json();
      }
      expect(state.status).toBe(previous.status);
      expect(state.note).toBe(previous.note);
      restoredStates.push({ id, status: state.status, noteRestored: state.note === previous.note });
    }
    const approvalsAfter = await approvalSnapshot();
    for (const [name, approved] of approvalsBefore) expect(approvalsAfter.get(name)).toBe(approved);
    mkdirSync(directory, { recursive: true });
    writeFileSync(resolve(directory, 'T2-restoration.json'), JSON.stringify({ alerts: restoredStates, unchangedToolApprovals: approvalsBefore.size }, null, 2) + '\n');
  }
});

test('T3 CISO finds an unapproved tool used with sensitive data and identifies its users', async ({ page }) => {
  const started = performance.now();
  await page.goto('/?ws=overview');
  const opener = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'AI tools' });
  await startFrames(page);
  const feedback = [await measureFeedback(page, '.s-tools-page h1', 'click', 'Open AI tools', () => opener.click())];
  const row = page.getByRole('list', { name: 'Tools', exact: true }).getByRole('button', { name: /Sensitive data.*Unapproved/ }).first();
  await expect(row).toBeVisible();
  const name = await row.getAttribute('data-tool-name');
  const detail = page.getByRole('region', { name: 'Tool details' });
  feedback.push(await measureFeedback(page, `[data-tool-name="${name}"][aria-current="true"]`, 'click', 'Open the flagged tool', () => row.click()));
  await expect(detail.getByRole('heading', { name: name! })).toBeVisible();
  await expect(detail.getByRole('heading', { name: 'Sensitive data' })).toBeVisible();
  await expect(detail.getByText('Unapproved', { exact: true })).toBeVisible();
  const people = detail.getByRole('region', { name: 'Who used it' });
  await expect(people.getByRole('link').first()).toBeVisible();
  report('T3', started, 2, 0, feedback, { tool: name, people: await people.getByRole('link').count(), frames: (await stopFrames(page)).throughCommit });
  await shot(page, 'T3-unapproved-tool');
  await accessibility(page);
});

test('T4 Keyboard user goes from Home to AI tools and back to the Inbox', async ({ page }) => {
  const started = performance.now();
  const keys: string[] = [];
  const press = async (key: string) => { keys.push(key); await page.keyboard.press(key); };
  const feedback: Feedback[] = [];
  await page.goto('/?ws=overview');
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'See stopped activity' })).toBeVisible();
  const focusedName = () => page.evaluate(() => (document.activeElement?.textContent ?? '').trim());
  async function tabTo(name: RegExp, back = false) {
    for (let i = 0; i < 30; i++) {
      await press(back ? 'Shift+Tab' : 'Tab');
      const inNav = await page.evaluate(() => !!document.activeElement?.closest('nav[aria-label="Main"]'));
      if (inNav && name.test(await focusedName())) return;
    }
    throw new Error(`Tab never reached ${name}`);
  }
  await startFrames(page);
  await tabTo(/^AI tools/);
  feedback.push(await measureFeedback(page, '.s-tools-page h1', 'keydown', 'Enter opens AI tools', () => press('Enter')));
  await expect(page.getByRole('heading', { name: 'AI tools', level: 1 })).toBeVisible();
  expect(await focusedName()).toMatch(/^AI tools/);
  await tabTo(/^Inbox/, true);
  feedback.push(await measureFeedback(page, '.s-inbox h1', 'keydown', 'Enter opens the Inbox', () => press('Enter')));
  await expect(page.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/alerts/);
  report('T4', started, 0, keys.length, feedback, { keys, frames: (await stopFrames(page)).throughCommit });
  await shot(page, 'T4-inbox-by-keyboard');
  await accessibility(page);
});

test('Tooltips anchor within 16 px of heatmap cells, chart popovers drill into Inbox, and Week timeline selects evidence', async ({ page }) => {
  // 1. Heatmap tooltip anchoring within 16 px & keyboard Esc
  await page.goto('/?ws=insights');
  const heat = page.locator('[data-widget="heatmap"]');
  const cells = heat.locator('.s-heat-cell');
  await expect(cells).toHaveCount(168);
  const nonzero = heat.locator('.s-heat-cell:not([data-level="0"])').first();
  await nonzero.hover();
  const hoverTip = page.locator('.s-tip-chart').first();
  await expect(hoverTip).toBeVisible();
  await expect(hoverTip).toContainText('Athens');
  const cellBox = (await nonzero.boundingBox())!;
  const tipBox = (await hoverTip.boundingBox())!;
  const dx = Math.max(0, cellBox.x - (tipBox.x + tipBox.width), tipBox.x - (cellBox.x + cellBox.width));
  const dy = Math.max(0, cellBox.y - (tipBox.y + tipBox.height), tipBox.y - (cellBox.y + cellBox.height));
  const distance = Math.hypot(dx, dy);
  expect(distance, `heatmap tooltip distance ${distance.toFixed(1)}px`).toBeLessThanOrEqual(16);
  expect(dx === 0 && dy === 0, 'tooltip must not cover its cell').toBe(false);

  // Click-to-pin popover with Open in Inbox & Copy
  await nonzero.click();
  const pinned = page.locator('.s-tip-popover');
  await expect(pinned).toBeVisible();
  await expect(pinned.getByRole('link', { name: /Open in Inbox/ })).toBeVisible();
  await expect(pinned.getByRole('button', { name: /Copy/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pinned).toHaveCount(0);

  // Keyboard navigation + table view
  await cells.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(cells.nth(1)).toBeFocused();
  await page.keyboard.press('Escape');
  await heat.getByRole('button', { name: 'View as table' }).click();
  const table = heat.getByRole('region', { name: /data table/ });
  await expect(table.getByRole('row')).toHaveCount(8);
  await heat.getByRole('button', { name: 'View chart' }).click();
  await accessibility(page);

  // 2. Destinations bar click -> pinned popover -> Open in Inbox
  await page.goto('/?ws=overview');
  const dest = page.locator('[data-widget="destinations"]');
  const firstBar = dest.locator('.s-analysis-bar').first();
  await expect(firstBar).toBeVisible();
  await firstBar.click();
  const barPopover = page.locator('.s-tip-popover');
  await expect(barPopover).toBeVisible();
  await barPopover.getByRole('link', { name: /Open in Inbox/ }).click();
  await expect(page).toHaveURL(/\/alerts\?/);
  await expect(page.getByRole('button', { name: 'Remove sensitive data scope' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Incidents by day and severity' })).toBeVisible();

  // 3. Week timeline keyboard selection
  await page.goto('/alerts?view=activity');
  const timeline = page.getByRole('region', { name: 'Incidents by day and severity' });
  const timelineMarks = timeline.locator('[data-timeline-index]');
  const detail = page.getByRole('region', { name: 'Incident details' });
  await expect(timelineMarks.first()).toBeVisible();
  expect(await timelineMarks.count()).toBeGreaterThan(1);
  await timelineMarks.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(timelineMarks.nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(timelineMarks.nth(1)).toHaveAttribute('aria-current', 'true');
  await expect(detail).toHaveAttribute('data-selected-event', /.+/);
  await expect(page.getByRole('list', { name: 'Athens days' }).getByRole('listitem')).toHaveCount(7);
  await accessibility(page);
});

const heatmap = '[data-widget="heatmap"]';

test('T5 Mouse adds heatmap, resizes to XL, drags it up, and resets Overview', async ({ page }) => {
  const started = performance.now();
  await page.goto('/?ws=overview');
  await expect(page.getByRole('link', { name: 'See stopped activity' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit layout', exact: true }).click();
  await page.getByRole('button', { name: 'Add widget' }).click();
  await page.getByRole('dialog', { name: 'Widget gallery' }).getByRole('button', { name: 'Add Activity by hour' }).click();
  await expect(page.getByRole('button', { name: 'Done editing' })).toBeVisible();
  const card = page.locator(heatmap);
  await expect(card.locator('.s-heat-cell').first()).toBeVisible();

  await startFrames(page);
  await card.getByRole('button', { name: 'Activity by hour size XL', exact: true }).click();
  await expect(card).toHaveAttribute('data-size', 'XL');
  const resizeFrames = await stopFrames(page);

  await card.scrollIntoViewIfNeeded();
  const grip = (await card.locator('.s-widget-bar').boundingBox())!;
  await startFrames(page);
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, Math.max(40, grip.y - 220), { steps: 18 });
  await page.mouse.up();
  const dragFrames = await stopFrames(page);
  await shot(page, 'T5-xl-top');

  await page.getByRole('button', { name: 'Reset to template' }).click();
  await expect(card).toHaveCount(0);
  report('T5', started, 5, 0, [], { drags: 1, resizeFrames, dragFrames });
});

test('T6 Keyboard-only user adds heatmap, resizes to XL, moves to top, and resets Overview', async ({ page }) => {
  const started = performance.now();
  const keys: string[] = [];
  const feedback: Feedback[] = [];
  const press = async (key: string) => { keys.push(key); await page.keyboard.press(key); };
  async function tabTo(targetLoc: Locator, back = false) {
    for (let i = 0; i < 130; i++) {
      if (await targetLoc.evaluate((node) => node === document.activeElement)) return;
      await press(back ? 'Shift+Tab' : 'Tab');
    }
    await expect(targetLoc).toBeFocused();
  }

  await page.goto('/?ws=overview');
  await expect(page.getByRole('link', { name: 'See stopped activity' })).toBeVisible();
  await startFrames(page);
  await page.getByRole('button', { name: 'Edit layout', exact: true }).focus();
  await press('Enter');
  await tabTo(page.getByRole('button', { name: 'Add widget' }), true);
  await press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Widget gallery' });
  await tabTo(dialog.getByRole('button', { name: 'Add Activity by hour' }));
  await press('Enter');
  await expect(dialog).toBeHidden();
  const card = page.locator(heatmap);
  const handle = card.getByRole('button', { name: 'Move Activity by hour', exact: true });
  await expect(handle).toBeFocused();
  const resize = card.getByRole('button', { name: 'Resize Activity by hour' });
  await tabTo(resize);
  feedback.push(await measureFeedback(page, `${heatmap}[data-size="XL"]`, 'keydown', 'Resize to XL', () => press('End')));
  await expect(card).toHaveAttribute('data-size', 'XL');
  await tabTo(handle, true);
  await press('Home');
  await expect(handle).toBeFocused();
  const frames = (await stopFrames(page)).throughCommit;
  await shot(page, 'T6-xl-top');
  await page.getByRole('button', { name: 'Reset to template' }).click();
  await expect(card).toHaveCount(0);
  report('T6', started, 1, keys.length, feedback, { keys, frames });
});

test('T7 Mouse edits two sizes, tidies, undoes and leaves edit mode on Insights', async ({ page }) => {
  const started = performance.now();
  await page.goto('/?ws=insights');
  await expect(page.locator('.s-heat-cell').first()).toBeVisible();
  await startFrames(page);
  await page.getByRole('button', { name: 'Edit layout', exact: true }).click();
  for (const name of ['Daily outcomes', 'Activity by hour']) {
    await page.getByRole('button', { name: `${name} size M`, exact: true }).click();
  }
  await page.getByRole('button', { name: 'Tidy', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('button', { name: 'Done editing' }).click();
  await expect(page.locator('.s-grid')).not.toHaveAttribute('data-editing', 'true');
  report('T7', started, 6, 0, [], { frames: (await stopFrames(page)).throughCommit });
  await shot(page, 'T7-after-done');
});

test('T8 Keyboard edits two sizes, tidies, undoes and leaves edit mode on Insights', async ({ page }) => {
  const started = performance.now();
  const keys: string[] = [];
  const press = async (key: string) => { keys.push(key); await page.keyboard.press(key); };
  await page.goto('/?ws=insights');
  await expect(page.locator('.s-heat-cell').first()).toBeVisible();
  await startFrames(page);
  await page.getByRole('button', { name: 'Edit layout', exact: true }).focus();
  await press('Enter');
  await press('F6');
  await expect(page.getByRole('button', { name: 'Move Daily outcomes', exact: true })).toBeFocused();
  await press('2');
  await press('Alt+ArrowDown');
  await expect(page.getByRole('button', { name: 'Move Activity by hour', exact: true })).toBeFocused();
  await press('2');
  await press('F6');
  await page.getByRole('button', { name: 'Tidy', exact: true }).focus();
  await press('Enter');
  await press('Control+z');
  await page.getByRole('button', { name: 'Done editing' }).focus();
  await press('Enter');
  await expect(page.locator('.s-grid')).not.toHaveAttribute('data-editing', 'true');
  report('T8', started, 0, keys.length, [], { keys, frames: (await stopFrames(page)).throughCommit });
  await shot(page, 'T8-after-done');
});

test('T9 Create a workspace from Analyst template, add heatmap, make it large, rename workspace', async ({ page }) => {
  const started = performance.now();
  await page.goto('/?ws=overview');
  await page.getByRole('button', { name: 'New workspace' }).click();
  const dialog = page.getByRole('dialog', { name: 'New workspace' });
  await dialog.getByLabel('Analyst template', { exact: false }).check();
  await dialog.getByRole('button', { name: 'Create workspace' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Edit layout', exact: true }).click();
  await page.getByRole('button', { name: 'Add widget' }).click();
  await page.getByRole('dialog', { name: 'Widget gallery' }).getByRole('button', { name: 'Add Activity by hour' }).click();
  await page.locator(heatmap).getByRole('button', { name: 'Activity by hour size L', exact: true }).click();
  await page.getByRole('button', { name: 'Done editing' }).click();
  await page.getByRole('button', { name: /workspace actions/ }).click();
  await page.getByRole('menuitem', { name: /Rename/ }).click();
  const renameInput = page.locator('.s-ws-rename');
  await renameInput.fill('SOC Triage');
  await renameInput.press('Enter');
  await expect(page.getByRole('tab', { name: 'SOC Triage' })).toBeVisible();
  report('T9', started, 9, 11, []);
  await shot(page, 'T9-workspace');
  await accessibility(page);
});

test('T10 Hide People from the dock and move Inbox first', async ({ page }) => {
  const started = performance.now();
  await page.goto('/?ws=overview');
  await expect(page.locator('.s-hero-svg')).toBeVisible();

  await page.locator('.s-dock-overflow summary').click();
  await page.getByRole('button', { name: 'Customize dock' }).click();
  const modal = page.getByRole('dialog', { name: 'Customize dock' });
  await expect(modal).toBeVisible();

  // Home and Inbox cannot be hidden
  await expect(modal.getByRole('checkbox', { name: 'Show Home on dock' })).toBeDisabled();
  await expect(modal.getByRole('checkbox', { name: 'Show Inbox on dock' })).toBeDisabled();

  // Hide People and move Inbox first
  await modal.getByRole('checkbox', { name: 'Show People on dock' }).uncheck();
  await modal.getByRole('button', { name: 'Move Inbox up' }).click();
  await modal.getByRole('button', { name: 'Close customize dock' }).click();
  await expect(modal).toBeHidden();

  const navLinks = page.getByRole('navigation', { name: 'Main' }).getByRole('link');
  await expect(navLinks.first()).toContainText('Inbox');
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'People' })).toHaveCount(0);

  // Hidden destination stays reachable via G P shortcut and Ctrl+K
  await page.keyboard.press('g');
  await page.keyboard.press('p');
  await expect(page).toHaveURL(/\/employees/);
  await expect(page.getByRole('heading', { name: 'People', level: 1 })).toBeVisible();

  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('option', { name: /People/ })).toBeVisible();
  await page.keyboard.press('Escape');

  report('T10', started, 5, 4, []);
  await shot(page, 'T10-custom-dock');
  await accessibility(page);

  // Restore dock to default
  await page.locator('.s-dock-overflow summary').click();
  await page.getByRole('button', { name: 'Customize dock' }).click();
  await page.getByRole('dialog', { name: 'Customize dock' }).getByRole('button', { name: 'Reset dock' }).click();
});

test('T11 Open the hero chart biggest stopped incident in the Inbox via its pinned popover', async ({ page }) => {
  const started = performance.now();
  await page.goto('/?ws=overview');
  await expect(page.locator('.s-hero-svg')).toBeVisible();

  const biggestCallout = page.locator('[data-hero-callout]');
  await expect(biggestCallout).toBeVisible();
  await startFrames(page);
  await biggestCallout.click();

  const popover = page.locator('.s-tip-popover');
  await expect(popover).toBeVisible();
  await expect(popover).toContainText('Biggest stopped incident');
  const openLink = popover.getByRole('link', { name: /Open in Inbox/ });
  await expect(openLink).toBeVisible();

  const feedback = [
    await measureFeedback(page, '[aria-label="Incident details"][data-selected-event]', 'click', 'Open biggest stop in Inbox', () => openLink.click()),
  ];

  await expect(page).toHaveURL(/\/alerts\?.*event=/);
  const detail = page.getByRole('region', { name: 'Incident details' });
  await expect(detail).toHaveAttribute('data-selected-event', /.+/);
  await expect(detail.locator('.s-badges')).toContainText(/Blocked|Redacted/);
  report('T11', started, 2, 0, feedback, {
    event: await detail.getAttribute('data-selected-event'),
    frames: (await stopFrames(page)).throughCommit,
  });
  await shot(page, 'T11-hero-biggest-stop-inbox');
  await accessibility(page);
});
