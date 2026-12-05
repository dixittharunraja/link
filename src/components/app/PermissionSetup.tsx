import React from 'react';
import type { PermissionKey } from '../../types/link';
import type { PeerMap } from '../../state/peerMaps';
import { t } from '../../i18n';
import DevicePermissionsModal from '../DevicePermissionsModal';

interface Props {
  /** The device whose switches are open for its setup step, or null. */
  choosing: string | null;
  peers: PeerMap;
  localDeviceType?: string;
  doneChoosing: () => void;
  getPermission: (deviceId: string, key: PermissionKey) => boolean;
  setPermission: (deviceId: string, key: PermissionKey, allowed: boolean) => void;
}

/**
 * The setup step after pairing (usePermissionSetup): the new device's permission switches, opened straight away
 * on the Recommended set. Shown over whatever is open, one device at a time.
 */
const PermissionSetup: React.FC<Props> = ({ choosing, peers, localDeviceType, doneChoosing, getPermission, setPermission }) => {
  if (!choosing) return null;
  return (
    <DevicePermissionsModal
      key={choosing}
      deviceName={peers.get(choosing)?.name || t('devices.pair.aDevice')}
      localDeviceType={localDeviceType}
      getPermission={(key) => getPermission(choosing, key)}
      setPermission={(key, allowed) => setPermission(choosing, key, allowed)}
      onClose={doneChoosing}
    />
  );
};

export default PermissionSetup;
