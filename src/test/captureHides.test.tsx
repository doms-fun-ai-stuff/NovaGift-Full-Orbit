/**
 * The browser journeys can be recorded (tests/rig/support/capture.ts), and a recording hides every place of the app that
 * shows a ticket's code, or a door helper's pairing link. This check holds the recorder's list against the real components: when
 * one of them learns to print a code somewhere else, it fails here, and not in a video.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { QrCode } from '@/api/projects.api';
import { sendTicketInvite } from '@/api/funding.api';
import { createDoorDevice, type DoorDevice } from '@/api/ticketHost';
import { QrPackTable } from '@/components/qr/QrPackTable';
import { InviteForm } from '@/components/studio/InviteForm';
import { LiveDoorStaff } from '@/pages/tickets/LiveDoorStaff';
import { HIDDEN, whatShows } from '../../tests/rig/support/capture-safety.mjs';

vi.mock('@/api/funding.api', async (original) => ({ ...(await original<object>()), sendTicketInvite: vi.fn() }));
vi.mock('@/api/ticketHost', async (original) => ({ ...(await original<object>()), createDoorDevice: vi.fn() }));

const codes: QrCode[] = [
  { id: 'code_1', code: 'K7MNP4QX', status: 'ACTIVE' },
  { id: 'code_2', code: 'R9STUV2W', status: 'RESERVED', assignedContact: 'b@example.com' },
  { id: 'code_3', code: 'X3YZABCD', status: 'USED', claimedAt: '2026-12-19T00:00:00Z' },
];

/** Every element whose own words, value or name hold a ticket's code: [what it is, whether the recorder hides it]. */
function carriers() {
  const holds = (text: string | null) => codes.some(({ code }) => text?.includes(code));
  const own = (element: Element) => [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join('');
  return [...document.body.querySelectorAll('*')]
    .filter((element) => holds(own(element)) || holds(element.getAttribute('aria-label')) || holds(element.getAttribute('title')) || holds((element as HTMLInputElement).value ?? null))
    .map((element) => [element.outerHTML.slice(0, 60), HIDDEN.some((place) => element.closest(place) !== null)] as const);
}

describe('what a recorded journey hides', () => {
  afterEach(() => vi.clearAllMocks());

  it('covers every place of the tickets table that shows a code', () => {
    render(<QrPackTable codes={codes} eventName="Volunteer Night" handOut={vi.fn()} />);
    const found = carriers();
    expect(found).toHaveLength(6); // three code cells and three buttons named after their code
    expect(found.filter(([, hidden]) => !hidden)).toEqual([]);
    // The rest of the row stays readable: that is what a recording is for.
    for (const text of ['QR-001', 'Active', 'b@example.com']) expect(HIDDEN.some((place) => screen.getByText(text).closest(place))).toBe(false);
  });

  it('covers the invitation form: its list of codes, and the sentence after an invitation was sent', async () => {
    vi.mocked(sendTicketInvite).mockResolvedValue(undefined as never);
    render(<InviteForm eventId="event_1" codes={codes} onSent={vi.fn()} />);
    expect(carriers().length).toBeGreaterThan(0);
    await userEvent.type(screen.getByTestId('invite-email-input'), 'guest@example.com');
    await userEvent.click(screen.getByTestId('invite-send'));
    expect(await screen.findByRole('status')).toHaveTextContent(codes[0].code);
    expect(carriers().filter(([, hidden]) => !hidden)).toEqual([]);
  });

  it('covers the pairing link of a door helper, also where it is written out because copying is blocked', async () => {
    const setup = 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc'; // the shape of server/src/lib/tickets/credentials.ts
    const device = { id: 'device_1', operator: 'Sam', gate: 'Main entrance', state: 'PENDING' } as DoorDevice;
    vi.mocked(createDoorDevice).mockResolvedValue({ device, setup });
    render(<LiveDoorStaff eventId="event_1" timeZone="UTC" devices={[]} entries={[]} canAdd hostDeviceId={null} onChanged={vi.fn()} onReviewDevice={vi.fn()} />);
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('blocked'));
    await user.type(screen.getByTestId('live-staff-operator'), 'Sam');
    await user.click(screen.getByTestId('live-staff-add'));
    await user.click(await screen.findByTestId('live-pair-copy'));
    const field = await screen.findByLabelText(/Copying is blocked here/);
    expect(whatShows([(field as HTMLInputElement).value])).toEqual(['an event ticket or door link']);
    const shows = [...document.body.querySelectorAll('*')].filter((element) => element.innerHTML === element.textContent && element.textContent?.includes(setup) || (element as HTMLInputElement).value?.includes?.(setup));
    expect(shows).toEqual([field]); // nowhere else
    expect(HIDDEN.some((place) => field.matches(place))).toBe(true);
    expect(HIDDEN.some((place) => screen.getByTestId('live-pair-copy').closest(place))).toBe(false);
  });

  it('covers every QR picture the app draws', () => {
    const picture = document.createElement('img');
    picture.src = 'data:image/png;base64,iVBORw0KGgo=';
    expect(HIDDEN.some((place) => picture.matches(place))).toBe(true);
  });
});
