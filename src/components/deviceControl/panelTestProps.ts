import { vi } from 'vitest';
import type { DeviceControlPanelProps } from './types';

type Handlers = { [K in keyof DeviceControlPanelProps as K extends `on${string}` ? K : never]-?: NonNullable<DeviceControlPanelProps[K]> };

/** Test-only: a spy for every DeviceControlPanel callback, so each test can check what was called. */
export function panelHandlers() {
  const handlers: Handlers = {
    onClose: vi.fn(),
    onPair: vi.fn(),
    onToggleRing: vi.fn(),
    onLock: vi.fn(),
    onSpeedTest: vi.fn(),
    onToggleFlashlight: vi.fn(),
    onToggleDnd: vi.fn(),
    onShowPresenter: vi.fn(),
    onShowTouchpad: vi.fn(),
    onShowJoystick: vi.fn(),
    onShowRemoteInput: vi.fn(),
    onShowRemoteControl: vi.fn(),
    onShowCamera: vi.fn(),
    onShowSecondScreen: vi.fn(),
    onRunCommandTrigger: vi.fn(),
    onSetVolume: vi.fn(),
    onToggleMute: vi.fn(),
    onMprisPrev: vi.fn(),
    onMprisPlay: vi.fn(),
    onMprisNext: vi.fn(),
    onRenameTrustedDevice: vi.fn(),
  };
  return handlers;
}
