import { useClaimGuestRequests } from '../hooks/useGuestRequests';
import React, { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { errorMessage } from '../utils/errors';
import { toast } from '../utils/toast';
import { ScannerModal, ConnectingCard, PrimaryButton } from './ModalDialog';
import { SessionHostQr } from './SessionHostQr';
import { HostFooterBar } from './AudioListenerRow';
import { useHostQrCode } from '../utils/qr';
import { AUDIO_SINK_PORT } from '../utils/ports';
import { collectSubscriptions } from '../utils/subscriptions';
import { mapCloseReasonToError, handleListenerSessionEnd } from '../utils/audio';
import { PeerDevice, PairedSession, upsertPairedSession, removePairedSession } from '../types/peer';
import { GuestRequests, JoinByAddress, PairedSessionList, ReceivingHeader, ToolError, ToolText, VolumeSlider } from './audio/AudioSessionParts';
import { AudioStats, type AudioStatsValues } from './audio/AudioStats';
import { AudioSinkListeners } from './audio/AudioSinkListeners';
import { OutputDeviceDropdown, type OutputDevice } from './audio/OutputDeviceDropdown';
import { addPendingGuest, reportFailure } from './audio/audioActions';
import { useAudioHost } from './audio/useAudioHost';
import { link as linkApi } from '../bridge/link';
import './tooltabs/toolTabs.css';
import '../i18n/en/tools';


interface AudioSinkTabProps {
  peers: Map<string, PeerDevice>;
  localIdentity: { deviceId: string; deviceName: string; ipAddress?: string; ipAddresses?: string[] };
  isMobile: boolean;
}

type ListenerPhase = 'idle' | 'connecting' | 'waiting-pin' | 'listening' | 'rejected';

const AudioSinkTab: React.FC<AudioSinkTabProps> = ({ peers, localIdentity, isMobile }) => {
  // While open, guests' join requests show here rather than app-wide.
  useClaimGuestRequests('audioSink');
  // Host state
  const [outputDevices, setOutputDevices] = useState<OutputDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const host = useAudioHost({
    start: () => linkApi.startAudioSink(selectedDeviceId || undefined),
    end: () => linkApi.endAudioSink(),
    setMuted: (muted) => linkApi.setAudioSinkMuted(muted),
  });
  const { hosting, setHosting, listeners, setListeners, pendingGuests, setPendingGuests, hostError, setHostError, stopped } = host;

  // Listener state
  const [joinIpInput, setJoinIpInput] = useState('');
  const [listenerPhase, setListenerPhase] = useState<ListenerPhase>('idle');
  const [pin, setPin] = useState<string | null>(null);
  const [volume, setVolume] = useState(1);
  // Playback telemetry (latency, buffer, underruns); only the Android listener reports it.
  const [stats, setStats] = useState<AudioStatsValues | null>(null);
  // Shown inline on the connect page: failed joins, rejections and removals.
  const [listenerError, setListenerError] = useState<string | null>(null);
  const [activeHostLabel, setActiveHostLabel] = useState<string | null>(null);
  // Sessions hosted by paired devices that this device has not joined.
  const [pairedSessions, setPairedSessions] = useState<Map<string, PairedSession>>(new Map());
  const [showScannerModal, setShowScannerModal] = useState(false);

  const qrDataUrl = useHostQrCode(hosting, localIdentity, AUDIO_SINK_PORT);

  // Read by the onAudioSinkError handler, which is registered once and would otherwise see the
  // value from mount.
  const hostingRef = useRef(hosting);
  useEffect(() => { hostingRef.current = hosting; }, [hosting]);

  // ScannerModal captures onDecoded when it opens and calls it later, and a session token can
  // arrive in between, so the latest map is read through a ref.
  const pairedSessionsRef = useRef(pairedSessions);
  const peersRef = useRef(peers);
  useEffect(() => { peersRef.current = peers; }, [peers]);
  useEffect(() => { pairedSessionsRef.current = pairedSessions; }, [pairedSessions]);

  useEffect(() => {
    const [events, unsubscribeAll] = collectSubscriptions(linkApi);

    events.onAudioSinkListenerJoined?.((id: string, label: string) => {
      setListeners((prev) => [...prev.filter((l) => l.id !== id), { id, label }]);
      setPendingGuests((prev) => prev.filter((g) => g.connId !== id));
    });
    events.onAudioSinkListenerLeft?.((id: string) => {
      setListeners((prev) => prev.filter((l) => l.id !== id));
      setPendingGuests((prev) => prev.filter((g) => g.connId !== id));
    });
    events.onAudioSinkGuestPinPending?.((connId: string, guestPin: string, remoteAddress: string, deviceName?: string) => {
      addPendingGuest(setPendingGuests, { connId, pin: guestPin, remoteAddress, deviceName });
    });
    events.onAudioSinkPinComputed?.((computedPin: string) => {
      setPin(computedPin);
      setListenerPhase('waiting-pin');
    });
    events.onAudioSinkError?.((message: string) => {
      // One event serves both host and listener; they are mutually exclusive in the UI, so
      // `hosting` decides which panel shows the error.
      if (hostingRef.current) setHostError(message);
      else setListenerError(message);
    });

    events.onAudioSinkPairedSessionStarted?.((deviceId: string, token: string, host: string) => {
      upsertPairedSession(setPairedSessions, peersRef.current, deviceId, token, host);
    });
    events.onAudioSinkPairedSessionEnded?.((deviceId: string) => {
      removePairedSession(setPairedSessions, deviceId);
    });

    events.onAudioSinkStats?.((s) => setStats(s));

    events.onAudioSinkAdmitted?.((hostLabel: string) => {
      if (hostLabel) setActiveHostLabel(hostLabel);
      setListenerPhase('listening');
    });
    // This PC stopped hosting (audio-sink-stopped); the ended event is only ever about a host listened to.
    events.onAudioSinkStopped(stopped);
    events.onAudioSinkEnded?.((reason?: string) => {
      handleListenerSessionEnd(reason, setListenerPhase, setActiveHostLabel, setPin, setListenerError);
    });
    events.onAudioSinkClosed?.((reason: string) => {
      // Returns to the connect page with an inline reason, e.g. a host rejecting the join. On
      // Android a kick also arrives here (LinkAudioSinkClient does not split close codes), so the
      // reason is mapped the same way as in onAudioSinkEnded.
      setListenerPhase('idle');
      setListenerError(mapCloseReasonToError(reason));
      setPin(null);
    });

    // Restores an active session when the tab reopens. Promise.resolve() is needed because `?.()`
    // can yield undefined, and calling .then() on it would throw inside the effect.
    Promise.resolve(linkApi.getAudioSinkStatus()).then((status) => {
      if (status?.hosting) {
        setHosting(true);
        if (status.listeners) setListeners(status.listeners);
      } else if (status?.listening) {
        setListenerPhase('listening');
        if (status.hostLabel) setActiveHostLabel(status.hostLabel);
      }
    }).catch(() => {});

    // Running sessions announce themselves again when they start, so a failed query only delays the list.
    Promise.resolve(linkApi.queryAudioSinkSessions()).catch(() => {});
    if (!isMobile && linkApi.getAudioSinkDevices) {
      linkApi.getAudioSinkDevices().then((devs) => {
        if (Array.isArray(devs)) setOutputDevices(devs);
      }).catch(() => {});
    }

    events.onDeviceDisconnected?.((deviceId: string) => {
      removePairedSession(setPairedSessions, deviceId);
    });

    return unsubscribeAll;
    // The setters come from useAudioHost and never change, so this still runs once per platform.
  }, [isMobile, setHostError, setHosting, setListeners, setPendingGuests, stopped]);

  useEffect(() => {
    // `?.()` does not guard the property read on an undefined linkApi, and a throw here would
    // unmount the whole tree (there is no error boundary).
    // Both platforms play natively: LinkAudioSinkClient.setVolume() on Android, the WASAPI
    // player on Windows (which also keeps the level for later sessions). The slider sends many
    // values while dragged, so a failed one is only logged.
    Promise.resolve(linkApi.setAudioSinkListenerVolume(volume)).catch((err: unknown) =>
      console.warn('Audio Sink volume failed:', errorMessage(err)));
  }, [volume]);

  const switchDevice = (id: string) => {
    setSelectedDeviceId(id);
    reportFailure(linkApi.switchAudioSinkDevice(id || undefined), (reason) => t('tools.audio.switchFailed', { reason }));
  };

  // A join that could not even be sent ends the connecting card with the reason.
  const failJoin = (err: unknown) => {
    setListenerPhase('idle');
    setPin(null);
    setListenerError(t('tools.joinFailed', { reason: errorMessage(err) }));
  };

  const joinAsGuest = async (overrideHost?: string) => {
    const host = (overrideHost || joinIpInput).trim();
    if (!host) return;
    setListenerError(null);
    setListenerPhase('connecting');
    setPin(null);
    setActiveHostLabel(host);
    try {
      await linkApi.joinAudioSinkGuest(host);
    } catch (err) {
      failJoin(err);
    }
  };

  const joinPaired = async (session: PairedSession) => {
    setListenerError(null);
    setListenerPhase('connecting');
    setActiveHostLabel(session.deviceName);
    // A paired join skips the PIN; 'admitted' fires once the host verifies the token.
    removePairedSession(setPairedSessions, session.deviceId);
    try {
      await linkApi.joinAudioSinkPaired(session.host, session.token, session.deviceName);
    } catch (err) {
      failJoin(err);
      // Still hosted, so it stays joinable.
      setPairedSessions((prev) => new Map(prev).set(session.deviceId, session));
    }
  };

  // Joining by a typed IP or scanned QR. Pairing is already the trust decision, so an address that
  // belongs to a paired host with a session token uses the token; unknown hosts get the PIN flow.
  const joinByAddress = (rawHost: string) => {
    // A QR can carry several addresses for the same machine, and only some may be routable.
    const candidates = rawHost.split(',').map((s) => s.trim()).filter(Boolean);
    if (candidates.length === 0) return;

    const paired = Array.from(pairedSessionsRef.current.values()).find((s) => candidates.includes(s.host));
    if (paired) {
      setJoinIpInput(paired.host);
      void joinPaired(paired);
      return;
    }

    setJoinIpInput(candidates[0]);
    void joinAsGuest(rawHost);
  };

  const handleDecodedHost = (host: string) => {
    setShowScannerModal(false);
    joinByAddress(host);
  };

  const leaveListening = async () => {
    try {
      await linkApi.leaveAudioSink();
    } catch (err) {
      toast.error(t('tools.stopFailed', { reason: errorMessage(err) }));
    }
    setListenerPhase('idle');
    setActiveHostLabel(null);
    setPin(null);
    // Re-query sessions so the user can join again straight away.
    Promise.resolve(linkApi.queryAudioSinkSessions()).catch(() => {});
  };

  // Join and host sections are both shown while idle, separated by a divider.
  const showDivider = !hosting && listenerPhase === 'idle';

  return (
    <div className="tt-page">
      {!hosting && (
        <div className="tt-section">
          {listenerPhase === 'idle' && (
            <>
              <ToolText kind="title">{t('tools.joinSession')}</ToolText>
              <PairedSessionList
                sessions={pairedSessions}
                describe={(s) => t('tools.audio.pairedSession', { name: s.deviceName })}
                joinLabel={t('tools.join')}
                onJoin={(s) => void joinPaired(s)}
              />
              <JoinByAddress
                hint={t('tools.audio.joinHint')}
                value={joinIpInput}
                onChange={setJoinIpInput}
                onScan={() => setShowScannerModal(true)}
                onJoin={() => joinByAddress(joinIpInput)}
              />
            </>
          )}

          {(listenerPhase === 'connecting' || listenerPhase === 'waiting-pin') && (
            <ConnectingCard
              targetLabel={activeHostLabel || ''}
              phase={listenerPhase}
              pin={pin}
              onCancel={leaveListening}
              waitingLabel={t('tools.connecting')}
            />
          )}

          {listenerPhase === 'listening' && (
            <div className="tt-receiving-view">
              <ReceivingHeader live label={t('tools.audio.receiving', { name: activeHostLabel ?? '' })} onDisconnect={leaveListening} />
              {stats && <AudioStats stats={stats} />}
              {!isMobile && <VolumeSlider value={volume} max={2} onChange={setVolume} showValue />}
            </div>
          )}

          {listenerPhase !== 'listening' && <ToolError message={listenerError} />}
        </div>
      )}

      {showDivider && <div className="tt-divider tt-divider--flush" />}

      {listenerPhase === 'idle' && (
        <div className="tt-section">
          {!hosting ? (
            <>
              <ToolText kind="title">{t('tools.hostSession')}</ToolText>
              <ToolText kind="hint">{t('tools.audio.hostHint')}</ToolText>
              {isMobile && <ToolText kind="note">{t('tools.audio.androidHint')}</ToolText>}
              <PrimaryButton onClick={host.start} disabled={host.starting}>{host.starting ? t('tools.starting') : t('tools.startSession')}</PrimaryButton>
              <ToolError message={hostError} />
            </>
          ) : (
            <>
              <SessionHostQr
                qrDataUrl={qrDataUrl}
                ipAddress={localIdentity.ipAddress}
                altText={t('tools.audio.qrAlt')}
                subtitle={t('tools.audio.qrSubtitle')}
              />

              {!isMobile && <OutputDeviceDropdown devices={outputDevices} selectedId={selectedDeviceId} onSelect={switchDevice} />}

              <div className="tt-divider tt-divider--spaced" />

              <GuestRequests
                guests={pendingGuests}
                setGuests={setPendingGuests}
                iconType="audio"
                title={t('tools.audio.requestTitle')}
                subtitle={t('tools.audio.requestSubtitle')}
                accept={(id) => linkApi.acceptAudioSinkGuest(id)}
                reject={(id) => linkApi.rejectAudioSinkGuest(id)}
                block={(id) => linkApi.blockAudioSinkGuest(id)}
              />

              <AudioSinkListeners
                listeners={listeners}
                peers={peers}
                error={hostError}
                onKick={(id) => reportFailure(linkApi.kickAudioSinkListener(id))}
                onBlock={(id) => reportFailure(linkApi.blockAudioSinkListener(id))}
              />

              <HostFooterBar muted={host.muted} onToggleMute={host.toggleMute} onLeave={host.end} />
            </>
          )}
        </div>
      )}

      <ScannerModal
        open={showScannerModal}
        onClose={() => setShowScannerModal(false)}
        onDecoded={handleDecodedHost}
        title={t('tools.scanSessionQr')}
      />
    </div>
  );
};

export default AudioSinkTab;
