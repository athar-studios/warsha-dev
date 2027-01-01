// The phone's primary screen — "what waits on me, and can I decide it in ten seconds"
// Rebuilt on @warsha/ui/v3 per DESIGN_SYSTEM_V3.md.
import type { Stage } from '@warsha/client';
import { translate } from '@warsha/i18n/v3';
import {
  Banner,
  Button,
  Card,
  EmptyState,
  KeyValue,
  ListRow,
  ProgressBar,
  Skeleton,
  StatusPill,
  type StatusPillState,
} from '@warsha/ui/v3';
import React from 'react';
import { Link } from 'react-router-dom';

import { GatePlate } from '../GatePlate';
import { gateWaitsOnOwner, useRemote, type BenchGate } from '../bench';
import { Machine, ScreenTitle } from '../chrome';
import { clock, hasCeiling, money, percent, shortId } from '../format';
import { useDirection, useLocale } from '../i18n';
import { gateStateWord, runStatusWord, stageWord } from '../labels';
import { UnpairedScreen } from '../pairing';

/** Map a queue gate to a v3 StatusPill state: only the parked gate lights as waiting. */
function queueStatus(gate: BenchGate, runStage: Stage | null): StatusPillState {
  switch (gate.state.state) {
    case 'approved':
      return 'done';
    case 'rejected':
    case 'changes_requested':
      return 'failed';
    default:
      return gateWaitsOnOwner(gate, runStage) ? 'waiting' : 'idle';
  }
}

/** Map a run status string to a v3 StatusPill state. */
function runStatusPill(status: string): StatusPillState {
  switch (status) {
    case 'running':
      return 'running';
    case 'awaiting_gate':
      return 'waiting';
    case 'completed':
      return 'done';
    case 'failed':
      return 'failed';
    case 'paused':
      return 'paused';
    default:
      return 'idle';
  }
}

export function NeedsYouScreen() {
  const dir = useDirection();
  const locale = useLocale();
  const {
    session,
    connection,
    project,
    run,
    gates,
    pendingGates,
    topPendingGate,
    gatesState,
    budget,
    events,
    streamState,
    decision,
    reloadAll,
    reconnectStream,
    approvals,
    approvalsState,
    allowOnceApproval,
  } = useRemote();

  const title = (
    <div dir={dir} className="remote-title">
      <ScreenTitle>{translate(locale, 'remote.nav.needs_you', {})}</ScreenTitle>
    </div>
  );

  // The permission state owns the screen: nothing is readable until this device holds a session (§7).
  if (session === null) {
    return (
      <UnpairedScreen
        heading={translate(locale, 'remote.nav.needs_you', {})}
        testId="remote-screen-needs-you"
      />
    );
  }

  const spentCents = events.reduce((sum, event) => sum + (event.costCents ?? 0), 0);
  const runStage: Stage | null = run === null ? null : run.stage;

  const acted =
    decision.stage === null ? null : (gates.find((gate) => gate.stage === decision.stage) ?? null);
  const front = acted ?? topPendingGate;

  return (
    <div dir={dir} className="remote-screen" data-testid="remote-screen-needs-you">
      {title}

      {connection === 'offline' && (
        <Banner
          variant="danger"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={reloadAll}
              data-testid="remote-retry-daemon"
            >
              {translate(locale, 'common.retry', {})}
            </Button>
          }
        >
          {translate(locale, 'bench.daemon_unreachable', {})}
        </Banner>
      )}

      {/* The feed and the queue are different things: a closed feed never means lost work (§7). */}
      {streamState === 'closed' && (
        <Banner
          variant="attention"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={reconnectStream}
              data-testid="remote-reconnect-stream"
            >
              {translate(locale, 'simple.stream_retry', {})}
            </Button>
          }
        >
          {translate(locale, 'simple.stream_offline', {})}
        </Banner>
      )}

      <section aria-label={translate(locale, 'remote.queue_title', {})}>
        <Card title={translate(locale, 'remote.queue_title', {})} variant="default">
          <div dir={dir} style={{ display: 'grid', gap: 'var(--w-space-3)', minInlineSize: 0 }}>
            {(decision.status === 'saving' || decision.status === 'done') && (
              <span
                role="status"
                aria-live="polite"
                data-testid="remote-decision-status"
                style={{
                  color: 'var(--w-text)',
                  fontSize: 'var(--w-font-size-sm)',
                  lineHeight: 'var(--w-line-height-sm)',
                  minInlineSize: 0,
                }}
              >
                {translate(
                  locale,
                  decision.status === 'saving' ? 'remote.decision_saving' : 'remote.decision_done',
                  {}
                )}
              </span>
            )}

            {gatesState === 'loading' ? (
              <div
                role="status"
                aria-label={translate(locale, 'shell.gate_bell_loading', {})}
                style={{ display: 'grid', gap: 'var(--w-space-2)' }}
              >
                <Skeleton variant="text" />
                <Skeleton variant="text" />
                <Skeleton variant="text" />
              </div>
            ) : front === null ? (
              <EmptyState
                title={translate(locale, 'gates.empty', {})}
                description={translate(locale, 'gates.empty_desc', {})}
                action={
                  <Link
                    to={run === null ? '/projects' : '/run'}
                    dir={dir}
                    className="warsha-control remote-action"
                    data-testid="remote-queue-next"
                  >
                    {run === null
                      ? translate(locale, 'remote.open_projects', {})
                      : translate(locale, 'remote.open_run', {})}
                  </Link>
                }
              />
            ) : (
              <>
                <GatePlate gate={front} />

                {gates.length > 1 && (
                  <ul
                    role="list"
                    aria-label={translate(locale, 'gates.title', {})}
                    style={{
                      listStyle: 'none',
                      margin: 0,
                      padding: 0,
                      backgroundColor: 'var(--w-sunken)',
                      borderRadius: 'var(--w-radius-md)',
                      border: 'var(--w-border-width) solid var(--w-line)',
                      overflow: 'hidden',
                    }}
                  >
                    {gates
                      .filter((gate) => gate.stage !== front.stage)
                      .map((gate) => (
                        <li key={gate.stage}>
                          <ListRow
                            title={
                              <span
                                dir={dir}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 'var(--w-space-2)',
                                  flexWrap: 'wrap',
                                  minInlineSize: 0,
                                }}
                              >
                                <StatusPill
                                  status={queueStatus(gate, runStage)}
                                  label={gateStateWord(gate.state, locale)}
                                />
                                <span>{stageWord(gate.stage, locale)}</span>
                              </span>
                            }
                            meta={<Machine title={gate.stage}>{shortId(gate.stage, 10)}</Machine>}
                          />
                        </li>
                      ))}
                  </ul>
                )}

                <div dir={dir}>
                  <Link
                    to="/gates"
                    dir={dir}
                    className="remote-link"
                    data-testid="remote-open-gates"
                  >
                    {translate(locale, 'remote.open_all_gates', {})}
                  </Link>
                </div>
              </>
            )}
          </div>
        </Card>
      </section>

      {/* E2: the ask-queue — MCP calls waiting for the owner's answer, gates or not. */}
      {(approvalsState !== 'idle' || approvals.length > 0) && (
        <section aria-label={translate(locale, 'remote.approvals_title', {})}>
          <Card title={translate(locale, 'remote.approvals_title', {})} variant="default">
            {approvalsState === 'loading' ? (
              <div role="status" aria-label={translate(locale, 'remote.approvals_title', {})}>
                <Skeleton variant="text" />
              </div>
            ) : approvalsState === 'failed' ? (
              <Banner variant="danger">{translate(locale, 'remote.approvals_failed', {})}</Banner>
            ) : approvals.length === 0 ? (
              <Machine>{translate(locale, 'remote.approvals_empty', {})}</Machine>
            ) : (
              <ul
                role="list"
                aria-label={translate(locale, 'remote.approvals_title', {})}
                style={{
                  listStyle: 'none',
                  margin: 0,
                  padding: 0,
                  display: 'grid',
                  gap: 'var(--w-space-2)',
                }}
              >
                {approvals.map((ask) => (
                  <li
                    key={ask.id}
                    style={{
                      border: 'var(--w-border-width) solid var(--w-line)',
                      borderRadius: 'var(--w-radius-md)',
                      padding: 'var(--w-space-2)',
                      display: 'grid',
                      gap: 'var(--w-space-1)',
                      minInlineSize: 0,
                    }}
                  >
                    <div
                      dir={dir}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 'var(--w-space-2)',
                        flexWrap: 'wrap',
                      }}
                    >
                      <StatusPill
                        status="waiting"
                        label={translate(locale, 'remote.approvals_waiting', {})}
                      />
                      <span style={{ color: 'var(--w-text)', fontSize: 'var(--w-font-size-sm)' }}>
                        {ask.tool}
                      </span>
                    </div>
                    <Machine title={ask.summary}>{ask.summary}</Machine>
                    {allowOnceApproval !== null && (
                      <Button
                        variant="primary"
                        size="sm"
                        data-testid={`remote-approval-allow-${ask.id}`}
                        onClick={() => {
                          void allowOnceApproval(ask.id);
                        }}
                      >
                        {translate(locale, 'remote.approvals_allow', {})}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      )}

      <section aria-label={translate(locale, 'remote.glance_title', {})}>
        <Card title={translate(locale, 'remote.glance_title', {})} variant="default">
          <ul
            role="list"
            aria-label={translate(locale, 'remote.glance_title', {})}
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              display: 'grid',
            }}
          >
            <li style={{ borderBlockEnd: 'var(--w-border-width) solid var(--w-line)' }}>
              <KeyValue
                label={
                  project === null ? translate(locale, 'bench.project_label', {}) : project.name
                }
                value={
                  project === null ? (
                    <Machine>{translate(locale, 'remote.glance_no_project', {})}</Machine>
                  ) : (
                    <Machine title={project.id}>{shortId(project.id)}</Machine>
                  )
                }
              />
            </li>

            <li style={{ borderBlockEnd: 'var(--w-border-width) solid var(--w-line)' }}>
              <KeyValue
                label={
                  run === null ? (
                    <span
                      dir={dir}
                      style={{ display: 'grid', gap: 'var(--w-space-1)', minInlineSize: 0 }}
                    >
                      <span style={{ color: 'var(--w-text)', fontSize: 'var(--w-font-size-sm)' }}>
                        {translate(locale, 'bench.run_label', {})}
                      </span>
                      <span
                        style={{ color: 'var(--w-text-muted)', fontSize: 'var(--w-font-size-xs)' }}
                      >
                        {translate(locale, 'remote.glance_no_run_desc', {})}
                      </span>
                    </span>
                  ) : (
                    <span
                      dir={dir}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 'var(--w-space-2)',
                        flexWrap: 'wrap',
                        minInlineSize: 0,
                      }}
                    >
                      <StatusPill
                        status={runStatusPill(run.status)}
                        label={runStatusWord(run.status, locale)}
                      />
                      <span style={{ color: 'var(--w-text)', fontSize: 'var(--w-font-size-sm)' }}>
                        {`${translate(locale, 'bench.stage_label', {})} ${stageWord(run.stage, locale)}`}
                      </span>
                    </span>
                  )
                }
                value={
                  run === null ? (
                    <Machine>{translate(locale, 'bench.no_run', {})}</Machine>
                  ) : (
                    <Machine title={run.id}>{shortId(run.id)}</Machine>
                  )
                }
              />
            </li>

            {run !== null && (
              <li style={{ borderBlockEnd: 'var(--w-border-width) solid var(--w-line)' }}>
                <KeyValue
                  label={translate(locale, 'projects.updated', {})}
                  value={<Machine>{clock(run.updatedAt, locale)}</Machine>}
                />
              </li>
            )}

            <li style={{ borderBlockEnd: 'var(--w-border-width) solid var(--w-line)' }}>
              <KeyValue
                label={translate(locale, 'bench.budget_label', {})}
                value={
                  budget === null ? (
                    <Machine>{translate(locale, 'bench.not_reported', {})}</Machine>
                  ) : !hasCeiling(budget.totalBudgetUsd) ? (
                    <Machine>{`${money(budget.spentUsd)} · ${translate(locale, 'bench.no_ceiling', {})}`}</Machine>
                  ) : (
                    <div
                      dir={dir}
                      style={{
                        display: 'grid',
                        gap: 'var(--w-space-1)',
                        minInlineSize: 'var(--w-space-10)',
                        justifyItems: 'end',
                      }}
                    >
                      <ProgressBar
                        value={Number(budget.spentUsd.toFixed(2))}
                        max={Number(budget.totalBudgetUsd.toFixed(2))}
                        label={translate(locale, 'bench.budget_used', {})}
                      />
                      <Machine>
                        {`${money(budget.spentUsd)} / ${money(budget.totalBudgetUsd)} · ${percent(budget.spentUsd, budget.totalBudgetUsd)}`}
                      </Machine>
                    </div>
                  )
                }
              />
            </li>

            <li style={{ borderBlockEnd: 'var(--w-border-width) solid var(--w-line)' }}>
              <KeyValue
                label={translate(locale, 'run.cost_total', {})}
                value={
                  events.some((candidate) => candidate.costCents !== null) ? (
                    <Machine>{money(spentCents / 100)}</Machine>
                  ) : (
                    <Machine>{translate(locale, 'bench.not_reported', {})}</Machine>
                  )
                }
              />
            </li>

            <li>
              <KeyValue
                label={translate(locale, 'remote.queue_pending', { count: pendingGates.length })}
                value={<Machine>{pendingGates.length}</Machine>}
              />
            </li>
          </ul>
        </Card>
      </section>
    </div>
  );
}
