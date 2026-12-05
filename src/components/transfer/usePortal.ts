import { useEffect, useReducer, useRef } from 'react';
import type React from 'react';
import type { PortalFile } from '../../types/link';
import { toast } from '../../utils/toast';
import { t, type MessageKey } from '../../i18n';
import { errorText } from '../files/fileTypes';
import { filesFromUris, initialPortalState, portalReducer } from './portalState';
import { usePortalEvents } from './usePortalEvents';
import { link as linkApi } from '../../bridge/link';
import '../../i18n/en/files';


/** A toast for a failed portal request, with the reason. */
const notifyFailure = (key: MessageKey) => (err: unknown) => {
  toast.error(t(key, { reason: errorText(err) }));
};

interface PortalOptions {
  isMobile: boolean;
  /** Files shared in from another app's share sheet (content:// URIs); staged like picked files, once. */
  incomingFiles?: string[];
  onIncomingFilesHandled?: () => void;
}

/**
 * The file-transfer tool's state and the requests it makes. Every request is awaited, and a failure lands where the
 * user is looking: the receive panel, the send error, or a toast.
 */
export function usePortal({ isMobile, incomingFiles, onIncomingFilesHandled }: PortalOptions) {
  const [state, dispatch] = useReducer(portalReducer, initialPortalState);
  usePortalEvents(dispatch);

  const startReceiving = async (webMode: boolean = state.webMode) => {
    dispatch({ type: 'receiveStarting' });
    try {
      const result = await linkApi.startPortalReceive(webMode);
      if (result?.started) dispatch({ type: 'receiveStarted', port: result.port });
      else dispatch({ type: 'receiveFailed', error: result?.error || t('files.transfer.receiveFailedGeneric') });
    } catch (err) {
      dispatch({ type: 'receiveFailed', error: errorText(err) });
    }
  };

  // The mount effect below starts the receiver once; it calls through this so it is not torn down and restarted
  // whenever the function is recreated.
  const startReceivingRef = useRef(startReceiving);
  useEffect(() => { startReceivingRef.current = startReceiving; });

  // Reopening the tool must not restart a portal that is already running (a Web Portal restarted as the plain
  // receiver would silently end it): ask first, take back its state, then start in the mode it is already in.
  useEffect(() => {
    let active = true;
    void (async () => {
      const status = await Promise.resolve(linkApi.getPortalStatus()).catch(() => undefined);
      if (!active) return;
      if (status) dispatch({ type: 'statusRestored', status });
      dispatch({ type: 'stagedReady' });
      await startReceivingRef.current(!!status?.webMode);
    })();
    return () => { active = false; };
  }, []);

  // Keeps the native side's offered file list in sync, so it is sent to the peer. It is sent again whenever the
  // portal (re)starts (switching to or from the Web Portal starts a new server, which begins with an empty list)
  // and once the running portal has been asked what it already shared.
  const { pickedFiles, stagedReady, receiving, webMode, port } = state;
  useEffect(() => {
    if (!stagedReady || !receiving) return;
    const files = pickedFiles.map((f) => ({ name: f.relPath, localPath: f.localPath }));
    Promise.resolve(linkApi.setPortalDownloads(files)).catch(notifyFailure('files.transfer.shareFailed'));
  }, [pickedFiles, stagedReady, receiving, webMode, port]);

  const onIncomingFilesHandledRef = useRef(onIncomingFilesHandled);
  useEffect(() => { onIncomingFilesHandledRef.current = onIncomingFilesHandled; }, [onIncomingFilesHandled]);

  // Files handed over by the share sheet join the staged files, the same as ones picked here.
  useEffect(() => {
    if (!incomingFiles || incomingFiles.length === 0) return;
    dispatch({ type: 'filesAdded', files: filesFromUris(incomingFiles) });
    onIncomingFilesHandledRef.current?.();
  }, [incomingFiles]);

  const toggleWebMode = async () => {
    const next = !state.webMode;
    dispatch({ type: 'setWebMode', webMode: next });
    try {
      await linkApi.endPortalReceive();
    } catch {
      // Nothing left to end; starting the new portal below reports any real problem in the receive panel.
    }
    dispatch({ type: 'receiveEnded' });
    await startReceiving(next);
  };

  const connect = async (host: string) => {
    if (!host) return;
    dispatch({ type: 'connecting' });
    try {
      await linkApi.joinPortalGuest(host, state.pickedFiles);
    } catch (err) {
      dispatch({ type: 'sendFailed', error: t('files.transfer.connectFailed', { reason: errorText(err) }) });
    }
  };

  const cancelSend = async () => {
    dispatch({ type: 'sendCancelled' });
    await Promise.resolve(linkApi.leavePortalSend()).catch(notifyFailure('files.transfer.disconnectFailed'));
  };

  const disconnect = async () => {
    const device = state.connectedDevice;
    if (device) {
      dispatch({ type: 'hostDisconnected' });
      await Promise.resolve(linkApi.disconnectPortalConnection(device.connId)).catch(notifyFailure('files.transfer.disconnectFailed'));
    } else {
      dispatch({ type: 'senderLeft' });
      await Promise.resolve(linkApi.leavePortalSend()).catch(notifyFailure('files.transfer.disconnectFailed'));
    }
  };

  /** Answers a guest waiting at the PIN prompt. */
  const answerGuest = async (connId: string, answer: 'accept' | 'reject' | 'block') => {
    dispatch({ type: 'guestResolved', connId });
    const request = answer === 'accept' ? linkApi.acceptPortalGuest : answer === 'reject' ? linkApi.rejectPortalGuest : linkApi.blockPortalGuest;
    await Promise.resolve(request?.(connId)).catch(notifyFailure('files.transfer.guestFailed'));
  };

  /** Where downloads go: a folder the user picks on a computer (null when they cancel), Downloads on a phone. */
  const chooseSaveDir = async (): Promise<{ dir?: string } | null> => {
    if (isMobile) return {};
    try {
      const picked = await linkApi.pickPortalSaveDir();
      return picked ? { dir: picked } : null;
    } catch (err) {
      notifyFailure('files.downloadFailed')(err);
      return null;
    }
  };

  const requestDownload = async (fileId: string) => {
    const target = await chooseSaveDir();
    if (!target) return;
    dispatch({ type: 'downloadRequested', fileId });
    try {
      await linkApi.requestPortalDownload(fileId, target.dir);
    } catch (err) {
      dispatch({ type: 'downloadFailed' });
      notifyFailure('files.downloadFailed')(err);
    }
  };

  const downloadAll = async () => {
    if (state.peerFiles.length === 0) return;
    const target = await chooseSaveDir();
    if (!target) return;
    await Promise.all(state.peerFiles.map((file) => linkApi.requestPortalDownload(file.id, target.dir)))
      .catch(notifyFailure('files.downloadFailed'));
  };

  const pickFiles = async (mode: 'file' | 'directory') => {
    try {
      // A phone's picker returns content:// URIs and has no folder mode; a computer's returns staged files.
      const picked: (string | PortalFile)[] = (await (isMobile ? linkApi.pickPortalFiles() : linkApi.pickPortalFiles(mode))) ?? [];
      const files = isMobile
        ? filesFromUris(picked.filter((u): u is string => typeof u === 'string'))
        : picked.filter((f): f is PortalFile => typeof f !== 'string');
      if (files.length > 0) dispatch({ type: 'filesAdded', files });
    } catch (err) {
      notifyFailure('files.transfer.pickFailed')(err);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (isMobile) return;
    // The desktop WebView exposes the file's location as a non-standard `path`.
    const files = Array.from(e.dataTransfer.files).map((f: File & { path?: string }) => ({ localPath: f.path || f.name, relPath: f.name }));
    if (files.length > 0) dispatch({ type: 'filesAdded', files });
  };

  const removeFile = (localPath: string) => dispatch({ type: 'fileRemoved', localPath });

  return {
    state,
    startReceiving,
    toggleWebMode,
    connect,
    cancelSend,
    disconnect,
    answerGuest,
    requestDownload,
    downloadAll,
    pickFiles,
    handleDrop,
    removeFile,
  };
}
