import React from 'react';
import { formatBytes, t } from '../../i18n';
import type { PortalState } from './portalState';
import PortalProgress from './PortalProgress';
import { AddFilesButtons, StagedFileList } from './StagedFiles';
import '../../i18n/en/files';
import './transfer.css';

interface SessionViewProps {
  state: PortalState;
  onDisconnect: () => void;
  onPick: (mode: 'file' | 'directory') => void;
  onRemove: (localPath: string) => void;
  onDrop: (e: React.DragEvent) => void;
  onDownload: (fileId: string) => void;
  onDownloadAll: () => void;
}

/** The files this device offers the peer, a drop zone to add more, and the file being sent. */
const SharedFilesColumn: React.FC<Pick<SessionViewProps, 'state' | 'onPick' | 'onRemove' | 'onDrop'>> = ({ state, onPick, onRemove, onDrop }) => {
  const { pickedFiles, senderPhase, currentFile, sendProgress } = state;
  return (
    <div className="fx-split-col ftx-col">
      <div className="ftx-section-title">{t('files.transfer.yourFiles', { count: pickedFiles.length })}</div>

      <div className="ftx-dropzone" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        <div className="ftx-drag-hint">{t('files.transfer.dragHere')}</div>
        <AddFilesButtons onPick={onPick} compact />
      </div>

      {pickedFiles.length > 0 && <StagedFileList files={pickedFiles} onRemove={onRemove} session />}

      {senderPhase === 'sending' && currentFile && (
        <PortalProgress
          label={t('files.uploading', { name: currentFile.name })}
          name={currentFile.name}
          done={sendProgress?.sent ?? 0}
          total={sendProgress?.total ?? 0}
          startedAt={currentFile.startedAt}
          started={!!sendProgress}
        />
      )}
    </div>
  );
};

/** What the peer offers, each with Download, the file arriving now, and what has arrived. */
const PeerFilesColumn: React.FC<Pick<SessionViewProps, 'state' | 'onDownload' | 'onDownloadAll'>> = ({ state, onDownload, onDownloadAll }) => {
  const { peerFiles, incoming, downloadingFileId, receivedPaths } = state;
  return (
    <div className="fx-split-col ftx-col">
      <div className="ftx-row-between">
        <div className="ftx-section-title">{t('files.transfer.fromPeer', { count: peerFiles.length })}</div>
        {peerFiles.length > 1 && (
          <button type="button" onClick={onDownloadAll} className="ftx-link-btn">{t('files.transfer.downloadAll')}</button>
        )}
      </div>

      {incoming && (
        <PortalProgress
          label={t('files.downloading', { name: incoming.name })}
          name={incoming.name}
          done={incoming.received}
          total={incoming.size}
          startedAt={incoming.startedAt}
        />
      )}

      {peerFiles.length === 0 ? (
        <div className="ftx-peer-empty">{t('files.transfer.peerNoFiles')}</div>
      ) : (
        <div className="ftx-peer-list">
          {peerFiles.map((file) => {
            const busy = downloadingFileId === file.id || incoming?.name === file.name;
            return (
              <div key={file.id} className="ftx-peer-item">
                <div className="ftx-grow">
                  <div className="truncate ftx-peer-name" title={file.name}>{file.name}</div>
                  <div className="ftx-small-muted">{formatBytes(file.size)}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onDownload(file.id)}
                  aria-label={t('files.downloadNamed', { name: file.name })}
                  disabled={busy}
                  className="ftx-download-btn"
                >
                  {busy ? t('files.transfer.downloadingShort') : t('files.download')}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {receivedPaths.length > 0 && (
        <div className="ftx-received">
          <div className="ftx-received-title">{t('files.transfer.downloadedFiles')}</div>
          <div className="ftx-received-list">
            {receivedPaths.map((p) => (
              <div key={p} className="truncate ftx-received-item" title={p}>
                <span aria-hidden="true">✓ </span>{p.split(/[\\/]/).pop()}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

/** A connected session, hosted or joined: who it is with, Disconnect, and the files going each way. */
const SessionView: React.FC<SessionViewProps> = (props) => {
  const { state, onDisconnect } = props;
  const peerName = state.connectedDevice?.deviceName || state.senderPeerName || t('files.transfer.peer');
  return (
    <div className="ftx-session">
      <div className="ftx-session-head">
        <div className="ftx-min0">
          <h3 className="truncate ftx-session-title" role="status">{t('files.transfer.connectedWith', { name: peerName })}</h3>
          {state.sendError && <div role="alert" className="ftx-session-error">{state.sendError}</div>}
        </div>
        <button type="button" onClick={onDisconnect} className="ftx-disconnect">{t('files.transfer.disconnect')}</button>
      </div>

      <div className="fx-split-container">
        <div className="fx-split">
          <SharedFilesColumn {...props} />
          <div className="fx-split-divider" />
          <PeerFilesColumn {...props} />
        </div>
      </div>
    </div>
  );
};

export default SessionView;
