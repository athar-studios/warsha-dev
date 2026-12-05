import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PullRequestRecord, WarshaClient } from '@warsha/client';
import { I18nProvider } from '@warsha/i18n/v3';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ClientProvider } from '../app/ClientContext';

import { PullRequestPanel } from './PullRequestPanel';

afterEach(() => {
  cleanup();
});

function makePr(overrides: Partial<PullRequestRecord> = {}): PullRequestRecord {
  return {
    id: 'pr-1',
    project_id: 'proj-1',
    run_id: 'run-1',
    owner: 'acme',
    repo: 'demo-app',
    pr_number: 42,
    title: 'Pomodoro timer release',
    head_branch: 'warsha/run-1',
    base_branch: 'main',
    html_url: 'https://github.com/acme/demo-app/pull/42',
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
    ...overrides,
  };
}

describe('PullRequestPanel', () => {
  it('shows durable CI escalation without unlocking merge or approving it', async () => {
    const approvePullRequestMerge = vi.fn();
    const mergePullRequest = vi.fn();
    const client = {
      listPullRequests: vi.fn().mockResolvedValue([makePr()]),
      getRunArtifacts: vi.fn().mockResolvedValue([
        { name: 'ci_repair_pr-1', content: JSON.stringify({ attempts: 3, escalated: true }) },
      ]),
      approvePullRequestMerge,
      mergePullRequest,
    } as unknown as WarshaClient;
    render(
      <I18nProvider initialLocale="en">
        <ClientProvider client={client}>
          <PullRequestPanel projectId="proj-1" />
        </ClientProvider>
      </I18nProvider>
    );
    await screen.findByText(/3 \/ 3/);
    expect(screen.getByTestId('pr-merge-locked-42')).toBeTruthy();
    expect((screen.getByTestId('pr-merge-btn-42') as HTMLButtonElement).disabled).toBe(true);
    expect(approvePullRequestMerge).not.toHaveBeenCalled();
    expect(mergePullRequest).not.toHaveBeenCalled();
  });
  it('blocks merge until the owner explicitly approves the merge gate, then checks CI and merges', async () => {
    const pendingPr = makePr();
    const approvedPr = makePr({
      merge_gate_status: 'approved',
      approved_by: 'owner',
      merge_method: 'squash',
    });
    const mergedPr = makePr({
      state: 'merged',
      merge_gate_status: 'approved',
      approved_by: 'owner',
      merge_method: 'squash',
      merged_at: '2026-01-01T00:05:00Z',
    });

    const listPullRequests = vi.fn().mockResolvedValue([pendingPr]);
    const pullRequestChecks = vi.fn().mockResolvedValue({
      id: 'pr-1',
      pr_number: 42,
      state: 'open',
      draft: false,
      html_url: 'https://github.com/acme/demo-app/pull/42',
      checks: [
        {
          name: 'ci/test',
          status: 'completed',
          conclusion: 'success',
          details_url: 'https://github.com/acme/demo-app/actions/runs/1',
        },
      ],
    });
    const approvePullRequestMerge = vi.fn().mockResolvedValue(approvedPr);
    const mergePullRequest = vi.fn().mockResolvedValue(mergedPr);

    const client = {
      listPullRequests,
      pullRequestChecks,
      approvePullRequestMerge,
      rejectPullRequestMerge: vi.fn(),
      mergePullRequest,
      createPullRequest: vi.fn(),
    } as unknown as WarshaClient;

    render(
      <I18nProvider initialLocale="en">
        <ClientProvider client={client}>
          <PullRequestPanel projectId="proj-1" runId="run-1" allowCreate />
        </ClientProvider>
      </I18nProvider>
    );

    await screen.findByTestId('pr-item-42');
    expect(screen.getByTestId('pr-merge-locked-42')).toBeTruthy();

    const mergeButton = screen.getByTestId('pr-merge-btn-42') as HTMLButtonElement;
    expect(mergeButton.disabled).toBe(true);
    expect(mergePullRequest).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('pr-checks-btn-42'));
    await screen.findByTestId('pr-checks-list-42');
    expect(screen.getByText(/ci\/test: completed \(success\)/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Merge method'), { target: { value: 'squash' } });
    fireEvent.click(screen.getByTestId('pr-approve-btn-42'));
    await waitFor(() => expect(approvePullRequestMerge).toHaveBeenCalledWith('pr-1', 'squash'));
    await waitFor(() =>
      expect((screen.getByTestId('pr-merge-btn-42') as HTMLButtonElement).disabled).toBe(false)
    );

    fireEvent.click(screen.getByTestId('pr-merge-btn-42'));
    await waitFor(() => expect(mergePullRequest).toHaveBeenCalledWith('pr-1', 'squash'));
    await screen.findByText('Merged');
  });

  it('creates a new PR from ChangesTab and reports merge rejection cleanly', async () => {
    const createdPr = makePr({ pr_number: 77, id: 'pr-77', title: 'New PR' });
    const rejectedPr = makePr({
      pr_number: 77,
      id: 'pr-77',
      title: 'New PR',
      merge_gate_status: 'rejected',
      rejected_reason: 'Failing lint',
    });

    const createPullRequest = vi.fn().mockResolvedValue(createdPr);
    const rejectPullRequestMerge = vi.fn().mockResolvedValue(rejectedPr);

    const client = {
      listPullRequests: vi.fn().mockResolvedValue([]),
      createPullRequest,
      rejectPullRequestMerge,
    } as unknown as WarshaClient;

    render(
      <I18nProvider initialLocale="en">
        <ClientProvider client={client}>
          <PullRequestPanel projectId="proj-1" runId="run-1" allowCreate />
        </ClientProvider>
      </I18nProvider>
    );

    await screen.findByTestId('pr-empty');
    fireEvent.click(screen.getByTestId('pr-create-btn'));
    await waitFor(() =>
      expect(createPullRequest).toHaveBeenCalledWith({
        run_id: 'run-1',
      })
    );
    await screen.findByTestId('pr-item-77');

    fireEvent.change(screen.getByLabelText('Reject merge'), {
      target: { value: 'Failing lint' },
    });
    fireEvent.click(screen.getByTestId('pr-reject-btn-77'));
    await waitFor(() => expect(rejectPullRequestMerge).toHaveBeenCalledWith('pr-77', 'Failing lint'));
    await screen.findByTestId('pr-rejected-reason-77');
    expect((screen.getByTestId('pr-merge-btn-77') as HTMLButtonElement).disabled).toBe(true);
  });
});
