import { get } from 'svelte/store';
import { locale } from './i18n';

/** Number in the current UI language, with at most `digits` decimals (trailing zeros dropped). */
export function fmtNum(v: number, digits = 0): string {
  return new Intl.NumberFormat(get(locale), { maximumFractionDigits: digits }).format(v);
}

/** Date (and time) in the current UI language, from an ISO string. */
export function fmtDate(iso: string, time = true): string {
  const opts: Intl.DateTimeFormatOptions = time ? { dateStyle: 'short', timeStyle: 'short' } : { dateStyle: 'short' };
  return new Intl.DateTimeFormat(get(locale), opts).format(new Date(iso));
}
