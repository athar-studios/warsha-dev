import { expect, test } from '@playwright/test';
import { openV3, expectRpc, rpcCalls } from './support';

// Real shipped components, trusted browser interactions, credential-free RPC fixtures.
test('Round15 projects page windows a 150-project board and show-more reveals the next window', async ({
  page,
}) => {
  const projects = Array.from({ length: 150 }, (_, i) => ({
    id: `proj-${i}`,
    name: `Project ${String(i).padStart(3, '0')}`,
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-02T09:30:00.000Z',
  }));
  await openV3(page, '/projects', {
    lang: 'en',
    mode: 'simple',
    fixtures: { 'projects.list': { result: projects }, 'runs.list': { result: [] } },
  });
  const cards = page.locator('[data-action="projects.open"]');
  await expect(cards).toHaveCount(60);
  const more = page.getByTestId('projects-show-more');
  await expect(more).toContainText('60');
  await more.click();
  await expect(cards).toHaveCount(120);
  await more.click();
  await expect(cards).toHaveCount(150);
  await expect(more).toHaveCount(0);
});

test('Round15 model picker mounts only a window of a 3000-model catalog and scrolls to the rest', async ({
  page,
}) => {
  const models = Array.from({ length: 3000 }, (_, i) => ({
    id: `chat-${String(i).padStart(4, '0')}`,
    name: `chat-${String(i).padStart(4, '0')}`,
    provider: 'fixture',
    context_window: 1000,
    max_output: 100,
    pricing: { input_per_million_cents: 0, output_per_million_cents: 0 },
  }));
  await openV3(page, '/settings/models', {
    lang: 'en',
    mode: 'developers',
    fixtures: {
      'providers.list': {
        result: [
          { name: 'fixture', kind: 'custom', enabled: true, api_base: 'http://localhost:9999' },
        ],
      },
      'providers.check_models': {
        result: {
          provider: 'fixture',
          new_models: models,
          retained_count: 0,
          total_count: 3000,
          updated_catalog: models,
        },
      },
    },
  });
  await page.getByText('Choose models from catalog', { exact: true }).click();
  const list = page.getByTestId('virtual-list');
  await expect(list).toBeVisible();
  await expect(page.getByLabel('chat-0000', { exact: true })).toBeVisible();
  const mounted = await list.locator('input[type="checkbox"]').count();
  expect(mounted).toBeGreaterThan(0);
  expect(mounted).toBeLessThan(40);
  await list.evaluate((el) => {
    el.scrollTop = 32 * 2500;
  });
  await expect(page.getByLabel('chat-2500', { exact: true })).toBeVisible();
  await expect(page.getByLabel('chat-0000', { exact: true })).toHaveCount(0);
});

test('Round15 provider test shows a visible still-checking state past the old 8s window', async ({
  page,
}) => {
  await openV3(page, '/settings/models', {
    lang: 'en',
    mode: 'developers',
    fixtures: {
      'providers.list': {
        result: [
          { name: 'fixture', kind: 'custom', enabled: true, api_base: 'http://localhost:9999' },
        ],
      },
      'providers.test': { delayMs: 2500, result: null },
    },
  });
  const test_btn = page.locator('[data-action="settings.provider.test"]').first();
  await expect(test_btn).toContainText('Test');
  await test_btn.click();
  await expect(test_btn).toContainText('Still checking');
  await expectRpc(page, 'providers.test', { name: 'fixture' });
  await expect(test_btn).not.toContainText('Still checking', { timeout: 10000 });
});

test('Round15 onboarding offers Google Gemini and Mistral presets', async ({ page }) => {
  await openV3(page, '/onboarding', {
    lang: 'en',
    config: { onboarding_complete: '' },
    fixtures: { 'providers.list': { result: [] } },
  });
  await page.getByTestId('onboarding-lang-en').click();
  await page.getByTestId('onboarding-next-btn').click();
  const google = page.getByTestId('onboarding-provider-google');
  const mistral = page.getByTestId('onboarding-provider-mistral');
  await expect(google).toContainText('Google Gemini');
  await expect(mistral).toContainText('Mistral');
  await mistral.click();
  await expect(mistral).toHaveAttribute('aria-pressed', 'true');
  await google.click();
  await expect(google).toHaveAttribute('aria-pressed', 'true');
  await expect(mistral).toHaveAttribute('aria-pressed', 'false');
});

test('Round15 Gate C shows the run diff artifact as a real diff view', async ({ page }) => {
  const diff =
    'diff --git a/index.html b/index.html\nnew file mode 100644\n--- /dev/null\n+++ b/index.html\n@@ -0,0 +1,2 @@\n+<h1>Pomodoro</h1>\n+<button>Start</button>\n';
  await openV3(page, '/p/proj-ui', {
    lang: 'en',
    mode: 'simple',
    fixtures: {
      'runs.list': {
        result: [
          {
            id: 'run-gate-c',
            projectId: 'proj-ui',
            stage: 'gate_c',
            status: 'awaiting_gate',
            startedAt: '2026-10-05T07:00:00.000Z',
            updatedAt: '2026-10-05T09:45:00.000Z',
            run_mode: 'agent',
          },
        ],
      },
      'gates.list': {
        result: [
          { stage: 'gate_a', state: { state: 'approved' } },
          { stage: 'gate_b', state: { state: 'approved' } },
          { stage: 'gate_c', state: { state: 'pending' } },
          { stage: 'gate_d', state: { state: 'pending' } },
        ],
      },
      'runs.artifacts': {
        result: [
          {
            name: 'code_diff',
            content: diff,
            stage: 'code',
            role: 'coder',
            created_at: '2026-10-05T09:00:00.000Z',
            updated_at: '2026-10-05T09:00:00.000Z',
            version: 1,
          },
        ],
      },
    },
  });
  const view = page.getByTestId('gate-code-diff');
  await expect(view).toBeVisible();
  await expect(view).toContainText('<h1>Pomodoro</h1>');
  await expect(view).toContainText('index.html');
});

test('Round15 shell no longer rescans every project and run each second', async ({ page }) => {
  await openV3(page, '/projects', { lang: 'en', mode: 'simple' });
  await page.waitForTimeout(500);
  const before = (await rpcCalls(page)).filter((c) => c.method === 'runs.list').length;
  await page.waitForTimeout(3500);
  const after = (await rpcCalls(page)).filter((c) => c.method === 'runs.list').length;
  // The old shell polled `runs.list` roughly once a second; the safety poll is now 30 s and live
  // updates ride the event socket, so a 3.5 s window must not add a full rescan per second.
  expect(after - before).toBeLessThanOrEqual(1);
});
