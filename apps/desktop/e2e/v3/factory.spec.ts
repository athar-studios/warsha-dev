// apps/desktop/e2e/v3/factory.spec.ts
import { test, expect } from '@playwright/test';

import {
  openV3,
  act,
  expectRpc,
  auditViewportFit,
  describeViewportFit,
  viewportFitIsClean,
} from './support';

const PROJECTS = [
  {
    id: 'proj-ui',
    name: 'متجر ورشة للأثاث المكتبي',
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-05T09:45:00.000Z',
  },
  {
    id: 'proj-store',
    name: 'Warsha Store',
    createdAt: '2026-10-03T08:00:00.000Z',
    updatedAt: '2026-10-05T09:00:00.000Z',
  },
] as const;

const PROJECT_RUNS = [
  {
    id: 'run-code',
    projectId: 'proj-ui',
    stage: 'code',
    status: 'running',
    startedAt: '2026-10-05T08:00:00.000Z',
    updatedAt: '2026-10-05T09:45:00.000Z',
    run_mode: 'agent',
  },
  {
    id: 'run-gate-a',
    projectId: 'proj-store',
    stage: 'gate_a',
    status: 'awaiting_gate',
    startedAt: '2026-10-05T08:00:00.000Z',
    updatedAt: '2026-10-05T09:00:00.000Z',
    run_mode: 'plan',
  },
] as const;

const PROJECT_BUDGET = {
  project_id: 'proj-ui',
  budget_cents: 1200,
  spent_cents: 437,
  remaining_cents: 763,
} as const;

/**
 * Full factory floor fixture: projects.list (2 projects), runs.list filtered by
 * the client's `projectId` param — run-code stays `running` so stop-all has an
 * active run to cancel — an empty gates.list, and proj-ui's budget. The per-run
 * stream methods (`runs.events`, `runs.subscribe`, `runs.artifacts`,
 * `runs.subtasks`, `runs.cancel`) keep the harness's own default answers, which
 * is what derives the floor's agent markers.
 */
const FACTORY_FIXTURE = {
  'projects.list': { result: PROJECTS },
  'runs.list': {
    result: (params: unknown) => {
      const projectId =
        typeof params === 'object' && params !== null && 'projectId' in params
          ? String((params as { projectId?: unknown }).projectId)
          : undefined;
      return projectId ? PROJECT_RUNS.filter((run) => run.projectId === projectId) : PROJECT_RUNS;
    },
  },
  'gates.list': { result: [] },
  'budget.show': { result: PROJECT_BUDGET },
} as const;

test('Factory floor renders the schematic with its stations', async ({ page }) => {
  await openV3(page, '/factory', { lang: 'en', fixtures: FACTORY_FIXTURE });
  await expect(page.getByTestId('factory-page')).toBeVisible();
  await expect(page.getByTestId('factory-owner-corner')).toBeVisible();
});

test('factory.stop_all cancels active runs through the daemon', async ({ page }) => {
  await openV3(page, '/factory', { lang: 'en', fixtures: FACTORY_FIXTURE });
  await act(page, 'factory.stop.all');
  await expectRpc(page, 'runs.cancel');
});

test('factory.view.toggle switches to the list view', async ({ page }) => {
  await openV3(page, '/factory', { lang: 'en', fixtures: FACTORY_FIXTURE });
  await page.locator('[data-action="factory.view.toggle"]').click();
  await expect(page.getByTestId('factory-list-view')).toBeVisible();
});

test('factory.agent.view opens the panel', async ({ page }) => {
  await openV3(page, '/factory', { lang: 'en', fixtures: FACTORY_FIXTURE });
  await act(page, 'factory.agent.view');
  await expect(page.getByTestId('factory-agent-panel')).toBeVisible();
});

test('frame.mode.factory: navigates to factory', async ({ page }) => {
  await openV3(page, '/', { lang: 'en' });
  await act(page, 'frame.mode.factory');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'factory');
});

test.describe('Factory visual baselines (@visual)', () => {
  const VIEWPORTS = [
    { name: 'desktop', width: 1280, height: 800 },
    { name: 'mobile', width: 390, height: 844 },
  ];
  const LOCALES = ['ar', 'en'];
  const THEMES = ['light', 'dark'] as const;

  for (const vp of VIEWPORTS) {
    for (const locale of LOCALES) {
      for (const theme of THEMES) {
        test(`@visual factory-ready-${vp.name}-${locale}-${theme}`, async ({ page }) => {
          await openV3(page, '/factory', {
            viewport: { width: vp.width, height: vp.height },
            lang: locale,
            theme,
            fixtures: FACTORY_FIXTURE,
          });
          // The captured page must actually be the fixture-backed floor, not the empty state.
          await expect(page.getByTestId('factory-page')).toBeVisible();
          await expect(page.getByTestId('factory-owner-corner')).toBeVisible();
          const fit = await auditViewportFit(page);
          expect
            .soft(viewportFitIsClean(fit), `viewport fit:\n${describeViewportFit(fit)}`)
            .toBe(true);
          await expect(page).toHaveScreenshot(`factory-ready-${vp.name}-${locale}-${theme}.png`);
        });
      }
    }
  }
});
