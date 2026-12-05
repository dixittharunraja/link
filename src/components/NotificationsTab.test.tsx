// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import NotificationsTab from './NotificationsTab';
import { dismissToast, getToasts } from '../utils/toast';

afterEach(() => getToasts().forEach((i) => dismissToast(i.id)));

const ITEMS = [
  { key: 'a', deviceId: 'phone-1234567890', body: { id: '1', appName: 'Chat', title: 'Ana', text: 'Lunch?', requestReplyId: 'r1' } },
  { key: 'b', deviceId: 'unknown-device-xyz', body: { id: '2', appName: 'Mail' } },
];
const peers = new Map([['phone-1234567890', { name: 'Pixel' }]]);

describe('NotificationsTab', () => {
  it('shows an empty state when there are no notifications', () => {
    render(<NotificationsTab notifications={[]} onReply={vi.fn()} />);
    expect(screen.getByText('No notifications yet')).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('lists notifications with their source device and app', () => {
    render(<NotificationsTab notifications={ITEMS} peers={peers} onReply={vi.fn()} />);
    const items = within(screen.getByRole('list', { name: 'Notifications' })).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText('Pixel • Chat')).toBeInTheDocument();
    expect(within(items[0]).getByText('Ana')).toBeInTheDocument();
    expect(within(items[0]).getByText('Lunch?')).toBeInTheDocument();
    // No title: the app name is the heading and there is no reply box.
    expect(within(items[1]).getByText('Mail')).toBeInTheDocument();
    expect(within(items[1]).queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('sends a trimmed reply with Enter and clears the box once sent', async () => {
    const user = userEvent.setup();
    const onReply = vi.fn().mockResolvedValue(undefined);
    render(<NotificationsTab notifications={ITEMS} peers={peers} onReply={onReply} />);
    const box = screen.getByRole('textbox', { name: 'Reply to Chat' });
    await user.type(box, '  on my way  {Enter}');
    expect(onReply).toHaveBeenCalledWith('phone-1234567890', 'r1', 'on my way', 'a');
    expect(box).toHaveValue('');
  });

  it('ignores an empty reply', async () => {
    const user = userEvent.setup();
    const onReply = vi.fn().mockResolvedValue(undefined);
    render(<NotificationsTab notifications={ITEMS} onReply={onReply} />);
    await user.click(screen.getByRole('button', { name: 'Send reply to Chat' }));
    expect(onReply).not.toHaveBeenCalled();
  });

  it('keeps the text and shows an error when the reply fails', async () => {
    const user = userEvent.setup();
    const onReply = vi.fn().mockRejectedValue('offline');
    render(<NotificationsTab notifications={ITEMS} onReply={onReply} />);
    const box = screen.getByRole('textbox', { name: 'Reply to Chat' });
    await user.type(box, 'hi');
    await user.click(screen.getByRole('button', { name: 'Send reply to Chat' }));
    await vi.waitFor(() => expect(getToasts().map((i) => i.message)).toEqual(['Could not send the reply: offline']));
    expect(box).toHaveValue('hi');
    // Without a peer name the first 8 characters of the id stand in.
    expect(screen.getByText('phone-12 • Chat')).toBeInTheDocument();
  });
});
