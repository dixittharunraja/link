import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { FEATURE_ICONS } from '../../utils/featureIcons';

// Same icons as the Tools page (utils/featureIcons.ts), keyed by the panel's plugin ids.
const PLUGIN_ICONS: Record<string, LucideIcon> = {
  ring: FEATURE_ICONS.ring,
  lock: FEATURE_ICONS.lock,
  locate: FEATURE_ICONS.locate,
  flashlight: FEATURE_ICONS.flashlight,
  dnd: FEATURE_ICONS.dnd,
  speedtest: FEATURE_ICONS.speedTest,
  presenter: FEATURE_ICONS.presenter,
  remoteinput: FEATURE_ICONS.remoteInput,
  remotecontrol: FEATURE_ICONS.remoteControl,
  secondscreen: FEATURE_ICONS.extendScreen,
  camera: FEATURE_ICONS.camera,
  joystick: FEATURE_ICONS.joystick,
  command: FEATURE_ICONS.command,
};

export const PluginIcon: React.FC<{ id: string }> = ({ id }) => {
  const Icon = PLUGIN_ICONS[id] ?? FEATURE_ICONS.command;
  return <Icon size={16} strokeWidth={2} className="dc-icon" aria-hidden="true" />;
};
