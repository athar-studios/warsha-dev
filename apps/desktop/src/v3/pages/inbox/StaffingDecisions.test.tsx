import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { StaffingProposalRecord, WarshaClient } from '@warsha/client';
import { I18nProvider } from '@warsha/i18n/v3';
import React from 'react';
import { expect, it, vi } from 'vitest';

import { ClientProvider } from '../../app/ClientContext';

import { StaffingDecisions } from './StaffingDecisions';

it('shows the specification and provisioning before approving the displayed revision', async () => {
  const approveStaffing = vi.fn().mockResolvedValue(undefined);
  const client = {
    getStaffing: vi.fn().mockResolvedValue({
      project_id: 'project-1', revision: 3, status: 'proposed',
      proposal: {
        spec_kit: 'Build an accessible timer', hr_consultant: 'hr/hr-recruiter', hr_assessment: 'A small delivery team is sufficient.',
        roster: { members: [{ expert_id: 'product/product-manager', role: 'pm', core: true }] },
        provisioning: [{ agent_id: 'product/product-manager', role: 'pm', skills: ['writing-plans'], tools: ['github-mcp'], source: 'github.com/obra/superpowers', audited: true }],
      },
    }), approveStaffing,
  } as unknown as WarshaClient;
  const onPendingChange = vi.fn();
  render(<I18nProvider initialLocale="en"><ClientProvider client={client}><StaffingDecisions projects={[{ id: 'project-1', name: 'Timer' }]} onPendingChange={onPendingChange} /></ClientProvider></I18nProvider>);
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
  const record = { project_id: 'p', revision: 1, status: 'proposed', proposal: {
    spec_kit: 'Old specification', hr_consultant: 'hr/hr-recruiter', roster: { members: [] }, provisioning: [],
  } };
  const getStaffing = vi.fn().mockResolvedValueOnce(record).mockResolvedValue({ ...record, revision: 2, proposal: { ...record.proposal, spec_kit: 'Revised specification' } });
  const approveStaffing = vi.fn().mockResolvedValue(undefined);
  const client = { getStaffing, approveStaffing } as unknown as WarshaClient;
  render(<I18nProvider initialLocale="en"><ClientProvider client={client}><StaffingDecisions projects={[{ id: 'p', name: 'Timer' }]} /></ClientProvider></I18nProvider>);
  await screen.findByText('Old specification');
  fireEvent.focus(window);
  await screen.findByText('Revised specification');
  fireEvent.click(screen.getByRole('button', { name: 'Approve team and specification' }));
  await waitFor(() => expect(approveStaffing).toHaveBeenCalledWith('p', 2));
});

it('saves an edited roster as a new proposal and requires a fresh approval', async () => {
  const record: StaffingProposalRecord = {
    project_id: 'p', revision: 1, status: 'proposed', proposal: {
      spec_kit: 'Timer spec', hr_consultant: 'hr/hr-recruiter',
      roster: { members: [{ expert_id: 'product/product-manager', role: 'pm', core: true }] }, provisioning: [],
    },
  };
  const revised = { ...record, revision: 2 };
  const editStaffing = vi.fn().mockResolvedValue(undefined);
  const approveStaffing = vi.fn().mockResolvedValue(undefined);
  const client = {
    getStaffing: vi.fn().mockResolvedValueOnce(record).mockResolvedValue(revised),
    listExperts: vi.fn().mockResolvedValue({ experts: [] }), editStaffing, approveStaffing,
  } as unknown as WarshaClient;
  render(<I18nProvider initialLocale="en"><ClientProvider client={client}><StaffingDecisions projects={[{ id: 'p', name: 'Timer' }]} /></ClientProvider></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit proposed team' }));
  expect((screen.getByRole('button', { name: 'Approve team and specification' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Save revised proposal' }));
  await waitFor(() => expect(editStaffing).toHaveBeenCalledWith('p', 1, record.proposal.roster.members));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Approve team and specification' }) as HTMLButtonElement).disabled).toBe(false));
  expect(approveStaffing).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Approve team and specification' }));
  await waitFor(() => expect(approveStaffing).toHaveBeenCalledWith('p', 2));
});

it('supports core team preset, HR auto-suggest without silent hire, and re-staffing', async () => {
  const record: StaffingProposalRecord = {
    project_id: 'p', revision: 1, status: 'proposed', proposal: {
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
      experts: [{
        id: 'security/security-appsec-engineer',
        name: 'AppSec Engineer',
        category: 'security',
        icon: 'S',
        description: 'Security',
        routing_key: 'security',
        tools_policy: 'read_only',
        source: 'builtin',
        enabled: true,
      }],
    }),
    editStaffing,
    restaffStaffing,
    approveStaffing,
  } as unknown as WarshaClient;
  render(<I18nProvider initialLocale="en"><ClientProvider client={client}><StaffingDecisions projects={[{ id: 'p', name: 'Timer' }]} /></ClientProvider></I18nProvider>);
  await screen.findByTestId('staffing-suggested-experts');
  expect(approveStaffing).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Add to new proposal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Use Core team preset' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save revised proposal' }));
  await waitFor(() => expect(editStaffing).toHaveBeenCalledWith('p', 1, [
    { expert_id: 'product/product-manager', role: 'pm', core: true },
    { expert_id: 'builtin/secretary', role: 'secretary', core: true },
    { expert_id: 'testing/testing-reality-checker', role: 'reviewer', core: true },
  ]));

  fireEvent.click(screen.getByRole('button', { name: 'Re-staff with HR' }));
  await waitFor(() => expect(restaffStaffing).toHaveBeenCalledWith('p'));
  await screen.findByText('Fresh HR review');
});
