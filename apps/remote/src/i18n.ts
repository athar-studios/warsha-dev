import { isLocale, LOCALE_STORAGE_KEY } from '@warsha/i18n/v3';
import type { Locale, LocaleStorage } from '@warsha/i18n/v3';

export type { Locale } from '@warsha/i18n/v3';

export { applyLocale } from '@warsha/i18n/v3';

/** `localStorage` when the browser gives us one, `null` when it is blocked or absent. */
function safeLocaleStorage(): LocaleStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The stored choice, or Arabic.
 *
 * Mirrors the legacy default (raw `window.localStorage`, never the test mock) so an app that
 * renders outside a provider still reads the owner's real choice.
 */
export function readStoredLocale(storage?: LocaleStorage | null): Locale {
  const s = storage ?? safeLocaleStorage();
  if (!s) return 'ar';
  try {
    const stored = s.getItem(LOCALE_STORAGE_KEY);
    return isLocale(stored) ? stored : 'ar';
  } catch {
    return 'ar';
  }
}
