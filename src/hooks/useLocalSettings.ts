import { useEffect, useState } from 'react';
import { errorMessage } from '../utils/errors';
import { toast } from '../utils/toast';
import { t } from '../i18n';
import { collectSubscriptions } from '../utils/subscriptions';
import type { CommandEntry } from '../types/peer';
import type { ShowInfo } from './useModal';
import { link as linkApi } from '../bridge/link';


export interface AppIdentity {
  deviceId: string;
  deviceName: string;
  ipAddress?: string;
  ipAddresses?: string[];
  deviceType?: string;
}

/**
 * This device's own identity and settings: name and addresses, discovery visibility, screensaver inhibit,
 * open at login, and its shell command whitelist.
 */
export function useLocalSettings(addLog: (msg: string) => void, showInfo: ShowInfo) {
  const [localIdentity, setLocalIdentity] = useState<AppIdentity>({
    deviceId: '',
    deviceName: 'Loading...',
  });
  const [visibilityEnabled, setVisibilityEnabled] = useState<boolean>(false);
  const [screensaverInhibitEnabled, setScreensaverInhibitEnabled] = useState<boolean>(false);
  const [openAtLogin, setOpenAtLogin] = useState<boolean>(false);
  // This device's own shell command whitelist.
  const [commands, setCommands] = useState<Record<string, CommandEntry>>({});

  useEffect(() => {
    // Subscriptions go through `events` so the cleanup can drop them all; otherwise a remount
    // (React.StrictMode runs effects twice) would leave every handler registered twice.
    const [events, unsubscribeAll] = collectSubscriptions(linkApi);

    linkApi.getIdentity()
      .then((id) => {
        setLocalIdentity(id);
        addLog(`Identity loaded: ${id.deviceName}`);
      })
      .catch((err: unknown) => addLog(`Failed to load identity: ${errorMessage(err)}`));

    linkApi.getVisibility()
      .then((enabled: boolean) => setVisibilityEnabled(enabled))
      .catch((err: unknown) => addLog(`Failed to fetch visibility: ${errorMessage(err)}`));

    linkApi.getScreensaverInhibitEnabled()
      .then((enabled: boolean) => setScreensaverInhibitEnabled(enabled))
      .catch(() => {});
    linkApi.getOpenAtLogin()
      .then((enabled: boolean) => setOpenAtLogin(enabled))
      .catch(() => {});
    linkApi.getCommands()
      .then((cmds) => setCommands(cmds))
      .catch((err: unknown) => {
        addLog(`Failed to load commands: ${errorMessage(err)}`);
        toast.error(t('common.err.loadCommands', { reason: errorMessage(err) }));
      });

    events.onLocalIdentityUpdated((identity) => {
      setLocalIdentity({
        deviceId: identity.deviceId,
        deviceName: identity.deviceName,
        ipAddress: identity.ipAddress,
        ipAddresses: identity.ipAddresses,
        deviceType: identity.deviceType,
      });
      addLog(`Local IP updated: ${identity.ipAddress}`);
    });

    events.onOwnDeviceRenamed((newName: string) => {
      setLocalIdentity((prev) => ({ ...prev, deviceName: newName }));
      addLog(`This device was renamed to: ${newName} (by a peer's request)`);
    });

    return unsubscribeAll;
  }, [addLog]);

  const handleRename = async (newName: string) => {
    try {
      const saved = await linkApi.renameDevice(newName);
      setLocalIdentity((prev) => ({ ...prev, deviceName: saved }));
      addLog(`Device renamed to: ${saved}`);
    } catch (err) {
      showInfo(t('common.err.renameFailed'), errorMessage(err));
    }
  };

  const handleVisibilityToggle = (enabled: boolean) => {
    setVisibilityEnabled(enabled);
    linkApi.setVisibility(enabled)
      .then(() => addLog(`Discovery Visibility set to: ${enabled}`))
      .catch((err: unknown) => {
        addLog(`Failed to save visibility settings: ${errorMessage(err)}`);
        toast.error(t('common.err.settingNotSaved', { reason: errorMessage(err) }));
      });
  };

  const handleScreensaverInhibitToggle = (enabled: boolean) => {
    setScreensaverInhibitEnabled(enabled);
    linkApi.setScreensaverInhibitEnabled(enabled)
      .then(() => addLog(`Screensaver Inhibit set to: ${enabled}`))
      .catch((err: unknown) => {
        addLog(`Failed to save screensaver inhibit setting: ${errorMessage(err)}`);
        toast.error(t('common.err.settingNotSaved', { reason: errorMessage(err) }));
      });
  };

  const handleOpenAtLoginToggle = (enabled: boolean) => {
    setOpenAtLogin(enabled);
    linkApi.setOpenAtLogin(enabled)
      .then(() => addLog(`Open on Startup set to: ${enabled}`))
      .catch((err: unknown) => {
        addLog(`Failed to save open-at-login setting: ${errorMessage(err)}`);
        toast.error(t('common.err.settingNotSaved', { reason: errorMessage(err) }));
      });
  };

  // Saving a command asks for confirmation on the PC itself and rejects ("Not saved") if it is declined.
  // The list only changes once the save succeeded, so a declined command never appears; the result tells
  // the form whether to keep what was typed.
  const handleAddCommand = (key: string, name: string, command: string): Promise<boolean> =>
    linkApi.setCommand(key, { name, command }).then(
      (updated) => {
        setCommands(updated);
        addLog(`Registered command: ${key}`);
        return true;
      },
      (err: unknown) => {
        addLog(`Command not saved: ${errorMessage(err)}`);
        toast.error(t('common.err.commandNotSaved', { reason: errorMessage(err) }));
        return false;
      },
    );

  const handleRemoveCommand = (key: string) => {
    linkApi.removeCommand(key).then(
      (updated) => {
        setCommands(updated);
        addLog(`Removed command: ${key}`);
      },
      (err: unknown) => {
        addLog(`Command not removed: ${errorMessage(err)}`);
        toast.error(t('common.err.commandNotRemoved', { reason: errorMessage(err) }));
      },
    );
  };

  return {
    localIdentity,
    visibilityEnabled,
    screensaverInhibitEnabled,
    openAtLogin,
    commands,
    handleRename,
    handleVisibilityToggle,
    handleScreensaverInhibitToggle,
    handleOpenAtLoginToggle,
    handleAddCommand,
    handleRemoveCommand,
  };
}
