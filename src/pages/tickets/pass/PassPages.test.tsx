import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import QRCode from 'qrcode';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guestStore, type GuestResponse } from '@/api/tickets';
import { lateReply, mockApi, requestsOf } from '@/test/apiMocks';
import GuestTicketPage from '../GuestTicketPage';
import PassWalletPage from './PassWalletPage';
import type { StageProps } from './visual/deck';

vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'local-image') } }));
vi.mock('@/contexts/ThemeContext.helpers', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('./visual/PassStage', () => ({
  PassStage: ({ view, qr, animateStamp }: StageProps) => (
    <div data-testid="stage" data-view={view} data-stamp={animateStamp}>
      {view === 'qr' && qr && <img alt="Entry QR code" src={qr} />}
    </div>
  ),
}));

const edition = '11111111-1111-4111-8111-111111111111';
const wallet = 'POST /api/tickets/guest/wallet';
const classic = 'POST /api/tickets/guest/view';
const ticket = (): GuestResponse => ({
  serverTime: '2036-12-29T02:00:00Z',
  event: {
    id: 'evening',
    name: 'After Hours',
    venue: 'The Hall',
    timeZone: 'America/Toronto',
    startsAt: '2036-12-29T01:00:00Z',
    endsAt: '2036-12-29T05:00:00Z',
    rsvpUntil: '2036-12-29T00:00:00Z',
    status: 'OPEN',
    entrance: 'Advertised gate',
    identityCheck: true,
  },
  guest: { name: 'Maya', status: 'CONFIRMED', checkedInAt: null, code: 'fixture' },
});
function pass({ event, guest }: GuestResponse) {
  return {
    event,
    guest,
    edition,
    remembered: false,
    artwork: 0,
    keepsake: guest.hasKeepsake ? { version: 1, perk: 'Souvenir' } : null,
  };
}
function reply(path: string, data: GuestResponse) {
  return {
    body:
      path === classic
        ? data
        : {
            serverTime: data.serverTime,
            active: edition,
            holder: 'holder',
            passes: [pass(data)],
            terminal: null,
          },
  };
}
const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
async function mount(path: string) {
  render(
    <MemoryRouter>{path === classic ? <GuestTicketPage /> : <PassWalletPage />}</MemoryRouter>
  );
  await tick();
  await tick();
}
beforeEach(() => {
  vi.useFakeTimers({
    now: Date.parse(ticket().serverTime) + 9 * 3_600_000,
    toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'],
  });
  guestStore.set('session', 'fixture');
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  guestStore.remove('session');
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each([classic, wallet])('%s', (path) => {
  const waiting = (body: any) => (path === classic ? body.waitForEntry : body.waitFor);

  it('keeps a single admission wait, wakes immediately without waiting, then checks an admission every minute', async () => {
    const entered = ticket();
    entered.guest = {
      ...entered.guest,
      code: null,
      checkedInAt: entered.serverTime,
      hasKeepsake: false,
    };
    const slow = lateReply();
    const api = mockApi({ [path]: [reply(path, ticket()), slow.route, reply(path, entered)] });
    await mount(path);
    expect(requestsOf(api)).toHaveLength(2);
    expect(waiting(requestsOf(api)[1].body)).toBeTruthy();
    fireEvent.focus(window);
    await tick();
    expect(waiting(requestsOf(api)[2].body)).toBeFalsy();
    expect(api.mock.calls[1][1]?.signal?.aborted).toBe(true);
    slow.send(reply(path, ticket()));
    await tick(59_999);
    expect(requestsOf(api)).toHaveLength(3);
    expect(screen.getByText(/^Admitted /)).toBeInTheDocument();
    expect(screen.queryByText('View keepsake')).toBeNull();
    await tick(1);
    expect(requestsOf(api)).toHaveLength(4);
    expect(waiting(requestsOf(api)[3].body)).toBeFalsy();
  });

  it('does not bypass Retry-After on focus or restored pages', async () => {
    const api = mockApi({
      [path]: [
        reply(path, ticket()),
        { status: 429, headers: { 'Retry-After': '80' } },
        reply(path, ticket()),
      ],
    });
    await mount(path);
    fireEvent.focus(window);
    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }));
    await tick(79_999);
    expect(requestsOf(api)).toHaveLength(2);
    await tick(1);
    expect(requestsOf(api).length).toBeGreaterThan(2);
  });

  it('keeps the offline ticket until the last reliable clock reaches the end', async () => {
    const live = ticket();
    live.event.endsAt = '2036-12-29T02:00:02Z';
    mockApi({ [path]: [reply(path, live), lateReply().route] });
    await mount(path);
    if (path === wallet) fireEvent.click(screen.getByRole('button', { name: /^Show / }));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    fireEvent(window, new Event('offline'));
    await tick(1_999);
    expect(
      screen.getByText(/Verification pending. Reconnect to confirm entry./)
    ).toBeInTheDocument();
    expect(screen.getByAltText(/^Entry QR code/)).toBeInTheDocument();
    await tick(1);
    expect(screen.queryByAltText(/^Entry QR code/)).toBeNull();
    expect(screen.queryByTestId('guest-print')).toBeNull();
    expect(screen.getByTestId('pass-ended')).toHaveTextContent(
      /This event has ended\.$/
    );
  });
});

it('never substitutes another remembered ticket when the selected edition disappears', async () => {
  const next = ticket();
  next.event.name = 'Another event';
  const other = { ...pass(next), edition: '22222222-2222-4222-8222-222222222222' };
  mockApi({
    [wallet]: [
      reply(wallet, ticket()),
      { body: { serverTime: next.serverTime, active: null, holder: 'holder', passes: [other] } },
    ],
  });
  await mount(wallet);
  expect(screen.queryByRole('button', { name: /^Show / })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Select Another event' }));
  await tick();
  expect(screen.getByRole('heading', { name: 'Another event' })).toBeInTheDocument();
});

function upcoming() {
  return { ...ticket(), serverTime: '2036-12-27T19:00:00Z' };
}
function admitted() {
  const data = ticket();
  data.guest = {
    ...data.guest,
    checkedInAt: data.serverTime,
    gate: 'West',
    code: null,
    hasKeepsake: true,
  };
  return data;
}
function terminal(path: string, data: GuestResponse) {
  if (path === classic || data.guest.checkedInAt) return reply(path, data);
  return {
    body: {
      serverTime: data.serverTime,
      active: edition,
      holder: 'holder',
      passes: [],
      terminal: { edition, event: data.event, status: data.guest.status },
    },
  };
}
const press = (id: string) => fireEvent.click(screen.getByTestId(id));
const close = () => fireEvent.click(screen.getByRole('button', { name: 'Close' }));

describe.each([classic, wallet])('guest actions on %s', (path) => {
  it('offers the ticket and calendar before event day, with venue directions and ID in More details', async () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...Intl.DateTimeFormat().resolvedOptions(),
      timeZone: 'Asia/Tokyo',
    });
    mockApi({ [path]: reply(path, upcoming()) });
    await mount(path);
    expect(screen.getByTestId('pass-show')).toHaveAccessibleName('Show ticket');
    expect(screen.getByTestId('pass-calendar')).toHaveAccessibleName('Add to calendar');
    expect(screen.queryByTestId('pass-directions')).toBeNull();
    expect(screen.getByTestId('pass-details')).toHaveAccessibleName('More details');
    press('pass-details');
    const details = screen.getByRole('dialog');
    expect(details).toHaveTextContent('Advertised gate');
    expect(details).toHaveTextContent(/photo ID/);
    expect(details).toHaveTextContent(/28 Dec 2036.*America\/Toronto.*Your time.*29 Dec 2036.*Asia\/Tokyo/);
    expect(screen.getByTestId('pass-directions')).toHaveAttribute(
      'href',
      'https://www.google.com/maps/dir/?api=1&destination=The%20Hall'
    );
    if (path === wallet) {
      expect(details).toHaveTextContent('Remember this pass');
      expect(details).toHaveTextContent('Print ticket or manage RSVP');
    }
    close();
    press('pass-show');
    if (path === classic) expect(screen.getByTestId('guest-ticket-card')).toHaveFocus();
    expect(screen.getByAltText(/^Entry QR code/)).toBeInTheDocument();
  });

  it('shows one date range when the device and venue share a time zone', async () => {
    const data = upcoming();
    data.event.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    mockApi({ [path]: reply(path, data) });
    await mount(path);
    press('pass-details');
    const details = screen.getByRole('dialog');
    expect(details).toHaveTextContent(data.event.timeZone);
    expect(details).not.toHaveTextContent('Your time');
  });

  it('does not close a QR or a sheet at the event-day boundary, and keeps calendar access', async () => {
    const early = upcoming();
    early.serverTime = '2036-12-28T04:59:59Z';
    const day = { ...early, serverTime: '2036-12-28T05:00:00Z' };
    const api = mockApi({
      [path]: [
        reply(path, early),
        ...(path === classic ? [reply(path, early)] : []),
        reply(path, day),
      ],
    });
    await mount(path);
    press('pass-show');
    press('pass-details');
    const details = screen.getByRole('dialog');
    const before = requestsOf(api).length;
    await tick(1_000);
    expect(requestsOf(api).length).toBeGreaterThan(before);
    expect(screen.getByRole('dialog')).toBe(details);
    expect(screen.getByAltText(/^Entry QR code/)).toBeInTheDocument();
    expect(details).toHaveTextContent('Add to calendar');
    close();
    expect(screen.getByTestId('pass-directions')).toHaveAccessibleName('Get directions');
    expect(screen.queryByTestId('pass-calendar')).toBeNull();
  });

  it('turns the ticket over on entry and shows the real gate, honest re-entry advice and a direct keepsake', async () => {
    const slow = lateReply();
    mockApi({ [path]: [reply(path, ticket()), slow.route, reply(path, admitted())] });
    await mount(path);
    press('pass-show');
    press('pass-details');
    slow.send(reply(path, admitted()));
    await tick();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByAltText(/^Entry QR code/)).toBeNull();
    expect(screen.queryByTestId('pass-show')).toBeNull();
    expect(screen.getByTestId('pass-keepsake')).toHaveAccessibleName('View keepsake');
    expect(screen.getByTestId('pass-entry')).toHaveAccessibleName('Entry status');
    press('pass-entry');
    const status = screen.getByRole('dialog');
    expect(status).toHaveTextContent(/Admitted at .*28 Dec 2036.*9:00 PM.*West/);
    expect(status).not.toHaveTextContent('Advertised gate');
    close();
    press('pass-reentry');
    const instructions = screen.getByRole('dialog');
    expect(instructions).toHaveTextContent(/doesn’t record when you leave/i);
    expect(instructions).toHaveTextContent(/door staff/i);
    expect(instructions).toHaveTextContent(/once/i);
    expect(instructions).not.toHaveTextContent(/show (this|your)|scan/i);
    close();
    press('pass-details');
    expect(screen.queryByTestId('pass-calendar')).toBeNull();
    expect(screen.getByRole('dialog')).toHaveTextContent(/photo ID/);
  });

  it('omits an unknown gate and never offers a missing souvenir', async () => {
    const data = admitted();
    data.guest.gate = null;
    data.guest.hasKeepsake = false;
    mockApi({ [path]: reply(path, data) });
    await mount(path);
    expect(screen.queryByTestId('pass-keepsake')).toBeNull();
    press('pass-entry');
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/gate/i);
  });

  it.each(['CANCELLED', 'CLOSED'] as const)(
    'retains earned souvenirs and quiet attendance after %s',
    async (status) => {
      const data = admitted();
      data.event.status = status;
      mockApi({ [path]: terminal(path, data) });
      await mount(path);
      expect(screen.getByText(/^Admitted /)).toBeInTheDocument();
      expect(screen.getByTestId('pass-keepsake')).toHaveAccessibleName('View keepsake');
      expect(screen.queryByTestId('pass-reentry')).toBeNull();
      expect(screen.queryByTestId('pass-entry')).toBeNull();
      expect(screen.queryByTestId('pass-ended')).toBeNull();
      if (status === 'CANCELLED') expect(screen.getByText(/remove it there/i)).toBeInTheDocument();
      press('pass-details');
      expect(screen.getByTestId('pass-directions')).toBeInTheDocument();
      expect(screen.queryByTestId('pass-calendar')).toBeNull();
    }
  );

  it.each(['event', 'place', 'ended'] as const)(
    'shows the selected %s notice without a code',
    async (reason) => {
      const data = ticket();
      data.guest.code = null;
      if (reason === 'place') data.guest.status = 'CANCELLED';
      else data.event.status = reason === 'ended' ? 'CLOSED' : 'CANCELLED';
      mockApi({ [path]: terminal(path, data) });
      await mount(path);
      if (reason === 'ended')
        expect(screen.getByTestId('pass-ended')).toHaveTextContent(
          'This event has ended. No check-in was recorded.'
        );
      else {
        expect(
          screen.getByText(
            reason === 'place' ? /Your place was cancelled/ : /This event was cancelled/
          )
        ).toBeInTheDocument();
        expect(screen.getByText(/remove it there/i)).toBeInTheDocument();
      }
      expect(screen.queryByTestId('pass-keepsake')).toBeNull();
      expect(screen.queryByTestId('pass-show')).toBeNull();
      press('pass-details');
      expect(screen.queryByTestId('pass-calendar')).toBeNull();
      expect(screen.getByTestId('pass-directions')).toBeInTheDocument();
    }
  );
});

describe.each([classic, wallet])('calendar on %s', (path) => {
  it('offers a private choice, makes no request and downloads only on demand', async () => {
    const api = mockApi({ [path]: reply(path, upcoming()) });
    const create = vi.fn(() => 'blob:fixture');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = create;
      }
    );
    await mount(path);
    const count = requestsOf(api).length;
    press('pass-calendar');
    const google = screen.getByTestId('calendar-google');
    expect(google).toHaveAccessibleName('Google Calendar');
    expect(google).toHaveAttribute('rel', 'noopener noreferrer');
    expect(google).toHaveAttribute('target', '_blank');
    const link = new URL(google.getAttribute('href')!);
    expect(link.searchParams.get('text')).toBe('After Hours');
    expect(link.searchParams.get('location')).toBe('The Hall');
    expect(link.href).not.toMatch(/Maya|fixture|Advertised|ticket\?|classic|holder/);
    const sheet = screen.getByRole('dialog');
    expect(sheet).toHaveTextContent(/won’t update if the host cancels the event/);
    expect(sheet).not.toHaveTextContent(/added/i);
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByTestId('calendar-ics')).toHaveAccessibleName('Apple or Outlook (.ics)');
    press('calendar-ics');
    expect(create).toHaveBeenCalledTimes(1);
    expect(click.mock.instances[0]).toHaveAttribute('download', 'NovaGift.ics');
    expect(requestsOf(api)).toHaveLength(count);
  });

  it('keeps the full file for an oversized link and drops both exports on cancellation', async () => {
    const data = upcoming();
    data.event.name = '界'.repeat(120);
    data.event.venue = '🎁'.repeat(90);
    const cancelled = {
      ...data,
      event: { ...data.event, status: 'CANCELLED' as const },
      guest: { ...data.guest, code: null },
    };
    mockApi({
      [path]: [
        reply(path, data),
        ...(path === classic ? [reply(path, data)] : []),
        terminal(path, cancelled),
      ],
    });
    await mount(path);
    press('pass-calendar');
    expect(screen.queryByTestId('calendar-google')).toBeNull();
    expect(
      screen.getByText('Too long for Google Calendar. Download the .ics file.')
    ).toBeInTheDocument();
    expect(screen.getByTestId('calendar-ics')).toBeEnabled();
    fireEvent.focus(window);
    await tick();
    expect(screen.queryByTestId('calendar-ics')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/remove it there/i)).toBeInTheDocument();
  });

  it('removes an open chooser after session replacement', async () => {
    const data = upcoming();
    mockApi({
      [path]: [
        reply(path, data),
        ...(path === classic ? [reply(path, data)] : []),
        { status: 401 },
      ],
    });
    await mount(path);
    press('pass-calendar');
    expect(screen.getByTestId('calendar-google')).toBeInTheDocument();
    fireEvent.focus(window);
    await tick();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('pass-show')).toBeNull();
    expect(guestStore.get('session')).toBeNull();
  });
});

it('opens only the authorized keepsake from classic without putting credentials in the address', async () => {
  const data = admitted();
  mockApi({ [classic]: reply(classic, data), [wallet]: reply(wallet, data) });
  function Location() {
    const { pathname, search, hash } = useLocation();
    return <output data-testid="address">{pathname + search + hash}</output>;
  }
  render(
    <MemoryRouter initialEntries={['/ticket']}>
      <Location />
      <Routes>
        <Route path="/ticket" element={<GuestTicketPage />} />
        <Route path="/passes" element={<PassWalletPage />} />
      </Routes>
    </MemoryRouter>
  );
  await tick();
  expect(screen.getByRole('link', { name: 'Open Clover Passes' })).toHaveAttribute('href', '/passes');
  press('pass-keepsake');
  await tick();
  expect(screen.getByTestId('address')).toHaveTextContent(/^\/passes$/);
  expect(screen.getByRole('dialog')).toHaveTextContent('Your keepsake');
  expect(screen.getByRole('button', { name: 'Save souvenir' })).toBeEnabled();
});

it('sends a confirmed artwork zero invitation to the wallet and accepts a server sample with the RSVP', async () => {
  const data = upcoming();
  data.event.passArtwork = 0;
  const invited = { ...data, guest: { ...data.guest, code: null, status: 'INVITED' } };
  mockApi({
    [classic]: { body: invited },
    'POST /api/tickets/guest/rsvp': reply(classic, data),
    [wallet]: reply(wallet, data),
  });
  render(
    <MemoryRouter initialEntries={['/ticket']}>
      <Routes>
        <Route path="/ticket" element={<GuestTicketPage />} />
        <Route path="/passes" element={<PassWalletPage />} />
      </Routes>
    </MemoryRouter>
  );
  await tick();
  expect(screen.getByTestId('pass-details')).toBeEnabled();
  press('guest-accept');
  await tick();
  expect(screen.getByTestId('stage')).toBeInTheDocument();
  expect(screen.getByTestId('pass-show')).toBeEnabled();
  expect(screen.getByTestId('pass-calendar')).toBeEnabled();
});

it('does not show an earlier QR when a remembered pass is selected during drawing', async () => {
  const first = ticket();
  const second = ticket();
  second.event.name = 'Later';
  second.guest.code = 'second';
  let finish!: (src: string) => void;
  vi.mocked(QRCode.toDataURL).mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      })
  );
  const passes = [
    pass(first),
    { ...pass(second), edition: '22222222-2222-4222-8222-222222222222' },
  ];
  mockApi({
    [wallet]: { body: { serverTime: first.serverTime, active: edition, holder: 'holder', passes } },
  });
  await mount(wallet);
  fireEvent.click(screen.getByRole('button', { name: 'Select Later' }));
  await tick();
  press('pass-show');
  finish('old-image');
  await tick();
  expect(screen.getByAltText('Entry QR code')).toHaveAttribute('src', 'local-image');
});

it('keeps a chooser open across venue midnight, but removes it at the end without a network', async () => {
  const data = upcoming();
  data.serverTime = '2036-12-28T04:59:59Z';
  data.event.startsAt = '2036-12-28T17:01:00Z';
  data.event.endsAt = '2036-12-28T18:00:00Z';
  mockApi({ [wallet]: reply(wallet, data) });
  await mount(wallet);
  press('pass-calendar');
  const sheet = screen.getByRole('dialog');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  fireEvent(window, new Event('offline'));
  await tick(1_000);
  expect(screen.getByRole('dialog')).toBe(sheet);
  expect(screen.getByTestId('calendar-google')).toBeInTheDocument();
  await tick(13 * 3_600_000);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByTestId('pass-ended')).toBeInTheDocument();
});

it.each([classic, wallet])(
  'dismisses a previous code’s chooser on %s even when a new code has the same edition',
  async (path) => {
    const data = upcoming();
    const replacement = { ...data, guest: { ...data.guest, code: 'new-fixture' } };
    mockApi({
      [path]: [
        reply(path, data),
        ...(path === classic ? [reply(path, data)] : []),
        reply(path, replacement),
      ],
    });
    await mount(path);
    press('pass-show');
    press('pass-calendar');
    expect(screen.getByTestId('calendar-google')).toBeInTheDocument();
    fireEvent.focus(window);
    await tick();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('pass-show')).toBeEnabled();
    if (path === wallet) expect(screen.queryByAltText('Entry QR code')).toBeNull();
  }
);

it('keeps the dated attendance and real gate in details after the event has closed', async () => {
  const data = admitted();
  data.event.status = 'CLOSED';
  mockApi({ [wallet]: reply(wallet, data) });
  await mount(wallet);
  press('pass-details');
  expect(screen.getByRole('dialog')).toHaveTextContent(/Admitted at .*28 Dec 2036.*9:00 PM.*West/);
});

it('leads back to Home from the top of the page, within the app', async () => {
  mockApi({ [wallet]: reply(wallet, ticket()) });
  render(
    <MemoryRouter initialEntries={['/passes']}>
      <Routes>
        <Route path="/passes" element={<PassWalletPage />} />
        <Route path="/home" element={<h1>Home</h1>} />
      </Routes>
    </MemoryRouter>
  );
  await tick();
  expect(screen.getByText('Clover Passes')).toBeInTheDocument();
  const back = screen.getByRole('link', { name: 'Back to NovaGift' });
  expect(back).toHaveAttribute('href', '/home');
  fireEvent.click(back);
  expect(screen.getByRole('heading', { name: 'Home' })).toBeInTheDocument();
});
