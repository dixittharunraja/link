import type React from 'react';
import type { MessageKey } from '../../i18n';
import { FEATURE_ICONS } from '../../utils/featureIcons';

export type ToolId =
  | 'audio-sink'
  | 'remote-mic'
  | 'file-transfer'
  | 'walkie-talkie'
  | 'joystick'
  | 'presenter'
  | 'remote-input'
  | 'remote-control'
  | 'extend-screen';

/** A tool whose live state is polled; Walkie Talkie's comes from App, which keeps it mounted. */
export type PolledToolId = Exclude<ToolId, 'walkie-talkie'>;

export interface ToolDef {
  id: ToolId;
  title: MessageKey;
  description: MessageKey;
  icon: React.ElementType;
}

export const TOOLS: ToolDef[] = [
  { id: 'audio-sink', title: 'tools.audioSink.title', description: 'tools.audioSink.desc', icon: FEATURE_ICONS.audioSink },
  { id: 'file-transfer', title: 'tools.fileTransfer.title', description: 'tools.fileTransfer.desc', icon: FEATURE_ICONS.fileTransfer },
  { id: 'joystick', title: 'tools.joystick.title', description: 'tools.joystick.desc', icon: FEATURE_ICONS.joystick },
  { id: 'presenter', title: 'tools.presenter.title', description: 'tools.presenter.desc', icon: FEATURE_ICONS.presenter },
  { id: 'remote-input', title: 'tools.remoteInput.title', description: 'tools.remoteInput.desc', icon: FEATURE_ICONS.remoteInput },
  { id: 'remote-control', title: 'tools.remoteControl.title', description: 'tools.remoteControl.desc', icon: FEATURE_ICONS.remoteControl },
  { id: 'extend-screen', title: 'tools.extendScreen.title', description: 'tools.extendScreen.desc', icon: FEATURE_ICONS.extendScreen },
  { id: 'remote-mic', title: 'tools.remoteMic.title', description: 'tools.remoteMic.desc', icon: FEATURE_ICONS.remoteMic },
  { id: 'walkie-talkie', title: 'tools.walkieTalkie.title', description: 'tools.walkieTalkie.desc', icon: FEATURE_ICONS.walkieTalkie },
];
