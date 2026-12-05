import type { UpdateCheckResult } from '../../utils/updater';

type Release = NonNullable<UpdateCheckResult['release']>;
export type ReleaseAsset = Release['assets'][number];

/**
 * The file this device should download from a release, or undefined when none fits (the caller then opens the
 * release page, never some other platform's file).
 * A release carries link.apk (phones, 64-bit ARM) and link-tv.apk (TVs, which often run 32-bit Android); an
 * older release with a single APK still matches through the second lookup. The desktop app is built for
 * Windows only, so a PC takes the .exe installer and nothing else.
 */
export function pickUpdateAsset(assets: readonly ReleaseAsset[], platform: { mobile: boolean; tv: boolean }): ReleaseAsset | undefined {
  if (!platform.mobile) return assets.find((a) => a.name.endsWith('.exe'));
  return assets.find((a) => a.name === (platform.tv ? 'link-tv.apk' : 'link.apk')) ?? assets.find((a) => a.name.endsWith('.apk'));
}
