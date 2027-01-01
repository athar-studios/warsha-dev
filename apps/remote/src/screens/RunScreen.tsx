// The run screen — one run read whole on a phone, rebuilt on @warsha/ui/v3 per DESIGN_SYSTEM_V3.md.
import { translate } from '@warsha/i18n/v3';
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  IconCheck,
  IconClock,
  IconPlay,
  KeyValue,
  ListRow,
  ProgressBar,
  Skeleton,
  StatusPill,
  TextField,
  Transcript,
  type StatusPillState,
  type TranscriptLine,
} from '@warsha/ui/v3';
import React, { useState } from 'react';
import { Link } from 'react-router-dom';

import { useRemote } from '../bench';
import { Machine, ScreenTitle } from '../chrome';
import { clock, clockWithMs, hasCeiling, money, percent, shortId } from '../format';
import { useDirection, useLocale } from '../i18n';
import {
  eventWord,
  isErrorEvent,
  isGateEvent,
  roleWord,
  runStatusWord,
  stageWord,
} from '../labels';
import { UnpairedScreen } from '../pairing';
import { stageRows, type StagePosition } from '../pipeline';

/** How many feed lines the phone keeps visible: enough to read the shape of the run, not a transcript. */
const VISIBLE_EVENTS = 40;

function runStatusToPill(status: string): StatusPillState {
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
    case 'cancelled':
      return 'cancelled';
    default:
      return 'idle';
  }
}

function StageGlyph({ position }: { position: StagePosition }) {
  if (position === 'done') return <IconCheck size={14} />;
  if (position === 'running') return <IconPlay size={14} />;
  return <IconClock size={14} />;
}

export function RunScreen() {
  const dir = useDirection();
  const locale = useLocale();
  const {
    project,
    runs,
    runsState,
    run,
    setRunId,
    events,
    streamState,
    reconnectStream,
    budget,
    logs,
    logsState,
    parkedGate,
    reloadAll,
    session,
    advanceCurrentRun,
    cancelCurrentRun,
    sendFollowup,
    triggerHandoff,
    applyHandoffBundle,
    artifacts,
    artifactsState,
    handoffPath,
    handoffSummary,
    actionError,
    clearActionError,
  } = useRemote();

  const [followup, setFollowup] = useState('');
  const [followupMissing, setFollowupMissing] = useState(false);

  if (session === null) {
    return (
      <UnpairedScreen
        heading={translate(locale, 'remote.run_title', {})}
        testId="remote-screen-run"
      />
    );
  }

  const spentCents = events.reduce((sum, event) => sum + (event.costCents ?? 0), 0);
  const reportedCost = events.some((event) => event.costCents !== null);
  const waitingCount = parkedGate !== null ? 1 : 0;

  const submitFollowup = (event: React.FormEvent) => {
    event.preventDefault();
    if (sendFollowup === null) return;
    if (followup.trim() === '') {
      setFollowupMissing(true);
      return;
    }
    setFollowupMissing(false);
    void sendFollowup(followup.trim()).then((accepted) => {
      if (accepted) setFollowup('');
    });
  };

  const followupError = followupMissing
    ? translate(locale, 'remote.followup_needed', {})
    : undefined;
  const hasRunControls =
    advanceCurrentRun !== null || cancelCurrentRun !== null || sendFollowup !== null;
  const hasHandoff = triggerHandoff !== null || applyHandoffBundle !== null;

  const transcriptLines: TranscriptLine[] =
    logsState === 'loading'
      ? [
          {
            id: 'loading',
            content: translate(locale, 'advanced.logs_loading', {}),
            stream: 'system',
          },
        ]
      : logsState === 'failed'
        ? [
            {
              id: 'failed',
              content: translate(locale, 'advanced.logs_failed', {}),
              stream: 'stderr',
            },
          ]
        : logs.length === 0
          ? [
              {
                id: 'empty',
                content: translate(locale, 'advanced.logs_empty', {}),
                stream: 'system',
              },
            ]
          : logs.map((line, index) => ({
              id: String(index),
              content: line,
              stream: /error|fail/i.test(line)
                ? 'stderr'
                : /^(\+|ok|pass)/i.test(line)
                  ? 'system'
                  : 'stdout',
            }));

  return (
    <div dir={dir} className="remote-screen" data-testid="remote-screen-run">
      <div dir={dir} className="remote-title">
        <Link
          to="/projects"
          dir={dir}
          className="remote-link remote-back"
          data-testid="remote-run-back"
        >
          {translate(locale, 'run.back', {})}
        </Link>
        <ScreenTitle>{translate(locale, 'remote.run_title', {})}</ScreenTitle>
        {project !== null && (
          <p style={{ margin: 0, color: 'var(--w-text-muted)', fontSize: 'var(--w-font-size-xs)' }}>
            {`${translate(locale, 'bench.project_label', {})} `}
            <Machine title={project.id}>{project.id}</Machine>
          </p>
        )}
      </div>

      {runsState === 'failed' && (
        <Banner
          variant="danger"
          action={
            <Button
              variant="secondary"
              size="sm"
              dir={dir}
              onClick={reloadAll}
              data-testid="remote-retry-runs"
            >
              {translate(locale, 'common.retry', {})}
            </Button>
          }
        >
          {translate(locale, 'advanced.runs_failed', {})}
        </Banner>
      )}

      {streamState === 'closed' && (
        <div data-tone="offline">
          <Banner
            variant="attention"
            action={
              <Button variant="secondary" size="sm" dir={dir} onClick={reconnectStream}>
                {translate(locale, 'simple.stream_retry', {})}
              </Button>
            }
          >
            {translate(locale, 'simple.stream_offline', {})}
          </Banner>
        </div>
      )}

      {runs.length > 0 && (
        <Card title={translate(locale, 'remote.run_select_title', {})} variant="sunken">
          {runsState === 'loading' ? (
            <Skeleton variant="rectangular" />
          ) : (
            <ul
              role="list"
              aria-label={translate(locale, 'remote.run_select_title', {})}
              style={{ listStyle: 'none', margin: 0, padding: 0 }}
            >
              {runs.map((candidate) => {
                const selected = run !== null && candidate.id === run.id;
                return (
                  <li key={candidate.id}>
                    <button
                      type="button"
                      aria-current={selected ? 'true' : undefined}
                      onClick={() => setRunId(candidate.id)}
                      className="warsha-control"
                      style={{
                        width: '100%',
                        padding: 0,
                        margin: 0,
                        border: 'none',
                        background: 'transparent',
                        textAlign: 'start',
                        cursor: 'pointer',
                        font: 'inherit',
                      }}
                    >
                      <ListRow
                        selected={selected}
                        title={
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 'var(--w-space-2)',
                              minInlineSize: 0,
                            }}
                          >
                            <StatusPill
                              status={runStatusToPill(candidate.status)}
                              label={runStatusWord(candidate.status, locale)}
                            />
                            <span>{stageWord(candidate.stage, locale)}</span>
                          </span>
                        }
                        meta={<Machine title={candidate.id}>{shortId(candidate.id, 10)}</Machine>}
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      )}

      {run === null ? (
        runsState === 'loading' ? (
          <Skeleton variant="rectangular" />
        ) : (
          <EmptyState
            title={translate(locale, 'bench.no_run', {})}
            description={
              project === null
                ? translate(locale, 'remote.glance_no_project', {})
                : translate(locale, 'remote.glance_no_run_desc', {})
            }
            action={
              <Link to="/projects" dir={dir} className="warsha-control remote-action">
                {translate(locale, 'remote.open_projects', {})}
              </Link>
            }
          />
        )
      ) : (
        <>
          <section aria-label={translate(locale, 'remote.run_title', {})}>
            <Card title={translate(locale, 'bench.run_label', {})}>
              <div style={{ display: 'grid' }}>
                <KeyValue
                  label={translate(locale, 'run.id_label', {})}
                  value={<Machine title={run.id}>{run.id}</Machine>}
                />
                <ListRow
                  title={
                    <StatusPill
                      status={runStatusToPill(run.status)}
                      label={translate(locale, 'run.status', {
                        status: runStatusWord(run.status, locale),
                      })}
                    />
                  }
                  meta={<span>{runStatusWord(run.status, locale)}</span>}
                />
                <KeyValue
                  label={translate(locale, 'bench.stage_label', {})}
                  value={stageWord(run.stage, locale)}
                />
                <KeyValue
                  label={translate(locale, 'projects.updated', {})}
                  value={<Machine>{clock(run.updatedAt, locale)}</Machine>}
                />
              </div>

              <div
                dir={dir}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 'var(--w-space-2)',
                  marginBlockStart: 'var(--w-space-3)',
                }}
              >
                <Link to="/gates" dir={dir} className="remote-link" data-testid="remote-run-gates">
                  {translate(locale, 'shell.open_gates', {})}
                </Link>
                {waitingCount > 0 && (
                  <StatusPill
                    status="waiting"
                    label={translate(locale, 'remote.queue_pending', { count: waitingCount })}
                  />
                )}
              </div>
            </Card>
          </section>

          <Card title={translate(locale, 'remote.run_stages', {})}>
            <ul
              role="list"
              aria-label={translate(locale, 'remote.run_stages', {})}
              style={{ listStyle: 'none', margin: 0, padding: 0 }}
            >
              {stageRows(run.stage, run.status).map((row) => (
                <li key={row.stage} data-state={row.position}>
                  <ListRow
                    selected={row.position === 'running'}
                    icon={<StageGlyph position={row.position} />}
                    title={stageWord(row.stage, locale)}
                    meta={
                      row.position === 'running' ? (
                        <Badge variant="primary">
                          {translate(locale, 'advanced.state_running', {})}
                        </Badge>
                      ) : (
                        <Machine>{row.stage}</Machine>
                      )
                    }
                  />
                </li>
              ))}
            </ul>
          </Card>

          <section aria-label={translate(locale, 'run.cost_total', {})}>
            <Card title={translate(locale, 'bench.budget_label', {})}>
              <div style={{ display: 'grid' }}>
                <KeyValue
                  label={translate(locale, 'run.cost_total', {})}
                  value={
                    reportedCost ? (
                      <Machine>{money(spentCents / 100)}</Machine>
                    ) : (
                      <Machine>{translate(locale, 'bench.not_reported', {})}</Machine>
                    )
                  }
                />
                <KeyValue
                  label={translate(locale, 'bench.budget_used', {})}
                  value={
                    budget === null ? (
                      <Machine>{translate(locale, 'bench.not_reported', {})}</Machine>
                    ) : !hasCeiling(budget.totalBudgetUsd) ? (
                      <Machine>{`${money(budget.spentUsd)} · ${translate(locale, 'bench.no_ceiling', {})}`}</Machine>
                    ) : (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: 'var(--w-space-2)',
                        }}
                      >
                        <ProgressBar
                          role="meter"
                          value={Number(budget.spentUsd.toFixed(2))}
                          max={Number(budget.totalBudgetUsd.toFixed(2))}
                          label={translate(locale, 'bench.budget_used', {})}
                          aria-valuenow={Number(budget.spentUsd.toFixed(2))}
                          aria-valuemin={0}
                          aria-valuemax={Number(budget.totalBudgetUsd.toFixed(2))}
                          style={{ width: 'var(--w-space-10)', flexShrink: 0 }}
                        />
                        <Machine>
                          {`${money(budget.spentUsd)} / ${money(budget.totalBudgetUsd)} · ${percent(budget.spentUsd, budget.totalBudgetUsd)}`}
                        </Machine>
                      </span>
                    )
                  }
                />
              </div>

              {!reportedCost && (
                <p
                  style={{
                    margin: 0,
                    marginBlockStart: 'var(--w-space-2)',
                    color: 'var(--w-text-muted)',
                    fontSize: 'var(--w-font-size-xs)',
                  }}
                >
                  {translate(locale, 'advanced.cost_none', {})}
                </p>
              )}
            </Card>
          </section>

          <Card title={translate(locale, 'advanced.stream_label', {})}>
            {events.length === 0 ? (
              <div dir={dir} style={{ display: 'grid', gap: 'var(--w-space-2)' }}>
                <Skeleton variant="text" />
                <Skeleton variant="text" />
                <p
                  style={{
                    margin: 0,
                    color: 'var(--w-text-muted)',
                    fontSize: 'var(--w-font-size-xs)',
                  }}
                >
                  {translate(locale, 'advanced.no_events', {})}
                </p>
              </div>
            ) : (
              <div
                className="remote-stream"
                role="log"
                aria-live="polite"
                tabIndex={0}
                aria-label={translate(locale, 'advanced.stream_label', {})}
              >
                <ol
                  style={{
                    listStyle: 'none',
                    margin: 0,
                    padding: 0,
                    display: 'grid',
                    gap: 'var(--w-space-1)',
                  }}
                >
                  {events.slice(-VISIBLE_EVENTS).map((event) => {
                    const kind = isErrorEvent(event.kind)
                      ? 'fail'
                      : isGateEvent(event.kind)
                        ? 'gate'
                        : event.kind.includes('cost') || event.kind.includes('artifact')
                          ? 'ok'
                          : 'default';
                    const lane = roleWord(event.role, locale);
                    return (
                      <li
                        key={event.id}
                        data-kind={kind}
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'baseline',
                          gap: 'var(--w-space-2)',
                          paddingBlock: 'var(--w-space-2)',
                          paddingInline: 'var(--w-space-2)',
                          borderBlockEnd: 'var(--w-border-width) solid var(--w-line)',
                          backgroundColor:
                            kind === 'gate'
                              ? 'var(--w-attention-soft)'
                              : kind === 'fail'
                                ? 'var(--w-danger-soft)'
                                : 'transparent',
                          borderRadius: 'var(--w-radius-sm)',
                          fontSize: 'var(--w-font-size-sm)',
                        }}
                      >
                        <time
                          dir="ltr"
                          translate="no"
                          style={{
                            fontFamily: 'var(--w-font-mono)',
                            fontVariantNumeric: 'tabular-nums',
                            fontSize: 'var(--w-font-size-xs)',
                            color: 'var(--w-text-faint)',
                            flexShrink: 0,
                          }}
                        >
                          {clockWithMs(event.createdAt, locale)}
                        </time>
                        {lane !== null && (
                          <Badge variant={kind === 'gate' ? 'attention' : 'neutral'}>{lane}</Badge>
                        )}
                        <span style={{ color: 'var(--w-text)' }}>
                          {`${eventWord(event.kind, locale)} ${stageWord(event.stage, locale)}`}
                          {event.costCents !== null && ` · ${money(event.costCents / 100)}`}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}
          </Card>

          <section aria-label={translate(locale, 'advanced.terminal_label', {})}>
            <Card
              title={translate(locale, 'remote.run_logs_title', {})}
              subtitle={translate(locale, 'advanced.terminal_hint', {})}
            >
              <Transcript
                lines={transcriptLines}
                showLineNumbers={false}
                maxHeight="var(--w-rail-width)"
              />
            </Card>
          </section>

          {hasRunControls && (
            <Card title={translate(locale, 'remote.run_controls_title', {})}>
              <div
                dir={dir}
                data-testid="remote-run-controls"
                className="remote-run-controls"
                style={{ display: 'grid', gap: 'var(--w-space-3)' }}
              >
                <div
                  dir={dir}
                  style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--w-space-2)' }}
                >
                  {advanceCurrentRun !== null && (
                    <Button
                      variant="primary"
                      size="sm"
                      dir={dir}
                      onClick={() => {
                        void advanceCurrentRun();
                      }}
                      data-testid="remote-run-advance"
                    >
                      {translate(locale, 'run.advance', {})}
                    </Button>
                  )}
                  {cancelCurrentRun !== null && (
                    <Button
                      variant="ghost"
                      size="sm"
                      dir={dir}
                      onClick={() => {
                        void cancelCurrentRun();
                      }}
                      data-testid="remote-run-cancel"
                    >
                      {translate(locale, 'remote.run_cancel', {})}
                    </Button>
                  )}
                </div>

                {sendFollowup !== null && (
                  <form
                    onSubmit={submitFollowup}
                    noValidate
                    dir={dir}
                    className="remote-form"
                    data-testid="remote-followup-form"
                  >
                    <TextField
                      ref={(node) => {
                        if (node !== null)
                          node.setAttribute('data-testid', 'remote-followup-input');
                      }}
                      label={translate(locale, 'remote.followup_label', {})}
                      error={followupError}
                      required
                      autoComplete="off"
                      value={followup}
                      onChange={(event) => {
                        setFollowup(event.target.value);
                        if (followupMissing) setFollowupMissing(false);
                        if (actionError !== null) clearActionError();
                      }}
                    />
                    <Button
                      type="submit"
                      variant="secondary"
                      dir={dir}
                      data-testid="remote-followup-submit"
                    >
                      {translate(locale, 'common.send', {})}
                    </Button>
                  </form>
                )}
              </div>
            </Card>
          )}

          {artifactsState !== 'idle' && (
            <Card title={translate(locale, 'run.artifacts', {})}>
              <div dir={dir} data-testid="remote-run-artifacts" className="remote-run-artifacts">
                {artifactsState === 'loading' ? (
                  <Skeleton variant="rectangular" />
                ) : artifacts.length === 0 ? (
                  <p
                    style={{ margin: 0, color: 'var(--w-text)', fontSize: 'var(--w-font-size-sm)' }}
                  >
                    {translate(locale, 'run.no_artifacts', {})}
                  </p>
                ) : (
                  <div style={{ display: 'grid' }}>
                    {artifacts.map((artifact) => (
                      <ListRow
                        key={artifact.name}
                        title={artifact.name}
                        subtitle={
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 'var(--w-space-2)',
                              minInlineSize: 0,
                            }}
                          >
                            <span>{stageWord(artifact.stage, locale)}</span>
                            <Machine title={artifact.content}>
                              {artifact.content.split('\n')[0]}
                            </Machine>
                          </span>
                        }
                        meta={<Machine title={artifact.name}>{`v${artifact.version}`}</Machine>}
                      />
                    ))}
                  </div>
                )}
              </div>
            </Card>
          )}

          {hasHandoff && (
            <Card title={translate(locale, 'run.tab_handoff', {})}>
              <div
                dir={dir}
                data-testid="remote-run-handoff"
                className="remote-run-handoff"
                style={{ display: 'grid', gap: 'var(--w-space-2)' }}
              >
                {triggerHandoff !== null && (
                  <Button
                    variant={advanceCurrentRun === null ? 'primary' : 'secondary'}
                    size="sm"
                    dir={dir}
                    onClick={() => {
                      void triggerHandoff();
                    }}
                    data-testid="remote-handoff-create"
                  >
                    {translate(locale, 'remote.handoff_create', {})}
                  </Button>
                )}

                {handoffPath !== null && (
                  <KeyValue
                    label={translate(locale, 'remote.handoff_path_label', {})}
                    value={<Machine title={handoffPath}>{handoffPath}</Machine>}
                  />
                )}

                {applyHandoffBundle !== null && (
                  <Button
                    variant="secondary"
                    size="sm"
                    dir={dir}
                    onClick={() => {
                      void applyHandoffBundle();
                    }}
                    data-testid="remote-handoff-apply"
                  >
                    {translate(locale, 'remote.handoff_apply', {})}
                  </Button>
                )}

                {handoffSummary !== null && (
                  <div dir={dir} style={{ display: 'grid', gap: 'var(--w-space-1)' }}>
                    <p
                      style={{
                        margin: 0,
                        color: 'var(--w-text)',
                        fontSize: 'var(--w-font-size-sm)',
                      }}
                    >
                      {translate(locale, 'review_apply.summary', {
                        count: handoffSummary.applied.length,
                      })}
                    </p>
                    {handoffSummary.applied.map((name) => (
                      <Machine key={name}>{name}</Machine>
                    ))}
                  </div>
                )}
              </div>
            </Card>
          )}
        </>
      )}

      {actionError !== null && (
        <Banner
          variant="danger"
          action={
            <Button
              variant="secondary"
              size="sm"
              dir={dir}
              onClick={clearActionError}
              data-testid="remote-action-dismiss"
            >
              {translate(locale, 'common.close', {})}
            </Button>
          }
        >
          <div dir={dir} style={{ display: 'grid', gap: 'var(--w-space-1)', minInlineSize: 0 }}>
            <span>{translate(locale, 'remote.action_failed', {})}</span>
            <Machine title={actionError}>{actionError}</Machine>
          </div>
        </Banner>
      )}
    </div>
  );
}
