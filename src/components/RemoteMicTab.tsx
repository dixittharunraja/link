import { useClaimGuestRequests } from '../hooks/useGuestRequests';
import React, { useEffect, useId, useRef, useState } from 'react';
import { t } from '../i18n';
import { errorMessage } from '../utils/errors';
import { toast } from '../utils/toast';
import { ScannerModal, ConnectingCard, PrimaryButton } from './ModalDialog';
import { AudioListenerRow, HostFooterBar } from './AudioListenerRow';
import { CustomSelect } from './CustomSelect';
import { useHostQrCode } from '../utils/qr';
import { REMOTE_MIC_PORT } from '../utils/ports';
import { collectSubscriptions } from '../utils/subscriptions';
import { mapCloseReasonToError, handleListenerSessionEnd } from '../utils/audio';
import { PeerDevice, PairedSession, upsertPairedSession, removePairedSession } from '../types/peer';
import { GuestRequests, JoinByAddress, PairedSessionList, ReceivingHeader, ToolError, ToolText, VolumeSlider } from './audio/AudioSessionParts';
import { DeviceTypeIcon } from './audio/DeviceTypeIcon';
import { MicDriverNotice, MicHostQr } from './audio/RemoteMicParts';
import { useMicOutput } from './audio/useMicOutput';
import { addPendingGuest, reportFailure } from './audio/audioActions';
import { useAudioHost } from './audio/useAudioHost';
import { link as linkApi } from '../bridge/link';
import './tooltabs/toolTabs.css';
import '../i18n/en/tools';


interface RemoteMicTabProps {
  peers: Map<string, PeerDevice>;
  localIdentity: { deviceId: string; deviceName: string; ipAddress?: string; ipAddresses?: string[] };
  isMobile: boolean;
}

const RemoteMicTab: React.FC<RemoteMicTabProps> = ({ peers, localIdentity, isMobile }) => {
  useClaimGuestRequests('remoteMic');
  const output = useMicOutput(isMobile);

  // Host state (sends this device's microphone)
  const host = useAudioHost({
    start: () => linkApi.startRemoteMic(),
    end: () => linkApi.endRemoteMic(),
    setMuted: (muted) => linkApi.setRemoteMicMuted(muted),
    // Android 14+ refuses a microphone service started while Link is in the background.
    startRejected: (reason) => t('tools.mic.startRejected', { reason }),
  });
  const { hosting, setHosting, listeners, setListeners, pendingGuests, setPendingGuests, hostError, setHostError } = host;
  const qrDataUrl = useHostQrCode(hosting, localIdentity, REMOTE_MIC_PORT);

  // Listener state (plays to a virtual cable or speaker)
  const [joinIpInput, setJoinIpInput] = useState('');
  const [showScannerModal, setShowScannerModal] = useState(false);
  const [listenerPhase, setListenerPhase] = useState<'idle' | 'connecting' | 'waiting-pin' | 'listening'>('idle');
  const [volume, setVolume] = useState(1);
  const [listenerError, setListenerError] = useState<string | null>(null);
  const [activeHostLabel, setActiveHostLabel] = useState<string | null>(null);
  const [pin, setPin] = useState<string | null>(null);

  // Paired devices currently hosting a Remote Mic session.
  const [pairedSessions, setPairedSessions] = useState<Map<string, PairedSession>>(new Map());

  // Read by the session-started handler, which is registered once per mount.
  const peersRef = useRef(peers);
  useEffect(() => { peersRef.current = peers; }, [peers]);

  useEffect(() => {
    const [events, unsubscribeAll] = collectSubscriptions(linkApi);

    events.onRemoteMicGuestPinPending?.((connId: string, guestPin: string, remoteAddress: string, deviceName?: string) => {
      addPendingGuest(setPendingGuests, { connId, pin: guestPin, remoteAddress, deviceName });
    });
    events.onRemoteMicListenerJoined?.((connId: string, label: string) => {
      setListeners((prev) => [...prev.filter((l) => l.id !== connId), { id: connId, label }]);
      setPendingGuests((prev) => prev.filter((g) => g.remoteAddress !== label && g.connId !== connId));
    });
    events.onRemoteMicListenerLeft?.((connId: string) => {
      setListeners((prev) => prev.filter((l) => l.id !== connId));
    });
    events.onRemoteMicError?.((message: string) => {
      setHostError(message);
      setListenerError(message);
    });

    events.onRemoteMicPairedSessionStarted?.((deviceId: string, token: string, host: string) => {
      upsertPairedSession(setPairedSessions, peersRef.current, deviceId, token, host);
    });
    events.onRemoteMicPairedSessionEnded?.((deviceId: string) => {
      removePairedSession(setPairedSessions, deviceId);
    });

    events.onRemoteMicPinComputed?.((computedPin: string) => {
      setPin(computedPin);
      setListenerPhase('waiting-pin');
    });
    events.onRemoteMicAdmitted?.(() => {
      setListenerPhase('listening');
      setPin(null);
    });
    events.onRemoteMicEnded?.((reason?: string) => {
      handleListenerSessionEnd(reason, setListenerPhase, setActiveHostLabel, setPin, setListenerError);
    });
    events.onRemoteMicClosed?.((reason: string) => {
      // Always back to idle, including a rejection while connecting or waiting for the PIN, so the
      // connect screen shows the reason instead of a stuck connecting card.
      setListenerPhase('idle');
      setListenerError(mapCloseReasonToError(reason));
      setPin(null);
    });

    // Restores an active session. Promise.resolve() is needed because `?.()` can yield undefined,
    // and calling .then() on it would throw inside the effect.
    Promise.resolve(linkApi.getRemoteMicStatus()).then((status) => {
      if (status?.hosting) {
        setHosting(true);
        if (status.listeners) setListeners(status.listeners);
      } else if (status?.streaming) {
        setListenerPhase('listening');
      }
    }).catch(() => {});

    events.onDeviceDisconnected?.((deviceId: string) => {
      removePairedSession(setPairedSessions, deviceId);
    });

    // Running sessions announce themselves again when they start, so a failed query only delays the list.
    Promise.resolve(linkApi.queryRemoteMicSessions()).catch(() => {});
    return () => {
      unsubscribeAll();
    };
    // The setters come from useAudioHost and never change, so this runs once.
  }, [setHostError, setHosting, setListeners, setPendingGuests]);

  useEffect(() => {
    if (isMobile) return;
    // The slider sends many values while dragged, so a failed one is only logged.
    Promise.resolve(linkApi.setRemoteMicVolume(volume)).catch((err: unknown) =>
      console.warn('Remote Mic volume failed:', errorMessage(err)));
  }, [volume, isMobile]);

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
    setActiveHostLabel(host);
    setPin(null);
    try {
      await linkApi.joinRemoteMicGuest(host);
    } catch (err) {
      failJoin(err);
    }
  };

  const handleDecodedHost = (rawText: string) => {
    let host = rawText.trim();
    if (host.startsWith('link:')) {
      const parts = host.split(':');
      if (parts.length >= 2) host = parts[1];
    }
    setJoinIpInput(host);
    setShowScannerModal(false);
    void joinAsGuest(host);
  };

  const joinPaired = async (session: PairedSession) => {
    setListenerError(null);
    setListenerPhase('connecting');
    setActiveHostLabel(session.deviceName);
    setPin(null);
    removePairedSession(setPairedSessions, session.deviceId);
    try {
      await linkApi.joinRemoteMicPaired(session.host, session.token);
    } catch (err) {
      failJoin(err);
      // Still hosted, so it stays joinable.
      setPairedSessions((prev) => new Map(prev).set(session.deviceId, session));
    }
  };

  const leaveListening = async () => {
    try {
      await linkApi.leaveRemoteMic();
    } catch (err) {
      toast.error(t('tools.stopFailed', { reason: errorMessage(err) }));
    }
    setListenerPhase('idle');
    setActiveHostLabel(null);
    setPin(null);
    Promise.resolve(linkApi.queryRemoteMicSessions()).catch(() => {});
  };

  const outputLabelId = useId();

  return (
    <div className="tt-page">
      {/* Listening is desktop-only: Android has no system-wide virtual microphone for other
          apps to use a received stream. */}
      {!isMobile && !hosting && (
        <div className="tt-section">
          {listenerPhase === 'idle' && (
            <PairedSessionList
              sessions={pairedSessions}
              describe={(s) => t('tools.mic.pairedSession', { name: s.deviceName })}
              joinLabel={t('tools.mic.joinStream')}
              onJoin={(s) => void joinPaired(s)}
            />
          )}

          {output.driverInstalled === false && (
            <MicDriverNotice checking={output.checking} onDownload={output.openDriverDownload} onVerify={() => void output.checkDriver()} />
          )}

          <div role="group" aria-labelledby={outputLabelId} className="tt-output">
            <div id={outputLabelId} className="tt-caps-label">{t('tools.mic.outputDevice')}</div>
            <CustomSelect
              ariaLabel={t('tools.mic.outputDevice')}
              value={output.selected}
              onChange={output.setSelected}
              options={output.devices.map((d) => ({
                value: d.id,
                label: d.isDefault ? t('tools.audio.defaultSuffix', { name: d.name }) : d.name,
              }))}
              style={{ width: '100%' }}
            />
          </div>

          {listenerPhase === 'idle' && (
            <JoinByAddress
              hint={t('tools.mic.joinHint')}
              value={joinIpInput}
              onChange={setJoinIpInput}
              onScan={() => setShowScannerModal(true)}
              onJoin={() => void joinAsGuest()}
            />
          )}
          {(listenerPhase === 'connecting' || listenerPhase === 'waiting-pin') && (
            <ConnectingCard targetLabel={activeHostLabel || ''} phase={listenerPhase} pin={pin} onCancel={leaveListening} />
          )}
          {listenerPhase === 'listening' && (
            <div className="tt-receiving-view">
              <ReceivingHeader label={t('tools.mic.receiving', { name: activeHostLabel ?? '' })} onDisconnect={leaveListening} />
              {/* Above 1 boosts a quiet phone mic (the native player applies the gain); too much will distort. */}
              <VolumeSlider value={volume} max={3} onChange={setVolume} />
            </div>
          )}
          {listenerPhase !== 'listening' && <ToolError message={listenerError} />}
        </div>
      )}

      {/* Hosting is phone-only: a PC's mic sent to a phone could only play through its
          speaker, while a PC listener can route a phone's mic into a virtual audio cable. */}
      {isMobile && listenerPhase === 'idle' && (
        <div className="tt-section">
          {!hosting ? (
            <>
              <ToolText kind="title">{t('tools.mic.host')}</ToolText>
              <ToolText kind="hint">{t('tools.mic.hostHint')}</ToolText>
              <PrimaryButton onClick={host.start} disabled={host.starting}>{host.starting ? t('tools.starting') : t('tools.startSession')}</PrimaryButton>
              <ToolError message={hostError} />
            </>
          ) : (
            <>
              <MicHostQr qrDataUrl={qrDataUrl} ipAddress={localIdentity.ipAddress} />
              <div className="tt-divider tt-divider--spaced" />

              <GuestRequests
                guests={pendingGuests}
                setGuests={setPendingGuests}
                iconType="mic"
                title={t('tools.mic.requestTitle')}
                subtitle={t('tools.mic.requestSubtitle')}
                accept={(id) => linkApi.acceptRemoteMicGuest(id)}
                reject={(id) => linkApi.rejectRemoteMicGuest(id)}
                block={(id) => linkApi.blockRemoteMicGuest(id)}
              />

              {listeners.length === 0 && pendingGuests.length === 0 && (
                <div role="status" className="tt-waiting">{t('tools.mic.waiting')}</div>
              )}

              {listeners.length > 0 && (
                <div className="tt-list tt-list--full">
                  {listeners.map((l) => (
                    <AudioListenerRow
                      key={l.id}
                      label={l.label}
                      iconBg="color-mix(in srgb, var(--accent-solid) 10%, transparent)"
                      iconColor="var(--accent-color)"
                      icon={<DeviceTypeIcon deviceType="desktop" />}
                      onKick={() => reportFailure(linkApi.kickRemoteMicListener(l.id))}
                      onBlock={() => reportFailure(linkApi.blockRemoteMicListener(l.id))}
                    />
                  ))}
                </div>
              )}

              <ToolError message={hostError} small />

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

export default RemoteMicTab;
