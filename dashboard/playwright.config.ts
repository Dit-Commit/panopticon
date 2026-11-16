import { defineConfig } from '@playwright/test';

/**
 * Browser tests (e2e/). Two targets:
 *
 *   npm run test:e2e                        mocks: starts `vite` on :5179 with MSW, runs everything
 *   PW_BASE_URL=http://localhost:3000 \
 *     npm run test:e2e                      a running stack (docker compose): read-only tests only
 *
 * PW_CHANNEL=msedge (or chrome) uses an installed browser instead of Playwright's Chromium.
 * SCREENSHOTS=1 saves a screenshot of every page to ../docs/screenshots/ for the README.
 */
const external = process.env.PW_BASE_URL;
const baseURL = external ?? 'http://localhost:5179';
const channel = process.env.PW_CHANNEL || undefined;

export default defineConfig({
  testDir: 'e2e',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : undefined,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL,
    channel,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    timezoneId: 'Europe/Athens',
    locale: 'en-GB',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1366, height: 860 } } },
    { name: 'phone', use: { viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true } },
  ],
  webServer: external
    ? undefined
    : {
        command: 'npm run dev -- --port 5179 --strictPort',
        url: baseURL,
        reuseExistingServer: true,
        timeout: 60_000,
      },
});
