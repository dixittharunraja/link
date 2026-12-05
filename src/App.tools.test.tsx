// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type React from 'react';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';
import type ToolsTab from './components/ToolsTab';
import { fakeLink } from './test/fakeLink';
import { makeConnected } from './test/peers';

// How App wires the Tools page: the page itself is tested on its own (components/ToolsTab.test.tsx), so here
// it is a stand-in with one button per hand-off, and the overlays are stand-ins showing what they were given.
vi.mock('./utils/platform', () => ({
  IS_ANDROID: true,
  IS_TV: false,
  GUEST_REMOTE_CONTROL_ID: 'guest-remote-control',
}));

type ToolsProps = React.ComponentProps<typeof ToolsTab>;
vi.mock('./components/ToolsTab', () => ({
  default: (props: ToolsProps) => (
    <section aria-label="Tool stand-in">
      <p>{`Shared files: ${props.sharedFiles?.length ?? 0}`}</p>
      <p>{props.remoteControlViewing ? 'Viewing' : 'Not viewing'}</p>
      <p>{props.extendScreenViewing ? 'Extending' : 'Not extending'}</p>
      <p>{props.walkieTalkieActive ? 'Talking' : 'Silent'}</p>
      <button type="button" onClick={props.onOpenWalkieTalkie}>Open walkie</button>
      <button type="button" onClick={() => props.onShowPresenter?.('http://10.0.0.9:8080/', 'desktop')}>Present to guest host</button>
      <button type="button" onClick={() => props.onShowPresenter?.('10.0.0.50')}>Present to paired PC</button>
      <button type="button" onClick={() => props.onShowTouchpad?.('10.0.0.9')}>Touchpad on guest host</button>
      <button type="button" onClick={() => props.onShowRemoteControl?.('tv')}>View guest host</button>
      <button type="button" onClick={() => props.onShowExtendScreenGuest?.('desktop')}>Extend guest host</button>
      <button type="button" onClick={props.onSharedFilesHandled}>Files handled</button>
    </section>
  ),
}));

interface OverlayStubProps {
  deviceId: string;
  deviceName?: string;
  hostDeviceType?: string;
  secondScreen?: boolean;
  onClose: () => void;
}
const overlayStub = (label: string) => ({
  default: (props: OverlayStubProps) => (
    <div role="region" aria-label={label}>
      <span>{[props.deviceId, props.deviceName, props.hostDeviceType, props.secondScreen ? 'second' : ''].filter(Boolean).join('|')}</span>
      <button type="button" onClick={props.onClose}>close {label}</button>
    </div>
  ),
});
vi.mock('./components/PresenterOverlay', () => overlayStub('presenter'));
vi.mock('./components/RemoteInputOverlay', () => overlayStub('touchpad'));
vi.mock('./components/RemoteControlViewer', () => overlayStub('viewer'));
vi.mock('./components/WalkieTalkieTab', () => ({
  default: ({ onSessionActiveChange }: { onSessionActiveChange: (active: boolean) => void }) => (
    <button type="button" onClick={() => onSessionActiveChange(true)}>Start talking</button>
  ),
}));

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '#tools');
  localStorage.setItem('onboarding-completed', 'true');
  fakeLink.setMobile(true);
});

const tools = async () => within(await screen.findByRole('region', { name: 'Tool stand-in' }));

describe('App wiring of the Tools page', () => {
  it('opens Walkie Talkie, reports its session to the page, and closes it', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click((await tools()).getByRole('button', { name: 'Open walkie' }));
    const dialog = await screen.findByRole('dialog', { name: 'Walkie Talkie' });
    await user.click(await within(dialog).findByRole('button', { name: 'Start talking' }));
    expect((await tools()).getByText('Talking')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Walkie Talkie' })).not.toBeInTheDocument();
  });

  it('presents to an unpaired host by its address, and to a paired PC over its connection', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() =>
      fakeLink.emit('onDeviceConnected', makeConnected({ deviceId: 'pc1', deviceName: 'Office PC', deviceType: 'desktop', ipAddress: '10.0.0.50' }), true),
    );
    await user.click((await tools()).getByRole('button', { name: 'Present to guest host' }));
    expect(await screen.findByRole('region', { name: 'presenter' })).toHaveTextContent('10.0.0.9|desktop');
    await user.click(screen.getByRole('button', { name: 'close presenter' }));
    expect(screen.queryByRole('region', { name: 'presenter' })).not.toBeInTheDocument();

    await user.click((await tools()).getByRole('button', { name: 'Present to paired PC' }));
    expect(await screen.findByRole('region', { name: 'presenter' })).toHaveTextContent('pc1|desktop');
  });

  it('opens the touchpad on an unpaired host', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click((await tools()).getByRole('button', { name: 'Touchpad on guest host' }));
    expect(await screen.findByRole('region', { name: 'touchpad' })).toHaveTextContent('10.0.0.9');
  });

  it('views an unpaired host, or extends it, and tells the page which', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect((await tools()).getByText('Not viewing')).toBeInTheDocument();
    await user.click((await tools()).getByRole('button', { name: 'View guest host' }));
    expect(await screen.findByRole('region', { name: 'viewer' })).toHaveTextContent('guest-remote-control|TV|tv');
    expect((await tools()).getByText('Viewing')).toBeInTheDocument();
    expect((await tools()).getByText('Not extending')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'close viewer' }));
    expect((await tools()).getByText('Not viewing')).toBeInTheDocument();

    await user.click((await tools()).getByRole('button', { name: 'Extend guest host' }));
    expect(await screen.findByRole('region', { name: 'viewer' })).toHaveTextContent('guest-remote-control|PC|desktop|second');
    expect((await tools()).getByText('Extending')).toBeInTheDocument();
  });

  it('hands shared files to the page and clears them once handled', async () => {
    fakeLink.mock('takePendingSharedFiles').mockResolvedValue(['content://a.jpg', 'content://b.jpg']);
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByText('Shared files: 2')).toBeInTheDocument();
    await user.click((await tools()).getByRole('button', { name: 'Files handled' }));
    expect(screen.getByText('Shared files: 0')).toBeInTheDocument();
  });
});
