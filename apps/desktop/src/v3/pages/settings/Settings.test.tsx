import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  CustomModelRecord,
  DeviceId,
  DeviceSummary,
  HarnessDefinition,
  IntegrationStatus,
  PairingOffer,
  PluginDefinition,
  ProviderConfig,
  RoleRouting,
  Routine,
  SkillDefinition,
  WarshaClient,
} from '@warsha/client';
import { I18nProvider } from '@warsha/i18n/v3';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CapabilitiesProvider } from '../../app/CapabilitiesContext';
import { ClientProvider } from '../../app/ClientContext';
import { DataReadyProvider } from '../../app/DataReadyContext';
import { DensityProvider } from '../../app/DensityContext';
import { ThemeProvider } from '../../app/ThemeContext';
import { RouteOutlet, RouterProvider } from '../../router';

function createMockClient(overrides: Partial<WarshaClient> = {}): WarshaClient {
  const providers: ProviderConfig[] = [
    { name: 'prov-alpha', kind: 'openai', enabled: true },
    { name: 'prov-local', kind: 'custom', enabled: false, api_base: 'http://localhost:11434' },
  ];
  const models: CustomModelRecord[] = [
    {
      provider: 'prov-alpha',
      modelId: 'model-one',
      displayName: 'Model One',
      contextWindow: 32000,
      enabled: true,
    },
  ];
  const roles: RoleRouting[] = [
    {
      role: 'intake',
      targets: [{ provider_id: 'prov-alpha', model_id: 'model-one', weight: 100 }],
      fallback_enabled: true,
      daily_spend_cap_cents: null,
      budget_cents_per_run: 0,
    },
  ];
  const devices: DeviceSummary[] = [
    {
      id: 'dev-1' as DeviceId,
      name: 'Phone Alpha',
      pairedAt: '2026-10-05T07:00:00.000Z',
      lastSeen: '2026-10-05T07:10:00.000Z',
      revoked: false,
    },
  ];
  const offer: PairingOffer = {
    pairing: {
      device_id: 'dev-new' as DeviceId,
      static_public: Array.from({ length: 32 }, () => 1),
      relay_url: null,
      pairing_secret: Array.from({ length: 32 }, () => 2),
      expires_at: '2026-10-05T07:25:00.000Z',
    },
    server_origin: 'http://127.0.0.1:8766',
    pairing_link: 'http://127.0.0.1:8766/pair',
    qr_code_png: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    loopback_only: true,
  };

  return {
    listPreferences: vi.fn().mockResolvedValue([]),
    recordPreference: vi.fn().mockResolvedValue([]),
    listProviders: vi.fn().mockResolvedValue(providers),
    addProvider: vi.fn().mockResolvedValue({ name: 'prov-beta', kind: 'deepseek', enabled: true }),
    testProvider: vi.fn().mockResolvedValue(undefined),
    checkProviderModels: vi.fn().mockResolvedValue({
      provider: 'prov-alpha',
      new_models: [],
      retained_count: 1,
      total_count: 1,
      updated_catalog: [
        {
          id: 'model-two',
          name: 'model-two',
          provider: 'prov-alpha',
          context_window: 8192,
          max_output: 4096,
          pricing: { input_per_million_cents: 10, output_per_million_cents: 20 },
        },
      ],
    }),
    removeProvider: vi.fn().mockResolvedValue(undefined),
    listCustomModels: vi.fn().mockResolvedValue(models),
    addCustomModel: vi.fn().mockResolvedValue({
      provider: 'prov-alpha',
      modelId: 'model-three',
      displayName: null,
      contextWindow: null,
      enabled: true,
    }),
    removeCustomModel: vi.fn().mockResolvedValue(undefined),
    listRoleRoutings: vi.fn().mockResolvedValue(roles),
    setRoleConfig: vi.fn().mockResolvedValue(undefined),
    listDevices: vi.fn().mockResolvedValue(devices),
    startPairing: vi.fn().mockResolvedValue(offer),
    removeDevice: vi.fn().mockResolvedValue(undefined),
    setDeviceCanSteer: vi.fn().mockResolvedValue(undefined),
    listHarnesses: vi.fn().mockResolvedValue([
      {
        id: 'wf-1',
        version: '1.0.0',
        name: 'Standard Workflow',
        description: 'Default workflow',
        stages: [
          {
            id: 'code',
            role: 'coder',
            name: 'Code',
            promptTemplate: null,
            gate: null,
            autoAdvance: false,
          },
        ],
        rules: {
          maxRepairIterations: 2,
          budgetCapCents: null,
          allowParallelSubagents: false,
          requireVerificationReceipt: true,
        },
        preset: true,
        active: false,
        createdAt: '2026-10-05T07:00:00.000Z',
      } satisfies HarnessDefinition,
    ]),
    getHarness: vi.fn().mockResolvedValue({
      id: 'wf-1',
      version: '1.0.0',
      name: 'Standard Workflow',
      description: 'Default workflow',
      stages: [],
      rules: {
        maxRepairIterations: 2,
        budgetCapCents: null,
        allowParallelSubagents: false,
        requireVerificationReceipt: true,
      },
      preset: true,
      active: false,
      createdAt: '2026-10-05T07:00:00.000Z',
    } satisfies HarnessDefinition),
    importHarness: vi.fn().mockResolvedValue({
      id: 'wf-new',
      version: '1.0.0',
      name: 'Imported Workflow',
      description: '',
      stages: [],
      rules: {
        maxRepairIterations: 0,
        budgetCapCents: null,
        allowParallelSubagents: false,
        requireVerificationReceipt: false,
      },
      preset: false,
      active: false,
      createdAt: '2026-10-05T07:00:00.000Z',
    } satisfies HarnessDefinition),
    selectHarness: vi.fn().mockResolvedValue(undefined),
    deleteHarness: vi.fn().mockResolvedValue(undefined),
    listSkills: vi.fn().mockResolvedValue([
      {
        id: 'skill-1',
        name: 'Audit Skill',
        description: 'Code audit instructions',
        source: 'local',
        license: 'MIT',
        content: '# Audit',
        enabled: true,
        tags: ['audit'],
      } satisfies SkillDefinition,
    ]),
    importSkill: vi.fn().mockResolvedValue({
      id: 'skill-new',
      name: 'New Skill',
      description: '',
      source: 'imported',
      license: '',
      content: '# New',
      enabled: true,
      tags: [],
    } satisfies SkillDefinition),
    toggleSkill: vi.fn().mockResolvedValue({
      id: 'skill-1',
      name: 'Audit Skill',
      description: 'Code audit instructions',
      source: 'local',
      license: 'MIT',
      content: '# Audit',
      enabled: false,
      tags: ['audit'],
    } satisfies SkillDefinition),
    deleteSkill: vi.fn().mockResolvedValue(undefined),
    listPlugins: vi.fn().mockResolvedValue([
      {
        id: 'plugin-1',
        name: 'Git MCP',
        description: 'Local git operations',
        transport: 'stdio',
        command: 'mcp-git',
        args: [],
        env: { GIT_DIR: '/repo' },
        enabled: true,
        tools: [{ name: 'git_status', description: 'status', parametersJson: null }],
        source: 'local',
      } satisfies PluginDefinition,
    ]),
    installPlugin: vi.fn().mockResolvedValue({
      id: 'plugin-2',
      name: 'HTTP Pack',
      description: '',
      transport: 'http',
      command: null,
      args: [],
      env: {},
      enabled: true,
      tools: [],
      source: 'installed',
    } satisfies PluginDefinition),
    togglePlugin: vi.fn().mockResolvedValue({
      id: 'plugin-1',
      name: 'Git MCP',
      description: 'Local git operations',
      transport: 'stdio',
      command: 'mcp-git',
      args: [],
      env: {},
      enabled: false,
      tools: [],
      source: 'local',
    } satisfies PluginDefinition),
    configurePlugin: vi.fn().mockResolvedValue({
      id: 'plugin-1',
      name: 'Git MCP',
      description: 'Local git operations',
      transport: 'stdio',
      command: 'mcp-git',
      args: [],
      env: { API_TOKEN: '${secrets:TOK}' },
      enabled: true,
      tools: [],
      source: 'local',
    } satisfies PluginDefinition),
    removePlugin: vi.fn().mockResolvedValue(undefined),
    listIntegrations: vi.fn().mockResolvedValue([
      {
        id: 'github',
        name: 'GitHub',
        connected: true,
        configuredAt: '2026-10-05T07:00:00.000Z',
        details: null,
      } satisfies IntegrationStatus,
    ]),
    connectIntegration: vi.fn().mockResolvedValue({
      id: 'github',
      name: 'GitHub',
      connected: true,
      configuredAt: '2026-10-05T07:00:00.000Z',
      details: null,
    } satisfies IntegrationStatus),
    disconnectIntegration: vi.fn().mockResolvedValue({
      id: 'github',
      name: 'GitHub',
      connected: false,
      configuredAt: null,
      details: null,
    } satisfies IntegrationStatus),
    testIntegration: vi.fn().mockResolvedValue({ status: 'ok', message: 'GitHub connection OK' }),
    listRoutines: vi.fn().mockResolvedValue([
      {
        id: 'routine-1',
        name: 'Nightly Audit',
        description: 'Run lint and tests',
        schedule: { cron: '0 2 * * *' },
        state: 'idle',
        lastRunUnix: null,
      } satisfies Routine,
      {
        id: 'routine-2',
        name: 'Paused Task',
        description: 'Weekly cleanup',
        schedule: { intervalSeconds: 3600 },
        state: 'paused',
        lastRunUnix: null,
      } satisfies Routine,
    ]),
    getRoutine: vi.fn().mockResolvedValue({
      id: 'routine-1',
      name: 'Nightly Audit',
      description: 'Run lint and tests',
      schedule: { cron: '0 2 * * *' },
      state: 'idle',
      lastRunUnix: null,
    } satisfies Routine),
    runRoutineNow: vi.fn().mockResolvedValue({
      id: 'routine-1',
      name: 'Nightly Audit',
      description: 'Run lint and tests',
      schedule: { cron: '0 2 * * *' },
      state: 'running',
      lastRunUnix: null,
    } satisfies Routine),
    pauseRoutine: vi.fn().mockResolvedValue({
      id: 'routine-1',
      name: 'Nightly Audit',
      description: 'Run lint and tests',
      schedule: { cron: '0 2 * * *' },
      state: 'paused',
      lastRunUnix: null,
    } satisfies Routine),
    resumeRoutine: vi.fn().mockResolvedValue({
      id: 'routine-2',
      name: 'Paused Task',
      description: 'Weekly cleanup',
      schedule: { intervalSeconds: 3600 },
      state: 'idle',
      lastRunUnix: null,
    } satisfies Routine),
    listProjects: vi.fn().mockResolvedValue([
      {
        id: 'proj-1',
        name: 'Project One',
        createdAt: '2026-10-05T07:00:00.000Z',
        updatedAt: '2026-10-05T07:00:00.000Z',
      },
    ]),
    getProjectBudget: vi.fn().mockResolvedValue({
      totalBudgetUsd: 20,
      spentUsd: 5,
      remainingUsd: 15,
    }),
    setProjectBudget: vi.fn().mockResolvedValue(undefined),
    listCrashReports: vi.fn().mockResolvedValue([
      {
        id: 'crash-1',
        run_id: 'run-1',
        message: 'Unexpected preview exit',
        stack_trace: 'at preview.ts:10',
        occurred_at: 1764939300,
        sent: false,
      },
    ]),
    listStoreReviews: vi.fn().mockResolvedValue([
      {
        id: 'rev-1',
        store: 'play',
        rating: 5,
        body: 'Great experience',
        author: 'Noura',
        received_at: 1764939300,
      },
    ]),
    listRuns: vi.fn().mockResolvedValue([
      {
        id: 'run-1',
        projectId: 'proj-1',
        stage: 'code',
        status: 'running',
        startedAt: '2026-10-05T07:00:00.000Z',
        updatedAt: '2026-10-05T07:00:00.000Z',
      },
    ]),
    getBackendKit: vi.fn().mockResolvedValue({
      config: {
        kind: 'pocket_base',
        url: '',
        projectName: 'proj-1',
        enabledFeatures: ['auth'],
      },
      tables: [],
      rlsPolicies: [],
      storageBuckets: [],
      functions: [],
    }),
    setBackendKit: vi.fn().mockResolvedValue(undefined),
    exportBackend: vi.fn().mockResolvedValue('/tmp/warsha/backend-kit'),
    health: vi.fn().mockResolvedValue({ status: 'ok', version: '0.2.1' }),
    ...overrides,
  } as unknown as WarshaClient;
}

function renderSettings(
  initialPath = '/settings/general',
  client: WarshaClient | null = createMockClient(),
  mode: 'simple' | 'developers' = 'simple',
  locale: 'ar' | 'en' = 'ar'
) {
  return render(
    <ClientProvider client={client ?? undefined}>
      <CapabilitiesProvider
        initialCapabilities={{
          daemon: true,
          provider: true,
          runControls: false,
          devices: true,
          integrations: true,
          plugins: true,
          skills: true,
          harnesses: true,
          routines: true,
          preview: true,
          backend: true,
        }}
      >
        <I18nProvider initialLocale={locale}>
          <ThemeProvider initialTheme="light">
            <DensityProvider initialMode={mode}>
              <DataReadyProvider>
                <RouterProvider initialPath={initialPath}>
                  <RouteOutlet />
                </RouterProvider>
              </DataReadyProvider>
            </DensityProvider>
          </ThemeProvider>
        </I18nProvider>
      </CapabilitiesProvider>
    </ClientProvider>
  );
}

describe('SettingsPage (Slice 1)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows 6 primary sections and advanced toggle in Simple mode', async () => {
    renderSettings('/settings/general');
    await waitFor(() => expect(screen.getByTestId('settings-section-general')).toBeDefined());

    const nav = screen.getByRole('navigation');
    const links = nav.querySelectorAll('a[data-action="settings.nav.open"]');
    expect(links.length).toBe(6);

    const toggle = nav.querySelector('button[data-action="settings.advanced.toggle"]');
    expect(toggle).not.toBeNull();
    fireEvent.click(toggle as HTMLElement);

    const expandedLinks = nav.querySelectorAll('a[data-action="settings.nav.open"]');
    expect(expandedLinks.length).toBe(20);
  });

  it('shows all 20 nav sections immediately in Advanced mode', async () => {
    renderSettings('/settings/general', createMockClient(), 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-general')).toBeDefined());

    const nav = screen.getByRole('navigation');
    const links = nav.querySelectorAll('a[data-action="settings.nav.open"]');
    expect(links.length).toBe(20);
    expect(nav.querySelector('button[data-action="settings.advanced.toggle"]')).toBeNull();
  });

  it('renders a proper localized label for the settings search input without leaking raw keys', async () => {
    // In Arabic locale
    const { unmount } = renderSettings('/settings/general', createMockClient(), 'simple', 'ar');
    await waitFor(() => expect(screen.getByTestId('settings-section-general')).toBeDefined());

    const searchContainerAr = screen.getByTestId('settings-search-input');
    const labelAr = searchContainerAr.querySelector('label');
    expect(labelAr).not.toBeNull();
    expect(labelAr?.textContent).toBe('بحث في الإعدادات');
    expect(labelAr?.textContent).not.toBe('settings.search.label');

    unmount();

    // In English locale
    renderSettings('/settings/general', createMockClient(), 'simple', 'en');
    await waitFor(() => expect(screen.getByTestId('settings-section-general')).toBeDefined());

    const searchContainerEn = screen.getByTestId('settings-search-input');
    const labelEn = searchContainerEn.querySelector('label');
    expect(labelEn).not.toBeNull();
    expect(labelEn?.textContent).toBe('Search settings');
    expect(labelEn?.textContent).not.toBe('settings.search.label');
  });

  it('switches language, theme, mode and saves default budget in GeneralSection', async () => {
    const client = createMockClient();
    renderSettings('/settings/general', client, 'simple', 'ar');
    await waitFor(() => expect(screen.getByTestId('settings-section-general')).toBeDefined());

    const enBtn = document.querySelector('button[data-action="settings.language.set"][data-value="en"]');
    expect(enBtn).not.toBeNull();
    fireEvent.click(enBtn as HTMLElement);
    expect(document.documentElement.dir).toBe('ltr');

    const darkBtn = document.querySelector('button[data-action="settings.theme.set"][data-value="dark"]');
    expect(darkBtn).not.toBeNull();
    fireEvent.click(darkBtn as HTMLElement);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    const advBtn = document.querySelector('button[data-action="settings.mode-default.set"][data-value="advanced"]');
    expect(advBtn).not.toBeNull();
    fireEvent.click(advBtn as HTMLElement);
    expect(document.documentElement.getAttribute('data-mode')).toBe('developers');

    const budgetInput = screen.getByTestId('general-default-budget-input').querySelector('input') as HTMLInputElement;
    fireEvent.change(budgetInput, { target: { value: '25' } });

    const saveBtn = document.querySelector('button[data-action="settings.budget-default.save"]') as HTMLElement;
    fireEvent.click(saveBtn);

    // A plain set of the value (the mirror is the store without a Tauri shell), never a preference-score write.
    await waitFor(() => {
      expect(window.localStorage.getItem('warsha.default_budget_usd')).toBe('25');
    });
    expect(client.recordPreference).not.toHaveBeenCalled();
    window.localStorage.removeItem('warsha.default_budget_usd');
  });

  it('shows error banner and retries in GeneralSection when preferences.list fails', async () => {
    const listPreferences = vi
      .fn()
      .mockRejectedValueOnce(new Error('Pref load failed'))
      .mockResolvedValueOnce([]);
    const client = createMockClient({ listPreferences });

    renderSettings('/settings/general', client);
    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined());

    const callsBeforeRetry = listPreferences.mock.calls.length;
    const retryBtn = document.querySelector('button[data-action="settings.error.retry"]') as HTMLElement;
    fireEvent.click(retryBtn);

    // The retry reads again (the legacy fallback may ask more than one project) and the error clears.
    await waitFor(() => expect(listPreferences.mock.calls.length).toBeGreaterThan(callsBeforeRetry));
    await waitFor(() => expect(screen.getByTestId('settings-section-general')).toBeDefined());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('handles provider add (password key), test, fetch models, and remove dialog in ModelsSection', async () => {
    const client = createMockClient();
    renderSettings('/settings/models', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-models')).toBeDefined());

    // Open add dialog
    fireEvent.click(document.querySelector('button[data-action="settings.provider.add.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('add-provider-dialog')).toBeDefined());

    const keyInput = screen.getByTestId('provider-form-key').querySelector('input') as HTMLInputElement;
    expect(keyInput.type).toBe('password');

    fireEvent.change(screen.getByTestId('provider-form-name').querySelector('input') as HTMLInputElement, {
      target: { value: 'prov-new' },
    });
    fireEvent.change(keyInput, { target: { value: 'sk-secret-key' } });
    fireEvent.click(document.querySelector('button[data-action="settings.provider.add.save"]') as HTMLElement);

    await waitFor(() => {
      expect(client.addProvider).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'prov-new', key: 'sk-secret-key' })
      );
    });

    // Test & fetch models
    fireEvent.click(document.querySelector('button[data-action="settings.provider.test"]') as HTMLElement);
    await waitFor(() => expect(client.testProvider).toHaveBeenCalledWith('prov-alpha'));

    fireEvent.click(document.querySelector('button[data-action="settings.provider.models.fetch"]') as HTMLElement);
    await waitFor(() => expect(client.checkProviderModels).toHaveBeenCalledWith('prov-alpha'));

    // Remove provider via Dialog
    fireEvent.click(document.querySelector('button[data-action="settings.provider.remove.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('remove-provider-dialog')).toBeDefined());
    fireEvent.click(document.querySelector('button[data-action="settings.provider.remove.confirm"]') as HTMLElement);
    await waitFor(() => expect(client.removeProvider).toHaveBeenCalledWith('prov-alpha'));
  });

  it('handles custom model add/remove dialog and role routing in ModelsSection', async () => {
    const client = createMockClient();
    renderSettings('/settings/models', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-models')).toBeDefined());

    fireEvent.change(screen.getByTestId('custom-model-id-input').querySelector('input') as HTMLInputElement, {
      target: { value: 'custom-m1' },
    });
    fireEvent.click(document.querySelector('button[data-action="settings.model.add"]') as HTMLElement);
    await waitFor(() => expect(client.addCustomModel).toHaveBeenCalledWith('prov-alpha', 'custom-m1', undefined));

    fireEvent.click(document.querySelector('button[data-action="settings.model.remove.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('remove-model-dialog')).toBeDefined());
    fireEvent.click(document.querySelector('button[data-action="settings.model.remove.confirm"]') as HTMLElement);
    await waitFor(() => expect(client.removeCustomModel).toHaveBeenCalledWith('prov-alpha', 'model-one'));

    // Role route save
    fireEvent.click(document.querySelector('button[data-action="settings.role.route.set"]') as HTMLElement);
    await waitFor(() => expect(client.setRoleConfig).toHaveBeenCalled());
  });

  it('handles pairing QR dialog and device revoke confirmation in DevicesSection', async () => {
    const client = createMockClient();
    renderSettings('/settings/devices', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-devices')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.device.pair.start"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('device-pair-dialog')).toBeDefined());
    fireEvent.click(document.querySelector('button[data-action="settings.dialog.cancel"]') as HTMLElement);

    fireEvent.click(document.querySelector('button[data-action="settings.device.revoke.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('device-revoke-dialog')).toBeDefined());
    fireEvent.click(document.querySelector('button[data-action="settings.device.revoke.confirm"]') as HTMLElement);
    await waitFor(() => expect(client.removeDevice).toHaveBeenCalledWith('dev-1'));
  });

  it('toggles run-steering authority for an active paired device in DevicesSection', async () => {
    const client = createMockClient({
      listDevices: vi.fn().mockResolvedValue([
        {
          id: 'dev-1' as DeviceId,
          name: 'Phone Alpha',
          pairedAt: '2026-10-05T07:00:00.000Z',
          lastSeen: '2026-10-05T07:10:00.000Z',
          revoked: false,
          canSteer: false,
        },
      ]),
    });
    renderSettings('/settings/devices', client);
    await waitFor(() => expect(screen.getByTestId('device-steer-toggle-dev-1')).toBeDefined());

    fireEvent.click(screen.getByTestId('device-steer-toggle-dev-1'));
    await waitFor(() => expect(client.setDeviceCanSteer).toHaveBeenCalledWith('dev-1', true));
  });

  it('renders empty state when no devices are paired in DevicesSection', async () => {
    const client = createMockClient({ listDevices: vi.fn().mockResolvedValue([]) });
    renderSettings('/settings/devices', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-devices')).toBeDefined());
    expect(document.querySelector('.w-empty-state')).not.toBeNull();
  });

  it('renders health info and supports refresh and copy in AboutSection', async () => {
    const client = createMockClient({
      health: vi.fn().mockResolvedValue({ status: 'ok', version: '0.3.0', uptimeSeconds: 125 }),
    });
    renderSettings('/settings/about', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-about')).toBeDefined());
    // renderSettings defaults locale 'ar'; 125s is '2د 5ث', not the English '2m 5s'.
    await waitFor(() => expect(screen.getByText('2د 5ث')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.about.health.refresh"]') as HTMLElement);
    await waitFor(() => expect(client.health).toHaveBeenCalled());

    fireEvent.click(document.querySelector('button[data-action="settings.about.copy"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('.w-banner--success')).not.toBeNull());
  });

  it('handles workflow import, select, view dialog, and delete dialog in WorkflowsSection', async () => {
    const client = createMockClient();
    renderSettings('/settings/workflows', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-workflows')).toBeDefined());

    const importArea = screen.getByTestId('workflow-import-textarea').querySelector('textarea') as HTMLTextAreaElement;
    fireEvent.change(importArea, { target: { value: '{"id":"wf-new","name":"Imported"}' } });
    fireEvent.click(document.querySelector('button[data-action="settings.harness.import"]') as HTMLElement);
    await waitFor(() => expect(client.importHarness).toHaveBeenCalled());

    fireEvent.click(document.querySelector('button[data-action="settings.harness.select"]') as HTMLElement);
    await waitFor(() => expect(client.selectHarness).toHaveBeenCalledWith('wf-1'));

    fireEvent.click(document.querySelector('button[data-action="settings.harness.view"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('workflow-view-dialog')).toBeDefined());
    fireEvent.click(document.querySelector('button[data-action="settings.dialog.cancel"]') as HTMLElement);

    fireEvent.click(document.querySelector('button[data-action="settings.harness.delete.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('workflow-delete-dialog')).toBeDefined());
    fireEvent.click(document.querySelector('button[data-action="settings.harness.delete.confirm"]') as HTMLElement);
    await waitFor(() => expect(client.deleteHarness).toHaveBeenCalledWith('wf-1'));
  });

  it('handles skill import, toggle, and delete dialog in SkillsSection', async () => {
    const client = createMockClient();
    renderSettings('/settings/skills', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-skills')).toBeDefined());

    fireEvent.change(screen.getByTestId('skill-import-name').querySelector('input') as HTMLInputElement, {
      target: { value: 'skill-new' },
    });
    fireEvent.change(screen.getByTestId('skill-import-content').querySelector('textarea') as HTMLTextAreaElement, {
      target: { value: '# Skill Instructions' },
    });
    fireEvent.click(document.querySelector('button[data-action="settings.skill.import"]') as HTMLElement);
    await waitFor(() => expect(client.importSkill).toHaveBeenCalledWith('# Skill Instructions', 'skill-new'));

    fireEvent.click(document.querySelector('button[data-action="settings.skill.toggle"]') as HTMLElement);
    await waitFor(() => expect(client.toggleSkill).toHaveBeenCalledWith('skill-1', false));

    fireEvent.click(document.querySelector('button[data-action="settings.skill.delete.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('skill-delete-dialog')).toBeDefined());
    fireEvent.click(document.querySelector('button[data-action="settings.skill.delete.confirm"]') as HTMLElement);
    await waitFor(() => expect(client.deleteSkill).toHaveBeenCalledWith('skill-1'));
  });

  it('handles plugin install, toggle, configure dialog, and remove dialog in PluginsSection', async () => {
    const client = createMockClient();
    renderSettings('/settings/plugins', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-plugins')).toBeDefined());

    fireEvent.change(screen.getByTestId('plugin-install-textarea').querySelector('textarea') as HTMLTextAreaElement, {
      target: { value: '{"id":"plugin-2"}' },
    });
    fireEvent.click(document.querySelector('button[data-action="settings.plugin.install"]') as HTMLElement);
    await waitFor(() => expect(client.installPlugin).toHaveBeenCalledWith('{"id":"plugin-2"}'));

    fireEvent.click(document.querySelector('button[data-action="settings.plugin.toggle"]') as HTMLElement);
    await waitFor(() => expect(client.togglePlugin).toHaveBeenCalledWith('plugin-1', false));

    fireEvent.click(document.querySelector('button[data-action="settings.plugin.configure.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('plugin-configure-dialog')).toBeDefined());
    const envValInput = screen.getByTestId('plugin-env-val-input').querySelector('input') as HTMLInputElement;
    expect(envValInput.type).toBe('password');
    fireEvent.change(screen.getByTestId('plugin-env-key-input').querySelector('input') as HTMLInputElement, {
      target: { value: 'API_TOKEN' },
    });
    fireEvent.change(envValInput, { target: { value: '${secrets:TOK}' } });
    fireEvent.click(document.querySelector('button[data-action="settings.plugin.configure.save"]') as HTMLElement);
    await waitFor(() => expect(client.configurePlugin).toHaveBeenCalled());

    fireEvent.click(document.querySelector('button[data-action="settings.plugin.remove.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('plugin-remove-dialog')).toBeDefined());
    fireEvent.click(document.querySelector('button[data-action="settings.plugin.remove.confirm"]') as HTMLElement);
    await waitFor(() => expect(client.removePlugin).toHaveBeenCalledWith('plugin-1'));
  });

  it('shows GitHub browser code immediately and polls to connected without exposing tokens', async () => {
    const client = createMockClient({
      githubLogin: vi.fn().mockResolvedValue({ user_code: 'TEST-CODE', verification_uri: 'https://github.com/login/device', expires_in: 600, interval: 0.01 }),
      githubPoll: vi.fn().mockResolvedValue({ status: 'connected' }),
    });
    renderSettings('/settings/integrations', client, 'developers', 'en');
    fireEvent.click(await screen.findByRole('button', { name: 'Log in with GitHub' }));
    await screen.findByText('TEST-CODE');
    expect(screen.getByRole('link', { name: 'Open GitHub authorization' }).getAttribute('href')).toBe('https://github.com/login/device');
    await waitFor(() => expect(client.githubPoll).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText('TEST-CODE')).toBeNull());
    expect(client.connectIntegration).not.toHaveBeenCalled();
  });

  it('handles integration connect dialog, test, and disconnect dialog in IntegrationsSection', async () => {
    const client = createMockClient();
    renderSettings('/settings/integrations', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-integrations')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.integration.connect.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('integration-connect-dialog')).toBeDefined());

    const tokenInput = screen.getByTestId('integration-token-input').querySelector('input') as HTMLInputElement;
    expect(tokenInput.type).toBe('password');
    fireEvent.change(screen.getByTestId('integration-id-input').querySelector('input') as HTMLInputElement, {
      target: { value: 'github' },
    });
    fireEvent.change(tokenInput, { target: { value: 'ghp-secret-token' } });
    fireEvent.click(document.querySelector('button[data-action="settings.integration.connect"]') as HTMLElement);
    await waitFor(() => expect(client.connectIntegration).toHaveBeenCalledWith('github', expect.objectContaining({ token: 'ghp-secret-token' })));

    fireEvent.click(document.querySelector('button[data-action="settings.integration.test"]') as HTMLElement);
    await waitFor(() => expect(client.testIntegration).toHaveBeenCalledWith('github'));

    fireEvent.click(document.querySelector('button[data-action="settings.integration.disconnect.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('integration-disconnect-dialog')).toBeDefined());
    fireEvent.click(document.querySelector('button[data-action="settings.integration.disconnect"]') as HTMLElement);
    await waitFor(() => expect(client.disconnectIntegration).toHaveBeenCalledWith('github'));
  });

  it('handles routine run-now, pause, resume, and view dialog in RoutinesSection', async () => {
    const client = createMockClient();
    renderSettings('/settings/routines', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-routines')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.routine.run-now"]') as HTMLElement);
    await waitFor(() => expect(client.runRoutineNow).toHaveBeenCalledWith('routine-1'));

    fireEvent.click(document.querySelector('button[data-action="settings.routine.pause"]:not([disabled])') as HTMLElement);
    await waitFor(() => expect(client.pauseRoutine).toHaveBeenCalledWith('routine-1'));

    fireEvent.click(document.querySelector('button[data-action="settings.routine.resume"]:not([disabled])') as HTMLElement);
    await waitFor(() => expect(client.resumeRoutine).toHaveBeenCalledWith('routine-2'));

    fireEvent.click(document.querySelector('button[data-action="settings.routine.view"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('routine-view-dialog')).toBeDefined());
  });

  it('handles project budget save in BudgetsSection', async () => {
    const client = createMockClient();
    renderSettings('/settings/budgets', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-budgets')).toBeDefined());

    const input = screen.getByTestId('project-budget-input-proj-1').querySelector('input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '35' } });
    fireEvent.click(document.querySelector('button[data-action="settings.budget.save"]') as HTMLElement);
    await waitFor(() => expect(client.setProjectBudget).toHaveBeenCalledWith('proj-1', 3500));
  });

  it('handles crash filter, crash copy, and reviews filter in PostLaunchSection', async () => {
    const client = createMockClient();
    renderSettings('/settings/postlaunch', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-postlaunch')).toBeDefined());

    fireEvent.change(screen.getByTestId('postlaunch-run-filter-input').querySelector('input') as HTMLInputElement, {
      target: { value: 'run-1' },
    });
    fireEvent.click(document.querySelector('button[data-action="settings.crashes.filter"]') as HTMLElement);
    await waitFor(() => expect(client.listCrashReports).toHaveBeenCalledWith('run-1'));

    fireEvent.click(document.querySelector('button[data-action="settings.crash.copy"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('.w-banner--success')).not.toBeNull());

    fireEvent.change(screen.getByTestId('postlaunch-store-select').querySelector('select') as HTMLSelectElement, {
      target: { value: 'play' },
    });
    fireEvent.click(document.querySelector('button[data-action="settings.reviews.filter"]') as HTMLElement);
    await waitFor(() => expect(client.listStoreReviews).toHaveBeenCalledWith('play'));
  });

  it('handles backend kind set, feature toggle, and export in BackendSection', async () => {
    const client = createMockClient();
    renderSettings('/settings/backend', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-backend')).toBeDefined());

    const supabaseBtn = document.querySelector('button[data-action="settings.backend.kind.set"][data-value="supabase"]') as HTMLElement;
    fireEvent.click(supabaseBtn);
    await waitFor(() => expect(client.setBackendKit).toHaveBeenCalled());

    const featureBtn = document.querySelector('button[data-action="settings.backend.feature.toggle"][data-value="auth"]') as HTMLElement;
    fireEvent.click(featureBtn);
    await waitFor(() => expect(client.setBackendKit).toHaveBeenCalled());

    fireEvent.click(document.querySelector('button[data-action="settings.backend.export"]') as HTMLElement);
    await waitFor(() => expect(client.exportBackend).toHaveBeenCalled());
  });

  it('validates budget input in GeneralSection and refuses zero or non-numeric values', async () => {
    const client = createMockClient();
    renderSettings('/settings/general', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-general')).toBeDefined());

    const budgetInput = screen.getByTestId('general-default-budget-input').querySelector('input') as HTMLInputElement;
    fireEvent.change(budgetInput, { target: { value: '-5' } });

    const saveBtn = document.querySelector('button[data-action="settings.budget-default.save"]') as HTMLElement;
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(screen.getByText(/أدخل قيمة رقمية موجبة صالحة|Enter a valid positive number/)).toBeDefined();
    });
    expect(client.recordPreference).not.toHaveBeenCalled();
  });

  it('validates provider form in ModelsSection and refuses empty name or key with localized messages', async () => {
    const client = createMockClient();
    renderSettings('/settings/models', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-models')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.provider.add.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('add-provider-dialog')).toBeDefined());

    // Both empty: shows required message
    fireEvent.click(document.querySelector('button[data-action="settings.provider.add.save"]') as HTMLElement);
    await waitFor(() => {
      expect(document.querySelector('.w-banner--danger')).not.toBeNull();
      expect(screen.getByText(/يرجى إدخال اسم المزوّد ومفتاح API\.|Please enter provider name and API key\./)).toBeDefined();
    });
    expect(client.addProvider).not.toHaveBeenCalled();

    // Name filled, key empty: shows key_required message
    fireEvent.change(screen.getByTestId('provider-form-name').querySelector('input') as HTMLInputElement, {
      target: { value: 'my-custom-provider' },
    });
    fireEvent.click(document.querySelector('button[data-action="settings.provider.add.save"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/يرجى إدخال مفتاح API\.|Please enter an API key\./)).toBeDefined();
    });
    expect(client.addProvider).not.toHaveBeenCalled();

    // Key filled, name empty: shows name_required message
    fireEvent.change(screen.getByTestId('provider-form-name').querySelector('input') as HTMLInputElement, {
      target: { value: '' },
    });
    fireEvent.change(screen.getByTestId('provider-form-key').querySelector('input') as HTMLInputElement, {
      target: { value: 'sk-secret-key-123' },
    });
    fireEvent.click(document.querySelector('button[data-action="settings.provider.add.save"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/يرجى إدخال اسم المزوّد\.|Please enter a provider name\./)).toBeDefined();
    });
    expect(client.addProvider).not.toHaveBeenCalled();
    expect(screen.getByTestId('add-provider-dialog')).toBeDefined();
  });

  it('persists provider and reloads provider list on successful add in ModelsSection', async () => {
    const listProviders = vi.fn().mockResolvedValue([
      { name: 'prov-alpha', kind: 'openai', enabled: true },
      { name: 'prov-beta', kind: 'deepseek', enabled: true },
    ]);
    const addProvider = vi.fn().mockResolvedValue({ name: 'prov-beta', kind: 'deepseek', enabled: true });
    const client = createMockClient({
      listProviders,
      addProvider,
    });
    renderSettings('/settings/models', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-models')).toBeDefined());
    const initialCalls = listProviders.mock.calls.length;

    fireEvent.click(document.querySelector('button[data-action="settings.provider.add.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('add-provider-dialog')).toBeDefined());

    fireEvent.change(screen.getByTestId('provider-form-name').querySelector('input') as HTMLInputElement, {
      target: { value: 'prov-beta' },
    });
    fireEvent.change(screen.getByTestId('provider-form-key').querySelector('input') as HTMLInputElement, {
      target: { value: 'sk-deepseek-key' },
    });
    fireEvent.click(document.querySelector('button[data-action="settings.provider.add.save"]') as HTMLElement);

    await waitFor(() => {
      expect(addProvider).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'prov-beta', key: 'sk-deepseek-key' })
      );
      expect(listProviders.mock.calls.length).toBeGreaterThan(initialCalls);
      expect(screen.queryByTestId('add-provider-dialog')).toBeNull();
    });
  });

  it('surfaces daemon error on dialog banner when addProvider fails and keeps dialog open', async () => {
    const client = createMockClient({
      addProvider: vi.fn().mockRejectedValue(new Error('RPC error -32603: connection refused to daemon')),
    });
    renderSettings('/settings/models', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-models')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.provider.add.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('add-provider-dialog')).toBeDefined());

    fireEvent.change(screen.getByTestId('provider-form-name').querySelector('input') as HTMLInputElement, {
      target: { value: 'failing-prov' },
    });
    fireEvent.change(screen.getByTestId('provider-form-key').querySelector('input') as HTMLInputElement, {
      target: { value: 'sk-fail' },
    });
    fireEvent.click(document.querySelector('button[data-action="settings.provider.add.save"]') as HTMLElement);

    await waitFor(() => {
      expect(screen.getByTestId('add-provider-dialog')).toBeDefined();
      expect(screen.getByText(/connection refused to daemon/)).toBeDefined();
    });
    expect(client.addProvider).toHaveBeenCalled();
  });

  it('surfaces localized error on dialog when client is not connected', async () => {
    renderSettings('/settings/models', null);
    await waitFor(() => expect(screen.getByTestId('settings-section-models')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.provider.add.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('add-provider-dialog')).toBeDefined());

    fireEvent.change(screen.getByTestId('provider-form-name').querySelector('input') as HTMLInputElement, {
      target: { value: 'orphan-prov' },
    });
    fireEvent.change(screen.getByTestId('provider-form-key').querySelector('input') as HTMLInputElement, {
      target: { value: 'sk-orphan' },
    });
    fireEvent.click(document.querySelector('button[data-action="settings.provider.add.save"]') as HTMLElement);

    await waitFor(() => {
      expect(screen.getByTestId('add-provider-dialog')).toBeDefined();
      expect(screen.getByText(/العميل غير متصل بالخادم\.|Daemon client is not connected\./)).toBeDefined();
    });
  });

  it('validates custom model form in ModelsSection and refuses empty model ID', async () => {
    const client = createMockClient();
    renderSettings('/settings/models', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-models')).toBeDefined());

    fireEvent.change(screen.getByTestId('custom-model-id-input').querySelector('input') as HTMLInputElement, {
      target: { value: '' },
    });
    fireEvent.click(document.querySelector('button[data-action="settings.model.add"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/يرجى تحديد المزوّد وإدخال معرّف النموذج|Please select a provider and enter a model ID/)).toBeDefined();
    });
    expect(client.addCustomModel).not.toHaveBeenCalled();
  });

  it('renders EmptyState in ModelsSection when provider list is empty', async () => {
    const client = createMockClient({ listProviders: vi.fn().mockResolvedValue([]) });
    renderSettings('/settings/models', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-models')).toBeDefined());
    expect(document.querySelector('.w-empty-state')).not.toBeNull();
  });

  it('handles provider test failure in ModelsSection', async () => {
    const client = createMockClient({ testProvider: vi.fn().mockRejectedValue(new Error('Connection refused')) });
    renderSettings('/settings/models', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-models')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.provider.test"]') as HTMLElement);
    await waitFor(() => expect(client.testProvider).toHaveBeenCalledWith('prov-alpha'));
    await waitFor(() => {
      expect(screen.getByText(/فشل الاختبار|Test failed/)).toBeDefined();
    });
  });

  it('renders error banner and retries in DevicesSection when listDevices fails', async () => {
    const listDevices = vi.fn().mockRejectedValueOnce(new Error('Device read failed')).mockResolvedValueOnce([]);
    const client = createMockClient({ listDevices });
    renderSettings('/settings/devices', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-devices')).toBeDefined());

    const retryBtn = document.querySelector('button[data-action="settings.error.retry"]') as HTMLElement;
    expect(retryBtn).not.toBeNull();
    fireEvent.click(retryBtn);
    await waitFor(() => expect(listDevices).toHaveBeenCalledTimes(2));
  });

  it('displays loopback warning in DevicesSection QR pairing dialog', async () => {
    const client = createMockClient();
    renderSettings('/settings/devices', client);
    await waitFor(() => expect(screen.getByTestId('settings-section-devices')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.device.pair.start"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('device-pair-dialog')).toBeDefined());
    expect(document.querySelector('.w-banner--info')).not.toBeNull();
  });

  it('validates workflow import in WorkflowsSection and refuses empty content', async () => {
    const client = createMockClient();
    renderSettings('/settings/workflows', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-workflows')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.harness.import"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/أدخل تعريف مسار العمل بصيغة JSON أولًا|Enter the workflow definition in JSON first/)).toBeDefined();
    });
    expect(client.importHarness).not.toHaveBeenCalled();
  });

  it('renders EmptyState in WorkflowsSection when harnesses list is empty', async () => {
    const client = createMockClient({ listHarnesses: vi.fn().mockResolvedValue([]) });
    renderSettings('/settings/workflows', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-workflows')).toBeDefined());
    expect(document.querySelector('.w-empty-state')).not.toBeNull();
  });

  it('validates skill import in SkillsSection and refuses empty content', async () => {
    const client = createMockClient();
    renderSettings('/settings/skills', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-skills')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.skill.import"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/أدخل محتوى المهارة أولًا|Enter the skill content first/)).toBeDefined();
    });
    expect(client.importSkill).not.toHaveBeenCalled();
  });

  it('renders EmptyState in SkillsSection when skills list is empty', async () => {
    const client = createMockClient({ listSkills: vi.fn().mockResolvedValue([]) });
    renderSettings('/settings/skills', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-skills')).toBeDefined());
    expect(document.querySelector('.w-empty-state')).not.toBeNull();
  });

  it('validates plugin install in PluginsSection and refuses empty manifest', async () => {
    const client = createMockClient();
    renderSettings('/settings/plugins', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-plugins')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.plugin.install"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/أدخل بيان الإضافة بصيغة JSON أولًا|Enter the plugin manifest in JSON first/)).toBeDefined();
    });
    expect(client.installPlugin).not.toHaveBeenCalled();
  });

  it('renders EmptyState in PluginsSection when plugins list is empty', async () => {
    const client = createMockClient({ listPlugins: vi.fn().mockResolvedValue([]) });
    renderSettings('/settings/plugins', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-plugins')).toBeDefined());
    expect(document.querySelector('.w-empty-state')).not.toBeNull();
  });

  it('validates integration connect in IntegrationsSection and refuses empty id', async () => {
    const client = createMockClient();
    renderSettings('/settings/integrations', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-integrations')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.integration.connect.open"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('integration-connect-dialog')).toBeDefined());

    fireEvent.click(document.querySelector('button[data-action="settings.integration.connect"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/يرجى إدخال معرّف التكامل|Please enter the integration ID/)).toBeDefined();
    });
    expect(client.connectIntegration).not.toHaveBeenCalled();
  });

  it('renders EmptyState in IntegrationsSection when integrations list is empty', async () => {
    const client = createMockClient({ listIntegrations: vi.fn().mockResolvedValue([]) });
    renderSettings('/settings/integrations', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-integrations')).toBeDefined());
    expect(document.querySelector('.w-empty-state')).not.toBeNull();
  });

  it('renders EmptyState in RoutinesSection when routines list is empty', async () => {
    const client = createMockClient({ listRoutines: vi.fn().mockResolvedValue([]) });
    renderSettings('/settings/routines', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-routines')).toBeDefined());
    expect(document.querySelector('.w-empty-state')).not.toBeNull();
  });

  it('renders EmptyState in BudgetsSection when projects list is empty', async () => {
    const client = createMockClient({ listProjects: vi.fn().mockResolvedValue([]) });
    renderSettings('/settings/budgets', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-budgets')).toBeDefined());
    expect(document.querySelector('.w-empty-state')).not.toBeNull();
  });

  it('renders EmptyState in PostLaunchSection when crashes list is empty', async () => {
    const client = createMockClient({ listCrashReports: vi.fn().mockResolvedValue([]), listStoreReviews: vi.fn().mockResolvedValue([]) });
    renderSettings('/settings/postlaunch', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-postlaunch')).toBeDefined());
    expect(document.querySelector('.w-empty-state')).not.toBeNull();
  });

  it('renders EmptyState in BackendSection when runs list is empty', async () => {
    const client = createMockClient({ listProjects: vi.fn().mockResolvedValue([]), listRuns: vi.fn().mockResolvedValue([]) });
    renderSettings('/settings/backend', client, 'developers');
    await waitFor(() => expect(screen.getByTestId('settings-section-backend')).toBeDefined());
    expect(document.querySelector('.w-empty-state')).not.toBeNull();
  });

  it('N2b proving test: Settings sidebar renders export section with resolved catalog label in en and ar', async () => {
    const client = createMockClient();
    const { unmount } = renderSettings('/settings/export', client, 'developers', 'en');

    await waitFor(() => {
      const exportLink = document.querySelector('a[href="#/settings/export"]');
      expect(exportLink).not.toBeNull();
      expect(exportLink?.textContent).toContain('Export settings');
    });

    // Does not leak literal key
    expect(screen.queryByText('settings.section.export')).toBeNull();

    unmount();

    // Arabic locale
    renderSettings('/settings/export', client, 'developers', 'ar');

    await waitFor(() => {
      const exportLink = document.querySelector('a[href="#/settings/export"]');
      expect(exportLink).not.toBeNull();
      expect(exportLink?.textContent).toContain('تصدير الإعدادات');
    });

    expect(screen.queryByText('settings.section.export')).toBeNull();
  });
});
