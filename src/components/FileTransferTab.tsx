import { useClaimGuestRequests } from '../hooks/useGuestRequests';
import React, { useState } from 'react';
import { ScannerModal, ConnectingCard, PendingGuestsModal } from './ModalDialog';
import { t } from '../i18n';
import { portalView } from './transfer/portalState';
import { portalAddresses } from './transfer/portalAddresses';
import { usePortal } from './transfer/usePortal';
import { usePortalQr } from './transfer/usePortalQr';
import ConnectPanel from './transfer/ConnectPanel';
import ReceivePanel from './transfer/ReceivePanel';
import SessionView from './transfer/SessionView';
import WebSharePanel from './transfer/WebSharePanel';
import '../i18n/en/files';
import './transfer/transfer.css';

interface FileTransferTabProps {
  isMobile: boolean;
  localIdentity: { deviceId: string; deviceName: string; ipAddress?: string; ipAddresses?: string[] };
  // Files shared in from another app's share sheet (content:// URIs); staged like picked files, once.
  incomingFiles?: string[];
  onIncomingFilesHandled?: () => void;
}

/**
 * The file-transfer tool. Idle, it receives (QR code and address) and offers to connect to another device or to
 * share with a browser; then it shows the connecting card, guests asking to join, and the connected session.
 * State and requests live in usePortal (see transfer/portalState.ts).
 */
const FileTransferTab: React.FC<FileTransferTabProps> = ({ isMobile, localIdentity, incomingFiles, onIncomingFilesHandled }) => {
  // While open, portal requests show here, where the save folder is chosen.
  useClaimGuestRequests('portal');
  const portal = usePortal({ isMobile, incomingFiles, onIncomingFilesHandled });
  const { state } = portal;
  const [address, setAddress] = useState('');
  const [scanning, setScanning] = useState(false);

  const addresses = portalAddresses(localIdentity);
  const qrDataUrl = usePortalQr(state.receiving, state.webMode, localIdentity, state.port, addresses[0]);
  const view = portalView(state);

  const connectTo = (host: string) => {
    setAddress(host);
    void portal.connect(host);
  };

  return (
    <div className="ftx-root">
      {view.isIdle && (
        <div className="fx-split-container">
          <div className="fx-split">
            <ReceivePanel
              webMode={state.webMode}
              receiving={state.receiving}
              receiveError={state.receiveError}
              stoppedIdle={state.stoppedIdle}
              qrDataUrl={qrDataUrl}
              addresses={addresses}
              primaryAddress={localIdentity?.ipAddress || '127.0.0.1'}
              port={state.port}
              onStart={() => void portal.startReceiving()}
            />
            <div className="fx-split-divider" />
            {state.webMode ? (
              <WebSharePanel
                files={state.pickedFiles}
                onStop={portal.toggleWebMode}
                onPick={portal.pickFiles}
                onRemove={portal.removeFile}
                onDrop={portal.handleDrop}
              />
            ) : (
              <ConnectPanel
                address={address}
                onAddressChange={setAddress}
                sendError={state.sendError}
                webMode={state.webMode}
                onScan={() => setScanning(true)}
                onConnect={() => connectTo(address)}
                onToggleWebMode={portal.toggleWebMode}
                onDrop={portal.handleDrop}
              />
            )}
          </div>
        </div>
      )}

      <PendingGuestsModal
        guests={state.pendingGuests}
        title={t('files.transfer.requestTitle')}
        iconType="portal"
        subtitle={t('files.transfer.requestSubtitle')}
        onAccept={(connId) => portal.answerGuest(connId, 'accept')}
        onReject={(connId) => portal.answerGuest(connId, 'reject')}
        onBlock={(connId) => portal.answerGuest(connId, 'block')}
      />

      {view.isConnecting && (
        <ConnectingCard targetLabel={address} phase={state.senderPhase} pin={state.pin} onCancel={portal.cancelSend} />
      )}

      {view.isConnected && (
        <SessionView
          state={state}
          onDisconnect={portal.disconnect}
          onPick={portal.pickFiles}
          onRemove={portal.removeFile}
          onDrop={portal.handleDrop}
          onDownload={portal.requestDownload}
          onDownloadAll={portal.downloadAll}
        />
      )}

      <ScannerModal
        open={scanning}
        onClose={() => setScanning(false)}
        onDecoded={(host) => {
          setScanning(false);
          connectTo(host);
        }}
        title={t('files.transfer.scanTitle')}
      />
    </div>
  );
};

export default FileTransferTab;
