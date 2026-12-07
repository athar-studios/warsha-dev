/**
 * Role labels (D-RN-UI-R5).
 *
 * `warsha_core::Role` serialises with `rename_all = "snake_case"`, so the daemon answers
 * `p_m` and `q_a` where the catalog keys are the short ids `pm` and `qa`. Every screen that
 * prints a stored role goes through `canonicalRoleKey` here instead of building
 * `settings.role.${role}` by hand, so a wire id can never leak as a raw key.
 */
import { canonicalRoleKey } from '@warsha/client';

/** Catalog key for the owner's name; the owner is a person, so it has no `settings.role.*` entry. */
export const OWNER_ROLE_KEY = 'secretary.role.owner';

/** True for the owner pseudo-role the Factory floor puts on a waiting gate card. */
export function isOwnerRole(role: string): boolean {
  return role.trim().toLowerCase() === 'owner';
}

/** The catalog name for a stored role id; the plain id when no catalog entry exists. */
export function roleLabel(role: string | null, t: (key: string) => string): string {
  if (role === null || role.trim().length === 0) return '—';
  // The owner is not a model role: it is the person who decides at a gate (F-1).
  if (isOwnerRole(role)) return t(OWNER_ROLE_KEY);
  const canonical = canonicalRoleKey(role);
  if (canonical === null) return role;
  const key = `settings.role.${canonical}`;
  const label = t(key);
  // A missing entry comes back as the key itself; a stub `t` that echoes its argument
  // does the same. Never show a key: fall back to the id.
  if (label === key) return role;
  return label;
}
