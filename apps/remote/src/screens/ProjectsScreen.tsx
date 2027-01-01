// The projects ledger — rebuilt on @warsha/ui/v3 per DESIGN_SYSTEM_V3.md.
import type { CostEstimate } from '@warsha/client';
import { translate } from '@warsha/i18n/v3';
import {
  Banner,
  Button,
  Card,
  EmptyState,
  ListRow,
  Skeleton,
  StatusPill,
  TextField,
} from '@warsha/ui/v3';
import React, { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';

import { useRemote } from '../bench';
import { Machine, ScreenTitle } from '../chrome';
import { clock, money, shortId } from '../format';
import { useDirection, useLocale } from '../i18n';
import { UnpairedScreen } from '../pairing';

export function ProjectsScreen() {
  const dir = useDirection();
  const locale = useLocale();
  const {
    projects,
    projectsState,
    projectId,
    setProjectId,
    parkedGate,
    run,
    reloadAll,
    session,
    createNewProject,
    startNewRun,
    estimateRunAction,
    actionError,
    clearActionError,
  } = useRemote();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [nameMissing, setNameMissing] = useState(false);
  const [idea, setIdea] = useState('');
  const [ideaMissing, setIdeaMissing] = useState(false);
  // E2 (A4): the pre-run estimate, fetched as the idea grows past the startable
  // length and recomputed on each edit. A refused estimate (or a daemon that does
  // not serve `runs.estimate`) shows nothing — never an invented number.
  const [estimate, setEstimate] = useState<CostEstimate | null>(null);
  const [estimateState, setEstimateState] = useState<'idle' | 'loading' | 'ready' | 'failed'>(
    'idle'
  );

  useEffect(() => {
    const trimmed = idea.trim();
    if (estimateRunAction === null || trimmed.length < 12 || projectId === null) {
      setEstimate(null);
      setEstimateState('idle');
      return undefined;
    }

    let cancelled = false;
    const handler = setTimeout(() => {
      setEstimateState('loading');
      estimateRunAction(projectId, trimmed)
        .then((answer) => {
          if (cancelled) return;
          setEstimate(answer);
          setEstimateState('ready');
        })
        .catch(() => {
          if (cancelled) return;
          setEstimate(null);
          setEstimateState('failed');
        });
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(handler);
    };
  }, [estimateRunAction, idea, projectId]);

  const nameId = useId();
  const descId = useId();
  const ideaId = useId();

  const nameInputRef = useCallback((node: HTMLInputElement | null) => {
    if (node !== null) node.setAttribute('data-testid', 'remote-project-name-input');
  }, []);
  const descInputRef = useCallback((node: HTMLInputElement | null) => {
    if (node !== null) node.setAttribute('data-testid', 'remote-project-desc-input');
  }, []);
  const ideaInputRef = useCallback((node: HTMLInputElement | null) => {
    if (node !== null) node.setAttribute('data-testid', 'remote-run-idea-input');
  }, []);

  // The ledger is the session's; without one the phone says so and offers the pairing plate (§7).
  if (session === null) {
    return (
      <UnpairedScreen
        heading={translate(locale, 'projects.title', {})}
        testId="remote-screen-projects"
      />
    );
  }

  const submitProject = (event: React.FormEvent) => {
    event.preventDefault();
    if (createNewProject === null) return;
    if (name.trim() === '') {
      setNameMissing(true);
      return;
    }
    setNameMissing(false);
    void createNewProject(name.trim(), description.trim()).then((accepted) => {
      // The field clears only on a write the daemon took; a refusal keeps the owner's typing.
      if (accepted) {
        setName('');
        setDescription('');
      }
    });
  };

  const submitRun = (event: React.FormEvent) => {
    event.preventDefault();
    if (startNewRun === null) return;
    if (idea.trim() === '') {
      setIdeaMissing(true);
      return;
    }
    setIdeaMissing(false);
    void startNewRun(idea.trim()).then((accepted) => {
      if (accepted) setIdea('');
    });
  };

  const nameError = nameMissing ? translate(locale, 'projects.name_needed', {}) : undefined;
  const ideaError = ideaMissing ? translate(locale, 'projects.idea_needed', {}) : undefined;
  const waitingHere = run !== null && parkedGate !== null;
  const hasStartRun = startNewRun !== null && projectId !== null;

  return (
    <div dir={dir} className="remote-screen" data-testid="remote-screen-projects">
      <div dir={dir} className="remote-title">
        <ScreenTitle>{translate(locale, 'projects.title', {})}</ScreenTitle>
        <p
          dir={dir}
          style={{
            margin: 0,
            color: 'var(--w-text-muted)',
            fontSize: 'var(--w-font-size-xs)',
            lineHeight: 'var(--w-line-height-xs)',
          }}
        >
          {translate(locale, 'remote.projects_hint', {})}
        </p>
      </div>

      {session !== null && projectsState === 'failed' && (
        <Banner
          variant="danger"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={reloadAll}
              data-testid="remote-retry-projects"
            >
              {translate(locale, 'common.retry', {})}
            </Button>
          }
        >
          {translate(locale, 'projects.failed', {})}
        </Banner>
      )}

      <section aria-label={translate(locale, 'projects.title', {})}>
        <Card title={translate(locale, 'nav.projects', {})} variant="default">
          {projectsState === 'loading' ? (
            <div
              role="status"
              aria-label={translate(locale, 'projects.loading', {})}
              style={{ display: 'grid', gap: 'var(--w-space-2)' }}
            >
              <Skeleton variant="text" />
              <Skeleton variant="text" />
              <Skeleton variant="text" />
            </div>
          ) : projects.length === 0 ? (
            <EmptyState
              title={translate(locale, 'projects.empty_title', {})}
              description={translate(locale, 'projects.empty_desc', {})}
              action={
                <Link to="/settings" dir={dir} className="warsha-control remote-action">
                  {translate(locale, 'nav.settings', {})}
                </Link>
              }
            />
          ) : (
            <ul
              role="list"
              aria-label={translate(locale, 'projects.title', {})}
              style={{
                listStyle: 'none',
                margin: 0,
                padding: 0,
                display: 'grid',
              }}
            >
              {projects.map((candidate) => {
                const selected = candidate.id === projectId;
                return (
                  <li key={candidate.id}>
                    <button
                      type="button"
                      dir={dir}
                      aria-current={selected ? 'true' : undefined}
                      onClick={() => setProjectId(candidate.id)}
                      style={{
                        display: 'block',
                        width: '100%',
                        padding: 0,
                        border: 'none',
                        background: selected ? 'var(--w-primary-soft)' : 'transparent',
                        color: 'var(--w-text)',
                        textAlign: 'start',
                        cursor: 'pointer',
                        fontFamily: 'inherit',
                      }}
                    >
                      <ListRow
                        selected={selected}
                        title={candidate.name}
                        subtitle={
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
                              status={
                                selected && waitingHere ? 'waiting' : selected ? 'running' : 'idle'
                              }
                              label={
                                selected && waitingHere
                                  ? translate(locale, 'projects.awaiting_gate', {})
                                  : `${translate(locale, 'projects.updated', {})} ${clock(candidate.updatedAt, locale)}`
                              }
                            />
                            {selected && (
                              <span
                                style={{
                                  color: 'var(--w-primary-text)',
                                  fontSize: 'var(--w-font-size-xs)',
                                  fontWeight: 'var(--w-font-weight-semibold)',
                                }}
                              >
                                {translate(locale, 'remote.projects_current', {})}
                              </span>
                            )}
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

          {projects.length > 0 && (
            <div dir={dir} style={{ marginBlockStart: 'var(--w-space-3)' }}>
              <Link
                to="/run"
                dir={dir}
                className="remote-link"
                data-testid="remote-projects-open-run"
              >
                {translate(locale, 'remote.open_run', {})}
              </Link>
            </div>
          )}
        </Card>
      </section>

      {/* A daemon that serves `projects.create` gets a create form; the ten-method one gets nothing. */}
      {createNewProject !== null && (
        <section aria-label={translate(locale, 'remote.create_project_title', {})}>
          <Card title={translate(locale, 'remote.create_project_title', {})} variant="default">
            <form
              noValidate
              onSubmit={submitProject}
              dir={dir}
              className="remote-form"
              data-testid="remote-create-project-form"
            >
              <TextField
                id={nameId}
                ref={nameInputRef}
                label={translate(locale, 'projects.name_label', {})}
                error={nameError}
                required
                autoComplete="off"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  if (nameMissing) setNameMissing(false);
                  if (actionError !== null) clearActionError();
                }}
              />
              <TextField
                id={descId}
                ref={descInputRef}
                label={translate(locale, 'remote.project_desc_label', {})}
                autoComplete="off"
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value);
                  if (actionError !== null) clearActionError();
                }}
              />
              <Button
                type="submit"
                variant={hasStartRun ? 'secondary' : 'primary'}
                data-testid="remote-project-create-submit"
              >
                {translate(locale, 'remote.project_create_submit', {})}
              </Button>
            </form>
          </Card>
        </section>
      )}

      {/* The start-run plate belongs to the selected project: no project selected, no run to start. */}
      {hasStartRun && (
        <section aria-label={translate(locale, 'remote.start_run_title', {})}>
          <Card title={translate(locale, 'remote.start_run_title', {})} variant="default">
            <form
              noValidate
              onSubmit={submitRun}
              dir={dir}
              className="remote-form"
              data-testid="remote-start-run-form"
            >
              <TextField
                id={ideaId}
                ref={ideaInputRef}
                label={translate(locale, 'projects.idea_label', {})}
                hint={translate(locale, 'projects.idea_hint', {})}
                error={ideaError}
                required
                autoComplete="off"
                value={idea}
                onChange={(event) => {
                  setIdea(event.target.value);
                  if (ideaMissing) setIdeaMissing(false);
                  if (actionError !== null) clearActionError();
                }}
              />
              <Button type="submit" variant="primary" data-testid="remote-run-start-submit">
                {translate(locale, 'remote.run_start_submit', {})}
              </Button>
              {estimateState === 'loading' && (
                <Machine>{translate(locale, 'remote.estimate_loading', {})}</Machine>
              )}
              {estimateState === 'failed' && (
                <Machine>{translate(locale, 'remote.estimate_unavailable', {})}</Machine>
              )}
              {estimateState === 'ready' && estimate !== null && (
                <span data-testid="remote-run-estimate">
                  <Machine>
                    {`${translate(locale, 'remote.estimate_line', { min: money(estimate.minCents / 100), max: money(estimate.maxCents / 100) })}`}
                  </Machine>
                </span>
              )}
            </form>
          </Card>
        </section>
      )}

      {/* A refused run-control write says so beside the forms, in the daemon's redacted words. */}
      {actionError !== null && (
        <Banner
          variant="danger"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={clearActionError}
              data-testid="remote-action-dismiss"
            >
              {translate(locale, 'common.close', {})}
            </Button>
          }
        >
          <div dir={dir} style={{ display: 'grid', gap: 'var(--w-space-1)', minInlineSize: 0 }}>
            <span style={{ color: 'var(--w-text)', fontSize: 'var(--w-font-size-sm)' }}>
              {translate(locale, 'remote.action_failed', {})}
            </span>
            <Machine title={actionError}>{actionError}</Machine>
          </div>
        </Banner>
      )}
    </div>
  );
}
