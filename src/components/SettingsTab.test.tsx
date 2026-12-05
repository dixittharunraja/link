// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LinkApi } from '../types/link';
import { installLink } from '../test/mockLink';
import SettingsTab from './SettingsTab';

afterEach(() => {
  Reflect.deleteProperty(window, 'link');
});

function renderSettings(api: Partial<LinkApi>, props: Partial<React.ComponentProps<typeof SettingsTab>> = {}) {
  // The away section shows on both platforms and asks for the Tailscale state as it mounts.
  installLink({ getTailscaleStatus: () => Promise.resolve({ running: false, ip: null }), ...api });
  const onThemeToggle = vi.fn();
  const onRequestMobilePermission = vi.fn();
  render(
    <SettingsTab
      deviceName="My Phone"
      deviceId="me"
      onRename={() => Promise.resolve()}
      theme="dark"
      onThemeToggle={onThemeToggle}
      onRequestMobilePermission={onRequestMobilePermission}
      {...props}
    />,
  );
  return { onThemeToggle, onRequestMobilePermission };
}

/** The switch in the setting row whose title is `title` (ToggleRow's switch carries no label of its own). */
function switchFor(title: string): HTMLInputElement {
  let row: HTMLElement | null = screen.getByText(title);
  while (row && !row.querySelector('input[type="checkbox"]')) row = row.parentElement;
  if (!row) throw new Error(`no switch for ${title}`);
  return within(row).getByRole('switch');
}

describe('SettingsTab', () => {
  it('lists the Android permissions with their state and asks for a missing one', async () => {
    const user = userEvent.setup();
    const openAppSettings = vi.fn(() => Promise.resolve());
    const { onRequestMobilePermission } = renderSettings(
      { openAppSettings },
      { isMobile: true, mobilePermissions: { contacts: 'denied', phoneState: 'granted', batteryOpt: 'denied' } },
    );

    const contacts = screen.getByRole('switch', { name: 'Contacts' });
    const phone = screen.getByRole('switch', { name: 'Phone State' });
    expect(contacts).not.toBeChecked();
    expect(phone).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Battery optimization' })).toBeInTheDocument();

    await user.click(contacts);
    expect(onRequestMobilePermission).toHaveBeenCalledWith('contacts');
    // Android cannot revoke a permission from inside the app: turning one off opens its settings page.
    await user.click(phone);
    expect(openAppSettings).toHaveBeenCalledTimes(1);
    expect(onRequestMobilePermission).toHaveBeenCalledTimes(1);
  });

  it('explains a permission on request', async () => {
    const user = userEvent.setup();
    renderSettings({}, { isMobile: true, mobilePermissions: { contacts: 'denied' } });
    const why = screen.getByRole('button', { name: /Contacts sync · Why\?/ });
    expect(why).toHaveAttribute('aria-expanded', 'false');
    await user.click(why);
    expect(why).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/Matches incoming call\/message numbers/)).toBeInTheDocument();
  });

  it('on the phone, "Start with the phone" replaces Open on Startup', async () => {
    const onOpenAtLoginToggle = vi.fn();
    renderSettings({}, { isMobile: true, mobilePermissions: {}, openAtLogin: true, onOpenAtLoginToggle });
    expect(screen.queryByText('Open on Startup')).not.toBeInTheDocument();
    const toggle = switchFor('Start with the phone');
    expect(toggle).toBeChecked();
    await userEvent.setup().click(toggle);
    expect(onOpenAtLoginToggle).toHaveBeenCalledWith(false);
  });

  it('has no permissions card on the desktop', () => {
    renderSettings({}, { isMobile: false, mobilePermissions: { contacts: 'denied' } });
    expect(screen.queryByText('Permissions')).not.toBeInTheDocument();
  });

  it('switches theme through the segmented control', async () => {
    const user = userEvent.setup();
    const { onThemeToggle } = renderSettings({});
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('radio', { name: 'System' }));
    expect(onThemeToggle).toHaveBeenCalledWith('system');
  });

  it('turns the remote-access switch back off when saving it fails', async () => {
    const user = userEvent.setup();
    const setRemoteTailscaleEnabled = vi.fn((_on: boolean) => Promise.reject(new Error('Could not save')));
    renderSettings({
      getRemoteTailscaleEnabled: () => Promise.resolve(false),
      getTailscaleStatus: () => Promise.resolve({ running: false, ip: null }),
      setRemoteTailscaleEnabled,
    });
    const toggle = switchFor('Use Tailscale when away');
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    expect(setRemoteTailscaleEnabled).toHaveBeenCalledWith(true);
    await waitFor(() => expect(toggle).not.toBeChecked());
  });

  it('keeps the remote-access switch on when saving succeeds', async () => {
    const user = userEvent.setup();
    renderSettings({
      getRemoteTailscaleEnabled: () => Promise.resolve(false),
      getTailscaleStatus: () => Promise.resolve({ running: true, ip: '100.64.0.1' }),
      setRemoteTailscaleEnabled: () => Promise.resolve(),
    });
    const toggle = switchFor('Use Tailscale when away');
    await user.click(toggle);
    expect(toggle).toBeChecked();
    expect(await screen.findByText(/100\.64\.0\.1/)).toBeInTheDocument();
  });
});
