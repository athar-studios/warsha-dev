import type { ModelInfo } from '@warsha/client';
import { useT } from '@warsha/i18n/v3';
import { Button, TextField } from '@warsha/ui/v3';
import React, { useMemo, useState } from 'react';

import { VirtualList } from '../../../components/VirtualList';

import { isChatModel } from './modelCatalog';

export function CatalogModelPicker({
  models,
  onAdd,
}: {
  models: ModelInfo[];
  onAdd: (models: ModelInfo[]) => Promise<void>;
}): React.ReactElement {
  const t = useT();
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const visible = useMemo(
    () =>
      models.filter(
        (m) =>
          (showAll || isChatModel(m)) &&
          `${m.id} ${m.name}`.toLowerCase().includes(query.toLowerCase())
      ),
    [models, query, showAll]
  );
  return (
    <details>
      <summary>{t('settings.models.catalog_choose')}</summary>
      <TextField
        label={t('settings.models.catalog_search')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <label>
        <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
        {t('settings.models.catalog_show_all')}
      </label>
      <div
        role="group"
        aria-label={t('settings.models.catalog_choose')}
        style={{ maxBlockSize: 280, overflow: 'auto' }}
      >
        <VirtualList items={visible} rowHeight={32} height={280} itemKey={(m) => m.id} renderRow={(m) => (
          <label key={m.id} style={{ display: 'block' }}>
            <input
              type="checkbox"
              checked={selected.has(m.id)}
              onChange={(e) => {
                const checked = e.target.checked;
                setSelected((prev) => {
                  const next = new Set(prev);
                  if (checked) next.add(m.id);
                  else next.delete(m.id);
                  return next;
                });
              }}
            />
            <bdi>{m.id}</bdi>
          </label>
        )} />
      </div>
      {error && <p role="alert">{error}</p>}
      <Button
        disabled={selected.size === 0 || pending}
        loading={pending}
        onClick={() => {
          setPending(true);
          setError(null);
          void onAdd(models.filter((m) => selected.has(m.id)))
            .then(() => setSelected(new Set()))
            .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
            .finally(() => setPending(false));
        }}
      >
        {t('settings.models.catalog_add')}
      </Button>
    </details>
  );
}
