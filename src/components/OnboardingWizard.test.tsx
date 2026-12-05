// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import OnboardingWizard from './OnboardingWizard';

const platform = vi.hoisted(() => ({ tv: false }));
vi.mock('../utils/platform', () => ({
  get IS_TV() {
    return platform.tv;
  },
  IS_ANDROID: false,
  GUEST_REMOTE_CONTROL_ID: 'guest-remote-control',
}));

afterEach(() => {
  platform.tv = false;
});

const text = () => document.getElementById('onboarding-text');
const next = () => screen.getByRole('button', { name: (_, el) => el.id === 'onboarding-next-btn' });

function renderWizard(isMobile: boolean) {
  const onRequestPermission = vi.fn(() => Promise.resolve());
  const onComplete = vi.fn();
  render(<OnboardingWizard isMobile={isMobile} mobilePermissions={{}} onRequestPermission={onRequestPermission} onComplete={onComplete} />);
  return { onRequestPermission, onComplete };
}

describe('OnboardingWizard', () => {
  it('walks the desktop steps and finishes on the last one', async () => {
    const user = userEvent.setup();
    const { onComplete, onRequestPermission } = renderWizard(false);
    expect(document.querySelectorAll('.step-dot')).toHaveLength(4);
    expect(next()).toHaveTextContent('Get started');
    // Desktop steps ask for nothing, so there is nothing to skip.
    expect(screen.queryByRole('button', { name: 'Skip for now' })).not.toBeInTheDocument();

    await user.click(next());
    expect(text()?.querySelector('strong')).toHaveTextContent('1. Notifications access:');
    expect(document.querySelectorAll('.step-dot.active')).toHaveLength(2);

    await user.click(next());
    await user.click(next());
    expect(next()).toHaveTextContent('Launch app');
    expect(onComplete).not.toHaveBeenCalled();
    await user.click(next());
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onRequestPermission).not.toHaveBeenCalled();
  });

  it('asks only for the persistent notification during phone setup, and Skip moves on without asking', async () => {
    const user = userEvent.setup();
    const { onRequestPermission, onComplete } = renderWizard(true);
    expect(document.querySelectorAll('.step-dot')).toHaveLength(4);
    await user.click(next());
    expect(text()).toHaveTextContent(/^1\. Persistent notification:/);

    await user.click(next());
    expect(onRequestPermission).toHaveBeenCalledWith('notificationsSend');
    // Everything else is asked for in context, so the next step only explains that.
    expect(text()).toHaveTextContent(/^2\. Everything else, only when you need it/);
    expect(screen.queryByRole('button', { name: 'Skip for now' })).not.toBeInTheDocument();

    await user.click(next());
    await user.click(next());
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onRequestPermission).toHaveBeenCalledTimes(1);
  });

  it('lets the user skip the notification request', async () => {
    const user = userEvent.setup();
    const { onRequestPermission } = renderWizard(true);
    await user.click(next());
    await user.click(screen.getByRole('button', { name: 'Skip for now' }));
    expect(onRequestPermission).not.toHaveBeenCalled();
    expect(text()).toHaveTextContent(/^2\./);
  });

  it('renders plain text, never markup, on every phone step', async () => {
    const user = userEvent.setup();
    const { onComplete } = renderWizard(true);
    const seen: string[] = [];
    while (!onComplete.mock.calls.length) {
      const el = text();
      seen.push(el?.textContent ?? '');
      expect(el?.innerHTML).not.toMatch(/&lt;|<(?!\/?strong>)/);
      await user.click(next());
    }
    expect(seen).toHaveLength(4);
  });

  it('shows the same short setup on a TV, with no sensitive permission asked up front', async () => {
    platform.tv = true;
    const user = userEvent.setup();
    const { onComplete, onRequestPermission } = renderWizard(true);
    const headings: string[] = [];
    while (!onComplete.mock.calls.length) {
      const strong = text()?.querySelector('strong');
      if (strong) headings.push(strong.textContent ?? '');
      await user.click(next());
    }
    expect(headings.map((h) => h.split('.')[0])).toEqual(['1', '2']);
    expect(onRequestPermission.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['notificationsSend']);
  });
});
