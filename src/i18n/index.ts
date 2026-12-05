// A tiny, dependency-free i18n layer. Strings live in per-area catalogs under ./en, merged into one flat
// map whose keys are the TS type `MessageKey`, so a missing or misspelt key is a compile error. Only English
// ships today; a new language is another catalog of the same shape picked by `locale` below.
//
// Numbers, sizes, speeds, dates and relative times go through Intl so they follow the user's locale even
// while the words are English.
import type { AllMessages, PluralForms } from './en';
import { messages } from './messages';

export type MessageKey = keyof AllMessages;
type Params = Record<string, string | number>;

function detectLocale(): string {
  try {
    const lang = typeof navigator !== 'undefined' ? navigator.language : '';
    if (lang && Intl.NumberFormat.supportedLocalesOf([lang]).length > 0) return lang;
  } catch {
    // an invalid tag falls through to English
  }
  return 'en';
}

/** The user's locale (from the system), used for number/date formatting. */
const locale = detectLocale();

const pluralRules = new Intl.PluralRules('en');

function interpolate(text: string, params?: Params): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    if (value === undefined) return whole;
    return typeof value === 'number' ? formatNumber(value) : value;
  });
}

/**
 * The text for `key`, with `{name}` placeholders filled from `params`. A plural entry picks its form from
 * `params.count` (Intl.PluralRules), so `t('files.items', { count: 3 })` reads "3 items".
 */
export function t(key: MessageKey, params?: Params): string {
  const entry: string | PluralForms | undefined = messages[key];
  // Only possible if a lazy area forgot to import its catalog; show the key rather than nothing.
  if (entry === undefined) return key;
  if (typeof entry === 'string') return interpolate(entry, params);
  const count = typeof params?.count === 'number' ? params.count : 0;
  const form = count === 0 && entry.zero !== undefined ? 'zero' : pluralRules.select(count);
  const text = (form === 'zero' ? entry.zero : form === 'one' ? entry.one : undefined) ?? entry.other;
  return interpolate(text, params);
}

// ----- Formatting -----

const numberFormat = new Intl.NumberFormat(locale);

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return options ? new Intl.NumberFormat(locale, options).format(value) : numberFormat.format(value);
}

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;
const unitFormats = new Map<string, Intl.NumberFormat>();

function unitFormat(unit: string, digits: number): Intl.NumberFormat {
  const id = `${unit}:${digits}`;
  let f = unitFormats.get(id);
  if (!f) {
    f = new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: digits });
    unitFormats.set(id, f);
  }
  return f;
}

function scaleBytes(bytes: number): { value: number; unit: (typeof BYTE_UNITS)[number] } {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const i = safe < 1 ? 0 : Math.min(BYTE_UNITS.length - 1, Math.floor(Math.log(safe) / Math.log(1024)));
  return { value: safe / Math.pow(1024, i), unit: BYTE_UNITS[i] };
}

/** "1.5 MB", localised (binary multiples, as file managers show them). */
export function formatBytes(bytes: number): string {
  const { value, unit } = scaleBytes(bytes);
  return unitFormat(unit, unit === 'byte' ? 0 : 1).format(value);
}

/** "2.4 MB/s". */
export function formatSpeed(bytesPerSecond: number): string {
  const { value, unit } = scaleBytes(bytesPerSecond);
  return unitFormat(`${unit}-per-second`, unit === 'byte' ? 0 : 1).format(value);
}

/** A distance in metres: "±12 m" style values are built by the caller; this gives "12 m" / "2.5 km". */
export function formatDistance(metres: number): string {
  return metres < 1000 ? unitFormat('meter', 0).format(metres) : unitFormat('kilometer', 1).format(metres / 1000);
}

/** "12 km/h". */
export function formatKmh(kmh: number): string {
  return unitFormat('kilometer-per-hour', 0).format(kmh);
}

/** A whole percentage, "42%". */
export function formatPercent(fraction: number): string {
  return formatNumber(fraction, { style: 'percent', maximumFractionDigits: 0 });
}

const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
const timeFormat = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });
const timeSecondsFormat = new Intl.DateTimeFormat(locale, { timeStyle: 'medium' });

export function formatDate(time: number | Date): string {
  return dateFormat.format(time);
}

export function formatTime(time: number | Date, withSeconds = false): string {
  return (withSeconds ? timeSecondsFormat : timeFormat).format(time);
}

const relativeFormat = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });

/** "just now", "3 minutes ago", "yesterday", or a date once it is more than a week old. */
export function formatRelativeTime(time: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - time) / 1000));
  if (s < 45) return t('common.justNow');
  const m = Math.round(s / 60);
  if (m < 60) return relativeFormat.format(-m, 'minute');
  const h = Math.round(m / 60);
  if (h < 24) return relativeFormat.format(-h, 'hour');
  const d = Math.round(h / 24);
  if (d < 7) return relativeFormat.format(-d, 'day');
  return formatDate(time);
}
