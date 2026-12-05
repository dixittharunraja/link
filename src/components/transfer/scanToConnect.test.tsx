// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../../test/fakeLink';
import FileTransferTab from '../FileTransferTab';

vi.mock('qrcode', () => ({ default: { toDataURL: () => Promise.resolve('data:image/png;base64,QR') } }));
// The camera scanner is tested on its own (ScannerModal.test.tsx); here it "reads" a fixed address.
vi.mock('../ModalDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ModalDialog')>()),
  ScannerModal: ({ open, onDecoded, onClose }: { open: boolean; onDecoded: (text: string) => void; onClose: () => void }) =>
    open ? (
      <div role="dialog" aria-label="scanner">
        <button type="button" onClick={() => onDecoded('10.0.0.7')}>decode</button>
        <button type="button" onClick={onClose}>close</button>
      </div>
    ) : null,
}));

const identity = { deviceId: 'me', deviceName: 'Desk', ipAddress: '192.168.1.60' };

describe('FileTransferTab scanning', () => {
  it('connects to the scanned address and shows it on the connecting card', async () => {
    const user = userEvent.setup();
    render(<FileTransferTab isMobile={false} localIdentity={identity} />);
    await user.click(screen.getByRole('button', { name: 'Scan QR code' }));
    await user.click(screen.getByRole('button', { name: 'close' }));
    expect(screen.queryByRole('dialog', { name: 'scanner' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Scan QR code' }));
    await user.click(screen.getByRole('button', { name: 'decode' }));
    expect(fakeLink.mock('joinPortalGuest')).toHaveBeenCalledWith('10.0.0.7', []);
    expect(screen.getByText('Connecting to 10.0.0.7...')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'scanner' })).not.toBeInTheDocument();
  });
});
