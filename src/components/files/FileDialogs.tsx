import React from 'react';
import { InputDialog, DeleteConfirmDialog } from '../DialogCard';
import type { FsEntry } from './fileTypes';
import { t } from '../../i18n';
import type { useFileDialogs } from './useFileDialogs';
import '../../i18n/en/files';

/** Whichever of the explorer's dialogs is open. */
const FileDialogs: React.FC<{ dialogs: ReturnType<typeof useFileDialogs>; selectedItems: FsEntry[] }> = ({ dialogs, selectedItems }) => {
  const { activeDialog, dialogItem, inputValue, setInputValue, closeDialog } = dialogs;
  return (
    <>
      {activeDialog === 'createFolder' && (
        <InputDialog
          title={t('files.newFolder')}
          subtitle={t('files.newFolderPrompt')}
          value={inputValue}
          onChange={setInputValue}
          onSubmit={dialogs.handleCreateDirectorySubmit}
          onCancel={closeDialog}
          confirmLabel={t('files.create')}
        />
      )}

      {activeDialog === 'rename' && dialogItem && (
        <InputDialog
          title={t('files.renameTitle')}
          subtitle={t('files.renamePrompt', { name: dialogItem.name })}
          value={inputValue}
          onChange={setInputValue}
          onSubmit={dialogs.handleRenameSubmit}
          onCancel={closeDialog}
          confirmLabel={t('files.rename')}
        />
      )}

      {activeDialog === 'deleteMany' && selectedItems.length > 0 && (
        <DeleteConfirmDialog
          names={selectedItems.map((i) => i.name)}
          includesFolders={selectedItems.some((i) => i.isDirectory)}
          onConfirm={dialogs.handleDeleteSelectedSubmit}
          onCancel={closeDialog}
        />
      )}

      {activeDialog === 'delete' && dialogItem && (
        <DeleteConfirmDialog
          names={[dialogItem.name]}
          includesFolders={dialogItem.isDirectory}
          onConfirm={dialogs.handleDeleteSubmit}
          onCancel={closeDialog}
        />
      )}
    </>
  );
};

export default FileDialogs;
