// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { fakeLink } from '../test/fakeLink';
import { useDeviceApps, type DeviceApp } from './useDeviceApps';
import { useJoystickSettings } from './useJoystickSettings';
import { useTabNavigation } from './useTabNavigation';
import {
  BUILTIN_MODES_STORAGE_KEY, CUSTOM_PRESETS_STORAGE_KEY, HAPTICS_STORAGE_KEY, LAYOUT_STORAGE_KEY, SKIN_STORAGE_KEY,
  type CustomPreset,
} from '../types/joystick';

const platform = vi.hoisted(() => ({ tv: false }));
vi.mock('../utils/platform', () => ({
  IS_ANDROID: false,
  get IS_TV() {
    return platform.tv;
  },
  GUEST_REMOTE_CONTROL_ID: 'guest-remote-control',
}));

afterEach(() => {
  vi.useRealTimers();
  platform.tv = false;
});

describe('useTabNavigation', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '#');
    sessionStorage.clear();
  });

  it('starts on Devices and writes it into the URL', () => {
    const { result } = renderHook(() => useTabNavigation(vi.fn()));
    expect(result.current.activeTab).toBe('devices');
    expect(window.location.hash).toBe('#devices');
  });

  it('restores the tab from the URL first, then from the session', () => {
    sessionStorage.setItem('link_active_tab', 'tools');
    const first = renderHook(() => useTabNavigation(vi.fn()));
    expect(first.result.current.activeTab).toBe('tools');
    first.unmount();

    window.history.replaceState(null, '', '#/files');
    const second = renderHook(() => useTabNavigation(vi.fn()));
    expect(second.result.current.activeTab).toBe('files');

    window.history.replaceState(null, '', '#bogus');
    sessionStorage.setItem('link_active_tab', 'bogus');
    second.unmount();
    expect(renderHook(() => useTabNavigation(vi.fn())).result.current.activeTab).toBe('devices');
  });

  it('pushes a history entry per switch, ignores unknown tabs, and re-checks permissions on Settings', () => {
    const updatePermissionsUI = vi.fn();
    const push = vi.spyOn(window.history, 'pushState');
    const { result } = renderHook(() => useTabNavigation(updatePermissionsUI));
    act(() => result.current.handleSetActiveTab('files'));
    expect(result.current.activeTab).toBe('files');
    expect(push).toHaveBeenLastCalledWith({ tab: 'files' }, '', '#files');
    expect(sessionStorage.getItem('link_active_tab')).toBe('files');

    act(() => result.current.handleSetActiveTab('nope'));
    expect(result.current.activeTab).toBe('files');

    act(() => result.current.handleSetActiveTab('settings', false));
    expect(push).toHaveBeenCalledTimes(1);
    expect(updatePermissionsUI).toHaveBeenCalledTimes(1);
  });

  it('pushes no history on a TV', () => {
    platform.tv = true;
    const push = vi.spyOn(window.history, 'pushState');
    const { result } = renderHook(() => useTabNavigation(vi.fn()));
    act(() => result.current.handleSetActiveTab('tools'));
    expect(push).not.toHaveBeenCalled();
    expect(result.current.activeTab).toBe('tools');
  });

  it('follows browser back and forward', () => {
    const updatePermissionsUI = vi.fn();
    const { result, unmount } = renderHook(() => useTabNavigation(updatePermissionsUI));
    act(() => {
      window.history.replaceState(null, '', '#notifications');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(result.current.activeTab).toBe('notifications');
    act(() => {
      window.history.replaceState(null, '', '#settings');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(result.current.activeTab).toBe('settings');
    expect(updatePermissionsUI).toHaveBeenCalled();
    act(() => {
      window.history.replaceState(null, '', '#junk');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(result.current.activeTab).toBe('settings');
    unmount();
  });
});

describe('useDeviceApps', () => {
  const tv = 'tv-1';
  const apps: DeviceApp[] = [{ package: 'a.video', label: 'Video' }, { package: 'b.music', label: 'Music', icon: 'AAA' }];

  it('asks the device for its apps and caches them', () => {
    const { result } = renderHook(() => useDeviceApps(tv, true));
    expect(fakeLink.mock('requestDeviceApps')).toHaveBeenCalledWith(tv);
    expect(result.current.loading).toBe(true);
    act(() => fakeLink.emit('onDeviceAppsReceived', 'other', []));
    expect(result.current.loading).toBe(true);
    act(() => fakeLink.emit('onDeviceAppsReceived', tv, apps));
    expect(result.current.apps).toEqual(apps);
    expect(result.current.loading).toBe(false);
    expect(JSON.parse(localStorage.getItem(`link-device-apps:${tv}`) ?? '[]')).toEqual(apps);
  });

  it('shows cached apps and pins at once and keeps pins current', () => {
    localStorage.setItem(`link-device-apps:${tv}`, JSON.stringify(apps));
    localStorage.setItem(`link-pinned-apps:${tv}`, JSON.stringify([{ package: 'b.music', label: 'Old name' }]));
    const { result } = renderHook(() => useDeviceApps(tv, true));
    expect(result.current.apps).toEqual(apps);
    expect(result.current.isPinned('b.music')).toBe(true);
    act(() => fakeLink.emit('onDeviceAppsReceived', tv, apps));
    expect(result.current.pinned[0].label).toBe('Music');
  });

  it('pins, unpins and launches', () => {
    const { result } = renderHook(() => useDeviceApps(tv, false));
    expect(fakeLink.mock('requestDeviceApps')).not.toHaveBeenCalled();
    act(() => result.current.togglePin(apps[0]));
    expect(result.current.isPinned('a.video')).toBe(true);
    expect(JSON.parse(localStorage.getItem(`link-pinned-apps:${tv}`) ?? '[]')).toEqual([apps[0]]);
    act(() => result.current.togglePin(apps[0]));
    expect(result.current.pinned).toEqual([]);
    act(() => result.current.launch('a.video'));
    expect(fakeLink.mock('launchDeviceApp')).toHaveBeenCalledWith(tv, 'a.video');
  });

  it('stops loading after a failure or a timeout, and tolerates corrupt storage', async () => {
    vi.useFakeTimers();
    localStorage.setItem(`link-device-apps:${tv}`, '{not json');
    const { result } = renderHook(() => useDeviceApps(tv, true));
    expect(result.current.apps).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(result.current.loading).toBe(false);

    fakeLink.mock('requestDeviceApps').mockRejectedValueOnce(new Error('asleep'));
    await act(async () => {
      result.current.refresh();
    });
    expect(result.current.loading).toBe(false);
  });
});

describe('useJoystickSettings', () => {
  it('starts with the defaults and persists every change', () => {
    const { result } = renderHook(() => useJoystickSettings());
    expect(result.current.layout).toBe('classic');
    act(() => result.current.onSkinChange('ps'));
    act(() => result.current.onHapticsChange(false));
    act(() => result.current.onLayoutChange('driving'));
    expect(result.current.skin).toBe('ps');
    expect(result.current.haptics).toBe(false);
    expect(localStorage.getItem(SKIN_STORAGE_KEY)).toBe('ps');
    expect(localStorage.getItem(HAPTICS_STORAGE_KEY)).toBe('off');
    expect(localStorage.getItem(LAYOUT_STORAGE_KEY)).toBe('driving');
    expect(result.current.modes.ltMode).toBe('pull');

    act(() => result.current.onModesChange({ ltSensitivity: 80 }));
    expect(result.current.modes.ltSensitivity).toBe(80);
    expect(JSON.parse(localStorage.getItem(BUILTIN_MODES_STORAGE_KEY) ?? '{}').driving.ltSensitivity).toBe(80);
    act(() => result.current.onHapticsChange(true));
    expect(localStorage.getItem(HAPTICS_STORAGE_KEY)).toBe('on');
  });

  it('falls back to Classic for a layout that no longer exists', () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, 'preset-gone');
    const { result } = renderHook(() => useJoystickSettings());
    expect(result.current.layout).toBe('classic');
  });

  it('creates, copies, edits, renames and deletes presets', () => {
    const { result } = renderHook(() => useJoystickSettings());
    act(() => result.current.onLayoutChange('driving'));
    act(() => result.current.onCreatePreset());
    const first: CustomPreset = result.current.customPresets[0];
    expect(first.name).toBe('Custom');
    expect(result.current.layout).toBe(first.id);
    expect(result.current.modes.ltMode).toBe('pull');

    act(() => result.current.onModesChange({ rtMode: 'tap' }));
    expect(result.current.customPresets[0].modes.rtMode).toBe('tap');

    act(() => result.current.onCreatePreset());
    expect(result.current.customPresets).toHaveLength(2);
    const copy = result.current.customPresets[1];
    expect(copy.name).toBe('Custom copy');
    expect(result.current.layout).toBe(copy.id);

    act(() => result.current.onRenamePreset(first.id, 'Racing'));
    expect(result.current.customPresets[0].name).toBe('Racing');
    act(() => result.current.onUpdatePreset(first.id, { dpadMode: 'separate' }));
    expect(result.current.customPresets[0].dpadMode).toBe('separate');

    act(() => result.current.onDeletePreset(first.id));
    expect(result.current.layout).toBe(copy.id);
    act(() => result.current.onDeletePreset(copy.id));
    expect(result.current.layout).toBe('classic');
    expect(JSON.parse(localStorage.getItem(CUSTOM_PRESETS_STORAGE_KEY) ?? 'null')).toEqual([]);

    act(() => result.current.onCreatePreset());
    expect(result.current.customPresets[0].name).toBe('Custom');
    expect(result.current.customPresets[0].modes.ltMode).toBe('tap');
  });
});
