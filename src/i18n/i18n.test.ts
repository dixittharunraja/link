// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Messages from './messages';
import { en, type Catalog } from './en';
import type * as I18n from './index';

// index.ts picks the locale once, at import, from navigator.language; each test loads a fresh copy under
// the language it wants.
async function loadI18n(language: string): Promise<typeof I18n> {
  vi.resetModules();
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
  return import('./index');
}

afterEach(() => {
  vi.resetModules();
});

describe('t()', () => {
  it('fills {name} placeholders, formats numbers in them and leaves unknown ones as written', async () => {
    const { t } = await loadI18n('en-US');
    expect(t('common.deleteManyTitle', { count: 1234 })).toBe('Delete 1,234 items permanently?');
    expect(t('common.deviceConnectedBody', { name: 'Pixel' })).toContain('Pixel');
    // A missing param stays visible rather than turning into "undefined".
    expect(t('common.deviceConnectedBody')).toContain('{name}');
  });

  it('picks the plural form from count', async () => {
    const { t } = await loadI18n('en-US');
    await import('./en/files');
    expect(t('files.downloadedCount', { count: 1 })).toBe('Downloaded 1 item.');
    expect(t('files.downloadedCount', { count: 3 })).toBe('Downloaded 3 items.');
    // Without a count the "other" form is used and the placeholder is left for the caller to notice.
    expect(t('files.downloadedCount')).toBe('Downloaded {count} items.');
  });

  it('uses a zero form when the entry has one, and falls back to other', async () => {
    const { t } = await loadI18n('en-US');
    const { registerMessages } = await import('./messages');
    registerMessages({ 'test.zeroable': { zero: 'none', one: 'one thing', other: '{count} things' } });
    registerMessages({ 'test.otherOnly': { other: '{count} rows' } });
    const key = (k: string) => k as I18n.MessageKey;
    expect(t(key('test.zeroable'), { count: 0 })).toBe('none');
    expect(t(key('test.zeroable'), { count: 1 })).toBe('one thing');
    expect(t(key('test.zeroable'), { count: 2 })).toBe('2 things');
    expect(t(key('test.otherOnly'), { count: 1 })).toBe('1 rows');
  });

  it('shows the key itself when a catalog was never loaded', async () => {
    const { t } = await loadI18n('en-US');
    expect(t('test.notRegistered' as I18n.MessageKey)).toBe('test.notRegistered');
  });
});

describe('lazy catalogs', () => {
  it('register their strings when their module loads', async () => {
    await loadI18n('en-US');
    const { messages } = (await import('./messages')) as typeof Messages;
    const lazy = ['./en/files', './en/tools', './en/settings', './en/onboarding'] as const;
    const loaded: Catalog[] = [];
    for (const path of lazy) {
      const mod: Record<string, unknown> = await import(path);
      const catalog = Object.values(mod).find((v): v is Catalog => typeof v === 'object' && v !== null);
      expect(catalog).toBeDefined();
      if (catalog) loaded.push(catalog);
    }
    for (const catalog of loaded) {
      for (const [key, value] of Object.entries(catalog)) expect(messages[key]).toEqual(value);
    }
  });

  it('have no empty strings or empty plural forms in any catalog', async () => {
    const all: Catalog[] = [en];
    for (const path of ['./en/files', './en/tools', './en/settings', './en/onboarding'] as const) {
      const mod: Record<string, unknown> = await import(path);
      for (const v of Object.values(mod)) if (typeof v === 'object' && v !== null) all.push(v as Catalog);
    }
    const empty: string[] = [];
    for (const catalog of all) {
      for (const [key, value] of Object.entries(catalog)) {
        const texts = typeof value === 'string' ? [value] : [value.zero, value.one, value.other];
        if (texts.some((text) => text !== undefined && text.trim() === '')) empty.push(key);
        if (typeof value !== 'string' && !value.other) empty.push(key);
      }
    }
    expect(empty).toEqual([]);
  });
});

describe('formatters', () => {
  it('formats sizes and speeds with binary multiples (en-US)', async () => {
    const { formatBytes, formatSpeed } = await loadI18n('en-US');
    expect(formatBytes(0)).toBe('0 byte');
    expect(formatBytes(512)).toBe('512 byte');
    expect(formatBytes(1536)).toBe('1.5 kB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5 MB');
    expect(formatBytes(Number.NaN)).toBe('0 byte');
    expect(formatBytes(-5)).toBe('0 byte');
    expect(formatSpeed(2.5 * 1024 * 1024)).toBe('2.5 MB/s');
    expect(formatBytes(1024 ** 6)).toContain('TB');
  });

  it('formats sizes in German with a decimal comma', async () => {
    const { formatBytes, formatSpeed, formatNumber } = await loadI18n('de-DE');
    expect(formatBytes(1536)).toBe('1,5 kB');
    expect(formatSpeed(1536)).toMatch(/^1,5 kB\/s$/);
    expect(formatNumber(1234567)).toBe('1.234.567');
  });

  it('formats distances, speeds and percentages', async () => {
    const { formatDistance, formatKmh, formatPercent } = await loadI18n('en-US');
    expect(formatDistance(12)).toBe('12 m');
    expect(formatDistance(2500)).toBe('2.5 km');
    expect(formatKmh(12)).toBe('12 km/h');
    expect(formatPercent(0.42)).toBe('42%');
  });

  it('formats dates and times in the user locale', async () => {
    const when = new Date(2024, 0, 15, 14, 5, 9);
    const us = await loadI18n('en-US');
    expect(us.formatDate(when)).toBe('Jan 15, 2024');
    expect(us.formatTime(when)).toMatch(/^2:05\sPM$/);
    expect(us.formatTime(when, true)).toMatch(/^2:05:09\sPM$/);
    const de = await loadI18n('de-DE');
    expect(de.formatDate(when)).toBe('15.01.2024');
    expect(de.formatTime(when)).toBe('14:05');
  });

  it('describes relative times, switching to a date after a week', async () => {
    const now = new Date(2024, 0, 15, 12, 0, 0).getTime();
    const us = await loadI18n('en-US');
    expect(us.formatRelativeTime(now - 10_000, now)).toBe('just now');
    expect(us.formatRelativeTime(now + 60_000, now)).toBe('just now');
    expect(us.formatRelativeTime(now - 3 * 60_000, now)).toBe('3 minutes ago');
    expect(us.formatRelativeTime(now - 2 * 3600_000, now)).toBe('2 hours ago');
    expect(us.formatRelativeTime(now - 24 * 3600_000, now)).toBe('yesterday');
    expect(us.formatRelativeTime(now - 3 * 24 * 3600_000, now)).toBe('3 days ago');
    expect(us.formatRelativeTime(now - 10 * 24 * 3600_000, now)).toBe('Jan 5, 2024');
    const de = await loadI18n('de-DE');
    expect(de.formatRelativeTime(now - 3 * 60_000, now)).toBe('vor 3 Minuten');
    expect(de.formatRelativeTime(now - 24 * 3600_000, now)).toBe('gestern');
  });

  it('falls back to English for an invalid language tag', async () => {
    const { formatNumber } = await loadI18n('not a locale!!');
    expect(formatNumber(1234.5)).toBe('1,234.5');
  });
});
