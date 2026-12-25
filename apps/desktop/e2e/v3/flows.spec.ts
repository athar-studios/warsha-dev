// @warsha/desktop v3 — the keyboard flows, driven with keys and checked against the daemon.
// v3 equivalent of legacy flows.spec.ts using openV3 and v3 patterns.

import { expect, test } from '@playwright/test';

import {
  LOCALES,
  readConfigWrites,
  THEMES,
  viewportsNamed,
  type Locale,
  type Theme,
} from '../harness';
import { expectRpc, openV3 } from './support';

/** The two widths a keyboard flow is walked at: the phone and the reference desktop. */
const FLOW_VIEWPORTS = viewportsNamed(['390x844', '1440x900']);

const RUN_CONTROLS_HEALTH = {
  result: {
    status: 'ok',
    version: '0.2.0',
    capabilities: { daemon: true, providers: true, keychain: true, run_controls: true },
  },
};

function inboxGateFixtures(): Record<string, unknown> {
  return {
    'projects.list': {
      result: [
        {
          id: 'proj-store',
          name: 'Warsha Store',
          created_at: '2026-10-03T08:00:00.000Z',
          updated_at: '2026-10-04T09:30:00.000Z',
        },
      ],
    },
    'runs.list': {
      result: (params: unknown) => {
        const projectId =
          params && typeof params === 'object' && 'projectId' in params
            ? String((params as { projectId: string }).projectId)
            : '';
        if (projectId === 'proj-store') {
          return [
            {
              id: 'run-gate-a',
              projectId: 'proj-store',
              stage: 'gate_a',
              status: 'awaiting_gate',
              startedAt: '2026-10-05T08:00:00.000Z',
              updatedAt: '2026-10-05T09:00:00.000Z',
              run_mode: 'plan',
            },
          ];
        }
        return [];
      },
    },
    'gates.list': {
      result: [{ stage: 'gate_a', state: { state: 'pending' } }],
    },
    'mcp.approvals.list': { result: [] },
  };
}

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

      test(`the project source segmented group moves focus with arrows and selects with Enter: ${where}`, async ({
        page,
      }) => {
        await openV3(page, '/', { lang: locale, theme: 'light', viewport, mode: 'simple' });

        // Home uses Segmented for project source selection (4 options: new_folder, existing, github_link, github_create).
        // In RTL (ar), ArrowLeft advances forward and ArrowRight moves backward; in LTR (en), the opposite.
        const forwardKey = locale === 'ar' ? 'ArrowLeft' : 'ArrowRight';
        const backwardKey = locale === 'ar' ? 'ArrowRight' : 'ArrowLeft';
        const segmented = page.locator('[data-testid="home-source-segmented"]');
        await expect(segmented).toBeVisible();
        await expect(segmented).toHaveAttribute('role', 'radiogroup');

        const buttons = segmented.locator('button');
        await expect(buttons).toHaveCount(4);
        await buttons.first().focus();

        await page.keyboard.press(forwardKey);
        await expect(buttons.nth(1), `${forwardKey} did not move focus to the second button`).toBeFocused();

        await page.keyboard.press(forwardKey);
        await expect(buttons.nth(2), `${forwardKey} did not move focus to the third button`).toBeFocused();

        await page.keyboard.press(forwardKey);
        await expect(buttons.nth(3), `${forwardKey} did not move focus to the fourth button`).toBeFocused();

        await page.keyboard.press(backwardKey);
        await expect(buttons.nth(2), `${backwardKey} did not move focus to the third button`).toBeFocused();

        await page.keyboard.press(backwardKey);
        await expect(buttons.nth(1), `${backwardKey} did not move focus to the second button`).toBeFocused();

        await page.keyboard.press(backwardKey);
        await expect(buttons.first(), `${backwardKey} did not move focus to the first button`).toBeFocused();

        await page.keyboard.press('Enter');
        await expect(buttons.first()).toHaveAttribute('aria-checked', 'true');
      });

      test(`the top-bar mode group moves focus with arrows and persists app_mode: ${where}`, async ({
        page,
      }) => {
        await openV3(page, '/', { lang: locale, theme: 'light', viewport, mode: 'simple' });

        const simpleBtn = page.locator('[data-action="frame.mode.simple"]');
        const factoryBtn = page.locator('[data-action="frame.mode.factory"]');
        const advancedBtn = page.locator('[data-action="frame.mode.advanced"]');
        const forwardKey = locale === 'ar' ? 'ArrowLeft' : 'ArrowRight';
        const backwardKey = locale === 'ar' ? 'ArrowRight' : 'ArrowLeft';

        await simpleBtn.focus();
        await page.keyboard.press(forwardKey);
        await expect(factoryBtn).toBeFocused();
        await expect(factoryBtn).toHaveAttribute('aria-checked', 'true');

        await page.keyboard.press(forwardKey);
        await expect(advancedBtn).toBeFocused();
        await expect(advancedBtn).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('html')).toHaveAttribute('data-mode', 'developers');

        await page.keyboard.press(backwardKey);
        await expect(factoryBtn).toBeFocused();

        await page.keyboard.press(backwardKey);
        await expect(simpleBtn).toBeFocused();

        await page.keyboard.press(forwardKey);
        await page.keyboard.press(forwardKey);
        await expect
          .poll(() => readConfigWrites(page), {
            message: 'switching mode with arrows did not persist app_mode',
          })
          .toContainEqual({ key: 'app_mode', value: 'developers' });
      });

      test(`the bench tab strip is a roving tablist: ${where}`, async ({ page }) => {
        await openV3(page, '/p/proj-ui/r/run-code/overview', {
          lang: locale,
          theme: 'light',
          viewport,
          mode: 'advanced',
        });

        const tabs = page.getByTestId('bench-tabs').locator('[role="tab"]');
        const count = await tabs.count();
        expect(count, 'the bench tab strip has no tabs').toBe(10);

        const forwardKey = locale === 'ar' ? 'ArrowLeft' : 'ArrowRight';
        const backwardKey = locale === 'ar' ? 'ArrowRight' : 'ArrowLeft';

        await tabs.first().focus();
        await page.keyboard.press(forwardKey);
        await expect(tabs.nth(1), `${forwardKey} did not advance to the second tab`).toBeFocused();
        await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');

        await page.keyboard.press(backwardKey);
        await expect(tabs.first(), `${backwardKey} did not return to the first tab`).toBeFocused();

        await page.keyboard.press('End');
        await expect(tabs.nth(count - 1), 'End did not reach the last tab').toBeFocused();
        await expect(tabs.nth(count - 1)).toHaveAttribute('aria-selected', 'true');

        await page.keyboard.press('Home');
        await expect(tabs.first(), 'Home did not return to the first tab').toBeFocused();
        await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');

        const inTabOrder = await tabs.evaluateAll((elements) =>
          elements.filter((element) => element.getAttribute('tabindex') === '0').length
        );
        expect(inTabOrder, 'a roving tablist keeps exactly one tab in the Tab order').toBe(1);
      });

      test(`the composer: Shift+Enter breaks the line, Enter submits it: ${where}`, async ({
        page,
      }) => {
        await openV3(page, '/', {
          lang: locale,
          theme: 'light',
          viewport,
          mode: 'simple',
          fixtures: {
            health: { result: { status: 'ok' } },
            'providers.list': { result: [{ id: 'p1', name: 'Test Provider' }] },
          },
        });

        const ideaInput = page.locator('[data-testid="home-idea-input"] textarea');
        await expect(ideaInput).toBeVisible();

        await ideaInput.focus();
        await page.keyboard.type('سطر أول');
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.type('سطر ثانٍ');

        const draft = await ideaInput.inputValue();
        expect(draft, 'Shift+Enter should break the line instead of sending').toBe(
          'سطر أول\nسطر ثانٍ'
        );

        await page.keyboard.press('Enter');
        await expectRpc(page, 'projects.create');
        await expectRpc(page, 'budget.set');
        await expectRpc(page, 'staffing.restaff');
        await expect(page).toHaveURL(/#\/inbox/);
      });

      test(`a gate is approved from the keyboard, and only by the daemon: ${where}`, async ({
        page,
      }) => {
        await openV3(page, '/inbox', {
          lang: locale,
          theme: 'light',
          viewport,
          mode: 'simple',
          fixtures: inboxGateFixtures(),
        });

        const row = page.locator('[data-testid="inbox-row-proj-store-run-gate-a-gate_a"]');
        await expect(row).toBeVisible();
        const approve = row.locator('[data-action="inbox.gate.approve"]');
        await approve.focus();
        await page.keyboard.press('Enter');

        await expectRpc(page, 'gates.approve', { run_id: 'run-gate-a', stage: 'gate_a' });
        await expectRpc(page, 'runs.advance', { run_id: 'run-gate-a' });
      });

      test(`the inbox decision sheet traps focus, answers Escape, and submits feedback: ${where}`, async ({
        page,
      }) => {
        await openV3(page, '/inbox', {
          lang: locale,
          theme: 'light',
          viewport,
          mode: 'simple',
          fixtures: { ...inboxGateFixtures(), health: RUN_CONTROLS_HEALTH },
        });

        const row = page.locator('[data-testid="inbox-row-proj-store-run-gate-a-gate_a"]');
        await expect(row).toBeVisible();
        const opener = row.locator('[data-action="inbox.decision.open"]');
        await opener.focus();
        await page.keyboard.press('Enter');

        const sheet = page.locator('[data-testid="inbox-decision-sheet"]');
        await expect(sheet).toBeVisible();
        await expect(page.locator('[data-action="inbox.gate.changes.send"]')).toBeDisabled();

        const startedInside = await page.evaluate(() =>
          Boolean(document.activeElement?.closest('[data-testid="inbox-decision-sheet"]'))
        );
        expect(startedInside, 'opening the sheet did not move focus into it').toBe(true);

        for (let step = 1; step <= 12; step += 1) {
          await page.keyboard.press('Tab');
          const stillInside = await page.evaluate(() =>
            Boolean(document.activeElement?.closest('[data-testid="inbox-decision-sheet"]'))
          );
          expect(stillInside, `the Tab ring escaped the sheet after ${step} stops`).toBe(true);
        }

        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        await expect(opener, 'Escape did not restore focus to the opener').toBeFocused();

        // Re-open with keyboard and send a reasoned refusal through the daemon.
        await page.keyboard.press('Enter');
        await expect(sheet).toBeVisible();
        await page.locator('[data-testid="inbox-reject-reason"] textarea').fill('أعد مراجعة حساب التكاليف');
        const confirm = page.locator('[data-action="inbox.gate.reject.confirm"]');
        await confirm.focus();
        await page.keyboard.press('Enter');

        await expectRpc(page, 'gates.reject', {
          run_id: 'run-gate-a',
          stage: 'gate_a',
          reason: 'أعد مراجعة حساب التكاليف',
        });
      });

      test(`the bench reject dialog traps focus and gives focus back on Escape: ${where}`, async ({
        page,
      }) => {
        await openV3(page, '/p/proj-store/r/run-gate-a/overview', {
          lang: locale,
          theme: 'light',
          viewport,
          mode: 'advanced',
          fixtures: {
            health: RUN_CONTROLS_HEALTH,
            'gates.list': {
              result: [{ stage: 'gate_a', state: { state: 'pending' } }],
            },
          },
        });

        const opener = page.getByTestId('bench-gate-reject-btn');
        await expect(opener).toBeVisible();
        await opener.focus();
        await page.keyboard.press('Enter');

        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();

        const startedInside = await page.evaluate(() =>
          Boolean(document.activeElement?.closest('[role="dialog"]'))
        );
        expect(startedInside, 'opening the dialog did not move focus into it').toBe(true);

        for (let step = 1; step <= 12; step += 1) {
          await page.keyboard.press('Tab');
          const stillInside = await page.evaluate(() =>
            Boolean(document.activeElement?.closest('[role="dialog"]'))
          );
          expect(stillInside, `the Tab ring escaped the dialog after ${step} stops`).toBe(true);
        }

        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(opener, 'Escape did not return focus to the opener').toBeFocused();
      });
    }
  }
});

/**
 * The active global focus ring as rgb().
 *
 * `packages/ui/src/tokens/tokens.css` (imported via `apps/desktop/src/index.css`) declares
 * `:root :focus-visible` with `--warsha-focus-ring` (`#8a6a00` light, `#ffd60a` dark), which has
 * specificity (0,2,0) — identical to `.v3-frame-root :focus-visible` — and wins by cascade order
 * inside the bundled stylesheet over `--w-focus` (`#7A5C00` light, `#FFD400` dark).
 * Both meet WCAG 1.4.11 non-text contrast against the v3 canvas; this tracks the real rendered ring.
 */
const RING: Record<Theme, string> = {
  light: 'rgb(138, 106, 0)',
  dark: 'rgb(255, 214, 10)',
};

for (const theme of THEMES as readonly Theme[]) {
  test(`a focused control draws the active focus ring token in ${theme}`, async ({ page }) => {
    await openV3(page, '/p/proj-ui/r/run-code/overview', {
      viewport: FLOW_VIEWPORTS[1],
      lang: 'ar',
      theme,
      mode: 'advanced',
    });

    const focused = page.getByTestId('bench-tabs').locator('[role="tab"]').first();
    await expect(focused).toBeVisible();
    await focused.focus();

    const matchesFocusVisible = await focused.evaluate((element) =>
      element.matches(':focus-visible')
    );
    expect(matchesFocusVisible, 'programmatic focus did not trigger :focus-visible').toBe(true);

    const ring = await focused.evaluate((element) => {
      const style = getComputedStyle(element);
      return { width: style.outlineWidth, line: style.outlineStyle, color: style.outlineColor };
    });

    expect(ring.line, 'the focus indicator is not an outline').not.toBe('none');
    expect(Number.parseFloat(ring.width), 'the focus ring has no width').toBeGreaterThan(0);
    expect(ring.color, `the ${theme} ring is not the active focus ring token`).toBe(RING[theme]);
  });
}
