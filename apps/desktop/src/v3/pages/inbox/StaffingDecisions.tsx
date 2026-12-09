import type { ExpertDefinition, ProjectId, StaffingProposalRecord } from '@warsha/client';
import { useLocale, useT } from '@warsha/i18n/v3';
import { Banner, Button } from '@warsha/ui/v3';
import React, { useEffect, useMemo, useState } from 'react';

import { useClient } from '../../app/ClientContext';
import { MarkdownText } from '../../components/MarkdownText';
import { expertLabel, humanizeExpertIds, indexExperts } from '../../copy/experts';
import { roleLabel } from '../../copy/roles';
import { clearPendingStart, getPendingStart } from '../../data/pendingStart';
import { plainRpcErrorMessage, type Translate } from '../../data/rpcErrors';

import { SpecKitView } from './SpecKitView';

function formatStaffingError(cause: unknown, t: Translate): string {
  return plainRpcErrorMessage(cause, t);
}

const CORE_TEAM_PRESET: StaffingProposalRecord['proposal']['roster']['members'] = [
  { expert_id: 'product/product-manager', role: 'pm', core: true },
  { expert_id: 'builtin/secretary', role: 'secretary', core: true },
  { expert_id: 'testing/testing-reality-checker', role: 'reviewer', core: true },
];

export function StaffingDecisions({ projects, onPendingChange, onRunStarted }: { projects: { id: string; name: string }[]; onPendingChange?: (count: number) => void; onRunStarted?: () => void }): React.ReactElement {
  const client = useClient();
  const t = useT();
  const { locale } = useLocale();
  const [records, setRecords] = useState<StaffingProposalRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [members, setMembers] = useState<StaffingProposalRecord['proposal']['roster']['members']>([]);
  const [experts, setExperts] = useState<ExpertDefinition[]>([]);
  const [candidate, setCandidate] = useState('');
  const index = useMemo(() => indexExperts(experts), [experts]);
  const nameOf = (id: string, role: string | null): string => expertLabel(id, role, index, locale, t);
  useEffect(() => { onPendingChange?.(records.length); }, [records.length, onPendingChange]);
  useEffect(() => {
    if (!client || typeof client.listExperts !== 'function') return;
    let active = true;
    void client.listExperts().then((catalog) => { if (active) setExperts(catalog.experts); }).catch(() => { /* Optional catalog hint. */ });
    return () => { active = false; };
  }, [client]);
  const signature = projects.map((p) => p.id).sort().join(',');
  useEffect(() => {
    let active = true;
    let pending = false;
    const refresh = (): void => {
      if (!client || pending) return;
      pending = true;
      void Promise.all(signature.split(',').filter(Boolean).map((id) => client.getStaffing(id)))
        .then((values) => { if (active) { setRecords(values.filter((v): v is StaffingProposalRecord => v !== null && v.status === 'proposed')); setError(null); } })
        .catch((cause: unknown) => { if (active) setError(formatStaffingError(cause, t)); })
        .finally(() => { pending = false; });
    };
    refresh();
    const timer = setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [client, signature, t]);
  return <section className="v3-staffing-decisions" aria-label={t('inbox.staffing.title')}>
    {error && <Banner variant="danger">{error}</Banner>}
    {records.map((record) => {
      const hrText = record.proposal.hr_assessment ?? '';
      const hrLower = hrText.toLowerCase();
      const matchesSuggestedExpert = (expert: ExpertDefinition): boolean => {
        if (!hrText) return false;
        if (hrText.includes(expert.id)) return true;
        const localized = [expert.name, expert.name_ar].filter(
          (candidateName): candidateName is string =>
            Boolean(candidateName && candidateName.trim().length >= 4)
        );
        return localized.some((candidateName) =>
          hrLower.includes(candidateName.trim().toLowerCase())
        );
      };
      const suggested = experts.filter(
        (expert) =>
          matchesSuggestedExpert(expert) &&
          !record.proposal.roster.members.some((m) => m.expert_id === expert.id)
      );
      return <article key={record.project_id}>
      <h2>{t('inbox.staffing.title')} · {projects.find((p) => p.id === record.project_id)?.name}</h2>
      <p>{t('inbox.staffing.before_work')}</p>
      <h3>{t('inbox.staffing.spec')}</h3><SpecKitView text={record.proposal.spec_kit} structured={record.proposal.spec_kit_structured} index={index} />
      {record.proposal.hr_assessment && <>
        <h3>{t('inbox.staffing.hr_assessment')}</h3>
        <p><bdi>{nameOf(record.proposal.hr_consultant, 'pm')}</bdi></p>
        <MarkdownText className="v3-hr-assessment" data-testid="hr-assessment" text={humanizeExpertIds(record.proposal.hr_assessment, index, locale, t)} />
        <p className="v3-hr-advisory-note" data-testid="staffing-hr-advisory-note">{t('inbox.staffing.hr_advisory_note')}</p>
      </>}
      {suggested.length > 0 && (
        <div data-testid="staffing-suggested-experts">
          <strong>{t('inbox.staffing.suggested_title')}</strong>
          {suggested.map((expert) => (
            <div key={expert.id} data-testid={`staffing-suggested-${expert.id}`}>
              <span><bdi>{nameOf(expert.id, expert.routing_key)}</bdi></span>
              <Button
                disabled={busy !== null}
                data-testid={`staffing-add-${expert.id}`}
                onClick={() => {
                  setEditing(record.project_id);
                  setMembers([
                    ...record.proposal.roster.members,
                    { expert_id: expert.id, role: expert.routing_key, core: false },
                  ]);
                }}
              >
                {t('inbox.staffing.hire_suggested')}
              </Button>
            </div>
          ))}
        </div>
      )}
      <h3>{t('inbox.staffing.roster')}</h3>
      <ul>{record.proposal.roster.members.map((member) => <li key={member.expert_id}><bdi>{nameOf(member.expert_id, member.role)}</bdi> · {roleLabel(member.role, t)}</li>)}</ul>
      <details><summary>{t('inbox.staffing.provisioning')}</summary>
        {record.proposal.provisioning.map((entry) => <div key={entry.agent_id}><strong><bdi>{nameOf(entry.agent_id, entry.role)}</bdi></strong><p>{entry.skills.join(', ')} · {entry.tools.join(', ')}</p><p><bdi>{entry.source === 'builtin' ? t('inbox.staffing.source_builtin') : entry.source}</bdi></p></div>)}
      </details>
      <Button disabled={busy !== null} onClick={() => {
        if (!client) return;
        setEditing(record.project_id); setMembers(record.proposal.roster.members);
        if (typeof client.listExperts === 'function') {
          void client.listExperts().then((catalog) => setExperts(catalog.experts)).catch((cause: unknown) => setError(formatStaffingError(cause, t)));
        }
      }}>{t('inbox.staffing.edit')}</Button>
      {typeof client?.restaffStaffing === 'function' && (
        <Button disabled={busy !== null || editing === record.project_id} onClick={() => {
          if (!client) return;
          setBusy(record.project_id); setError(null);
          void client.restaffStaffing(record.project_id)
            .then((updated) => {
              if (updated && updated.status === 'proposed') {
                setRecords((current) => current.map((entry) => entry.project_id === updated.project_id ? updated : entry));
              }
            })
            .catch((cause: unknown) => setError(formatStaffingError(cause, t)))
            .finally(() => setBusy(null));
        }}>{t('inbox.staffing.restaff')}</Button>
      )}
      {editing === record.project_id && <div>
        <ul>{members.map((member) => <li key={member.expert_id}><bdi>{nameOf(member.expert_id, member.role)}</bdi> <Button onClick={() => setMembers((current) => current.filter((entry) => entry.expert_id !== member.expert_id))}>{t('inbox.staffing.remove')}</Button></li>)}</ul>
        <Button onClick={() => setMembers(CORE_TEAM_PRESET)}>{t('inbox.staffing.core_preset')}</Button>
        <select aria-label={t('inbox.staffing.add')} value={candidate} onChange={(event) => setCandidate(event.target.value)}>
          <option value="">{t('inbox.staffing.add')}</option>
          {experts.filter((expert) => !members.some((member) => member.expert_id === expert.id)).map((expert) => <option key={expert.id} value={expert.id}>{nameOf(expert.id, expert.routing_key)}</option>)}
        </select>
        <Button disabled={!candidate} onClick={() => { const expert = experts.find((entry) => entry.id === candidate); if (expert) setMembers((current) => [...current, { expert_id: expert.id, role: expert.routing_key, core: false }]); setCandidate(''); }}>{t('inbox.staffing.add')}</Button>
        <Button disabled={busy !== null || members.length === 0} onClick={() => {
          if (!client) return;
          setBusy(record.project_id); setError(null);
          void client.editStaffing(record.project_id, record.revision, members).then(() => client.getStaffing(record.project_id)).then((updated) => {
            if (updated) setRecords((current) => current.map((entry) => entry.project_id === updated.project_id ? updated : entry)); setEditing(null);
          }).catch((cause: unknown) => setError(formatStaffingError(cause, t))).finally(() => setBusy(null));
        }}>{t('inbox.staffing.save')}</Button>
      </div>}
      <Button disabled={busy !== null || editing === record.project_id} onClick={() => {
        if (!client) return;
        setBusy(record.project_id); setError(null);
        void client.approveStaffing(record.project_id, record.revision)
          .then(async () => {
            // The team is approved: the card is settled even if the start below fails.
            setRecords((current) => current.filter((v) => v.project_id !== record.project_id));
            // F3: a project started from Home/onboarding waits for this approval to run.
            const pending = getPendingStart(record.project_id);
            if (pending) {
              await client.startRun(record.project_id as ProjectId, pending.idea, undefined, undefined, pending.budgetCents);
              clearPendingStart(record.project_id);
              onRunStarted?.();
            }
          })
          .catch((cause: unknown) => setError(formatStaffingError(cause, t))).finally(() => setBusy(null));
      }}>{t('inbox.staffing.approve')}</Button>
    </article>;
    })}
  </section>;
}
