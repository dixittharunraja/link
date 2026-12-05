import type { PeerDevice } from '../../types/peer';
import { IS_TV } from '../../utils/platform';
import { t, type MessageKey } from '../../i18n';
import '../../i18n/en/control';
import type { PluginContext } from './types';

// Matches the deviceType values identities actually carry ("desktop" from core/identity.rs,
// "phone"/"tv" from LinkIdentity.java).
type DeviceCategory = 'phone' | 'tv' | 'desktop';

export interface PluginDescriptor {
  id: string;
  permissionKey?: string;
  packetType?: string | string[];
  allowedTargetTypes?: DeviceCategory[];
  allowedLocalTypes?: ('mobile' | 'desktop')[];
  // Gating that depends on both the target's capabilities and the local platform (e.g. remote
  // input's touchpad-or-keyboard split), which packetType/allowedLocalTypes cannot express.
  extraFilter?: (device: PeerDevice, isLocalMobile: boolean) => boolean;
  title: (device: PeerDevice) => string;
  isActive?: (device: PeerDevice) => boolean;
  // Unavailable: shown dimmed and cannot be pressed (DND without access, or no state from an offline device).
  isDisabled?: (device: PeerDevice, ctx: PluginContext) => boolean;
  // Running now: also cannot be pressed, and pulses until it finishes (a speed test).
  isBusy?: (device: PeerDevice, ctx: PluginContext) => boolean;
  onClick: (deviceId: string, ctx: PluginContext, device: PeerDevice) => void;
  requiresCallback?: (ctx: PluginContext, device: PeerDevice) => boolean;
}

function targetCategoryOf(d: PeerDevice): DeviceCategory {
  return d.deviceType === 'phone' || d.deviceType === 'tv' || d.deviceType === 'desktop'
    ? d.deviceType
    : 'desktop';
}

// Actions are shown in labelled groups, in this order: Quick (one tap, acts at once), Tools (open a
// screen to use or control the other device, plus any action not listed here), then the custom
// commands. Inside a group they are alphabetical by their fixed name (Ring stays where it is while it
// reads "Stop Ringing"); the lists below are kept in that order.
const ACTION_GROUPS: { label: MessageKey; ids: string[] }[] = [
  { label: 'devices.panel.groupQuick', ids: ['dnd', 'flashlight', 'locate', 'lock', 'ring', 'speedtest'] },
  { label: 'devices.panel.groupTools', ids: ['camera', 'secondscreen', 'joystick', 'presenter', 'remotecontrol', 'remoteinput'] },
];
const TOOLS_GROUP = ACTION_GROUPS.length - 1;
const groupOf = (id: string) => {
  const g = ACTION_GROUPS.findIndex((group) => group.ids.includes(id));
  return g < 0 ? TOOLS_GROUP : g;
};
const orderInGroup = (id: string) => {
  const i = ACTION_GROUPS[groupOf(id)].ids.indexOf(id);
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
};

const PLUGIN_REGISTRY: PluginDescriptor[] = [
  {
    id: 'ring',
    packetType: ['link.findmydevice.request'],
    title: (d) => (d.isRinging ? t('devices.panel.stopRinging') : t('devices.panel.ring')),
    isActive: (d) => !!d.isRinging,
    onClick: (id, ctx) => ctx.onToggleRing(id),
  },
  {
    // Where a paired phone or PC is (LocateModal), from either a phone or a PC. The located device
    // allows it per device and announces it as the 'location' capability; a TV
    // does not offer it.
    id: 'locate',
    permissionKey: 'location',
    packetType: 'link.location.request',
    allowedTargetTypes: ['phone', 'desktop'],
    title: () => t('devices.panel.locate'),
    onClick: (_id, ctx) => ctx.onLocate(),
  },
  {
    id: 'lock',
    packetType: 'link.lock',
    title: (d) => (d.isLocked ? t('devices.panel.unlock') : t('devices.panel.lock')),
    isActive: (d) => !!d.isLocked,
    onClick: (id, ctx) => ctx.onLock(id),
  },
  {
    id: 'flashlight',
    permissionKey: 'flashlight',
    packetType: 'link.flashlight',
    title: () => t('devices.panel.flashlight'),
    isActive: (d) => !!d.flashlight,
    onClick: (id, ctx) => ctx.onToggleFlashlight(id),
  },
  {
    id: 'dnd',
    permissionKey: 'dnd',
    packetType: 'link.dnd',
    title: () => t('devices.panel.dnd'),
    isActive: (d) => !!d.dnd?.enabled,
    isDisabled: (d) => !d.dnd?.granted,
    onClick: (id, ctx) => ctx.onToggleDnd(id),
  },
  {
    id: 'speedtest',
    title: () => t('devices.panel.speedTest'),
    isBusy: (d, ctx) => ctx.activeSpeedTestDeviceId === d.deviceId,
    onClick: (id, ctx) => ctx.onSpeedTest(id),
  },
  {
    id: 'presenter',
    permissionKey: 'presenter',
    packetType: 'link.presenter',
    // Offered on phones only: the presenter overlay is touch-driven and uses the rotated
    // `landscape-overlay` layout meant for a portrait phone.
    allowedTargetTypes: ['desktop', 'tv', 'phone'],
    allowedLocalTypes: ['mobile'],
    // A TV is presented to, never the presenter.
    extraFilter: () => !IS_TV,
    requiresCallback: (ctx) => !!ctx.onShowPresenter,
    title: () => t('devices.panel.presenter'),
    onClick: (id, ctx) => ctx.onShowPresenter?.(id),
  },
  {
    // One button whose surface depends on the target: touchpad, keyboard and pen for a desktop; a
    // touchpad cursor, D-pad, keyboard and pen for an Android device (TV or phone). A phone target needs
    // the Accessibility Service for the injected clicks and typing, which Remote Control already
    // requires, and the controlled phone grants this per device with the 'remoteinput' permission. The
    // PC touchpad (RemoteInputOverlay) is touch-driven, so it is offered only from a phone; the Android
    // surface (RemoteKeyboardOverlay) works from either platform. The digitizer is a mode inside these.
    id: 'remoteinput',
    permissionKey: 'remoteinput',
    allowedTargetTypes: ['desktop', 'tv', 'phone'],
    extraFilter: (d, isLocalMobile) => {
      // A TV receives remote input, it has no touch screen to send it from.
      if (IS_TV) return false;
      const incoming = d.incomingCapabilities || [];
      if (targetCategoryOf(d) === 'desktop') {
        return isLocalMobile && incoming.includes('link.touchpad.request');
      }
      return incoming.includes('link.remoteinput.send');
    },
    requiresCallback: (ctx, d) =>
      targetCategoryOf(d) === 'desktop' ? !!ctx.onShowTouchpad : !!ctx.onShowRemoteInput,
    title: () => t('devices.panel.remoteInput'),
    onClick: (id, ctx, d) => {
      if (targetCategoryOf(d) === 'desktop') ctx.onShowTouchpad?.(id);
      else ctx.onShowRemoteInput?.(id);
    },
  },
  {
    id: 'remotecontrol',
    permissionKey: 'remotecontrol',
    packetType: 'link.remotecontrol.signal',
    allowedTargetTypes: ['phone', 'tv', 'desktop'],
    allowedLocalTypes: ['desktop', 'mobile'],
    requiresCallback: (ctx) => !!ctx.onShowRemoteControl,
    title: () => t('devices.panel.remoteControl'),
    onClick: (id, ctx) => ctx.onShowRemoteControl?.(id),
  },
  {
    // The phone becomes an extra screen for a PC: it shows the PC's second monitor (a real one or a
    // virtual display) and taps act on it. Uses the remote-control permission and stream.
    id: 'secondscreen',
    permissionKey: 'remotecontrol',
    packetType: 'link.remotecontrol.signal',
    allowedTargetTypes: ['desktop'],
    allowedLocalTypes: ['mobile'],
    requiresCallback: (ctx) => !!ctx.onShowSecondScreen,
    title: () => t('devices.panel.extendScreen'),
    onClick: (id, ctx) => ctx.onShowSecondScreen?.(id),
  },
  {
    // Uses this PC as the viewer of a paired phone's camera. Gated by the phone's own "camera"
    // permission (off by default), which the phone announces in its capability list.
    id: 'camera',
    permissionKey: 'camera',
    packetType: 'link.remotecontrol.signal',
    allowedTargetTypes: ['phone'],
    allowedLocalTypes: ['desktop'],
    requiresCallback: (ctx) => !!ctx.onShowCamera,
    title: () => t('devices.panel.camera'),
    onClick: (id, ctx) => ctx.onShowCamera?.(id),
  },
  {
    id: 'joystick',
    permissionKey: 'joystick',
    allowedTargetTypes: ['desktop'],
    allowedLocalTypes: ['mobile'],
    // Not offered from a TV for now (see BACKLOG.md).
    extraFilter: () => !IS_TV,
    requiresCallback: (ctx) => !!ctx.onShowJoystick,
    title: () => t('devices.panel.joystick'),
    onClick: (id, ctx) => ctx.onShowJoystick?.(id),
  },
];

/** Whether the peer currently allows this device a feature; everything is allowed until its list arrives. */
export function isAllowedBy(device: PeerDevice, key?: string): boolean {
  const allowed = device.allowedCapabilities;
  return !key || allowed === undefined || allowed.includes(key);
}

// Packet types the peer accepts, from its handshake. A device that has not connected since Link
// started has no handshake yet; its controls are listed by device type until it does.
function supportsIncoming(device: PeerDevice, cap?: string | string[]): boolean {
  if (!cap) return true;
  const peerIncoming = device.incomingCapabilities || [];
  if (!device.connected && peerIncoming.length === 0) return true;
  const caps = Array.isArray(cap) ? cap : [cap];
  return caps.some((c) => peerIncoming.includes(c));
}

/**
 * The actions to offer for a device. One is shown only if the peer allows it, accepts its packet type,
 * and it suits both the target and the local platform.
 */
export function activePlugins(device: PeerDevice, ctx: PluginContext, isLocalMobile: boolean): PluginDescriptor[] {
  return PLUGIN_REGISTRY.filter((p) => isAllowedBy(device, p.permissionKey) && suits(p, device, ctx, isLocalMobile));
}

/** The actions that would be offered but the peer has switched off for this device, so the panel can say why
 *  they are missing. Simple controls are never switched off, so they never appear here. */
export function notAllowedPlugins(device: PeerDevice, ctx: PluginContext, isLocalMobile: boolean): PluginDescriptor[] {
  return PLUGIN_REGISTRY.filter((p) => !isAllowedBy(device, p.permissionKey) && suits(p, device, ctx, isLocalMobile));
}

function suits(p: PluginDescriptor, device: PeerDevice, ctx: PluginContext, isLocalMobile: boolean): boolean {
  // An unknown device type matches no target list (it is not folded into "desktop" here).
  const target = device.deviceType || 'desktop';
  const local = isLocalMobile ? 'mobile' : 'desktop';
  return (
    supportsIncoming(device, p.packetType) &&
    (!p.allowedTargetTypes || p.allowedTargetTypes.some((c) => c === target)) &&
    (!p.allowedLocalTypes || p.allowedLocalTypes.includes(local)) &&
    (!p.extraFilter || p.extraFilter(device, isLocalMobile)) &&
    (!p.requiresCallback || p.requiresCallback(ctx, device))
  );
}

/** The plugins of each action group, in display order; empty groups are kept (callers drop them). */
export function groupPlugins(plugins: PluginDescriptor[]): { label: string; plugins: PluginDescriptor[] }[] {
  return ACTION_GROUPS.map((group, g) => ({
    label: t(group.label),
    plugins: plugins.filter((pl) => groupOf(pl.id) === g).sort((a, b) => orderInGroup(a.id) - orderInGroup(b.id)),
  }));
}
