/** Pairing a door phone when the page cannot draw the code. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import QRCode from 'qrcode';
import type { DoorDevice } from '@/api/ticketHost';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { LiveDoorStaff } from './LiveDoorStaff';

vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn() } }));

const DEVICE = { id: 'device-1', gate: 'Main entrance', operator: 'Sam', expiresAt: '2036-12-29T23:00:00.000Z', state: 'PENDING' as const };

async function pairSam() {
  mockApi({ 'POST /api/tickets/events/event-1/devices': { body: { device: DEVICE, setup: 'setup-for-the-test' } } });
  render(
    <LiveDoorStaff eventId="event-1" timeZone="America/Toronto" devices={[]} entries={[]} canAdd hostDeviceId={null} onChanged={vi.fn()} onReviewDevice={vi.fn()} />,
  );
  fireEvent.change(screen.getByTestId('live-staff-operator'), { target: { value: 'Sam' } });
  fireEvent.click(screen.getByTestId('live-staff-add'));
  await screen.findByTestId('live-pairing');
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('says that the code could not be drawn, and points to the link, which still works', async () => {
  vi.mocked(QRCode.toDataURL).mockRejectedValue(new Error('no canvas') as never);
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }));
  await pairSam();
  expect(await screen.findByRole('alert')).toHaveTextContent('The pairing code could not be drawn. Copy the pairing link below and send it to Sam instead.');
  expect(screen.queryByText('Drawing the pairing code…')).toBeNull();
  expect(screen.queryByText(/scans this with their phone camera/)).toBeNull();
  fireEvent.click(screen.getByTestId('live-pair-copy'));
  expect(await screen.findByRole('button', { name: 'Link copied' })).toBeInTheDocument();
  expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/door#setup-for-the-test`);
});

it('says the same when the drawn code cannot be shown', async () => {
  vi.mocked(QRCode.toDataURL).mockResolvedValue('data:image/png;base64,AAAA' as never);
  await pairSam();
  fireEvent.error(await screen.findByTestId('live-pair-qr'));
  expect(screen.getByRole('alert')).toHaveTextContent('The pairing code could not be drawn.');
  expect(screen.queryByText(/scans this with their phone camera/)).toBeNull();
});

it('does not pair a second phone for one that was replaced in another tab meanwhile', async () => {
  const sam: DoorDevice = { ...DEVICE, state: 'ACTIVE' };
  const page = (devices: DoorDevice[]) => (
    <LiveDoorStaff eventId="event-1" timeZone="America/Toronto" devices={devices} entries={[]} canAdd hostDeviceId={null} onChanged={vi.fn()} onReviewDevice={vi.fn()} />
  );
  const api = mockApi({
    'POST /api/tickets/events/event-1/devices/device-1/revoke': { body: { ok: true } },
    'POST /api/tickets/events/event-1/devices': { body: { device: DEVICE, setup: 'setup-for-the-test' } },
  });
  const { rerender } = render(page([sam]));
  fireEvent.click(screen.getByTestId('live-device-replace'));
  rerender(page([{ ...sam, state: 'REVOKED' }, { ...sam, id: 'device-2', state: 'PENDING' }]));
  fireEvent.click(screen.getByTestId('live-revoke-confirm'));
  expect(await screen.findByTestId('live-staff-error')).toHaveTextContent("Sam's access had already ended, perhaps from another tab. Nothing was changed here.");
  expect(screen.queryByTestId('live-revoke-dialog')).toBeNull();
  expect(requestsOf(api)).toEqual([]);
});

it('shows the code, and no error, when it could be drawn', async () => {
  vi.mocked(QRCode.toDataURL).mockResolvedValue('data:image/png;base64,AAAA' as never);
  await pairSam();
  expect(await screen.findByTestId('live-pair-qr')).toBeInTheDocument();
  expect(screen.getByText(/scans this with their phone camera/)).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});
