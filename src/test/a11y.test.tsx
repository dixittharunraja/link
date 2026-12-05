// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import App from '../App';
import SettingsTab from '../components/SettingsTab';
import DeviceControlPanel from '../components/DeviceControlPanel';
import ModalDialog from '../components/ModalDialog';
import OnboardingWizard from '../components/OnboardingWizard';
import { FilesTab } from '../components/FileExplorerTab';
import { panelHandlers } from '../components/deviceControl/panelTestProps';
import { fakeLink } from './fakeLink';
import { dir, entry, serveFs } from './fsFixtures';
import { makePeer } from './peers';

const platform = vi.hoisted(() => ({ android: false }));
vi.mock('../utils/platform', () => ({
  get IS_ANDROID() {
    return platform.android;
  },
  IS_TV: false,
  GUEST_REMOTE_CONTROL_ID: 'guest-remote-control',
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    isMaximized: () => Promise.resolve(false),
    onResized: () => Promise.resolve(() => {}),
  }),
}));

// jsdom cannot compute colours, so contrast is left to the design tokens' own checks.
const AXE_OPTIONS = { rules: { 'color-contrast': { enabled: false } } };

/** Fails with the rule ids and the offending markup, which is far more useful than a bare count. */
async function expectNoViolations(container: Element, extraDisabled: string[] = []) {
  const rules = { ...AXE_OPTIONS.rules, ...Object.fromEntries(extraDisabled.map((id) => [id, { enabled: false }])) };
  const results = await axe(container, { rules });
  const report = results.violations.map((v) => `${v.id}: ${v.help}\n${v.nodes.map((n) => `  ${n.html}`).join('\n')}`);
  expect(report).toEqual([]);
}

beforeEach(() => {
  // axe probes a canvas for icon fonts; jsdom has none and would log "not implemented" for every probe.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  platform.android = false;
  sessionStorage.clear();
  window.history.replaceState(null, '', '#devices');
  localStorage.setItem('onboarding-completed', 'true');
});

afterEach(() => {
  vi.restoreAllMocks();
  fakeLink.setMobile(false);
});

describe('accessibility (axe)', () => {
  it('App on the desktop', async () => {
    const { container } = render(<App />);
    await screen.findByRole('navigation', { name: 'Main menu' });
    await expectNoViolations(container);
  });

  it('App on Android', async () => {
    platform.android = true;
    fakeLink.setMobile(true);
    const { container } = render(<App />);
    await screen.findByRole('banner');
    await expectNoViolations(container);
  });

  it('SettingsTab', async () => {
    const { container } = render(
      <SettingsTab deviceName="My PC" deviceId="me" onRename={() => Promise.resolve()} theme="dark" onThemeToggle={() => {}} onRequestMobilePermission={() => {}} />,
    );
    await screen.findByText('Network & privacy');
    await expectNoViolations(container);
  });

  it('the device panel', async () => {
    const peer = makePeer({ deviceId: 'phone-1', name: 'Pixel', incomingCapabilities: ['link.lock', 'link.flashlight', 'link.dnd'] });
    const { container } = render(
      <DeviceControlPanel deviceId={peer.deviceId} device={peer} selectedSinks={[]} isMediaActive={false} mprisState={null} peerCommands={{}} {...panelHandlers()} />,
    );
    await screen.findByRole('dialog', { name: 'Pixel' });
    await expectNoViolations(container);
  });

  it('ModalDialog', async () => {
    const { container } = render(<ModalDialog type="confirm" title="Delete it?" message="This cannot be undone." confirmLabel="Delete" onConfirm={() => {}} onCancel={() => {}} />);
    await expectNoViolations(container);
  });

  it('OnboardingWizard', async () => {
    const { container } = render(<OnboardingWizard isMobile={false} mobilePermissions={{}} onRequestPermission={() => Promise.resolve()} onComplete={() => {}} />);
    await expectNoViolations(container);
    await userEvent.setup().click(document.getElementById('onboarding-next-btn') as HTMLElement);
    await expectNoViolations(container);
  });

  it('the Files tab', async () => {
    serveFs({ '/sdcard': [entry('notes.txt'), dir('Music')] });
    const peer = makePeer({ deviceId: 'phone-1', name: 'Phone' });
    const { container } = render(<FilesTab peers={new Map([[peer.deviceId, peer]])} selectedDeviceId={peer.deviceId} />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Open Internal storage' }));
    await screen.findByRole('button', { name: 'Sort by Size' });
    await expectNoViolations(container);
  });
});
