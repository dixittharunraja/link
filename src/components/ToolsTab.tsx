import React, { Suspense, useCallback, useEffect, useId, useRef, useState } from 'react';
import { useEscapeAndBack } from '../hooks/useEscapeAndBack';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { t } from '../i18n';
import Spinner from './shared/Spinner';
import { ToolModalHeader } from './ToolModalHeader';
import { PeerDevice } from '../types/peer';
import { IS_TV } from '../utils/platform';
import { TOOLS, type ToolDef, type ToolId } from './tabs/toolList';
import { useActiveTools } from './tabs/useActiveTools';
import ToolCard from './tabs/ToolCard';
import ToolPanel from './tabs/ToolPanel';
import '../i18n/en/tools';
import './tabs/tools.css';

interface ToolsTabProps {
  peers: Map<string, PeerDevice>;
  localIdentity: { deviceId: string; deviceName: string; ipAddress?: string; ipAddresses?: string[]; deviceType?: string };
  isMobile: boolean;
  walkieTalkieActive: boolean;
  onOpenWalkieTalkie: () => void;
  onShowPresenter?: (deviceId: string, hostDeviceType?: string) => void;
  onShowTouchpad?: (deviceId: string) => void;
  onShowRemoteControl?: (hostDeviceType?: string) => void;
  // A remote control viewer is open on this device (it is controlling another device).
  remoteControlViewing?: boolean;
  // The open viewer is showing the PC's second screen (this phone extending it), not controlling it.
  extendScreenViewing?: boolean;
  // Extend a computer joined by address and PIN (a paired one is extended from its device panel).
  onShowExtendScreenGuest?: (hostDeviceType?: string) => void;
  // Files shared in from another app's share sheet: opens File Transfer with them staged.
  sharedFiles?: string[];
  onSharedFilesHandled?: () => void;
}

// A TV has no microphone, and Android offers no way to feed a phone's audio into other apps as a mic, so
// Walkie Talkie and Remote Mic are not offered there. Joystick is off for now (a TV has no use for the
// touch gamepad, and a phone-to-TV gamepad is planned separately: see BACKLOG.md).
const TV_HIDDEN_TOOLS = new Set<ToolId>(IS_TV ? ['walkie-talkie', 'remote-mic', 'joystick'] : []);
const SHOWN_TOOLS = TOOLS.filter((tool) => !TV_HIDDEN_TOOLS.has(tool.id));

const ToolsTab: React.FC<ToolsTabProps> = ({
  walkieTalkieActive,
  onOpenWalkieTalkie,
  remoteControlViewing,
  extendScreenViewing,
  ...panelProps
}) => {
  const { sharedFiles } = panelProps;
  const [selected, setSelected] = useState<ToolId | null>(null);
  useEffect(() => {
    if (sharedFiles && sharedFiles.length > 0) setSelected('file-transfer');
  }, [sharedFiles]);
  const activeTools = useActiveTools();

  // While a tool dialog is open, Escape and back close it instead of reaching App.tsx's tab-level handler.
  const closeTool = useCallback(() => setSelected(null), []);
  useEscapeAndBack(closeTool, !!selected);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  useDialogFocus(dialogRef, !!selected);

  const isActive = (tool: ToolDef): boolean => {
    if (tool.id === 'walkie-talkie') return walkieTalkieActive;
    // The viewer on this device counts as a Remote Control or Extend Screen session.
    const viewing =
      (tool.id === 'remote-control' && !!remoteControlViewing && !extendScreenViewing) ||
      (tool.id === 'extend-screen' && !!remoteControlViewing && !!extendScreenViewing);
    return activeTools[tool.id] || viewing;
  };

  const selectedTool = selected ? TOOLS.find((tool) => tool.id === selected) : undefined;

  return (
    <div id="tab-tools" className="tab-content active">
      <div role="list" aria-label={t('tools.list')} className="tab-tools-grid">
        {SHOWN_TOOLS.map((tool) => (
          <ToolCard
            key={tool.id}
            tool={tool}
            active={isActive(tool)}
            onOpen={() => (tool.id === 'walkie-talkie' ? onOpenWalkieTalkie() : setSelected(tool.id))}
          />
        ))}
      </div>

      {/* Tool dialog. Walkie Talkie never opens here; its tile opens the instance App.tsx keeps
          mounted (see onOpenWalkieTalkie). */}
      {selectedTool && (
        <div className="tab-tool-overlay">
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            className={selectedTool.id === 'file-transfer' ? 'tab-tool-dialog tab-tool-dialog-wide' : 'tab-tool-dialog'}
          >
            <ToolModalHeader title={t(selectedTool.title)} titleId={titleId} onClose={closeTool} />
            <div className="tab-tool-body custom-scrollbar">
              <Suspense fallback={<Spinner />}>
                <ToolPanel tool={selectedTool.id} onClose={closeTool} {...panelProps} />
              </Suspense>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ToolsTab;
