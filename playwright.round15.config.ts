import { defineConfig } from '@playwright/test';
// Dedicated ports avoid disturbing the owner’s proof/dev server on 5173.
export default defineConfig({
  testDir: 'apps/desktop/e2e/v3',
  testMatch: 'round15.spec.ts',
  timeout: 30000,
  use: {
    baseURL: 'http://localhost:5194',
    headless: true,
    launchOptions: { executablePath: process.env.WARSHA_TEST_CHROMIUM },
  },
  projects: [{ name: 'desktop' }],
  webServer: {
    command: 'pnpm --filter warsha-desktop dev --port 5194',
    url: 'http://localhost:5194',
    reuseExistingServer: false,
    timeout: 120000,
  },
});
