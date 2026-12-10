import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { StaffingProposalRecord, WarshaClient } from '@warsha/client';
import { I18nProvider, translate } from '@warsha/i18n/v3';
import React from 'react';
import { expect, it, vi } from 'vitest';

import { ClientProvider } from '../../app/ClientContext';
import { DAEMON_SPEC_KIT } from '../../copy/specKitFixture';
import { getPendingStart, setPendingStart } from '../../data/pendingStart';

import { StaffingDecisions } from './StaffingDecisions';

it.each(['en', 'ar'] as const)(
  'R-RES-7/8: renders the real %s HR assessment safely without approval',
  async (locale) => {
    const prose =
      locale === 'ar'
        ? ['تقييم الفريق', 'أولاً', 'تفصيل', 'ثالثاً', 'شرح', 'عاشراً']
        : ['Team assessment', 'First', 'Detail', 'Third', 'Explanation', 'Tenth'];
    const [heading, first, detail, third, explanation, tenth] = prose;
    const approveStaffing = vi.fn();
    const client = {
      getStaffing: vi.fn().mockResolvedValue({
        project_id: 'res78',
        revision: 1,
        status: 'proposed',
        proposal: {
          spec_kit: heading,
          hr_consultant: 'hr/hr-recruiter',
          roster: { members: [] },
          provisioning: [],
          hr_assessment: `# ${heading}\n**${heading}** *${detail}* \`code\`\n---\n1. ${first}\n  - ${detail}\n3. ${third}\n\n${explanation}\n\n10) ${tenth}\n<img src=x onerror=alert(1)> <script>alert(1)</script>`,
        },
      }),
      approveStaffing,
    } as unknown as WarshaClient;
    render(
      <I18nProvider initialLocale={locale}>
        <ClientProvider client={client}>
          <StaffingDecisions projects={[{ id: 'res78', name: heading! }]} />
        </ClientProvider>
      </I18nProvider>
    );
    const assessment = await screen.findByTestId('hr-assessment');
    await waitFor(() => expect(assessment.querySelectorAll('hr')).toHaveLength(1));
    expect(assessment.querySelector('hr')?.getAttribute('aria-hidden')).not.toBe('true');
    const lists = Array.from(assessment.querySelectorAll('ol'));
    expect(lists.map((list) => list.start)).toEqual([1, 3, 10]);
    expect(lists.map((list) => list.textContent)).toEqual([first, third, tenth]);
    expect(assessment.querySelector('ul > li')?.textContent).toBe(detail);
    expect(assessment.querySelector('h4')?.textContent).toBe(heading);
    expect(assessment.querySelector('strong')?.textContent).toBe(heading);
    expect(assessment.querySelector('em')?.textContent).toBe(detail);
    expect(assessment.querySelector('code')?.textContent).toBe('code');
    expect(assessment.textContent).toContain(explanation);
    expect(assessment.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(assessment.textContent).not.toContain('---');
    expect(assessment.querySelector('img, script, [onerror]')).toBeNull();
    for (const node of assessment.querySelectorAll('p, li'))
      expect(node.getAttribute('dir')).toBe('auto');
    expect(approveStaffing).not.toHaveBeenCalled();
  }
);

it('shows the specification and provisioning before approving the displayed revision', async () => {
  const approveStaffing = vi.fn().mockResolvedValue(undefined);
  const client = {
    getStaffing: vi.fn().mockResolvedValue({
      project_id: 'project-1',
      revision: 3,
      status: 'proposed',
      proposal: {
        spec_kit: 'Build an accessible timer',
        hr_consultant: 'hr/hr-recruiter',
        hr_assessment: 'A small delivery team is sufficient.',
        roster: { members: [{ expert_id: 'product/product-manager', role: 'pm', core: true }] },
        provisioning: [
          {
            agent_id: 'product/product-manager',
            role: 'pm',
            skills: ['writing-plans'],
            tools: ['github-mcp'],
            source: 'github.com/obra/superpowers',
            audited: true,
          },
        ],
      },
    }),
    approveStaffing,
  } as unknown as WarshaClient;
  const onPendingChange = vi.fn();
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={client}>
        <StaffingDecisions
          projects={[{ id: 'project-1', name: 'Timer' }]}
          onPendingChange={onPendingChange}
        />
      </ClientProvider>
    </I18nProvider>
  );
  await screen.findByText('Build an accessible timer');
  expect(screen.getByText('github.com/obra/superpowers')).toBeTruthy();
  expect(screen.getByText('A small delivery team is sufficient.')).toBeTruthy();
  await waitFor(() => expect(onPendingChange).toHaveBeenCalledWith(1));
  expect(approveStaffing).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Approve team and specification' }));
  await waitFor(() => expect(approveStaffing).toHaveBeenCalledWith('project-1', 3));
  await waitFor(() => expect(screen.queryByText('Build an accessible timer')).toBeNull());
});

it('refreshes a revised proposal when the owner returns to the window', async () => {
  const record = {
    project_id: 'p',
    revision: 1,
    status: 'proposed',
    proposal: {
      spec_kit: 'Old specification',
      hr_consultant: 'hr/hr-recruiter',
      roster: { members: [] },
      provisioning: [],
    },
  };
  const getStaffing = vi
    .fn()
    .mockResolvedValueOnce(record)
    .mockResolvedValue({
      ...record,
      revision: 2,
      proposal: { ...record.proposal, spec_kit: 'Revised specification' },
    });
  const approveStaffing = vi.fn().mockResolvedValue(undefined);
  const client = { getStaffing, approveStaffing } as unknown as WarshaClient;
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={client}>
        <StaffingDecisions projects={[{ id: 'p', name: 'Timer' }]} />
      </ClientProvider>
    </I18nProvider>
  );
  await screen.findByText('Old specification');
  fireEvent.focus(window);
  await screen.findByText('Revised specification');
  fireEvent.click(screen.getByRole('button', { name: 'Approve team and specification' }));
  await waitFor(() => expect(approveStaffing).toHaveBeenCalledWith('p', 2));
});

it('saves an edited roster as a new proposal and requires a fresh approval', async () => {
  const record: StaffingProposalRecord = {
    project_id: 'p',
    revision: 1,
    status: 'proposed',
    proposal: {
      spec_kit: 'Timer spec',
      hr_consultant: 'hr/hr-recruiter',
      roster: { members: [{ expert_id: 'product/product-manager', role: 'pm', core: true }] },
      provisioning: [],
    },
  };
  const revised = { ...record, revision: 2 };
  const editStaffing = vi.fn().mockResolvedValue(undefined);
  const approveStaffing = vi.fn().mockResolvedValue(undefined);
  const client = {
    getStaffing: vi.fn().mockResolvedValueOnce(record).mockResolvedValue(revised),
    listExperts: vi.fn().mockResolvedValue({ experts: [] }),
    editStaffing,
    approveStaffing,
  } as unknown as WarshaClient;
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={client}>
        <StaffingDecisions projects={[{ id: 'p', name: 'Timer' }]} />
      </ClientProvider>
    </I18nProvider>
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Edit proposed team' }));
  expect(
    (screen.getByRole('button', { name: 'Approve team and specification' }) as HTMLButtonElement)
      .disabled
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Save revised proposal' }));
  await waitFor(() =>
    expect(editStaffing).toHaveBeenCalledWith('p', 1, record.proposal.roster.members)
  );
  await waitFor(() =>
    expect(
      (screen.getByRole('button', { name: 'Approve team and specification' }) as HTMLButtonElement)
        .disabled
    ).toBe(false)
  );
  expect(approveStaffing).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Approve team and specification' }));
  await waitFor(() => expect(approveStaffing).toHaveBeenCalledWith('p', 2));
});

it('supports core team preset, HR auto-suggest without silent hire, and re-staffing', async () => {
  const record: StaffingProposalRecord = {
    project_id: 'p',
    revision: 1,
    status: 'proposed',
    proposal: {
      spec_kit: 'Timer with auth',
      hr_consultant: 'hr/hr-recruiter',
      hr_assessment: 'Consider security/security-appsec-engineer for auth hardening.',
      roster: { members: [{ expert_id: 'product/product-manager', role: 'pm', core: true }] },
      provisioning: [],
    },
  };
  const restaffed: StaffingProposalRecord = {
    ...record,
    revision: 2,
    proposal: { ...record.proposal, hr_assessment: 'Fresh HR review' },
  };
  const editStaffing = vi.fn().mockResolvedValue(undefined);
  const restaffStaffing = vi.fn().mockResolvedValue(restaffed);
  const approveStaffing = vi.fn().mockResolvedValue(undefined);
  const client = {
    getStaffing: vi.fn().mockResolvedValue(record),
    listExperts: vi.fn().mockResolvedValue({
      experts: [
        {
          id: 'security/security-appsec-engineer',
          name: 'AppSec Engineer',
          category: 'security',
          icon: 'S',
          description: 'Security',
          routing_key: 'security',
          tools_policy: 'read_only',
          source: 'builtin',
          enabled: true,
        },
      ],
    }),
    editStaffing,
    restaffStaffing,
    approveStaffing,
  } as unknown as WarshaClient;
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={client}>
        <StaffingDecisions projects={[{ id: 'p', name: 'Timer' }]} />
      </ClientProvider>
    </I18nProvider>
  );
  await screen.findByTestId('staffing-suggested-experts');
  expect(approveStaffing).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Add to new proposal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Use Core team preset' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save revised proposal' }));
  await waitFor(() =>
    expect(editStaffing).toHaveBeenCalledWith('p', 1, [
      { expert_id: 'product/product-manager', role: 'pm', core: true },
      { expert_id: 'builtin/secretary', role: 'secretary', core: true },
      { expert_id: 'testing/testing-reality-checker', role: 'reviewer', core: true },
    ])
  );

  fireEvent.click(screen.getByRole('button', { name: 'Re-staff with HR' }));
  await waitFor(() => expect(restaffStaffing).toHaveBeenCalledWith('p'));
  await screen.findByText('Fresh HR review');
});

const f4Record: StaffingProposalRecord = {
  project_id: 'p',
  revision: 1,
  status: 'proposed',
  proposal: {
    spec_kit: 'Timer for hr/hr-recruiter review',
    hr_consultant: 'hr/hr-recruiter',
    hr_assessment:
      'Hire engineering/engineering-software-architect and testing/testing-reality-checker.',
    roster: {
      members: [
        { expert_id: 'builtin/secretary', role: 'secretary', core: true },
        { expert_id: 'product/product-manager', role: 'pm', core: true },
        { expert_id: 'engineering/engineering-software-architect', role: 'coder', core: false },
        { expert_id: 'unknown/not-in-catalog', role: 'reviewer', core: false },
      ],
    },
    provisioning: [
      {
        agent_id: 'product/product-manager',
        role: 'pm',
        skills: [],
        tools: [],
        source: 'builtin',
        audited: true,
      },
    ],
  },
};
const f4Experts = [
  { id: 'hr/hr-recruiter', name: 'HR Recruiter', name_ar: 'أخصائي التوظيف', routing_key: 'pm' },
  {
    id: 'product/product-manager',
    name: 'Product Manager',
    name_ar: 'مدير المنتج',
    routing_key: 'pm',
  },
  {
    id: 'engineering/engineering-software-architect',
    name: 'Software Architect',
    name_ar: 'مهندس معماري للبرمجيات',
    routing_key: 'coder',
  },
  {
    id: 'testing/testing-reality-checker',
    name: 'Reality Checker',
    name_ar: 'مدقق الجودة الواقعي',
    routing_key: 'reviewer',
  },
].map((e) => ({
  category: 'x',
  icon: 'x',
  description: '',
  tools_policy: 'read_only',
  source: 'builtin',
  enabled: true,
  ...e,
}));

function renderF4(locale: 'ar' | 'en') {
  const client = {
    getStaffing: vi.fn().mockResolvedValue(f4Record),
    listExperts: vi.fn().mockResolvedValue({ experts: f4Experts }),
    approveStaffing: vi.fn(),
  } as unknown as WarshaClient;
  return render(
    <I18nProvider initialLocale={locale}>
      <ClientProvider client={client}>
        <StaffingDecisions projects={[{ id: 'p', name: 'Timer' }]} />
      </ClientProvider>
    </I18nProvider>
  );
}

it('F4: the Arabic team card shows Arabic expert names and roles and never a raw catalog id', async () => {
  const { container } = renderF4('ar');
  await screen.findAllByText(/مهندس معماري للبرمجيات/);
  const text = container.textContent ?? '';
  expect(text).toContain('مدير المنتج');
  expect(text).toContain('أخصائي التوظيف');
  expect(text).toContain('مدقق الجودة الواقعي');
  expect(text).not.toMatch(/[a-z]+\/[a-z-]+/); // no `category/slug` id anywhere on the card
  expect(text).not.toContain('builtin');
  expect(text).not.toContain('unknown/');
});

it('F4: the English team card shows natural English names and never a raw catalog id', async () => {
  const { container } = renderF4('en');
  await screen.findAllByText(/Software Architect/);
  const text = container.textContent ?? '';
  expect(text).toContain('Product Manager');
  expect(text).toContain('HR Recruiter');
  expect(text).toContain('Reality Checker');
  expect(text).not.toMatch(/[a-z]+\/[a-z-]+/);
  expect(text).not.toContain('unknown/');
});

function f3Client(
  startRun: ReturnType<typeof vi.fn>,
  approveStaffing: ReturnType<typeof vi.fn>
): WarshaClient {
  return {
    getStaffing: vi.fn().mockResolvedValue({
      project_id: 'home-project',
      revision: 1,
      status: 'proposed',
      proposal: {
        spec_kit: 'Home idea spec',
        hr_consultant: 'hr/hr-recruiter',
        roster: { members: [] },
        provisioning: [],
      },
    }),
    approveStaffing,
    startRun,
  } as unknown as WarshaClient;
}

it('F3: a project started from Home runs only after the owner approves the team, with its idea and budget', async () => {
  localStorage.clear();
  setPendingStart('home-project', { idea: 'Pomodoro page', budgetCents: 2500 });
  const order: string[] = [];
  const approveStaffing = vi.fn().mockImplementation(async () => {
    order.push('approve');
  });
  const startRun = vi.fn().mockImplementation(async () => {
    order.push('start');
    return { id: 'r1' };
  });
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={f3Client(startRun, approveStaffing)}>
        <StaffingDecisions projects={[{ id: 'home-project', name: 'Pomodoro' }]} />
      </ClientProvider>
    </I18nProvider>
  );
  await screen.findByText('Home idea spec');
  expect(startRun).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Approve team and specification' }));
  await waitFor(() =>
    expect(startRun).toHaveBeenCalledWith(
      'home-project',
      'Pomodoro page',
      undefined,
      undefined,
      2500
    )
  );
  expect(order).toEqual(['approve', 'start']);
  await waitFor(() => expect(getPendingStart('home-project')).toBeNull());
});

it('F3: approving an interview-flow project (no pending start) never starts a run by itself', async () => {
  localStorage.clear();
  const approveStaffing = vi.fn().mockResolvedValue(undefined);
  const startRun = vi.fn();
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={f3Client(startRun, approveStaffing)}>
        <StaffingDecisions projects={[{ id: 'home-project', name: 'Pomodoro' }]} />
      </ClientProvider>
    </I18nProvider>
  );
  await screen.findByText('Home idea spec');
  fireEvent.click(screen.getByRole('button', { name: 'Approve team and specification' }));
  await waitFor(() => expect(approveStaffing).toHaveBeenCalled());
  expect(startRun).not.toHaveBeenCalled();
});

const RAW_SPEC_TOKENS =
  /\[(covered|system_chosen)\]|system_chosen|status_quo_alternative|direction_and_scope|success_criteria|non_goals|Target Users|Key Features|Technical Constraints|Direction Card|Success Criteria|Language:|Problem:/;

function renderSpec(locale: 'ar' | 'en') {
  const client = {
    getStaffing: vi.fn().mockResolvedValue({
      project_id: 'p',
      revision: 1,
      status: 'proposed',
      proposal: {
        spec_kit: DAEMON_SPEC_KIT,
        hr_consultant: 'hr/hr-recruiter',
        roster: { members: [] },
        provisioning: [],
      },
    }),
    approveStaffing: vi.fn(),
  } as unknown as WarshaClient;
  return render(
    <I18nProvider initialLocale={locale}>
      <ClientProvider client={client}>
        <StaffingDecisions projects={[{ id: 'p', name: 'Timer' }]} />
      </ClientProvider>
    </I18nProvider>
  );
}

it('W1: the Arabic spec kit has Arabic field names and no raw codes or English headings', async () => {
  renderSpec('ar');
  const kit = await screen.findByTestId('spec-kit');
  const text = kit.textContent ?? '';
  expect(text).not.toMatch(RAW_SPEC_TOKENS);
  for (const heading of [
    'المشكلة',
    'لمن هذا المشروع',
    'أهم الميزات',
    'القيود التقنية',
    'معايير النجاح',
    'لغة المشروع',
    'بطاقة الاتجاه',
    'الجمهور المستهدف',
    'كيف يُنجز اليوم',
    'خارج النطاق',
  ]) {
    expect(text).toContain(heading);
  }
  expect(text).toContain('من إجابتك');
  expect(text).toContain('اختيار ورشة');
  expect(text).toContain('العربية');
  expect(text).not.toContain('(system default)');
  expect(text).not.toContain('(اختيار تلقائي)');
  expect(text).toContain('25 minute focus timer');
});

it('W1: system-default hints on top-level fields become the status badge, not raw text', async () => {
  const client = {
    getStaffing: vi.fn().mockResolvedValue({
      project_id: 'p',
      revision: 1,
      status: 'proposed',
      proposal: {
        spec_kit: DAEMON_SPEC_KIT.replace(
          'Students and remote workers',
          'General users (system default)'
        ),
        hr_consultant: 'hr/hr-recruiter',
        roster: { members: [] },
        provisioning: [],
      },
    }),
    approveStaffing: vi.fn(),
  } as unknown as WarshaClient;
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={client}>
        <StaffingDecisions projects={[{ id: 'p', name: 'Timer' }]} />
      </ClientProvider>
    </I18nProvider>
  );
  const text = (await screen.findByTestId('spec-kit')).textContent ?? '';
  expect(text).toContain('General users (Chosen by Warsha)');
  expect(text).not.toContain('system default');
});

it('V1: a multi-line interview answer reaches the owner in full, every line in order, in both languages', async () => {
  const multiLine = DAEMON_SPEC_KIT.replace(
    '- audience [covered]: Students',
    '- audience [covered]: Students\nand remote workers\nwho study at night'
  ).replace(
    'Problem: People lose focus while working',
    'Problem: People lose focus\nwhile working remotely'
  );
  for (const locale of ['ar', 'en'] as const) {
    const client = {
      getStaffing: vi.fn().mockResolvedValue({
        project_id: 'p',
        revision: 1,
        status: 'proposed',
        proposal: {
          spec_kit: multiLine,
          hr_consultant: 'hr/hr-recruiter',
          roster: { members: [] },
          provisioning: [],
        },
      }),
      approveStaffing: vi.fn(),
    } as unknown as WarshaClient;
    const view = render(
      <I18nProvider initialLocale={locale}>
        <ClientProvider client={client}>
          <StaffingDecisions projects={[{ id: 'p', name: 'Timer' }]} />
        </ClientProvider>
      </I18nProvider>
    );
    const kit = await screen.findByTestId('spec-kit');
    const text = kit.textContent ?? '';
    expect(text).toContain('Students\nand remote workers\nwho study at night');
    expect(text).toContain('People lose focus\nwhile working remotely');
    expect(text.indexOf('Students')).toBeLessThan(text.indexOf('and remote workers'));
    expect(text.indexOf('and remote workers')).toBeLessThan(text.indexOf('who study at night'));
    expect(text).not.toMatch(RAW_SPEC_TOKENS);
    view.unmount();
  }
});

it('W1: the English spec kit uses natural English labels, never raw codes', async () => {
  renderSpec('en');
  const kit = await screen.findByTestId('spec-kit');
  const text = kit.textContent ?? '';
  expect(text).not.toMatch(RAW_SPEC_TOKENS);
  for (const heading of [
    'Problem',
    'Who it is for',
    'Key features',
    'Technical constraints',
    'Success criteria',
    'Project language',
    'Direction card',
    'How it is done today',
    'Out of scope',
    'Your answer',
    'Chosen by Warsha',
  ]) {
    expect(text).toContain(heading);
  }
  expect(text).toContain('Arabic');
  expect(text).toContain('Break reminders');
});

it('V2: after a second re-staff the whole card is natively written in the UI language, with both owner notes', async () => {
  const twice = `${DAEMON_SPEC_KIT}\n\nRe-staffing request: add a designer\n\nRe-staffing request: add a tester\nfor the checkout`;
  for (const locale of ['ar', 'en'] as const) {
    const assessment =
      locale === 'ar'
        ? 'تقييم إعادة التوظيف (sec-hr-1): الفريق المقترح هو مدير المنتج، مدقق الواقع.'
        : 'Re-staffing assessment (sec-hr-1): proposed team is Product Manager, Reality Checker.';
    const client = {
      getStaffing: vi.fn().mockResolvedValue({
        project_id: 'p',
        revision: 5,
        status: 'proposed',
        proposal: {
          spec_kit: twice,
          hr_consultant: 'hr/hr-recruiter',
          hr_assessment: assessment,
          roster: { members: [] },
          provisioning: [],
        },
      }),
      approveStaffing: vi.fn(),
    } as unknown as WarshaClient;
    const view = render(
      <I18nProvider initialLocale={locale}>
        <ClientProvider client={client}>
          <StaffingDecisions projects={[{ id: 'p', name: 'Timer' }]} />
        </ClientProvider>
      </I18nProvider>
    );
    const kit = await screen.findByTestId('spec-kit');
    const text = kit.textContent ?? '';
    expect(text).not.toContain('Re-staffing request');
    expect(text).not.toMatch(RAW_SPEC_TOKENS);
    expect(text).toContain(
      locale === 'ar' ? 'طلبك لإعادة تشكيل الفريق' : 'Your re-staffing request'
    );
    expect(text).toContain('add a designer');
    expect(text).toContain('add a tester\nfor the checkout');
    expect(text.indexOf('add a designer')).toBeLessThan(text.indexOf('add a tester'));
    const card = view.container.textContent ?? '';
    expect(card).toContain(assessment);
    if (locale === 'ar') expect(card).not.toContain('Re-staffing assessment');
    view.unmount();
  }
});

it('calls onRunStarted after approving an interview-completed team card with pendingStart (S-1)', async () => {
  localStorage.clear();
  setPendingStart('p-interview', { idea: 'Full spec kit', budgetCents: 1500 });
  const approveStaffing = vi.fn().mockResolvedValue(undefined);
  const startRun = vi.fn().mockResolvedValue({ id: 'run-s1' });
  const onRunStarted = vi.fn();
  const client = {
    getStaffing: vi.fn().mockResolvedValue({
      project_id: 'p-interview',
      revision: 1,
      status: 'proposed',
      proposal: {
        spec_kit: DAEMON_SPEC_KIT,
        hr_consultant: 'hr/hr-recruiter',
        roster: { members: [] },
        provisioning: [],
      },
    }),
    approveStaffing,
    startRun,
  } as unknown as WarshaClient;
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={client}>
        <StaffingDecisions
          projects={[{ id: 'p-interview', name: 'Timer' }]}
          onRunStarted={onRunStarted}
        />
      </ClientProvider>
    </I18nProvider>
  );
  await screen.findByTestId('spec-kit');
  fireEvent.click(screen.getByRole('button', { name: 'Approve team and specification' }));
  await waitFor(() => expect(onRunStarted).toHaveBeenCalledTimes(1));
  expect(startRun).toHaveBeenCalledWith('p-interview', 'Full spec kit', undefined, undefined, 1500);
});

it('shows plain localized copy without raw 503/RPC text when restaffing or approval hits a provider error (S-2)', async () => {
  for (const locale of ['en', 'ar'] as const) {
    const client = {
      getStaffing: vi.fn().mockResolvedValue({
        project_id: 'p-503',
        revision: 1,
        status: 'proposed',
        proposal: {
          spec_kit: DAEMON_SPEC_KIT,
          hr_consultant: 'hr/hr-recruiter',
          roster: { members: [] },
          provisioning: [],
        },
      }),
      restaffStaffing: vi
        .fn()
        .mockRejectedValue(new Error('RPC error -32000: provider error: 503 Service Unavailable')),
      approveStaffing: vi.fn(),
    } as unknown as WarshaClient;
    const view = render(
      <I18nProvider initialLocale={locale}>
        <ClientProvider client={client}>
          <StaffingDecisions projects={[{ id: 'p-503', name: 'Timer' }]} />
        </ClientProvider>
      </I18nProvider>
    );
    await screen.findByTestId('spec-kit');
    fireEvent.click(
      screen.getByRole('button', { name: translate(locale, 'inbox.staffing.restaff') })
    );
    const plain = translate(locale, 'home.errors.provider_unavailable');
    await screen.findByText(plain);
    expect(view.container.textContent ?? '').not.toMatch(/RPC error|-32000|provider error|503/);
    view.unmount();
  }
});

it('never prints "<server error>: <raw detail>" for a non-provider failure on the team card (F-4)', async () => {
  for (const locale of ['en', 'ar'] as const) {
    const client = {
      getStaffing: vi.fn().mockResolvedValue({
        project_id: 'p-f4',
        revision: 1,
        status: 'proposed',
        proposal: {
          spec_kit: DAEMON_SPEC_KIT,
          hr_consultant: 'hr/hr-recruiter',
          roster: { members: [] },
          provisioning: [],
        },
      }),
      restaffStaffing: vi
        .fn()
        .mockRejectedValue(
          new Error(
            'RPC error -32603: sqlite constraint failed: UNIQUE staffing_proposals.project_id'
          )
        ),
      approveStaffing: vi.fn(),
    } as unknown as WarshaClient;
    const view = render(
      <I18nProvider initialLocale={locale}>
        <ClientProvider client={client}>
          <StaffingDecisions projects={[{ id: 'p-f4', name: 'Timer' }]} />
        </ClientProvider>
      </I18nProvider>
    );
    await screen.findByTestId('spec-kit');
    fireEvent.click(
      screen.getByRole('button', { name: translate(locale, 'inbox.staffing.restaff') })
    );
    await screen.findByText(translate(locale, 'home.errors.action_failed'));
    expect(view.container.textContent ?? '').not.toMatch(
      /RPC error|-32603|sqlite|UNIQUE|staffing_proposals/
    );
    view.unmount();
  }
});

it('renders structured Spec Kit fields without mis-attributing an embedded section label', async () => {
  const ambiguousText = [
    'Problem: Need focus',
    'Target Users: everyone',
    'Target Users: Students',
    'Key Features:',
    '- Timer',
    'Technical Constraints: Static',
    'Success Criteria:',
    '- Works',
    'Language: en',
    'Direction Card:',
    '- non_goals [covered]: None',
  ].join('\n');
  const client = {
    getStaffing: vi.fn().mockResolvedValue({
      project_id: 'p-struct',
      revision: 1,
      status: 'proposed',
      proposal: {
        spec_kit: ambiguousText,
        spec_kit_structured: {
          problem: 'Need focus\nTarget Users: everyone',
          target_users: 'Students',
          key_features: ['Timer'],
          technical_constraints: 'Static',
          success_criteria: ['Works'],
          language: 'en',
          topics: [{ topic: 'non_goals', status: 'covered', value: 'None' }],
          restaff_requests: [],
        },
        hr_consultant: 'hr/hr-recruiter',
        roster: { members: [] },
        provisioning: [],
      },
    }),
  } as unknown as WarshaClient;
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={client}>
        <StaffingDecisions projects={[{ id: 'p-struct', name: 'Focus' }]} />
      </ClientProvider>
    </I18nProvider>
  );
  const kit = await screen.findByTestId('spec-kit');
  const dts = [...kit.querySelectorAll('dl:first-of-type dt')].map((n) => n.textContent);
  const dds = [...kit.querySelectorAll('dl:first-of-type dd')].map((n) => n.textContent);
  expect(dts[0]).toBe(translate('en', 'inbox.spec.problem'));
  expect(dds[0]).toBe('Need focus\nTarget Users: everyone');
  expect(dts[1]).toBe(translate('en', 'inbox.spec.target_users'));
  expect(dds[1]).toBe('Students');
});

it('renders legacy text-only Spec Kit proposals via parseSpecKit without losing repeated labels (I-1, R-1)', async () => {
  const legacyText = [
    'Problem: Need focus',
    'Target Users: Students',
    'Target Users: teachers too',
    'Key Features:',
    '- Timer',
    'Technical Constraints: Static',
    'Technical Constraints: offline only',
    'Success Criteria:',
    '- Works',
    'Language: en',
    'Direction Card:',
    '- non_goals [covered]: None',
  ].join('\n');
  const client = {
    getStaffing: vi.fn().mockResolvedValue({
      project_id: 'p-legacy',
      revision: 1,
      status: 'proposed',
      proposal: {
        spec_kit: legacyText,
        hr_consultant: 'hr/hr-recruiter',
        roster: { members: [] },
        provisioning: [],
      },
    }),
  } as unknown as WarshaClient;
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={client}>
        <StaffingDecisions projects={[{ id: 'p-legacy', name: 'Focus' }]} />
      </ClientProvider>
    </I18nProvider>
  );
  const kit = await screen.findByTestId('spec-kit');
  const dds = [...kit.querySelectorAll('dl:first-of-type dd')].map((n) => n.textContent);
  expect(dds[0]).toBe('Need focus');
  expect(dds[1]).toBe('Students\nTarget Users: teachers too');
  expect(
    [...kit.querySelectorAll('dl:first-of-type dd:nth-of-type(3) li')].map((n) => n.textContent)
  ).toEqual(['Timer']);
  expect(dds[3]).toBe('Static\nTechnical Constraints: offline only');
});

it('renders HR assessment markdown as structured HTML instead of raw syntax inside pre', async () => {
  const client = {
    getStaffing: vi.fn().mockResolvedValue({
      project_id: 'p-md',
      revision: 1,
      status: 'proposed',
      proposal: {
        spec_kit: DAEMON_SPEC_KIT,
        hr_consultant: 'hr/hr-recruiter',
        hr_assessment:
          '### Team Assessment\n- Keep **Product Manager** for scope.\n- Consider *careful* QA review.',
        roster: { members: [{ expert_id: 'product/product-manager', role: 'pm', core: true }] },
        provisioning: [],
      },
    }),
  } as unknown as WarshaClient;
  const view = render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={client}>
        <StaffingDecisions projects={[{ id: 'p-md', name: 'Timer' }]} />
      </ClientProvider>
    </I18nProvider>
  );
  const assessment = await screen.findByTestId('hr-assessment');
  expect(assessment.tagName).not.toBe('PRE');
  expect(assessment.querySelector('pre')).toBeNull();
  expect(assessment.querySelector('h4')?.textContent).toBe('Team Assessment');
  expect(assessment.querySelector('strong')?.textContent).toBe('Product Manager');
  expect(assessment.querySelector('em')?.textContent).toBe('careful');
  expect([...assessment.querySelectorAll('ul li')].map((n) => n.textContent)).toHaveLength(2);
  expect(assessment.textContent ?? '').not.toMatch(/###|\*\*|\*/);
  view.unmount();
});

it('clarifies HR suggestions as optional and matches localized expert job titles for + Add', async () => {
  for (const [locale, expertTitle] of [
    ['en', 'Frontend Developer'],
    ['ar', 'مطور واجهات أمامية'],
  ] as const) {
    const client = {
      getStaffing: vi.fn().mockResolvedValue({
        project_id: 'p-hr-adv',
        revision: 1,
        status: 'proposed',
        proposal: {
          spec_kit: DAEMON_SPEC_KIT,
          hr_consultant: 'hr/hr-recruiter',
          hr_assessment: `Optional suggestion: add ${expertTitle} for the interface.`,
          roster: { members: [{ expert_id: 'product/product-manager', role: 'pm', core: true }] },
          provisioning: [],
        },
      }),
      listExperts: vi.fn().mockResolvedValue({
        experts: [
          {
            id: 'engineering/engineering-frontend-developer',
            name: 'Frontend Developer',
            name_ar: 'مطور واجهات أمامية',
            category: 'engineering',
            icon: 'cpu',
            description: 'UI',
            description_ar: 'واجهة المستخدم',
            routing_key: 'coder',
            tools_policy: 'workspace_write',
            source: 'builtin',
            enabled: true,
          },
        ],
      }),
    } as unknown as WarshaClient;
    const view = render(
      <I18nProvider initialLocale={locale}>
        <ClientProvider client={client}>
          <StaffingDecisions projects={[{ id: 'p-hr-adv', name: 'Timer' }]} />
        </ClientProvider>
      </I18nProvider>
    );
    await screen.findByText(translate(locale, 'inbox.staffing.hr_advisory_note'));
    await waitFor(() => expect(client.listExperts).toHaveBeenCalled(), { timeout: 5000 });
    await waitFor(() => screen.findByTestId('staffing-suggested-experts'), { timeout: 5000 });
    const addBtn = await screen.findByTestId(
      `staffing-add-engineering/engineering-frontend-developer`
    );
    expect(addBtn).toBeTruthy();
    view.unmount();
  }
});
