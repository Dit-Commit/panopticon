import { defineConfig } from 'vitest/config';

// Unit and contract tests, in Node. Browser tests are Playwright (e2e/, playwright.config.ts).
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    testTimeout: 15_000,
  },
});
