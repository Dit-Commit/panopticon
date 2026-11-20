import base from '../playwright.config';
import { defineConfig } from '@playwright/test';
export default defineConfig({
  ...base,
  testDir: '.',
  reporter: [['line']],
  webServer: { ...(base.webServer as object), command: 'npm run dev -- --config e2e/vite.local.config.ts --port 5179 --strictPort' } as never,
  use: { ...base.use, launchOptions: { executablePath: '/usr/bin/chromium-browser' } },
});
