import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';

import arBench from './ar/bench';
import arCode from './ar/code';
import arCommon from './ar/common';
import arDebug from './ar/debug';
import arDesktop from './ar/desktop';
import arDevelopers from './ar/developers';
import arFactory from './ar/factory';
import arFrame from './ar/frame';
import arGates from './ar/gates';
import arHome from './ar/home';
import arInbox from './ar/inbox';
import arOnboarding from './ar/onboarding';
import arProject from './ar/project';
import arProjects from './ar/projects';
import arRemote from './ar/remote';
import arRole from './ar/role';
import arRun from './ar/run';
import arSecretary from './ar/secretary';
import arSettings from './ar/settings';
import arStartup from './ar/startup';
import enBench from './en/bench';
import enCode from './en/code';
import enCommon from './en/common';
import enDebug from './en/debug';
import enDesktop from './en/desktop';
import enDevelopers from './en/developers';
import enFactory from './en/factory';
import enFrame from './en/frame';
import enGates from './en/gates';
import enHome from './en/home';
import enInbox from './en/inbox';
import enOnboarding from './en/onboarding';
import enProject from './en/project';
import enProjects from './en/projects';
import enRemote from './en/remote';
import enRole from './en/role';
import enRun from './en/run';
import enSecretary from './en/secretary';
import enSettings from './en/settings';
import enStartup from './en/startup';

export type Locale = 'ar' | 'en';
export type Direction = 'rtl' | 'ltr';

export const LOCALE_STORAGE_KEY = 'warsha.locale';

export const arCatalog: Record<string, string> = {
  ...arCommon,
  ...arCode,
  ...arDevelopers,
  ...arFrame,
  ...arFactory,
  ...arOnboarding,
  ...arHome,
  ...arProjects,
  ...arProject,
  ...arInbox,
  ...arBench,
  ...arSecretary,
  ...arSettings,
  ...arStartup,
  ...arDebug,
  ...arGates,
  ...arRemote,
  ...arRole,
  ...arRun,
  ...arDesktop,
};

export const enCatalog: Record<string, string> = {
  ...enCommon,
  ...enCode,
  ...enDevelopers,
  ...enFrame,
  ...enFactory,
  ...enOnboarding,
  ...enHome,
  ...enProjects,
  ...enProject,
  ...enInbox,
  ...enBench,
  ...enSecretary,
  ...enSettings,
  ...enStartup,
  ...enDebug,
  ...enGates,
  ...enRemote,
  ...enRole,
  ...enRun,
  ...enDesktop,
};

export const catalogs: Record<Locale, Record<string, string>> = {
  ar: arCatalog,
  en: enCatalog,
};

export function isLocale(value: unknown): value is Locale {
  return value === 'ar' || value === 'en';
}

export interface LocaleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

let mockStorage: LocaleStorage | null = null;

export function setLocaleStorageForTesting(storage: LocaleStorage | null): void {
  mockStorage = storage;
}

/** The real `window.localStorage`, or `null` when the browser blocks or drops it. */
function rawLocalStorage(): LocaleStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readStoredLocale(storage?: LocaleStorage | null): Locale {
  const s = storage ?? mockStorage ?? rawLocalStorage();
  if (!s) return 'ar';
  try {
    const stored = s.getItem(LOCALE_STORAGE_KEY);
    return isLocale(stored) ? stored : 'ar';
  } catch {
    return 'ar';
  }
}

export function writeStoredLocale(locale: Locale, storage?: LocaleStorage | null): void {
  const s = storage ?? mockStorage ?? rawLocalStorage();
  if (!s) return;
  try {
    s.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage failure
  }
}

/** The two properties `<html>` needs to declare a language. */
export interface LocaleRoot {
  lang: string;
  dir: string;
}

/**
 * Write `lang` and `dir` on the document root.
 *
 * Both are always written together: a document that says `lang="en"` while still laying out right to
 * left is worse than one that declares nothing.
 *
 * @param locale the locale to declare
 * @param root the element to write; `<html>` by default
 * @returns the locale that was written
 */
export function applyLocale(locale: Locale, root?: LocaleRoot | null): Locale {
  const target = root ?? (typeof document === 'undefined' ? null : document.documentElement);
  if (target) {
    target.lang = locale;
    target.dir = locale === 'ar' ? 'rtl' : 'ltr';
  }
  return locale;
}

function findClosingBrace(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function pluralCategory(locale: Locale, count: number): string {
  try {
    return new Intl.PluralRules(locale).select(count);
  } catch {
    return count === 1 ? 'one' : 'other';
  }
}

interface PluralOption {
  selector: string;
  message: string;
}

function parsePluralOptions(body: string): PluralOption[] | null {
  const options: PluralOption[] = [];
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /\s/.test(body[i])) i += 1;
    if (i >= body.length) break;
    let j = i;
    while (j < body.length && !/[\s{]/.test(body[j])) j += 1;
    const selector = body.slice(i, j);
    while (j < body.length && /\s/.test(body[j])) j += 1;
    if (body[j] !== '{') return null;
    const close = findClosingBrace(body, j);
    if (close < 0) return null;
    options.push({ selector, message: body.slice(j + 1, close) });
    i = close + 1;
  }
  return options;
}

function formatPlural(
  inner: string,
  vars: Record<string, string | number>,
  locale: Locale
): string | null {
  const firstComma = inner.indexOf(',');
  if (firstComma < 0) return null;
  const name = inner.slice(0, firstComma).trim();
  if (!(name in vars)) return null;
  const rest = inner.slice(firstComma + 1).trimStart();
  if (!rest.startsWith('plural')) return null;
  const secondComma = rest.indexOf(',');
  if (secondComma < 0) return null;
  const options = parsePluralOptions(rest.slice(secondComma + 1));
  if (options === null || options.length === 0) return null;
  const count = Number(vars[name]);
  const exact = `=${String(count)}`;
  const chosen =
    options.find((o) => o.selector === exact) ??
    options.find((o) => o.selector === pluralCategory(locale, count)) ??
    options.find((o) => o.selector === 'other');
  if (chosen === undefined) return null;
  return interpolate(chosen.message.replace(/#/g, String(vars[name])), vars, locale);
}

export function interpolate(
  pattern: string,
  vars?: Record<string, string | number>,
  locale: Locale = 'ar'
): string {
  if (!vars) return pattern;
  let out = '';
  let i = 0;
  while (i < pattern.length) {
    const open = pattern.indexOf('{', i);
    if (open < 0) {
      out += pattern.slice(i);
      break;
    }
    out += pattern.slice(i, open);
    const close = findClosingBrace(pattern, open);
    if (close < 0) {
      out += pattern.slice(open);
      break;
    }
    const inner = pattern.slice(open + 1, close);
    if (inner.includes(',') && inner.includes('plural')) {
      const plural = formatPlural(inner, vars, locale);
      if (plural !== null) {
        out += plural;
        i = close + 1;
        continue;
      }
    }
    out += inner in vars ? String(vars[inner]) : `{${inner}}`;
    i = close + 1;
  }
  return out;
}

export function translate(
  locale: Locale,
  key: string,
  vars?: Record<string, string | number>
): string {
  const catalog = catalogs[locale] ?? catalogs.ar;
  const raw = catalog[key];
  if (raw === undefined) {
    return key;
  }
  return interpolate(raw, vars, locale);
}

interface I18nContextValue {
  locale: Locale;
  dir: Direction;
  setLocale: (locale: Locale) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  initialLocale?: Locale;
  children: React.ReactNode;
}

export function I18nProvider({ initialLocale, children }: I18nProviderProps): React.ReactElement {
  const [locale, setLocaleState] = useState<Locale>(() => initialLocale ?? readStoredLocale());

  const dir: Direction = locale === 'ar' ? 'rtl' : 'ltr';

  useEffect(() => {
    writeStoredLocale(locale);
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
      document.documentElement.dir = dir;
    }
  }, [locale, dir]);

  const value = useMemo<I18nContextValue>(() => {
    return {
      locale,
      dir,
      setLocale: (next: Locale) => setLocaleState(next),
      t: (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars),
    };
  }, [locale, dir]);

  return React.createElement(I18nContext.Provider, { value }, children);
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    // Fallback if rendered outside provider
    const locale = readStoredLocale();
    const dir: Direction = locale === 'ar' ? 'rtl' : 'ltr';
    return {
      locale,
      dir,
      setLocale: () => {},
      t: (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars),
    };
  }
  return ctx;
}

export function useT(): (key: string, vars?: Record<string, string | number>) => string {
  const { t } = useI18n();
  return t;
}

export function useLocale(): {
  locale: Locale;
  setLocale: (loc: Locale) => void;
  dir: Direction;
} {
  const { locale, setLocale, dir } = useI18n();
  return { locale, setLocale, dir };
}

export function useDirection(): Direction {
  const { dir } = useI18n();
  return dir;
}
