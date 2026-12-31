/** Independent pass reading on version nine. No real network, QR image, browser, or credentials. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { guestStore } from '@/api/tickets';
import { lateReply, mockApi, requestsOf } from '@/test/apiMocks';
import GuestTicketPage from './GuestTicketPage';
import PassWalletPage from './pass/PassWalletPage';
import { type Pass } from './pass/passModel';
vi.mock('@/contexts/ThemeContext.helpers', () => ({ useTheme: () => ({ theme: 'light', toggleTheme: vi.fn() }) }));
vi.mock('qrcode', () => ({ default: { toDataURL: async () => 'data:,test-only' } }));
vi.mock('./pass/visual/PassStage', () => ({
  PassStage: ({ view, qr }: { view: string; qr?: string }) => (
    <span data-testid="stage" data-mode={view} data-has-image={Boolean(qr)} />
  ),
}));
vi.mock('./pass/visual/ImprintDetail', () => ({ ImprintDetail: () => null }));
vi.mock('./pass/visual/ticket', () => ({ souvenir: vi.fn() }));

const t = Date.parse('2027-11-07T05:30:00Z');
const iso = (n: number) => new Date(n).toISOString();
const event: Pass['event'] = {
  id: 'event-fixture',
  name: 'Night Books',
  venue: 'East Hall, Toronto',
  entrance: 'East door',
  timeZone: 'UTC',
  startsAt: iso(t),
  endsAt: iso(t + 3600000),
  rsvpUntil: iso(t - 60000),
  status: 'OPEN',
  identityCheck: false,
};
const pass: Pass = {
  event,
  guest: { name: 'Guest Red', status: 'CONFIRMED', checkedInAt: null, code: 'fixture-qr' },
  remembered: true,
  artwork: 0,
  keepsake: null,
  edition: 'acde0000-0000-4000-8000-000000000005',
};
const arrived: Pass = {
  ...pass,
  guest: { ...pass.guest, code: null, checkedInAt: iso(t + 1000) },
  keepsake: { version: 1, perk: 'Photo' },
};
const view = 'POST /api/tickets/guest/view';
const wallet = 'POST /api/tickets/guest/wallet';
const state = (passes: Pass[], at: number) => ({
  body: { serverTime: iso(at), terminal: null, passes, active: pass.edition, holder: 'holder-fixture' },
});
const settle = async (ms = 5) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const renderPass = async (routes: Parameters<typeof mockApi>[0][string]) => {
  const api = mockApi({ [wallet]: routes });
  render(
    <MemoryRouter initialEntries={['/passes']}>
      <PassWalletPage />
    </MemoryRouter>
  );
  await settle();
  await settle();
  return api;
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(t + 5000);
  vi.stubGlobal('BroadcastChannel', undefined);
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = false;
    },
  });
  guestStore.set('session', 'fixture-session');
});
afterEach(() => {
  cleanup();
  guestStore.remove('session');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const end = Date.parse(event.endsAt);
const stamped = {
  ...arrived,
  event: { ...event, status: 'CLOSED' as const },
  guest: { ...arrived.guest, gate: 'North Gallery', hasKeepsake: true, checkedInAt: iso(end - 1000) },
};
type Page = 'pass' | 'ticket';
const answer = (mode: Page, at: number, person: Pass) =>
  mode === 'pass' ? state([person], at) : { body: { serverTime: iso(at), event: person.event, guest: person.guest } };
async function open(mode: Page, replies: Parameters<typeof mockApi>[0][string]) {
  if (mode === 'pass') return renderPass(replies);
  const api = mockApi({ [view]: replies });
  render(
    <MemoryRouter initialEntries={['/ticket']}>
      <GuestTicketPage />
    </MemoryRouter>
  );
  await settle();
  await settle();
  return api;
}
function online(connected: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(connected);
  fireEvent(window, new Event(connected ? 'online' : 'offline'));
}

it.each([
  ['pass', 'delayed'],
  ['ticket', 'delayed'],
  ['pass', 'offline'],
  ['ticket', 'offline'],
] as const)('the %s does not deny a last-second check-in while the closing read is %s', async (mode, status) => {
  vi.setSystemTime(end - 3000);
  const old = lateReply(),
    latest = lateReply();
  const api = await open(mode, [answer(mode, end - 3000, pass), old.route, latest.route]);
  expect(screen.getByTestId('pass-show')).toBeInTheDocument();
  expect(requestsOf(api)).toHaveLength(2);
  if (status === 'offline') online(false);
  // The door records admission at end minus one second while the phone cannot see it yet.
  await settle(3300);
  const before = screen.queryByTestId('pass-ended')?.textContent;
  const reads = requestsOf(api).length;
  const codeAvailable = !!screen.queryByTestId('pass-show') || !!screen.queryByTestId('guest-ticket-qr');
  if (status === 'offline') {
    await settle(30000);
    online(true);
    await settle();
  }
  const at = end + (status === 'offline' ? 30320 : 310);
  latest.send(answer(mode, at, stamped));
  await settle();
  await settle();
  const received = { keepsake: !!screen.queryByTestId('pass-keepsake'), denied: !!screen.queryByTestId('pass-ended') };
  console.log(
    'FINAL057',
    mode,
    status,
    JSON.stringify({
      start: iso(end - 3000),
      door: stamped.guest.checkedInAt,
      ends: event.endsAt,
      before,
      reads,
      codeAvailable,
      at: iso(at),
      received,
    })
  );
  expect(codeAvailable).toBe(false);
  expect(received).toEqual({ keepsake: true, denied: false });
  expect(before ?? '').not.toMatch(/no check-in was recorded/i);
});

it.each(['pass', 'ticket'] as const)('a final server answer does say that a %s without entry ended', async (mode) => {
  const body =
    mode === 'pass'
      ? {
          passes: [],
          active: pass.edition,
          holder: 'holder-fixture',
          serverTime: iso(end),
          terminal: { edition: pass.edition, event: stamped.event, status: 'CONFIRMED' },
        }
      : { serverTime: iso(end), event: stamped.event, guest: { ...pass.guest, code: null } };
  await open(mode, { body });
  expect(screen.getByTestId('pass-ended')).toBeInTheDocument();
  expect(screen.queryByTestId('pass-keepsake')).toBeNull();
  expect(screen.queryByTestId('pass-show')).toBeNull();
});
