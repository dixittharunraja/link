// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, renderHook, waitFor } from '@testing-library/react';
import { fakeLink } from '../../test/fakeLink';
import { useActiveTools } from './useActiveTools';
import ToolPanel from './ToolPanel';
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

describe('ToolPanel', () => {
  it('renders nothing for Walkie Talkie, which App keeps mounted elsewhere', () => {
    const { container } = render(
      <ToolPanel tool="walkie-talkie" peers={new Map()} localIdentity={identity} isMobile={false} onClose={() => {}} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
