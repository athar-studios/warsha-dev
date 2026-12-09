// E2: the secretary chat panel — proposals, injection refusal, confirm flow.
import fs from 'node:fs';
import path from 'node:path';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  CostEstimate,
  InterviewState,
  ProposalAction,
  SecretaryChatReply,
  SecretaryThread,
  SecretaryTurn,
  WarshaClient,
} from '@warsha/client';
import type { Locale } from '@warsha/i18n/v3';
import { I18nProvider, translate } from '@warsha/i18n/v3';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ClientProvider } from '../../app/ClientContext';
import { getPendingStart } from '../../data/pendingStart';




import SecretaryChat, { interviewProgressKey, ProposalCard } from './SecretaryChat';

type ProjectId = Parameters<WarshaClient['startRun']>[0];

const THREads: SecretaryThread[] = [
  { id: 'sec-conv-1', projectId: null, createdAt: '2026-11-18T09:00:00Z', updatedAt: '2026-11-18T09:30:00Z' },
  { id: 'sec-conv-2', projectId: 'p1' as ProjectId, createdAt: '2026-11-18T10:00:00Z', updatedAt: '2026-11-18T10:05:00Z' },
];

const ownerTurn: SecretaryTurn = {
  id: 'turn-1',
  conversationId: 'sec-conv-2',
  role: 'owner',
  content: 'approve gate B please',
  proposal: null,
  refsOwnerMessage: null,
  createdAt: '2026-11-18T10:00:00Z',
};

function proposalTurn(refs: string | null): SecretaryTurn {
  return {
    id: 'turn-2',
    conversationId: 'sec-conv-2',
    role: 'secretary',
    content: 'Gate B is ready.',
    proposal: {
      label: 'Approve gate B on the current run',
      action: { type: 'gate_approve', runId: 'run-1', stage: 'gate_b' } as ProposalAction,
    },
    refsOwnerMessage: refs,
    createdAt: '2026-11-18T10:01:00Z',
  };
}

function mockClient(overrides: {
  turns?: SecretaryTurn[];
  reply?: SecretaryChatReply;
  approve?: ReturnType<typeof vi.fn>;
  startRun?: ReturnType<typeof vi.fn>;
}): WarshaClient {
  return {
    interviewStatus: vi.fn().mockResolvedValue(null),
    listSecretaryThreads: vi.fn().mockResolvedValue(THREads),
    getSecretaryTurns: vi.fn().mockResolvedValue(overrides.turns ?? [ownerTurn, proposalTurn('turn-1')]),
    secretaryChat: vi.fn().mockResolvedValue(
      overrides.reply ?? {
        reply: 'Noted.',
        proposal: null,
        conversationId: 'sec-conv-2',
        turnId: 'turn-3',
        refsOwnerMessage: null,
      }
    ),
    approveGate: overrides.approve ?? vi.fn().mockResolvedValue(undefined),
    rejectGate: vi.fn().mockResolvedValue(undefined),
    mcpAllowOnce: vi.fn().mockResolvedValue({ id: 'q1', granted: true }),
    startRun: overrides.startRun ?? vi.fn().mockResolvedValue({ id: 'r2' }),
    cancelRun: vi.fn().mockResolvedValue({ id: 'run-1' }),
    estimateRun: vi.fn().mockResolvedValue({
      minCents: 12,
      maxCents: 60,
      estimated: false,
      warnings: [],
    } as CostEstimate),
  } as unknown as WarshaClient;
}

/** Keys echo back with their params, so a test can see what a label was built from. */
const echoT = (key: string, params?: Record<string, string | number>): string =>
  params === undefined ? key : `${key} ${JSON.stringify(params)}`;

function renderPanel(client: WarshaClient, projectId: ProjectId | null): void {
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={client}>
        <SecretaryChat projectId={projectId} t={echoT} />
      </ClientProvider>
    </I18nProvider>
  );
}

describe('SecretaryChat', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('answers the interview and shows persisted provisioning on completion instead of general chat', async () => {
    const state: InterviewState = {
      project_id: 'p1', brief: {}, covered_topics: [], open_topics: ['audience'],
      current_topic: 'audience', next_question: 'Who is this for?', transcript: [],
      is_done: false, updated_at: '2026-11-26T00:00:00Z',
    };
    const client = {
      ...mockClient({}),
      interviewStatus: vi.fn().mockResolvedValue(state),
      interviewTurn: vi.fn().mockResolvedValue({ kind: 'done', state: { ...state, is_done: true, covered_topics: ['audience'], open_topics: [] }, idea_text: 'For teachers' }),
      listProvisioning: vi.fn().mockResolvedValue([{ projectId: 'p1', agentId: 'secretary', role: 'secretary', skills: ['secretary-interview'], tools: ['read'], source: 'builtin', audited: true, createdAt: state.updated_at }]),
    } as unknown as WarshaClient;
    renderPanel(client, 'p1' as ProjectId);
    expect(await screen.findByText('Who is this for?')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('secretary.interview.answer'), { target: { value: 'Teachers' } });
    fireEvent.click(screen.getByText('secretary.interview.send'));
    expect(await screen.findByText('secretary.interview.completed')).toBeTruthy();
    expect(await screen.findByText('secretary-interview')).toBeTruthy();
    expect(screen.getByText('secretary.interview.developers')).toBeTruthy();
    expect(client.interviewTurn).toHaveBeenCalledWith('p1', 'Teachers');
    expect(client.listProvisioning).toHaveBeenCalledWith('p1');
    expect(client.secretaryChat).not.toHaveBeenCalled();
    expect(client.listSecretaryThreads).not.toHaveBeenCalled();
  });

  it.each(['en', 'ar'] as const)(
    'renders every provisioning role localized and the early-finish answer as a label in %s',
    async (locale: Locale) => {
      const t = (key: string, vars?: Record<string, string | number>): string => translate(locale, key, vars);
      const roles = ['intake', 'researcher', 'p_m', 'designer', 'architect', 'coder', 'reviewer', 'q_a', 'security', 'release', 'marketer', 'feedback', 'secretary'];
      const state: InterviewState = {
        project_id: 'p1', brief: {}, covered_topics: ['audience'], open_topics: [],
        transcript: [{ question: 'Who is this for?', answer: 'Teachers' }, { question: 'Anything else?', answer: 'enough' }],
        is_done: true, updated_at: '2026-11-26T00:00:00Z',
      } as unknown as InterviewState;
      const client = {
        ...mockClient({}),
        interviewStatus: vi.fn().mockResolvedValue(state),
        listProvisioning: vi.fn().mockResolvedValue(roles.map((role) => ({ projectId: 'p1', agentId: `agent-${role}`, role, skills: [], tools: [], source: 'builtin', audited: true, createdAt: state.updated_at }))),
      } as unknown as WarshaClient;
      render(
        <I18nProvider initialLocale={locale}>
          <ClientProvider client={client}>
            <SecretaryChat projectId={'p1' as ProjectId} t={t} />
          </ClientProvider>
        </I18nProvider>
      );
      expect(await screen.findByText('agent-p_m')).toBeTruthy();
      const text = screen.getByTestId('secretary-interview').textContent ?? '';
      expect(text).not.toContain('settings.role.');
      expect(text).toContain(t('settings.role.pm'));
      expect(text).toContain(t('settings.role.qa'));
      // The early-finish answer is the daemon's stop word; the transcript localizes it.
      expect(screen.queryByText('enough')).toBeNull();
      expect(screen.getByText(t('secretary.interview.enough_answer'))).toBeTruthy();
      expect(screen.getByText('Teachers')).toBeTruthy();
      // A finished single-topic interview reads as finished and singular, never
      // as "1 of 1 topics" (D-RN-CLEAN3-COPY-1, CLEAN-4).
      expect(
        screen.getByText(
          locale === 'ar'
            ? 'انتهت المقابلة — غطّينا المحور الوحيد'
            : 'Interview finished — we covered the one topic'
        )
      ).toBeTruthy();
      expect(screen.queryByText(t('secretary.interview.progress_done', { covered: 1, total: 1 }))).toBeNull();
    }
  );

  it('picks the singular progress key for a one-topic interview', () => {
    expect(interviewProgressKey(0, 1, false)).toBe('secretary.interview.progress_one_pending');
    expect(interviewProgressKey(1, 1, false)).toBe('secretary.interview.progress_one');
    expect(interviewProgressKey(1, 1, true)).toBe('secretary.interview.progress_done_one');
    expect(interviewProgressKey(1, 3, false)).toBe('secretary.interview.progress');
    expect(interviewProgressKey(3, 3, true)).toBe('secretary.interview.progress_done');
  });

  it('renders the singular Arabic progress while one topic is still open', async () => {
    const client = mockClient({});
    vi.mocked(client.interviewStatus).mockResolvedValue({
      project_id: 'p1',
      brief: {},
      covered_topics: [],
      open_topics: ['audience'],
      transcript: [],
      is_done: false,
      updated_at: '',
    } as unknown as InterviewState);
    render(
      <I18nProvider initialLocale="ar">
        <ClientProvider client={client}>
          <SecretaryChat projectId={'p1' as ProjectId} t={(key, vars) => translate('ar', key, vars)} />
        </ClientProvider>
      </I18nProvider>
    );
    expect(await screen.findByText('لم يُغطَّ المحور الوحيد بعد')).toBeTruthy();
  });

  it('does not fall back to general chat when interview status fails, and retries', async () => {
    const client = mockClient({});
    vi.mocked(client.interviewStatus).mockRejectedValueOnce(new Error('offline'));
    renderPanel(client, 'p1' as ProjectId);
    expect(await screen.findByText('secretary.error')).toBeTruthy();
    expect(client.listSecretaryThreads).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('secretary.interview.retry'));
    expect(await screen.findByTestId('secretary-chat')).toBeTruthy();
    expect(client.interviewStatus).toHaveBeenCalledTimes(2);
  });

  it('resumes a completed interview and retries a failed provisioning read', async () => {
    const client = mockClient({});
    vi.mocked(client.interviewStatus).mockResolvedValue({ project_id: 'p1', brief: {}, covered_topics: ['audience'], open_topics: [], transcript: [], is_done: true, updated_at: '' });
    client.listProvisioning = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
    renderPanel(client, 'p1' as ProjectId);
    expect(await screen.findByText('secretary.interview.completed')).toBeTruthy();
    fireEvent.click(await screen.findByText('secretary.interview.retry'));
    expect(await screen.findByText('secretary.interview.empty')).toBeTruthy();
    expect(client.listProvisioning).toHaveBeenCalledTimes(2);
    expect(client.listSecretaryThreads).not.toHaveBeenCalled();
  });

  it('calls mcpPermissionsSet(..., "deny") when allow: false', async () => {
    const mcpApprovalsList = vi.fn().mockResolvedValue([
        { id: 'q1', runId: 'r1', server: 's1', tool: 't1', role: 'role1', summary: 'test', requestedAt: 'now' }
    ]);
    const mcpPermissionsSet = vi.fn().mockResolvedValue({ server: 's1', tool: 't1', role: 'role1', permission: 'deny' });
    const mcpAllowOnce = vi.fn().mockResolvedValue({ id: 'q1', granted: true });
    const client = {
      ...mockClient({}),
      mcpApprovalsList,
      mcpPermissionsSet,
      mcpAllowOnce,
    } as unknown as WarshaClient;

    // Simulate turn with queue_decide action: { type: 'queue_decide', allow: false, ... }
    const turn = {
      ...proposalTurn('turn-1'),
      proposal: {
        label: 'Allow MCP',
        action: { type: 'queue_decide', questionId: 'q1', allow: false } as ProposalAction,
      },
    };
    client.getSecretaryTurns = vi.fn().mockResolvedValue([ownerTurn, turn]);

    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-proposal-card')).toBeTruthy();
    });

    const label = screen.getByTestId('secretary-proposal-card').textContent ?? '';
    expect(label).toContain('secretary.proposal.queue_deny');
    expect(label).not.toContain('secretary.proposal.queue_decide');

    const confirmBtn = screen.getByTestId('secretary-confirm');
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mcpPermissionsSet).toHaveBeenCalledWith('s1', 't1', 'role1', 'deny');
    });
    expect(mcpAllowOnce).not.toHaveBeenCalled();
  });
  it('renders the thread turns and the newest proposal as a confirm card', async () => {
    renderPanel(mockClient({}), 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-proposal-card')).toBeTruthy();
    });
    // H4: rendered localized UI text via secretary.proposal.<type> instead of raw model text
    expect(screen.getByTestId('secretary-proposal-card').textContent).toContain(
      'secretary.proposal.gate_approve'
    );
  });

  it('refuses a proposal that does not reference an owner message in the thread', async () => {
    renderPanel(mockClient({ turns: [ownerTurn, proposalTurn(null)] }), 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-proposal-card')).toBeTruthy();
    });
    // The blocked card shows the refusal copy and never a confirm button.
    expect(screen.queryByTestId('secretary-confirm')).toBeNull();
    expect(screen.getByTestId('secretary-proposal-card').textContent).toContain(
      'secretary.proposal.needs_ref'
    );
  });

  it('confirms through the same RPC the owner would call (approveGate)', async () => {
    const approve = vi.fn().mockResolvedValue(undefined);
    renderPanel(mockClient({ approve }), 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-confirm')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('secretary-confirm'));
    await waitFor(() => {
      expect(approve).toHaveBeenCalledWith('run-1', 'gate_b');
    });
  });

  it('sends a chat message and re-reads the thread the daemon owns', async () => {
    const chat = vi.fn().mockResolvedValue({
      reply: 'Noted.',
      proposal: null,
      conversationId: 'sec-conv-2',
      turnId: 'turn-3',
      refsOwnerMessage: null,
    } as SecretaryChatReply);
    const client = mockClient({});
    (client as unknown as Record<string, unknown>).secretaryChat = chat;
    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-input')).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId('secretary-input'), {
      target: { value: 'How is the run going?' },
    });
    fireEvent.click(screen.getByTestId('secretary-send'));
    await waitFor(() => {
      expect(chat).toHaveBeenCalled();
    });
  });

  it('loads threads for the project and reloads when the project changes', async () => {
    const client = mockClient({});
    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <ClientProvider client={client}>
          <SecretaryChat projectId={'p1' as ProjectId} t={echoT} />
        </ClientProvider>
      </I18nProvider>
    );
    await waitFor(() => {
      expect(client.listSecretaryThreads).toHaveBeenCalledWith('p1');
    });
    rerender(
      <I18nProvider initialLocale="en">
        <ClientProvider client={client}>
          <SecretaryChat projectId={'p2' as ProjectId} t={echoT} />
        </ClientProvider>
      </I18nProvider>
    );
    await waitFor(() => {
      expect(client.listSecretaryThreads).toHaveBeenCalledWith('p2');
    });
  });

  it('forwards the active locale as `language` on secretaryChat', async () => {
    const client = mockClient({});
    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-input')).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId('secretary-input'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByTestId('secretary-send'));
    await waitFor(() => {
      expect(client.secretaryChat).toHaveBeenCalledWith('p1', 'sec-conv-2', 'hello', 'en');
    });
  });

  it('keeps a null refsOwnerMessage null when the turns re-read fails (guard still blocks)', async () => {
    const client = mockClient({
      reply: {
        reply: 'Approve it.',
        proposal: {
          label: 'Approve gate B',
          action: { type: 'gate_approve', runId: 'run-1', stage: 'gate_b' } as ProposalAction,
        },
        conversationId: 'sec-conv-2',
        turnId: 'turn-9',
        refsOwnerMessage: null,
      },
    });
    client.getSecretaryTurns = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockRejectedValue(new Error('boom'));
    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-input')).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId('secretary-input'), { target: { value: 'approve' } });
    fireEvent.click(screen.getByTestId('secretary-send'));
    await waitFor(() => {
      expect(screen.getByTestId('secretary-proposal-card')).toBeTruthy();
    });
    expect(screen.queryByTestId('secretary-confirm')).toBeNull();
    expect(screen.getByTestId('secretary-proposal-card').textContent).toContain(
      'secretary.proposal.needs_ref'
    );
  });

  it('uses the daemon refsOwnerMessage as the fallback owner turn id so confirm is offered', async () => {
    const client = mockClient({
      reply: {
        reply: 'Approve it.',
        proposal: {
          label: 'Approve gate B',
          action: { type: 'gate_approve', runId: 'run-1', stage: 'gate_b' } as ProposalAction,
        },
        conversationId: 'sec-conv-2',
        turnId: 'turn-9',
        refsOwnerMessage: 'owner-real',
      },
    });
    client.getSecretaryTurns = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockRejectedValue(new Error('boom'));
    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-input')).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId('secretary-input'), { target: { value: 'approve' } });
    fireEvent.click(screen.getByTestId('secretary-send'));
    await waitFor(() => {
      expect(screen.getByTestId('secretary-confirm')).toBeTruthy();
    });
  });

  it('shows the pre-run estimate line on a run_start proposal', async () => {
    const turns: SecretaryTurn[] = [
      ownerTurn,
      {
        id: 'turn-4',
        conversationId: 'sec-conv-2',
        role: 'secretary',
        content: 'Start the run you described.',
        proposal: {
          label: 'Start a run',
          action: { type: 'run_start', projectId: 'p1' as ProjectId, idea: 'build a landing page' },
        },
        refsOwnerMessage: 'turn-1',
        createdAt: '2026-11-18T10:02:00Z',
      },
    ];
    renderPanel(mockClient({ turns }), 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-estimate')).toBeTruthy();
    });
    expect(screen.getByTestId('secretary-estimate').textContent).toContain(
      'secretary.proposal.estimate_line'
    );
  });

  it('falls back to active projectId on run_start with zero projectId', async () => {
    const startRun = vi.fn().mockResolvedValue({ id: 'r2' });
    const client = mockClient({ startRun });
    // Simulate turn with run_start action: { type: 'run_start', projectId: '0000...', ... }
    const turn = {
      ...proposalTurn('turn-1'),
      proposal: {
        label: 'Start run',
        action: { type: 'run_start', projectId: '00000000-0000-0000-0000-000000000000' as ProjectId, idea: 'new idea' } as ProposalAction,
      },
    };
    client.getSecretaryTurns = vi.fn().mockResolvedValue([ownerTurn, turn]);

    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-confirm')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('secretary-confirm'));

    await waitFor(() => {
      expect(startRun).toHaveBeenCalledWith('p1', 'new idea');
    });
  });

  it('renders the allow-once copy for queue_decide with allow: true', async () => {
    const client = mockClient({});
    const turn = {
      ...proposalTurn('turn-1'),
      proposal: {
        label: 'Allow MCP',
        action: { type: 'queue_decide', questionId: 'q1', allow: true } as ProposalAction,
      },
    };
    client.getSecretaryTurns = vi.fn().mockResolvedValue([ownerTurn, turn]);
    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-proposal-card')).toBeTruthy();
    });
    const label = screen.getByTestId('secretary-proposal-card').textContent ?? '';
    expect(label).toContain('secretary.proposal.queue_decide');
    expect(label).not.toContain('secretary.proposal.queue_deny');
  });

  it('refuses run_start in global scope when project_id is nil (no sheet-project fallback)', async () => {
    const startRun = vi.fn().mockResolvedValue({ id: 'r2' });
    const client = mockClient({ startRun });
    const turn = {
      ...proposalTurn('turn-1'),
      proposal: {
        label: 'Start run',
        action: { type: 'run_start', projectId: '00000000-0000-0000-0000-000000000000' as ProjectId, idea: 'new idea' } as ProposalAction,
      },
    };
    client.getSecretaryTurns = vi.fn().mockResolvedValue([ownerTurn, turn]);

    renderPanel(client, null);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-confirm')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('secretary-confirm'));

    await waitFor(() => {
      expect(screen.getByText('secretary.error')).toBeTruthy();
    });
    expect(startRun).not.toHaveBeenCalled();
  });

  it('rejects gate_approve with unknown runId', async () => {
    const approve = vi.fn().mockResolvedValue(undefined);
    const client = mockClient({ approve });
    // Simulate turn with gate_approve action: { type: 'gate_approve', runId: 'unknown', ... }
    const turn = {
      ...proposalTurn('turn-1'),
      proposal: {
        label: 'Approve',
        action: { type: 'gate_approve', runId: 'unknown', stage: 'gate_b' } as ProposalAction,
      },
    };
    client.getSecretaryTurns = vi.fn().mockResolvedValue([ownerTurn, turn]);

    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-confirm')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('secretary-confirm'));

    await waitFor(() => {
      expect(screen.getByText('secretary.error')).toBeTruthy();
    });
    expect(approve).not.toHaveBeenCalled();
  });

  it('names a queue_decide ask as server.tool (role) when the ask is known', async () => {
    const client = {
      ...mockClient({}),
      mcpApprovalsList: vi.fn().mockResolvedValue([
        { id: 'q1', runId: 'r1', server: 'github', tool: 'create_issue', role: 'coder', summary: 's', requestedAt: 'now' },
      ]),
    } as unknown as WarshaClient;
    const turn = {
      ...proposalTurn('turn-1'),
      proposal: {
        label: 'Allow MCP',
        action: { type: 'queue_decide', questionId: 'q1', allow: true } as ProposalAction,
      },
    };
    client.getSecretaryTurns = vi.fn().mockResolvedValue([ownerTurn, turn]);
    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-proposal-card').textContent).toContain(
        'github.create_issue (coder)'
      );
    });
  });

  it('falls back to the question id when the ask is unknown', async () => {
    const client = mockClient({});
    const turn = {
      ...proposalTurn('turn-1'),
      proposal: {
        label: 'Allow MCP',
        action: { type: 'queue_decide', questionId: 'q-missing', allow: true } as ProposalAction,
      },
    };
    client.getSecretaryTurns = vi.fn().mockResolvedValue([ownerTurn, turn]);
    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-proposal-card').textContent).toContain('q-missing');
    });
  });

  it('names the project on a run_start proposal and formats the estimate with two decimals', async () => {
    const client = {
      ...mockClient({}),
      listProjects: vi.fn().mockResolvedValue([{ id: 'p1', name: 'Landing page' }]),
    } as unknown as WarshaClient;
    const turn = {
      ...proposalTurn('turn-1'),
      proposal: {
        label: 'Start run',
        action: { type: 'run_start', projectId: 'p1' as ProjectId, idea: 'build a landing page' } as ProposalAction,
      },
    };
    client.getSecretaryTurns = vi.fn().mockResolvedValue([ownerTurn, turn]);
    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-proposal-card').textContent).toContain('Landing page');
    });
    await waitFor(() => {
      expect(screen.getByTestId('secretary-estimate').textContent).toContain('"min":"0.12"');
    });
    expect(screen.getByTestId('secretary-estimate').textContent).toContain('"max":"0.60"');
  });

  it('passes the project id to getSecretaryTurns in project scope only', async () => {
    const client = mockClient({});
    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(client.getSecretaryTurns).toHaveBeenCalledWith('sec-conv-2', 'p1');
    });
  });

  it('rejects a run_start with a blank idea before any RPC', async () => {
    const startRun = vi.fn().mockResolvedValue({ id: 'r2' });
    const client = mockClient({ startRun });
    const turn = {
      ...proposalTurn('turn-1'),
      proposal: {
        label: 'Start run',
        action: { type: 'run_start', projectId: 'p1' as ProjectId, idea: '   ' } as ProposalAction,
      },
    };
    client.getSecretaryTurns = vi.fn().mockResolvedValue([ownerTurn, turn]);
    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-confirm')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('secretary-confirm'));
    await waitFor(() => {
      expect(screen.getByText('secretary.error')).toBeTruthy();
    });
    expect(startRun).not.toHaveBeenCalled();
  });

  it('rejects a gate proposal with an unknown stage before any RPC', async () => {
    const approve = vi.fn().mockResolvedValue(undefined);
    const client = mockClient({ approve });
    const turn = {
      ...proposalTurn('turn-1'),
      proposal: {
        label: 'Approve',
        action: { type: 'gate_approve', runId: 'run-1', stage: 'not_a_stage' } as unknown as ProposalAction,
      },
    };
    client.getSecretaryTurns = vi.fn().mockResolvedValue([ownerTurn, turn]);
    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-confirm')).toBeTruthy();
    });
    expect(screen.getByTestId('secretary-proposal-card').textContent).not.toContain('bench.stage.not_a_stage');
    fireEvent.click(screen.getByTestId('secretary-confirm'));
    await waitFor(() => {
      expect(screen.getByText('secretary.error')).toBeTruthy();
    });
    expect(approve).not.toHaveBeenCalled();
  });

  it('localizes the cancel reason on run_cancel', async () => {
    const client = mockClient({});
    const turn = {
      ...proposalTurn('turn-1'),
      proposal: {
        label: 'Cancel',
        action: { type: 'run_cancel', runId: 'run-1' } as ProposalAction,
      },
    };
    client.getSecretaryTurns = vi.fn().mockResolvedValue([ownerTurn, turn]);
    renderPanel(client, 'p1' as ProjectId);
    await waitFor(() => {
      expect(screen.getByTestId('secretary-confirm')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('secretary-confirm'));
    await waitFor(() => {
      expect(client.cancelRun).toHaveBeenCalledWith('run-1', 'secretary.proposal.cancel_reason');
    });
  });

  it('ProposalCard never treats a synthesized owner turn as a persisted owner turn', () => {
    const action = { type: 'gate_approve', runId: 'run-1', stage: 'gate_b' } as ProposalAction;
    const common = {
      proposal: { label: 'Approve', action, turnId: 'turn-2' },
      refsOwnerMessage: 'turn-1',
      turns: [ownerTurn, proposalTurn('turn-1')],
      t: echoT,
      onConfirm: vi.fn(),
      onDismiss: vi.fn(),
      estimate: null,
      estimateState: 'idle' as const,
      asksById: {},
      projectsById: {},
    };
    const { rerender } = render(<ProposalCard {...common} synthesizedTurnIds={new Set()} />);
    expect(screen.getByTestId('secretary-confirm')).toBeTruthy();
    rerender(<ProposalCard {...common} synthesizedTurnIds={new Set(['turn-1'])} />);
    expect(screen.queryByTestId('secretary-confirm')).toBeNull();
    expect(screen.getByTestId('secretary-proposal-card').textContent).toContain(
      'secretary.proposal.needs_ref'
    );
  });

  it('autocompletes enabled experts and teams on @ and ignores disabled ones', async () => {
    const client = mockClient({});
    client.listExperts = vi.fn().mockResolvedValue({
      experts: [
        {
          id: 'engineering/backend-architect',
          name: 'Backend Architect',
          category: 'engineering',
          icon: 'E',
          description: 'Backend design',
          routing_key: 'coder',
          tools_policy: 'none',
          source: 'builtin',
          enabled: true,
        },
        {
          id: 'marketing/growth-hacker',
          name: 'Growth Hacker',
          category: 'marketing',
          icon: 'M',
          description: 'Disabled expert',
          routing_key: 'launch',
          tools_policy: 'none',
          source: 'builtin',
          enabled: false,
        },
      ],
      teams: [
        {
          id: 'team-product',
          name: 'Product Squad',
          name_ar: 'فريق المنتج',
          description: 'Product squad',
          description_ar: 'فريق المنتج',
          lead: 'product/product-manager',
          members: ['product/product-manager', 'engineering/backend-architect'],
          enabled: true,
        },
      ],
      categories: ['engineering', 'marketing'],
      categories_ar: {},
    });
    renderPanel(client, 'p1' as ProjectId);
    const input = (await screen.findByTestId('secretary-input')) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '@' } });
    await waitFor(() => {
      expect(screen.getByTestId('secretary-mention-engineering/backend-architect')).toBeTruthy();
      expect(screen.getByTestId('secretary-mention-team-product')).toBeTruthy();
    });
    expect(screen.queryByTestId('secretary-mention-marketing/growth-hacker')).toBeNull();

    fireEvent.click(screen.getByTestId('secretary-mention-team-product'));
    expect(input.value).toBe('@team-product ');
    expect(screen.queryByTestId('secretary-mentions')).toBeNull();
  });

  it('saves pendingStart with multi-line spec and offers an Inbox button when interview completes (S-1)', async () => {
    localStorage.clear();
    const state: InterviewState = {
      project_id: 'p-s1', brief: {}, covered_topics: [], open_topics: ['non_goals'],
      current_topic: 'non_goals', next_question: 'What is out of scope?', transcript: [],
      is_done: false, updated_at: '2026-12-07T00:00:00Z',
    };
    const ideaText = 'Problem: Focus timer\nTarget Users: Students\nKey Features:\n- 25 minute timer\nTechnical Constraints: Pure HTML\nSuccess Criteria:\n- Runs offline\nLanguage: en\nDirection Card:\n- non_goals [covered]: No accounts\nNo cloud sync';
    const onOpenInbox = vi.fn();
    const client = {
      ...mockClient({}),
      interviewStatus: vi.fn().mockResolvedValue(state),
      getProjectBudget: vi.fn().mockResolvedValue({ totalBudgetUsd: 15, spentUsd: 0, remainingUsd: 15 }),
      interviewTurn: vi.fn().mockResolvedValue({
        kind: 'done',
        state: { ...state, is_done: true, covered_topics: ['non_goals'], open_topics: [] },
        idea_text: ideaText,
      }),
      listProvisioning: vi.fn().mockResolvedValue([]),
    } as unknown as WarshaClient;
    render(
      <I18nProvider initialLocale="en">
        <ClientProvider client={client}>
          <SecretaryChat projectId={'p-s1' as ProjectId} t={(key, vars) => translate('en', key, vars)} onOpenInbox={onOpenInbox} />
        </ClientProvider>
      </I18nProvider>
    );
    expect(await screen.findByText('What is out of scope?')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'No accounts\nNo cloud sync' } });
    fireEvent.click(screen.getByText('Send answer'));
    const inboxBtn = await screen.findByTestId('secretary-interview-open-inbox');
    expect(getPendingStart('p-s1')).toEqual({ idea: ideaText, budgetCents: 1500 });
    fireEvent.click(inboxBtn);
    expect(onOpenInbox).toHaveBeenCalledTimes(1);
  });

  it('puts the Inbox button above the answered-question transcript so it needs no scrolling (F-9)', async () => {
    const transcript = Array.from({ length: 7 }, (_, i) => ({
      topic: 'audience', question: `Question number ${i + 1}?`, answer: `Answer ${i + 1}`,
    }));
    const state = {
      project_id: 'p-f9', brief: {}, covered_topics: ['audience'], open_topics: [],
      current_topic: null, next_question: null, transcript,
      is_done: true, updated_at: '2026-12-07T00:00:00Z',
    } as unknown as InterviewState;
    const client = {
      ...mockClient({}),
      interviewStatus: vi.fn().mockResolvedValue(state),
      listProvisioning: vi.fn().mockResolvedValue([]),
    } as unknown as WarshaClient;
    render(
      <I18nProvider initialLocale="en">
        <ClientProvider client={client}>
          <SecretaryChat projectId={'p-f9' as ProjectId} t={(key, vars) => translate('en', key, vars)} />
        </ClientProvider>
      </I18nProvider>
    );
    const button = await screen.findByTestId('secretary-interview-open-inbox');
    const firstQuestion = await screen.findByText('Question number 1?');
    // DOCUMENT_POSITION_FOLLOWING (4): the first transcript question comes after the button.
    expect(button.compareDocumentPosition(firstQuestion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('scrolls the finished interview block into view when the interview completes (F-9)', async () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoViewSpy(this: Element) {
      scrolled.push(this);
    };
    try {
      const state = {
        project_id: 'p-f9s', brief: {}, covered_topics: ['audience'], open_topics: [],
        current_topic: null, next_question: null,
        transcript: [{ topic: 'audience', question: 'Who?', answer: 'Students' }],
        is_done: true, updated_at: '2026-12-07T00:00:00Z',
      } as unknown as InterviewState;
      const client = {
        ...mockClient({}),
        interviewStatus: vi.fn().mockResolvedValue(state),
        listProvisioning: vi.fn().mockResolvedValue([]),
      } as unknown as WarshaClient;
      render(
        <I18nProvider initialLocale="en">
          <ClientProvider client={client}>
            <SecretaryChat projectId={'p-f9s' as ProjectId} t={(key, vars) => translate('en', key, vars)} />
          </ClientProvider>
        </I18nProvider>
      );
      const done = await screen.findByTestId('secretary-interview-done');
      expect(scrolled).toContain(done);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('shows a plain localized error without raw 503/RPC text when interviewTurn hits a provider failure (S-2)', async () => {
    const state: InterviewState = {
      project_id: 'p-503', brief: {}, covered_topics: [], open_topics: ['audience'],
      current_topic: 'audience', next_question: 'Who is this for?', transcript: [],
      is_done: false, updated_at: '2026-12-07T00:00:00Z',
    };
    const client = {
      ...mockClient({}),
      interviewStatus: vi.fn().mockResolvedValue(state),
      interviewTurn: vi.fn().mockRejectedValue(new Error('RPC error -32000: provider error: 503 Service Unavailable')),
    } as unknown as WarshaClient;
    render(
      <I18nProvider initialLocale="ar">
        <ClientProvider client={client}>
          <SecretaryChat projectId={'p-503' as ProjectId} t={(key, vars) => translate('ar', key, vars)} />
        </ClientProvider>
      </I18nProvider>
    );
    expect(await screen.findByText('Who is this for?')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('إجابتك'), { target: { value: 'الطلاب' } });
    fireEvent.click(screen.getByText('أرسل الإجابة'));
    const alertText = translate('ar', 'home.errors.provider_unavailable');
    expect(await screen.findByText(alertText)).toBeTruthy();
    expect(screen.getByTestId('secretary-interview').textContent ?? '').not.toMatch(/RPC error|-32000|provider error|503/);
  });

  it('shows honest localized model-not-found / auth errors during interviewTurn instead of busy/down', async () => {
    for (const [locale, raw, expectedKey] of [
      ['en', 'RPC error -32000: provider error: Model not found: claude-missing-1', 'home.errors.model_not_found'],
      ['ar', 'RPC error -32000: provider error: Authentication failed: 401 unauthorized', 'home.errors.provider_auth'],
    ] as const) {
      const state: InterviewState = {
        project_id: 'p-honest', brief: {}, covered_topics: [], open_topics: ['audience'],
        current_topic: 'audience', next_question: 'Who is this for?', transcript: [],
        is_done: false, updated_at: '2026-12-09T00:00:00Z',
      };
      const client = {
        ...mockClient({}),
        interviewStatus: vi.fn().mockResolvedValue(state),
        interviewTurn: vi.fn().mockRejectedValue(new Error(raw)),
      } as unknown as WarshaClient;
      const view = render(
        <I18nProvider initialLocale={locale}>
          <ClientProvider client={client}>
            <SecretaryChat projectId={'p-honest' as ProjectId} t={(key, vars) => translate(locale, key, vars)} />
          </ClientProvider>
        </I18nProvider>
      );
      expect(await screen.findByText('Who is this for?')).toBeTruthy();
      fireEvent.change(screen.getByLabelText(translate(locale, 'secretary.interview.answer')), { target: { value: 'Developers' } });
      fireEvent.click(screen.getByRole('button', { name: translate(locale, 'secretary.interview.send') }));
      expect(await screen.findByText(translate(locale, expectedKey))).toBeTruthy();
      expect(screen.queryByText(translate(locale, 'home.errors.provider_unavailable'))).toBeNull();
      expect(screen.getByTestId('secretary-interview').textContent ?? '').not.toMatch(/RPC error|claude-missing-1|401/);
      view.unmount();
    }
  });

  it('preserves multiline line breaks in interview transcript answers and exposes styled form/button hit targets', async () => {
    const css = fs.readFileSync(path.join(__dirname, 'project.css'), 'utf8');
    expect(css).toMatch(/\.v3-secretary-interview-turn\s+p\s*\{[^}]*white-space:\s*pre-line/);
    expect(css).toMatch(/\.v3-secretary-interview-form\s*\{[^}]*display:\s*flex;\s*flex-direction:\s*column/);
    expect(css).toMatch(/\.v3-secretary-interview-actions\s*\{[^}]*display:\s*flex/);
    expect(css).toMatch(/\.v3-secretary-interview-actions\s+\.w-button\s*\{[^}]*min-height:\s*calc\(var\(--w-control-height\)\s*\+\s*var\(--w-space-2\)\)/);

    const state: InterviewState = {
      project_id: 'p-multi',
      brief: {},
      covered_topics: ['problem'],
      open_topics: ['constraints'],
      current_topic: 'constraints',
      next_question: 'Any technical constraints?',
      transcript: [
        { question: 'What features?', answer: '1) Timer\n2) Dark mode\n3) Chime' },
      ],
      is_done: false,
      updated_at: '2026-12-09T00:00:00Z',
    };
    const nextState: InterviewState = { ...state, covered_topics: ['problem', 'constraints'], open_topics: [], is_done: true };
    const interviewTurn = vi.fn().mockResolvedValue({ kind: 'done', idea_text: 'Pomodoro', state: nextState });
    const client = {
      ...mockClient({}),
      interviewStatus: vi.fn().mockResolvedValue(state),
      interviewTurn,
      listProvisioning: vi.fn().mockResolvedValue([]),
    } as unknown as WarshaClient;
    render(
      <I18nProvider initialLocale="en">
        <ClientProvider client={client}>
          <SecretaryChat projectId={'p-multi' as ProjectId} t={(key, vars) => translate('en', key, vars)} />
        </ClientProvider>
      </I18nProvider>
    );
    const turnAnswer = await screen.findByText(/1\) Timer/);
    expect(turnAnswer.textContent).toBe('1) Timer\n2) Dark mode\n3) Chime');
    expect(turnAnswer.closest('.v3-secretary-interview-turn')).not.toBeNull();

    const form = document.querySelector('form.v3-secretary-interview-form');
    const actions = document.querySelector('.v3-secretary-interview-actions');
    const textarea = document.querySelector('textarea.v3-secretary-interview-input') as HTMLTextAreaElement;
    const sendBtn = screen.getByRole('button', { name: translate('en', 'secretary.interview.send') });
    expect(form).not.toBeNull();
    expect(actions).not.toBeNull();
    expect(textarea).not.toBeNull();
    expect(actions?.contains(sendBtn)).toBe(true);

    fireEvent.change(textarea, { target: { value: 'Single HTML file' } });
    fireEvent.click(sendBtn);
    await waitFor(() => {
      expect(interviewTurn).toHaveBeenCalledWith('p-multi', 'Single HTML file');
    });
  });
});
