import type { PluginDefinition, SkillDefinition } from '@warsha/client';
import { useT } from '@warsha/i18n/v3';
import { Banner, Button, TextField } from '@warsha/ui/v3';
import React, { useEffect, useState } from 'react';

import { useClient } from '../../../app/ClientContext';

export function ExtensionCatalog({
  kind,
  installedIds,
  onInstalled,
}: {
  kind: 'skill' | 'plugin';
  installedIds: string[];
  onInstalled: () => void;
}): React.ReactElement {
  const client = useClient();
  const t = useT();
  const [entries, setEntries] = useState<Array<SkillDefinition | PluginDefinition>>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (client && typeof client.extensionCatalog === 'function')
      void client
        .extensionCatalog()
        .then((catalog) => {
          if (active) setEntries(kind === 'skill' ? catalog.skills : catalog.plugins);
        })
        .catch((cause: unknown) => {
          if (active) setError(cause instanceof Error ? cause.message : String(cause));
        });
    return () => {
      active = false;
    };
  }, [client, kind]);
  return (
    <details>
      <summary>{t('settings.extensions.catalog')}</summary>
      <TextField
        label={t('settings.extensions.search')}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      {error && <Banner variant="danger">{error}</Banner>}
      <div style={{ maxBlockSize: 320, overflow: 'auto' }}>
        {entries
          .filter((entry) =>
            `${entry.name} ${entry.description} ${entry.source}`
              .toLowerCase()
              .includes(query.toLowerCase())
          )
          .map((entry) => (
            <article key={entry.id} style={{ padding: 'var(--w-space-3)' }}>
              <strong>{entry.name}</strong>
              <p>{entry.description}</p>
              <small>{entry.source}</small>
              <Button
                disabled={busy !== null || installedIds.includes(entry.id)}
                loading={busy === entry.id}
                onClick={() => {
                  if (!client) return;
                  setBusy(entry.id);
                  setError(null);
                  void client
                    .installCatalogExtension(kind, entry.id)
                    .then(onInstalled)
                    .catch((cause: unknown) =>
                      setError(cause instanceof Error ? cause.message : String(cause))
                    )
                    .finally(() => setBusy(null));
                }}
              >
                {t(
                  installedIds.includes(entry.id)
                    ? 'settings.extensions.installed'
                    : 'settings.coding_engines.install'
                )}
              </Button>
            </article>
          ))}
      </div>
      <p>{t('settings.extensions.safe_install')}</p>
    </details>
  );
}
