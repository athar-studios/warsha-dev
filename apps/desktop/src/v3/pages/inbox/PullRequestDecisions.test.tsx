import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PullRequestRecord, WarshaClient } from '@warsha/client';
import { I18nProvider } from '@warsha/i18n/v3';
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { ClientProvider } from '../../app/ClientContext';

import { PullRequestDecisions } from './PullRequestDecisions';

afterEach(() => {
  cleanup();
});

it('shows pending PR merge gate in Inbox and clears pending count after owner approval', async () => {
  const pendingPr: PullRequestRecord = {
    id: 'pr-9',
    project_id: 'proj-1',
    run_id: 'run-1',
    owner: 'acme',
    repo: 'demo',
    pr_number: 9,
    title: 'Ship Pomodoro',
    head_branch: 'warsha/run-1',
    base_branch: 'main',
    html_url: 'https://github.com/acme/demo/pull/9',
    state: 'open',
    draft: false,
    merge_gate_status: 'pending',
    approved_by: null,
    approved_at: null,
    rejected_reason: null,
    merge_method: null,
    merged_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };

  const approvePullRequestMerge = vi.fn().mockResolvedValue({
    ...pendingPr,
    merge_gate_status: 'approved',
    approved_by: 'owner',
  });

  const client = {
    listPullRequests: vi.fn().mockResolvedValue([pendingPr]),
    approvePullRequestMerge,
  } as unknown as WarshaClient;

  const onPendingChange = vi.fn();
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={client}>
        <PullRequestDecisions
          projects={[{ id: 'proj-1', name: 'Pomodoro' }]}
          onPendingChange={onPendingChange}
        />
      </ClientProvider>
    </I18nProvider>
  );

  await screen.findByTestId('pr-item-9');
  await waitFor(() => expect(onPendingChange).toHaveBeenCalledWith(1));

  fireEvent.click(screen.getByTestId('pr-approve-btn-9'));
  await waitFor(() => expect(approvePullRequestMerge).toHaveBeenCalledWith('pr-9', 'merge'));
  await waitFor(() => expect(onPendingChange).toHaveBeenCalledWith(0));
});
