// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import React, { useState } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ErrorBoundary from './ErrorBoundary';
import PairRequestPrompt from './PairRequestPrompt';
import PermissionDisclosure from './PermissionDisclosure';
import RingingAlert from './RingingAlert';
import { ensureAndroidPermission, getDisclosure } from '../../utils/permissionPrompt';
import { fakeLink } from '../../test/fakeLink';
import { dismissToast, getToasts } from '../../utils/toast';

const Boom: React.FC<{ fail: boolean; message?: string }> = ({ fail, message = 'kaput' }) => {
  if (fail) throw new Error(message);
  return <p>All good</p>;
};

describe('ErrorBoundary', () => {
  it('shows the error with a way out, and Try again renders the children again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = userEvent.setup();
    const Harness = () => {
      const [fail, setFail] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setFail(false)}>fix</button>
          <ErrorBoundary>
            <Boom fail={fail} />
          </ErrorBoundary>
        </>
      );
    };
    render(<Harness />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Something went wrong');
    expect(alert).toHaveTextContent('kaput');
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'fix' }));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('All good')).toBeInTheDocument();
  });

  it('falls back to a generic body for an error without a message and clears on a new reset key', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { rerender } = render(
      <ErrorBoundary resetKey="a" fullScreen>
        <Boom fail message="" />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/This part of Link hit an error/);
    rerender(
      <ErrorBoundary resetKey="b" fullScreen>
        <Boom fail={false} />
      </ErrorBoundary>,
    );
    expect(screen.getByText('All good')).toBeInTheDocument();
  });

  it('reloads the window from Reload', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, reload } });
    try {
      render(
        <ErrorBoundary>
          <Boom fail />
        </ErrorBoundary>,
      );
      await userEvent.setup().click(screen.getByRole('button', { name: 'Reload' }));
      expect(reload).toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });
});

describe('PairRequestPrompt', () => {
  const request = { deviceId: 'abcdef123456', deviceName: 'Pixel', deviceType: 'phone', verificationKey: 'A1B2C3D4' };

  it('shows the code to compare and accepts', async () => {
    const onDone = vi.fn();
    render(<PairRequestPrompt request={request} onDone={onDone} />);
    // Grouped in two halves, and the buttons ask whether the codes match.
    expect(screen.getByText('A1B2 C3D4')).toBeInTheDocument();
    expect(screen.getByText('Check that Pixel shows the same code')).toBeInTheDocument();
    expect(screen.getByText(/Pixel wants to join your trusted pool \(abcdef12\)/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Codes match, pair' }));
    expect(fakeLink.mock('acceptPairing')).toHaveBeenCalledWith('abcdef123456');
    expect(onDone).toHaveBeenCalled();
  });

  it('arriving over another dialog, it is a dialog of its own and takes focus', () => {
    const other = document.createElement('button');
    document.body.appendChild(other);
    other.focus();
    render(<PairRequestPrompt request={request} onDone={() => {}} />);
    const prompt = screen.getByRole('alertdialog', { name: 'Add to Trusted Pool' });
    expect(prompt).toContainElement(document.activeElement as HTMLElement);
    other.remove();
  });

  it('rejects, or rejects and blocks with the device name and type', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const { unmount } = render(<PairRequestPrompt request={request} onDone={onDone} />);
    await user.click(screen.getByRole('button', { name: 'They don’t match' }));
    expect(fakeLink.mock('rejectPairing')).toHaveBeenLastCalledWith('abcdef123456', false);
    // Different codes may mean an attack, and the user is told so.
    expect(getToasts().map((i) => i.message).join()).toMatch(/something on this network/);
    getToasts().forEach((i) => dismissToast(i.id));
    unmount();

    render(<PairRequestPrompt request={request} onDone={onDone} />);
    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(fakeLink.mock('rejectPairing')).toHaveBeenLastCalledWith('abcdef123456', true, 'Pixel', 'phone');
    expect(onDone).toHaveBeenCalledTimes(2);
  });

  it('closes at once and reports a native refusal to accept or reject afterwards', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    fakeLink.mock('acceptPairing').mockRejectedValue(new Error('device left'));
    fakeLink.mock('rejectPairing').mockRejectedValue(new Error('gone'));
    const { unmount } = render(<PairRequestPrompt request={request} onDone={onDone} />);
    await user.click(screen.getByRole('button', { name: 'Codes match, pair' }));
    expect(onDone).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(getToasts().map((i) => i.message)).toContain('Could not accept the pair request: device left'),
    );
    unmount();

    render(<PairRequestPrompt request={request} onDone={onDone} />);
    await user.click(screen.getByRole('button', { name: 'Block' }));
    await waitFor(() =>
      expect(getToasts().map((i) => i.message)).toContain('Could not turn down the pair request: gone'),
    );
    getToasts().forEach((i) => dismissToast(i.id));
  });

  it('shows no code for a device that scanned the QR, and dashes when none came', () => {
    const { unmount } = render(<PairRequestPrompt request={{ ...request, viaQr: true }} onDone={() => {}} />);
    // The scanner checked this device; what is left is whether it is yours, so its name and type lead.
    expect(screen.getByText(/Pixel \(phone\) scanned the QR code on your screen/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pair' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeInTheDocument();
    unmount();
    render(<PairRequestPrompt request={{ ...request, verificationKey: null }} onDone={() => {}} />);
    expect(screen.getByText('------')).toBeInTheDocument();
  });
});

describe('PermissionDisclosure with ensureAndroidPermission', () => {
  it('resolves true at once off Android without showing anything', async () => {
    render(<PermissionDisclosure />);
    await expect(ensureAndroidPermission('location')).resolves.toBe(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('on a phone explains the permission, then asks Android on Continue', async () => {
    fakeLink.setMobile(true);
    fakeLink.mock('checkPermissions').mockResolvedValue({ location: 'denied' });
    render(<PermissionDisclosure />);
    let result: Promise<boolean> = Promise.resolve(false);
    act(() => {
      result = ensureAndroidPermission('location');
    });
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/never to a server/);
    expect(screen.getByRole('button', { name: 'Continue' })).toHaveFocus();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Continue' }));
    await expect(result).resolves.toBe(true);
    expect(fakeLink.mock('requestMobilePermission')).toHaveBeenCalledWith('location');
    expect(fakeLink.mock('refreshLocationAccess')).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('leaves the feature off on Not now, and does not ask Android', async () => {
    fakeLink.setMobile(true);
    fakeLink.mock('checkAllFilesAccess').mockResolvedValue({ enabled: false });
    render(<PermissionDisclosure />);
    let result: Promise<boolean> = Promise.resolve(true);
    act(() => {
      result = ensureAndroidPermission('allFiles');
    });
    await screen.findByRole('dialog');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Not now' }));
    await expect(result).resolves.toBe(false);
    expect(fakeLink.mock('requestAllFilesAccess')).not.toHaveBeenCalled();
  });

  it('declines the first request when a second replaces it, and Escape declines too', async () => {
    fakeLink.setMobile(true);
    fakeLink.mock('checkDndPermission').mockResolvedValue({ granted: false });
    fakeLink.mock('checkOverlayPermission').mockResolvedValue({ enabled: false });
    render(<PermissionDisclosure />);
    let first: Promise<boolean> = Promise.resolve(true);
    let second: Promise<boolean> = Promise.resolve(true);
    act(() => {
      first = ensureAndroidPermission('dnd');
    });
    await screen.findByRole('dialog');
    act(() => {
      second = ensureAndroidPermission('overlay');
    });
    await expect(first).resolves.toBe(false);
    await act(async () => {
      await Promise.resolve();
    });
    expect(getDisclosure()?.key).toBe('overlay');
    await userEvent.setup().keyboard('{Escape}');
    await expect(second).resolves.toBe(false);
  });

  it('treats a failed check as not granted and a failed request as declined', async () => {
    fakeLink.setMobile(true);
    fakeLink.mock('checkAccessibility').mockRejectedValue(new Error('no service'));
    fakeLink.mock('requestAccessibility').mockRejectedValue(new Error('denied'));
    render(<PermissionDisclosure />);
    let result: Promise<boolean> = Promise.resolve(true);
    act(() => {
      result = ensureAndroidPermission('accessibility');
    });
    await screen.findByRole('dialog');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Continue' }));
    await expect(result).resolves.toBe(false);
  });

  it('uses a generic title for a key without a reason', async () => {
    fakeLink.setMobile(true);
    render(<PermissionDisclosure />);
    // An unknown key counts as granted, so the dialog is only reachable through a key that is checked.
    fakeLink.mock('isBatteryOptimizationIgnored').mockResolvedValue({ isIgnoring: false });
    let result: Promise<boolean> = Promise.resolve(false);
    act(() => {
      result = ensureAndroidPermission('batteryOpt');
    });
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAccessibleName();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Continue' }));
    await expect(result).resolves.toBe(true);
    expect(fakeLink.mock('requestIgnoreBatteryOptimizations')).toHaveBeenCalled();
  });
});

describe('RingingAlert', () => {
  it('is an alert dialog whose Stop button takes the first press', async () => {
    const onStop = vi.fn();
    render(<RingingAlert onStop={onStop} />);
    const dialog = screen.getByRole('alertdialog', { name: 'This device is ringing' });
    expect(dialog).toHaveAccessibleDescription('A paired device used Find My Device.');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Stop ringing' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});
