import type {
  PullRequestChecksSummary,
  PullRequestMergeMethod,
  PullRequestRecord,
  RunId,
} from '@warsha/client';
import { useT } from '@warsha/i18n/v3';
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  IconCheck,
  IconExternal,
  IconGitBranch,
  IconRefresh,
  Select,
  TextField,
} from '@warsha/ui/v3';
import React, { useCallback, useEffect, useState } from 'react';

import { useClient } from '../app/ClientContext';

export interface PullRequestPanelProps {
  projectId: string;
  runId?: string;
  allowCreate?: boolean;
  filterPendingGate?: boolean;
  onPendingChange?: (count: number) => void;
  title?: string;
  subtitle?: string;
  compactEmpty?: boolean;
}

function stateBadgeVariant(state: PullRequestRecord['state']): 'primary' | 'attention' | 'neutral' {
  if (state === 'merged') return 'primary';
  if (state === 'open') return 'attention';
  return 'neutral';
}

function gateBadgeVariant(
  gate: PullRequestRecord['merge_gate_status']
): 'primary' | 'attention' | 'neutral' {
  if (gate === 'approved') return 'primary';
  if (gate === 'rejected') return 'neutral';
  return 'attention';
}

export const PullRequestPanel: React.FC<PullRequestPanelProps> = ({
  projectId,
  runId,
  allowCreate = false,
  filterPendingGate = false,
  onPendingChange,
  title,
  subtitle,
  compactEmpty = false,
}) => {
  const t = useT();
  const client = useClient();

  const [prs, setPrs] = useState<PullRequestRecord[]>([]);
  const [ciRepairs, setCiRepairs] = useState<Record<string, { attempts: number; escalated: boolean }>>({});
  const [checksById, setChecksById] = useState<Record<string, PullRequestChecksSummary>>({});
  const [rejectNotes, setRejectNotes] = useState<Record<string, string>>({});
  const [mergeMethods, setMergeMethods] = useState<Record<string, PullRequestMergeMethod>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPrs = useCallback(async () => {
    if (!client || typeof client.listPullRequests !== 'function' || !projectId) return;
    try {
      const list = await client.listPullRequests(projectId);
      setPrs(list);
      if (typeof client.getRunArtifacts === 'function') {
        const repairs: Record<string, { attempts: number; escalated: boolean }> = {};
        await Promise.all(list.map(async (pr) => {
          if (!pr.run_id) return;
          const artifacts = await client.getRunArtifacts(pr.run_id as RunId);
          const artifact = artifacts.find((item) => item.name === `ci_repair_${pr.id}`);
          if (!artifact) return;
          const value: unknown = JSON.parse(artifact.content);
          if (typeof value === 'object' && value !== null && 'attempts' in value && typeof value.attempts === 'number' && 'escalated' in value && typeof value.escalated === 'boolean') {
            repairs[pr.id] = { attempts: value.attempts, escalated: value.escalated };
          }
        }));
        setCiRepairs(repairs);
      }
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [client, projectId]);

  useEffect(() => {
    void loadPrs();
    const timer = window.setInterval(() => { void loadPrs(); }, 30000);
    return () => window.clearInterval(timer);
  }, [loadPrs]);

  useEffect(() => {
    if (!onPendingChange) return;
    const pendingCount = prs.filter(
      (pr) => pr.state === 'open' && pr.merge_gate_status === 'pending'
    ).length;
    onPendingChange(pendingCount);
  }, [prs, onPendingChange]);

  const visiblePrs = filterPendingGate
    ? prs.filter((pr) => pr.state === 'open' && pr.merge_gate_status === 'pending')
    : prs;

  if (compactEmpty && visiblePrs.length === 0 && !error) {
    return null;
  }

  const updateRecord = (updated: PullRequestRecord): void => {
    setPrs((prev) =>
      prev.some((item) => item.id === updated.id)
        ? prev.map((item) => (item.id === updated.id ? updated : item))
        : [updated, ...prev]
    );
  };

  const handleCreate = async (): Promise<void> => {
    if (!client || typeof client.createPullRequest !== 'function' || !runId) return;
    setBusyKey('create');
    setError(null);
    try {
      const created = await client.createPullRequest({
        run_id: runId,
      });
      updateRecord(created);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCheckCi = async (id: string): Promise<void> => {
    if (!client || typeof client.pullRequestChecks !== 'function') return;
    setBusyKey(`checks:${id}`);
    setError(null);
    try {
      const summary = await client.pullRequestChecks(id);
      setChecksById((prev) => ({ ...prev, [id]: summary }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyKey(null);
    }
  };

  const handleApproveGate = async (id: string): Promise<void> => {
    if (!client || typeof client.approvePullRequestMerge !== 'function') return;
    setBusyKey(`approve:${id}`);
    setError(null);
    try {
      const method = mergeMethods[id] ?? 'merge';
      const updated = await client.approvePullRequestMerge(id, method);
      updateRecord(updated);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyKey(null);
    }
  };

  const handleRejectGate = async (id: string): Promise<void> => {
    if (!client || typeof client.rejectPullRequestMerge !== 'function') return;
    setBusyKey(`reject:${id}`);
    setError(null);
    try {
      const reason = rejectNotes[id]?.trim() || undefined;
      const updated = await client.rejectPullRequestMerge(id, reason);
      updateRecord(updated);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyKey(null);
    }
  };

  const handleMerge = async (id: string): Promise<void> => {
    if (!client || typeof client.mergePullRequest !== 'function') return;
    setBusyKey(`merge:${id}`);
    setError(null);
    try {
      const method = mergeMethods[id] ?? 'merge';
      const updated = await client.mergePullRequest(id, method);
      updateRecord(updated);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <Card
      title={title ?? t('bench.pr.title')}
      subtitle={subtitle}
      data-testid="pr-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--w-space-3)',
      }}
    >
      {allowCreate ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--w-space-2)',
            flexWrap: 'wrap',
          }}
        >
          <Button
            variant="secondary"
            size="sm"
            icon={<IconGitBranch size={14} />}
            loading={busyKey === 'create'}
            disabled={busyKey !== null || !runId}
            onClick={() => void handleCreate()}
            data-action="bench.pr.create"
            data-testid="pr-create-btn"
          >
            {t('bench.pr.create')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={<IconRefresh size={14} />}
            disabled={busyKey !== null}
            onClick={() => void loadPrs()}
            data-action="bench.pr.reload"
            data-testid="pr-reload-btn"
          >
            {t('inbox.retry')}
          </Button>
        </div>
      ) : null}

      {error ? (
        <Banner variant="danger" data-testid="pr-error-banner">
          {error}
        </Banner>
      ) : null}

      {visiblePrs.length === 0 ? (
        <EmptyState
          icon={<IconGitBranch size={20} />}
          title={t('bench.pr.empty')}
          data-testid="pr-empty"
        />
      ) : (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--w-space-3)',
          }}
        >
          {visiblePrs.map((pr) => {
            const checks = checksById[pr.id];
            const selectedMethod = mergeMethods[pr.id] ?? pr.merge_method ?? 'merge';
            const canMerge = pr.state === 'open' && pr.merge_gate_status === 'approved';
            const stateLabel =
              pr.state === 'merged'
                ? t('bench.pr.state_merged')
                : pr.state === 'closed'
                  ? t('bench.pr.state_closed')
                  : t('bench.pr.state_open');
            const gateLabel =
              pr.merge_gate_status === 'approved'
                ? t('bench.pr.gate_approved')
                : pr.merge_gate_status === 'rejected'
                  ? t('bench.pr.gate_rejected')
                  : t('bench.pr.gate_pending');

            return (
              <div
                key={pr.id}
                data-testid={`pr-item-${pr.pr_number}`}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 'var(--w-space-2)',
                  padding: 'var(--w-space-3)',
                  borderRadius: 'var(--w-radius-md)',
                  border: 'var(--w-border-width) solid var(--w-line)',
                  background: 'var(--w-sunken)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 'var(--w-space-2)',
                    flexWrap: 'wrap',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 'var(--w-space-2)',
                      flexWrap: 'wrap',
                    }}
                  >
                    <strong>
                      <bdi dir="auto">
                        #{pr.pr_number} · {pr.title}
                      </bdi>
                    </strong>
                    <Badge variant={stateBadgeVariant(pr.state)}>{stateLabel}</Badge>
                    <Badge variant={gateBadgeVariant(pr.merge_gate_status)}>{gateLabel}</Badge>
                  </div>
                  <a
                    href={pr.html_url}
                    target="_blank"
                    rel="noreferrer"
                    data-testid={`pr-link-${pr.pr_number}`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 'var(--w-space-1)',
                    }}
                  >
                    <IconExternal size={14} />
                    <span>{t('bench.pr.open_github')}</span>
                  </a>
                </div>

                <div>
                  <bdi dir="ltr">
                    {pr.head_branch} → {pr.base_branch}
                  </bdi>
                </div>

                {ciRepairs[pr.id] ? (
                  <Banner variant={ciRepairs[pr.id].escalated ? 'attention' : 'info'} title={t(ciRepairs[pr.id].escalated ? 'bench.pr.ci_escalated' : 'bench.pr.ci_repairing')}>
                    {t('bench.pr.ci_attempts', { count: ciRepairs[pr.id].attempts })}
                  </Banner>
                ) : null}

                {pr.state === 'open' && pr.merge_gate_status !== 'approved' ? (
                  <Banner variant="attention" data-testid={`pr-merge-locked-${pr.pr_number}`}>
                    {t('bench.pr.merge_locked')}
                  </Banner>
                ) : null}

                {pr.rejected_reason ? (
                  <Banner variant="danger" data-testid={`pr-rejected-reason-${pr.pr_number}`}>
                    <bdi dir="auto">{pr.rejected_reason}</bdi>
                  </Banner>
                ) : null}

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-end',
                    gap: 'var(--w-space-2)',
                    flexWrap: 'wrap',
                  }}
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<IconRefresh size={14} />}
                    loading={busyKey === `checks:${pr.id}`}
                    disabled={busyKey !== null}
                    onClick={() => void handleCheckCi(pr.id)}
                    data-action="bench.pr.checks"
                    data-testid={`pr-checks-btn-${pr.pr_number}`}
                  >
                    {t('bench.pr.refresh_checks')}
                  </Button>

                  {pr.state === 'open' ? (
                    <>
                      <Select
                        label={t('bench.pr.merge_method')}
                        value={selectedMethod}
                        onChange={(e) =>
                          setMergeMethods((prev) => ({
                            ...prev,
                            [pr.id]: e.target.value as PullRequestMergeMethod,
                          }))
                        }
                        options={[
                          { value: 'merge', label: t('bench.pr.method_merge') },
                          { value: 'squash', label: t('bench.pr.method_squash') },
                          { value: 'rebase', label: t('bench.pr.method_rebase') },
                        ]}
                        data-testid={`pr-method-select-${pr.pr_number}`}
                      />

                      {pr.merge_gate_status !== 'approved' ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<IconCheck size={14} />}
                          loading={busyKey === `approve:${pr.id}`}
                          disabled={busyKey !== null}
                          onClick={() => void handleApproveGate(pr.id)}
                          data-action="bench.pr.approve_merge"
                          data-testid={`pr-approve-btn-${pr.pr_number}`}
                        >
                          {t('bench.pr.approve_merge')}
                        </Button>
                      ) : null}

                      <Button
                        variant="primary"
                        size="sm"
                        icon={<IconGitBranch size={14} />}
                        loading={busyKey === `merge:${pr.id}`}
                        disabled={!canMerge || busyKey !== null}
                        onClick={() => void handleMerge(pr.id)}
                        data-action="bench.pr.merge"
                        data-testid={`pr-merge-btn-${pr.pr_number}`}
                      >
                        {t('bench.pr.merge_now')}
                      </Button>

                      <TextField
                        label={t('bench.pr.reject_merge')}
                        placeholder={t('bench.pr.reject_placeholder')}
                        value={rejectNotes[pr.id] ?? ''}
                        onChange={(e) =>
                          setRejectNotes((prev) => ({ ...prev, [pr.id]: e.target.value }))
                        }
                        data-testid={`pr-reject-input-${pr.pr_number}`}
                      />

                      <Button
                        variant="danger"
                        size="sm"
                        loading={busyKey === `reject:${pr.id}`}
                        disabled={busyKey !== null}
                        onClick={() => void handleRejectGate(pr.id)}
                        data-action="bench.pr.reject_merge"
                        data-testid={`pr-reject-btn-${pr.pr_number}`}
                      >
                        {t('bench.pr.reject_merge')}
                      </Button>
                    </>
                  ) : null}
                </div>

                {checks ? (
                  <div
                    data-testid={`pr-checks-list-${pr.pr_number}`}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 'var(--w-space-1)',
                    }}
                  >
                    <strong>{t('bench.pr.checks_title')}</strong>
                    {checks.checks.length === 0 ? (
                      <span>{t('bench.pr.no_checks')}</span>
                    ) : (
                      <ul style={{ margin: 0, paddingInlineStart: 'var(--w-space-4)' }}>
                        {checks.checks.map((check) => (
                          <li key={check.name}>
                            <bdi dir="ltr">
                              {check.name}: {check.status}
                              {check.conclusion ? ` (${check.conclusion})` : ''}
                            </bdi>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
};

PullRequestPanel.displayName = 'PullRequestPanel';
