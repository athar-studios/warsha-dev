import { applyLocale, isLocale, LOCALE_STORAGE_KEY, translate } from '@warsha/i18n/v3';
import type { Locale, LocaleStorage } from '@warsha/i18n/v3';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type { Locale } from '@warsha/i18n/v3';

/**
 * Desktop's translation entry point, backed by the i18n v3 catalogs.
 *
 * The legacy `t(key, values, locale)` signature stays intact so call sites do not change; the
 * lookup and interpolation now run through v3 `translate()` (including its ICU plural support).
 */
export function t(
  key: string,
  values: Record<string, string | number> = {},
  locale: Locale = 'ar'
): string {
  return translate(locale, key, values);
}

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

// React context for locale (optional, for apps that want it)
const LocaleContext = createContext<{ locale: Locale; setLocale: (l: Locale) => void }>({
  // Outside a provider the app is Arabic, and switching is inert rather than a crash: a component
  // that only *reads* the locale should not require a provider to render.
  locale: 'ar',
  setLocale: () => {},
});

export interface LocaleProviderProps {
  children: React.ReactNode;
  /** The locale to start in; pass the stored choice so a reload comes back in the same language. */
  initialLocale?: Locale;
  /** Storage the choice is written into; defaults to `localStorage`, `null` disables writing. */
  storage?: LocaleStorage | null;
}

/**
 * Hold the language choice for the whole app.
 *
 * Two things make this more than a `useState`:
 *
 *   * **It applies the choice to the document.** `lang` and `dir` on `<html>` follow the locale, so
 *     the browser's own text direction, hyphenation and screen-reader language are right. Both are
 *     written on mount and on every change, which is why mounting the app in English no longer
 *     leaves `<html dir="rtl">` behind.
 *   * **It stores the choice where the choice is made** — in `setLocale`, not in an effect that
 *     watches the locale. An effect would have to guess whether a render is "the user picked
 *     something" or "the app just mounted"; writing from the setter cannot guess wrong, and it keeps
 *     the default locale from being persisted the moment the app is opened.
 */
export function LocaleProvider({
  children,
  initialLocale = 'ar',
  storage,
}: LocaleProviderProps): React.ReactElement {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);

  useEffect(() => {
    applyLocale(locale);
  }, [locale]);

  const setLocale = useCallback(
    (next: Locale) => {
      setLocaleState(next);
      if (storage === null) return;
      const store = storage ?? safeLocaleStorage();
      if (!store) return;
      try {
        store.setItem(LOCALE_STORAGE_KEY, next);
      } catch {
        // Ignored on purpose: losing the preference must not break the switch that already happened.
      }
    },
    [storage]
  );

  const value = useMemo(() => ({ locale, setLocale }), [locale, setLocale]);

  return React.createElement(LocaleContext.Provider, { value }, children);
}

export function useLocale(): Locale {
  return useContext(LocaleContext).locale;
}

export function useDirection(): 'rtl' | 'ltr' {
  const locale = useLocale();
  return locale === 'ar' ? 'rtl' : 'ltr';
}

/**
 * The locale *and* the setter, for a control that changes the language.
 *
 * `useLocale()` stays read-only so a screen cannot silently switch the app's language; a language
 * picker asks for this hook and therefore says so in its imports.
 */
export function useLocaleControl(): { locale: Locale; setLocale: (next: Locale) => void } {
  return useContext(LocaleContext);
}
