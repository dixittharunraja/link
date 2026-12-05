import React from 'react';
import { t, type MessageKey } from '../../i18n';
import '../../i18n/en/tools';
import '../../i18n/en/files';
import { PendingGuestsModal } from '../ModalDialog';
import type { GuestAnswer, GuestRequest } from '../../hooks/useGuestRequests';
import type { GuestFeature } from '../../utils/guestRequests';

type IconType = 'audio' | 'mic' | 'portal' | 'input' | 'presenter' | 'walkie' | 'joystick';

// The same wording and icon each feature's own screen uses for its requests.
const LOOK: Record<GuestFeature, { title: MessageKey; subtitle: MessageKey; icon: IconType }> = {
  audioSink: { title: 'tools.audio.requestTitle', subtitle: 'tools.audio.requestSubtitle', icon: 'audio' },
  remoteMic: { title: 'tools.mic.requestTitle', subtitle: 'tools.mic.requestSubtitle', icon: 'mic' },
  walkie: { title: 'tools.walkie.requestTitle', subtitle: 'tools.walkie.requestSubtitle', icon: 'walkie' },
  joystick: { title: 'tools.joy.requestTitle', subtitle: 'tools.joy.requestSubtitle', icon: 'joystick' },
  portal: { title: 'files.transfer.requestTitle', subtitle: 'files.transfer.requestSubtitle', icon: 'portal' },
  'input:presenter': { title: 'tools.pres.requestTitle', subtitle: 'tools.pres.requestSubtitle', icon: 'presenter' },
  'input:touchpad': { title: 'tools.ri.requestTitle', subtitle: 'tools.ri.requestSubtitle', icon: 'input' },
  'input:remotecontrol': { title: 'tools.rc.requestTitle', subtitle: 'tools.rc.requestSubtitle', icon: 'input' },
  'input:extendscreen': { title: 'tools.ext.requestTitle', subtitle: 'tools.ext.requestSubtitle', icon: 'input' },
};

interface Props {
  requests: GuestRequest[];
  answer: (request: GuestRequest, choice: GuestAnswer) => Promise<void>;
}

/**
 * Join requests for features whose screen is not open, shown over whatever the user is doing. One feature at a
 * time, oldest first, in the same dialog the feature's own screen would show.
 */
const GuestRequestCenter: React.FC<Props> = ({ requests, answer }) => {
  const feature = requests[0]?.feature;
  if (!feature) return null;
  const group = requests.filter((r) => r.feature === feature);
  const look = LOOK[feature];
  const respond = (connId: string, choice: GuestAnswer) => {
    const request = group.find((r) => r.connId === connId);
    if (request) void answer(request, choice);
  };
  return (
    <PendingGuestsModal
      guests={group}
      title={t(look.title)}
      subtitle={t(look.subtitle)}
      iconType={look.icon}
      onAccept={(connId) => respond(connId, 'accept')}
      onReject={(connId) => respond(connId, 'reject')}
      onBlock={(connId) => respond(connId, 'block')}
    />
  );
};

export default GuestRequestCenter;
