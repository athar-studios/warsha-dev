import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  CustomModelRecord,
  GateSummary,
  Preference,
  ProjectId,
  ProjectSummary,
  RoleRouting,
  RunId,
  RunSummary,
  WarshaClient,
} from '@warsha/client';
import { createClient } from '@warsha/client';
import { I18nProvider } from '@warsha/i18n/v3';
import { useRadioGeometryFallback } from '@warsha/ui/v3';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CapabilitiesProvider } from '../../app/CapabilitiesContext';
import { ClientProvider } from '../../app/ClientContext';
import { DataReadyProvider, useDataReady } from '../../app/DataReadyContext';
import { DensityProvider } from '../../app/DensityContext';
import { clearToastListeners, subscribeToast } from '../../app/toast';
import { clearInterviewEntry, hasInterviewEntry } from '../../data/interviewEntry';
import { matchRoute, RouterProvider, useRoute } from '../../router';

import HomePage, {
  buildNeedsYou,
  projectDecisionRows,
  computeMiniSegments,
  computeProjectStatus,
  deriveProjectName,
  NewProjectDialog,
  findCoordinatorModel,
  findDefaultBudget,
} from './index';

function RouteInspector(): React.ReactElement {
  useRadioGeometryFallback();
  const { pathname } = useRoute();
  return <div data-testid="route-inspector">{pathname}</div>;
}

function ReadyInspector(): React.ReactElement {
  const { isReady } = useDataReady();
  return <div data-testid="ready-inspector">{String(isReady)}</div>;
}

const SAMPLE_PROJECTS: ProjectSummary[] = [
  {
    id: 'proj-1' as ProjectId,
    name: 'متجر ورشة',
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-02T09:00:00.000Z',
  },
  {
    id: 'proj-2' as ProjectId,
    name: 'Warsha Store',
    createdAt: '2026-10-03T08:00:00.000Z',
    updatedAt: '2026-10-04T09:00:00.000Z',
  },
];

const SAMPLE_RUNS_P1: RunSummary[] = [
  {
    id: 'run-1' as RunId,
    projectId: 'proj-1' as ProjectId,
    stage: 'code',
    status: 'running',
    runMode: 'agent',
    startedAt: '2026-10-02T08:00:00.000Z',
    updatedAt: '2026-10-02T09:00:00.000Z',
  },
];

const SAMPLE_RUNS_P2: RunSummary[] = [
  {
    id: 'run-2' as RunId,
    projectId: 'proj-2' as ProjectId,
    stage: 'gate_a',
    status: 'awaiting_gate',
    runMode: 'agent',
    startedAt: '2026-10-04T08:00:00.000Z',
    updatedAt: '2026-10-04T09:00:00.000Z',
  },
];

const SAMPLE_ROLES: RoleRouting[] = [
  {
    role: 'intake',
    targets: [{ provider_id: 'open_router', model_id: 'openai/gpt-5', weight: 100 }],
    fallback_enabled: true,
    daily_spend_cap_cents: null,
    budget_cents_per_run: 500,
  },
];

const SAMPLE_MODELS: CustomModelRecord[] = [
  {
    provider: 'open_router',
    modelId: 'openai/gpt-5',
    displayName: 'GPT 5 Coordinator',
    contextWindow: 128000,
    enabled: true,
  },
];

const SAMPLE_PREFS: Preference[] = [
  {
    key: 'default_budget_usd',
    score: 25,
    evidenceCount: 1,
    lastUpdated: 1700000000,
  },
];

function makeMockClient(overrides: Partial<WarshaClient> = {}): WarshaClient {
  const createdProject: ProjectSummary = {
    id: 'proj-created' as ProjectId,
    name: 'New Project',
    createdAt: '2026-10-05T08:00:00.000Z',
    updatedAt: '2026-10-05T08:00:00.000Z',
  };
  const startedRun: RunSummary = {
    id: 'run-created' as RunId,
    projectId: 'proj-created' as ProjectId,
    stage: 'idea',
    status: 'running',
    runMode: 'agent',
    startedAt: '2026-10-05T08:00:00.000Z',
    updatedAt: '2026-10-05T08:00:00.000Z',
  };

  return {
    health: vi.fn().mockResolvedValue({ status: 'ok', version: '0.2.1' }),
    listProviders: vi
      .fn()
      .mockResolvedValue([{ name: 'open_router', kind: 'open_router', enabled: true }]),
    listProjects: vi.fn().mockResolvedValue(SAMPLE_PROJECTS),
    listRuns: vi.fn().mockImplementation(async (projectId: string) => {
      if (projectId === 'proj-1') return SAMPLE_RUNS_P1;
      if (projectId === 'proj-2') return SAMPLE_RUNS_P2;
      return [];
    }),
    getGates: vi.fn().mockImplementation(async (runId: string): Promise<GateSummary[]> => {
      if (runId === 'run-2') {
        return [
          { stage: 'gate_a', state: { state: 'pending' } },
          { stage: 'gate_b', state: { state: 'pending' } },
        ];
      }
      return [];
    }),
    listRoleRoutings: vi.fn().mockResolvedValue(SAMPLE_ROLES),
    listCustomModels: vi.fn().mockResolvedValue(SAMPLE_MODELS),
    listPreferences: vi.fn().mockResolvedValue(SAMPLE_PREFS),
    recordPreference: vi.fn().mockResolvedValue(SAMPLE_PREFS),
    createProject: vi.fn().mockResolvedValue(createdProject),
    setProjectBudget: vi.fn().mockResolvedValue(undefined),
    startRun: vi.fn().mockResolvedValue(startedRun),
    restaffStaffing: vi.fn().mockResolvedValue(null),
    getGithubStatus: vi.fn().mockResolvedValue({ configured: false, source: null }),
    repoStatus: vi.fn().mockResolvedValue({ exists: false, isRepo: false, hasHead: false }),
    prepareExistingFolder: vi.fn(async (path: string) => ({ repoPath: path })),
    prepareProjectFolder: vi.fn().mockResolvedValue({ repoPath: '/tmp/prepared-projects/my-app' }),
    cloneProjectRepo: vi.fn().mockResolvedValue({
      repoPath: '/tmp/cloned/warsha-repo',
      repoUrl: 'https://github.com/acme/warsha-repo',
    }),
    createGithubRepo: vi.fn().mockResolvedValue({
      repoPath: '/tmp/github/new-repo',
      repoUrl: 'https://github.com/acme/new-repo',
      fullName: 'acme/new-repo',
      htmlUrl: 'https://github.com/acme/new-repo',
    }),
    ...overrides,
  } as unknown as WarshaClient;
}

async function renderHome(
  options: {
    client?: WarshaClient | null;
    locale?: 'ar' | 'en';
    mode?: 'simple' | 'developers';
    providerAvailable?: boolean;
    initialPath?: string;
  } = {}
) {
  const {
    client = makeMockClient(),
    locale = 'ar',
    mode = 'simple',
    providerAvailable = true,
    initialPath = '/',
  } = options;

  let utils!: ReturnType<typeof render>;
  await act(async () => {
    utils = render(
      <ClientProvider client={client}>
        <CapabilitiesProvider
          client={client ?? undefined}
          initialCapabilities={{
            daemon: true,
            provider: providerAvailable,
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
            <DensityProvider initialMode={mode}>
              <DataReadyProvider>
                <RouterProvider initialPath={initialPath}>
                  <RouteInspector />
                  <ReadyInspector />
                  <HomePage />
                </RouterProvider>
              </DataReadyProvider>
            </DensityProvider>
          </I18nProvider>
        </CapabilitiesProvider>
      </ClientProvider>
    );
    await Promise.resolve();
  });

  return { ...utils, client };
}

describe('unavailable daemon submission', () => {
  // CHARACTERIZATION TEST: this test passes on OLD code too — it does NOT prove a regression fix.
  it('shows an error banner when the daemon rejects Start with 401', async () => {
    const client = makeMockClient({
      createProject: vi.fn().mockRejectedValue(new Error('HTTP 401 Unauthorized')),
    });
    await renderHome({ client, locale: 'en' });
    fireEvent.change(document.getElementById('home-idea-input') as HTMLTextAreaElement, {
      target: { value: 'Build a tiny todo app' },
    });
    const start = screen.getByTestId('home-start-button');
    fireEvent.pointerDown(start, { button: 0 });
    fireEvent.pointerUp(start, { button: 0 });
    fireEvent.click(start, { detail: 1 });
    await waitFor(() => expect(screen.getByTestId('home-composer-error')).toHaveTextContent(/401/));
    expect(client.createProject).toHaveBeenCalledTimes(1);
    expect(client.startRun).not.toHaveBeenCalled();
  });

  it('shows a composer banner when Start is invoked without a client', async () => {
    await renderHome({ client: null, locale: 'en', providerAvailable: true });
    fireEvent.change(document.getElementById('home-idea-input') as HTMLTextAreaElement, {
      target: { value: 'Build a tiny todo app' },
    });
    fireEvent.click(screen.getByTestId('home-start-button'));
    await waitFor(() =>
      expect(screen.getByTestId('home-composer-error')).toHaveTextContent(/daemon/i)
    );
  });

  it('keeps the new-project dialog open and shows an error instead of succeeding without a client', async () => {
    const onClose = vi.fn();
    render(
      <I18nProvider initialLocale="en">
        <RouterProvider initialPath="/">
          <NewProjectDialog open onClose={onClose} />
        </RouterProvider>
      </I18nProvider>
    );
    const textarea = screen.getByRole('textbox', { name: /idea/i });
    fireEvent.change(textarea, { target: { value: 'Build a tiny todo app' } });
    fireEvent.click(screen.getByTestId('new-project-submit-btn'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/daemon/i));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Home helpers', () => {
  it('derives project name from the first line up to 60 chars', () => {
    expect(deriveProjectName('   ')).toBe('');
    expect(deriveProjectName('My First App\nSecond line details')).toBe('My First App');
    const longLine = 'A'.repeat(80);
    expect(deriveProjectName(longLine)).toHaveLength(60);
  });

  it('finds coordinator model and default budget with fallback', () => {
    expect(findCoordinatorModel(SAMPLE_ROLES, SAMPLE_MODELS)).toBe('GPT 5 Coordinator');
    expect(findCoordinatorModel([], [])).toBeNull();
    expect(findDefaultBudget(SAMPLE_PREFS)).toBe(25);
    expect(findDefaultBudget([])).toBe(10);
  });

  it('computes project status and 5-segment mini progress accurately', () => {
    expect(computeProjectStatus(SAMPLE_RUNS_P1, 0)).toEqual({
      status: 'running',
      stageKey: 'stages.build',
      summaryKey: 'home.summary_running',
    });
    expect(computeMiniSegments(SAMPLE_RUNS_P1, 0)).toEqual([
      'done',
      'done',
      'current',
      'todo',
      'todo',
    ]);
    expect(computeMiniSegments(SAMPLE_RUNS_P2, 1)).toEqual([
      'waiting',
      'todo',
      'todo',
      'todo',
      'todo',
    ]);
  });

  it('computes cancelled project status accurately (F4)', () => {
    const cancelledRun: RunSummary = {
      id: 'run-cancelled' as RunId,
      projectId: 'proj-1' as ProjectId,
      stage: 'code',
      status: 'cancelled',
      runMode: 'agent',
      startedAt: '2026-10-02T08:00:00.000Z',
      updatedAt: '2026-10-02T09:00:00.000Z',
    };
    expect(computeProjectStatus([cancelledRun], 0)).toEqual({
      status: 'cancelled',
      stageKey: 'stages.build',
      summaryKey: 'home.summary_cancelled',
    });
  });

  it('computes paused project status accurately (N9)', () => {
    const pausedRun: RunSummary = {
      id: 'run-paused' as RunId,
      projectId: 'proj-1' as ProjectId,
      stage: 'code',
      status: 'paused',
      runMode: 'agent',
      startedAt: '2026-10-02T08:00:00.000Z',
      updatedAt: '2026-10-02T09:00:00.000Z',
    };
    expect(computeProjectStatus([pausedRun], 0)).toEqual({
      status: 'paused',
      stageKey: 'stages.build',
      summaryKey: 'home.summary_paused',
    });
  });
});

describe('HomePage', () => {
  beforeEach(() => {
    clearToastListeners();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('calls projects.create -> budget.set -> staffing.restaff IN THAT EXACT ORDER on home.start and starts no run until the team is approved', async () => {
    const callOrder: string[] = [];
    const client = makeMockClient({
      createProject: vi
        .fn()
        .mockImplementation(async (name: string, desc: string, lang: string) => {
          callOrder.push(`projects.create:${name}:${lang}`);
          expect(desc).toContain('متجر كتب');
          return {
            id: 'proj-seq' as ProjectId,
            name,
            createdAt: '2026-10-05T08:00:00.000Z',
            updatedAt: '2026-10-05T08:00:00.000Z',
          };
        }),
      setProjectBudget: vi.fn().mockImplementation(async (projectId: string, cents: number) => {
        callOrder.push(`budget.set:${projectId}:${cents}`);
      }),
      restaffStaffing: vi.fn().mockImplementation(async (projectId: string) => {
        callOrder.push(`staffing.restaff:${projectId}`);
        return null;
      }),
    });

    await renderHome({ client, locale: 'ar' });

    const input = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'متجر كتب إلكتروني\nمع بوابة دفع' } });

    const startBtn = screen.getByTestId('home-start-button');
    expect(startBtn.getAttribute('data-variant')).toBe('primary');

    await act(async () => {
      fireEvent.pointerDown(startBtn, { button: 0 });
      fireEvent.pointerUp(startBtn, { button: 0 });
      fireEvent.click(startBtn, { detail: 1 });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByTestId('route-inspector').textContent).toBe('/inbox');
    });

    // F3: a project started from Home is first evaluated by the Secretary and HR
    // (staffing.restaff) — the run does NOT start until the owner approves the team.
    expect(callOrder).toEqual([
      'projects.create:متجر كتب إلكتروني:ar',
      'budget.set:proj-seq:2500',
      'staffing.restaff:proj-seq',
    ]);
    expect(client.startRun).not.toHaveBeenCalled();
  });

  it('F3: first start of a brand-new project goes through Secretary + HR staffing, not runs.start, and the projects list reloads', async () => {
    let listCount = 0;
    const restaffMock = vi.fn().mockResolvedValue(null);

    const client = makeMockClient({
      listProjects: vi.fn().mockImplementation(async () => {
        listCount++;
        if (listCount === 1) return [];
        return [
          {
            id: 'proj-first' as ProjectId,
            name: 'مشروع جديد',
            createdAt: '2026-10-05T08:00:00.000Z',
            updatedAt: '2026-10-05T08:00:00.000Z',
          },
        ];
      }),
      createProject: vi.fn().mockResolvedValue({
        id: 'proj-first' as ProjectId,
        name: 'مشروع جديد',
        createdAt: '2026-10-05T08:00:00.000Z',
        updatedAt: '2026-10-05T08:00:00.000Z',
      }),
      restaffStaffing: restaffMock,
      setProjectBudget: vi.fn().mockResolvedValue(undefined),
    });

    await renderHome({ client, locale: 'ar' });
    expect(listCount).toBe(1);

    const input = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'فكرة مشروع جديد بدون جولات سابقة' } });

    const startBtn = screen.getByTestId('home-start-button');
    await act(async () => {
      fireEvent.pointerDown(startBtn, { button: 0 });
      fireEvent.pointerUp(startBtn, { button: 0 });
      fireEvent.click(startBtn, { detail: 1 });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByTestId('route-inspector').textContent).toBe('/inbox');
    });

    // F3: the Secretary evaluates the project and consults HR before any run exists.
    expect(restaffMock).toHaveBeenCalledWith('proj-first');
    expect(client.startRun).not.toHaveBeenCalled();
    // Proves N3 fix: project list was reloaded after createProject
    expect(listCount).toBeGreaterThan(1);
  });

  it('reloads projects and navigates only after interviewStart completes', async () => {
    let listCount = 0;
    let finishStart: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      finishStart = resolve;
    });
    const client = makeMockClient({
      listProjects: vi.fn().mockImplementation(async () => {
        listCount++;
        return [];
      }),
      createProject: vi.fn().mockResolvedValue({
        id: 'proj-interview' as ProjectId,
        name: 'مشروع المقابلة',
        createdAt: '2026-10-05T08:00:00.000Z',
        updatedAt: '2026-10-05T08:00:00.000Z',
      }),
      interviewStart: vi.fn().mockReturnValue(started),
    });

    await renderHome({ client, locale: 'ar' });
    expect(listCount).toBe(1);

    const input = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'فكرة تحتاج مقابلة متعمقة' } });

    const interviewBtn = screen.getByTestId('home-interview-button');
    await act(async () => {
      fireEvent.click(interviewBtn);
      await Promise.resolve();
    });

    expect(client.createProject).toHaveBeenCalled();
    expect(client.setProjectBudget).toHaveBeenCalledWith('proj-interview', expect.any(Number));
    expect(client.interviewStart).toHaveBeenCalledWith(
      'proj-interview',
      expect.stringContaining('فكرة تحتاج')
    );
    expect(listCount).toBeGreaterThan(1);
    expect(screen.getByTestId('route-inspector').textContent).toBe('/');
    await act(async () => {
      finishStart?.();
      await started;
    });
    await waitFor(() =>
      expect(screen.getByTestId('route-inspector').textContent).toBe('/p/proj-interview')
    );
    // D-RN-UI-R5: the project page opens the secretary sheet on this hint.
    expect(hasInterviewEntry('proj-interview')).toBe(true);
    clearInterviewEntry('proj-interview');
  });

  it('creates exactly one project for one interview start, even on a rapid double click (HO-1)', async () => {
    let finishStart: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      finishStart = resolve;
    });
    const client = makeMockClient({
      createProject: vi.fn().mockResolvedValue({
        id: 'proj-once' as ProjectId,
        name: 'مشروع واحد',
        createdAt: '2026-10-05T08:00:00.000Z',
        updatedAt: '2026-10-05T08:00:00.000Z',
      }),
      interviewStart: vi.fn().mockReturnValue(started),
    });
    await renderHome({ client, locale: 'ar' });
    const input = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'فكرة تحتاج مقابلة' } });
    const interviewBtn = screen.getByTestId('home-interview-button');
    await act(async () => {
      // Two clicks inside the same React batch: `pending` has not re-rendered yet.
      fireEvent.click(interviewBtn);
      fireEvent.click(interviewBtn);
      await Promise.resolve();
    });
    expect(client.createProject).toHaveBeenCalledTimes(1);
    expect(client.interviewStart).toHaveBeenCalledTimes(1);
    await act(async () => {
      finishStart?.();
      await started;
    });
    clearInterviewEntry('proj-once');
  });

  it('retrying a failed interview start reuses the project it already created (HO-1)', async () => {
    const client = makeMockClient({
      createProject: vi.fn().mockResolvedValue({
        id: 'proj-retry' as ProjectId,
        name: 'مشروع إعادة',
        createdAt: '2026-10-05T08:00:00.000Z',
        updatedAt: '2026-10-05T08:00:00.000Z',
      }),
      interviewStart: vi
        .fn()
        .mockRejectedValueOnce(new Error('RPC error -32000: provider error: HTTP 503'))
        .mockResolvedValueOnce(undefined),
    });
    await renderHome({ client, locale: 'ar' });
    const input = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'فكرة تحتاج مقابلة' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('home-interview-button'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(client.interviewStart).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(screen.getByTestId('home-interview-button'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(client.interviewStart).toHaveBeenCalledTimes(2);
    expect(client.createProject).toHaveBeenCalledTimes(1);
    clearInterviewEntry('proj-retry');
  });

  it('editing the idea after a failed start still reuses the project already created (F-5)', async () => {
    const client = makeMockClient({
      createProject: vi.fn().mockResolvedValue({
        id: 'proj-edit' as ProjectId,
        name: 'first idea',
        createdAt: '2026-10-05T08:00:00.000Z',
        updatedAt: '2026-10-05T08:00:00.000Z',
      }),
      interviewStart: vi
        .fn()
        .mockRejectedValueOnce(new Error('RPC error -32000: provider error: HTTP 503'))
        .mockResolvedValueOnce(undefined),
    });
    await renderHome({ client, locale: 'en' });
    const input = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'A focus timer for students' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('home-interview-button'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    fireEvent.change(input, { target: { value: 'A focus timer for students and remote workers' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('home-interview-button'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(client.createProject).toHaveBeenCalledTimes(1);
    expect(client.interviewStart).toHaveBeenLastCalledWith(
      'proj-edit',
      'A focus timer for students and remote workers'
    );
    clearInterviewEntry('proj-edit');
  });

  it('creates exactly one project for one team start, even on a rapid double click (HO-1)', async () => {
    const client = makeMockClient({
      createProject: vi.fn().mockResolvedValue({
        id: 'proj-start-once' as ProjectId,
        name: 'start once',
        createdAt: '2026-10-05T08:00:00.000Z',
        updatedAt: '2026-10-05T08:00:00.000Z',
      }),
    });
    await renderHome({ client, locale: 'en' });
    const input = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'a small pomodoro page' } });
    const startBtn = screen.getByTestId('home-start-button');
    await act(async () => {
      fireEvent.click(startBtn);
      fireEvent.click(startBtn);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(client.createProject).toHaveBeenCalledTimes(1);
  });

  it('shows a plain sentence, never the raw RPC text, when the provider fails with 503 (HO-2)', async () => {
    const raw = 'RPC error -32000: provider error: upstream returned 503 Service Unavailable';
    const toasts: string[] = [];
    const unsubscribe = subscribeToast((toast) => toasts.push(toast.message));
    const client = makeMockClient({
      createProject: vi.fn().mockResolvedValue({
        id: 'proj-503' as ProjectId,
        name: 'fails',
        createdAt: '2026-10-05T08:00:00.000Z',
        updatedAt: '2026-10-05T08:00:00.000Z',
      }),
      interviewStart: vi.fn().mockRejectedValue(new Error(raw)),
    });
    await renderHome({ client, locale: 'en' });
    const input = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'a small pomodoro page' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('home-interview-button'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const banner = await screen.findByTestId('home-composer-error');
    expect(banner).toHaveTextContent(/couldn't reach the AI provider/i);
    expect(banner.textContent ?? '').not.toMatch(/RPC error|-32000|provider error|503/);
    expect(toasts.length).toBeGreaterThan(0);
    for (const message of toasts)
      expect(message).not.toMatch(/RPC error|-32000|provider error|503/);
    unsubscribe();
  });

  it('creates interview projects with pendingInterview so failed starts do not leave visible orphans', async () => {
    const createProject = vi.fn().mockResolvedValue({
      id: 'proj-pend' as ProjectId,
      name: 'Pomodoro',
      createdAt: '2026-12-09T00:00:00.000Z',
      updatedAt: '2026-12-09T00:00:00.000Z',
    });
    const listProjects = vi.fn().mockResolvedValue([]);
    const interviewStart = vi.fn().mockResolvedValue({
      kind: 'next_question',
      topic: 'audience',
      question: 'Who?',
      state: {
        project_id: 'proj-pend',
        brief: {},
        covered_topics: [],
        open_topics: ['audience'],
        current_topic: 'audience',
        next_question: 'Who?',
        transcript: [],
        is_done: false,
        updated_at: '2026-12-09T00:00:00Z',
      },
    });
    const client = makeMockClient({ createProject, listProjects, interviewStart });
    await renderHome({ client, locale: 'en' });
    const callsBefore = listProjects.mock.calls.length;
    const input = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'a clean pomodoro timer' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('home-interview-button'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(createProject).toHaveBeenCalledWith(
      'a clean pomodoro timer',
      'a clean pomodoro timer',
      'en',
      undefined,
      undefined,
      undefined,
      undefined,
      { pendingInterview: true }
    );
    expect(listProjects.mock.calls.length).toBeGreaterThan(callsBefore);
    clearInterviewEntry('proj-pend');
  });

  it('fills composer when clicking starter example chips (home.example.use)', async () => {
    await renderHome({ locale: 'ar' });

    const chip0 = screen.getByTestId('home-chip-0');
    fireEvent.click(chip0);

    const input = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    expect(input.value).toBe('متجر إلكتروني بالعربية');
  });

  it('replaces start button with home.provider.add when no provider is configured', async () => {
    const client = makeMockClient({
      listProviders: vi.fn().mockResolvedValue([]),
    });

    await renderHome({ client, providerAvailable: false, locale: 'ar' });

    await waitFor(() => {
      expect(screen.queryByTestId('home-start-button')).toBeNull();
    });

    const addBtn = screen.getByTestId('home-provider-add-button');
    expect(addBtn.getAttribute('data-action')).toBe('home.provider.add');

    fireEvent.click(addBtn);
    expect(screen.getByTestId('route-inspector').textContent).toBe('/onboarding');
  });

  it('shows a default budget saved elsewhere (Settings) when the window regains focus, without a restart', async () => {
    await renderHome({ locale: 'en' });
    // Legacy row from SAMPLE_PREFS while nothing is stored as a plain value yet.
    await waitFor(() => expect(screen.getByText('$25')).toBeDefined());

    // Settings saved 12 (no Tauri shell under test, so the localStorage mirror is the store).
    window.localStorage.setItem('warsha.default_budget_usd', '12');
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => expect(screen.getByText('$12')).toBeDefined());
    window.localStorage.removeItem('warsha.default_budget_usd');
  });

  it('opens defaults Sheet, sets the default budget value, and navigates to /settings/models', async () => {
    const { client } = await renderHome({ locale: 'en' });

    await waitFor(() => {
      expect(screen.getByText('GPT 5 Coordinator')).toBeDefined();
    });

    const changeBtn = document.querySelector('[data-action="home.defaults.open"]') as HTMLElement;
    fireEvent.click(changeBtn);

    expect(screen.getByTestId('home-defaults-sheet')).toBeDefined();

    const budgetInput = screen.getByTestId('budget-custom-input') as HTMLInputElement;
    fireEvent.change(budgetInput, { target: { value: '50' } });

    const saveBtn = document.querySelector(
      '[data-action="home.defaults.budget.save"]'
    ) as HTMLElement;
    await act(async () => {
      fireEvent.click(saveBtn);
      await Promise.resolve();
    });

    // The default budget is a plain set (no Tauri shell under test, so the mirror is the store); it must
    // never go through the accumulating preference-score API again.
    await waitFor(() => {
      expect(window.localStorage.getItem('warsha.default_budget_usd')).toBe('50');
    });
    expect(client?.recordPreference).not.toHaveBeenCalled();
    window.localStorage.removeItem('warsha.default_budget_usd');

    const modelsBtn = document.querySelector(
      '[data-action="home.defaults.models.open"]'
    ) as HTMLElement;
    fireEvent.click(modelsBtn);
    expect(screen.getByTestId('route-inspector').textContent).toBe('/settings/models');
  });

  it('keeps other project decisions out of the global Home banner', async () => {
    await renderHome({ locale: 'en' });
    await waitFor(() => expect(screen.getByTestId('home-project-card-proj-1')).toBeDefined());
    expect(screen.queryByTestId('home-inbox-banner')).toBeNull();
  });

  it('counts only current-stage pending gates for the open project in inbox banner', async () => {
    await renderHome({ locale: 'en', initialPath: '/p/proj-2' });

    await waitFor(() => {
      expect(screen.getByTestId('home-inbox-banner')).toBeDefined();
    });

    // run-2 is at gate_a, and gates.list returns [gate_a: pending, gate_b: pending]; only 1 must be counted
    expect(screen.getByTestId('home-inbox-banner').textContent).toContain('1 decision waiting');

    const reviewBtn = document.querySelector('[data-action="home.inbox.review"]') as HTMLElement;
    fireEvent.click(reviewBtn);
    expect(screen.getByTestId('route-inspector').textContent).toBe('/inbox');
  });

  it('renders recent projects up to 6 and handles project/all navigation', async () => {
    const manyProjects: ProjectSummary[] = Array.from({ length: 8 }, (_, idx) => ({
      id: `proj-${idx + 1}` as ProjectId,
      name: `Project ${idx + 1}`,
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    }));
    const client = makeMockClient({
      listProjects: vi.fn().mockResolvedValue(manyProjects),
      listRuns: vi.fn().mockResolvedValue([]),
    });

    await renderHome({ client, locale: 'en' });

    await waitFor(() => {
      expect(screen.getByTestId('home-projects-grid')).toBeDefined();
    });

    const cards = document.querySelectorAll('[data-action="home.project.open"]');
    expect(cards).toHaveLength(6);

    fireEvent.click(cards[0]);
    expect(screen.getByTestId('route-inspector').textContent).toBe('/p/proj-1');

    const allBtn = document.querySelector('[data-action="home.projects.all"]') as HTMLElement;
    fireEvent.click(allBtn);
    expect(screen.getByTestId('route-inspector').textContent).toBe('/projects');
  });

  it('renders honest loading, empty, error, and retry states', async () => {
    let resolveList!: (val: ProjectSummary[]) => void;
    const pendingPromise = new Promise<ProjectSummary[]>((res) => {
      resolveList = res;
    });
    const client = makeMockClient({
      listProjects: vi.fn().mockReturnValue(pendingPromise),
    });

    await renderHome({ client, locale: 'en' });

    // Loading state
    expect(screen.getByTestId('ready-inspector').textContent).toBe('false');
    expect(screen.getByTestId('home-projects-loading')).toBeDefined();

    // Resolve to empty
    await act(async () => {
      resolveList([]);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByTestId('ready-inspector').textContent).toBe('true');
    });
    expect(screen.queryByTestId('home-projects-section')).toBeNull();

    // Error state & retry
    const errorClient = makeMockClient({
      listProjects: vi
        .fn()
        .mockRejectedValueOnce(new Error('Network down'))
        .mockResolvedValueOnce(SAMPLE_PROJECTS),
    });
    await renderHome({ client: errorClient, locale: 'en' });

    await waitFor(() => {
      expect(screen.getByTestId('home-error-banner')).toBeDefined();
    });

    const retryBtn = document.querySelector('[data-action="home.retry"]') as HTMLElement;
    await act(async () => {
      fireEvent.click(retryBtn);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByTestId('home-projects-grid')).toBeDefined();
    });
  });

  it('renders .v3-home-narrow at the 1120px content width, not the 720px narrow one', async () => {
    await renderHome({ locale: 'en' });

    const narrow = document.querySelector<HTMLElement>('.v3-home-narrow');
    if (narrow === null) throw new Error('missing .v3-home-narrow');

    // vitest loads no stylesheet and jsdom has no layout engine, so the two real
    // files the page ships with are mounted here and the cascade is read back:
    // the resolved max-width token is what the browser would apply.
    const here = dirname(fileURLToPath(import.meta.url));
    const tokensCss = readFileSync(
      resolve(here, '../../../../../../packages/ui/src/v3/tokens/tokens.css'),
      'utf8'
    );
    const homeCss = readFileSync(resolve(here, 'home.css'), 'utf8');
    const style = document.createElement('style');
    style.textContent = `${tokensCss}\n${homeCss}`;
    document.head.appendChild(style);
    try {
      const computed = getComputedStyle(narrow);
      expect(computed.width).toBe('100%');
      const tokenMatch = /^var\((--[\w-]+)\)$/.exec(computed.maxWidth);
      expect(tokenMatch, `max-width is a content token, got ${computed.maxWidth}`).not.toBeNull();
      expect(tokenMatch?.[1]).toBe('--w-content');
      const rootStyle = getComputedStyle(document.documentElement);
      expect(rootStyle.getPropertyValue('--w-content').trim()).toBe('1120px');
      expect(rootStyle.getPropertyValue('--w-content-narrow').trim()).toBe('720px');
    } finally {
      style.remove();
    }

    // Secondary: the declarations as written in the files.
    const ruleMatch = homeCss.match(/\.v3-home-narrow\s*\{([^}]*)\}/);
    expect(ruleMatch, '.v3-home-narrow rule exists in home.css').not.toBeNull();
    const ruleBody = ruleMatch![1];
    expect(ruleBody).toMatch(/max-width:\s*var\(--w-content\)\s*;/);
    expect(ruleBody).not.toContain('var(--w-content-narrow)');
    expect(tokensCss).toContain('--w-content-narrow: 720px;');
    expect(tokensCss).toContain('--w-content: 1120px;');
  });

  it('renders recent projects as a DataTable in advanced mode', async () => {
    await renderHome({ locale: 'en', mode: 'developers' });

    await waitFor(() => {
      expect(document.querySelector('table.w-data-table')).not.toBeNull();
    });

    const openBtns = document.querySelectorAll('[data-action="home.project.open"]');
    expect(openBtns.length).toBeGreaterThan(0);
    fireEvent.click(openBtns[0]);
    expect(screen.getByTestId('route-inspector').textContent).toBe('/p/proj-1');
  });

  it('renders runmode-chip for a plan fixture row and none for agent rows', async () => {
    const planRun: RunSummary = {
      id: 'run-plan' as RunId,
      projectId: 'proj-1' as ProjectId,
      stage: 'plan_tasks',
      status: 'running',
      runMode: 'plan',
      startedAt: '2026-10-02T08:00:00.000Z',
      updatedAt: '2026-10-02T09:00:00.000Z',
    };
    const agentRun: RunSummary = {
      id: 'run-agent' as RunId,
      projectId: 'proj-2' as ProjectId,
      stage: 'gate_a',
      status: 'awaiting_gate',
      runMode: 'agent',
      startedAt: '2026-10-04T08:00:00.000Z',
      updatedAt: '2026-10-04T09:00:00.000Z',
    };
    const client = makeMockClient({
      listRuns: vi.fn().mockImplementation(async (projectId: string) => {
        if (projectId === 'proj-1') return [planRun];
        if (projectId === 'proj-2') return [agentRun];
        return [];
      }),
    });
    await renderHome({ client, locale: 'en' });
    await waitFor(() => {
      expect(screen.getByTestId('home-projects-grid')).toBeDefined();
    });
    const chips = screen.getAllByTestId('runmode-chip');
    expect(chips.length).toBe(1);
    expect(chips[0].getAttribute('data-runmode')).toBe('plan');
  });

  it('renders cancelled status pill and summary on home screen for project with cancelled run (F4)', async () => {
    const cancelledRun: RunSummary = {
      id: 'run-c1' as RunId,
      projectId: 'proj-1' as ProjectId,
      stage: 'code',
      status: 'cancelled',
      runMode: 'agent',
      startedAt: '2026-10-02T08:00:00.000Z',
      updatedAt: '2026-10-02T09:00:00.000Z',
    };
    const client = makeMockClient({
      listRuns: vi.fn().mockImplementation(async (projectId: string) => {
        if (projectId === 'proj-1') return [cancelledRun];
        return [];
      }),
    });
    await renderHome({ client, locale: 'ar' });
    await waitFor(() => {
      expect(screen.getByTestId('home-projects-grid')).toBeDefined();
    });
    const statusPill = document.querySelector('[data-status="cancelled"]');
    expect(statusPill).not.toBeNull();
    expect(statusPill?.textContent).toContain('ملغاة');
  });

  it('renders paused status pill and summary on home screen for project with paused run in AR and EN (N9)', async () => {
    const pausedRun: RunSummary = {
      id: 'run-p1' as RunId,
      projectId: 'proj-1' as ProjectId,
      stage: 'code',
      status: 'paused',
      runMode: 'agent',
      startedAt: '2026-10-02T08:00:00.000Z',
      updatedAt: '2026-10-02T09:00:00.000Z',
    };
    const client = makeMockClient({
      listRuns: vi.fn().mockImplementation(async (projectId: string) => {
        if (projectId === 'proj-1') return [pausedRun];
        return [];
      }),
    });
    const { unmount } = await renderHome({ client, locale: 'ar' });
    await waitFor(() => {
      expect(screen.getByTestId('home-projects-grid')).toBeDefined();
    });
    const arStatusPill = document.querySelector('[data-status="paused"]');
    expect(arStatusPill).not.toBeNull();
    expect(arStatusPill?.textContent).toContain('متوقّف');
    unmount();

    await renderHome({ client, locale: 'en' });
    await waitFor(() => {
      expect(screen.getByTestId('home-projects-grid')).toBeDefined();
    });
    const enStatusPill = document.querySelector('[data-status="paused"]');
    expect(enStatusPill).not.toBeNull();
    expect(enStatusPill?.textContent).toContain('Paused');
  });

  it('renders failed and cancelled status pills distinctly on home screen (F4 / F13)', async () => {
    const failedRun: RunSummary = {
      id: 'run-f1' as RunId,
      projectId: 'proj-1' as ProjectId,
      stage: 'code',
      status: 'failed',
      runMode: 'agent',
      startedAt: '2026-10-02T08:00:00.000Z',
      updatedAt: '2026-10-02T09:00:00.000Z',
    };
    const cancelledRun: RunSummary = {
      id: 'run-c1' as RunId,
      projectId: 'proj-2' as ProjectId,
      stage: 'code',
      status: 'cancelled',
      runMode: 'agent',
      startedAt: '2026-10-03T08:00:00.000Z',
      updatedAt: '2026-10-03T09:00:00.000Z',
    };
    const client = makeMockClient({
      listRuns: vi.fn().mockImplementation(async (projectId: string) => {
        if (projectId === 'proj-1') return [failedRun];
        if (projectId === 'proj-2') return [cancelledRun];
        return [];
      }),
    });
    const { unmount } = await renderHome({ client, locale: 'en' });
    await waitFor(() => {
      expect(screen.getByTestId('home-projects-grid')).toBeDefined();
    });
    const failedPill = document.querySelector('[data-status="failed"]');
    const cancelledPill = document.querySelector('[data-status="cancelled"]');
    expect(failedPill).not.toBeNull();
    expect(cancelledPill).not.toBeNull();
    expect(failedPill?.textContent).toContain('Failed');
    expect(cancelledPill?.textContent).toContain('Cancelled');
    expect(failedPill?.textContent).not.toEqual(cancelledPill?.textContent);
    unmount();

    await renderHome({ client, locale: 'ar' });
    await waitFor(() => {
      expect(screen.getByTestId('home-projects-grid')).toBeDefined();
    });
    const arFailedPill = document.querySelector('[data-status="failed"]');
    const arCancelledPill = document.querySelector('[data-status="cancelled"]');
    expect(arFailedPill).not.toBeNull();
    expect(arCancelledPill).not.toBeNull();
    expect(arFailedPill?.textContent).toContain('تعثّر');
    expect(arCancelledPill?.textContent).toContain('ملغاة');
    expect(arFailedPill?.textContent).not.toEqual(arCancelledPill?.textContent);
  });
});

describe('Round 12 F2 + F13: Home screen gate cards with real client', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function installRealDaemonFetch(options: {
    projects?: unknown[];
    runsByProject?: Record<string, unknown[]>;
    gatesByRun?: Record<string, unknown[]>;
    approvals?: unknown[];
  }) {
    const {
      projects = [
        {
          id: 'proj-1',
          name: 'متجر ورشة',
          created_at: '2026-10-01T08:00:00.000Z',
          updated_at: '2026-10-02T09:00:00.000Z',
        },
      ],
      runsByProject = {},
      gatesByRun = {},
      approvals = [],
    } = options;

    const recordedCalls: { method: string; params: unknown }[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        const body = JSON.parse(init?.body ?? '{}') as {
          id: number;
          method: string;
          params?: unknown;
        };
        recordedCalls.push({ method: body.method, params: body.params });

        let result: unknown = null;
        if (body.method === 'projects.list') {
          result = projects;
        } else if (body.method === 'runs.list') {
          const p = body.params as { project_id?: string; projectId?: string } | undefined;
          const pid = p?.project_id ?? p?.projectId ?? '';
          result = runsByProject[pid] ?? [];
        } else if (body.method === 'gates.list') {
          const p = body.params as { run_id?: string; runId?: string } | undefined;
          const rid = p?.run_id ?? p?.runId ?? '';
          // Real daemon wire response: always serves all 4 gates defaulted to pending
          result = gatesByRun[rid] ?? [
            { stage: 'gate_a', state: { state: 'pending' } },
            { stage: 'gate_b', state: { state: 'pending' } },
            { stage: 'gate_c', state: { state: 'pending' } },
            { stage: 'gate_d', state: { state: 'pending' } },
          ];
        } else if (body.method === 'mcp.approvals.list') {
          result = approvals;
        } else if (body.method === 'providers.list') {
          result = [{ name: 'mock', kind: 'mock', enabled: true }];
        } else if (
          body.method === 'models.list' ||
          body.method === 'roles.list' ||
          body.method === 'preferences.list'
        ) {
          result = [];
        } else if (body.method === 'health') {
          result = { status: 'ok', version: '0.3.1' };
        }

        return {
          ok: true,
          status: 200,
          json: async () => ({
            jsonrpc: '2.0',
            id: body.id,
            result,
          }),
        };
      })
    );

    return recordedCalls;
  }

  it('mounts shipped Home screen with real client and renders only current pending gate with project/run identity', async () => {
    installRealDaemonFetch({
      projects: [
        {
          id: 'proj-1',
          name: 'Warsha Store',
          created_at: '2026-10-01T08:00:00.000Z',
          updated_at: '2026-10-02T09:00:00.000Z',
        },
      ],
      runsByProject: {
        'proj-1': [
          {
            id: 'run-parked-1',
            project_id: 'proj-1',
            current_stage: 'gate_a',
            status: 'awaiting_gate',
            started_at: '2026-10-04T08:00:00.000Z',
            updated_at: '2026-10-04T09:00:00.000Z',
            run_mode: 'agent',
          },
        ],
      },
    });

    const realClient = createClient('http://127.0.0.1:8766', 'test-token');
    await renderHome({ client: realClient, locale: 'en', initialPath: '/p/proj-1' });

    await waitFor(() => {
      expect(screen.getByTestId('home-needsyou')).toBeInTheDocument();
    });

    // Proves only 1 gate card is rendered, NOT 4 cards
    const gateCards = document.querySelectorAll('.v3-home-needsyou-row[data-kind="gate"]');
    expect(gateCards).toHaveLength(1);

    const gateA = document.querySelector(
      '[data-testid="home-needsyou-row-gate-run-parked-1-gate_a"]'
    );
    expect(gateA).not.toBeNull();
    expect(gateA?.getAttribute('data-run-id')).toBe('run-parked-1');
    expect(gateA?.getAttribute('data-project-id')).toBe('proj-1');

    // Proves the card carries project, run, and gate identity
    const subject = gateA?.querySelector('.v3-home-needsyou-subject');
    expect(subject?.textContent).toBe('Warsha Store · run-parked-1 · Gate A');

    // Future gate stages are not shown
    expect(
      document.querySelector('[data-testid="home-needsyou-row-gate-run-parked-1-gate_b"]')
    ).toBeNull();
    expect(
      document.querySelector('[data-testid="home-needsyou-row-gate-run-parked-1-gate_c"]')
    ).toBeNull();
    expect(
      document.querySelector('[data-testid="home-needsyou-row-gate-run-parked-1-gate_d"]')
    ).toBeNull();

    // Open link navigates to the specific gate decision route
    const openLink = screen.getByTestId('home-needsyou-open-gate-run-parked-1-gate_a');
    expect(openLink).not.toBeNull();
    fireEvent.click(openLink);
    expect(screen.getByTestId('route-inspector').textContent).toBe(
      '/p/proj-1/r/run-parked-1/gate_a'
    );
  });

  it('mounts shipped Home screen with real client and renders Arabic gate identity', async () => {
    installRealDaemonFetch({
      projects: [
        {
          id: 'proj-1',
          name: 'متجر ورشة',
          created_at: '2026-10-01T08:00:00.000Z',
          updated_at: '2026-10-02T09:00:00.000Z',
        },
      ],
      runsByProject: {
        'proj-1': [
          {
            id: 'run-parked-1',
            project_id: 'proj-1',
            current_stage: 'gate_a',
            status: 'awaiting_gate',
            started_at: '2026-10-04T08:00:00.000Z',
            updated_at: '2026-10-04T09:00:00.000Z',
            run_mode: 'agent',
          },
        ],
      },
    });

    const realClient = createClient('http://127.0.0.1:8766', 'test-token');
    await renderHome({ client: realClient, locale: 'ar', initialPath: '/p/proj-1' });

    await waitFor(() => {
      expect(screen.getByTestId('home-needsyou')).toBeInTheDocument();
    });

    const gateA = document.querySelector(
      '[data-testid="home-needsyou-row-gate-run-parked-1-gate_a"]'
    );
    expect(gateA).not.toBeNull();
    const subject = gateA?.querySelector('.v3-home-needsyou-subject');
    expect(subject?.textContent).toBe('متجر ورشة · run-parked-1 · بوابة أ');
  });

  it('mounts shipped Home screen with real client and renders ZERO gate cards for run at stage idea', async () => {
    installRealDaemonFetch({
      runsByProject: {
        'proj-1': [
          {
            id: 'run-idea-1',
            project_id: 'proj-1',
            current_stage: 'idea',
            status: 'running',
            started_at: '2026-10-04T08:00:00.000Z',
            updated_at: '2026-10-04T09:00:00.000Z',
            run_mode: 'agent',
          },
        ],
      },
    });

    const realClient = createClient('http://127.0.0.1:8766', 'test-token');
    await renderHome({ client: realClient, locale: 'en', initialPath: '/p/proj-1' });

    await waitFor(() => {
      expect(screen.getByTestId('home-projects-grid')).toBeInTheDocument();
    });

    // Zero gate cards should be rendered
    const gateCards = document.querySelectorAll('.v3-home-needsyou-row[data-kind="gate"]');
    expect(gateCards).toHaveLength(0);
    expect(document.querySelector('[data-testid="home-needsyou"]')).toBeNull();
  });

  it('mounts shipped Home screen with real client and renders ZERO gate cards for cancelled run', async () => {
    installRealDaemonFetch({
      runsByProject: {
        'proj-1': [
          {
            id: 'run-cancelled-1',
            project_id: 'proj-1',
            current_stage: 'gate_a',
            status: 'cancelled',
            started_at: '2026-10-04T08:00:00.000Z',
            updated_at: '2026-10-04T09:00:00.000Z',
            run_mode: 'agent',
          },
        ],
      },
    });

    const realClient = createClient('http://127.0.0.1:8766', 'test-token');
    await renderHome({ client: realClient, locale: 'en', initialPath: '/p/proj-1' });

    await waitFor(() => {
      expect(screen.getByTestId('home-projects-grid')).toBeInTheDocument();
    });

    const gateCards = document.querySelectorAll('.v3-home-needsyou-row[data-kind="gate"]');
    expect(gateCards).toHaveLength(0);
    expect(document.querySelector('[data-testid="home-needsyou"]')).toBeNull();
  });

  it('m3: renders relative duration on waiting gate card instead of raw date-time string', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fixedNow = new Date('2026-10-04T09:15:30.000Z');
    vi.setSystemTime(fixedNow);

    try {
      installRealDaemonFetch({
        projects: [
          {
            id: 'proj-1',
            name: 'Warsha Store',
            created_at: '2026-10-01T08:00:00.000Z',
            updated_at: '2026-10-02T09:00:00.000Z',
          },
        ],
        runsByProject: {
          'proj-1': [
            {
              id: 'run-parked-1',
              project_id: 'proj-1',
              current_stage: 'gate_a',
              status: 'awaiting_gate',
              started_at: '2026-10-04T08:00:00.000Z',
              updated_at: '2026-10-04T09:00:00.000Z',
              run_mode: 'agent',
            },
          ],
        },
      });

      const realClient = createClient('http://127.0.0.1:8766', 'test-token');
      await renderHome({ client: realClient, locale: 'en', initialPath: '/p/proj-1' });

      await waitFor(() => {
        expect(screen.getByTestId('home-needsyou')).toBeInTheDocument();
      });

      const gateA = document.querySelector(
        '[data-testid="home-needsyou-row-gate-run-parked-1-gate_a"]'
      );
      const waitElement = gateA?.querySelector('.v3-home-needsyou-wait');
      expect(waitElement?.textContent).toBe('Waiting since 15m 30s');
      expect(waitElement?.textContent).not.toContain('2026');
      expect(waitElement?.textContent).not.toContain('AM');
    } finally {
      vi.useRealTimers();
    }
  });

  it('m3: renders Arabic duration units with no Latin m/s on the waiting gate card', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fixedNow = new Date('2026-10-04T09:15:30.000Z');
    vi.setSystemTime(fixedNow);

    try {
      installRealDaemonFetch({
        projects: [
          {
            id: 'proj-1',
            name: 'Warsha Store',
            created_at: '2026-10-01T08:00:00.000Z',
            updated_at: '2026-10-02T09:00:00.000Z',
          },
        ],
        runsByProject: {
          'proj-1': [
            {
              id: 'run-parked-1',
              project_id: 'proj-1',
              current_stage: 'gate_a',
              status: 'awaiting_gate',
              started_at: '2026-10-04T08:00:00.000Z',
              updated_at: '2026-10-04T09:00:00.000Z',
              run_mode: 'agent',
            },
          ],
        },
      });

      const realClient = createClient('http://127.0.0.1:8766', 'test-token');
      await renderHome({ client: realClient, locale: 'ar', initialPath: '/p/proj-1' });

      await waitFor(() => {
        expect(screen.getByTestId('home-needsyou')).toBeInTheDocument();
      });

      const gateA = document.querySelector(
        '[data-testid="home-needsyou-row-gate-run-parked-1-gate_a"]'
      );
      const waitElement = gateA?.querySelector('.v3-home-needsyou-wait');
      expect(waitElement?.textContent).toBe('ينتظر منذ 15د 30ث');
      // No Latin unit abbreviations or raw timestamps leak into the Arabic render.
      expect(waitElement?.textContent).not.toMatch(/\d[mhsd]\b/);
      expect(waitElement?.textContent).not.toContain('2026');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('buildNeedsYou failure cards (4, 5a)', () => {
  const t = (k: string) => k;
  const failed = (id: string, started: string, projectId = 'proj-1'): RunSummary => ({
    id: id as RunId,
    projectId: projectId as ProjectId,
    stage: 'code',
    status: 'failed',
    runMode: 'agent',
    startedAt: started,
    updatedAt: started,
  });

  it('Open on a failure card targets a registered route', () => {
    const rows = buildNeedsYou(t, [failed('run-9', '2026-10-01T00:00:00Z')], {}, []);
    expect(rows).toHaveLength(1);
    const match = matchRoute(rows[0].href);
    expect(match).not.toBeNull();
    expect(match?.route.area).toBe('bench');
    expect(match?.params.runId).toBe('run-9');
  });

  it('shows one failure card per project with the failed count, newest run first', () => {
    const runs = [
      failed('run-1', '2026-10-01T00:00:00Z'),
      failed('run-2', '2026-10-02T00:00:00Z'),
      failed('run-3', '2026-10-03T00:00:00Z'),
      failed('run-x', '2026-10-01T00:00:00Z', 'proj-2'),
    ];
    const rows = buildNeedsYou(t, runs, {}, []);
    expect(rows.map((r) => r.key).sort()).toEqual(['failed-run-3', 'failed-run-x']);
    expect(rows.find((r) => r.key === 'failed-run-3')?.failedCount).toBe(3);
  });

  it('drops the failure card once a newer run of the project started', () => {
    const rows = buildNeedsYou(
      t,
      [
        failed('run-1', '2026-10-01T00:00:00Z'),
        { ...failed('run-2', '2026-10-02T00:00:00Z'), status: 'running' },
      ],
      {},
      []
    );
    expect(rows.filter((r) => r.kind === 'failed')).toEqual([]);
  });
});

describe('project decision scope', () => {
  it('never shows global or another project decisions on Home', () => {
    const rows = buildNeedsYou(
      (key) => key,
      [
        {
          id: 'a',
          projectId: 'project-a',
          status: 'failed',
          stage: 'code',
          startedAt: '2026-10-01T00:00:00Z',
          runMode: 'agent',
          updatedAt: '2026-10-01T00:00:00Z',
        },
        {
          id: 'b',
          projectId: 'project-b',
          status: 'failed',
          stage: 'code',
          startedAt: '2026-10-01T00:00:00Z',
          runMode: 'agent',
          updatedAt: '2026-10-01T00:00:00Z',
        },
      ] as RunSummary[],
      {},
      []
    );
    const decisions = rows.map((row) => ({ ...row, kind: 'gate' as const }));
    expect(projectDecisionRows(decisions, null)).toEqual([]);
    expect(projectDecisionRows(decisions, 'project-a').map((row) => row.projectId)).toEqual([
      'project-a',
    ]);
    expect(projectDecisionRows(rows, null)).toHaveLength(2); // Failure recovery is not a gate decision.
  });
});

describe('buildNeedsYou unit logic', () => {
  it('omits completed and cancelled runs even if gates are pending', () => {
    const t = (k: string) => k;
    const runs: RunSummary[] = [
      {
        id: 'run-done' as RunId,
        projectId: 'proj-1' as ProjectId,
        stage: 'gate_a',
        status: 'completed',
        runMode: 'agent',
        startedAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-10-01T01:00:00Z',
      },
      {
        id: 'run-cancel' as RunId,
        projectId: 'proj-1' as ProjectId,
        stage: 'gate_a',
        status: 'cancelled',
        runMode: 'agent',
        startedAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-10-01T01:00:00Z',
      },
    ];
    const gatesByRun = {
      'run-done': [
        {
          runId: 'run-done',
          projectId: 'proj-1' as ProjectId,
          runUpdatedAt: '2026-10-01T01:00:00Z',
          stage: 'gate_a',
          pending: true,
        },
      ],
      'run-cancel': [
        {
          runId: 'run-cancel',
          projectId: 'proj-1' as ProjectId,
          runUpdatedAt: '2026-10-01T01:00:00Z',
          stage: 'gate_a',
          pending: true,
        },
      ],
    };
    const rows = buildNeedsYou(t, runs, gatesByRun, []);
    expect(rows).toEqual([]);
  });

  it('filters out pending gates that belong to different stages than run.stage', () => {
    const t = (k: string) => k;
    const runs: RunSummary[] = [
      {
        id: 'run-1' as RunId,
        projectId: 'proj-1' as ProjectId,
        stage: 'gate_a',
        status: 'awaiting_gate',
        runMode: 'agent',
        startedAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-10-01T01:00:00Z',
      },
    ];
    const gatesByRun = {
      'run-1': [
        {
          runId: 'run-1',
          projectId: 'proj-1' as ProjectId,
          runUpdatedAt: '2026-10-01T01:00:00Z',
          stage: 'gate_a',
          pending: true,
        },
        {
          runId: 'run-1',
          projectId: 'proj-1' as ProjectId,
          runUpdatedAt: '2026-10-01T01:00:00Z',
          stage: 'gate_b',
          pending: true,
        },
        {
          runId: 'run-1',
          projectId: 'proj-1' as ProjectId,
          runUpdatedAt: '2026-10-01T01:00:00Z',
          stage: 'gate_c',
          pending: true,
        },
        {
          runId: 'run-1',
          projectId: 'proj-1' as ProjectId,
          runUpdatedAt: '2026-10-01T01:00:00Z',
          stage: 'gate_d',
          pending: true,
        },
      ],
    };
    const projects: ProjectSummary[] = [
      {
        id: 'proj-1' as ProjectId,
        name: 'Alpha Project',
        createdAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
      },
    ];
    const rows = buildNeedsYou(t, runs, gatesByRun, [], projects);
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe('gate-run-1-gate_a');
    expect(rows[0].subject).toBe('Alpha Project · run-1 · bench.stage.gate_a');
  });
});

describe('HomePage provider health gating & error honesty (CLEAN-6 DEFECT 2)', () => {
  beforeEach(() => {
    clearInterviewEntry('proj-1');
    clearToastListeners();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows warning banner and disables Start when a routed provider has last_test_ok: false, then allows Start after Proceed anyway', async () => {
    const client = makeMockClient({
      listProviders: vi.fn().mockResolvedValue([
        {
          name: 'open_router',
          kind: 'custom',
          enabled: true,
          last_test_ok: false,
          last_test_at: 1700000000,
          last_test_error: '401 Unauthorized',
        },
      ]),
      providerAuthStatus: vi.fn().mockResolvedValue({ kind: 'unauthenticated' }),
    });

    await renderHome({ client, locale: 'en' });

    await waitFor(() => {
      expect(screen.getByTestId('home-provider-warning')).toBeDefined();
    });

    const warning = screen.getByTestId('home-provider-warning');
    // RN-1: warning now includes last_test_error in parentheses
    expect(warning.textContent).toContain('open_router (401 Unauthorized)');
    expect(warning.textContent).toContain('The saved login for');
    const bdi = warning.querySelector('bdi[dir="ltr"]');
    expect(bdi?.textContent).toBe('open_router');

    const ideaInput = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    fireEvent.change(ideaInput, { target: { value: 'Build a calm invoice tracker' } });

    const startBtn = screen.getByTestId('home-start-button') as HTMLButtonElement;
    const interviewBtn = screen.getByTestId('home-interview-button') as HTMLButtonElement;
    expect(startBtn.disabled).toBe(true);
    expect(startBtn.getAttribute('aria-disabled')).toBe('true');
    expect(interviewBtn.disabled).toBe(true);
    expect(interviewBtn.getAttribute('aria-disabled')).toBe('true');

    fireEvent.click(startBtn);
    expect(client.createProject).not.toHaveBeenCalled();

    const proceedBtn = screen.getByTestId('home-provider-proceed');
    fireEvent.click(proceedBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('home-provider-warning')).toBeNull();
    });
    const enabledStartBtn = screen.getByTestId('home-start-button') as HTMLButtonElement;
    const enabledInterviewBtn = screen.getByTestId('home-interview-button') as HTMLButtonElement;
    expect(enabledStartBtn.disabled).toBe(false);
    expect(enabledInterviewBtn.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(enabledStartBtn);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(client.createProject).toHaveBeenCalledTimes(1);
      expect(client.restaffStaffing).toHaveBeenCalledTimes(1);
    });
    expect(client.startRun).not.toHaveBeenCalled();
  });

  it('keeps project-only creation usable when provider health blocks runs', async () => {
    const client = makeMockClient({
      listProviders: vi
        .fn()
        .mockResolvedValue([
          { name: 'open_router', kind: 'custom', enabled: true, last_test_ok: false },
        ]),
    });
    await renderHome({ client, locale: 'en' });
    await waitFor(() => expect(screen.getByTestId('home-provider-warning')).toBeDefined());
    fireEvent.click(screen.getByTestId('home-new-project-open'));
    fireEvent.change(
      within(screen.getByTestId('new-project-dialog')).getByRole('textbox', { name: 'Your idea' }),
      {
        target: { value: 'Create a project without starting a run' },
      }
    );
    const dialog = screen.getByTestId('new-project-dialog');
    const create = within(dialog).getByRole('button', { name: 'Create' });
    expect((create as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(create);
    await waitFor(() => expect(client.createProject).toHaveBeenCalledTimes(1));
    expect(client.startRun).not.toHaveBeenCalled();
  });

  it('hides warning banner and keeps Start enabled when routed provider has last_test_ok: true', async () => {
    const client = makeMockClient({
      listProviders: vi.fn().mockResolvedValue([
        {
          name: 'open_router',
          kind: 'custom',
          enabled: true,
          last_test_ok: true,
          last_test_at: 1700000000,
          last_test_error: null,
        },
      ]),
      providerAuthStatus: vi.fn().mockResolvedValue({ kind: 'authenticated' }),
    });

    await renderHome({ client, locale: 'en' });

    await waitFor(() => {
      expect(client.listProviders).toHaveBeenCalled();
    });
    expect(screen.queryByTestId('home-provider-warning')).toBeNull();

    const ideaInput = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    fireEvent.change(ideaInput, { target: { value: 'Build a calm invoice tracker' } });
    const startBtn = screen.getByTestId('home-start-button') as HTMLButtonElement;
    expect(startBtn.disabled).toBe(false);
  });

  it('falls back to checking enabled unauthenticated providers when role routings are empty', async () => {
    const client = makeMockClient({
      listRoleRoutings: vi.fn().mockResolvedValue([]),
      listProviders: vi.fn().mockResolvedValue([
        {
          name: '9router',
          kind: 'custom',
          enabled: true,
          last_test_ok: null,
        },
      ]),
      providerAuthStatus: vi.fn().mockResolvedValue({ kind: 'unauthenticated' }),
    });

    await renderHome({ client, locale: 'ar' });

    await waitFor(() => {
      expect(screen.getByTestId('home-provider-warning')).toBeDefined();
    });
    const warning = screen.getByTestId('home-provider-warning');
    expect(warning.querySelector('bdi[dir="ltr"]')?.textContent).toBe('9router');
    expect(warning.textContent).toContain('تعذّر استخدام تسجيل الدخول المحفوظ');
  });

  it('does not show warning when routed provider has has_stored_key: true even with last_test_ok: null and unauthenticated auth status', async () => {
    const client = makeMockClient({
      listProviders: vi.fn().mockResolvedValue([
        {
          name: 'open_router',
          kind: 'custom',
          enabled: true,
          last_test_ok: null,
          has_stored_key: true,
        },
      ]),
      providerAuthStatus: vi.fn().mockResolvedValue({ kind: 'unauthenticated' }),
    });

    await renderHome({ client, locale: 'en' });

    await waitFor(() => {
      expect(client.listProviders).toHaveBeenCalled();
    });
    expect(screen.queryByTestId('home-provider-warning')).toBeNull();

    const ideaInput = document.getElementById('home-idea-input') as HTMLTextAreaElement;
    fireEvent.change(ideaInput, { target: { value: 'Build a calm invoice tracker' } });
    const startBtn = screen.getByTestId('home-start-button') as HTMLButtonElement;
    expect(startBtn.disabled).toBe(false);
  });

  it('shows warning when routed provider has has_stored_key: false even with last_test_ok: null', async () => {
    const client = makeMockClient({
      listProviders: vi.fn().mockResolvedValue([
        {
          name: 'open_router',
          kind: 'custom',
          enabled: true,
          last_test_ok: null,
          has_stored_key: false,
        },
      ]),
      providerAuthStatus: vi.fn().mockResolvedValue({ kind: 'authenticated' }),
    });

    await renderHome({ client, locale: 'en' });

    await waitFor(() => {
      expect(screen.getByTestId('home-provider-warning')).toBeDefined();
    });
    const warning = screen.getByTestId('home-provider-warning');
    expect(warning.querySelector('bdi[dir="ltr"]')?.textContent).toBe('open_router');
  });

  it('routes projects-list RPC errors through describeRpcError instead of raw error alone', async () => {
    const client = makeMockClient({
      listProjects: vi.fn().mockRejectedValue(new Error('RPC error undefined: undefined')),
    });

    await renderHome({ client, locale: 'ar' });

    await waitFor(() => {
      expect(screen.getByTestId('home-error-banner')).toBeDefined();
    });
    const banner = screen.getByTestId('home-error-banner');
    expect(banner.textContent).toContain('أعاد الخادم خطأ.');
    expect(banner.textContent).toContain('RPC error undefined: undefined');
  });

  // RN-1: Home provider warning shows stored last_test_error
  it('RN-1: provider warning displays last_test_error when set', async () => {
    const client = makeMockClient({
      listProviders: vi.fn().mockResolvedValue([
        {
          name: 'open_router',
          kind: 'custom',
          enabled: true,
          last_test_ok: false,
          last_test_at: 1700000000,
          last_test_error: '401 Unauthorized',
        },
      ]),
      providerAuthStatus: vi.fn().mockResolvedValue({ kind: 'unauthenticated' }),
    });

    await renderHome({ client, locale: 'en' });

    await waitFor(() => {
      expect(screen.getByTestId('home-provider-warning')).toBeDefined();
    });

    const warning = screen.getByTestId('home-provider-warning');
    // Should contain the provider name
    expect(warning.textContent).toContain('open_router');
    // Should contain the last_test_error
    expect(warning.textContent).toContain('401 Unauthorized');
    // Should have bdi dir="auto" for the error
    const errorBdi = warning.querySelector('bdi[dir="auto"]');
    expect(errorBdi?.textContent).toBe('401 Unauthorized');
  });

  it('RN-1: provider warning renders cleanly when last_test_error is null', async () => {
    const client = makeMockClient({
      listProviders: vi.fn().mockResolvedValue([
        {
          name: 'open_router',
          kind: 'custom',
          enabled: true,
          last_test_ok: false,
          last_test_at: 1700000000,
          last_test_error: null,
        },
      ]),
      providerAuthStatus: vi.fn().mockResolvedValue({ kind: 'unauthenticated' }),
    });

    await renderHome({ client, locale: 'en' });

    await waitFor(() => {
      expect(screen.getByTestId('home-provider-warning')).toBeDefined();
    });

    const warning = screen.getByTestId('home-provider-warning');
    // Should contain the provider name
    expect(warning.textContent).toContain('open_router');
    // Should NOT have empty () from last_test_error
    expect(warning.textContent).not.toContain('()');
    // Should not have bdi dir="auto" for error when null
    const errorBdi = warning.querySelector('bdi[dir="auto"]');
    expect(errorBdi).toBeNull();
  });

  it('RN-1: provider warning displays last_test_error in Arabic RTL without corruption', async () => {
    const client = makeMockClient({
      listProviders: vi.fn().mockResolvedValue([
        {
          name: 'open_router',
          kind: 'custom',
          enabled: true,
          last_test_ok: false,
          last_test_at: 1700000000,
          last_test_error: '401 Unauthorized',
        },
      ]),
      providerAuthStatus: vi.fn().mockResolvedValue({ kind: 'unauthenticated' }),
    });

    await renderHome({ client, locale: 'ar' });

    await waitFor(() => {
      expect(screen.getByTestId('home-provider-warning')).toBeDefined();
    });

    const warning = screen.getByTestId('home-provider-warning');
    // Should contain the provider name in LTR
    const nameBdi = warning.querySelector('bdi[dir="ltr"]');
    expect(nameBdi?.textContent).toBe('open_router');
    // Should contain the last_test_error in auto dir
    const errorBdi = warning.querySelector('bdi[dir="auto"]');
    expect(errorBdi?.textContent).toBe('401 Unauthorized');
  });
});

describe('e2e failed-run recovery', () => {
  const failed = { ...SAMPLE_RUNS_P1[0]!, id: 'failed-retry' as RunId, status: 'failed' as const };
  it('disables Retry while pending and replaces failure with progress after success', async () => {
    let finish!: (value: RunSummary) => void;
    const client = makeMockClient({
      listRuns: vi.fn().mockResolvedValue([failed]),
      startRun: vi.fn(
        () =>
          new Promise<RunSummary>((resolve) => {
            finish = resolve;
          })
      ),
    });
    await renderHome({ client, locale: 'en' });
    const button = await screen.findByRole('button', { name: 'Retry' });
    fireEvent.click(button);
    expect(await screen.findByRole('button', { name: 'Retrying…' })).toBeDisabled();
    await act(async () => {
      finish({ ...failed, status: 'running' });
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Retry started');
  });
  it('renders a visible retry rejection', async () => {
    const client = makeMockClient({
      listRuns: vi.fn().mockResolvedValue([failed]),
      startRun: vi.fn().mockRejectedValue({ data: { kind: 'provider_no_credentials' } }),
    });
    await renderHome({ client, locale: 'en' });
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('home-retry-error')).toHaveTextContent(
      'no active credentials'
    );
  });
  it('warns about missing Git before entering an idea', async () => {
    const client = Object.assign(makeMockClient(), {
      projectGitStatus: vi.fn().mockResolvedValue({ git_available: false }),
    });
    await renderHome({ client, locale: 'en' });
    expect(await screen.findByTestId('home-git-warning')).toHaveTextContent('Git is not installed');
    expect(screen.getByRole('link', { name: 'Download Git' })).toHaveAttribute(
      'href',
      'https://git-scm.com/downloads'
    );
  });
});
