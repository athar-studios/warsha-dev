import { defineConfig } from '@playwright/test';
// Dedicated ports avoid disturbing the owner’s proof/dev server on 5173.
export default defineConfig({
  testDir: 'apps/desktop/e2e/v3',
  testMatch: 'round14.spec.ts',
  timeout: 30000,
  use: {
    baseURL: 'http://localhost:5193',
    headless: true,
    launchOptions: { executablePath: process.env.WARSHA_TEST_CHROMIUM },
  },
  projects: [{ name: 'desktop' }],
  webServer: {
    command: 'pnpm --filter warsha-desktop dev --port 5193',
    url: 'http://localhost:5193',
    reuseExistingServer: false,
    timeout: 120000,
  },
});
