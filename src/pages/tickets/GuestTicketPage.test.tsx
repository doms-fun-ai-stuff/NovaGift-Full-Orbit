/** A guest's reply while the page is reading the ticket again in the background. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { guestStore, type GuestStatus, type GuestResponse } from '@/api/tickets';
import { lateReply, mockApi, requestsOf } from '@/test/apiMocks';
import GuestTicketPage from './GuestTicketPage';

const VIEW = 'POST /api/tickets/guest/view';
const RSVP = 'POST /api/tickets/guest/rsvp';
const ticket = (status: GuestStatus): GuestResponse => ({
  serverTime: '2036-12-28T18:00:00.000Z',
  event: {
    id: 'event-1',
    name: 'After Hours',
    venue: 'The Hall',
    timeZone: 'America/Toronto',
    startsAt: '2036-12-29T01:00:00.000Z',
    endsAt: '2036-12-29T05:00:00.000Z',
    rsvpUntil: '2036-12-29T00:00:00.000Z',
    status: 'OPEN',
    identityCheck: false,
  },
  guest: { name: 'Maya Chen', status, checkedInAt: null, code: null },
});
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))));
const comeBack = () => act(() => void window.dispatchEvent(new Event('focus')));
const views = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === VIEW).length;

beforeEach(() => guestStore.set('session', 'guest-session'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  guestStore.remove('session');
  vi.unstubAllGlobals();
});

async function openInvitation() {
  render(<MemoryRouter initialEntries={['/ticket']}><GuestTicketPage /></MemoryRouter>);
  await screen.findByTestId('guest-accept');
  await settle(); // the page's own listeners are there a moment after the button
  return screen.getByTestId('guest-accept');
}

it('shows the reply that was just given, and not an older state that was still being read', async () => {
  const read = lateReply();
  const reply = lateReply();
  const api = mockApi({ [VIEW]: [{ body: ticket('INVITED') }, read.route], [RSVP]: reply.route });
  const accept = await openInvitation();
  comeBack();
  await waitFor(() => expect(views(api)).toBe(2));
  fireEvent.click(accept);
  // The guest had declined in another tab: the page behind this one learns of it only now.
  read.send({ body: ticket('DECLINED') });
  await settle();
  expect(screen.queryByTestId('guest-declined')).toBeNull();
  reply.send({ body: ticket('CONFIRMED') });
  await settle();
  expect(screen.queryByTestId('guest-declined')).toBeNull();
  expect(screen.getByTestId('guest-rsvp-result')).toHaveTextContent('You’re going.');
});

const WAYS: Array<[string, () => void]> = [
  ['the page comes to the front', () => window.dispatchEvent(new Event('focus'))],
  ['the tab is looked at again', () => document.dispatchEvent(new Event('visibilitychange'))],
  ['the connection is back', () => window.dispatchEvent(new Event('online'))],
  ['the time for the next look has come', () => vi.advanceTimersByTime(31_000)],
];
it.each(WAYS)('does not begin to read the ticket while a reply is on its way: %s', async (_way, happen) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const reply = lateReply();
  const api = mockApi({ [VIEW]: [{ body: ticket('INVITED') }, { body: ticket('DECLINED') }], [RSVP]: reply.route });
  fireEvent.click(await openInvitation());
  act(happen);
  await settle();
  expect(views(api)).toBe(1);
  reply.send({ body: ticket('CONFIRMED') });
  expect(await screen.findByTestId('guest-rsvp-result')).toHaveTextContent('You’re going.');
});

it('reads the ticket again after a reply whose end is not known', async () => {
  const api = mockApi({
    [VIEW]: [{ body: ticket('INVITED') }, { body: ticket('CONFIRMED') }],
    [RSVP]: { status: 500, body: { error: 'internal' } },
  });
  fireEvent.click(await openInvitation());
  expect(await screen.findByTestId('guest-ticket-unavailable')).toBeInTheDocument();
  expect(views(api)).toBe(2);
});

it('says that the event is full, and keeps saying it when the ticket read afterwards is the same', async () => {
  const api = mockApi({
    [VIEW]: { body: ticket('INVITED') },
    [RSVP]: { status: 409, body: { error: 'event_full', message: 'This event is full.' } },
  });
  fireEvent.click(await openInvitation());
  expect(await screen.findByTestId('guest-rsvp-error')).toHaveTextContent('This event is full.');
  await settle();
  expect(screen.getByTestId('guest-rsvp-error')).toBeInTheDocument();
  expect(views(api)).toBe(2);
});

it('gives a reply up that gets no answer, and reads the ticket again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const api = mockApi({ [VIEW]: { body: ticket('INVITED') }, [RSVP]: () => new Promise(() => undefined) });
  fireEvent.click(await openInvitation());
  await act(() => vi.advanceTimersByTimeAsync(35_000));
  expect(screen.getByTestId('guest-rsvp-error')).toBeInTheDocument();
  expect(screen.getByTestId('guest-accept')).toBeEnabled();
  expect(views(api)).toBe(2);
});

it('still says that a reply had no answer when the time to reply is over by then', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  const soon = ticket('INVITED');
  soon.serverTime = new Date(Date.now()).toISOString();
  soon.event.rsvpUntil = new Date(Date.now() + 20_000).toISOString();
  mockApi({ [VIEW]: { body: soon }, [RSVP]: () => new Promise(() => undefined) });
  fireEvent.click(await openInvitation());
  await act(() => vi.advanceTimersByTimeAsync(35_000));
  expect(screen.getByTestId('guest-rsvp-closed')).toBeInTheDocument();
  expect(screen.getByTestId('guest-rsvp-error')).toHaveTextContent('If your reply was saved after all, this page shows it as soon as it is connected.');
});

it('uses fresh server time for replies even when the phone is nine hours fast, keeping the open dialog on a normal read', async () => {
  const invited = ticket('INVITED');
  vi.useFakeTimers({ now: Date.parse(invited.serverTime) + 9 * 3_600_000, shouldAdvanceTime: true });
  const api = mockApi({ [VIEW]: [
    { body: invited },
    { body: { ...invited, serverTime: '2036-12-28T19:00:00Z' } },
    { body: { ...invited, serverTime: invited.event.rsvpUntil } },
  ] });
  await openInvitation();
  fireEvent.click(screen.getByTestId('guest-decline'));
  comeBack();
  await settle();
  expect(views(api)).toBe(2);
  expect(screen.getByTestId('guest-decline-dialog')).toBeInTheDocument();
  comeBack();
  await settle();
  expect(screen.queryByTestId('guest-decline-dialog')).toBeNull();
  expect(screen.getByTestId('guest-rsvp-closed')).toBeInTheDocument();
});
