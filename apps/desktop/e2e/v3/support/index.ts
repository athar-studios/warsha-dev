import type { Page } from '@playwright/test';

import {
  createDaemon,
  createStubReport,
  DAEMON_TOKEN,
  DAEMON_URL,
  DAEMON_WS_URL,
  installDaemonStub,
  installEventStub,
  rpcCalls as harnessRpcCalls,
  type RpcBehaviour,
  type RpcMethod,
  type StubDaemon,
  type StubReport,
} from '../../harness';

const FIXED_NOW = new Date('2026-10-05T07:15:00.000Z');

const NO_MOTION_CSS = `
  *, *::before, *::after {
    animation: none !important;
    animation-duration: 0s !important;
    transition: none !important;
    transition-duration: 0s !important;
  }
`;

export interface OpenV3Options {
  lang?: string;
  theme?: string;
  mode?: string;
  viewport?: { width: number; height: number };
  config?: Record<string, string>;
  fixtures?: Partial<Record<RpcMethod, RpcBehaviour>>;
  daemon?: StubDaemon;
  origin?: string;
}

export interface ActOptions {
  nth?: number;
  timeout?: number;
  force?: boolean;
}

export interface ExpectRpcOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

function deepMatches(actual: unknown, expected: unknown): boolean {
  if (expected === actual) return true;
  if (expected === null || expected === undefined || actual === null || actual === undefined) {
    return expected === actual;
  }
  if (typeof expected === 'function') {
    try {
      return Boolean((expected as (val: unknown) => boolean)(actual));
    } catch {
      return false;
    }
  }
  if (typeof expected !== 'object' || typeof actual !== 'object') {
    return false;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return false;
    if (expected.length > actual.length) return false;
    return expected.every((expItem, idx) => deepMatches(actual[idx], expItem));
  }
  if (Array.isArray(actual)) return false;
  const expObj = expected as Record<string, unknown>;
  const actObj = actual as Record<string, unknown>;
  return Object.keys(expObj).every((key) => deepMatches(actObj[key], expObj[key]));
}

/**
 * Sets warsha.locale, warsha.theme, the shell config app_mode the same way the v2 harness does,
 * opens `/?ui=v3#<route>`, and waits for `main[data-ready="true"]`.
 */
export async function openV3(
  page: Page,
  route: string,
  options: OpenV3Options = {}
): Promise<StubReport> {
  const { lang = 'ar', theme = 'light', mode = 'simple' } = options;

  const report = createStubReport();
  const defaultFixtures: Partial<Record<RpcMethod, RpcBehaviour>> = {
    'providers.quota': {
      result: (params: unknown) => {
        const name =
          typeof params === 'object' && params !== null && 'name' in params
            ? String((params as { name?: unknown }).name)
            : 'unknown';
        return {
          provider: name,
          quota: { state: 'unknown' },
        };
      },
    },
    // `gates.list` returns an empty list by default so `hasAdvancingRun` becomes
    // false and the 500ms polling loop stops, letting `networkidle` resolve on
    // any screen that opens the inbox (e.g. home's bench or /inbox itself).
    'gates.list': { result: [] },
    // Base RPCs every v3 screen calls at startup (projects.list, runs.list, budget.show, providers.list).
    // Without these stubs the app logs them as `unimplemented` and visual/a11y cases fail.
    'projects.list': { result: [] },
    'runs.list': { result: [] },
    'budget.show': { result: {} },
    'providers.list': { result: [] },
    // Additional RPCs v3 screens may call at startup that the harness switch-case doesn't cover.
    'roles.preflight': { result: {} },
    ...(options.fixtures ?? {}),
  };
  const daemon = options.daemon ?? createDaemon({ fixtures: defaultFixtures });

  const viewport = options.viewport ?? { width: 1440, height: 900 };
  await page.setViewportSize(viewport);
  await page.emulateMedia({
    colorScheme: theme === 'dark' ? 'dark' : 'light',
    reducedMotion: 'reduce',
  });
  await page.clock.setFixedTime(FIXED_NOW);

  await installDaemonStub(page, daemon, report);
  await installEventStub(page, report, 'send');

  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());

  const normalizedMode = mode === 'advanced' ? 'developers' : mode;
  const mergedConfig: Record<string, string> = {
    daemon_url: DAEMON_URL,
    daemon_ws_url: DAEMON_WS_URL,
    daemon_token: DAEMON_TOKEN,
    onboarding_complete: 'true',
    app_mode: normalizedMode,
    ui_version: 'v3',
    ...(options.config ?? {}),
  };

  await page.addInitScript(
    ({
      locale,
      themeVal,
      merged,
    }: {
      locale: string;
      themeVal: string;
      merged: Record<string, string>;
    }) => {
      window.localStorage.setItem('warsha.theme', themeVal);
      window.localStorage.setItem('warsha.locale', locale);
      window.localStorage.setItem('warsha.app_mode', merged['app_mode'] ?? 'simple');

      interface StubWindow {
        __WARSHA_STUB__?: { configWrites: { key: string; value: string }[] };
        __TAURI_INTERNALS__?: {
          invoke: (command: string, args?: { key?: string; value?: string }) => Promise<unknown>;
          transformCallback: () => number;
          unregisterCallback: () => void;
          convertFileSrc: (path: string) => string;
        };
      }

      const stubWindow = window as unknown as StubWindow;
      stubWindow.__WARSHA_STUB__ = { configWrites: [] };
      stubWindow.__TAURI_INTERNALS__ = {
        invoke: (command: string, args?: { key?: string; value?: string }) => {
          if (command === 'get_config') return Promise.resolve(merged[args?.key ?? ''] ?? '');
          if (command in merged) return Promise.resolve(merged[command] ?? '');
          if (command === 'set_config') {
            stubWindow.__WARSHA_STUB__?.configWrites.push({
              key: args?.key ?? '',
              value: args?.value ?? '',
            });
            return Promise.resolve(undefined);
          }
          return Promise.reject(new Error(`unexpected tauri command: ${command}`));
        },
        transformCallback: () => 1,
        unregisterCallback: () => undefined,
        convertFileSrc: (path: string) => path,
      };
    },
    { locale: lang, themeVal: theme, merged: mergedConfig }
  );

  const cleanRoute = route.startsWith('#') ? route.slice(1) : route;
  const normalizedRoute = cleanRoute.startsWith('/') ? cleanRoute : `/${cleanRoute}`;
  const targetHash = `#${normalizedRoute}`;
  const origin = options.origin ?? '';

  // A second `openV3` in one test must boot the app again, not navigate within the document: a
  // same-document `goto` keeps the mounted tree, so the new fixtures (an error, an empty list) never
  // reach the screen and the test reads the previous case's state. Leaving the document first makes
  // every open a real reload.
  if (page.url() !== 'about:blank') {
    await page.goto('about:blank');
  }

  await page.goto(`${origin}/?ui=v3${targetHash}`, { waitUntil: 'domcontentloaded' });
  await page.addStyleTag({ content: NO_MOTION_CSS });

  await page.locator('main[data-ready="true"]').waitFor({ state: 'visible' });

  await page.evaluate((h) => {
    if (window.location.hash !== h) {
      window.location.hash = h;
    }
    window.dispatchEvent(new Event('hashchange'));
  }, targetHash);

  await page.locator('main[data-ready="true"]').waitFor({ state: 'visible' });
  // NOTE: no `waitForLoadState('networkidle')` here — the inbox screen polls `gates.list`
  // every 500 ms while a run is advancing, so networkidle never settles. `main[data-ready]`
  // already guarantees the initial RPCs completed and the shell set `setReady(true)`.
  await page.locator('main[data-ready="true"]').waitFor({ state: 'visible' });

  return report;
}

/**
 * Clicks [data-action="<id>"].
 */
export async function act(page: Page, id: string, options?: ActOptions): Promise<void> {
  const locator = page.locator(`[data-action="${id}"]`);
  const target = options?.nth !== undefined ? locator.nth(options.nth) : locator.first();
  await target.click({ timeout: options?.timeout, force: options?.force });
}

/**
 * Polls rpcCalls (re-exported from harness.ts) until the call appears.
 */
export async function expectRpc(
  page: Page,
  method: string,
  params?: unknown,
  options?: ExpectRpcOptions
): Promise<{ method: string; params: unknown }> {
  const timeoutMs = options?.timeoutMs ?? 5000;
  const intervalMs = options?.intervalMs ?? 50;
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const calls = await rpcCalls(page);
    const found = calls.find((call) => {
      if (call.method !== method) return false;
      if (params === undefined) return true;
      return deepMatches(call.params, params);
    });
    if (found) {
      return found;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  const calls = await rpcCalls(page);
  throw new Error(
    `expectRpc timed out waiting for method "${method}" after ${timeoutMs}ms. Observed calls: ${JSON.stringify(calls)}`
  );
}

/**
 * Re-exports rpcCalls from harness.ts.
 */
export async function rpcCalls(page: Page): Promise<{ method: string; params: unknown }[]> {
  return harnessRpcCalls(page);
}

export {
  auditViewportFit,
  describeViewportFit,
  viewportFitIsClean,
} from './viewportFit';
export type { ViewportFitAudit, ViewportFitOptions } from './viewportFit';
