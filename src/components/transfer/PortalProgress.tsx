import React from 'react';
import { formatBytes, t } from '../../i18n';
import ProgressBar, { progressFraction } from '../files/ProgressBar';
import { transferSpeed } from '../files/transferSpeed';
import '../../i18n/en/files';
import './transfer.css';

interface PortalProgressProps {
  /** What is happening ("Uploading big.iso"), announced once and used as the bar's name. */
  label: string;
  name: string;
  done: number;
  total: number;
  /** When the file started, for its speed. */
  startedAt: number;
  /** False until the first progress event: the bytes line then reads "Preparing…". */
  started?: boolean;
}

/** One file going to or coming from the peer: its name, a progress bar, and bytes so far with the speed. */
const PortalProgress: React.FC<PortalProgressProps> = ({ label, name, done, total, startedAt, started = true }) => {
  const speed = transferSpeed({ time: startedAt, bytes: 0 }, done);
  const amounts = { done: formatBytes(done), total: formatBytes(total) };
  return (
    <div className="ftx-progress">
      <div role="status" className="truncate ftx-progress-name" title={name}>{label}</div>
      <ProgressBar label={label} fraction={progressFraction(done, total)} />
      <div className="ftx-small-muted">
        {!started ? t('files.transfer.preparing') : speed ? t('files.progressWithSpeed', { ...amounts, speed }) : t('files.progress', amounts)}
      </div>
    </div>
  );
};

export default PortalProgress;
