import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import { errorText, type FsEntry } from './fileTypes';
import { toast } from '../../utils/toast';
import { t } from '../../i18n';
import { transferSpeed, type SpeedStart } from './transferSpeed';
import { link as linkApi } from '../../bridge/link';
import '../../i18n/en/files';


export interface TransferProgressInfo {
  transferId: string;
  direction: 'download' | 'upload';
  name: string;
  transferred: number;
  total: number;
}


interface TransferDeps {
  deviceId: string;
  currentPath: string | null;
  setLoading: (loading: boolean) => void;
  loadDirectory: (path: string) => void;
}

/**
 * Downloads, uploads and document opens for one device. They run one at a time; the active one's
 * progress comes from throttled events (src-tauri/src/core/fs_transfer.rs).
 */
export function useFileTransfers({ deviceId, currentPath, setLoading, loadDirectory }: TransferDeps) {
  const [downloadingFile, setDownloadingFile] = useState<string | null>(null);
  // Progress of the active transfer; downloads and uploads here run one at a time.
  const [transferProgress, setTransferProgress] = useState<TransferProgressInfo | null>(null);
  const transferStartRef = useRef<SpeedStart | null>(null);

  // Throttled progress events from src-tauri/src/core/fs_transfer.rs, filtered to this device.
  useEffect(() => {
    if (!linkApi.onFsTransferProgress) return;
    return linkApi.onFsTransferProgress((info) => {
      if (info.deviceId !== deviceId) return;
      if (!transferStartRef.current) transferStartRef.current = { time: Date.now(), bytes: info.transferred };
      setTransferProgress({
        transferId: info.transferId,
        direction: info.direction,
        name: info.path.split(/[\\/]/).pop() || info.path,
        transferred: info.transferred,
        total: info.total,
      });
    });
  }, [deviceId]);

  /** Clears the transfer state once a transfer ends, whichever way. */
  const finishTransfer = () => {
    setDownloadingFile(null);
    setTransferProgress(null);
    transferStartRef.current = null;
  };

  // Documents go through a read-only temp copy (see DOCUMENT_RE) rather than streaming.
  const openDocument = useCallback(async (item: FsEntry) => {
    try {
      setDownloadingFile(item.path);
      transferStartRef.current = null;
      await linkApi.fsOpenDocument(deviceId, item.path);
    } catch (err) {
      toast.error(t('files.openFailed', { reason: errorText(err) }));
    } finally {
      setDownloadingFile(null);
      setTransferProgress(null);
      transferStartRef.current = null;
    }
  }, [deviceId]);

  // A stable identity, because FileRow and FileCell are memoized.
  const handleDownload = useCallback(async (item: FsEntry) => {
    try {
      // A folder asks for a parent directory and appends its own name; a file asks for a full path.
      let localPath: string | null;
      if (item.isDirectory) {
        const parentDir = await linkApi.fsPickSaveDirectory();
        localPath = parentDir ? `${parentDir}/${item.name}` : null;
      } else {
        localPath = await linkApi.fsPickSavePath(item.name);
      }
      if (!localPath) return;

      setDownloadingFile(item.path);
      transferStartRef.current = null;
      await linkApi.fsDownloadFile(deviceId, item.path, localPath);
      setTransferProgress(null);
      toast.success(t('files.downloaded', { name: item.name }));
    } catch (err) {
      toast.error(t('files.downloadFailed', { reason: errorText(err) }));
    } finally {
      setDownloadingFile(null);
      setTransferProgress(null);
      transferStartRef.current = null;
    }
  }, [deviceId]);

  // Asks for one folder and downloads every selected item into it, one at a time.
  const handleDownloadSelected = async (targets: FsEntry[], onDone: () => void) => {
    if (targets.length === 0) return;
    const dir = await linkApi.fsPickSaveDirectory();
    if (!dir) return;
    const failed: string[] = [];
    for (const item of targets) {
      setDownloadingFile(item.path);
      transferStartRef.current = null;
      try {
        await linkApi.fsDownloadFile(deviceId, item.path, `${dir}/${item.name}`);
      } catch (err) {
        failed.push(`${item.name}: ${errorText(err)}`);
      }
    }
    finishTransfer();
    onDone();
    const done = targets.length - failed.length;
    if (failed.length) toast.error(`${t('files.downloadedSome', { done, count: targets.length })} ${failed.join('; ')}`);
    else toast.success(t('files.downloadedCount', { count: done }));
  };

  const executeUpload = async (paths: string[]) => {
    if (!currentPath || !linkApi || paths.length === 0) return;
    setLoading(true);
    try {
      for (const localPath of paths) {
        transferStartRef.current = null;
        await linkApi.fsUploadItem(deviceId, localPath, currentPath);
      }
      loadDirectory(currentPath);
    } catch (err) {
      toast.error(t('files.uploadFailed', { reason: errorText(err) }));
    } finally {
      setLoading(false);
      setTransferProgress(null);
      transferStartRef.current = null;
    }
  };

  const handleUpload = async (mode: 'file' | 'directory') => {
    if (!currentPath || !linkApi) return;
    try {
      const paths = await linkApi.fsPickUploadItems(mode);
      if (paths && paths.length > 0) {
        await executeUpload(paths);
      }
    } catch (err) {
      toast.error(t('files.uploadFailed', { reason: errorText(err) }));
    }
  };

  const handleDropUpload = async (e: React.DragEvent) => {
    e.preventDefault();
    if (!currentPath || !linkApi) return;
    const paths = Array.from(e.dataTransfer.files).map((f) => linkApi.getPathForFile(f)).filter(Boolean);
    if (paths.length > 0) {
      await executeUpload(paths);
    }
  };

  const cancelTransfer = async () => {
    const transferId = transferProgress?.transferId;
    setTransferProgress(null);
    setDownloadingFile(null);
    transferStartRef.current = null;
    if (!transferId) return;
    // The transfer may still be running if the cancel did not reach the core; say so rather than look stopped.
    try {
      await linkApi.fsCancelTransfer(transferId);
    } catch (err) {
      toast.error(t('files.cancelFailed', { reason: errorText(err) }));
    }
  };

  const getTransferSpeed = () => (transferProgress ? transferSpeed(transferStartRef.current, transferProgress.transferred) : '');

  return {
    downloadingFile,
    transferProgress,
    openDocument,
    handleDownload,
    handleDownloadSelected,
    handleUpload,
    handleDropUpload,
    cancelTransfer,
    getTransferSpeed,
  };
}
