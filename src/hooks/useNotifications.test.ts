// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { fakeLink } from '../test/fakeLink';
import { useNotifications } from './useNotifications';

function setup() {
  const addLog = vi.fn();
  return { addLog, ...renderHook(() => useNotifications(addLog)) };
}

describe('useNotifications', () => {
  it('lists the newest first and replaces a repeat of the same notification', () => {
    const { result } = setup();
    act(() => {
      fakeLink.emit('onNotificationReceived', 'phone', { id: '1', appName: 'Chat', title: 'Hi' });
      fakeLink.emit('onNotificationReceived', 'phone', { id: '2', appName: 'Mail', title: 'New mail' });
      fakeLink.emit('onNotificationReceived', 'phone', { id: '1', appName: 'Chat', title: 'Hi again' });
    });
    expect(result.current.notifications.map((n) => n.body.title)).toEqual(['Hi again', 'New mail']);
  });

  it('removes a notification only on its own cancel packet', () => {
    const { result } = setup();
    act(() => {
      fakeLink.emit('onNotificationReceived', 'phone', { id: '1', appName: 'Chat' });
      fakeLink.emit('onNotificationReceived', 'tablet', { id: '1', appName: 'Chat' });
    });
    act(() => fakeLink.emit('onNotificationCancelled', 'phone', '1'));
    expect(result.current.notifications.map((n) => n.key)).toEqual(['tablet|1']);
  });

  it('keeps at most 200', () => {
    const { result } = setup();
    act(() => {
      for (let i = 0; i < 205; i++) fakeLink.emit('onNotificationReceived', 'phone', { id: String(i), appName: 'Spam' });
    });
    expect(result.current.notifications).toHaveLength(200);
    expect(result.current.notifications[0].body.id).toBe('204');
  });

  it('removes a notification once the reply is sent', async () => {
    const { result, addLog } = setup();
    act(() => fakeLink.emit('onNotificationReceived', 'phone', { id: '1', appName: 'Chat', requestReplyId: 'r1' }));
    await act(() => result.current.handleReplyNotification('phone', 'r1', 'On my way', 'phone|1'));
    expect(fakeLink.mock('sendNotificationReply')).toHaveBeenCalledWith('phone', 'r1', 'On my way');
    expect(result.current.notifications).toEqual([]);
    expect(addLog).toHaveBeenCalledWith('Reply sent successfully!');
  });

  it('keeps the notification and rethrows when the reply fails', async () => {
    fakeLink.mock('sendNotificationReply').mockRejectedValue(new Error('offline'));
    const { result, addLog } = setup();
    act(() => fakeLink.emit('onNotificationReceived', 'phone', { id: '1', appName: 'Chat' }));
    await act(async () => {
      await expect(result.current.handleReplyNotification('phone', 'r1', 'x', 'phone|1')).rejects.toThrow('offline');
    });
    expect(result.current.notifications).toHaveLength(1);
    expect(addLog).toHaveBeenCalledWith('Failed to reply to notification: offline');
  });

  it('unsubscribes on unmount', () => {
    const { unmount } = setup();
    expect(fakeLink.listenerCount('onNotificationReceived')).toBe(1);
    unmount();
    expect(fakeLink.listenerCount('onNotificationReceived')).toBe(0);
  });
});
