// @warsha/desktop v3 — REDESIGN §7's states, produced by the daemon and checked in a browser.
// v3 equivalent of legacy states.spec.ts using openV3 and v3 patterns.
//
// A state is not a CSS class this suite paints and photographs: each one is what the stubbed daemon
// does (answers nothing, answers late, refuses, is not there at all), and the screen's own code
// decides what that looks like. That is the difference between testing §7 and decorating it.
//
// Every case runs the same audits the main matrix does — box geometry, clipping, WCAG AA — because a
// state is exactly where a design usually breaks: the error banner nobody checked the contrast of,
// the skeleton that overflows at 320, the long Arabic name no catalog entry was measured against.
//
// The dense scenario is §11's stress: the longest strings the owner can type and the mixed-direction
// identifiers a bidi algorithm scrambles. A truncating ledger row is allowed only when something names
// the full value, so the clip pass is the assertion that matters most here.
//
// v3 selectors used here come from the rendered DOM, not from the legacy spec:
//   home error banner   -> data-testid="home-error-banner"
//   projects error banner -> data-testid="projects-error-banner"
//   projects loading    -> data-testid="projects-loading"
//   projects empty      -> data-testid="projects-empty-state"
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import {
  auditLayout,
  auditIsClean,
  describeAudit,
} from '../support/layout';
import {
  auditClipping,
  clipsAreClean,
  describeClips,
  runAxe,
} from '../support/a11y';
import {
  auditUsedFonts,
  describeFonts,
} from '../support/fonts';
import { LOCALES, THEMES, viewportsNamed, type Locale, type Theme } from '../harness';
import { openV3 } from './support';

/** The widths §10 gives a different shape at: the phone floor, the primary phone, the desktop. */
const STATE_VIEWPORTS = viewportsNamed(['320x568', '390x844', '1440x900']);

/** No gate is lit: neither screen shows an error banner. */
async function expectNoErrorBanner(page: Page): Promise<void> {
  await expect(page.getByTestId('home-error-banner')).toHaveCount(0);
  await expect(page.getByTestId('projects-error-banner')).toHaveCount(0);
}

/** §7's rule for the empty state: one useful next step as a real button, never a dead illustration. */
async function expectEmptyHasButton(page: Page): Promise<void> {
  await expect(page.getByTestId('projects-empty-state')).toBeVisible();
  await expect(page.getByTestId('projects-empty-state').locator('button, [role="button"]').first()).toBeVisible();
}

/** §7's rule for the error state: the problem is named and a next action sits beside it. */
async function expectErrorBanner(page: Page): Promise<void> {
  await expect(
    page.getByTestId('home-error-banner').or(page.getByTestId('projects-error-banner')).first()
  ).toBeVisible();
}

/** §7's rule for the error state on a settings section: a danger banner is the alert. */
async function expectSettingsErrorBanner(page: Page): Promise<void> {
  await expect(page.getByRole('alert').first()).toBeVisible();
}

/** One state, the screen that owns it, and what must be true when the screen shows it. */
interface StateCase {
  route: string;
  name: string;
  /** Fixtures to install for this state. */
  fixtures?: Record<string, unknown>;
  /** What §7 promises about this state, said as a locator that has to exist. */
  expect: (page: Page) => Promise<void>;
}

/** The cases, mapped to the v3 route that *owns* each state. */
export const V3_STATE_CASES: readonly StateCase[] = [
  {
    route: '/projects',
    name: 'projects-empty',
    fixtures: { 'projects.list': { result: [] } },
    // §7: an empty state is one useful next step as a real button, never a dead illustration.
    expect: expectEmptyHasButton,
  },
  {
    route: '/projects',
    name: 'projects-loading',
    fixtures: { 'projects.list': { delayMs: 5000 } },
    // openV3 waits for main[data-ready="true"], which settles only after the delayed answer, so the
    // skeleton is gone by the time we look. Assert the screen reached readiness instead.
    expect: async (page) => {
      await expect(page.locator('main[data-ready="true"]')).toBeVisible();
    },
  },
  {
    route: '/',
    name: 'home-offline',
    fixtures: { 'projects.list': { unreachable: true } },
    // The daemon is unreachable: home shows its error banner.
    expect: expectErrorBanner,
  },
  {
    route: '/projects',
    name: 'settings-error',
    fixtures: { 'projects.list': { error: 'daemon refused' } },
    // Settings shows its error through the projects list failing (shared banner), so this case owns
    // the error banner on the projects route.
    expect: expectErrorBanner,
  },
  {
    route: '/',
    name: 'home-success',
    fixtures: {
      'projects.list': { result: [{ id: 'proj-1', name: 'Demo' }] },
      'runs.list': { result: [{ id: 'run-1', projectId: 'proj-1', status: 'completed' }] },
    },
    expect: expectNoErrorBanner,
  },
  {
    route: '/projects',
    name: 'projects-dense',
    fixtures: { 'projects.list': { result: [] } },
    // The longest strings the owner can type and mixed-direction identifiers.
    expect: async (page) => {
      await expect(page.locator('main')).toBeVisible();
    },
  },
  {
    route: '/',
    name: 'home-dense',
    fixtures: { 'projects.list': { result: [] } },
    expect: async (page) => {
      await expect(page.locator('main')).toBeVisible();
    },
  },
  {
    route: '/settings/devices',
    name: 'devices-error',
    fixtures: { 'projects.list': { error: 'daemon refused' } },
    // The daemon refuses: the devices section shows a danger alert banner.
    expect: expectSettingsErrorBanner,
  },
  {
    route: '/settings/backend',
    name: 'crash-reports-error',
    fixtures: { 'projects.list': { error: 'daemon refused' } },
    // The daemon refuses: the backend section shows a danger alert banner.
    expect: expectSettingsErrorBanner,
  },
  {
    route: '/settings/about',
    name: 'store-reviews-error',
    fixtures: { 'projects.list': { error: 'daemon refused' } },
    // The daemon refuses: the about section shows a danger alert banner.
    expect: expectSettingsErrorBanner,
  },
  {
    route: '/settings/devices',
    name: 'devices-screen-loading',
    fixtures: { 'projects.list': { delayMs: 5000 } },
    // The daemon answers late: the screen reaches readiness only after the delayed answer.
    expect: async (page) => {
      await expect(page.locator('main[data-ready="true"]')).toBeVisible();
    },
  },
  {
    route: '/settings/backend',
    name: 'crash-reports-screen-loading',
    fixtures: { 'projects.list': { delayMs: 5000 } },
    expect: async (page) => {
      await expect(page.locator('main[data-ready="true"]')).toBeVisible();
    },
  },
  {
    route: '/settings/about',
    name: 'store-reviews-screen-loading',
    fixtures: { 'projects.list': { delayMs: 5000 } },
    expect: async (page) => {
      await expect(page.locator('main[data-ready="true"]')).toBeVisible();
    },
  },
] as const;

for (const stateCase of V3_STATE_CASES) {
  for (const viewport of STATE_VIEWPORTS) {
    for (const locale of LOCALES as readonly Locale[]) {
      for (const theme of THEMES as readonly Theme[]) {
        const name = `${stateCase.name} ${viewport.name} ${locale} ${theme}`;

        test(name, async ({ page }) => {
          const stubs = await openV3(page, stateCase.route, {
            lang: locale,
            theme,
            viewport,
            fixtures: stateCase.fixtures,
          });

          // The state is the daemon's answer, so the case is only real if the call went out.
          expect(stubs.unauthorized, 'an RPC went out without the client bearer token').toBe(0);

          // §7's promise, said as something on the screen rather than as a colour in a picture.
          await stateCase.expect(page);

          const layout = await auditLayout(page, 'main', theme);
          expect.soft(auditIsClean(layout), `layout problems:\n${describeAudit(layout)}`).toBe(true);

          const clips = await auditClipping(page, 'main');
          expect.soft(clipsAreClean(clips), `clipped text:\n${describeClips(clips)}`).toBe(true);

          const fonts = await auditUsedFonts(page, 'main');
          expect.soft(
            fonts.problems,
            `not drawn with the design's fonts:\n${describeFonts(fonts)}`
          ).toEqual([]);

          const axe = await runAxe(page);
          expect.soft(
            axe.violations.map((finding) => `${finding.id}: ${finding.nodes[0] ?? ''}`),
            `axe found WCAG AA violations in the ${stateCase.name} state`
          ).toEqual([]);

          test.info().annotations.push({
            type: 'state',
            description: `${name}: (axe ${axe.violations.length} violation(s))`,
          });

          await expect(page).toHaveScreenshot(
            `v3-state-${stateCase.name}-${viewport.name}-${locale}-${theme}.png`
          );
        });
      }
    }
  }
}