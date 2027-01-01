// The gates ledger — the owner's queue read whole, not only the top of it.
// Rebuilt on @warsha/ui/v3 per DESIGN_SYSTEM_V3.md.
import type { Stage } from '@warsha/client';
import { translate } from '@warsha/i18n/v3';
import {
  Banner,
  Button,
  Card,
  EmptyState,
  ListRow,
  Skeleton,
  StatusPill,
  type StatusPillState,
} from '@warsha/ui/v3';
import React, { useState } from 'react';
import { Link } from 'react-router-dom';

import { GatePlate } from '../GatePlate';
import { gateWaitsOnOwner, useRemote, type BenchGate } from '../bench';
import { Machine, ScreenTitle } from '../chrome';
import { shortId } from '../format';
import { useDirection, useLocale } from '../i18n';
import { gateStateWord, stageWord } from '../labels';
import { UnpairedScreen } from '../pairing';

/** Map a queue gate to a v3 StatusPill state: only the parked gate lights as waiting. */
function gateRowStatus(gate: BenchGate, runStage: Stage | null): StatusPillState {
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

export function GatesScreen() {
  const dir = useDirection();
  const locale = useLocale();
  const { gates, pendingGates, gatesState, run, reloadGates, decision, session } = useRemote();
  const [selectedStage, setSelectedStage] = useState<Stage | null>(null);

  // A queue needs a session to have a queue from (§7's permission state).
  if (session === null) {
    return (
      <UnpairedScreen heading={translate(locale, 'gates.title', {})} testId="remote-screen-gates" />
    );
  }

  const runStage: Stage | null = run === null ? null : run.stage;
  const currentStageWaitingCount = gates.filter((gate) => gateWaitsOnOwner(gate, runStage)).length;

  /** The gate the detail is showing: the pressed row, else the oldest one waiting, else the first. */
  const current: BenchGate | null =
    gates.find((row) => row.stage === selectedStage) ?? pendingGates[0] ?? gates[0] ?? null;

  const select = (stage: Stage): void => setSelectedStage(stage);

  const back = run === null ? '/' : '/run';

  return (
    <div dir={dir} className="remote-screen" data-testid="remote-screen-gates">
      <div dir={dir} className="remote-title">
        {/* §4: every pushed screen keeps a back control at the inline start, returning to its parent. */}
        <Link
          to={back}
          dir={dir}
          className="remote-link remote-back"
          data-testid="remote-gates-back"
        >
          {translate(locale, 'common.back', {})}
        </Link>
        <ScreenTitle>{translate(locale, 'gates.title', {})}</ScreenTitle>
        {run !== null && (
          <span
            dir={dir}
            style={{
              color: 'var(--w-text)',
              fontSize: 'var(--w-font-size-xs)',
              lineHeight: 'var(--w-line-height-xs)',
            }}
          >
            {`${translate(locale, 'bench.run_label', {})} `}
            <Machine title={run.id}>{run.id}</Machine>
          </span>
        )}
      </div>

      {gatesState === 'failed' && (
        <Banner
          variant="danger"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={reloadGates}
              data-testid="remote-retry-gates"
            >
              {translate(locale, 'common.retry', {})}
            </Button>
          }
        >
          {`${translate(locale, 'gates.failed', {})} ${translate(locale, 'remote.queue_source_stage', {})}`}
        </Banner>
      )}

      <div dir={dir} className="remote-two-column">
        <Card
          variant="sunken"
          title={translate(locale, 'bench.gates_waiting', {})}
          headerEnd={
            <span
              dir={dir}
              style={{
                color: 'var(--w-text-muted)',
                fontSize: 'var(--w-font-size-xs)',
                lineHeight: 'var(--w-line-height-xs)',
              }}
            >
              {translate(locale, 'remote.queue_pending', { count: currentStageWaitingCount })}
            </span>
          }
        >
          {gatesState === 'loading' ? (
            <div
              role="status"
              aria-label={translate(locale, 'shell.gate_bell_loading', {})}
              style={{ display: 'grid', gap: 'var(--w-space-2)' }}
            >
              <Skeleton variant="text" />
              <Skeleton variant="text" />
              <Skeleton variant="text" />
              <Skeleton variant="text" />
            </div>
          ) : gates.length === 0 ? (
            <EmptyState
              title={translate(locale, 'gates.empty', {})}
              description={
                run === null
                  ? translate(locale, 'remote.gates_no_run', {})
                  : translate(locale, 'gates.empty_desc', {})
              }
              action={
                <Link
                  to={run === null ? '/projects' : '/'}
                  dir={dir}
                  className="warsha-control remote-action"
                >
                  {run === null
                    ? translate(locale, 'remote.open_projects', {})
                    : translate(locale, 'remote.nav.needs_you', {})}
                </Link>
              }
            />
          ) : (
            <ul
              role="list"
              aria-label={translate(locale, 'gates.title', {})}
              style={{
                listStyle: 'none',
                margin: 0,
                padding: 0,
                backgroundColor: 'var(--w-surface)',
                borderRadius: 'var(--w-radius-md)',
                border: 'var(--w-border-width) solid var(--w-line)',
                overflow: 'hidden',
              }}
            >
              {gates.map((gate) => {
                const isSelected = current !== null && gate.stage === current.stage;
                return (
                  <li key={gate.stage}>
                    <button
                      type="button"
                      aria-current={isSelected ? 'true' : undefined}
                      onClick={() => select(gate.stage)}
                      style={{
                        display: 'block',
                        inlineSize: '100%',
                        padding: 0,
                        margin: 0,
                        border: 'none',
                        backgroundColor: 'transparent',
                        textAlign: 'start',
                        cursor: 'pointer',
                        borderInlineStart: isSelected
                          ? 'var(--w-space-1) solid var(--w-primary)'
                          : 'var(--w-space-1) solid transparent',
                      }}
                    >
                      <ListRow
                        selected={isSelected}
                        meta={<Machine title={gate.stage}>{shortId(gate.stage, 10)}</Machine>}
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
                              status={gateRowStatus(gate, runStage)}
                              label={gateStateWord(gate.state, locale)}
                            />
                            <span>{stageWord(gate.stage, locale)}</span>
                          </span>
                        }
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        {/* The detail is a named region, so "you are reading this gate" is announced, not implied. */}
        <section
          dir={dir}
          className="remote-detail"
          aria-label={translate(locale, 'gates.action_required', {})}
          data-testid="remote-gate-detail"
        >
          {/* The decision's own live line, present only while it has something to say (§7). */}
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
              <Skeleton variant="rectangular" />
              <Skeleton variant="text" />
            </div>
          ) : current === null ? (
            <EmptyState
              title={translate(locale, 'gates.empty', {})}
              description={translate(locale, 'gates.empty_desc', {})}
              action={
                <Link to="/" dir={dir} className="warsha-control remote-action">
                  {translate(locale, 'remote.nav.needs_you', {})}
                </Link>
              }
            />
          ) : (
            <GatePlate key={current.stage} gate={current} />
          )}
        </section>
      </div>
    </div>
  );
}
