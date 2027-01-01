import { invoke } from '@tauri-apps/api/core';
import { translate } from '@warsha/i18n/v3';
import { Banner, Box, Button, Panel, Text } from '@warsha/ui';
import React, { useState } from 'react';

import { useDirection, useLocale } from '../../../../i18n';

// Keys to export/import
const SETTINGS_TO_EXPORT = ['app_mode', 'theme', 'onboarding_complete'];

export function SettingsExportSection() {
  const dir = useDirection();
  const locale = useLocale();
  const [exportedData, setExportedData] = useState<string>('');
  const [importError, setImportError] = useState<string | null>(null);

  const handleExport = async () => {
    const data: Record<string, string> = {};
    for (const key of SETTINGS_TO_EXPORT) {
      try {
        const val = await invoke<string>('get_config', { key });
        data[key] = val;
      } catch {
        // Skip
      }
    }
    setExportedData(JSON.stringify(data, null, 2));
  };

  const handleImport = async (event: React.ChangeEvent<HTMLTextAreaElement>) => {
    const json = event.target.value;
    try {
      const data: unknown = JSON.parse(json);
      if (typeof data !== 'object' || data === null || Array.isArray(data))
        throw new Error('invalid');
      for (const [key, value] of Object.entries(data)) {
        // Only allowlisted keys are applied; anything else in pasted JSON is ignored.
        if (!SETTINGS_TO_EXPORT.includes(key)) continue;
        await invoke('set_config', { key, value: String(value) });
      }
      setImportError(null);
      alert(translate(locale, 'settings.export.import_success', {}));
    } catch {
      setImportError(translate(locale, 'settings.export.import_error', {}));
    }
  };

  return (
    <Box
      dir={dir}
      data-testid="settings-section-export"
      style={{
        padding: 'var(--warsha-space-4)',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--warsha-space-3)',
      }}
    >
      <Text size="sm">{translate(locale, 'settings.export.desc', {})}</Text>
      <Button variant="primary" data-action="settings.backend.export" onClick={handleExport}>
        {translate(locale, 'settings.export.export', {})}
      </Button>
      {exportedData && (
        <Panel title={translate(locale, 'settings.export.title', {})}>
          <Text size="xs" style={{ fontFamily: 'var(--warsha-font-mono)' }}>
            {exportedData}
          </Text>
        </Panel>
      )}
      <Text size="sm">{translate(locale, 'settings.export.import_desc', {})}</Text>
      <textarea
        onChange={handleImport}
        placeholder={translate(locale, 'settings.export.import_placeholder', {})}
      />
      {importError && <Banner tone="error">{importError}</Banner>}
    </Box>
  );
}
