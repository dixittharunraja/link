// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import React, { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DevicePermissionsModal from './DevicePermissionsModal';
import PermissionDisclosure from './app/PermissionDisclosure';
import { fakeLink } from '../test/fakeLink';

/** The modal with real permission state, as ConnectionsTab gives it. */
const Harness: React.FC<{ localDeviceType?: string; initial?: Record<string, boolean>; onSet?: (k: string, v: boolean) => void; onClose?: () => void }> = ({
  localDeviceType,
  initial = {},
  onSet = () => {},
  onClose = () => {},
}) => {
  const [perms, setPerms] = useState<Record<string, boolean>>(initial);
  return (
    <>
      <DevicePermissionsModal
        deviceName="Pixel"
        localDeviceType={localDeviceType}
        getPermission={(k) => perms[k] ?? false}
        setPermission={(k, v) => {
          onSet(k, v);
          setPerms((p) => ({ ...p, [k]: v }));
        }}
        onClose={onClose}
      />
      <PermissionDisclosure />
    </>
  );
};

describe('DevicePermissionsModal', () => {
  it('on a PC offers input, joystick and commands but not phone-only toggles', async () => {
    const onSet = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<Harness localDeviceType="desktop" onSet={onSet} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Pixel permissions' })).toBeInTheDocument();
    for (const name of ['Clipboard sync', 'Allow file access', 'Allow remote input', 'Allow location', 'Allow remote control and extend screen', 'Allow joystick', 'Allow run command']) {
      expect(screen.getByRole('switch', { name })).not.toBeChecked();
    }
    expect(screen.queryByRole('switch', { name: 'Allow telephony' })).not.toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Allow camera as webcam' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Clipboard sync' }));
    await user.click(screen.getByRole('switch', { name: 'Allow joystick' }));
    await user.click(screen.getByRole('switch', { name: 'Allow run command' }));
    await user.click(screen.getByRole('switch', { name: 'Allow remote control and extend screen' }));
    // Off Android nothing needs asking first.
    await user.click(screen.getByRole('switch', { name: 'Allow file access' }));
    await user.click(screen.getByRole('switch', { name: 'Allow remote input' }));
    await user.click(screen.getByRole('switch', { name: 'Allow location' }));
    expect(onSet.mock.calls).toEqual([
      ['clipboard', true],
      ['joystick', true],
      ['runcommand', true],
      ['remotecontrol', true],
      ['fileaccess', true],
      ['remoteinput', true],
      ['location', true],
    ]);
    expect(screen.getByRole('switch', { name: 'Allow file access' })).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('a TV has no location toggle', () => {
    render(<Harness localDeviceType="tv" />);
    expect(screen.queryByRole('switch', { name: 'Allow location' })).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Allow remote input' })).toBeInTheDocument();
  });

  it('on a phone, explains and asks Android before turning on a feature, and keeps it off on Not now', async () => {
    fakeLink.setMobile(true);
    fakeLink.mock('checkPermissions').mockResolvedValue({ phoneState: 'denied', contacts: 'denied' });
    const onSet = vi.fn();
    const user = userEvent.setup();
    render(<Harness localDeviceType="phone" onSet={onSet} />);
    expect(screen.queryByRole('switch', { name: 'Allow joystick' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Allow camera as webcam' }));
    expect(onSet).toHaveBeenLastCalledWith('camera', true);

    await user.click(screen.getByRole('switch', { name: 'Allow telephony' }));
    await user.click(await screen.findByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Not now' })).not.toBeInTheDocument());
    expect(onSet).not.toHaveBeenCalledWith('telephony', true);
    expect(screen.getByRole('switch', { name: 'Allow telephony' })).not.toBeChecked();

    // Notification mirroring needs notification access: Continue asks for it, then the toggle turns on.
    fakeLink.mock('checkNotificationAccess').mockResolvedValue({ enabled: false });
    await user.click(screen.getByRole('switch', { name: 'Allow notification mirroring' }));
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith('notification', true));
    expect(fakeLink.mock('requestNotificationAccess')).toHaveBeenCalled();
  });

  it('turning a feature off never asks', async () => {
    fakeLink.setMobile(true);
    const onSet = vi.fn();
    render(<Harness localDeviceType="phone" initial={{ telephony: true }} onSet={onSet} />);
    await userEvent.setup().click(screen.getByRole('switch', { name: 'Allow telephony' }));
    expect(onSet).toHaveBeenCalledWith('telephony', false);
    expect(fakeLink.mock('checkPermissions')).not.toHaveBeenCalled();
  });

  it('on a phone without location access, offers to allow it', async () => {
    fakeLink.setMobile(true);
    fakeLink.mock('getLocationAccess').mockResolvedValue({ granted: false, precise: false, background: false });
    fakeLink.mock('checkPermissions').mockResolvedValue({ location: 'denied' });
    const user = userEvent.setup();
    render(<Harness localDeviceType="phone" initial={{ location: true }} />);
    expect(await screen.findByText(/Link has no location access/)).toBeInTheDocument();
    fakeLink.mock('getLocationAccess').mockResolvedValue({ granted: true, precise: false, background: false });
    await user.click(screen.getByRole('button', { name: 'Allow location' }));
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    // "All the time" is explained and asked for on its own, right after.
    expect(await screen.findByText(/while it is locked and Link is closed/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/Only approximate location is allowed/)).toBeInTheDocument();
    expect(fakeLink.mock('requestMobilePermission')).toHaveBeenCalledWith('location');
    expect(fakeLink.mock('requestMobilePermission')).toHaveBeenCalledWith('backgroundLocation');
    // Declined (still foreground only): the dialog says what that means and offers to ask again.
    expect(screen.getByText(/Location works only while Link is open/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow all the time' })).toBeInTheDocument();
  });
});
