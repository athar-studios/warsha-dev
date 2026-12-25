import { expect, test } from '@playwright/test';

import { auditFocusWalk, describeAxe, describeFocus, focusIsClean, runAxe } from '../harness';

import {
  act,
  expectRpc,
  openV3,
  auditViewportFit,
  describeViewportFit,
  viewportFitIsClean,
} from './support';

const LOCALES = ['ar', 'en'] as const;
const THEMES = ['light', 'dark'] as const;
const VIEWPORTS = [
  { width: 1280, height: 800, name: '1280x800' },
  { width: 390, height: 844, name: '390x844' },
] as const;

// ---------------------------------------------------------------------------
// Journeys
// ---------------------------------------------------------------------------

test.describe('Home journeys', () => {
  test('home.start calls projects.create -> budget.set -> staffing.restaff in order and navigates to inbox', async ({
    page,
  }) => {
    await openV3(page, '/', {
      lang: 'ar',
      mode: 'simple',
      fixtures: {
        'health': { result: { status: 'ok' } },
        'providers.list': { result: [{ id: 'p1', name: 'Test Provider' }] },
      },
    });

    // Single primary path: only one composer on the page
    const textarea = page.locator('main textarea');
    await expect(textarea).toBeVisible();
    await textarea.fill('متجر أدوات ورشة للتصنيع\nتطبيق متكامل مع قاعدة بيانات وسير عمل');

    const startBtn = page.locator('[data-action="home.start"]');
    await expect(startBtn).toBeEnabled();
    await expect(startBtn).toHaveAttribute('data-variant', 'primary');

    await act(page, 'home.start');

    // Assert RPC sequence: projects.create -> budget.set -> staffing.restaff (runs.start
    // happens later at Inbox approval, not on home.start itself).
    const createCall = await expectRpc(page, 'projects.create');
    expect(createCall.method).toBe('projects.create');
    const budgetCall = await expectRpc(page, 'budget.set');
    expect(budgetCall.method).toBe('budget.set');
    const restaffCall = await expectRpc(page, 'staffing.restaff');
    expect(restaffCall.method).toBe('staffing.restaff');

    // The team card lands in the Inbox.
    await expect(page).toHaveURL(/#\/inbox/);
  });

  test('defaults sheet manages coordinator model routing and records budget preference', async ({
    page,
  }) => {
    await openV3(page, '/', { lang: 'en' });

    // Open defaults Sheet
    await act(page, 'home.defaults.open');
    const sheet = page.locator('[data-testid="home-defaults-sheet"]');
    await expect(sheet).toBeVisible();

    // Change budget and save
    const budgetInput = sheet.locator('input[type="number"]');
    await budgetInput.fill('40');
    await act(page, 'home.defaults.budget.save');

    // Budget is mirrored to localStorage (no Tauri shell in Playwright), not sent as an RPC.
    await expect
      .poll(() => page.evaluate(() => window.localStorage.getItem('warsha.default_budget_usd')), {
        message: 'default budget persisted to localStorage',
      })
      .toBe('40');

    // Navigate to models settings
    await act(page, 'home.defaults.models.open');
    await expect(page).toHaveURL(/#\/settings\/models/);
  });

  test('inbox banner reviews pending gates and projects navigate', async ({ page }) => {
    // The banner only renders on the home page when totalWaitingGates > 0, which
    // requires openProjectId to be set — that only happens on /p/:projectId
    // (ProjectPage, not HomePage). The banner and home.inbox.review live on
    // HomePage, so we test the project-navigation half of this journey here and
    // cover home.inbox.review directly in its own test.
    await openV3(page, '/', {
      lang: 'en',
      fixtures: {
        'projects.list': { result: [{ id: 'proj-1', name: 'Test Project' }] },
      },
    });

    const projectCards = page.locator('[data-action="home.project.open"]');
    await expect(projectCards.first()).toBeVisible();

    await act(page, 'home.project.open', { nth: 0 });
    await expect(page).toHaveURL(/#\/p\//);

    // Test View All link
    await openV3(page, '/', {
      lang: 'en',
      fixtures: {
        'projects.list': { result: [{ id: 'proj-1', name: 'Test Project' }] },
      },
    });
    await act(page, 'home.projects.all');
    await expect(page).toHaveURL(/#\/projects/);
  });

  test('unconfigured provider replaces start with home.provider.add', async ({ page }) => {
    await openV3(page, '/', {
      lang: 'ar',
      fixtures: {
        'providers.list': { result: [] },
      },
    });

    await expect(page.locator('[data-action="home.start"]')).toHaveCount(0);
    const providerAddBtn = page.locator('[data-action="home.provider.add"]');
    await expect(providerAddBtn).toBeVisible();

    await act(page, 'home.provider.add');
    await expect(page).toHaveURL(/#\/onboarding/);
  });

  test('error banner allows retry via home.retry', async ({ page }) => {
    await openV3(page, '/', {
      fixtures: {
        'projects.list': { error: 'Daemon communication failure' },
      },
    });

    await expect(page.locator('[data-testid="home-error-banner"]')).toBeVisible();

    await act(page, 'home.retry');
    const call = await expectRpc(page, 'projects.list');
    expect(call.method).toBe('projects.list');
  });

  for (const [lang, idea] of [
    ['en', 'Retry failed run'],
    ['ar', 'أعِد التشغيل الذي تعثّر'],
  ] as const) {
    test(`home.run.retry sends runs.start with the localized idea (${lang})`, async ({ page }) => {
      await openV3(page, '/', {
        lang,
        fixtures: {
          'projects.list': { result: [{ id: 'proj-ui', name: 'UI Project' }] },
          'runs.list': {
            // Only proj-ui's read returns the failed run, so the strip shows one retry row.
            result: (params: unknown) =>
              JSON.stringify(params).includes('proj-ui')
                ? [
                    {
                      id: 'run-failed',
                      projectId: 'proj-ui',
                      stage: 'code',
                      status: 'failed',
                      startedAt: '2026-10-05T09:00:00.000Z',
                      updatedAt: '2026-10-05T09:45:00.000Z',
                      run_mode: 'agent',
                    },
                  ]
                : [],
          },
        },
      });

      await expect(page.locator('[data-action="home.run.retry"]')).toBeVisible();
      await act(page, 'home.run.retry');
      const call = await expectRpc(page, 'runs.start', { projectId: 'proj-ui', idea });
      expect((call.params as { idea: string }).idea).toBe(idea);
      expect((call.params as { idea: string }).idea).not.toBe('Retry run');
    });
  }
});

// ---------------------------------------------------------------------------
// Action IDs (10/10)
// ---------------------------------------------------------------------------

test.describe('Home action ids', () => {
  test('home.start creates project, sets budget, staffs team and navigates to inbox', async ({ page }) => {
    await openV3(page, '/', {
      lang: 'en',
      fixtures: {
        'health': { result: { status: 'ok' } },
        'providers.list': { result: [{ id: 'p1', name: 'Test Provider' }] },
      },
    });
    await page.locator('main textarea').fill('مشروع تجريبي\nوصف كامل للمشروع');
    await act(page, 'home.start');
    await expectRpc(page, 'projects.create');
    await expectRpc(page, 'budget.set');
    await expectRpc(page, 'staffing.restaff');
    await expect(page).toHaveURL(/#\/inbox/);
  });

  test('home.example.use fills textarea with starter idea', async ({ page }) => {
    await openV3(page, '/', { lang: 'ar' });
    await act(page, 'home.example.use', { nth: 1 });
    const textarea = page.locator('main textarea');
    await expect(textarea).toHaveValue('نظام كاشير لمطعم');
  });

  test('home.defaults.open opens defaults Sheet', async ({ page }) => {
    await openV3(page, '/');
    await act(page, 'home.defaults.open');
    await expect(page.locator('[data-testid="home-defaults-sheet"]')).toBeVisible();
  });

  test('home.needsyou.open navigates to the longest-waiting item', async ({ page }) => {
    // On the home page openProjectId is null, so gate rows are filtered out of
    // the needs-you strip — only failed runs always show (projectDecisionRows).
    // Use a failed run so the strip has exactly one row to open.
    await openV3(page, '/', {
      lang: 'en',
      fixtures: {
        'projects.list': { result: [{ id: 'proj-1', name: 'Test Project' }] },
        'runs.list': { result: (params: unknown) => {
          const projectId = typeof params === 'object' && params !== null && 'projectId' in params
            ? String((params as { projectId?: unknown }).projectId)
            : '';
          return projectId === 'proj-1' ? [
            {
              id: 'run-failed',
              projectId: 'proj-1',
              stage: 'code',
              status: 'failed',
              startedAt: '2026-10-05T09:00:00.000Z',
              updatedAt: '2026-10-05T09:45:00.000Z',
              run_mode: 'agent',
            },
          ] : [];
        }},
      },
    });

    // The needs-you strip shows failed runs regardless of openProjectId.
    await expect(page.locator('[data-testid="home-needsyou"]')).toBeVisible({ timeout: 10000 });
    await act(page, 'home.needsyou.open');
    await expect(page).toHaveURL(/#\/p\/proj-1\/r\/run-failed\/overview/);
  });

  test('home.interview.start dials projects.create then interview.start', async ({ page }) => {
    await openV3(page, '/', {
      lang: 'en',
      fixtures: {
        'health': { result: { status: 'ok' } },
        'providers.list': { result: [{ id: 'p1', name: 'Test Provider' }] },
      },
    });
    const textarea = page.locator('main textarea');
    await expect(textarea).toBeVisible();
    await textarea.fill('متجر أدوات ورشة للتصنيع');
    await act(page, 'home.interview.start');
    await expectRpc(page, 'interview.start');
  });

  test('home.defaults.budget.save records preference', async ({ page }) => {
    await openV3(page, '/');
    await act(page, 'home.defaults.open');
    const sheet = page.locator('[data-testid="home-defaults-sheet"]');
    await expect(sheet).toBeVisible();
    await sheet.locator('input[type="number"]').fill('40');
    await act(page, 'home.defaults.budget.save');
    await expect
      .poll(() => page.evaluate(() => window.localStorage.getItem('warsha.default_budget_usd')), {
        message: 'default budget persisted to localStorage',
      })
      .toBe('40');
  });

  test('home.defaults.models.open navigates to /settings/models', async ({ page }) => {
    await openV3(page, '/');
    await act(page, 'home.defaults.open');
    await act(page, 'home.defaults.models.open');
    await expect(page).toHaveURL(/#\/settings\/models/);
  });

  test('home.inbox.review stays hidden on / when openProjectId is null (banner covered in Home.test.tsx)', async ({
    page,
  }) => {
    // HomePage is only mounted at `/` (routes.ts), where openProjectId is null, so
    // totalWaitingGates is intentionally 0 on `/` (pinned by Home.test.tsx:801-820).
    // The click -> `/inbox` transition is verified in Home.test.tsx with initialPath='/p/proj-2'.
    await openV3(page, '/', { lang: 'en' });
    await expect(page.locator('[data-action="home.inbox.review"]')).toHaveCount(0);
  });

  test('home.project.open navigates to /p/:id', async ({ page }) => {
    await openV3(page, '/', {
      lang: 'en',
      fixtures: {
        'projects.list': { result: [{ id: 'proj-1', name: 'Test Project' }] },
      },
    });
    await act(page, 'home.project.open', { nth: 0 });
    await expect(page).toHaveURL(/#\/p\//);
  });

  test('home.projects.all navigates to /projects', async ({ page }) => {
    await openV3(page, '/', {
      lang: 'en',
      fixtures: {
        'projects.list': { result: [{ id: 'proj-1', name: 'Test Project' }] },
      },
    });
    await act(page, 'home.projects.all');
    await expect(page).toHaveURL(/#\/projects/);
  });

  test('home.provider.add navigates to /onboarding', async ({ page }) => {
    await openV3(page, '/', {
      fixtures: {
        'providers.list': { result: [] },
      },
    });
    await act(page, 'home.provider.add');
    await expect(page).toHaveURL(/#\/onboarding/);
  });

  test('home.retry re-dials projects.list', async ({ page }) => {
    await openV3(page, '/', {
      fixtures: {
        'projects.list': { error: 'Temporary connection drop' },
      },
    });
    await act(page, 'home.retry');
    const call = await expectRpc(page, 'projects.list');
    expect(call.method).toBe('projects.list');
  });

  test('home.secretary.open opens the secretary sheet', async ({ page }) => {
    await openV3(page, '/');
    await act(page, 'home.secretary.open');
    await expect(page.locator('[data-testid="home-secretary-sheet"]')).toBeVisible();
  });

  test('home.new-project.open opens the new project dialog and can cancel', async ({ page }) => {
    await openV3(page, '/');
    await act(page, 'home.new-project.open');
    await act(page, 'home.new-project.cancel');
  });

  test('home.new-project.submit submits new project from dialog', async ({ page }) => {
    await openV3(page, '/', {
      lang: 'en',
      fixtures: {
        'health': { result: { status: 'ok' } },
        'providers.list': { result: [{ id: 'p1', name: 'Test Provider' }] },
      },
    });
    await act(page, 'home.new-project.open');
    const dialog = page.locator('[data-testid="new-project-dialog"]');
    await expect(dialog).toBeVisible({ timeout: 5000 });
    await dialog.locator('textarea').first().fill('مشروع تجريبي');
    await act(page, 'home.new-project.submit');
    await expectRpc(page, 'projects.create');
  });
});

// ---------------------------------------------------------------------------
// Accessibility and Keyboard (@a11y)
// ---------------------------------------------------------------------------

test.describe('Home accessibility (@a11y)', () => {
  for (const locale of LOCALES) {
    for (const theme of THEMES) {
      test(`axe AA clean and keyboard complete in ${locale} ${theme} @a11y`, async ({ page }) => {
        await openV3(page, '/', { lang: locale, theme });

        const axe = await runAxe(page);
        expect(axe.violations, `axe found WCAG AA violations:\n${describeAxe(axe)}`).toEqual([]);

        const focus = await auditFocusWalk(page);
        expect(focusIsClean(focus), `focus walk issues:\n${describeFocus(focus)}`).toBe(true);
        expect(focus.stops.length).toBeGreaterThan(0);
      });
    }
  }

  test('keyboard traversal through composer, example chips, and project cards @a11y', async ({
    page,
  }) => {
    await openV3(page, '/', {
      lang: 'en',
      fixtures: {
        'projects.list': { result: [{ id: 'proj-1', name: 'Test Project' }] },
        'runs.list': {
          result: (params: unknown) => {
            const projectId =
              typeof params === 'object' && params !== null && 'projectId' in params
                ? String((params as { projectId?: unknown }).projectId)
                : '';
            return projectId === 'proj-1'
              ? [
                  {
                    id: 'run-failed',
                    projectId: 'proj-1',
                    stage: 'code',
                    status: 'failed',
                    startedAt: '2026-10-05T09:00:00.000Z',
                    updatedAt: '2026-10-05T09:45:00.000Z',
                    run_mode: 'agent',
                  },
                ]
              : [];
          },
        },
      },
    });
    await expect(page.locator('[data-testid="home-needsyou"]')).toBeVisible();

    // Tab through the main interactive regions and confirm each is focusable.
    await page.keyboard.press('Tab'); // skip link / top bar
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');

    // The new-project button should be reachable in the header tab order.
    await page.keyboard.press('Tab');
    const activeNewProject = await page.evaluate(() =>
      document.activeElement?.getAttribute('data-action')
    );
    expect(activeNewProject).toBe('home.new-project.open');

    // The secretary button follows.
    await page.keyboard.press('Tab');
    const activeSecretary = await page.evaluate(() =>
      document.activeElement?.getAttribute('data-action')
    );
    expect(activeSecretary).toBe('home.secretary.open');

    // E2: waiting/failed needs-you items precede the composer textarea in tab order.
    let sawTextarea = false;
    let sawNeedsYou = false;
    for (let guard = 0; guard < 12; guard += 1) {
      await page.keyboard.press('Tab');
      const active = await page.evaluate(() => ({
        tag: document.activeElement?.tagName.toLowerCase(),
        action: document.activeElement?.getAttribute('data-action'),
      }));
      if (active.tag === 'textarea') {
        sawTextarea = true;
        break;
      }
      expect(['home.needsyou.open', 'home.run.retry']).toContain(active.action);
      sawNeedsYou = true;
    }
    expect(sawNeedsYou).toBe(true);
    expect(sawTextarea).toBe(true);

    // Tab past the source picker controls to defaults.open, then to starter chips.
    let sawDefaults = false;
    for (let guard = 0; guard < 16; guard += 1) {
      await page.keyboard.press('Tab');
      const action = await page.evaluate(() =>
        document.activeElement?.getAttribute('data-action')
      );
      if (action === 'home.defaults.open') {
        sawDefaults = true;
        break;
      }
    }
    expect(sawDefaults).toBe(true);

    let sawChip = false;
    for (let guard = 0; guard < 8; guard += 1) {
      await page.keyboard.press('Tab');
      const action = await page.evaluate(() =>
        document.activeElement?.getAttribute('data-action')
      );
      if (action === 'home.example.use') {
        sawChip = true;
        break;
      }
    }
    expect(sawChip).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Visual snapshots (@visual)
// ---------------------------------------------------------------------------

test.describe('Home visual baselines (@visual)', () => {
  const STATES = ['ready', 'empty', 'defaults-sheet', 'no-provider', 'error'] as const;

  for (const state of STATES) {
    for (const vp of VIEWPORTS) {
      for (const locale of LOCALES) {
        for (const theme of THEMES) {
          test(`visual screenshot: home ${state} ${vp.name} ${locale} ${theme} @visual`, async ({
            page,
          }) => {
            const isError = state === 'error';
            const isEmpty = state === 'empty';
            const isNoProvider = state === 'no-provider';

            await openV3(page, '/', {
              lang: locale,
              theme,
              viewport: { width: vp.width, height: vp.height },
              fixtures: isError
                ? { 'projects.list': { error: 'Daemon offline' } }
                : isEmpty
                  ? { 'projects.list': { result: [] } }
                  : isNoProvider
                    ? { 'providers.list': { result: [] } }
                    : {},
            });

            if (state === 'defaults-sheet') {
              await act(page, 'home.defaults.open');
              await expect(page.locator('[data-testid="home-defaults-sheet"]')).toBeVisible();
            }

            if (isError) {
              await expect(page.locator('[data-testid="home-error-banner"]')).toBeVisible();
            }

            const fit = await auditViewportFit(page);
            expect
              .soft(viewportFitIsClean(fit), `viewport fit:\n${describeViewportFit(fit)}`)
              .toBe(true);
            await expect(page).toHaveScreenshot(`home-${state}-${vp.name}-${locale}-${theme}.png`);
          });
        }
      }
    }
  }
});
