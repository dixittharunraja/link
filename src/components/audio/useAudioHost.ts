import { useCallback, useState } from 'react';
import { t } from '../../i18n';
import type { AudioListener, StartResult } from '../../types/link';
import { errorMessage } from '../../utils/errors';
import { toast } from '../../utils/toast';
import type { PendingAudioGuest } from './audioActions';

interface AudioHostApi {
  start: () => Promise<StartResult | undefined> | undefined;
  end: () => Promise<unknown> | undefined;
  setMuted: (muted: boolean) => Promise<unknown> | undefined;
  /** The message for a start the native side refused outright (the call rejected); `tools.startFailed` otherwise. */
  startRejected?: (reason: string) => string;
}

/**
 * The host side of an audio tool (Audio Sink, Remote Mic): starting and ending the session, who is
 * listening, who is waiting to be let in, and the mute switch. Every native call is awaited and a failure is
 * shown: a failed start inline, a failed stop or mute as a notice (the mute is also put back).
 */
export function useAudioHost(api: AudioHostApi) {
  const [hosting, setHosting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [listeners, setListeners] = useState<AudioListener[]>([]);
  const [pendingGuests, setPendingGuests] = useState<PendingAudioGuest[]>([]);
  const [hostError, setHostError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);

  const start = async () => {
    if (starting) return;
    setStarting(true);
    setHostError(null);
    try {
      const result = await api.start();
      if (result?.started) {
        setHosting(true);
      } else {
        setHostError(t('tools.startFailed', { reason: result?.error || t('common.errorTitle') }));
      }
    } catch (err) {
      const reason = errorMessage(err);
      setHostError(api.startRejected ? api.startRejected(reason) : t('tools.startFailed', { reason }));
    } finally {
      setStarting(false);
    }
  };

  // Back to the start page: after a stop from here, or when the native side stopped hosting by itself.
  const stopped = useCallback(() => {
    setHosting(false);
    setListeners([]);
    setPendingGuests([]);
    setMuted(false);
  }, []);

  // The session is treated as ended even if the stop failed: the tool shows its start page again.
  const end = async () => {
    try {
      await api.end();
    } catch (err) {
      toast.error(t('tools.stopFailed', { reason: errorMessage(err) }));
    }
    stopped();
  };

  // Shown as muted at once; put back if it could not be applied.
  const toggleMute = async () => {
    const next = !muted;
    setMuted(next);
    try {
      await api.setMuted(next);
    } catch (err) {
      setMuted(!next);
      toast.error(t('tools.actionFailed', { reason: errorMessage(err) }));
    }
  };

  return {
    hosting, setHosting, starting, start, end, stopped,
    listeners, setListeners, pendingGuests, setPendingGuests,
    hostError, setHostError, muted, toggleMute,
  };
}
