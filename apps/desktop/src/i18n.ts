import { translate } from '@warsha/i18n/v3';
import type { Locale as V3Locale } from '@warsha/i18n/v3';

export type { Locale } from '@warsha/i18n/v3';

export {
  applyLocale,
  LocaleProvider,
  readStoredLocale,
  useDirection,
  useLocale,
  useLocaleControl,
} from '@warsha/i18n';

/**
 * Desktop's translation entry point, backed by the i18n v3 catalogs.
 *
 * The legacy `t(key, values, locale)` signature stays intact so call sites do not change; the
 * lookup and interpolation now run through v3 `translate()` (including its ICU plural support).
 */
export function t(
  key: string,
  values: Record<string, string | number> = {},
  locale: V3Locale = 'ar'
): string {
  return translate(locale, key, values);
}
