// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Inbox } from 'lucide-react';
import Sidebar from './Sidebar';
import TopBar from './TopBar';
import DesktopTitleBar from './DesktopTitleBar';
import { BatteryIndicator } from './BatteryIcon';
import { DeviceIcon } from './DeviceIcon';
import LocalDeviceCard from './shared/LocalDeviceCard';
import EmptyState from './shared/EmptyState';
import PageHeader from './shared/PageHeader';
import Logo from './shared/Logo';
import Toaster from './shared/Toaster';
import { toast } from '../utils/toast';

const platform = vi.hoisted(() => ({ tv: false }));
vi.mock('../utils/platform', () => ({
  IS_ANDROID: false,
  get IS_TV() {
    return platform.tv;
  },
  GUEST_REMOTE_CONTROL_ID: 'guest-remote-control',
}));

const win = vi.hoisted(() => {
  let resized: (() => void) | null = null;
  const state = { maximized: false };
  const appWindow = {
    isMaximized: vi.fn(() => Promise.resolve(state.maximized)),
    onResized: vi.fn((cb: () => void) => {
      resized = cb;
      return Promise.resolve(() => {
        resized = null;
      });
    }),
    minimize: vi.fn(() => Promise.resolve()),
    maximize: vi.fn(() => Promise.resolve()),
    unmaximize: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
  };
  return { state, appWindow, fireResize: () => resized?.() };
});
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => win.appWindow }));

function stubLocation() {
  const original = window.location;
  const reload = vi.fn();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...original, reload } });
  return { reload, restore: () => Object.defineProperty(window, 'location', { configurable: true, value: original }) };
}

describe('Sidebar', () => {
  it('lists every page as a button and marks the current one', async () => {
    const setActiveTab = vi.fn();
    render(<Sidebar activeTab="tools" setActiveTab={setActiveTab} />);
    const nav = screen.getByRole('navigation', { name: 'Main menu' });
    expect(nav.querySelectorAll('button')).toHaveLength(6);
    expect(screen.getByRole('button', { name: 'Tools' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Settings' })).not.toHaveAttribute('aria-current');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Shell Commands' }));
    expect(setActiveTab).toHaveBeenCalledWith('commands');
  });

  it('leaves out shell commands on a phone', () => {
    render(<Sidebar activeTab="devices" setActiveTab={() => {}} isMobile />);
    expect(screen.queryByRole('button', { name: 'Shell Commands' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connections' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('LocalDeviceCard', () => {
  it('shows the first address and how many more, and lists them all when opened', async () => {
    const user = userEvent.setup();
    render(<LocalDeviceCard deviceName="Desk" ipAddress="10.0.0.2" ipAddresses={['10.0.0.2', '127.0.0.1', '192.168.0.9']} />);
    const button = screen.getByRole('button', { name: 'Desk 10.0.0.2 (+1), this device, online. Show addresses' });
    expect(button).toHaveTextContent('(+1)');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const list = screen.getByRole('list', { name: 'Network addresses' });
    expect(list.querySelectorAll('[role="listitem"]')).toHaveLength(2);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    await user.click(button);
    await user.click(document.body);
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('says offline with no network when there is no usable address', async () => {
    render(<LocalDeviceCard deviceName="" ipAddress="No IP Detected" />);
    const button = screen.getByRole('button', { name: 'Loading… No network, this device, Offline. Show addresses' });
    await userEvent.setup().click(button);
    expect(screen.getByText('No active network address found')).toBeInTheDocument();
  });

  it('falls back to the single address when no list is given', () => {
    render(<LocalDeviceCard deviceName="Desk" ipAddress="10.0.0.7" />);
    expect(screen.getByRole('button', { name: /^Desk 10\.0\.0\.7, this device, online/ })).toBeInTheDocument();
  });
});

describe('TopBar', () => {
  it('shows the logo and this device, and a sidebar toggle on desktop only', async () => {
    const onToggle = vi.fn();
    const { rerender } = render(<TopBar deviceName="Desk" ipAddress="10.0.0.2" isMobile={false} onToggleSidebar={onToggle} />);
    expect(screen.getByRole('banner')).toHaveTextContent('Link');
    const toggle = screen.getByRole('button', { name: 'Collapse sidebar' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await userEvent.setup().click(toggle);
    expect(onToggle).toHaveBeenCalled();
    rerender(<TopBar deviceName="Desk" isMobile={false} isSidebarCollapsed onToggleSidebar={onToggle} />);
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute('aria-expanded', 'false');
    rerender(<TopBar deviceName="Desk" isMobile onToggleSidebar={onToggle} />);
    expect(screen.queryByRole('button', { name: /sidebar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  });

  it('offers a reload button on a TV, which has no pull-to-refresh', async () => {
    platform.tv = true;
    const loc = stubLocation();
    try {
      render(<TopBar deviceName="Living room" isMobile />);
      await userEvent.setup().click(screen.getByRole('button', { name: 'Reload' }));
      expect(loc.reload).toHaveBeenCalled();
    } finally {
      platform.tv = false;
      loc.restore();
    }
  });
});

describe('DesktopTitleBar', () => {
  it('renders nothing on a phone', () => {
    const { container } = render(<DesktopTitleBar isMobile deviceName="Phone" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('drives the window: minimize, maximize/restore, close, and follows resizes', async () => {
    win.state.maximized = false;
    const user = userEvent.setup();
    render(<DesktopTitleBar isMobile={false} deviceName="Desk" ipAddress="10.0.0.2" />);
    const controls = screen.getByRole('group', { name: 'Window controls' });
    expect(controls).toBeInTheDocument();
    await waitFor(() => expect(win.appWindow.onResized).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: 'Minimize' }));
    await waitFor(() => expect(win.appWindow.minimize).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: 'Maximize' }));
    await waitFor(() => expect(win.appWindow.maximize).toHaveBeenCalled());
    expect(await screen.findByRole('button', { name: 'Restore' })).toBeInTheDocument();

    win.state.maximized = true;
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(win.appWindow.unmaximize).toHaveBeenCalled());
    expect(await screen.findByRole('button', { name: 'Maximize' })).toBeInTheDocument();

    // The window was maximized some other way (a double-click on the title, a snap).
    win.state.maximized = true;
    await act(async () => {
      win.fireResize();
    });
    expect(await screen.findByRole('button', { name: 'Restore' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(win.appWindow.close).toHaveBeenCalled());
  });

  it('goes back, forward and reloads through the page history', async () => {
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const forward = vi.spyOn(window.history, 'forward').mockImplementation(() => {});
    const loc = stubLocation();
    try {
      const user = userEvent.setup();
      render(<DesktopTitleBar isMobile={false} />);
      const history = screen.getByRole('group', { name: 'History' });
      expect(history).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Back' }));
      await user.click(screen.getByRole('button', { name: 'Forward' }));
      await user.click(screen.getByRole('button', { name: 'Reload' }));
      expect(back).toHaveBeenCalled();
      expect(forward).toHaveBeenCalled();
      expect(loc.reload).toHaveBeenCalled();
    } finally {
      loc.restore();
    }
  });

  it('logs instead of throwing when the window call fails', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    win.appWindow.minimize.mockRejectedValueOnce(new Error('gone'));
    win.appWindow.isMaximized.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('gone'));
    win.appWindow.close.mockRejectedValueOnce(new Error('gone'));
    const user = userEvent.setup();
    render(<DesktopTitleBar isMobile={false} />);
    await user.click(screen.getByRole('button', { name: 'Minimize' }));
    await user.click(screen.getByRole('button', { name: 'Maximize' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(err).toHaveBeenCalledTimes(3));
  });
});

describe('BatteryIndicator', () => {
  it('names the level and charging state', () => {
    render(<BatteryIndicator level={57.4} charging />);
    expect(screen.getByRole('img', { name: 'Battery 57%, charging' })).toBeInTheDocument();
  });

  it('clamps the level, and an empty battery draws no fill', () => {
    const { container, rerender } = render(<BatteryIndicator level={140} />);
    expect(screen.getByRole('img', { name: 'Battery 100%' })).toBeInTheDocument();
    rerender(<BatteryIndicator level={-5} />);
    expect(screen.getByRole('img', { name: 'Battery 0%' })).toBeInTheDocument();
    expect(container.querySelectorAll('rect')).toHaveLength(1);
  });
});

describe('DeviceIcon', () => {
  it('draws a different, hidden icon for each device type', () => {
    const shapes = ['tablet', 'laptop', 'tv', 'phone', undefined].map((type) => {
      const { container, unmount } = render(<DeviceIcon deviceType={type} />);
      const svg = container.querySelector('svg');
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      const html = svg?.innerHTML ?? '';
      unmount();
      return html;
    });
    // Every type, and an unknown one, has its own shape: an unknown device is never drawn as a phone.
    expect(new Set(shapes).size).toBe(5);
  });
});

describe('shared bits', () => {
  it('EmptyState shows a hint and an action, and announces errors', () => {
    const { rerender } = render(<EmptyState icon={Inbox} title="Nothing here" hint="Add something" action={<button type="button">Add</button>} />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Add something')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
    rerender(<EmptyState title="Could not load" tone="error" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load');
  });

  it('PageHeader is a level-one heading with optional controls', () => {
    render(
      <PageHeader title="Tools" icon={Inbox}>
        <button type="button">Extra</button>
      </PageHeader>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Tools' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Extra' })).toBeInTheDocument();
  });

  it('Logo is named when alone and decorative beside the word', () => {
    const { rerender } = render(<Logo />);
    expect(screen.getByRole('img', { name: 'Link' })).toBeInTheDocument();
    rerender(<Logo showText withBackground />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText('Link')).toBeInTheDocument();
  });
});

describe('Toaster', () => {
  it('announces errors assertively and other notices politely, and dismisses them', async () => {
    vi.useFakeTimers();
    try {
      render(<Toaster />);
      act(() => {
        toast.error('Upload failed');
        toast.success('Saved');
        toast.info('Heads up');
      });
      expect(screen.getByRole('alert')).toHaveTextContent('Upload failed');
      const status = screen.getByRole('status');
      expect(status).toHaveTextContent('Saved');
      expect(status).toHaveTextContent('Heads up');

      // The same message again shows once.
      act(() => {
        toast.info('Heads up');
      });
      expect(screen.getAllByText('Heads up')).toHaveLength(1);

      act(() => {
        screen.getAllByRole('button', { name: 'Dismiss' })[0].click();
      });
      expect(screen.getByRole('alert')).toBeEmptyDOMElement();

      act(() => {
        vi.advanceTimersByTime(4000);
      });
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps only the newest three', () => {
    vi.useFakeTimers();
    try {
      render(<Toaster />);
      act(() => {
        ['one', 'two', 'three', 'four'].forEach((m) => toast.info(m));
      });
      expect(screen.queryByText('one')).not.toBeInTheDocument();
      expect(screen.getByText('four')).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(5000);
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
