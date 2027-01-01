import { describe, expect, it } from 'vitest';

import {
  applyLocale,
  catalogs,
  interpolate,
  isLocale,
  readStoredLocale,
  translate,
  writeStoredLocale,
} from './index';

describe('i18n v3', () => {
  it('identifies valid locales', () => {
    expect(isLocale('ar')).toBe(true);
    expect(isLocale('en')).toBe(true);
    expect(isLocale('fr')).toBe(false);
    expect(isLocale(null)).toBe(false);
  });

  it('interpolates placeholders with provided variables', () => {
    expect(interpolate('Hello {name}', { name: 'World' })).toBe('Hello World');
    expect(interpolate('Count: {count}', { count: 42 })).toBe('Count: 42');
    expect(interpolate('Missing {foo}')).toBe('Missing {foo}');
  });

  it('translates keys in Arabic and English', () => {
    expect(translate('ar', 'common.app_name')).toBe('ورشة');
    expect(translate('en', 'common.app_name')).toBe('Warsha');
    expect(translate('ar', 'common.welcome', { name: 'علي' })).toBe('أهلًا بك علي');
    expect(translate('en', 'common.welcome', { name: 'Ali' })).toBe('Welcome Ali');
  });

  it('interpolates ICU plural messages per locale (ar/en)', () => {
    const ar = (count: number) => translate('ar', 'remote.queue_pending', { count });
    const en = (count: number) => translate('en', 'remote.queue_pending', { count });
    expect(ar(0)).toBe('لا بوّابات بانتظارك');
    expect(ar(1)).toBe('بوّابة واحدة بانتظارك');
    expect(ar(2)).toBe('بوّابتان بانتظارك');
    expect(ar(3)).toBe('3 بوّابات بانتظارك');
    expect(ar(4)).toBe('4 بوّابات بانتظارك');
    expect(ar(11)).toBe('11 بوّابةً بانتظارك');
    expect(ar(100)).toBe('100 بوّابة بانتظارك');
    expect(en(0)).toBe('no gates waiting on you');
    expect(en(1)).toBe('1 gate waiting on you');
    expect(en(2)).toBe('2 gates waiting on you');
    expect(en(4)).toBe('4 gates waiting on you');
  });

  it('formats plural messages without key context', () => {
    expect(interpolate('{count, plural, one {# item} other {# items}}', { count: 1 }, 'en')).toBe(
      '1 item'
    );
    expect(interpolate('{count, plural, one {# item} other {# items}}', { count: 3 }, 'en')).toBe(
      '3 items'
    );
    expect(
      interpolate('{count, plural, one {عنصر واحد} other {# عناصر}}', { count: 5 }, 'ar')
    ).toBe('5 عناصر');
  });

  it('falls back to key name when plural option set is empty', () => {
    expect(translate('en', 'non.existent.key', { count: 1 })).toBe('non.existent.key');
  });

  it('keeps simple interpolation unchanged', () => {
    expect(interpolate('{min}…{max}', { min: 2, max: 5 })).toBe('2…5');
    expect(interpolate('{count}', { count: 7 })).toBe('7');
    expect(interpolate('Missing {foo}', { count: 1 })).toBe('Missing {foo}');
  });

  it('falls back to key name when translation is missing', () => {
    expect(translate('ar', 'non.existent.key')).toBe('non.existent.key');
  });

  it('stores and reads locale from localStorage', () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (k: string) => memory.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memory.set(k, v);
      },
    };
    writeStoredLocale('en', storage);
    expect(readStoredLocale(storage)).toBe('en');
    writeStoredLocale('ar', storage);
    expect(readStoredLocale(storage)).toBe('ar');
  });

  it('translates settings.search.label in both Arabic and English', () => {
    expect(translate('ar', 'settings.search.label')).toBe('بحث في الإعدادات');
    expect(translate('en', 'settings.search.label')).toBe('Search settings');
    expect(catalogs.ar['settings.search.label']).toBe('بحث في الإعدادات');
    expect(catalogs.en['settings.search.label']).toBe('Search settings');
  });

  it('translates settings.providers.auth.unknown and settings.section.export in both locales', () => {
    expect(translate('ar', 'settings.providers.auth.unknown')).toBe('غير معروف');
    expect(translate('en', 'settings.providers.auth.unknown')).toBe('Unknown');
    expect(translate('ar', 'settings.section.export')).toBe('تصدير الإعدادات');
    expect(translate('en', 'settings.section.export')).toBe('Export settings');
    expect(translate('ar', 'settings.section.export.desc')).toBe(
      'تصدير التفضيلات إلى ملف أو استيرادها من جهاز آخر.'
    );
    expect(translate('en', 'settings.section.export.desc')).toBe(
      'Export preferences to a file or import them from another device.'
    );
  });

  it('has identical keys across Arabic and English catalogs', () => {
    const arKeys = Object.keys(catalogs.ar).sort();
    const enKeys = Object.keys(catalogs.en).sort();
    expect(arKeys).toEqual(enKeys);
    expect(arKeys.length).toBeGreaterThan(0);
  });

  it('keeps Simple, Factory, and Developers catalog keys paired', () => {
    const prefixes = ['home.', 'project.', 'factory.', 'developers.', 'frame.mode_'];
    const arKeys = Object.keys(catalogs.ar)
      .filter((key) => prefixes.some((prefix) => key.startsWith(prefix)))
      .sort();
    const enKeys = Object.keys(catalogs.en)
      .filter((key) => prefixes.some((prefix) => key.startsWith(prefix)))
      .sort();
    expect(arKeys).toEqual(enKeys);
    expect(arKeys.length).toBeGreaterThan(0);
    for (const key of arKeys) {
      expect(catalogs.ar[key]?.trim().length).toBeGreaterThan(0);
      expect(catalogs.en[key]?.trim().length).toBeGreaterThan(0);
      expect(catalogs.ar[key]).not.toBe(key);
      expect(catalogs.en[key]).not.toBe(key);
    }
  });

  // CLEAN-4: the past-tense "done" agrees with its own noun — an agent is
  // masculine (انتهى), a session and a run are treated as the same feminine/
  // masculine pair the existing copy already used. English is untouched.
  it('keeps done-copy agreeing with the noun it describes', () => {
    expect(translate('ar', 'factory.state.done')).toBe('انتهى');
    expect(translate('en', 'factory.state.done')).toBe('Done');
    expect(translate('ar', 'developers.status.done')).toBe('انتهت');
    expect(translate('en', 'developers.status.done')).toBe('Done');
    expect(translate('ar', 'events.run_finished')).toBe('انتهى التشغيل');
  });

  it('translates home.source.* keys cleanly in Arabic and English', () => {
    const sourceKeys = Object.keys(catalogs.en).filter((k) => k.startsWith('home.source.'));
    expect(sourceKeys.length).toBeGreaterThanOrEqual(20);
    for (const key of sourceKeys) {
      expect(translate('en', key)).toBe(catalogs.en[key]);
      expect(translate('ar', key)).toBe(catalogs.ar[key]);
      expect(translate('ar', key)).not.toBe(translate('en', key));
    }
  });

  it('translates CLEAN-6 provider health, auth hint, and login dialog keys in Arabic and English', () => {
    const clean6Keys = [
      'home.provider_warning.title',
      'home.provider_warning.body',
      'home.provider_warning.proceed',
      'home.provider_warning.open_settings',
      'home.provider_warning.start_blocked',
      'project.retry_hint.provider_auth',
      'settings.providers.login_title',
    ];
    for (const key of clean6Keys) {
      expect(catalogs.en[key]).toBeDefined();
      expect(catalogs.ar[key]).toBeDefined();
      expect(translate('en', key, { name: '9router' })).not.toBe(key);
      expect(translate('ar', key, { name: '9router' })).not.toBe(key);
      expect(translate('ar', key, { name: '9router' })).not.toBe(
        translate('en', key, { name: '9router' })
      );
    }
    expect(translate('en', 'home.provider_warning.body', { name: '9router' })).toBe(
      "The saved login for 9router doesn't work — log in again in Settings → Models & providers."
    );
    expect(translate('en', 'project.retry_hint.provider_auth')).toBe(
      'Log in to this provider again in Settings → Models & providers.'
    );
    expect(translate('en', 'settings.providers.login_title', { name: '9router' })).toBe(
      'Log in to 9router'
    );
  });

  it('applyLocale writes lang and dir together and defaults to Arabic outside a provider', () => {
    const el = { lang: '', dir: '' } as { lang: string; dir: string };
    expect(applyLocale('en', el)).toBe('en');
    expect(el.lang).toBe('en');
    expect(el.dir).toBe('ltr');
    expect(applyLocale('ar', el)).toBe('ar');
    expect(el.lang).toBe('ar');
    expect(el.dir).toBe('rtl');
    expect(readStoredLocale()).toBe('ar');
  });
});
