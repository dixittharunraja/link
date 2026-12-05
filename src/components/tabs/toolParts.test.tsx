// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../../test/fakeLink';
import { useActiveTools } from './useActiveTools';
import ToolCard from './ToolCard';
import ToolPanel from './ToolPanel';
import { TOOLS } from './toolList';
import '../../i18n/en/tools';

const identity = { deviceId: 'me', deviceName: 'Desk' };

describe('useActiveTools', () => {
  it('counts paired sessions of every input guest mode and listening audio', async () => {
    fakeLink.mock('getAudioSinkStatus').mockResolvedValue({ listening: true });
    fakeLink.mock('getPortalStatus').mockResolvedValue({ connected: false, transferring: true });
    fakeLink.mock('getJoystickStatus').mockResolvedValue({ connectedControllers: [] });
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      pairedSessions: [{ mode: 'remotecontrol' } as never, { mode: 'extendscreen' } as never],
    });
    const { result } = renderHook(() => useActiveTools());
    await waitFor(() => expect(result.current['extend-screen']).toBe(true));
    expect(result.current).toMatchObject({
      'audio-sink': true,
      'file-transfer': true,
      joystick: false,
      presenter: false,
      'remote-input': false,
      'remote-control': true,
    });
  });
});

describe('ToolCard', () => {
  const audio = TOOLS[0];

  it('is a button named by the tool and described by its blurb, which opens the tool', async () => {
    const onOpen = vi.fn();
    render(<ToolCard tool={audio} active={false} onOpen={onOpen} />);
    const button = screen.getByRole('button', { name: 'Audio Sink' });
    expect(button).toHaveAccessibleDescription(/Stream audio/);
    expect(document.querySelector('.tab-tool-live')).toBeNull();
    await userEvent.setup().click(button);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('shows the active badge while the tool has a live session', () => {
    render(<ToolCard tool={audio} active onOpen={() => {}} />);
    expect(screen.getByRole('button', { name: 'Audio Sink (active)' })).toBeInTheDocument();
    // A dot in the corner, outside the layout; the name carries "(active)".
    expect(document.querySelector('.tab-tool-live')).toHaveAttribute('title', 'Active in background');
  });
});

describe('ToolPanel', () => {
  it('renders nothing for Walkie Talkie, which App keeps mounted elsewhere', () => {
    const { container } = render(
      <ToolPanel tool="walkie-talkie" peers={new Map()} localIdentity={identity} isMobile={false} onClose={() => {}} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
