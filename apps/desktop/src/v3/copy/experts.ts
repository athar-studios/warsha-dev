/**
 * Expert labels (F4). Staffing screens used to print the catalog id (`product/product-manager`)
 * next to the wire role. A person reads a name and a job, never an id, so every screen that shows
 * a hired expert goes through `expertLabel`: the catalog name in the active language, the Secretary
 * through the role catalog, and — when the catalog has not loaded or the id is unknown — the role
 * name instead of the id.
 */
import type { ExpertDefinition } from '@warsha/client';

import { roleLabel } from './roles';

const SECRETARY_ID = 'builtin/secretary';

export type ExpertIndex = ReadonlyMap<string, ExpertDefinition>;

export function indexExperts(experts: readonly ExpertDefinition[]): ExpertIndex {
  return new Map(experts.map((expert) => [expert.id, expert]));
}

/** The expert's display name in `locale`; never the raw id. `role` is the fallback label source. */
export function expertLabel(
  id: string,
  role: string | null,
  index: ExpertIndex,
  locale: string,
  t: (key: string) => string,
): string {
  if (id === SECRETARY_ID) return roleLabel('secretary', t);
  const expert = index.get(id);
  if (expert) {
    const arabic = expert.name_ar?.trim();
    return locale === 'ar' && arabic ? arabic : expert.name;
  }
  return roleLabel(role, t);
}

/** Replace any catalog id quoted inside free text (an HR assessment, a spec) with the expert's name. */
export function humanizeExpertIds(
  text: string,
  index: ExpertIndex,
  locale: string,
  t: (key: string) => string,
): string {
  let out = text;
  for (const id of [...index.keys(), SECRETARY_ID].sort((a, b) => b.length - a.length)) {
    if (!out.includes(id)) continue;
    out = out.split(id).join(expertLabel(id, null, index, locale, t));
  }
  return out;
}
