import { defineConfig } from '@playwright/test';

/**
 * R3-06 (5A–5D): Deterministic Playwright browser regression suite for Release A.
 * Uses vite preview against the built dist/ bundle (no dev-server HMR flakiness)
 * and zero fixed sleeps — waits strictly on network requests and visible DOM state.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: {
    timeout: 8_000,
  },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  webServer: {
    command: 'node ./node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173/admin.html',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
