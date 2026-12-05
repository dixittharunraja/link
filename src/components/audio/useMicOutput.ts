import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import { reportFailure } from './audioActions';
import type { OutputDevice } from './OutputDeviceDropdown';
import { link } from '../../bridge/link';

// Must stay within the allowlist in check_external_url (src-tauri/src/core/fs_transfer.rs).
const VB_CABLE_URL = 'https://vb-audio.com/Cable/';

// Output names that are a virtual audio cable, which other apps can then use as a microphone.
const VIRTUAL_CABLE_NAMES = ['cable input', 'vb-audio', 'voicemeeter', 'vb-cable'];
const isVirtualCable = (label: string) => VIRTUAL_CABLE_NAMES.some((n) => label.toLowerCase().includes(n));

/**
 * Where a PC plays a received phone mic: its playback devices, preferring a virtual audio cable (which other
 * apps can then record from), and whether one is installed at all. A phone never plays it, so it reports the
 * driver as present and lists nothing.
 */
export function useMicOutput(isMobile: boolean) {
  const linkApi = link;
  const [driverInstalled, setDriverInstalled] = useState<boolean | null>(null);
  const [checking, setChecking] = useState(false);
  // Playback endpoints by their Windows ids; the desktop plays the received mic natively.
  const [devices, setDevices] = useState<OutputDevice[]>([]);
  const [selected, setSelected] = useState('');

  useEffect(() => {
    // Applies to a running session straight away, and to the next one. Nothing is chosen until the
    // device list has loaded, and a running session keeps its output until then.
    if (!isMobile && selected) {
      reportFailure(linkApi.setRemoteMicOutputDevice(selected), (reason) => t('tools.mic.outputFailed', { reason }));
    }
  }, [selected, isMobile, linkApi]);

  const checkDriver = useCallback(async () => {
    if (isMobile) {
      setDriverInstalled(true);
      return;
    }
    setChecking(true);
    try {
      const outputs = (await linkApi.getAudioOutputDevices()) || [];
      setDevices(outputs);
      const cable = outputs.find((d) => isVirtualCable(d.name));
      if (cable) {
        setSelected(cable.id);
      } else if (outputs.length > 0) {
        setSelected((outputs.find((d) => d.isDefault) || outputs[0]).id);
      }
      setDriverInstalled(!!cable);
    } catch (e) {
      console.error('Failed to check audio devices:', e);
      setDriverInstalled(false);
    } finally {
      setChecking(false);
    }
  }, [isMobile, linkApi]);

  useEffect(() => {
    void checkDriver();
  }, [checkDriver]);

  // The WebView ignores target="_blank" links; the system browser opens it.
  const openDriverDownload = () => reportFailure(linkApi.openExternal(VB_CABLE_URL));

  return { driverInstalled, checking, devices, selected, setSelected, checkDriver, openDriverDownload };
}
