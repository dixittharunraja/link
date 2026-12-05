import type { Catalog } from '.';
import { registerMessages } from '../messages';

// Strings for the first-run wizard. Keys are prefixed 'onboarding.'.
export const onboarding = {
  'onboarding.title': 'Welcome to Link',
  'onboarding.stepOf': 'Step {step} of {count}',
  'onboarding.skip': 'Skip for now',
  'onboarding.numbered': '{number}. {heading}:',
  'onboarding.requestFailed': 'That permission could not be requested. You can grant it later in Settings.',

  'onboarding.desktop1.text': "Link binds your devices into a secure, serverless local mesh. Let's authorize the core desktop integrations.",
  'onboarding.desktop1.button': 'Get started',
  'onboarding.desktop2.heading': 'Notifications access',
  'onboarding.desktop2.text': 'Authorize notification mirroring to let calls, text, and chat alerts propagate instantly between your systems.',
  'onboarding.desktop2.button': 'Authorize notifications',
  'onboarding.desktop3.heading': 'Security',
  'onboarding.desktop3.text': 'Every connection uses pinned certificates. Trust propagates cryptographically throughout the room.',
  'onboarding.desktop3.button': 'Understand security',
  'onboarding.done.text': 'Setup complete! Your room is now active. Start pairing nearby devices by toggling broadcast or connecting manually.',
  'onboarding.done.button': 'Launch app',

  'onboarding.phone1.text': 'Link connects this device to your own computers, phones and TVs on your network: notifications, files, clipboard, remote control and more. It works without accounts or servers, and everything stays between your paired devices.',
  'onboarding.phone1.button': 'Start setup',
  'onboarding.notificationsSend.heading': 'Persistent notification',
  'onboarding.notificationsSend.text': 'Link keeps one small notification while it runs, which Android requires so Link can stay connected to your devices in the background. This is the only permission setup asks for.',
  'onboarding.notificationsSend.button': 'Allow notifications',
  'onboarding.inContext.heading': 'Everything else, only when you need it',
  'onboarding.inContext.text': 'Features such as file access, call alerts, Locate, the microphone and remote input need extra Android permissions. Link explains each one and asks the first time you turn that feature on. Nothing is asked for up front, and you can review every permission in Settings.',
  'onboarding.inContext.button': 'Continue',
} satisfies Catalog;

// Loaded with the onboarding code (a lazy chunk), not at startup.
registerMessages(onboarding);
