import type { ExpertCatalog, ExpertDefinition, ExpertTeam } from '@warsha/client';
import { useLocale, useT } from '@warsha/i18n/v3';
import { Banner, Button, Sheet, TextField } from '@warsha/ui/v3';
import React, { useEffect, useState } from 'react';

import { useClient } from '../../../app/ClientContext';
import './experts.css';

export function ExpertsSection(): React.ReactElement {
  const client = useClient();
  const t = useT();
  const { locale } = useLocale();
  const [catalog, setCatalog] = useState<ExpertCatalog | null>(null);
  const [query, setQuery] = useState('');
  const [source, setSource] = useState('all');
  const [category, setCategory] = useState('all');
  const [status, setStatus] = useState('all');
  const [teams, setTeams] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<ExpertDefinition | null>(null);
  const [persona, setPersona] = useState('');
  const [selectedTeam, setSelectedTeam] = useState<ExpertTeam | null>(null);
  const fail = (cause: unknown): void => setError(cause instanceof Error ? cause.message : String(cause));
  useEffect(() => {
    let active = true;
    if (client) void client.listExperts().then((value) => { if (active) setCatalog(value); }).catch((cause: unknown) => { if (active) fail(cause); });
    return () => { active = false; };
  }, [client]);
  const entries = (catalog?.experts ?? []).filter((e) =>
    (source === 'all' || e.source === source) && (category === 'all' || e.category === category) &&
    (status === 'all' || e.enabled === (status === 'enabled')) &&
    `${e.name} ${e.name_ar ?? ''} ${e.description} ${e.id}`.toLowerCase().includes(query.toLowerCase()));
  const name = (e: ExpertDefinition): string => locale === 'ar' ? e.name_ar || e.name : e.name;
  const update = async (experts: ExpertDefinition[], enabled: boolean): Promise<void> => {
    if (!client || !catalog) return;
    setBusy(true); setError(null);
    try {
      await Promise.all(experts.map((e) => client.toggleExpert(e.id, enabled)));
      setCatalog(await client.listExperts());
    } catch (cause) {
      fail(cause);
      // Batch updates may partially succeed; reconcile without hiding the original error.
      try { setCatalog(await client.listExperts()); } catch { /* Keep the current list available. */ }
    }
    finally { setBusy(false); }
  };
  const saveTeam = async (team: ExpertTeam, enabled: boolean): Promise<void> => {
    if (!client) return;
    setBusy(true); setError(null);
    try { await client.saveExpertTeam(team, enabled); setCatalog(await client.listExperts()); }
    catch (cause) { fail(cause); } finally { setBusy(false); }
  };
  const open = async (expert: ExpertDefinition, duplicate: boolean): Promise<void> => {
    if (!client) return;
    try {
      const body = await client.expertPersona(expert.id);
      setPersona(body);
      setSelected(duplicate ? { ...expert, id: `custom/${crypto.randomUUID()}`, source: 'custom', enabled: false } : expert);
    } catch (cause) { fail(cause); }
  };
  return <section className="experts-section">
    <p>{t('settings.experts.subtitle')}</p>
    {error && <Banner variant="danger">{error}</Banner>}
    <div className="experts-toolbar">
      <Button aria-pressed={!teams} onClick={() => setTeams(false)}>{t('settings.experts.experts')} {catalog?.experts.length ?? 0} · {t('settings.experts.enabled')} {catalog?.experts.filter((e) => e.enabled).length ?? 0}</Button>
      <Button aria-pressed={teams} onClick={() => setTeams(true)}>{t('settings.experts.teams')} {catalog?.teams.length ?? 0} · {t('settings.experts.enabled')} {catalog?.teams.filter((team) => team.enabled).length ?? 0}</Button>
    </div>
    <div className="experts-toolbar">
      <select aria-label={t('settings.experts.source')} value={source} onChange={(e) => setSource(e.currentTarget.value)}>
        {['all', 'builtin', 'custom', 'imported'].map((v) => <option key={v} value={v}>{t(`settings.experts.source.${v}`)}</option>)}
      </select>
      <select aria-label={t('settings.experts.category')} value={category} onChange={(e) => setCategory(e.currentTarget.value)}>
        <option value="all">{t('settings.experts.categories')}</option>
        {catalog?.categories.map((v) => <option key={v} value={v}>{locale === 'ar' ? catalog.categories_ar[v] : v}</option>)}
      </select>
      <select aria-label={t('settings.experts.status')} value={status} onChange={(e) => setStatus(e.currentTarget.value)}>
        {['all', 'enabled', 'disabled'].map((v) => <option key={v} value={v}>{t(`settings.experts.status.${v}`)}</option>)}
      </select>
      <TextField label={t('settings.experts.search')} value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
      {!teams && <><Button disabled={busy || !entries.length} onClick={() => void update(entries, true)}>{t('settings.experts.enable_filtered')}</Button>
      <Button disabled={busy || !entries.length} onClick={() => void update(entries, false)}>{t('settings.experts.disable_filtered')}</Button></>}
      <Button onClick={() => { setPersona(''); setSelected({ id: `custom/${crypto.randomUUID()}`, name: '', category: 'specialized', icon: '🧩', description: '', routing_key: 'pm', tools_policy: 'read_only', source: 'custom', enabled: false }); }}>{t('settings.experts.add')}</Button>
    </div>
    <div className="experts-grid">
      {teams ? catalog?.teams.filter((team) =>
        (source === 'all' || (team.source ?? 'builtin') === source) &&
        (status === 'all' || Boolean(team.enabled) === (status === 'enabled')) &&
        `${team.name} ${team.name_ar} ${team.description}`.toLowerCase().includes(query.toLowerCase())
      ).map((team) => <article key={team.id} className="expert-card">
        <h3>{locale === 'ar' ? team.name_ar : team.name}</h3>
        <label><input type="checkbox" checked={Boolean(team.enabled)} disabled={busy} onChange={(event) => void saveTeam(team, event.currentTarget.checked)} />{t('settings.experts.enabled')}</label>
        <Button disabled={busy} onClick={() => setSelectedTeam({ ...team, id: `custom/${crypto.randomUUID()}`, source: 'custom', enabled: false })}>{t('settings.experts.duplicate')}</Button>
        <Button disabled={busy} onClick={() => setSelectedTeam(team)}>{t('settings.experts.view')}</Button>
        <p>{locale === 'ar' ? team.description_ar : team.description}</p>
        <ul>{team.members.map((id) => <li key={id}>{catalog.experts.find((e) => e.id === id)?.name ?? id}</li>)}</ul>
      </article>) : entries.map((expert) => <article key={expert.id} className="expert-card">
        <h3><span aria-hidden="true">{expert.icon}</span> {name(expert)}</h3>
        <small>{locale === 'ar' ? catalog?.categories_ar[expert.category] : expert.category}</small>
        <label><input type="checkbox" checked={expert.enabled} disabled={busy} onChange={(e) => void update([expert], e.currentTarget.checked)} />{t('settings.experts.enabled')}</label>
        <p>{locale === 'ar' ? expert.description_ar || expert.description : expert.description}</p>
        <div className="experts-toolbar"><Button onClick={() => void open(expert, false)}>{t('settings.experts.view')}</Button><Button onClick={() => void open(expert, true)}>{t('settings.experts.duplicate')}</Button></div>
      </article>)}
    </div>
    {selectedTeam && <Sheet open onClose={() => setSelectedTeam(null)} title={t('settings.experts.teams')} closeLabel={t('settings.experts.close')}>
      <TextField label={t('settings.experts.name')} value={selectedTeam.name} readOnly={selectedTeam.source === 'builtin'} onChange={(event) => setSelectedTeam({ ...selectedTeam, name: event.currentTarget.value })} />
      <TextField label={t('settings.experts.description')} value={selectedTeam.description} readOnly={selectedTeam.source === 'builtin'} onChange={(event) => setSelectedTeam({ ...selectedTeam, description: event.currentTarget.value })} />
      <label>{t('settings.experts.lead')}<select disabled={selectedTeam.source === 'builtin'} value={selectedTeam.lead} onChange={(event) => setSelectedTeam({ ...selectedTeam, lead: event.currentTarget.value })}>
        {selectedTeam.members.map((id) => <option key={id} value={id}>{catalog?.experts.find((expert) => expert.id === id)?.name ?? id}</option>)}
      </select></label>
      {catalog?.experts.map((expert) => <label key={expert.id}><input type="checkbox" disabled={selectedTeam.source === 'builtin'} checked={selectedTeam.members.includes(expert.id)} onChange={(event) => {
        const members = event.currentTarget.checked ? [...selectedTeam.members, expert.id] : selectedTeam.members.filter((id) => id !== expert.id);
        setSelectedTeam({ ...selectedTeam, members, lead: members.includes(selectedTeam.lead) ? selectedTeam.lead : members[0] ?? '' });
      }} />{name(expert)}</label>)}
      {selectedTeam.source !== 'builtin' && <Button disabled={busy || selectedTeam.members.length < 2 || selectedTeam.members.length > 8} onClick={() => {
        if (!client) return;
        setBusy(true); setError(null);
        void client.saveExpertTeam(selectedTeam, Boolean(selectedTeam.enabled)).then(() => client.listExperts()).then((value) => { setCatalog(value); setSelectedTeam(null); }).catch(fail).finally(() => setBusy(false));
      }}>{t('settings.experts.save')}</Button>}
    </Sheet>}
    {selected && <Sheet open className="expert-definition" onClose={() => setSelected(null)} title={t('settings.experts.definition')} closeLabel={t('settings.experts.close')}>
      <TextField label={t('settings.experts.name')} value={selected.name} readOnly={selected.source === 'builtin'} onChange={(e) => setSelected({ ...selected, name: e.currentTarget.value })} />
      <TextField label={t('settings.experts.description')} value={selected.description} readOnly={selected.source === 'builtin'} onChange={(e) => setSelected({ ...selected, description: e.currentTarget.value })} />
      <label>{t('settings.experts.persona')}<textarea value={persona} readOnly={selected.source === 'builtin'} onChange={(e) => setPersona(e.currentTarget.value)} /></label>
      {selected.source !== 'builtin' && <Button disabled={busy} onClick={() => {
        if (!client) return;
        setBusy(true);
        void client.saveExpert({ ...selected, persona }).then(() => client.listExperts()).then((value) => { setCatalog(value); setSelected(null); }).catch(fail).finally(() => setBusy(false));
      }}>{t('settings.experts.save')}</Button>}
      <Button onClick={() => setSelected(null)}>{t('settings.experts.close')}</Button>
    </Sheet>}
  </section>;
}
