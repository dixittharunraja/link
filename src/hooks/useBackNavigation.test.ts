// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { fakeLink } from '../test/fakeLink';
import { handleHardwareBack, pushBackHandler } from '../utils/backNav';
import { useBackNavigation } from './useBackNavigation';
import type { ModalDialogProps } from '../components/ModalDialog';
import type { PairRequest } from './usePairing';
import type { RemoteControlMode } from './useRemoteSessions';

const platform = vi.hoisted(() => ({ android: true }));
vi.mock('../utils/platform', () => ({
  get IS_ANDROID() {
    return platform.android;
  },
  IS_TV: false,
  GUEST_REMOTE_CONTROL_ID: 'guest-remote-control',
}));

interface State {
  activeTab: string;
  walkieTalkieOpen: boolean;
  activeModal: ModalDialogProps | null;
  activePairRequest: PairRequest | null;
  activeRemoteControlMode: RemoteControlMode | null;
  activeRemoteControlDeviceId: string | null;
}

const idle: State = {
  activeTab: 'devices',
  walkieTalkieOpen: false,
  activeModal: null,
  activePairRequest: null,
  activeRemoteControlMode: null,
  activeRemoteControlDeviceId: null,
};

function setup(state: Partial<State>) {
  const setters = {
    handleSetActiveTab: vi.fn(),
    setWalkieTalkieOpen: vi.fn(),
    setActiveModal: vi.fn(),
    setActivePairRequest: vi.fn(),
    setActiveRemoteControlMode: vi.fn(),
    setActiveRemoteControlDeviceId: vi.fn(),
  };
  const hook = renderHook((props: State) => useBackNavigation({ ...props, ...setters }), { initialProps: { ...idle, ...state } });
  return { ...setters, ...hook };
}

const pairRequest: PairRequest = { deviceId: 'tv-1', deviceName: 'TV', verificationKey: '1' };

describe('useBackNavigation', () => {
  it('returns to the Devices tab, and minimizes from there', () => {
    platform.android = true;
    const { handleSetActiveTab, rerender } = setup({ activeTab: 'files' });
    window.dispatchEvent(new Event('linkHardwareBack'));
    expect(handleSetActiveTab).toHaveBeenCalledWith('devices');
    expect(fakeLink.mock('minimizeApp')).not.toHaveBeenCalled();

    rerender({ ...idle, activeTab: 'devices' });
    window.dispatchEvent(new Event('linkHardwareBack'));
    expect(fakeLink.mock('minimizeApp')).toHaveBeenCalledTimes(1);
  });

  it('asks the most recently opened surface first: remote input, pair request, modal, walkie talkie, tab', () => {
    platform.android = true;
    const onCancel = vi.fn();
    const modal: ModalDialogProps = { type: 'info', title: 't', onCancel };
    const s = setup({
      activeTab: 'tools',
      walkieTalkieOpen: true,
      activeModal: modal,
      activePairRequest: pairRequest,
      activeRemoteControlMode: 'presenter',
      activeRemoteControlDeviceId: 'pc-1',
    });

    expect(handleHardwareBack()).toBe(true);
    expect(fakeLink.mock('sendPresenterStop')).toHaveBeenCalledWith('pc-1');
    expect(s.setActiveRemoteControlMode).toHaveBeenCalledWith(null);
    expect(s.setActiveRemoteControlDeviceId).toHaveBeenCalledWith(null);
    s.rerender({ ...idle, activeTab: 'tools', walkieTalkieOpen: true, activeModal: modal, activePairRequest: pairRequest });

    handleHardwareBack();
    expect(fakeLink.mock('rejectPairing')).toHaveBeenCalledWith('tv-1', false);
    expect(s.setActivePairRequest).toHaveBeenCalledWith(null);
    expect(onCancel).not.toHaveBeenCalled();
    s.rerender({ ...idle, activeTab: 'tools', walkieTalkieOpen: true, activeModal: modal });

    handleHardwareBack();
    expect(onCancel).toHaveBeenCalled();
    expect(s.setWalkieTalkieOpen).not.toHaveBeenCalled();
    s.rerender({ ...idle, activeTab: 'tools', walkieTalkieOpen: true });

    handleHardwareBack();
    expect(s.setWalkieTalkieOpen).toHaveBeenCalledWith(false);
    expect(s.handleSetActiveTab).not.toHaveBeenCalled();
    s.rerender({ ...idle, activeTab: 'tools' });

    handleHardwareBack();
    expect(s.handleSetActiveTab).toHaveBeenCalledWith('devices');
  });

  it('closes a modal with its confirm action, or clears it when it has none', () => {
    platform.android = false;
    const onConfirm = vi.fn();
    const s = setup({ activeModal: { type: 'info', title: 't', onConfirm } });
    handleHardwareBack();
    expect(onConfirm).toHaveBeenCalled();
    s.rerender({ ...idle, activeModal: { type: 'info', title: 'plain' } });
    handleHardwareBack();
    expect(s.setActiveModal).toHaveBeenCalledWith(null);
  });

  it('exits a non-presenter overlay without a presenter stop', () => {
    platform.android = false;
    const s = setup({ activeRemoteControlMode: 'touchpad', activeRemoteControlDeviceId: 'pc-1' });
    handleHardwareBack();
    expect(fakeLink.mock('sendPresenterStop')).not.toHaveBeenCalled();
    expect(s.setActiveRemoteControlMode).toHaveBeenCalledWith(null);
  });

  it('registers no tab handler or hardware listener off Android, and removes handlers on unmount', () => {
    platform.android = false;
    const s = setup({ activeTab: 'files' });
    expect(handleHardwareBack()).toBe(false);
    window.dispatchEvent(new Event('linkHardwareBack'));
    expect(fakeLink.mock('minimizeApp')).not.toHaveBeenCalled();
    s.unmount();

    // A component's own handler pushed later still wins over the root ones.
    platform.android = true;
    const later = vi.fn(() => true);
    const s2 = setup({ activeTab: 'files' });
    const remove = pushBackHandler(later);
    handleHardwareBack();
    expect(later).toHaveBeenCalled();
    expect(s2.handleSetActiveTab).not.toHaveBeenCalled();
    remove();
    s2.unmount();
    expect(handleHardwareBack()).toBe(false);
  });
});
