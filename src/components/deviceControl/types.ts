import type { PeerDevice, VolumeSink, MprisState, CommandEntry } from '../../types/peer';

export interface DeviceControlPanelProps {
  deviceId: string;
  device: PeerDevice;
  selectedSinks: VolumeSink[];
  isMediaActive: boolean;
  mprisState: MprisState | null;
  peerCommands: Record<string, CommandEntry>;
  activeSpeedTestDeviceId?: string | null;
  onClose: () => void;
  onPair: (id: string) => void;
  onToggleRing: (id: string) => void;
  onLock: (id: string) => void;
  onSpeedTest: (id: string) => void;
  onToggleFlashlight: (id: string) => void;
  onToggleDnd: (id: string) => void;
  onShowPresenter?: (id: string) => void;
  onShowTouchpad?: (id: string) => void;
  onShowJoystick?: (id: string) => void;
  onShowRemoteInput?: (id: string) => void;
  onShowRemoteControl?: (id: string) => void;
  onShowCamera?: (id: string) => void;
  onShowSecondScreen?: (id: string) => void;
  onRunCommandTrigger: (deviceId: string, key: string) => void;
  onSetVolume: (id: string, sinkName: string, vol: number) => void;
  onToggleMute: (id: string, sinkName: string) => void;
  onMprisPrev: () => void;
  onMprisPlay: () => void;
  onMprisNext: () => void;
  onRenameTrustedDevice?: (deviceId: string, newName: string) => void;
}

// What a device action can call: the panel's handlers, plus opening the Locate screen.
export type PluginContext = Pick<
  DeviceControlPanelProps,
  | 'onClose' | 'onToggleRing' | 'onLock' | 'onSpeedTest' | 'onToggleFlashlight' | 'onToggleDnd' | 'onShowPresenter'
  | 'onShowTouchpad' | 'onShowJoystick' | 'onShowRemoteInput' | 'onShowRemoteControl' | 'onShowCamera'
  | 'onShowSecondScreen' | 'activeSpeedTestDeviceId'
> & { onLocate: () => void };
