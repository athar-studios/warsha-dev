import { invoke } from '@tauri-apps/api/core';
import type { GateSummary, McpApproval, ProjectSummary, RunSummary, Stage } from '@warsha/client';
import { useT } from '@warsha/i18n/v3';
import {
  Badge,
  Banner,
  Button,
  IconButton,
  IconInbox,
  IconSettings,
  radioActivation,
  ToastProvider,
  TopBar,
  useToast,
} from '@warsha/ui/v3';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { useAction } from '../../actions';
import { useClient, useReloadClient } from '../../app/ClientContext';
import { useDataReady } from '../../app/DataReadyContext';
import { useDensity, type AppMode } from '../../app/DensityContext';
import { subscribeToast, type ToastMessage } from '../../app/toast';
import { useSoundCues } from '../../app/useSoundCues';
import { isDaemonHealthy, useHealth, useProjects } from '../../data';
import { mergeRunUpdates, useRunUpdates } from '../../data/runUpdates';
import { useNavigate, useRoute } from '../../router';
import {
  countWaitingDecisions,
  bindDecisionClient,
  getDecidedDecisionIds,
  subscribeDecidedDecisions,
} from '../../state';

import '@warsha/ui/v3/tokens/tokens.css';

import { FrameProjectSwitcher } from './FrameProjectSwitcher';
import { QuotaGaugeButton } from './QuotaGaugeButton';
import './frame.css';

export interface FrameProps {
  children?: React.ReactNode;
}

/**
 * Counts waiting gates limited strictly to the gate at the run's CURRENT stage.
 * Amendment §5.5-b: never count future gates.
 */
export function countPendingGatesAtCurrentStage(
  gates: readonly GateSummary[],
  runStage: Stage
): number {
  return gates.filter((gate) => gate.state.state === 'pending' && gate.stage === runStage).length;
}

function ToastBridge(): null {
  const { toast, dismiss } = useToast();
  const t = useT();

  useEffect(() => {
    return subscribeToast((msg: ToastMessage) => {
      if (msg.dismiss === true) {
        if (msg.id !== undefined) dismiss(msg.id);
        return;
      }
      const variantMap = {
        error: 'danger',
        warning: 'attention',
        success: 'success',
        info: 'info',
      } as const;
      const variant = variantMap[msg.type] ?? 'info';
      toast({
        id: msg.id,
        variant,
        description: msg.message,
        dismissLabel: t('common.close'),
      });
    });
  }, [toast, dismiss, t]);

  return null;
}

export function Frame({ children }: FrameProps): React.ReactElement {
  const t = useT();
  const { isReady } = useDataReady();
  const { mode, density, setMode } = useDensity();
  const client = useClient();
  const reloadClient = useReloadClient();
  const navigate = useNavigate();
  const { params, area, pathname } = useRoute();

  const projectsResult = useProjects();
  const healthResult = useHealth();

  // The Decisions badge reads the SAME selector the Decisions page lists (state.ts), over the same
  // daemon inputs: ended runs never wait, gates count at their run's current stage, MCP asks count too.
  const [waitingInputs, setWaitingInputs] = useState<{
    gatesByRun: Record<string, GateSummary[]>;
    mcpApprovals: McpApproval[];
  }>({ gatesByRun: {}, mcpApprovals: [] });
  const decidedIds = useSyncExternalStore(
    subscribeDecidedDecisions,
    getDecidedDecisionIds,
    getDecidedDecisionIds
  );
  const [runSnapshots, setRunsByProject] = useState<Record<string, RunSummary[]>>({});
  const [waitingRunIds, setWaitingRunIds] = useState<ReadonlySet<string>>(new Set());
  const runUpdates = useRunUpdates(client);
  const runsByProject = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(runSnapshots).map(([id, runs]) => [id, mergeRunUpdates(runs, runUpdates)])
      ),
    [runSnapshots, runUpdates]
  );
  const initialModeSyncedRef = useRef(false);

  // Sync mode with Tauri shell config on mount if available
  useEffect(() => {
    if (initialModeSyncedRef.current) return;
    initialModeSyncedRef.current = true;

    try {
      invoke<string>('get_config', { key: 'app_mode' })
        .then((stored) => {
          const normalized = stored === 'advanced' ? 'developers' : stored;
          if (normalized === 'simple' || normalized === 'factory' || normalized === 'developers') {
            setMode(normalized);
          }
        })
        .catch(() => {
          // Ignore in non-Tauri / test environments
        });
    } catch {
      // Ignore invoke failure
    }
  }, [setMode]);

  // Keep mode in sync when route changes to a mode-specific area. The home
  // forcing applies only when the route *arrives* at home from another area
  // (factory/developers) — not on the home render right after the route settled,
  // not when the stored app_mode has just been applied, and not when the user
  // toggles the mode on home. Otherwise a config-selected or user-selected mode
  // on home would be reverted every render.
  const previousAreaRef = useRef<unknown>(null);
  useEffect(() => {
    const previousArea = previousAreaRef.current;
    previousAreaRef.current = area;
    if (area === 'factory' && mode !== 'factory') {
      setMode('factory');
    } else if (area === 'developers' && mode !== 'developers') {
      setMode('developers');
    } else if (area === 'home' && previousArea !== 'home' && mode !== 'simple') {
      setMode('simple');
    }
  }, [area, mode, setMode]);

  useEffect(() => {
    bindDecisionClient(client);
  }, [client]);

  // Load runs and count inbox decisions across all projects
  useEffect(() => {
    if (!client || !projectsResult.data || projectsResult.data.length === 0) {
      setWaitingInputs({ gatesByRun: {}, mcpApprovals: [] });
      setRunsByProject({});
      return;
    }

    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const projectList = projectsResult.data;

    const loadData = async (): Promise<void> => {
      const runsMap: Record<string, RunSummary[]> = {};
      const gatesMap: Record<string, GateSummary[]> = {};
      const waitingIds = new Set<string>();

      await Promise.all(
        projectList.map(async (project: ProjectSummary) => {
          try {
            const runs = await client.listRuns(project.id);
            runsMap[project.id] = runs;

            // For each non-terminal run, inspect gates.list
            for (const run of runs) {
              if (
                run.status === 'completed' ||
                run.status === 'cancelled' ||
                run.status === 'failed'
              ) {
                continue;
              }

              try {
                const gates = await client.getGates(run.id);
                gatesMap[run.id] = gates;
                // Amendment §5.5-b: only count the gate at the run's current stage
                if (countPendingGatesAtCurrentStage(gates, run.stage) > 0) waitingIds.add(run.id);
              } catch {
                // Ignore gate query failure for single run
              }
            }
          } catch {
            // Ignore run query failure for single project
          }
        })
      );

      // MCP asks are part of the Decisions list, so they are part of its badge. A daemon without the
      // queue, or a failed read, contributes none — the same answer the page shows in that case.
      let approvals: McpApproval[] = [];
      try {
        if (typeof client.mcpApprovalsList === 'function') {
          approvals = await client.mcpApprovalsList();
        }
      } catch {
        approvals = [];
      }

      if (active) {
        setRunsByProject(runsMap);
        setWaitingInputs({ gatesByRun: gatesMap, mcpApprovals: approvals });
        setWaitingRunIds(waitingIds);
        // runs.start returns before intake finishes; project actions also update the
        // daemon independently of this frame. Read authoritative rows, never infer
        // status from an error event (provider_required is a pause, not a failure).
        timer = setTimeout(() => void loadData(), 30_000);
      }
    };

    const stream = typeof client.watchEvents === 'function' ? client.watchEvents({
      onEvent: (event) => {
        if (!event.runId || !active) return;
        void client.getRun(event.runId).then(async (run) => {
          if (!active) return;
          setRunsByProject((previous) => {
            const rows = previous[run.projectId] ?? [];
            return { ...previous, [run.projectId]: [...rows.filter((row) => row.id !== run.id), run] };
          });
          const gates = await client.getGates(run.id);
          if (!active) return;
          setWaitingInputs((previous) => ({ ...previous, gatesByRun: { ...previous.gatesByRun, [run.id]: gates } }));
          setWaitingRunIds((previous) => {
            const next = new Set(previous);
            if (countPendingGatesAtCurrentStage(gates, run.stage) > 0) next.add(run.id);
            else next.delete(run.id);
            return next;
          });
        }).catch(() => { /* The bounded safety snapshot repairs unavailable rows. */ });
      },
    }) : null;
    void loadData();

    return () => {
      stream?.close();
      active = false;
      clearTimeout(timer);
    };
  }, [client, projectsResult.data]);

  const inboxCount = useMemo(
    () =>
      countWaitingDecisions({
        projects: projectsResult.data,
        runsByProject,
        gatesByRun: waitingInputs.gatesByRun,
        mcpApprovals: waitingInputs.mcpApprovals,
        decidedIds,
      }),
    [projectsResult.data, runsByProject, waitingInputs, decidedIds]
  );

  // R-UI-3 D2-e: the two optional cues observe the numbers this screen already computes (`inboxCount`,
  // `runsByProject`) and never add a refresh of their own — no polling, no subscription, no new RPC. The cue is
  // an addition to the inbox badge / run status chip, never a replacement (D2-d).
  useSoundCues({ inboxCount, runsByProject });

  const isOnline = isDaemonHealthy(healthResult.data?.status) && healthResult.status === 'ready';
  const daemonOffline =
    healthResult.status === 'error' || (!isOnline && healthResult.status !== 'loading');

  const retryAction = useAction('frame.daemon.retry', async () => {
    let activeClient = client;

    // Detect Tauri runtime cleanly
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

    if (isTauri) {
      // In Tauri: if no client OR health fails, invoke retry_daemon first
      let needsRetryDaemon = !activeClient;
      if (activeClient) {
        try {
          const health = await activeClient.health();
          if (!health || !health.status || !isDaemonHealthy(health.status)) {
            needsRetryDaemon = true;
          }
        } catch {
          needsRetryDaemon = true;
        }
      }

      if (needsRetryDaemon) {
        try {
          await invoke('retry_daemon');
        } catch (err) {
          // retry_daemon rejected - surface exact shell reason
          const msg = err instanceof Error ? err.message : String(err);
          // Ensure health reloads so banner reflects latest state
          healthResult.reload();
          throw new Error(msg);
        }
      }

      // Reload client to pick up updated daemon_url/daemon_ws_url/daemon_token
      if (reloadClient) {
        activeClient = await reloadClient();
      }
    } else {
      // Non-Tauri / browser: just reload client if needed
      if (!activeClient && reloadClient) {
        activeClient = await reloadClient();
      }
    }

    if (!activeClient) {
      healthResult.reload();
      throw new Error(t('frame.daemon_offline'));
    }

    // Verify daemon is healthy
    await activeClient.health();
    healthResult.reload();
    projectsResult.reload();
  });

  const handleSwitchMode = useCallback(
    (nextMode: AppMode): void => {
      setMode(nextMode);
      try {
        invoke('set_config', { key: 'app_mode', value: nextMode }).catch(() => {
          // Ignore in non-Tauri / test environments
        });
      } catch {
        // Ignore in non-Tauri / test environments
      }
      if (nextMode === 'factory') {
        navigate('/factory');
      } else if (nextMode === 'developers') {
        navigate('/developers');
      } else {
        navigate('/');
      }
    },
    [setMode, navigate]
  );

  const handleModeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, current: AppMode): void => {
      if (
        e.key === 'ArrowRight' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowUp'
      ) {
        e.preventDefault();
        const modes: AppMode[] = ['simple', 'factory', 'developers'];
        const idx = modes.indexOf(current);
        const isRtl = document.documentElement.dir === 'rtl';
        let delta = 0;
        if (e.key === 'ArrowRight') delta = isRtl ? -1 : 1;
        else if (e.key === 'ArrowLeft') delta = isRtl ? 1 : -1;
        else if (e.key === 'ArrowDown') delta = 1;
        else if (e.key === 'ArrowUp') delta = -1;

        const next = modes[(idx + delta + modes.length) % modes.length];
        handleSwitchMode(next);
        const group = e.currentTarget.parentElement;
        const nextAction = next === 'developers' ? 'frame.mode.advanced' : `frame.mode.${next}`;
        const target = group?.querySelector<HTMLButtonElement>(
          `[data-action="${nextAction}"], [data-action="frame.mode.${next}"]`
        );
        target?.focus();
      }
    },
    [handleSwitchMode]
  );

  const handleSkipToMain = (e: React.MouseEvent<HTMLAnchorElement>): void => {
    e.preventDefault();
    const main = document.getElementById('main');
    main?.focus();
  };

  const handleOpenInbox = (): void => {
    if (pathname === '/inbox' || area === 'inbox') {
      navigate('/');
    } else {
      navigate('/inbox');
    }
  };

  const handleOpenSettings = (): void => {
    navigate('/settings/general');
  };

  const handleSelectProject = (projectId: string): void => {
    navigate(`/p/${projectId}`);
  };

  const handleNewProject = (): void => {
    projectsResult.reload();
    navigate('/');
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const composer = document.querySelector('main textarea') as HTMLElement | null;
        composer?.focus();
      });
    }
  };

  const inboxAriaLabel =
    inboxCount > 0 ? t('frame.inbox_pending', { count: inboxCount }) : t('frame.inbox_label');

  const brandElement = useMemo(
    () => (
      <div className="v3-frame-brand">
        <svg viewBox="0 0 24 24" className="v3-frame-brand-hex" aria-hidden="true">
          <path d="M12 2l8.66 5v10L12 22l-8.66-5V7z" fill="var(--w-primary)" />
          <circle cx="12" cy="12" r="3.5" fill="var(--w-on-primary)" />
        </svg>
        <span>{t('common.app_name')}</span>
      </div>
    ),
    [t]
  );

  const modeSwitchElement = useMemo(
    () => (
      <div
        role="radiogroup"
        aria-label={t('frame.mode_label')}
        className="w-segmented"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          backgroundColor: 'var(--w-sunken)',
          borderRadius: 'var(--w-radius-sm)',
          padding: 'var(--w-space-1)',
          gap: 'var(--w-space-1)',
          fontFamily: 'var(--w-font-sans)',
        }}
      >
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'simple'}
          tabIndex={mode === 'simple' ? 0 : -1}
          data-action="frame.mode.simple"
          {...radioActivation(() => handleSwitchMode('simple'), {
            onKeyDown: (e) => handleModeKeyDown(e, 'simple'),
          })}
          className={`w-segmented__item ${mode === 'simple' ? 'w-segmented__item--selected' : ''}`.trim()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: 'none',
            borderRadius: 'var(--w-radius-sm)',
            paddingBlock: 'var(--w-space-1)',
            paddingInline: 'var(--w-space-3)',
            minBlockSize: 'var(--w-control-height)',
            fontSize: 'var(--w-font-size-sm)',
            lineHeight: 'var(--w-line-height-sm)',
            fontWeight:
              mode === 'simple' ? 'var(--w-font-weight-medium)' : 'var(--w-font-weight-regular)',
            backgroundColor: mode === 'simple' ? 'var(--w-surface)' : 'transparent',
            color: mode === 'simple' ? 'var(--w-text)' : 'var(--w-text-muted)',
            boxShadow: mode === 'simple' ? 'var(--w-shadow-1)' : 'none',
            cursor: 'pointer',
            transition:
              'background-color var(--w-dur-fast) var(--w-ease), color var(--w-dur-fast) var(--w-ease)',
          }}
        >
          {t('frame.mode_simple')}
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'factory'}
          tabIndex={mode === 'factory' ? 0 : -1}
          data-action="frame.mode.factory"
          {...radioActivation(() => handleSwitchMode('factory'), {
            onKeyDown: (e) => handleModeKeyDown(e, 'factory'),
          })}
          className={`w-segmented__item ${mode === 'factory' ? 'w-segmented__item--selected' : ''}`.trim()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: 'none',
            borderRadius: 'var(--w-radius-sm)',
            paddingBlock: 'var(--w-space-1)',
            paddingInline: 'var(--w-space-3)',
            minBlockSize: 'var(--w-control-height)',
            fontSize: 'var(--w-font-size-sm)',
            lineHeight: 'var(--w-line-height-sm)',
            fontWeight:
              mode === 'factory' ? 'var(--w-font-weight-medium)' : 'var(--w-font-weight-regular)',
            backgroundColor: mode === 'factory' ? 'var(--w-surface)' : 'transparent',
            color: mode === 'factory' ? 'var(--w-text)' : 'var(--w-text-muted)',
            boxShadow: mode === 'factory' ? 'var(--w-shadow-1)' : 'none',
            cursor: 'pointer',
            transition:
              'background-color var(--w-dur-fast) var(--w-ease), color var(--w-dur-fast) var(--w-ease)',
          }}
        >
          {t('frame.mode_factory')}
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'developers'}
          tabIndex={mode === 'developers' ? 0 : -1}
          data-action="frame.mode.advanced"
          {...radioActivation(() => handleSwitchMode('developers'), {
            onKeyDown: (e) => handleModeKeyDown(e, 'developers'),
          })}
          className={`w-segmented__item ${mode === 'developers' ? 'w-segmented__item--selected' : ''}`.trim()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: 'none',
            borderRadius: 'var(--w-radius-sm)',
            paddingBlock: 'var(--w-space-1)',
            paddingInline: 'var(--w-space-3)',
            minBlockSize: 'var(--w-control-height)',
            fontSize: 'var(--w-font-size-sm)',
            lineHeight: 'var(--w-line-height-sm)',
            fontWeight:
              mode === 'developers'
                ? 'var(--w-font-weight-medium)'
                : 'var(--w-font-weight-regular)',
            backgroundColor: mode === 'developers' ? 'var(--w-surface)' : 'transparent',
            color: mode === 'developers' ? 'var(--w-text)' : 'var(--w-text-muted)',
            boxShadow: mode === 'developers' ? 'var(--w-shadow-1)' : 'none',
            cursor: 'pointer',
            transition:
              'background-color var(--w-dur-fast) var(--w-ease), color var(--w-dur-fast) var(--w-ease)',
          }}
        >
          {t('frame.mode_advanced')}
        </button>
      </div>
    ),
    [mode, t, handleSwitchMode, handleModeKeyDown]
  );

  const projectSwitcherElement = (
    <FrameProjectSwitcher
      currentProjectId={params.projectId}
      projects={projectsResult.data ?? []}
      runsByProject={runsByProject}
      waitingRunIds={waitingRunIds}
      onSelectProject={handleSelectProject}
      onNewProject={handleNewProject}
    />
  );

  const inboxElement = (
    <div className="v3-frame-inbox-wrap">
      <IconButton
        icon={<IconInbox />}
        label={inboxAriaLabel}
        onClick={handleOpenInbox}
        data-action="frame.inbox.open"
      />
      {inboxCount > 0 && (
        <span className="v3-frame-inbox-badge" aria-hidden="true">
          <Badge count={inboxCount} variant="attention" />
        </span>
      )}
    </div>
  );

  const settingsElement = (
    <IconButton
      icon={<IconSettings />}
      label={t('frame.settings_label')}
      onClick={handleOpenSettings}
      data-action="frame.settings.open"
    />
  );

  const retryButtonElement = (
    <Button
      variant="secondary"
      size="sm"
      loading={retryAction.pending}
      onClick={() => {
        void retryAction.run();
      }}
      data-action="frame.daemon.retry"
    >
      {t('common.retry')}
    </Button>
  );

  return (
    <ToastProvider label={t('frame.notifications_label')}>
      <ToastBridge />
      <div data-density={density} className="v3-frame-root">
        <a
          href="#main"
          data-action="frame.skip-to-main"
          onClick={handleSkipToMain}
          className="v3-frame-skip"
        >
          {t('frame.skip_to_main')}
        </a>

        <header className="w-app-frame__header">
          <TopBar
            brand={brandElement}
            projectSwitcher={projectSwitcherElement}
            modeSwitch={modeSwitchElement}
            inbox={inboxElement}
            settings={settingsElement}
            actions={<QuotaGaugeButton />}
          />
        </header>

        {daemonOffline && (
          <div
            role="region"
            aria-label={t('frame.daemon_status_label')}
            className="v3-frame-banner"
          >
            <Banner variant="danger" action={retryButtonElement}>
              {t('frame.daemon_offline')}
            </Banner>
          </div>
        )}

        <main
          id="main"
          tabIndex={-1}
          data-ready={isReady ? 'true' : 'false'}
          className="v3-frame-main"
        >
          {children}
        </main>
      </div>
    </ToastProvider>
  );
}

export default Frame;
