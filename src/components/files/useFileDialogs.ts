import { useCallback, useState } from 'react';
import { toast } from '../../utils/toast';
import { t } from '../../i18n';
import { errorText, type FsEntry } from './fileTypes';
import { link as linkApi } from '../../bridge/link';
import '../../i18n/en/files';


type FileDialog = 'createFolder' | 'rename' | 'delete' | 'deleteMany';

interface DialogDeps {
  deviceId: string;
  currentPath: string | null;
  loadDirectory: (path: string) => void;
  /** Reloads the open folder, or the roots when none is open. */
  reload: () => void;
  selectedItems: FsEntry[];
  exitSelect: () => void;
}

/** New Folder, Rename and Delete (one item or the selection): which dialog is open and what it submits. */
export function useFileDialogs({ deviceId, currentPath, loadDirectory, reload, selectedItems, exitSelect }: DialogDeps) {
  const [activeDialog, setActiveDialog] = useState<FileDialog | null>(null);
  const [dialogItem, setDialogItem] = useState<FsEntry | null>(null);
  const [inputValue, setInputValue] = useState('');

  const closeDialog = () => setActiveDialog(null);

  const handleCreateDirectory = () => {
    setInputValue('');
    setActiveDialog('createFolder');
  };

  const handleCreateDirectorySubmit = async () => {
    if (!currentPath || !inputValue.trim()) {
      setActiveDialog(null);
      return;
    }
    const folderName = inputValue.trim();
    setActiveDialog(null);
    try {
      const newPath = currentPath.endsWith('/') || currentPath.endsWith('\\')
        ? `${currentPath}${folderName}`
        : `${currentPath}/${folderName}`;
      await linkApi.fsCreateDirectory(deviceId, newPath);
      loadDirectory(currentPath);
    } catch (err) {
      toast.error(t('files.createFolderFailed', { reason: errorText(err) }));
    }
  };

  // Row handlers keep stable identities because FileRow and FileCell are memoized.
  const handleDelete = useCallback((item: FsEntry) => {
    setDialogItem(item);
    setActiveDialog('delete');
  }, []);

  const handleDeleteSubmit = async () => {
    if (!dialogItem) {
      setActiveDialog(null);
      return;
    }
    const item = dialogItem;
    setActiveDialog(null);
    try {
      await linkApi.fsDelete(deviceId, item.path);
      reload();
    } catch (err) {
      toast.error(t('files.deleteFailed', { reason: errorText(err) }));
    }
  };

  const handleRename = useCallback((item: FsEntry) => {
    setDialogItem(item);
    setInputValue(item.name);
    setActiveDialog('rename');
  }, []);

  const handleRenameSubmit = async () => {
    if (!dialogItem || !inputValue.trim() || inputValue.trim() === dialogItem.name) {
      setActiveDialog(null);
      return;
    }
    const item = dialogItem;
    const newName = inputValue.trim();
    setActiveDialog(null);
    try {
      const parentPath = item.path.substring(0, item.path.length - item.name.length);
      const newPath = `${parentPath}${newName}`;
      await linkApi.fsRename(deviceId, item.path, newPath);
      reload();
    } catch (err) {
      toast.error(t('files.renameFailed', { reason: errorText(err) }));
    }
  };

  const handleDeleteSelectedSubmit = async () => {
    const targets = selectedItems;
    setActiveDialog(null);
    const failed: string[] = [];
    for (const item of targets) {
      try {
        await linkApi.fsDelete(deviceId, item.path);
      } catch (err) {
        failed.push(`${item.name}: ${errorText(err)}`);
      }
    }
    exitSelect();
    if (currentPath) loadDirectory(currentPath);
    if (failed.length) toast.error(`${t('files.deleteSomeFailed', { failed: failed.length, count: targets.length })} ${failed.join('; ')}`);
  };

  return {
    activeDialog,
    dialogItem,
    inputValue,
    setInputValue,
    closeDialog,
    openDeleteMany: () => setActiveDialog('deleteMany'),
    handleCreateDirectory,
    handleCreateDirectorySubmit,
    handleDelete,
    handleDeleteSubmit,
    handleRename,
    handleRenameSubmit,
    handleDeleteSelectedSubmit,
  };
}
