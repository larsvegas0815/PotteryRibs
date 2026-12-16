import { get } from 'svelte/store';
import { locale } from './i18n';

/** Number in the current UI language, with at most `digits` decimals (trailing zeros dropped). */
export function fmtNum(v: number, digits = 0): string {
  return new Intl.NumberFormat(get(locale), { maximumFractionDigits: digits }).format(v);
}
