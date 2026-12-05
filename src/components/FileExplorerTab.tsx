import React, { useMemo, useRef, useState } from 'react';
import { PeerDevice } from '../types/peer';
import { hasFileAccess } from '../utils/fileAccess';
import { DEVICE_DECODE_RE, type ViewMode } from './files/fileTypes';
import { previewKey } from './files/previewCache';
import { thumbCache } from './files/thumbCache';
import DirectoryView from './files/DirectoryView';
import FileDialogs from './files/FileDialogs';
import FileToolbar from './files/FileToolbar';
import ImageViewer from './files/ImageViewer';
import RootsView from './files/RootsView';
import SelectionBar from './files/SelectionBar';
import TransferProgress from './files/TransferProgress';
import { useFileDialogs } from './files/useFileDialogs';
import { useFileFilters } from './files/useFileFilters';
import { useFileListing } from './files/useFileListing';
import { useFileTransfers } from './files/useFileTransfers';
import { useImageViewer } from './files/useImageViewer';
import { useOpenItem } from './files/useOpenItem';
import { useSelection } from './files/useSelection';
import { link as linkApi } from '../bridge/link';
import EmptyState from './shared/EmptyState';
import Spinner from './shared/Spinner';
import { AlertTriangle, HardDrive, FolderLock, MonitorSmartphone } from 'lucide-react';
import { t } from '../i18n';
import '../i18n/en/files';
import './files/files.css';

interface FileExplorerProps {
  deviceId: string;
}

const FileExplorerTab: React.FC<FileExplorerProps> = ({ deviceId }) => {
  // The scroll container; DirectoryView owns the scroll listener and window.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('list');

  const listing = useFileListing(deviceId, scrollRef);
  const { roots, currentPath, items, loading, error, loadDirectory } = listing;
  const filters = useFileFilters(items);
  const { filteredItems, filteredItemsRef } = filters;
  const { selected, selectMode, exitSelect, handleSelect, toggleSelectAll } = useSelection(deviceId, currentPath, filteredItemsRef);
  const selectedItems = useMemo(() => items.filter((i) => selected.has(i.path)), [items, selected]);
  const transfers = useFileTransfers({ deviceId, currentPath, setLoading: listing.setLoading, loadDirectory });
  const viewer = useImageViewer(deviceId, filteredItems, filteredItemsRef);
  const dialogs = useFileDialogs({ deviceId, currentPath, loadDirectory, reload: listing.reload, selectedItems, exitSelect });
  const handleOpen = useOpenItem({ deviceId, loadDirectory, openDocument: transfers.openDocument, openImage: viewer.openImage });

  const viewing = viewer.viewingItem;

  return (
    <div className="fxf-explorer">
      {viewing && (
        <ImageViewer
          url={viewer.viewingUrl}
          name={viewing.name}
          onClose={viewer.closeImage}
          onPrev={viewer.showPrevImage}
          onNext={viewer.showNextImage}
          hasMultiple={viewer.hasMultiple}
          placeholder={thumbCache.get(previewKey(deviceId, viewing))}
          // The PC shows the original, which it cannot decode for these formats; the phone gets the device's rendering.
          onFullQuality={viewer.viewingIsPreview && (linkApi.isMobile || !DEVICE_DECODE_RE.test(viewing.name)) ? viewer.showFullQuality : undefined}
          failed={viewer.viewingFailed}
        />
      )}

      {transfers.transferProgress && (
        <TransferProgress progress={transfers.transferProgress} speed={transfers.getTransferSpeed()} onCancel={transfers.cancelTransfer} />
      )}

      <FileToolbar
        currentPath={currentPath}
        loading={loading}
        onBack={listing.handleBack}
        onCreateFolder={dialogs.handleCreateDirectory}
        onUpload={transfers.handleUpload}
        searchQuery={filters.searchQuery}
        onSearchChange={filters.setSearchQuery}
        showHidden={filters.showHidden}
        onToggleHidden={filters.toggleShowHidden}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
      />

      {/* Current path */}
      <div
        className="truncate fxf-location"
        title={currentPath || t('files.storageRoots')}
      >
        <strong className="fxf-location-label">{t('files.location')}</strong> {currentPath || t('files.storageRoots')}
      </div>

      {selectMode && currentPath !== null && (
        <SelectionBar
          count={selected.size}
          downloading={!!transfers.downloadingFile}
          onCancel={exitSelect}
          onDownload={() => transfers.handleDownloadSelected(selectedItems, exitSelect)}
          onDelete={dialogs.openDeleteMany}
        />
      )}

      {/* Scroll container */}
      <div
        ref={scrollRef}
        onDragOver={(e) => e.preventDefault()}
        onDrop={transfers.handleDropUpload}
        className="fxf-scroll"
      >
        {loading && <Spinner label={t('files.loading')} />}

        {error && !loading && (
          <EmptyState
            icon={AlertTriangle}
            tone="error"
            title={t('files.loadErrorTitle')}
            hint={error}
            action={
              <button type="button" className="fxf-primary" onClick={listing.retry}>
                {t('common.retry')}
              </button>
            }
          />
        )}

        {!loading && !error && currentPath === null && roots.length === 0 && (
          <EmptyState
            icon={HardDrive}
            title={t('files.noRootsTitle')}
            hint={t('files.noRootsHint')}
            action={
              <button type="button" className="fxf-primary" onClick={listing.retry}>
                {t('common.retry')}
              </button>
            }
          />
        )}

        {/* Storage roots */}
        {!loading && !error && currentPath === null && roots.length > 0 && (
          <RootsView roots={roots} viewMode={viewMode} onOpen={loadDirectory} />
        )}

        {!loading && !error && currentPath !== null && (
          <DirectoryView
            scrollRef={scrollRef}
            viewMode={viewMode}
            items={filteredItems}
            deviceId={deviceId}
            downloadingPath={transfers.downloadingFile}
            sortBy={filters.sortBy}
            sortOrder={filters.sortOrder}
            onToggleSort={filters.toggleSort}
            onOpen={handleOpen}
            onDownload={transfers.handleDownload}
            onRename={dialogs.handleRename}
            onDelete={dialogs.handleDelete}
            selectMode={selectMode}
            selected={selected}
            onSelect={handleSelect}
            onToggleAll={toggleSelectAll}
            filtered={items.length > 0}
          />
        )}
      </div>

      <FileDialogs dialogs={dialogs} selectedItems={selectedItems} />
    </div>
  );
};

export interface FilesTabProps {
  peers: Map<string, PeerDevice>;
  selectedDeviceId: string | null;
}

export const FilesTab: React.FC<FilesTabProps> = ({ peers, selectedDeviceId }) => {
  const hasAnyEligible = Array.from(peers.values()).some(hasFileAccess);

  if (!selectedDeviceId) {
    return (
      <div id="tab-files" className="tab-content active">
        {hasAnyEligible ? (
          <EmptyState icon={MonitorSmartphone} title={t('files.chooseDeviceTitle')} hint={t('files.chooseDeviceHint')} />
        ) : (
          <EmptyState icon={FolderLock} title={t('files.noAccessTitle')} hint={t('files.noAccessHint')} />
        )}
      </div>
    );
  }

  return (
    <div id="tab-files" className="tab-content active fxf-tab">
      <FileExplorerTab deviceId={selectedDeviceId} />
    </div>
  );
};
