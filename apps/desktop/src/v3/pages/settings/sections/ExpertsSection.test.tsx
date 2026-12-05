import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ExpertCatalog, WarshaClient } from '@warsha/client';
import { I18nProvider } from '@warsha/i18n/v3';
import React from 'react';
import { expect, it, vi } from 'vitest';

import { ClientProvider } from '../../../app/ClientContext';

import { ExpertsSection } from './ExpertsSection';

it('filters experts, persists activation and duplicates the actual persona into a custom definition', async () => {
  const catalog: ExpertCatalog = {
    experts: [
      { id: 'hr/hr-recruiter', name: 'Recruiter', category: 'hr', icon: '🎯', description: 'Staff the smallest team', routing_key: 'pm', tools_policy: 'read_only', source: 'builtin', enabled: false },
      { id: 'security/security', name: 'Security', category: 'security', icon: '🔒', description: 'Review security', routing_key: 'security', tools_policy: 'read_only', source: 'builtin', enabled: false },
    ], teams: [], categories: ['hr', 'security'], categories_ar: { hr: 'الموارد البشرية', security: 'الأمان' },
  };
  const toggleExpert = vi.fn(async (id: string, enabled: boolean) => {
    const expert = catalog.experts.find((e) => e.id === id);
    if (expert) expert.enabled = enabled;
  });
  const saveExpert = vi.fn().mockResolvedValue(undefined);
  const client = { listExperts: vi.fn(async () => structuredClone(catalog)), toggleExpert, expertPersona: vi.fn().mockResolvedValue('Recruit responsibly.'), saveExpert } as unknown as WarshaClient;
  render(<I18nProvider initialLocale="en"><ClientProvider client={client}><ExpertsSection /></ClientProvider></I18nProvider>);
  await screen.findByText('Recruiter');
  fireEvent.change(screen.getByLabelText('Search experts'), { target: { value: 'recruiter' } });
  expect(screen.queryByText('Security')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(() => expect(toggleExpert).toHaveBeenCalledWith('hr/hr-recruiter', true));
  await waitFor(() => expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true));
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  await screen.findByRole('dialog');
  expect((screen.getByLabelText('Persona prompt') as HTMLTextAreaElement).value).toBe('Recruit responsibly.');
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'My recruiter' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saveExpert).toHaveBeenCalledWith(expect.objectContaining({ name: 'My recruiter', source: 'custom', persona: 'Recruit responsibly.', id: expect.stringMatching(/^custom\//) })));
});

it('persists a team toggle without silently enabling its experts', async () => {
  const team = { id: 'team-product', name: 'Product team', name_ar: 'فريق المنتج', description: 'Plan products', description_ar: 'تخطيط المنتجات', lead: 'a', members: ['a', 'b'], enabled: false };
  const saveExpertTeam = vi.fn(async (_definition: unknown, enabled: boolean) => { team.enabled = enabled; });
  const toggleExpert = vi.fn();
  const client = { listExperts: vi.fn(async () => ({ experts: [], teams: [structuredClone(team)], categories: [], categories_ar: {} })), saveExpertTeam, toggleExpert } as unknown as WarshaClient;
  render(<I18nProvider initialLocale="en"><ClientProvider client={client}><ExpertsSection /></ClientProvider></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: /Expert teams/ }));
  await screen.findByText('Product team');
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(() => expect(saveExpertTeam).toHaveBeenCalledWith(expect.objectContaining({ id: 'team-product' }), true));
  await waitFor(() => expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true));
  expect(toggleExpert).not.toHaveBeenCalled();
});

it('edits a duplicated team and requires two members and a member lead', async () => {
  const experts = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase(), category: 'engineering', icon: '', description: id, routing_key: 'coder' as const, tools_policy: 'read_only' as const, source: 'builtin' as const, enabled: false }));
  const team = { id: 'team-product', name: 'Product team', name_ar: 'فريق المنتج', description: 'Plan products', description_ar: 'تخطيط المنتجات', lead: 'a', members: ['a', 'b'], source: 'builtin' as const };
  const saveExpertTeam = vi.fn().mockResolvedValue(undefined);
  const client = { listExperts: vi.fn().mockResolvedValue({ experts, teams: [team], categories: [], categories_ar: {} }), saveExpertTeam } as unknown as WarshaClient;
  render(<I18nProvider initialLocale="en"><ClientProvider client={client}><ExpertsSection /></ClientProvider></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: /Expert teams/ }));
  await screen.findByText('Product team');
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  await screen.findByRole('dialog');
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'My delivery team' } });
  fireEvent.click(screen.getByLabelText('A'));
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('C'));
  fireEvent.change(screen.getByLabelText('Team lead'), { target: { value: 'c' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saveExpertTeam).toHaveBeenCalledWith(expect.objectContaining({ id: expect.stringMatching(/^custom\//), name: 'My delivery team', members: ['b', 'c'], lead: 'c' }), false));
});
