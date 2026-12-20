import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RunId, WarshaClient, WarshaEvent, ProjectSummary, RunSummary } from '@warsha/client';
import { I18nProvider } from '@warsha/i18n/v3';
import React from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

import { ClientProvider } from '../../app/ClientContext';

import { FactoryPage } from './index';

function run(id: string, status: string, projectId = 'proj-1'): RunSummary {
  return {
    id: id as RunSummary['id'],
    projectId: projectId as RunSummary['projectId'],
    stage: 'code',
    status,
    startedAt: '2026-11-18T10:00:00.000Z',
    updatedAt: '2026-11-18T10:05:00.000Z',
    runMode: 'agent',
  };
}

const PROJECT: ProjectSummary = {
  id: 'proj-1' as ProjectSummary['id'],
  name: 'Warsha',
  createdAt: '2026-11-18T09:00:00.000Z',
} as unknown as ProjectSummary;

function event(overrides: Partial<WarshaEvent> = {}): WarshaEvent {
  return {
    id: 'e1',
    runId: 'run-1',
    stage: 'code',
    role: 'coder',
    kind: 'AgentStep',
    payload: {},
    costCents: null,
    createdAt: '2026-11-18T10:00:00.000Z',
    deviceId: null,
    ...overrides,
  } as WarshaEvent;
}

function createMockClient(overrides: Partial<WarshaClient> = {}): WarshaClient {
  return {
    listProjects: vi.fn().mockResolvedValue([PROJECT]),
    listRuns: vi.fn().mockResolvedValue([run('run-1', 'running'), run('run-2', 'completed')]),
    getRunEvents: vi.fn().mockResolvedValue([]),
    getRunArtifacts: vi.fn().mockResolvedValue([]),
    subscribeRun: vi.fn().mockImplementation((runId: string) =>
      Promise.resolve({
        seq: 2,
        gap_detected: false,
        resync_required: false,
        dropped_count: 0,
        run: null,
        events:
          runId === 'run-1'
            ? [
                event({ id: 'e1' }),
                event({
                  id: 'e2',
                  kind: 'ToolCall',
                  payload: { tool: 'git_status', file: 'src/main.rs' },
                  costCents: 3,
                }),
              ]
            : [],
      })
    ),
    listRunSubtasks: vi.fn().mockResolvedValue([{ id: 'st-1' }, { id: 'st-2' }, { id: 'st-3' }]),
    cancelRun: vi.fn().mockResolvedValue({ ...run('run-1', 'cancelled') }),
    ...overrides,
  } as unknown as WarshaClient;
}

function renderFactory(client: WarshaClient, locale: 'en' | 'ar' = 'en') {
  return render(
    <ClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <FactoryPage />
      </I18nProvider>
    </ClientProvider>
  );
}

describe('Factory floor (E3)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi
        .fn()
        .mockReturnValue({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
    });
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('STOP-ALL cancels every active run exactly once', async () => {
    const cancelRun = vi.fn().mockResolvedValue(run('run-1', 'cancelled'));
    const client = createMockClient({
      listRuns: vi
        .fn()
        .mockResolvedValue([
          run('run-1', 'running'),
          run('run-3', 'paused'),
          run('run-2', 'completed'),
        ]),
      cancelRun,
    });
    renderFactory(client);
    const button = await screen.findByTestId('factory-owner-corner');
    expect(button).toBeDefined();
    await waitFor(() => expect(screen.getAllByText(/Stop All/i).length).toBeGreaterThan(0));
    fireEvent.click(screen.getByText(/Stop All/i));
    await waitFor(() => expect(cancelRun).toHaveBeenCalledTimes(2));
    expect((cancelRun.mock.calls[0] as unknown[])[0]).toBe('run-1');
    expect((cancelRun.mock.calls[1] as unknown[])[0]).toBe('run-3');
  });

  it('opens the agent panel with the same figures E4 derives from the event stream', async () => {
    renderFactory(createMockClient());
    await waitFor(() => expect(screen.getAllByTestId(/^factory-agent-/).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId(/^factory-agent-/)[0]);
    const panel = await screen.findByTestId('factory-agent-panel');
    expect(panel).toBeDefined();
    await waitFor(() => expect(screen.getByTestId('factory-panel-cost').textContent).toBe('3¢'));
    expect(screen.getByTestId('factory-panel-action').textContent).toContain('git_status');
    expect(screen.getByTestId('factory-panel-file').textContent).toBe('src/main.rs');
  });

  it('shows only hired roles from the immutable run snapshot', async () => {
    const client = createMockClient({
      getRunArtifacts: vi.fn().mockResolvedValue([{ name: 'approved_staffing', content: JSON.stringify({ roster: { members: [{ expert_id: 'custom/coder', role: 'coder' }] } }) }]),
      getRunEvents: vi.fn().mockResolvedValue([event({ id: 'unhired', role: 'marketer' })]),
    });
    renderFactory(client);
    await screen.findByTestId('factory-agent-run-1:coder');
    expect(screen.queryByTestId('factory-agent-run-1:marketer')).toBeNull();
  });

  it('keeps the owner Gate card for a staffed run waiting at a gate (W6)', async () => {
    const staffed = JSON.stringify({ roster: { members: [{ expert_id: 'custom/coder', role: 'coder' }] } });
    const client = createMockClient({
      listRuns: vi.fn().mockResolvedValue([{ ...run('run-1', 'running'), stage: 'gate_a' }]),
      getRunArtifacts: vi.fn().mockResolvedValue([{ name: 'approved_staffing', content: staffed }]),
      getRunEvents: vi.fn().mockResolvedValue([event({ id: 'unhired', role: 'marketer', stage: 'design' })]),
      subscribeRun: vi.fn().mockResolvedValue({ seq: 0, gap_detected: false, resync_required: false, dropped_count: 0, run: null, events: [] }),
    });
    renderFactory(client);
    await screen.findByTestId('factory-agent-run-1:owner');
    expect(screen.getByTestId('factory-needs-you')).toBeDefined();
    expect(screen.queryByTestId('factory-agent-run-1:marketer')).toBeNull();
  });

  it('shows the swarm banner for runs with subtasks', async () => {
    renderFactory(createMockClient());
    await waitFor(() => expect(screen.getAllByTestId(/^factory-swarm-/).length).toBeGreaterThan(0));
    // O-1: the banner names the project, not the internal run id.
    const banner = screen.getAllByTestId(/^factory-swarm-/)[0];
    expect(banner.textContent).toContain('Warsha');
    expect(banner.textContent).not.toContain('run-1');
  });

  it('localizes the list action, role, and cost in both languages', async () => {
    const client = createMockClient({
      listRuns: vi.fn().mockResolvedValue([run('run-1', 'running')]),
      subscribeRun: vi.fn().mockResolvedValue({
        seq: 1,
        gap_detected: false,
        resync_required: false,
        dropped_count: 0,
        run: null,
        events: [event({ kind: 'agent_step', role: 'intake', costCents: 1 })],
      }),
    });
    const { unmount } = renderFactory(client, 'en');
    await waitFor(() => expect(screen.getAllByTestId(/^factory-agent-/).length).toBeGreaterThan(0));
    fireEvent.keyDown(window, { key: 'l' });
    const english = await screen.findByTestId('factory-list-row-run-1:intake');
    expect(english.querySelector('[data-testid="factory-list-action"]')?.textContent).toBe(
      'Agent step'
    );
    expect(english.querySelector('[data-testid="factory-list-role"]')?.textContent).toBe('Intake');
    expect(english.querySelector('[data-testid="factory-list-cost"]')?.textContent).toBe('1¢');
    expect(english.textContent).not.toContain('agent_step');
    expect(english.querySelector('[data-testid="factory-list-role"]')?.textContent).not.toBe(
      'intake'
    );
    unmount();

    renderFactory(client, 'ar');
    await waitFor(() => expect(screen.getAllByTestId(/^factory-agent-/).length).toBeGreaterThan(0));
    fireEvent.keyDown(window, { key: 'l' });
    const arabic = await screen.findByTestId('factory-list-row-run-1:intake');
    expect(arabic.querySelector('[data-testid="factory-list-action"]')?.textContent).toBe(
      'خطوة الوكيل'
    );
    expect(arabic.querySelector('[data-testid="factory-list-role"]')?.textContent).toBe('الاستلام');
    expect(arabic.querySelector('[data-testid="factory-list-cost"]')?.textContent).toBe('1 سنت');
    expect(arabic.textContent).not.toContain('¢');
    expect(arabic.textContent).not.toContain('agent_step');
  });

  it('names the agent and the run naturally in the list and panel, with no internal id (O-1)', async () => {
    const client = createMockClient({
      listRuns: vi.fn().mockResolvedValue([run('01HZRUNLONGIDENTIFIER9', 'running')]),
      subscribeRun: vi.fn().mockResolvedValue({
        seq: 1,
        gap_detected: false,
        resync_required: false,
        dropped_count: 0,
        run: null,
        events: [event({ runId: '01HZRUNLONGIDENTIFIER9' as RunId, kind: 'agent_step', role: 'coder' })],
      }),
    });
    for (const locale of ['en', 'ar'] as const) {
      const { unmount } = renderFactory(client, locale);
      await waitFor(() => expect(screen.getAllByTestId(/^factory-agent-/).length).toBeGreaterThan(0));
      fireEvent.keyDown(window, { key: 'l' });
      const row = await screen.findByTestId('factory-list-row-01HZRUNLONGIDENTIFIER9:coder');
      expect(row.querySelector('[data-testid="factory-list-run"]')?.textContent).toBe('Warsha');
      expect(row.querySelector('[data-testid="factory-list-agent"]')?.textContent).toBe(
        row.querySelector('[data-testid="factory-list-role"]')?.textContent
      );
      expect(row.textContent).not.toContain('01HZRUNLONGIDENTIFIER9');
      expect(row.textContent).not.toContain(':coder');
      fireEvent.click(row);
      const panel = await screen.findByTestId('factory-agent-panel');
      expect(panel.querySelector('[data-testid="factory-panel-run"]')?.textContent).toBe('Warsha');
      expect(panel.textContent).not.toContain('01HZRUNLONGIDENTIFIER9');
      unmount();
    }
  });

  it('shows a plain placeholder, never the run id, when the project has no name in EN and AR (O-1)', async () => {
    const client = createMockClient({
      listProjects: vi.fn().mockResolvedValue([{ ...PROJECT, name: '' }]),
      listRuns: vi.fn().mockResolvedValue([run('01HZRUNLONGIDENTIFIER9', 'running')]),
      subscribeRun: vi.fn().mockResolvedValue({
        seq: 1,
        gap_detected: false,
        resync_required: false,
        dropped_count: 0,
        run: null,
        events: [event({ runId: '01HZRUNLONGIDENTIFIER9' as RunId, kind: 'agent_step', role: 'coder' })],
      }),
    });
    for (const [locale, expected] of [
      ['en', 'Untitled project'],
      ['ar', 'مشروع بلا اسم'],
    ] as const) {
      const { unmount } = renderFactory(client, locale);
      await waitFor(() => expect(screen.getAllByTestId(/^factory-agent-/).length).toBeGreaterThan(0));
      fireEvent.keyDown(window, { key: 'l' });
      const row = await screen.findByTestId('factory-list-row-01HZRUNLONGIDENTIFIER9:coder');
      expect(row.querySelector('[data-testid="factory-list-run"]')?.textContent).toBe(expected);
      expect(row.textContent).not.toContain('01HZRUNLONGIDENTIFIER9');
      fireEvent.click(row);
      const panel = await screen.findByTestId('factory-agent-panel');
      expect(panel.querySelector('[data-testid="factory-panel-run"]')?.textContent).toBe(expected);
      expect(panel.textContent).not.toContain('01HZRUNLONGIDENTIFIER9');
      unmount();
    }
  });

  it('toggles the list view by keypress and the aria-live region announces it', async () => {
    renderFactory(createMockClient());
    await waitFor(() => expect(screen.getAllByTestId(/^factory-agent-/).length).toBeGreaterThan(0));
    fireEvent.keyDown(window, { key: 'l' });
    await waitFor(() => expect(screen.getByTestId('factory-list-view')).toBeDefined());
    expect(screen.getByTestId('factory-list-status').getAttribute('aria-live')).toBe('polite');
  });

  it('places a waiting agent from persisted history when the live ring is empty', async () => {
    const client = createMockClient({
      listRuns: vi.fn().mockResolvedValue([run('run-1', 'running')]),
      getRunEvents: vi.fn().mockResolvedValue([
        event({ kind: 'AgentStep', stage: 'design', role: 'designer' }),
        event({
          id: 'e2',
          kind: 'StageStarted',
          role: null,
          stage: 'gate_a',
          payload: { from: 'design', to: 'gate_a' },
          createdAt: '2026-11-18T10:00:01.000Z',
        }),
      ]),
      subscribeRun: vi.fn().mockResolvedValue({
        seq: 0,
        gap_detected: false,
        resync_required: false,
        dropped_count: 0,
        run: null,
        events: [],
      }),
    });
    renderFactory(client);
    await waitFor(() => expect(screen.getByTestId('factory-agent-run-1:designer')).toBeDefined());
    expect(screen.getByTestId('factory-needs-you')).toBeDefined();
  });

  it('lays out 32 concurrent agents without overlap artefacts', async () => {
    const agents32 = Array.from({ length: 32 }, (_, index) =>
      event({ id: `e${index}`, runId: 'run-1' as RunId, role: 'coder', payload: { session: `s-${index}` } })
    );
    const client = createMockClient({
      subscribeRun: vi.fn().mockResolvedValue({
        seq: 32,
        gap_detected: false,
        resync_required: false,
        dropped_count: 0,
        run: null,
        events: agents32,
      }),
    });
    renderFactory(client);
    await waitFor(() => expect(screen.getAllByTestId(/^factory-agent-/)).toHaveLength(32));
  });

  it('drops every transition under prefers-reduced-motion', async () => {
    const matchMedia = vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaQueryList);
    renderFactory(createMockClient());
    await waitFor(() => expect(screen.getByTestId('factory-floor').className).toContain('reduced'));
    matchMedia.mockRestore();
  });

  it('stops the idle tick when the tab is hidden (no rAF while hidden)', async () => {
    const spy = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
    renderFactory(createMockClient());
    await waitFor(() => expect(spy.mock.calls.length).toBeGreaterThan(0));
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    fireEvent(document, new Event('visibilitychange'));
    const afterHide = spy.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(spy.mock.calls.length).toBe(afterHide);
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  });

  it('places active non-gate snake_case runs at their working station with localized actions in Arabic', async () => {
    const client = createMockClient({
      listRuns: vi.fn().mockResolvedValue([
        { ...run('run-1', 'running'), stage: 'research' },
      ]),
      subscribeRun: vi.fn().mockResolvedValue({
        seq: 2,
        gap_detected: false,
        resync_required: false,
        dropped_count: 0,
        run: null,
        events: [
          event({
            id: 'e1',
            kind: 'stage_started',
            role: 'researcher',
            stage: 'research',
            payload: { action: 'start_run' },
          }),
        ],
      }),
    });
    renderFactory(client, 'ar');
    const marker = await screen.findByTestId('factory-agent-run-1:researcher');
    // Planning station work row is at y=120, not break area y=258.
    expect(marker.getAttribute('transform')).toContain(', 120)');
    expect(marker.getAttribute('transform')).not.toContain(', 258)');

    fireEvent.keyDown(window, { key: 'l' });
    const row = await screen.findByTestId('factory-list-row-run-1:researcher');
    expect(row.querySelectorAll('td')[1]?.textContent).toBe('يعمل');
    const action = row.querySelector('[data-testid="factory-list-action"]')?.textContent ?? '';
    expect(action).toBe('بدأت المرحلة: بدء التشغيل');
    expect(action).not.toContain('start_run');
  });

  it('ignores the l/L view shortcut when modifier keys are pressed or an editable element is focused/targeted', async () => {
    const client = createMockClient({
      listRuns: vi.fn().mockResolvedValue([run('run-1', 'running')]),
    });
    renderFactory(client);
    await screen.findByTestId('factory-agent-run-1:coder');
    expect(screen.getByTestId('factory-floor')).toBeDefined();

    // Modifier combinations must not toggle to list view.
    for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
      fireEvent.keyDown(window, { key: 'l', ...modifier });
      expect(screen.getByTestId('factory-floor')).toBeDefined();
      expect(screen.queryByTestId('factory-list')).toBeNull();
    }

    // Editable targets (INPUT, TEXTAREA, SELECT, contenteditable) must not toggle.
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const select = document.createElement('select');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    document.body.append(input, textarea, select, editable);

    try {
      for (const el of [input, textarea, select, editable]) {
        el.focus();
        fireEvent.keyDown(el, { key: 'l', bubbles: true });
        fireEvent.keyDown(el, { key: 'L', bubbles: true });
        expect(screen.getByTestId('factory-floor')).toBeDefined();
        expect(screen.queryByTestId('factory-list')).toBeNull();
      }
      // Also guard when window receives the keydown while an input has activeElement focus.
      input.focus();
      fireEvent.keyDown(window, { key: 'L' });
      expect(screen.getByTestId('factory-floor')).toBeDefined();
      expect(screen.queryByTestId('factory-list')).toBeNull();
    } finally {
      input.remove();
      textarea.remove();
      select.remove();
      editable.remove();
    }

    // Bare 'L' when focus is outside editable elements still toggles cleanly.
    (document.body as HTMLElement).focus();
    fireEvent.keyDown(window, { key: 'L' });
    expect(await screen.findByTestId('factory-list-view')).toBeDefined();
  });
});
