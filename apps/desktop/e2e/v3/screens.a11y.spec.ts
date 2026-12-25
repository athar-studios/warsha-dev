// @warsha/desktop v3 — the accessibility gate: axe WCAG 2.1 AA and the keyboard, on every v3 screen.
// v3 equivalent of legacy screens.a11y.spec.ts using openV3 and v3 patterns.
//
// Two things a screenshot cannot tell you, checked in a real browser on the phone width and the
// reference desktop width (the two shapes §10 puts every screen in) for both locales and both themes:
//
//   * **axe-core**, run over the whole document with the WCAG 2.0/2.1 A + AA rule tags. Zero
//     violations is the gate. `best-practice` findings and rules axe could not decide are attached to
//     the case as annotations, so they land in the evidence file instead of being switched off — an
//     audit that hides its own uncertain results is not an audit.
//   * **the keyboard**, walked with real Tab presses from a blurred document. Every stop must draw a
//     focus ring, must be inside the viewport, and must be the thing at its own hit-test point — which
//     is how a sticky composer or a decision bar covering a control is caught rather than admired.
//
// The runs are the same deterministic pages the visual suite photographs: same stubs, same frozen
// clock, same reduced motion. A violation found here is a violation an owner meets.
import { expect, test } from '@playwright/test';

import {
  auditFocusWalk,
  describeAxe,
  describeAxeReport,
  describeFocus,
  focusIsClean,
  runAxe,
} from '../support/a11y';
import { auditUsedFonts, describeFonts } from '../support/fonts';
import { LOCALES, THEMES, viewportsNamed, type Locale, type Theme } from '../harness';
import { openV3 } from './support';

/** The two shapes every screen is measured in: the phone, and the reference desktop. */
const A11Y_VIEWPORTS = viewportsNamed(['390x844', '1440x900']);

/** v3 routes to audit, in the order the legacy SCREENS matrix covered them. */
const V3_SCREENS = [
  { route: '/', name: 'home', viewports: A11Y_VIEWPORTS },
  { route: '/onboarding', name: 'onboarding', viewports: A11Y_VIEWPORTS },
  { route: '/settings/general', name: 'settings-general', viewports: A11Y_VIEWPORTS },
  { route: '/settings/models', name: 'settings-models', viewports: A11Y_VIEWPORTS },
  { route: '/inbox', name: 'inbox', viewports: A11Y_VIEWPORTS },
  { route: '/projects', name: 'projects', viewports: A11Y_VIEWPORTS },
  { route: '/developers', name: 'developers', viewports: A11Y_VIEWPORTS },
  { route: '/factory', name: 'factory', viewports: A11Y_VIEWPORTS },
] as const;

for (const screen of V3_SCREENS) {
  for (const viewport of screen.viewports) {
    for (const locale of LOCALES as readonly Locale[]) {
      for (const theme of THEMES as readonly Theme[]) {
        const name = `${screen.name} ${viewport.name} ${locale} ${theme}`;

        test(`axe AA is clean and the keyboard reaches everything: ${name}`, async ({ page }) => {
          await openV3(page, screen.route, {
            lang: locale,
            theme,
            viewport,
          });

          const axe = await runAxe(page);
          expect.soft(axe.violations, `axe found WCAG AA violations:\n${describeAxe(axe)}`).toEqual([]);

          const focus = await auditFocusWalk(page);
          expect.soft(focusIsClean(focus), `focus problems:\n${describeFocus(focus)}`).toBe(true);
          expect.soft(focus.stops.length, 'the walk found nothing to tab through').toBeGreaterThan(0);

          // Reported, never gating — see the header.
          test.info().annotations.push(
            {
              type: 'axe',
              description: `${name}: ${axe.violations.length} AA violation(s), ${axe.passed} checks passed, ${axe.inapplicable} not applicable`,
            },
            { type: 'axe-report', description: `${name}: ${describeAxeReport(axe)}` },
            {
              type: 'keyboard',
              description: `${name}: ${focus.stops.length} tab stops, first is ${focus.first ?? '(none)'}`,
            },
            {
              type: 'fonts',
              description: `${name}: ${describeFonts(await auditUsedFonts(page, 'main')) || 'all drawn with the design faces'}`,
            }
          );
        });
      }
    }
  }
}

/**
 * The §4 regions, as the accessibility tree really exposes them (v3 parity with legacy
 * `screens.a11y.spec.ts`): exactly one banner (the top bar), exactly one main region, and every
 * exposed `role="region"` carrying a non-empty accessible name.
 *
 * The first-run wizard (`/onboarding`) sits inside the same Frame `<main>` landmark.
 */
for (const theme of THEMES as readonly Theme[]) {
  test(`the bench's landmarks are the §4 regions (${theme})`, async ({ page }) => {
    await openV3(page, '/', {
      viewport: A11Y_VIEWPORTS[1],
      lang: 'ar',
      theme,
      mode: 'simple',
    });

    await expect.soft(page.getByRole('banner'), 'the top bar is the one banner').toHaveCount(1);
    await expect.soft(page.getByRole('main'), 'the screen lives in one main region').toHaveCount(1);

    const regions = page.getByRole('region');
    const count = await regions.count();
    expect
      .soft(count, 'a bench of plates exposes no named region to a screen reader')
      .toBeGreaterThan(0);
    const unnamed = await regions.evaluateAll((elements) =>
      elements.filter((element) => {
        const label = (element.getAttribute('aria-label') ?? '').trim();
        if (label !== '') return false;
        const labelledBy = (element.getAttribute('aria-labelledby') ?? '').trim();
        if (!labelledBy) return true;
        return !labelledBy
          .split(/\s+/)
          .some((id) => (document.getElementById(id)?.textContent ?? '').trim() !== '');
      }).length
    );
    expect.soft(unnamed, 'a region must carry an accessible name').toBe(0);
  });

  test(`the first-run wizard is inside the bench's landmark (${theme})`, async ({ page }) => {
    await openV3(page, '/onboarding', {
      viewport: A11Y_VIEWPORTS[1],
      lang: 'ar',
      theme,
    });

    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.getByRole('main')).toContainText(/./);
  });
}