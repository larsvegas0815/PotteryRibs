// Minimal i18n: one flat dictionary per language, English is the reference.
// `t('key', { n: 3 })` replaces {n} in the text. Missing keys fall back to English.
import { derived, writable } from 'svelte/store';
import en from './en';
import de from './de';

export type Messages = typeof en;
export type MessageKey = keyof Messages;
export type Locale = 'en' | 'de';

export const LOCALES: Record<Locale, Messages> = { en, de };

export function detectLocale(languages: readonly string[] = globalThis.navigator?.languages ?? []): Locale {
  for (const l of languages) {
    const code = l.toLowerCase().split('-')[0];
    if (code in LOCALES) return code as Locale;
  }
  return 'en';
}

export const locale = writable<Locale>(detectLocale());

export function translate(loc: Locale, key: MessageKey, params: Record<string, string | number> = {}): string {
  const text = LOCALES[loc][key] ?? en[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
}

export const t = derived(locale, (loc) => (key: MessageKey, params?: Record<string, string | number>) =>
  translate(loc, key, params),
);
