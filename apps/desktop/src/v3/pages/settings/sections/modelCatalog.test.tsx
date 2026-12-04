import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ModelInfo, ProviderConfig } from '@warsha/client';
import { I18nProvider } from '@warsha/i18n/v3';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CatalogModelPicker } from './CatalogModelPicker';
import { CATALOG_TTL_MS, isChatModel, readModelCatalog, saveModelCatalog } from './modelCatalog';
const model = (id: string): ModelInfo => ({
  id,
  name: id,
  provider: 'local',
  context_window: 1000,
  max_output: 100,
  pricing: { input_per_million_cents: 0, output_per_million_cents: 0 },
});
const provider = {
  name: 'local',
  kind: 'custom',
  api_base: 'http://localhost:9999',
} as ProviderConfig;

describe('persisted model catalog', () => {
  beforeEach(() => localStorage.clear());
  it('keeps a timestamped provider/endpoint scoped catalog across reads', () => {
    saveModelCatalog(provider, [model('chat')], 100);
    expect(readModelCatalog(provider)).toEqual({ fetchedAt: 100, models: [model('chat')] });
    expect(readModelCatalog({ ...provider, api_base: 'http://localhost:9998' })).toBeNull();
    expect(CATALOG_TTL_MS).toBe(900000);
  });
  it('filters non-chat categories without excluding chat models', () => {
    for (const id of [
      'text-embedding-3',
      'whisper-1',
      'rerank-v3',
      'tts-1',
      'dall-e-3',
      'flux-image',
    ])
      expect(isChatModel(model(id))).toBe(false);
    expect(isChatModel(model('claude-sonnet-5-5'))).toBe(true);
  });
  it('searches, reveals non-chat models and adds multiple selected models', async () => {
    const onAdd = vi.fn().mockResolvedValue(undefined);
    render(
      <I18nProvider initialLocale="en">
        <CatalogModelPicker
          models={[model('chat-a'), model('chat-b'), model('whisper-1')]}
          onAdd={onAdd}
        />
      </I18nProvider>
    );
    fireEvent.click(screen.getByText('Choose models from catalog'));
    expect(screen.queryByText('whisper-1')).toBeNull();
    fireEvent.click(screen.getByLabelText('chat-a'));
    fireEvent.click(screen.getByLabelText('chat-b'));
    fireEvent.click(screen.getByText('Add selected models'));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith([model('chat-a'), model('chat-b')]));
    fireEvent.click(screen.getByLabelText('Show all models (including non-chat)'));
    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'whisper' } });
    expect(screen.getByText('whisper-1')).toBeTruthy();
    expect(screen.queryByText('chat-a')).toBeNull();
  });
});
