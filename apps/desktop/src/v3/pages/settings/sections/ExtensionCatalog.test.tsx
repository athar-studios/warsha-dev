import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { WarshaClient } from '@warsha/client';
import { I18nProvider } from '@warsha/i18n/v3';
import React from 'react';
import { expect, it, vi } from 'vitest';

import { ClientProvider } from '../../../app/ClientContext';

import { ExtensionCatalog } from './ExtensionCatalog';

it('searches reviewed extensions and installs by catalog ID, leaving installed entries alone', async () => {
  const install = vi.fn().mockResolvedValue(undefined);
  const reload = vi.fn();
  const client = {
    extensionCatalog: vi.fn().mockResolvedValue({
      skills: [],
      plugins: [
        { id: 'github', name: 'GitHub tools', description: 'Repository tools', source: 'reviewed' },
        { id: 'filesystem', name: 'Filesystem', description: 'Local files', source: 'reviewed' },
      ],
    }),
    installCatalogExtension: install,
  } as unknown as WarshaClient;
  render(
    <I18nProvider initialLocale="en">
      <ClientProvider client={client}>
        <ExtensionCatalog kind="plugin" installedIds={['filesystem']} onInstalled={reload} />
      </ClientProvider>
    </I18nProvider>
  );
  fireEvent.click(screen.getByText('Browse catalog'));
  await screen.findByText('GitHub tools');
  expect((screen.getByRole('button', { name: 'Installed' }) as HTMLButtonElement).disabled).toBe(
    true
  );
  fireEvent.change(screen.getByLabelText('Search names, descriptions, or sources'), {
    target: { value: 'repository' },
  });
  expect(screen.queryByText('Filesystem')).toBeNull();
  fireEvent.click(screen.getByText('Install'));
  await waitFor(() => expect(install).toHaveBeenCalledWith('plugin', 'github'));
  await waitFor(() => expect(reload).toHaveBeenCalledOnce());
});
