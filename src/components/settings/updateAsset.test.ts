import { describe, expect, it } from 'vitest';
import { pickUpdateAsset, type ReleaseAsset } from './updateAsset';

const names = (list: string[]): ReleaseAsset[] =>
  list.map((name) => ({ name, size: 1, browser_download_url: `https://example.invalid/${name}` }));

describe('pickUpdateAsset', () => {
  it('gives a PC the Windows installer and never a Linux package', () => {
    expect(pickUpdateAsset(names(['link.deb', 'Link_setup.exe', 'link.apk']), { mobile: false, tv: false })?.name).toBe('Link_setup.exe');
    expect(pickUpdateAsset(names(['link.deb', 'link.AppImage']), { mobile: false, tv: false })).toBeUndefined();
  });

  it('gives a phone link.apk and a TV link-tv.apk', () => {
    const release = names(['link-tv.apk', 'link.apk', 'Link_setup.exe']);
    expect(pickUpdateAsset(release, { mobile: true, tv: false })?.name).toBe('link.apk');
    expect(pickUpdateAsset(release, { mobile: true, tv: true })?.name).toBe('link-tv.apk');
  });

  it('falls back to the single APK of an older release, and to nothing without one', () => {
    expect(pickUpdateAsset(names(['link-1.0.apk']), { mobile: true, tv: true })?.name).toBe('link-1.0.apk');
    expect(pickUpdateAsset(names(['Link_setup.exe']), { mobile: true, tv: false })).toBeUndefined();
  });
});
