import { describe, expect, it } from 'vitest';
import { detectLocale, LOCALES, translate } from './index';

describe('i18n', () => {
  it('has the same keys in every language', () => {
    const keys = Object.keys(LOCALES.en).sort();
    for (const messages of Object.values(LOCALES)) expect(Object.keys(messages).sort()).toEqual(keys);
  });

  it('fills in parameters', () => {
    expect(translate('de', 'collections.forms', { n: 3 })).toBe('3 Formen');
    expect(translate('en', 'collections.forms', { n: 3 })).toBe('3 forms');
  });

  it('picks the first supported system language', () => {
    expect(detectLocale(['fr-FR', 'de-AT', 'en'])).toBe('de');
    expect(detectLocale(['fr'])).toBe('en');
  });
});
