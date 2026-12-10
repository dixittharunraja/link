import { useEffect } from 'react';
import { collectSubscriptions } from '../utils/subscriptions';
import { IS_TV } from '../utils/platform';
import { CAMERA_UNAVAILABLE_REASON, type RemoteControlSignal } from '../types/link';
import { link as linkApi } from '../bridge/link';


/**
 * Answers a viewer's request to see this phone's screen (or use its camera as a webcam). Only a phone
 * acts as a host here; the PC side is handled natively.
 */
export function useRemoteControlHost() {
  useEffect(() => {
    const [events, unsubscribeAll] = collectSubscriptions(linkApi);

    // Best effort: a viewer that never hears "denied" gives up on its own timeout.
    const deny = (deviceId: string, signal: RemoteControlSignal) => {
      linkApi.sendRemoteControlSignal(deviceId, signal).catch(() => {});
    };

    let isPromptingRemoteControl = false;
    // The viewer this phone shares with. A stop from another device (a PC this phone watches) is about that
    // device's own stream, never this one.
    let sharingWith: string | null = null;
    events.onRemoteControlSignal?.(async (deviceId: string, signal) => {
      console.log('[RemoteControl] Received signal:', signal, 'from:', deviceId);
      if (!signal) return;
      if (signal.type === 'request') {
        if (linkApi.isMobile) {
          if (isPromptingRemoteControl) {
            console.log('[RemoteControl] Prompt already in progress, ignoring duplicate request');
            return;
          }
          if (signal.source === 'camera') {
            // A PC wants to use this phone as a webcam. Unlike screen sharing there is no system
            // consent dialog, so the native side checks this device's own per-device camera
            // permission before opening the camera.
            try {
              const granted = await linkApi.requestCameraHost(deviceId, signal.facing === 'front' ? 'front' : 'back');
              if (granted) sharingWith = deviceId;
              else deny(deviceId, { type: 'denied', reason: 'camera' });
            } catch (err) {
              console.error('[Camera] requestCameraHost error:', err);
              // Allowed, but the camera would not start (Android 14+ refuses it while Link is in the background).
              deny(deviceId, { type: 'denied', reason: CAMERA_UNAVAILABLE_REASON });
            }
            return;
          }
          isPromptingRemoteControl = true;
          // This phone is the host: show the MediaProjection consent dialog, after which
          // LinkRemoteControlServer streams the screen to the requesting peer.
          try {
            console.log('[RemoteControl] Prompting MediaProjection consent on mobile host for', deviceId);
            // Android's background-activity-launch restriction can stop the consent dialog from
            // appearing while the app is not in the foreground, and the native call then never
            // resolves. The timeout releases isPromptingRemoteControl so later requests are not
            // ignored forever; it is kept short because the viewer's retries are only honoured
            // once this attempt is given up.
            // On a TV the dialog is answered with the remote's D-pad (pick "Entire screen", then Start), which
            // takes far longer than a tap. 15 seconds expired first, the viewer showed "disconnected", and only a
            // retry (when the user was ready for the dialog) worked. Kept below the viewer's 45 second give-up.
            let timer: ReturnType<typeof setTimeout> | undefined;
            const timeout = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), IS_TV ? 40000 : 15000); });
            const granted = await Promise.race([
              linkApi.requestRemoteControlHost(deviceId) ?? Promise.resolve(false),
              timeout,
            ]).finally(() => clearTimeout(timer));
            console.log('[RemoteControl] MediaProjection consent result:', granted);
            if (granted) {
              sharingWith = deviceId;
            } else {
              deny(deviceId, { type: 'denied' });
            }
            // LinkRemoteControlServer keeps streaming until stopRemoteControlHost() is called.
          } catch (err) {
            console.error('[RemoteControl] requestRemoteControlHost error:', err);
            deny(deviceId, { type: 'denied' });
          } finally {
            isPromptingRemoteControl = false;
          }
        }
      } else if (signal.type === 'stop') {
        if (linkApi.isMobile && (sharingWith === null || sharingWith === deviceId)) {
          sharingWith = null;
          isPromptingRemoteControl = false;
          // Best effort: the stream also ends when the viewer disconnects.
          linkApi.stopRemoteControlHost().catch(() => {});
        }
      }
    });

    return unsubscribeAll;
  }, []);
}
