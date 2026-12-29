import { expect, test } from '@playwright/test';

import { openV3, expectRpc, rpcCalls } from './support';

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

const PROJECT_GATES = [{ stage: 'gate_a', state: { state: 'pending' } }] as const;

const PROJECT_BUDGET = {
  project_id: 'proj-ui',
  budget_cents: 1200,
  spent_cents: 437,
  remaining_cents: 763,
} as const;

/** Board fixture: projects.list (2 projects), runs.list filtered by projectId like the daemon,
 * gates.list (gate_a pending), budget.show (proj-ui $4.37 spent). */
const PROJECTS_FIXTURE = {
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
  'gates.list': { result: PROJECT_GATES },
  'budget.show': { result: PROJECT_BUDGET },
} as const;

// Real shipped components, trusted browser interactions, credential-free RPC fixtures.
test('Round14 model catalog survives reload, filters and adds multiple fetched models', async ({
  page,
}) => {
  const models = ['chat-a', 'chat-b', 'whisper-1'].map((id) => ({
    id,
    name: id,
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
          total_count: 3,
          updated_catalog: models,
        },
      },
    },
  });
  await page.getByText('Choose models from catalog', { exact: true }).click();
  await page.getByLabel('chat-a', { exact: true }).check();
  await page.getByLabel('chat-b', { exact: true }).check();
  await expect(page.getByLabel('whisper-1', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add selected models' }).click();
  await expectRpc(page, 'models.add', { provider: 'fixture', model_id: 'chat-a' });
  await expectRpc(page, 'models.add', { provider: 'fixture', model_id: 'chat-b' });
  await page.getByLabel('Show all models (including non-chat)').check();
  await page.getByLabel('Search models', { exact: true }).fill('whisper');
  await expect(page.getByLabel('whisper-1', { exact: true })).toBeVisible();
  await page.reload();
  await page.locator('main[data-ready="true"]').waitFor({ state: 'visible' });
  await page.evaluate(() => {
    window.location.hash = '#/settings/models';
    window.dispatchEvent(new Event('hashchange'));
  });
  await page.getByText('Choose models from catalog', { exact: true }).click();
  await expect(page.getByLabel('chat-a', { exact: true })).toBeVisible();
});
test('Round14 GitHub browser code and connected transition', async ({ page }) => {
  await openV3(page, '/settings/integrations', {
    lang: 'en',
    mode: 'developers',
    fixtures: {
      'integrations.github_login': {
        result: {
          user_code: 'TEST-CODE',
          verification_uri: 'https://github.com/login/device',
          expires_in: 600,
          interval: 0.05,
        },
      },
      'integrations.github_poll': { result: { status: 'connected' } },
    },
  });
  await page.getByRole('button', { name: 'Log in with GitHub' }).click();
  await expect(page.getByText('TEST-CODE')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open GitHub authorization' })).toHaveAttribute(
    'href',
    'https://github.com/login/device'
  );
  await expectRpc(page, 'integrations.github_poll');
  await expect(page.getByText('TEST-CODE')).toHaveCount(0);
});

test('Round14 searchable plugin catalog installs selected definition', async ({ page }) => {
  await openV3(page, '/settings/plugins', {
    lang: 'en',
    mode: 'developers',
    fixtures: {
      'extensions.catalog': {
        result: {
          skills: [],
          plugins: [
            {
              id: 'reviewed-plugin',
              name: 'Reviewed sample',
              description: 'Repository tools',
              source: 'local test catalog',
            },
          ],
        },
      },
      'extensions.install_catalog': { result: null },
    },
  });
  await page.getByText('Browse catalog', { exact: true }).click();
  await page.getByLabel('Search names, descriptions, or sources').fill('repository');
  await expect(page.getByText('Reviewed sample')).toBeVisible();
  await page.getByRole('button', { name: 'Install', exact: true }).click();
  await expectRpc(page, 'extensions.install_catalog', { kind: 'plugin', id: 'reviewed-plugin' });
});

test('Round14 engine command preview, live logs, and reprobe', async ({ page }) => {
  await openV3(page, '/settings/coding-engines', {
    lang: 'en',
    mode: 'developers',
    fixtures: {
      'coding_backends.list': {
        result: [
          {
            name: 'claude-code',
            display_name: 'Claude Code',
            command: 'claude',
            installed: false,
            tier: 'B',
            install_command: ['npm', 'install', '--global', '@anthropic-ai/claude-code'],
          },
        ],
      },
      'coding_backends.install': { result: 'fixture-process' },
      'coding_backends.install_status': {
        result: { status: 'stopped', stdout: ['fixture installation complete'], stderr: [] },
      },
    },
  });
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('npm install --global @anthropic-ai/claude-code');
    await dialog.accept();
  });
  await page.getByRole('button', { name: 'Install', exact: true }).click();
  await expectRpc(page, 'coding_backends.install', {
    name: 'claude-code',
    confirmed_command: ['npm', 'install', '--global', '@anthropic-ai/claude-code'],
  });
  await expect(page.getByText('fixture installation complete')).toBeVisible();
  await expectRpc(page, 'coding_backends.test', { name: 'claude-code' });
});

test('Round14 global Home leaves cross-project decisions in the Inbox only', async ({ page }) => {
  await openV3(page, '/', { lang: 'en', fixtures: PROJECTS_FIXTURE });
  await expect(page.locator('[data-testid="home-projects-section"]')).toBeVisible();
  await expect(page.locator('[data-testid="home-inbox-banner"]')).toHaveCount(0);
  await expect(page.locator('[data-action="home.needs-you.open"]')).toHaveCount(0);
});

test('Round14 rejected gate resumes with feedback instead of a dead end', async ({ page }) => {
  await openV3(page, '/inbox', { lang: 'en', fixtures: PROJECTS_FIXTURE });
  await page.locator('[data-action="inbox.decision.open"]').first().click();
  await page
    .locator('[data-testid="inbox-reject-reason"] textarea')
    .fill('Keep the original timer scope');
  await page.locator('[data-action="inbox.gate.reject.confirm"]').click();
  await expectRpc(page, 'gates.reject', {
    run_id: 'run-gate-a',
    stage: 'gate_a',
    reason: 'Keep the original timer scope',
  });
  await expectRpc(page, 'runs.resume', { run_id: 'run-gate-a' });
});

test('Round14 installed older engine offers a reviewed update', async ({ page }) => {
  await openV3(page, '/settings/coding-engines', {
    lang: 'en',
    mode: 'developers',
    fixtures: {
      'coding_backends.list': {
        result: [
          {
            name: 'claude-code',
            display_name: 'Claude Code',
            command: 'claude',
            installed: true,
            version: '1.0.0',
            tier: 'B',
            install_command: ['npm', 'install', '--global', '@anthropic-ai/claude-code'],
          },
        ],
      },
      'coding_backends.test': {
        result: {
          name: 'claude-code',
          command: 'claude',
          installed: true,
          ready: true,
          version: '1.0.0',
          status: 'ready',
          auth_required: false,
        },
      },
      'coding_backends.latest_version': { result: '2.0.0' },
    },
  });
  await expect(page.getByRole('button', { name: 'Update', exact: true })).toBeVisible();
  await expectRpc(page, 'coding_backends.latest_version', { name: 'claude-code' });
});

test('Round14 decision controls remain visible, panel resizes and dismissal does not cancel', async ({
  page,
}) => {
  await openV3(page, '/inbox', {
    lang: 'en',
    fixtures: {
      ...PROJECTS_FIXTURE,
      health: {
        result: {
          status: 'ok',
          version: '0.3.1',
          capabilities: { daemon: true, run_controls: false },
        },
      },
    },
  });
  await page.locator('[data-action="inbox.decision.open"]').first().click();
  await expect(page.locator('[data-action="inbox.gate.changes.send"]')).toBeVisible();
  await expect(page.locator('[data-action="inbox.gate.reject.confirm"]')).toBeVisible();
  const splitter = page.getByRole('separator');
  await expect(splitter).toBeVisible();
  const box = await splitter.boundingBox();
  if (!box) throw new Error('Missing splitter bounds');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x - 100, box.y + box.height / 2);
  await page.mouse.up();
  expect(
    await page.evaluate(() => localStorage.getItem('warsha.decision-panel.width'))
  ).not.toBeNull();
  await page.getByRole('button', { name: 'Expand full width' }).click();
  await page.getByRole('button', { name: 'Dismiss decision', exact: true }).click();
  await expect(page.getByRole('separator')).toHaveCount(0);
  const calls = await rpcCalls(page);
  expect(calls.filter((call) => call.method === 'runs.cancel')).toHaveLength(0);
});
