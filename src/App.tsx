import React, { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import DesktopTitleBar from './components/DesktopTitleBar';
import Sidebar from './components/Sidebar';
import TopBar from './components/TopBar';
import ConnectionsTab from './components/ConnectionsTab';
// Loaded on first run only; the main UI behind it is already painted.
const OnboardingWizard = lazy(() => import('./components/OnboardingWizard'));
import PullToRefresh from './components/PullToRefresh';
import ErrorBoundary from './components/app/ErrorBoundary';
import RingingAlert from './components/app/RingingAlert';
import PairRequestPrompt from './components/app/PairRequestPrompt';
import WalkieTalkieModal from './components/app/WalkieTalkieModal';
import RemoteOverlays from './components/app/RemoteOverlays';
import { hasFileAccess } from './utils/fileAccess';
import { appendLog } from './utils/logStore';
import { CustomSelect } from './components/CustomSelect';
import ModalDialog from './components/ModalDialog';
import Toaster from './components/shared/Toaster';
import PermissionDisclosure from './components/app/PermissionDisclosure';
import PageHeader from './components/shared/PageHeader';
import Spinner from './components/shared/Spinner';
import { Smartphone, FolderTree, Wrench, Bell, Terminal, Settings2, type LucideIcon } from 'lucide-react';
import { t, type MessageKey } from './i18n';
import { IS_ANDROID } from './utils/platform';
import { reportFailure } from './utils/reportFailure';
import { useModal } from './hooks/useModal';
import { useTheme } from './hooks/useTheme';
import { useMobilePermissions } from './hooks/useMobilePermissions';
import { useTabNavigation } from './hooks/useTabNavigation';
import { useLocalSettings } from './hooks/useLocalSettings';
import { useDevices } from './hooks/useDevices';
import { useDeviceStatus } from './hooks/useDeviceStatus';
import { useDeviceActions } from './hooks/useDeviceActions';
import { usePairing } from './hooks/usePairing';
import { useGuestRequests } from './hooks/useGuestRequests';
import { usePermissionSetup } from './hooks/usePermissionSetup';
import { useSystemInsets } from './hooks/useSystemInsets';
import { unsetPermission } from './utils/permissionPresets';
import { useNotifications } from './hooks/useNotifications';
import { usePresenterDot } from './hooks/usePresenterDot';
import { useRemoteControlHost } from './hooks/useRemoteControlHost';
import { useRemoteSessions } from './hooks/useRemoteSessions';
import { useShareOffers } from './hooks/useShareOffers';
import { useH264Prompt } from './hooks/useH264Prompt';
import { useSharedFiles } from './hooks/useSharedFiles';
import { useFilesDevice } from './hooks/useFilesDevice';
import { useVirtualCamera } from './hooks/useVirtualCamera';
import { useBackNavigation } from './hooks/useBackNavigation';
import { link as linkApi } from './bridge/link';


// Tabs other than the startup ones, and the full-screen overlays, are split out of the main bundle and loaded
// the first time they are shown (and prefetched once the app is idle, see below). The Devices tab, which the
// app opens on, stays eager. The overlays' lazy imports live in components/app/.
const loadToolsTab = () => import('./components/ToolsTab');
const loadSettingsTab = () => import('./components/SettingsTab');
const loadFilesTab = () => import('./components/FileExplorerTab');
const loadNotificationsTab = () => import('./components/NotificationsTab');
const loadCommandsTab = () => import('./components/CommandsTab');
const ToolsTab = lazy(loadToolsTab);
const SettingsTab = lazy(loadSettingsTab);
// Loaded with the first join request that no open screen is showing.
const GuestRequestCenter = lazy(() => import('./components/app/GuestRequestCenter'));
const PermissionSetup = lazy(() => import('./components/app/PermissionSetup'));
const FilesTab = lazy(() => loadFilesTab().then((m) => ({ default: m.FilesTab })));
const NotificationsTab = lazy(loadNotificationsTab);
const CommandsTab = lazy(loadCommandsTab);

const titleMap: Record<string, MessageKey> = {
  'devices': 'nav.devices',
  'notifications': 'nav.notifications',
  'commands': 'nav.commands',
  'tools': 'nav.tools',
  'files': 'nav.files',
  'settings': 'nav.settings',
};

const iconMap: Record<string, LucideIcon> = {
  'devices': Smartphone,
  'files': FolderTree,
  'tools': Wrench,
  'notifications': Bell,
  'commands': Terminal,
  'settings': Settings2,
};

const AppContent: React.FC = () => {
  // Some callers log per packet (battery, speed-test progress). The log lives in utils/logStore.ts rather
  // than App state, so a log line no longer re-renders the whole app.
  const addLog = useCallback((msg: string) => appendLog(msg), []);

  const { activeModal, setActiveModal, showInfo } = useModal();
  const { theme, handleThemeToggle } = useTheme();
  const { mobilePermissions, updatePermissionsUI, handleRequestMobilePermission } = useMobilePermissions(addLog);
  const { activeTab, handleSetActiveTab } = useTabNavigation(updatePermissionsUI);

  // Walkie Talkie stays mounted at the app root and is only shown/hidden; see WalkieTalkieModal.
  const [walkieTalkieOpen, setWalkieTalkieOpen] = useState(false);
  const [walkieTalkieActive, setWalkieTalkieActive] = useState(false);
  const [showAddDevice, setShowAddDevice] = useState<boolean>(false);
  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => {
    return !localStorage.getItem('onboarding-completed');
  });

  // Hook order matters for the startup requests: identity and settings are asked for before the device list.
  const settings = useLocalSettings(addLog, showInfo);
  const { localIdentity } = settings;
  const { peers, setPeers, peersRef, discoveredPeers, devicePermissions, setDevicePermissions, refreshDevices } = useDevices(addLog);
  const { volumeSinks, setVolumeSinks, peerCommandLists, isRingingLocal, handleLocalStopRinging } = useDeviceStatus(peers, setPeers, addLog);
  const actions = useDeviceActions({
    peers, setPeers, volumeSinks, setVolumeSinks, devicePermissions, setDevicePermissions, addLog, setActiveModal, showInfo,
  });
  const { notifications, handleReplyNotification } = useNotifications(addLog);
  const { presenterDotSourceDeviceId, setPresenterDotSourceDeviceId, presenterMoveHandlerRef } = usePresenterDot();
  useRemoteControlHost();
  const remote = useRemoteSessions(peers);
  const { filesSelectedDeviceId, setFilesSelectedDeviceId } = useFilesDevice(peers);
  useVirtualCamera(peers);
  useH264Prompt(addLog, setActiveModal, showInfo);
  useShareOffers(addLog, activeModal, setActiveModal);
  const { sharedFiles, setSharedFiles } = useSharedFiles(handleSetActiveTab);

  useSystemInsets();
  const guestRequests = useGuestRequests();
  const permissionSetup = usePermissionSetup(devicePermissions, setDevicePermissions, addLog);
  const { activePairRequest, setActivePairRequest, handleConnect, handlePair } = usePairing({
    peers, peersRef, setPeers, setDevicePermissions, refreshDevices, localIdentity, addLog, setActiveModal, showInfo,
    onPaired: (_deviceId, peerName) => {
      handleSetActiveTab('devices');
      setShowAddDevice(false);
      showInfo(t('common.deviceConnectedTitle'), t('common.deviceConnectedBody', { name: peerName }), t('common.gotIt'));
    },
  });

  useBackNavigation({
    activeTab,
    handleSetActiveTab,
    walkieTalkieOpen,
    setWalkieTalkieOpen,
    activeModal,
    setActiveModal,
    activePairRequest,
    setActivePairRequest,
    activeRemoteControlMode: remote.activeRemoteControlMode,
    activeRemoteControlDeviceId: remote.activeRemoteControlDeviceId,
    setActiveRemoteControlMode: remote.setActiveRemoteControlMode,
    setActiveRemoteControlDeviceId: remote.setActiveRemoteControlDeviceId,
  });

  // Fetches the lazily loaded tabs once startup work is done, so the first switch to one does not wait.
  useEffect(() => {
    const prefetch = () => {
      for (const load of [loadToolsTab, loadSettingsTab, loadFilesTab, loadNotificationsTab, loadCommandsTab]) load().catch(() => {});
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(prefetch, { timeout: 5000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = setTimeout(prefetch, 2000);
    return () => clearTimeout(timer);
  }, []);

  const filesEligible = activeTab === 'files' ? Array.from(peers.values()).filter(hasFileAccess) : [];

  return (
    <>
      {/* Swipe-down refresh would fight the gestures of these full-screen control surfaces. It refreshes the
          device list and asks every connected device for its state again, without reloading the app. */}
      <PullToRefresh
        onRefresh={() => {
          refreshDevices();
          return linkApi.resyncDevices();
        }}
        disabled={
          remote.activeRemoteControlMode !== null ||
          remote.activeRemoteControlViewerDeviceId !== null ||
          presenterDotSourceDeviceId !== null ||
          remote.activeCameraDeviceId !== null
        }
      />

      {showOnboarding && (
        <Suspense fallback={null}>
        <OnboardingWizard
          isMobile={linkApi.isMobile || false}
          mobilePermissions={mobilePermissions}
          onRequestPermission={handleRequestMobilePermission}
          onComplete={() => {
            localStorage.setItem('onboarding-completed', 'true');
            setShowOnboarding(false);
          }}
        />
        </Suspense>
      )}

      {isRingingLocal && <RingingAlert onStop={handleLocalStopRinging} />}

      {activePairRequest && <PairRequestPrompt request={activePairRequest} onDone={() => setActivePairRequest(null)} />}
      {/* Join requests for features whose screen is not open, answered from wherever the user is. */}
      {guestRequests.requests.length > 0 && (
        <Suspense fallback={null}>
          <GuestRequestCenter requests={guestRequests.requests} answer={guestRequests.answer} />
        </Suspense>
      )}

      {/* What a newly paired device may do here, asked once per device. */}
      {permissionSetup.choosing && (
        <Suspense fallback={null}>
          <PermissionSetup
            {...permissionSetup}
            peers={peers}
            localDeviceType={localIdentity.deviceType}
            getPermission={(id, key) => devicePermissions[id]?.[key] ?? unsetPermission(key)}
            setPermission={actions.handleSetPermission}
          />
        </Suspense>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', width: '100vw', height: '100vh', overflow: 'hidden' }}>
        {IS_ANDROID ? (
          <TopBar
            deviceName={localIdentity.deviceName}
            ipAddress={localIdentity.ipAddress}
            ipAddresses={localIdentity.ipAddresses}
            isMobile={true}
          />
        ) : (
          <DesktopTitleBar
            isMobile={false}
            deviceName={localIdentity.deviceName}
            ipAddress={localIdentity.ipAddress}
            ipAddresses={localIdentity.ipAddresses}
          />
        )}

        <div id="main-content-split" style={{ display: 'flex', flexGrow: 1, width: '100%', overflow: 'hidden' }}>
          <Sidebar
            activeTab={activeTab}
            setActiveTab={handleSetActiveTab}
            isMobile={IS_ANDROID}
          />

          <main className="main-container" aria-label={t(titleMap[activeTab] ?? 'nav.devices')}>
            <div className="tab-scroll">
              <div className="page-container">
                <PageHeader
                  title={t(titleMap[activeTab] ?? 'nav.devices')}
                  icon={iconMap[activeTab]}
                >
                  {/* Files tab device switcher */}
                  {filesEligible.length > 0 && (
                    <CustomSelect
                      ariaLabel={t('nav.filesDevice')}
                      value={filesSelectedDeviceId || ''}
                      onChange={(val) => setFilesSelectedDeviceId(val)}
                      options={filesEligible.map((p) => ({
                        value: p.deviceId,
                        label: p.name,
                        deviceType: p.deviceType,
                      }))}
                      style={{ minWidth: '180px' }}
                    />
                  )}
                </PageHeader>

                <ErrorBoundary resetKey={activeTab}>
                {activeTab === 'devices' && (
                  <ConnectionsTab
                    peers={peers}
                    localDeviceType={localIdentity.deviceType}
                    localAddresses={(localIdentity.ipAddresses ?? []).join(',')}
                    volumeSinks={volumeSinks}
                    onPair={handlePair}
                    onToggleRing={actions.handleToggleRing}
                    onLock={actions.handleLock}
                    onToggleFlashlight={actions.handleToggleFlashlight}
                    onToggleDnd={actions.handleToggleDnd}
                    onSpeedTest={actions.handleSpeedTest}
                    peerCommandLists={peerCommandLists}
                    onRunCommandTrigger={actions.handleRunCommandTrigger}
                    onUnpair={actions.handleUnpair}
                    onSetVolume={actions.handleSetVolume}
                    onToggleMute={actions.handleToggleMute}
                    onShowPresenter={(id) => {
                      remote.openInput('presenter', id);
                      remote.setActiveRemoteControlHostDeviceType(peers.get(id)?.deviceType);
                    }}
                    onShowTouchpad={(id) => remote.openInput('touchpad', id)}
                    onShowJoystick={(id) => {
                      const peer = peers.get(id);
                      const targetHost = peer?.ipAddress || id;
                      remote.openInput('joystick', targetHost);
                      reportFailure(
                        linkApi.sendJoystickHello(targetHost, localIdentity.deviceName || t('devices.defaultPlayerName')),
                        'devices.err.joystick',
                      );
                    }}
                    onShowRemoteControl={(id) => remote.openViewer(id, false)}
                    onShowSecondScreen={(id) => remote.openViewer(id, true)}
                    onShowCamera={(id) => remote.setActiveCameraDeviceId(id)}
                    devicePermissions={devicePermissions}
                    onSetPermission={actions.handleSetPermission}
                    onRenameTrustedDevice={actions.handleRenameTrustedDevice}
                    activeSpeedTestDeviceId={actions.activeSpeedTestDeviceId}
                    discoveredPeers={discoveredPeers}
                    visibilityEnabled={settings.visibilityEnabled}
                    onVisibilityToggle={settings.handleVisibilityToggle}
                    onConnect={handleConnect}
                    showAddDevice={showAddDevice}
                    onSetShowAddDevice={setShowAddDevice}
                  />
                )}

                <Suspense fallback={<Spinner />}>
                {activeTab === 'files' && (
                  <FilesTab peers={peers} selectedDeviceId={filesSelectedDeviceId} />
                )}

                {activeTab === 'notifications' && (
                  <NotificationsTab
                    notifications={notifications}
                    peers={peers}
                    onReply={handleReplyNotification}
                  />
                )}

                {activeTab === 'commands' && (
                  <CommandsTab
                    commands={settings.commands}
                    onAddCommand={settings.handleAddCommand}
                    onRemoveCommand={settings.handleRemoveCommand}
                  />
                )}

                {activeTab === 'tools' && (
                  <ToolsTab
                    peers={peers}
                    localIdentity={localIdentity}
                    isMobile={IS_ANDROID}
                    walkieTalkieActive={walkieTalkieActive}
                    sharedFiles={sharedFiles}
                    onSharedFilesHandled={() => setSharedFiles([])}
                    remoteControlViewing={remote.activeRemoteControlViewerDeviceId !== null}
                    extendScreenViewing={remote.remoteControlSecondScreen}
                    onOpenWalkieTalkie={() => setWalkieTalkieOpen(true)}
                    onShowPresenter={(id, hostDeviceType) => remote.handleToolConnect('presenter', id, hostDeviceType)}
                    onShowTouchpad={(id) => remote.handleToolConnect('touchpad', id)}
                    onShowRemoteControl={(hostDeviceType) => remote.openGuestViewer(false, hostDeviceType)}
                    onShowExtendScreenGuest={(hostDeviceType) => remote.openGuestViewer(true, hostDeviceType)}
                  />
                )}

                {activeTab === 'settings' && (
                  <SettingsTab
                    deviceName={localIdentity.deviceName}
                    deviceId={localIdentity.deviceId}
                    ipAddress={localIdentity.ipAddress}
                    onRename={settings.handleRename}
                    theme={theme}
                    onThemeToggle={handleThemeToggle}
                    isMobile={IS_ANDROID}
                    mobilePermissions={mobilePermissions}
                    onRequestMobilePermission={handleRequestMobilePermission}
                    screensaverInhibitEnabled={settings.screensaverInhibitEnabled}
                    onScreensaverInhibitToggle={settings.handleScreensaverInhibitToggle}
                    openAtLogin={settings.openAtLogin}
                    onOpenAtLoginToggle={settings.handleOpenAtLoginToggle}
                    visibilityEnabled={settings.visibilityEnabled}
                    onVisibilityToggle={settings.handleVisibilityToggle}
                  />
                )}
                </Suspense>
                </ErrorBoundary>
              </div>
            </div>
          </main>
        </div>

      <WalkieTalkieModal
        open={walkieTalkieOpen}
        onClose={() => setWalkieTalkieOpen(false)}
        peers={peers}
        localIdentity={localIdentity}
        onSessionActiveChange={setWalkieTalkieActive}
      />

      <RemoteOverlays
        remote={remote}
        peers={peers}
        presenterDotSourceDeviceId={presenterDotSourceDeviceId}
        onPresenterDotClose={() => setPresenterDotSourceDeviceId(null)}
        presenterMoveHandlerRef={presenterMoveHandlerRef}
      />

      {activeModal && <ModalDialog {...activeModal} />}
      <PermissionDisclosure />
      <Toaster />
      </div>
    </>
  );
};

/** The app behind a last-resort error boundary, so a render error shows a way out instead of a blank window. */
const App: React.FC = () => (
  <ErrorBoundary fullScreen>
    <AppContent />
  </ErrorBoundary>
);

export default App;
