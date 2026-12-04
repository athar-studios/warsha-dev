import type { ModelInfo, ProviderConfig } from '@warsha/client';

export const CATALOG_TTL_MS = 15 * 60 * 1000;
interface CatalogCache {
  fetchedAt: number;
  models: ModelInfo[];
}
const keyFor = (provider: ProviderConfig): string =>
  `warsha.model-catalog.v1:${encodeURIComponent(provider.name)}:${encodeURIComponent(provider.api_base ?? provider.kind)}`;

export function readModelCatalog(provider: ProviderConfig): CatalogCache | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(keyFor(provider)) ?? 'null');
    if (
      !value ||
      typeof value !== 'object' ||
      !('fetchedAt' in value) ||
      typeof value.fetchedAt !== 'number' ||
      !('models' in value) ||
      !Array.isArray(value.models)
    )
      return null;
    if (
      !value.models.every(
        (m: unknown) => m !== null && typeof m === 'object' && 'id' in m && typeof m.id === 'string'
      )
    )
      return null;
    return value as CatalogCache;
  } catch {
    return null;
  }
}

export function saveModelCatalog(
  provider: ProviderConfig,
  models: ModelInfo[],
  now = Date.now()
): void {
  try {
    localStorage.setItem(keyFor(provider), JSON.stringify({ fetchedAt: now, models }));
  } catch {
    /* Storage may be disabled; fetching still works. */
  }
}

export function isChatModel(model: Pick<ModelInfo, 'id' | 'name'>): boolean {
  return !/(embed|whisper|rerank|tts|text-to-speech|speech|dall-e|image|stable-diffusion|flux|moderation)/i.test(
    `${model.id} ${model.name}`
  );
}
