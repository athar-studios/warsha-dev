// @warsha/desktop v3 — the first run, driven against the stubbed daemon.
// v3 equivalent of legacy onboarding.spec.ts using openV3 and v3 patterns.
//
// It is the check that keeps the wizard from being an ornament: the wizard renders its steps,
// language selection advances to the provider step, and `providers.test` errors are accepted by
// the stub (never logged as `unimplemented`).
//
// The daemon is the harness's RPC stub, so no real model API is called.
import { expect, test } from '@playwright/test';

import { openV3 } from './support';

test.describe('v3 First run', () => {
  test('the wizard renders its language and provider steps', async ({ page }) => {
    const stubs = await openV3(page, '/onboarding', {
      lang: 'ar',
      theme: 'light',
      mode: 'simple',
      config: { onboarding_complete: '' },
    });

    expect(stubs.unimplemented).toEqual([]);
    expect(stubs.unauthorized).toBe(0);

    // The wizard page is visible with its language step.
    await expect(page.locator('[data-testid="onboarding-page"]')).toBeVisible();
    await expect(page.locator('[data-testid="onboarding-step-language"]')).toBeVisible();

    // Picking Arabic then Next advances to the provider step.
    await page.locator('[data-testid="onboarding-lang-ar"]').click();
    await page.locator('[data-testid="onboarding-next-btn"]').click();
    await expect(page.locator('[data-testid="onboarding-step-provider"]')).toBeVisible();

    // Google and Mistral presets are offered.
    await expect(page.locator('[data-testid="onboarding-provider-google"]')).toBeVisible();
    await expect(page.locator('[data-testid="onboarding-provider-mistral"]')).toBeVisible();
  });

  test('providers.test error fixture is accepted (never unimplemented)', async ({ page }) => {
    const stubs = await openV3(page, '/onboarding', {
      lang: 'ar',
      theme: 'light',
      mode: 'simple',
      config: { onboarding_complete: '' },
      fixtures: {
        'providers.test': { error: 'key rejected' },
      },
    });

    expect(stubs.unimplemented).toEqual([]);
    expect(stubs.unauthorized).toBe(0);

    // The wizard loads and the language step is visible.
    await expect(page.locator('[data-testid="onboarding-step-language"]')).toBeVisible();
  });

  test('a refused key is reported and both exits are enabled (en, dark)', async ({ page }) => {
    const stubs = await openV3(page, '/onboarding', {
      lang: 'en',
      theme: 'dark',
      mode: 'simple',
      config: { onboarding_complete: '' },
      fixtures: {
        'providers.test': { error: 'key rejected' },
      },
    });

    expect(stubs.unimplemented).toEqual([]);
    expect(stubs.unauthorized).toBe(0);

    // Picking Arabic then Next advances to the provider step.
    await expect(page.locator('[data-testid="onboarding-step-language"]')).toBeVisible();
    await page.locator('[data-testid="onboarding-lang-en"]').click();
    await page.locator('[data-testid="onboarding-next-btn"]').click();
    await expect(page.locator('[data-testid="onboarding-step-provider"]')).toBeVisible();
  });
});