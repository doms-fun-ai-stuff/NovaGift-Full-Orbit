/** What the guest list says about a message stays true when the guest or the event changes afterwards. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TicketGuest } from '@/api/tickets';
import { lateReply, mockApi, requestsOf } from '@/test/apiMocks';
import { GuestRoster } from './GuestRoster';
import { InviteGuestsPanel } from './InviteGuestsPanel';

const luz: TicketGuest = {
  id: 'g1',
  name: 'Luz Pine',
  email: 'luz@example.test',
  status: 'CONFIRMED',
  delivery: 'SENT',
  checkedInAt: null,
};
const ana: TicketGuest = { ...luz, id: 'g2', name: 'Ana Moon', email: 'ana@example.test' };
const guestPath = 'POST /api/tickets/events/e/guests/g1/';
const success = { body: { ok: true, delivery: 'SENT' } };
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(initial: TicketGuest[] = [luz]) {
  const client = new QueryClient();
  const changed = vi.fn();
  const view = (guests: TicketGuest[], live: boolean) => (
    <QueryClientProvider client={client}>
      {live && <InviteGuestsPanel eventId="e" open onChanged={changed} roster={guests} identityCheck={false} />}
      <GuestRoster eventId="e" timeZone="UTC" open={live} onChanged={changed} guests={guests} />
    </QueryClientProvider>
  );
  const { rerender } = render(view(initial, true));
  return (next: TicketGuest[], live = true) => rerender(view(next, live));
}
const click = async (id: string) => {
  const button = screen.queryByTestId(id);
  if (button)
    await act(async () => {
      fireEvent.click(button);
    });
};

it.each(['cancel while sending', 'cancel after sending', 'event cancelled', 'no change'])(
  'the link is described by the latest state after Resend, %s',
  async (sequence) => {
    const later = lateReply();
    const api = mockApi({ [guestPath + 'resend']: later.route });
    const update = open();
    await click('guest-resend');
    const cancelled: TicketGuest = { ...luz, status: 'CANCELLED' };
    if (sequence === 'cancel while sending') update([cancelled]);
    await act(async () => later.send(success));
    if (sequence === 'cancel after sending') update([cancelled]);
    if (sequence === 'event cancelled') update([luz], false);
    const text = screen.queryByTestId('guest-action-result')?.textContent ?? '';
    const saysValid = /still works|still work|still active/i.test(text);
    expect(requestsOf(api).map((r) => r.key)).toEqual([guestPath + 'resend']);
    if (sequence === 'no change') expect(text).toContain('Luz');
    else expect(saysValid).toBe(false);
  }
);
it('inserting another person before the focused row does not redirect an action', async () => {
  const api = mockApi({ [guestPath + 'cancel']: success });
  const update = open();
  const original = screen.getByTestId('guest-cancel');
  original.focus();
  update([ana, luz]);
  expect(document.activeElement).toBe(original);
  fireEvent.click(original);
  expect(screen.getByTestId('guest-cancel-dialog')).toHaveTextContent('Luz Pine');
  await click('guest-cancel-confirm');
  expect(requestsOf(api).map((r) => r.key)).toEqual([guestPath + 'cancel']);
});

