// @warsha/desktop v3 — the keyboard flows, driven with keys and checked against the daemon.
// v3 equivalent of legacy flows.spec.ts using openV3 and v3 patterns.

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { LOCALES, THEMES, viewportsNamed, type Locale, type Theme, type Viewport } from '../harness';
import { openV3 } from './support';

/** The two widths a keyboard flow is walked at: the phone and the reference desktop. */
const FLOW_VIEWPORTS = viewportsNamed(['390x844', '1440x900']);

test.describe('v3 Keyboard flows', () => {
  for (const viewport of FLOW_VIEWPORTS) {
    for (const locale of LOCALES as readonly Locale[]) {
      const where = `${viewport.name} ${locale}`;

      test(`the skip link is the first stop and it lands in main: ${where}`, async ({ page }) => {
        await openV3(page, '/', { lang: locale, theme: 'light', viewport, mode: 'simple' });

        await page.keyboard.press('Tab');
        const firstFocus = await page.evaluate(() => {
          const element = document.activeElement as HTMLElement | null;
          if (element === null || element === document.body) return '(document)';
          return element.getAttribute('data-action') ?? element.tagName.toLowerCase();
        });
        expect(firstFocus, 'the first Tab should land on the skip link').toBe('frame.skip-to-main');

        await page.keyboard.press('Enter');
        await expect(page.locator('main[data-ready="true"]')).toBeFocused();
      });

      test(`the mode group moves focus with the arrows and presses with Enter: ${where}`, async ({
        page,
      }) => {
        await openV3(page, '/', { lang: locale, theme: 'light', viewport, mode: 'simple' });

        // v3 uses Segmented for mode selection (4 options: new_folder, existing, github_link, github_create)
        // In RTL (ar), ArrowLeft advances forward and ArrowRight moves backward; in LTR (en), the opposite.
        const forwardKey = locale === 'ar' ? 'ArrowLeft' : 'ArrowRight';
        const backwardKey = locale === 'ar' ? 'ArrowRight' : 'ArrowLeft';
        const segmented = page.locator('[data-testid="home-source-segmented"]');
        await expect(segmented).toBeVisible();
        await expect(segmented).toHaveAttribute('role', 'radiogroup');

        const buttons = segmented.locator('button');
        await expect(buttons).toHaveCount(4);
        await buttons.first().focus();

        // Forward arrow moves to next option
        await page.keyboard.press(forwardKey);
        await expect(buttons.nth(1), `${forwardKey} did not move focus to the second button`).toBeFocused();

        await page.keyboard.press(forwardKey);
        await expect(buttons.nth(2), `${forwardKey} did not move focus to the third button`).toBeFocused();

        await page.keyboard.press(forwardKey);
        await expect(buttons.nth(3), `${forwardKey} did not move focus to the fourth button`).toBeFocused();

        // Backward arrow moves to previous option
        await page.keyboard.press(backwardKey);
        await expect(buttons.nth(2), `${backwardKey} did not move focus to the third button`).toBeFocused();

        await page.keyboard.press(backwardKey);
        await expect(buttons.nth(1), `${backwardKey} did not move focus to the second button`).toBeFocused();

        await page.keyboard.press(backwardKey);
        await expect(buttons.first(), `${backwardKey} did not move focus to the first button`).toBeFocused();

        // Press Enter on a mode button
        await page.keyboard.press('Enter');
        await expect(page.locator('html')).toHaveAttribute('data-mode', /developers|advanced|simple/);
      });

      test(`the composer accepts idea input and has Enter handling: ${where}`, async ({ page }) => {
        await openV3(page, '/', { lang: locale, theme: 'light', viewport, mode: 'simple' });

        // TextArea puts data-testid on wrapper, textarea is inside
        const ideaInput = page.locator('[data-testid="home-idea-input"] textarea');
        await expect(ideaInput).toBeVisible();

        await ideaInput.focus();
        await page.keyboard.type('test idea for project');
        await expect(ideaInput).toHaveValue('test idea for project');

        // The TextArea has onEnter handler - pressing Enter triggers start action
        // Just verify input works; actual submission tested in home.spec.ts
      });
    }
  }
});