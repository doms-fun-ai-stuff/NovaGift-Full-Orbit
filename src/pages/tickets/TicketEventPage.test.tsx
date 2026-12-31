/** One event's page: what is typed there belongs to that event, and a failed read of the list does not take it away. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TicketGuest } from '@/api/tickets';
import { lateReply, mockApi, requestsOf } from '@/test/apiMocks';
import TicketEventPage from './TicketEventPage';

vi.mock('./StudioTicketGate', async (original) => ({
  ...(await original<typeof import('./StudioTicketGate')>()),
  StudioTicketGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const eventOf = (id: string, name: string) => ({
  serverTime: '2030-01-01T00:42:10.000Z',
  event: {
    id, name, venue: 'The Hall', timeZone: 'America/Toronto', startsAt: '2036-12-29T01:00:00.000Z', endsAt: '2036-12-29T05:00:00.000Z',
    rsvpUntil: '2036-12-29T00:00:00.000Z', capacity: 20, identityCheck: false, status: 'OPEN', invited: 0, registered: 0, checkedIn: 0,
  },
  guests: [],
});
const LIST = (id: string) => `GET /api/tickets/events/${id}`;
const INVITE = (id: string) => `POST /api/tickets/events/${id}/invite`;

/** From Node 24 on, Node's own Request refuses the signal of jsdom's AbortController, which the router gives it. */
const NodeRequest = Request;
class RouterRequest extends NodeRequest {
  constructor(input: RequestInfo | URL, init: RequestInit = {}) {
    super(input, { ...init, signal: undefined });
  }
}

function open(id: string) {
  vi.stubGlobal('Request', RouterRequest);
  const router = createMemoryRouter([{ path: '/studio/events/:id', element: <TicketEventPage /> }], { initialEntries: [`/studio/events/${id}`] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
async function checkAda() {
  fireEvent.click(screen.getByRole('tab', { name: 'CSV file' }));
  fireEvent.change(screen.getByLabelText('Guest list'), { target: { value: 'Ada Moss,ada@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check 1 row' }));
  await screen.findByTestId('invite-send');
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('does not carry a checked list over to another event', async () => {
  const checked = { body: { created: 0, rows: [{ row: 1, status: 'valid' }] } };
  const api = mockApi({
    [LIST('event-a')]: { body: eventOf('event-a', 'First Night') },
    [LIST('event-b')]: { body: eventOf('event-b', 'Second Night') },
    [INVITE('event-b')]: checked,
  });
  const router = open('event-a');
  await screen.findByRole('heading', { name: 'First Night' });
  await act(() => router.navigate('/studio/events/event-b'));
  await screen.findByRole('heading', { name: 'Second Night' });
  await checkAda();
  // Back in the browser: the first event is still known, so its page is there at once.
  await act(() => router.navigate(-1));
  expect(screen.getByRole('heading', { name: 'First Night' })).toBeInTheDocument();
  expect(screen.queryByTestId('invite-send')).toBeNull();
  expect(requestsOf(api).filter((r) => r.key === INVITE('event-a'))).toEqual([]);
});

it.each([408, 429, 500])('keeps what was typed when a refresh is answered with %s', async (status) => {
  mockApi({ [LIST('event-a')]: [{ body: eventOf('event-a', 'First Night') }, { status, body: { error: 'later' } }] });
  open('event-a');
  await screen.findByRole('heading', { name: 'First Night' });
  fireEvent.click(screen.getByRole('tab', { name: 'CSV file' }));
  fireEvent.change(screen.getByLabelText('Guest list'), { target: { value: 'Ada Moss,ada@example.test' } });
  fireEvent.click(screen.getByTestId('ticket-event-refresh'));
  expect(await screen.findByTestId('ticket-event-stale')).toBeInTheDocument();
  expect(screen.getByLabelText('Guest list')).toHaveValue('Ada Moss,ada@example.test');
});

it('cancels and reissues no ticket while the page may be out of date, but a link can still be sent again', async () => {
  const maya = { id: 'guest-maya', name: 'Maya Chen', email: 'maya@example.test', status: 'INVITED', delivery: 'SENT', checkedInAt: null };
  const answer = lateReply();
  const api = mockApi({
    [LIST('event-a')]: [
      { body: { ...eventOf('event-a', 'First Night'), guests: [maya] } },
      answer.route,
      ...Array.from({ length: 2 }, () => ({ status: 503, body: { error: 'unavailable' } })), // two more tries
      { body: { ...eventOf('event-a', 'First Night'), guests: [{ ...maya, status: 'CONFIRMED' }] } },
    ],
  });
  open('event-a');
  fireEvent.click(await screen.findByTestId('ticket-event-refresh'));
  // The question stands open when the read fails: Maya can have accepted meanwhile.
  fireEvent.click(screen.getByTestId('guest-cancel'));
  expect(screen.getByTestId('guest-cancel-dialog')).toBeInTheDocument();
  answer.send({ status: 503, body: { error: 'unavailable' } });
  const stale = await screen.findByTestId('ticket-event-stale', {}, { timeout: 5_000 });
  for (const gone of ['guest-cancel-dialog', 'guest-cancel', 'guest-reissue']) expect(screen.queryByTestId(gone)).toBeNull();
  expect(screen.getByTestId('guest-resend')).toBeEnabled();
  fireEvent.click(within(stale).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByTestId('guest-cancel')).toBeEnabled();
  expect(screen.queryByTestId('guest-cancel-dialog')).toBeNull();
  expect(screen.getByTestId('guest-row')).toHaveAttribute('data-guest-status', 'CONFIRMED');
  expect(requestsOf(api).filter((r) => r.key.startsWith('POST'))).toEqual([]);
});

it('keeps the page, and what was typed there, when the list cannot be read again', async () => {
  mockApi({
    [LIST('event-a')]: [{ body: eventOf('event-a', 'First Night') }, { status: 503, body: { error: 'unavailable' } }],
    [INVITE('event-a')]: [{ body: { created: 0, rows: [{ row: 1, status: 'valid' }] } }, { status: 503, body: { error: 'unavailable' } }],
  });
  open('event-a');
  await screen.findByRole('heading', { name: 'First Night' });
  await checkAda();
  fireEvent.click(screen.getByTestId('invite-send'));
  expect(await screen.findByTestId('ticket-event-stale')).toHaveTextContent('This list may be out of date. The newest guest list could not be loaded.');
  expect(screen.getByText('As of 7:42:10 PM')).toBeInTheDocument();
  expect(screen.getByLabelText('Guest list')).toHaveValue('Ada Moss,ada@example.test');
  expect(screen.getByTestId('invite-error')).toBeInTheDocument();
});

it('goes on giving way to the sign-in when the session has ended, and to the error when the event is gone', async () => {
  for (const [status, words] of [[401, /Studio session ended/], [404, /could not be found/]] as const) {
    mockApi({ [LIST('event-a')]: [{ body: eventOf('event-a', 'First Night') }, { status, body: { error: status === 404 ? 'not_found' : 'unauthorized' } }] });
    open('event-a');
    await screen.findByRole('heading', { name: 'First Night' });
    fireEvent.click(screen.getByTestId('ticket-event-refresh'));
    await waitFor(() => expect(screen.getByTestId('ticket-event-error')).toHaveTextContent(words));
    expect(screen.queryByTestId('invite-panel')).toBeNull();
    cleanup();
  }
});

it('offers nothing for an event that was just cancelled, also when it cannot be read again', async () => {
  mockApi({
    [LIST('event-a')]: [{ body: eventOf('event-a', 'First Night') }, { status: 503, body: { error: 'unavailable' } }],
    'POST /api/tickets/events/event-a/cancel': { body: { ok: true } },
  });
  open('event-a');
  fireEvent.click(await screen.findByTestId('event-cancel-open'));
  fireEvent.change(screen.getByLabelText('Reason for guests'), { target: { value: 'The hall is flooded.' } });
  fireEvent.click(screen.getByTestId('event-cancel-confirm'));
  expect(await screen.findByTestId('ticket-event-cancelled-now')).toBeInTheDocument();
  await screen.findByTestId('ticket-event-stale');
  expect(screen.queryByRole('heading', { name: 'Add guests' })).toBeNull();
  expect(screen.queryByTestId('event-cancel-open')).toBeNull();
  expect(screen.getByText('Cancelled')).toBeInTheDocument();
  expect(screen.queryByText('Upcoming')).toBeNull();
});

it('names after a cancellation the guests whose last email failed, and only from a list read after it', async () => {
  const guest = (id: string, status: string, delivery: string) => ({ id, name: `Guest ${id}`, email: `${id}@example.test`, status, delivery, checkedInAt: null });
  const before = { ...eventOf('event-a', 'First Night'), guests: [guest('g1', 'INVITED', 'FAILED'), guest('g2', 'CONFIRMED', 'SENT'), guest('g3', 'DECLINED', 'FAILED')] };
  const after = {
    serverTime: before.serverTime,
    event: { ...before.event, status: 'CANCELLED' },
    // Nobody writes to a guest who had declined, or who was cancelled before: their failed email is an older one.
    guests: [guest('g1', 'INVITED', 'FAILED'), guest('g2', 'CONFIRMED', 'FAILED'), guest('g3', 'DECLINED', 'FAILED'), guest('g4', 'CANCELLED', 'FAILED'), guest('g5', 'CONFIRMED', 'SENT')],
  };
  const list = lateReply();
  mockApi({ [LIST('event-a')]: [{ body: before }, list.route], 'POST /api/tickets/events/event-a/cancel': { body: { ok: true } } });
  open('event-a');
  fireEvent.click(await screen.findByTestId('event-cancel-open'));
  expect(screen.queryByTestId('ticket-event-untold')).toBeNull();
  fireEvent.change(screen.getByLabelText('Reason for guests'), { target: { value: 'The hall is flooded.' } });
  fireEvent.click(screen.getByTestId('event-cancel-confirm'));
  expect(await screen.findByTestId('ticket-event-cancelled-now')).toBeInTheDocument();
  expect(screen.queryByTestId('ticket-event-untold')).toBeNull(); // the old list's failed email was the invitation
  await act(async () => list.send({ body: after }));
  expect(await screen.findByTestId('ticket-event-untold')).toHaveTextContent('NovaGift could not confirm that the last email to 2 guests went out. Look for “Email failed” in the list below, and tell them another way that the event was cancelled.');
});

describe('the open guest list', () => {
  const list = LIST('hall');
  const first = eventOf('hall', 'First Night');
  const maya: TicketGuest = { id: 'maya', name: 'Maya Chen', email: 'maya@example.test', status: 'CONFIRMED', delivery: 'SENT', checkedInAt: null };
  const ada = { ...maya, id: 'ada', name: 'Ada Moss', email: 'ada@example.test' };
  const admitted = { ...maya, checkedInAt: first.serverTime };
  const page = (...guests: TicketGuest[]) => ({ body: {
    ...first, guests, event: {
      ...first.event, invited: guests.length, registered: guests.filter(g => g.status === 'CONFIRMED').length,
      checkedIn: guests.filter(g => g.checkedInAt).length,
    },
  } });
  const reads = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter(r => r.key === list).length;
  const click = (id: string) => fireEvent.click(screen.getByTestId(id));
  const tick = async (ms = 0) => {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  };
  const show = (visible: boolean) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visible ? 'visible' : 'hidden');
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(!visible);
    fireEvent(document, new Event('visibilitychange'));
  };
  const connect = (online: boolean) => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
    fireEvent(window, new Event(online ? 'online' : 'offline'));
  };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2029-12-31T23:00:00Z')); // the device and venue clocks differ
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([-1, 1])('uses the server phase for the label and Add guests when the device is %i day off', async days => {
    const live = page(maya);
    live.body.event.startsAt = '2030-01-01T00:30:00Z';
    live.body.event.endsAt = '2030-01-01T01:00:00Z';
    const ended = { ...live.body, serverTime: live.body.event.endsAt };
    vi.setSystemTime(Date.parse(first.serverTime) + days * 86_400_000);
    mockApi({ [list]: [live, { body: ended }] });
    open('hall');
    await tick(1);
    expect(screen.getByTestId('event-status')).toHaveTextContent('Happening now');
    expect(screen.getByTestId('invite-one-form')).toBeInTheDocument();
    await tick(10_000);
    expect(screen.getByTestId('event-status')).toHaveTextContent('Ended');
    expect(screen.queryByTestId('invite-one-form')).toBeNull();
  });

  it('ages a stalled list from the start of the last good read even if the clock moves back', async () => {
    const next = lateReply();
    const api = mockApi({ [list]: [page(maya), next.route] });
    open('hall');
    await tick(10_100);
    expect(reads(api)).toBe(2);
    vi.setSystemTime(Date.now() - 86_400_000);
    await tick(20_000);
    expect(screen.getByTestId('ticket-event-stale')).toBeInTheDocument();
    expect(screen.queryByTestId('guest-cancel')).toBeNull();
    next.send(page(maya));
    await tick(1);
    expect(screen.queryByTestId('ticket-event-stale')).toBeNull();
    expect(screen.getByTestId('guest-cancel')).toBeEnabled();
  });

  it('ignores an old read that finishes after a page is restored', async () => {
    const old = lateReply();
    const next = lateReply();
    const api = mockApi({ [list]: [page(maya), old.route, next.route] });
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => api(url, { ...init, signal: undefined }));
    open('hall');
    await tick(10_001);
    expect(reads(api)).toBe(2);
    fireEvent(window, new PageTransitionEvent('pagehide', { persisted: true }));
    await tick(2_000);
    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }));
    await tick(1);
    expect(reads(api)).toBe(3);
    old.send(page(maya));
    await tick(1);
    expect(screen.queryByTestId('guest-cancel')).toBeNull();
    next.send(page(admitted));
    await tick(1);
    expect(screen.getByTestId('guest-checked-in')).toBeInTheDocument();
    expect(screen.queryByTestId('ticket-event-stale')).toBeNull();
  });

  it.each(['tab switch', 'page restore', 'both events', 'reconnection'])('waits for a fresh list before acting after %s', async way => {
    const next = lateReply();
    const api = mockApi({ [list]: [page(maya), next.route] });
    open('hall');
    await tick(1);
    const search = screen.getByLabelText('Search guests');
    fireEvent.change(search, { target: { value: 'Maya' } });
    click('guest-cancel');
    expect(screen.getByTestId('guest-cancel-dialog')).toBeInTheDocument();
    const tab = way === 'tab switch' || way === 'both events';
    if (tab) show(false);
    if (way === 'reconnection') connect(false);
    await tick(2_000);
    if (tab) show(true);
    if (way === 'reconnection') connect(true);
    if (way === 'page restore' || way === 'both events') {
      fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }));
    }
    await tick(1);
    expect(reads(api)).toBe(2);
    expect(screen.queryByTestId('guest-cancel-dialog')).toBeNull();
    expect(screen.queryByTestId('guest-reissue')).toBeNull();
    expect(screen.getByTestId('event-cancel-open')).toBeDisabled();
    next.send(page(maya));
    await tick(1);
    expect(search).toHaveValue('Maya');
    expect(screen.getByTestId('guest-cancel')).toBeEnabled();
    expect(reads(api)).toBe(2);
  });

  it.each(['CLOSED', 'CANCELLED', 'ended'])('a healthy list of an event that is %s is never called out of date', async status => {
    const over = status === 'ended' ? { endsAt: first.serverTime } : { status };
    const api = mockApi({ [list]: { body: { ...first, event: { ...first.event, ...over } } } });
    open('hall');
    await tick(1);
    const warned = [];
    for (let s = 5; s <= 125; s += 5) { await tick(5_000); if (screen.queryByTestId('ticket-event-stale')) warned.push(s); }
    expect({ reads: reads(api), warned }).toEqual({ reads: 3, warned: [] });
  });

  it('after an action that went well, the page calls nothing out of date, and only that guest waits for the new list', async () => {
    const late = lateReply();
    mockApi({ [list]: [page(maya, ada), late.route], 'POST /api/tickets/events/hall/guests/maya/resend': { body: { ok: true, delivery: 'SENT' } } });
    open('hall');
    await tick(1);
    fireEvent.click(screen.getAllByTestId('guest-resend')[1]);
    await tick(1);
    expect({ warned: !!screen.queryByTestId('ticket-event-stale'), cancelFor: screen.queryAllByTestId('guest-cancel').map(b => b.getAttribute('aria-label')) }).toEqual({ warned: false, cancelFor: ['Cancel Ada Moss'] });
  });

  it('a question about Ada stays open when an earlier action about Maya ends well', async () => {
    const [sent, late] = [lateReply(), lateReply()];
    mockApi({ [list]: [page(maya, ada), late.route], 'POST /api/tickets/events/hall/guests/maya/resend': sent.route });
    open('hall');
    await tick(1);
    fireEvent.click(screen.getAllByTestId('guest-resend')[1]);
    await tick(1);
    fireEvent.click(screen.getAllByTestId('guest-cancel')[0]);
    expect(screen.getByTestId('guest-cancel-dialog')).toBeInTheDocument();
    await act(async () => sent.send({ body: { ok: true, delivery: 'SENT' } }));
    await tick(1);
    expect(!!screen.queryByTestId('guest-cancel-dialog'), 'the question is still there').toBe(true);
  });

  it('a question that was opened about an invited guest does not cancel the guest who has accepted since', async () => {
    const api = mockApi({ [list]: [page({ ...maya, status: 'INVITED' }), page(maya)], 'POST /api/tickets/events/hall/guests/maya/cancel': { body: { ok: true, delivery: 'SENT' } } });
    open('hall');
    await tick(1);
    click('guest-cancel');
    await tick(10_001);
    const still = screen.queryByTestId('guest-cancel-confirm');
    if (still) fireEvent.click(still);
    await tick(1);
    expect(requestsOf(api).filter(r => r.key.includes('/cancel')).length).toBe(0);
  });

  it('uses one ten-second clock even with pending email and shows changes without a press', async () => {
    const api = mockApi({ [list]: [page({ ...maya, delivery: 'PENDING' }), page(maya), page(admitted)] });
    open('hall');
    await tick(9_999);
    expect(reads(api)).toBe(1);
    await tick(2);
    expect(reads(api)).toBe(2);
    expect(screen.getByTestId('guest-row')).toHaveAttribute('data-guest-delivery', 'SENT');
    await tick(10_000);
    expect(reads(api)).toBe(3);
    expect(screen.getByTestId('guest-checked-in')).toBeInTheDocument();
    expect(screen.getByTestId('event-checked-in')).toHaveTextContent('1');
    cleanup();
    await tick(60_000);
    expect(reads(api)).toBe(3);
  });

  it.each(['CLOSED', 'CANCELLED', 'ended'])('slows to one minute when the event is %s', async status => {
    const over = status === 'ended' ? { endsAt: first.serverTime } : { status };
    const api = mockApi({ [list]: { body: { ...first, event: { ...first.event, ...over } } } });
    open('hall');
    await tick(59_999);
    expect(reads(api)).toBe(1);
    // A list whose next read is not due yet is no old list, and its buttons do not come and go.
    expect(screen.queryByTestId('ticket-event-stale')).toBeNull();
    await tick(1);
    expect(reads(api)).toBe(2);
  });

  it('keeps cancel and reissue on an ended event between two slow reads, and warns once they fail to come', async () => {
    const ended = { ...first, event: { ...first.event, endsAt: first.serverTime }, guests: [maya] };
    mockApi({ [list]: [{ body: ended }, { status: 503 }] });
    open('hall');
    for (const at of [1, 29_000, 2_000, 28_000]) {
      await tick(at);
      expect(screen.getByTestId('guest-cancel')).toBeInTheDocument();
      expect(screen.getByTestId('guest-reissue')).toBeInTheDocument();
      expect(screen.queryByTestId('ticket-event-stale')).toBeNull();
    }
    await tick(5_000);
    expect(screen.getByTestId('ticket-event-stale')).toHaveTextContent('Cancel and Reissue come back with the next fresh list.');
    expect(screen.queryByTestId('guest-cancel')).toBeNull();
  });

  it('says on paper that a filtered list is only a part, and gives the date', async () => {
    mockApi({ [list]: page(maya, { ...maya, id: 'g-2', name: 'Noor Hale', email: 'noor@example.test', status: 'INVITED' }) });
    open('hall');
    await tick(1);
    expect(screen.queryByTestId('roster-print-part')).toBeNull();
    expect(screen.getByTestId('roster-print-date').parentElement).toHaveTextContent('As of 7:42:10 PM on Mon 31 Dec 2029, EST');
    fireEvent.click(screen.getByTestId('roster-filter-not_arrived'));
    expect(screen.getByTestId('roster-print-part')).toHaveTextContent('Only part of the list: Not arrived yet, 1 of 2 guests.');
    fireEvent.change(screen.getByLabelText('Search guests'), { target: { value: 'ma' } });
    expect(screen.getByTestId('roster-print-part')).toHaveTextContent('Not arrived yet matching “ma”, 1 of 2 guests.');
  });

  it('sends with a reissue what the host saw, and shows the refusal when the guest had just changed', async () => {
    const REISSUE = 'POST /api/tickets/events/hall/guests/maya/reissue';
    const sentence = 'This guest changed after you opened the question. Nothing was done. Look at the list again.';
    const api = mockApi({
      [list]: page({ ...maya, status: 'INVITED' }),
      [REISSUE]: { status: 409, body: { error: 'roster_changed', message: sentence } },
    });
    open('hall');
    await tick(1);
    click('guest-reissue');
    click('guest-reissue-confirm');
    await tick(1);
    expect(requestsOf(api).filter(r => r.key === REISSUE).map(r => r.body)).toEqual([{ seen: { status: 'INVITED', checkedIn: false } }]);
    expect(screen.getByTestId('guest-action-result')).toHaveTextContent(sentence);
  });

  it('waits while hidden or offline, reads once on each return and stops on an ended session', async () => {
    const api = mockApi({ [list]: [page(maya), page(maya), { status: 401 }] });
    show(false);
    open('hall');
    await tick(20_000);
    expect(reads(api)).toBe(0);
    show(true);
    await tick(1);
    expect(reads(api)).toBe(1);
    connect(false);
    expect(screen.getByTestId('ticket-event-stale')).toHaveTextContent(/offline/i);
    expect(screen.queryByTestId('guest-cancel')).toBeNull();
    click('ticket-event-refresh');
    await tick(50_000);
    expect(reads(api)).toBe(1);
    connect(true);
    await tick(1);
    expect(reads(api)).toBe(2);
    expect(screen.queryByTestId('ticket-event-stale')).toBeNull();
    show(false);
    await tick(60_000);
    expect(reads(api)).toBe(2);
    show(true);
    await tick(1);
    expect(screen.getByTestId('ticket-event-error')).toHaveTextContent(/session ended/i);
    show(false);
    show(true);
    connect(false);
    connect(true);
    await tick(70_000);
    expect(reads(api)).toBe(3);
  });

  it.each(['seconds', 'date'])('honours Retry-After in %s across a return, a press and a resend', async kind => {
    const wait = kind === 'seconds' ? '42' : new Date(Date.now() + 42_000).toUTCString();
    const api = mockApi({
      [list]: [page(maya), { status: 429, headers: { 'Retry-After': wait } }, page(admitted)],
      'POST /api/tickets/events/hall/guests/maya/resend': { body: { ok: true, delivery: 'SENT' } },
    });
    open('hall');
    await tick(1);
    click('ticket-event-refresh');
    await tick(1);
    expect(screen.getByTestId('ticket-event-stale')).toHaveTextContent('This list may be out of date');
    click('guest-resend');
    click('ticket-event-refresh');
    show(false);
    await tick(20_000);
    show(true);
    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }));
    connect(false);
    connect(true);
    await tick(21_990);
    expect(reads(api)).toBe(2);
    await tick(10);
    expect(reads(api)).toBe(3);
    expect(screen.queryByTestId('ticket-event-stale')).toBeNull();
  });

  it('prints venue time, ages even during a stalled read, and unlocks only after a recent success', async () => {
    const slow = lateReply();
    const api = mockApi({ [list]: [page(maya), slow.route, page(admitted)] });
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    open('hall');
    await tick(1);
    const stamp = within(screen.getByRole('heading', { name: /Guests · 1/ })).getByText('As of 7:42:10 PM');
    expect(stamp.closest('.print\\:hidden')).toBeNull();
    click('ticket-event-print');
    expect(print).toHaveBeenCalledOnce();
    click('guest-reissue');
    await tick(29_998);
    expect(screen.queryByTestId('ticket-event-stale')).toBeNull();
    await tick(2);
    expect(screen.getByTestId('ticket-event-stale')).toHaveTextContent('This list may be out of date');
    expect(stamp).toBeInTheDocument();
    for (const id of ['guest-reissue-dialog', 'guest-cancel', 'guest-reissue']) expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.getByTestId('guest-resend')).toBeEnabled();
    expect(reads(api)).toBe(2);
    slow.send(page(maya));
    await tick(1);
    click('ticket-event-refresh');
    await tick(1);
    expect(screen.queryByTestId('ticket-event-stale')).toBeNull();
    expect(screen.getByTestId('guest-checked-in')).toBeInTheDocument();
  });

  it('recovers automatically if a read hangs for the whole freshness window', async () => {
    const api = mockApi({ [list]: [page(maya), lateReply().route, page(admitted)] });
    open('hall');
    await tick(30_001);
    expect(screen.getByTestId('ticket-event-stale')).toBeInTheDocument();
    await tick(10_010);
    expect(reads(api)).toBe(3);
    expect(screen.getByTestId('guest-checked-in')).toBeInTheDocument();
    expect(screen.queryByTestId('ticket-event-stale')).toBeNull();
  });

  it('keeps a focused cancellation reason through a failed read and a recovery, locking the press until then', async () => {
    mockApi({ [list]: [page(maya), { status: 408 }, page(admitted)] });
    open('hall');
    await tick(1);
    click('event-cancel-open');
    const reason = screen.getByLabelText('Reason for guests');
    fireEvent.change(reason, { target: { value: 'Storm' } });
    await tick(10_000);
    expect(screen.getByTestId('event-cancel-confirm')).toBeDisabled();
    expect(reason).toHaveFocus();
    await tick(10_000);
    expect(screen.getByTestId('event-cancel-confirm')).toBeEnabled();
    expect(reason).toHaveValue('Storm');
    expect(reason).toHaveFocus();
  });

  it('holds off on a first load offline and honours a refusal even before there is a list', async () => {
    const api = mockApi({ [list]: [{ status: 429, headers: { 'Retry-After': '5' } }, page(maya)] });
    connect(false);
    open('hall');
    await tick(25_000);
    expect(reads(api)).toBe(0);
    expect(screen.getByText(/offline/i)).toBeInTheDocument();
    connect(true);
    await tick(1);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await tick(4_998);
    expect(reads(api)).toBe(1);
    await tick(2);
    expect(reads(api)).toBe(2);
    expect(screen.getByTestId('guest-row')).toBeInTheDocument();
  });

  it('makes just one read on return if Retry-After expired in the background', async () => {
    const api = mockApi({ [list]: [page(maya), { status: 429, headers: { 'Retry-After': '15' } }, page(admitted)] });
    open('hall');
    await tick(10_001);
    show(false);
    await tick(30_000);
    expect(reads(api)).toBe(2);
    show(true);
    await tick(2);
    expect(reads(api)).toBe(3);
    expect(screen.getByTestId('guest-checked-in')).toBeInTheDocument();
  });

  it('discards a pre-cancellation answer even while still waiting for the post-cancellation list', async () => {
    const old = lateReply();
    const next = lateReply();
    const api = mockApi({
      [list]: [page(maya), old.route, next.route],
      'POST /api/tickets/events/hall/guests/maya/cancel': { body: { ok: true, delivery: 'SENT' } },
    });
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => api(url, { ...init, signal: undefined }));
    open('hall');
    await tick(10_001);
    click('guest-cancel');
    click('guest-cancel-confirm');
    await tick(1);
    expect(reads(api)).toBe(3);
    old.send(page({ ...maya, status: 'DECLINED' }));
    await tick(1);
    expect(screen.getByTestId('guest-row')).not.toHaveAttribute('data-guest-status', 'DECLINED');
    expect(screen.getByTestId('guest-action-result')).toHaveTextContent('was cancelled');
    expect(screen.queryByTestId('guest-cancel')).toBeNull();
    expect(screen.queryByTestId('guest-reissue')).toBeNull();
    next.send(page({ ...maya, status: 'CANCELLED' }));
    await tick(1);
    expect(screen.getByTestId('guest-row')).toHaveAttribute('data-guest-status', 'CANCELLED');
  });

  it.each(['cancel', 'reissue', 'invite', 'refresh'])('ignores the old read that arrives last after %s', async action => {
    const old = lateReply();
    const next = lateReply();
    const changed = action === 'cancel' ? page({ ...maya, status: 'CANCELLED' })
      : action === 'invite' ? page(maya, ada) : action === 'reissue' ? page({ ...maya, delivery: 'FAILED' }) : page(admitted);
    changed.body.serverTime = '2030-01-01T00:42:30Z';
    const api = mockApi({
      [list]: [page(maya), old.route, next.route],
      [INVITE('hall')]: { body: { created: 1, rows: [{ row: 1, status: 'valid' }] } },
      [`POST /api/tickets/events/hall/guests/maya/${action}`]: { body: { ok: true, delivery: 'SENT' } },
    });
    // Even a transport that ignores abort delivers the old answer to the query.
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => api(url, { ...init, signal: undefined }));
    open('hall');
    await tick(10_001);
    expect(reads(api)).toBe(2);
    if (action === 'invite') {
      fireEvent.change(screen.getByLabelText('Guest name'), { target: { value: ada.name } });
      fireEvent.change(screen.getByLabelText('Email address'), { target: { value: ada.email } });
      click('invite-one-submit');
    } else if (action === 'refresh') click('ticket-event-refresh');
    else {
      click(`guest-${action}`);
      click(`guest-${action}-confirm`);
    }
    await tick(1);
    expect(reads(api)).toBe(3);
    next.send(changed);
    await tick(1);
    const rows = () => screen.getAllByTestId('guest-row').map(row => row.textContent);
    expect(screen.getByText('As of 7:42:30 PM')).toBeInTheDocument();
    expect(rows()).toHaveLength(changed.body.guests.length);
    const mayaRow = screen.getByText(maya.name).closest('li');
    expect(mayaRow).toHaveAttribute('data-guest-status', changed.body.guests[0].status);
    expect(mayaRow).toHaveAttribute('data-guest-delivery', changed.body.guests[0].delivery);
    expect(screen.getByTestId('event-checked-in')).toHaveTextContent(String(changed.body.event.checkedIn));
    const fresh = rows();
    old.send(page({ ...maya, status: 'INVITED' }));
    await tick(1);
    expect(rows()).toEqual(fresh);
    expect(screen.getByText('As of 7:42:30 PM')).toBeInTheDocument();
  });

  it.each([
    ['cancel', admitted, /checked in/i],
    ['reissue', { ...maya, status: 'DECLINED' }, /declined/i],
    ['cancel', { ...maya, status: 'CANCELLED' }, /cancelled/i],
  ] as const)('closes %s and explains the change in the row when the guest changes to %o', async (action, guest, reason) => {
    const api = mockApi({ [list]: [page(maya), page(guest)] });
    open('hall');
    await tick(1);
    click(`guest-${action}`);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await tick(10_000);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(screen.getByTestId('guest-row')).getByTestId('guest-action-result')).toHaveTextContent(reason);
    expect(requestsOf(api).some(r => r.key.startsWith('POST'))).toBe(false);
  });

  it('keeps the refusal visible even if the new list takes that guest out of the filter', async () => {
    const sentence = 'This guest has already been admitted, so their ticket cannot be cancelled.';
    mockApi({
      [list]: [page(maya), page(admitted)],
      'POST /api/tickets/events/hall/guests/maya/cancel': { status: 409, body: { error: 'already_checked_in', message: sentence } },
    });
    open('hall');
    await tick(1);
    fireEvent.click(screen.getByRole('button', { name: 'Not arrived yet 1' }));
    click('guest-cancel');
    click('guest-cancel-confirm');
    await tick(2);
    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(screen.queryByTestId('guest-row')).toBeNull();
    expect(screen.getByRole('button', { name: 'Not arrived yet 0' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('retires a dialog explanation if the guest changes their reply again', async () => {
    mockApi({ [list]: [page(maya), page({ ...maya, status: 'DECLINED' }), page(maya)] });
    open('hall');
    await tick(1);
    click('guest-reissue');
    await tick(10_000);
    expect(screen.getByTestId('guest-action-result')).toHaveTextContent(/declined/i);
    await tick(10_000);
    expect(screen.getByTestId('guest-row')).toHaveAttribute('data-guest-status', 'CONFIRMED');
    expect(screen.queryByTestId('guest-action-result')).toBeNull();
  });

  it('keeps the draft, search, filter and focus without announcing background updates', async () => {
    mockApi({ [list]: [page(maya), page(admitted, ada)] });
    open('hall');
    await tick(1);
    fireEvent.click(screen.getByRole('tab', { name: 'CSV file' }));
    const draft = screen.getByLabelText('Guest list');
    fireEvent.change(draft, { target: { value: 'Ben' } });
    click('roster-filter-confirmed');
    const search = screen.getByLabelText('Search guests');
    fireEvent.change(search, { target: { value: 'Maya' } });
    search.focus();
    await tick(10_000);
    expect(search).toHaveFocus();
    expect(search).toHaveValue('Maya');
    expect(draft).toHaveValue('Ben');
    expect(screen.getByTestId('roster-filter-confirmed')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('guest-checked-in')).toBeInTheDocument();
    expect(screen.getByTestId('guest-roster').querySelector('[aria-live], [role="status"]')).toBeNull();
  });

  it.each(['dialog', 'pointer', 'keyboard', 'sending'])('keeps the row in place during use by %s', async mode => {
    const sending = lateReply();
    mockApi({
      [list]: [page(maya), page(maya, ada)],
      'POST /api/tickets/events/hall/guests/maya/resend': sending.route,
    });
    open('hall');
    await tick(1);
    const row = screen.getByTestId('guest-row');
    const button = screen.getByTestId('guest-resend');
    if (mode === 'dialog') click('guest-cancel');
    if (mode === 'pointer') fireEvent.pointerDown(button);
    if (mode === 'keyboard') act(() => button.focus());
    if (mode === 'sending') fireEvent.click(button);
    await tick(10_000);
    expect(screen.getAllByTestId('guest-row')[0]).toBe(row);
    expect(screen.getByTestId('roster-filter-all')).toHaveTextContent('All 2');
    if (mode === 'dialog') fireEvent.click(within(screen.getByRole('dialog')).getByText('Keep as is'));
    if (mode === 'pointer') fireEvent.pointerUp(button);
    if (mode === 'keyboard') {
      expect(button).toHaveFocus();
      act(() => button.blur());
    }
    if (mode === 'sending') sending.send({ body: { ok: true, delivery: 'SENT' } });
    await tick(2);
    expect(screen.getAllByTestId('guest-row')[1]).toBe(row);
  });

  it('keeps the focused button at the same screen height when an earlier row leaves the filter', async () => {
    mockApi({ [list]: [page(ada, maya), page({ ...ada, checkedInAt: first.serverTime }, maya)] });
    const scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    open('hall');
    await tick(1);
    fireEvent.click(screen.getByRole('button', { name: 'Not arrived yet 2' }));
    const button = screen.getByRole('button', { name: 'Resend link to Maya Chen' });
    act(() => button.focus());
    vi.spyOn(button, 'getBoundingClientRect').mockImplementation(() =>
      ({ top: screen.getAllByTestId('guest-row').length * 100 }) as DOMRect);
    await tick(10_000);
    expect(screen.getAllByTestId('guest-row')).toHaveLength(1);
    expect(button).toHaveFocus();
    expect(scroll).toHaveBeenCalledWith(0, -100);
  });

  it('keeps the touch target in place through the click following pointerup, even without focus', async () => {
    mockApi({ [list]: [page(maya), page(maya, ada)] });
    open('hall');
    await tick(1);
    const button = screen.getByTestId('guest-reissue');
    fireEvent.pointerDown(button);
    await tick(10_000);
    fireEvent.pointerUp(button);
    expect(screen.getAllByTestId('guest-reissue')[0]).toBe(button);
    fireEvent.click(button);
    await tick(1);
    expect(screen.getByRole('dialog')).toHaveTextContent(maya.name);
    expect(screen.getAllByTestId('guest-reissue')[0]).toBe(button);
  });

  it('explains a check-in that closes a dialog and moves focus back to search if the row left the filter', async () => {
    mockApi({ [list]: [page(maya), page(admitted)] });
    open('hall');
    await tick(1);
    fireEvent.click(screen.getByRole('button', { name: 'Not arrived yet 1' }));
    const button = screen.getByTestId('guest-cancel');
    act(() => button.focus());
    fireEvent.click(button);
    await tick(10_000);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('guest-action-result')).toHaveTextContent(/Maya Chen has checked in/);
    expect(screen.getByLabelText('Search guests')).toHaveFocus();
  });

  it('uses the same matches for each count and its rows, including search, arrivals and failed email', async () => {
    mockApi({ [list]: page(
      admitted, ada, { ...ada, id: 'ben', name: 'Ben', email: 'ben@example.test', status: 'INVITED', delivery: 'FAILED' },
      { ...ada, id: 'cam', name: 'Cam', email: 'cam@example.test', status: 'CANCELLED', delivery: 'FAILED' },
      { ...ada, id: 'dan', name: 'Dan', email: 'dan@example.test', status: 'DECLINED' },
    ) });
    open('hall');
    await tick(1);
    const check = (name: string, names: string[]) => {
      fireEvent.click(screen.getByRole('button', { name: `${name} ${names.length}` }));
      expect(screen.queryAllByTestId('guest-name').map(node => node.textContent)).toEqual(names);
    };
    check('All', ['Ada Moss', 'Ben', 'Cam', 'Dan', 'Maya Chen']);
    check('Checked in', ['Maya Chen']);
    check('Not arrived yet', ['Ada Moss']);
    check('Confirmed', ['Ada Moss', 'Maya Chen']);
    check('Awaiting reply', ['Ben']);
    check('Declined', ['Dan']);
    check('Cancelled', ['Cam']);
    check('Email failed', ['Ben']);
    fireEvent.change(screen.getByLabelText('Search guests'), { target: { value: 'Maya' } });
    check('All', ['Maya Chen']);
    check('Confirmed', ['Maya Chen']);
    check('Checked in', ['Maya Chen']);
  });
});
