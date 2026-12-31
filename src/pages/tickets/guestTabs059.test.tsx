/** Independent pass reading of the current guest page. No real network, QR image, browser, or credentials. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
const oneDay = 86400000;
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
beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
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

type Mode = 'wallet' | 'classic';
const at = t + 5000;
const sessionEnded = { status: 401, body: { error: 'session_ended' } };
const item = (p: Pass, ms = at) => ({ body: { event: p.event, guest: p.guest, serverTime: iso(ms) } });
const ready = (mode: Mode, p: Pass = pass, ms = at) => (mode === 'wallet' ? state([p], ms) : item(p, ms));
const expiry = (mode: Mode) => {
  const stopped = { ...event, status: 'CANCELLED' as const };
  return mode === 'wallet'
    ? { body: { ...state([], at + 3000).body, terminal: { edition: pass.edition, event: stopped, status: 'CONFIRMED' } } }
    : item({ ...pass, event: stopped, guest: { ...pass.guest, code: null } }, at + 3000);
};
const step = async (ms = 2) => {
  await settle(ms);
  await settle(1);
};
const setup = (mode: Mode, replies: Parameters<typeof mockApi>[0][string]) => {
  const api = mockApi({ [mode === 'wallet' ? wallet : view]: replies });
  // Model a response already dispatched before a cancel. It can still reach the client.
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => api(input, { ...init, signal: undefined }));
  return api;
};
async function mount(mode: Mode) {
  const { container } = render(
    <MemoryRouter initialEntries={[mode === 'wallet' ? '/passes' : '/ticket']}>
      {mode === 'wallet' ? <PassWalletPage /> : <GuestTicketPage />}
    </MemoryRouter>
  );
  await step();
  return within(container);
}
type Pane = Awaited<ReturnType<typeof mount>>;
const visibleCode = (pane: Pane) => {
  const stage = pane.queryByTestId('stage');
  return !!pane.queryByTestId('guest-ticket-qr') || (stage?.dataset.mode === 'qr' && stage.dataset.hasImage === 'true');
};
async function show(pane: Pane) {
  fireEvent.click(pane.getByTestId('pass-show'));
  await step();
  expect(visibleCode(pane)).toBe(true);
}
function switchTab(visible: boolean) {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(!visible);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visible ? 'visible' : 'hidden');
  fireEvent(document, new Event('visibilitychange'));
}
const pageShow = () => fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }));
for (const mode of ['wallet', 'classic'] as const) {
  for (const travel of ['live', 'hidden', 'saved page'] as const) {
    it(mode + ' retires a displayed code on replacement, ' + travel, async () => {
      const held = lateReply(),
        wake = lateReply();
      const api = setup(mode, [ready(mode), held.route, wake.route]);
      const pane = await mount(mode);
      await show(pane);
      expect(requestsOf(api)).toHaveLength(2);
      if (travel === 'hidden') {
        switchTab(false);
        await step(120_000);
        expect(requestsOf(api)).toHaveLength(2);
        switchTab(true);
      } else if (travel === 'saved page') {
        vi.setSystemTime(Date.now() - oneDay);
        pageShow();
      }
      await step();
      const before = visibleCode(pane);
      if (travel === 'live') held.send(sessionEnded);
      else {
        expect(requestsOf(api)).toHaveLength(3);
        wake.send(sessionEnded);
      }
      await step();
      const after = visibleCode(pane);
      if (travel !== 'live') {
        held.send(ready(mode));
        await step();
      }
      console.log(
        'REPLACED059',
        mode,
        travel,
        JSON.stringify({
          before,
          after,
          late: visibleCode(pane),
          requests: requestsOf(api).length,
          session: guestStore.get('session') !== null,
        })
      );
      expect([after, visibleCode(pane), !!pane.queryByTestId('pass-show')]).toEqual([false, false, false]);
      expect(guestStore.get('session')).toBeNull();
    });
  }
  for (const sheet of ['details', 'calendar'] as const) {
    it(mode + ' closes ' + sheet + ' when the event is cancelled, including after a late old answer', async () => {
      const held = lateReply(),
        fresh = lateReply();
      const api = setup(mode, [ready(mode), held.route, fresh.route]);
      const pane = await mount(mode);
      fireEvent.click(pane.getByTestId('pass-details'));
      if (sheet === 'calendar') {
        fireEvent.click(screen.getByTestId('pass-calendar'));
        expect(screen.getByTestId('calendar-google')).toBeInTheDocument();
      }
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      pageShow();
      await step();
      expect(requestsOf(api)).toHaveLength(3);
      fresh.send(expiry(mode));
      await step();
      held.send(ready(mode));
      await step();
      console.log(
        'CANCEL059',
        mode,
        sheet,
        JSON.stringify({
          dialog: !!screen.queryByRole('dialog'),
          printed: document.body.textContent?.includes('event was cancelled'),
        })
      );
      expect(document.body.textContent).toMatch(/event was cancelled/i);
      for (const id of ['calendar-google', 'calendar-ics', 'pass-show', 'guest-ticket-qr'])
        expect(screen.queryByTestId(id)).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  }
  it(mode + ' switching the clock back cannot defer an admission or restore the QR', async () => {
    const held = lateReply();
    const checked = {
      ...arrived,
      guest: { ...arrived.guest, gate: 'West gate', hasKeepsake: true, checkedInAt: iso(at + 5000) },
    };
    const api = setup(mode, [ready(mode), held.route, ready(mode, checked, at + 31_000)]);
    const pane = await mount(mode);
    await show(pane);
    vi.setSystemTime(Date.now() - oneDay);
    held.send(ready(mode, pass, at + 50));
    await step(31_000);
    await step();
    expect(requestsOf(api).length).toBeGreaterThanOrEqual(3);
    expect(visibleCode(pane)).toBe(false);
    fireEvent.click(pane.getByTestId('pass-entry'));
    expect(screen.getByRole('dialog')).toHaveTextContent('West gate');
    expect(screen.queryByTestId('pass-show')).toBeNull();
  });
}
it('two copies of the same pass both forget it, even after their old replies arrive', async () => {
  const channels = new Set<Fixture>();
  class Fixture {
    onmessage?: (e: { data: unknown }) => void;
    constructor(public name: string) {
      channels.add(this);
    }
    postMessage(data: unknown) {
      for (const other of channels) if (other !== this && this.name === other.name) other.onmessage?.({ data });
    }
    close() {
      channels.delete(this);
    }
  }
  vi.stubGlobal('BroadcastChannel', Fixture);
  const left = lateReply(),
    right = lateReply();
  const api = setup('wallet', [
    state([pass], at),
    left.route,
    state([pass], at),
    right.route,
    { body: { ...state([], at + 100).body, holder: null, active: null } },
  ]);
  const a = await mount('wallet'),
    b = await mount('wallet');
  await show(a);
  await show(b);
  expect(channels.size).toBe(2);
  fireEvent.click(a.getByRole('button', { name: 'Saved on device' }));
  fireEvent.click(a.getByRole('button', { name: 'Forget all passes on this device' }));
  await step();
  left.send(state([pass], at));
  right.send(state([pass], at));
  await step();
  expect([visibleCode(a), visibleCode(b)]).toEqual([false, false]);
  expect(a.queryByTestId('pass-show')).toBeNull();
  expect(b.queryByTestId('pass-show')).toBeNull();
  const actions = requestsOf(api).map((x) => (x.body as { action: string }).action);
  console.log('TABS059 forget', JSON.stringify({ actions, channels: channels.size }));
  expect(actions.filter((s) => s === 'forget')).toHaveLength(1);
  expect(guestStore.get('session')).toBeNull();
});
it('a delayed answer about a removed pass never opens the other guest sheet', async () => {
  const second = {
    ...pass,
    edition: 'acde0000-0000-4000-8000-000000000009',
    event: { ...event, name: 'Poetry night', id: 'other' },
  };
  const held = lateReply();
  setup('wallet', [state([pass, second], at), held.route, state([second], at + 50)]);
  const pane = await mount('wallet');
  fireEvent.click(pane.getByTestId('pass-details'));
  held.send(state([second], at + 50));
  await step();
  expect(pane.queryByRole('dialog')).toBeNull();
  expect(pane.queryByTestId('pass-show')).toBeNull();
  fireEvent.click(pane.getByRole('button', { name: 'Select Poetry night' }));
  expect(pane.getByTestId('pass-show')).toBeInTheDocument();
});

// Reading too often and removing the local device have different server routes for quota.
it.each(['forget', 'remember'] as const)(
  'an active %s button during a refused read does not silently lose the press',
  async (action) => {
    const person = { ...pass, remembered: action === 'forget' };
    const rows = state([person], at);
    const api = setup('wallet', [
      rows,
      { status: 429, headers: { 'Retry-After': '40' }, body: { error: 'rate_limited' } },
      rows,
      lateReply().route,
    ]);
    const pane = await mount('wallet');
    expect(pane.getByText(/Verification pending/i)).toBeInTheDocument();
    fireEvent.click(pane.getByRole('button', { name: person.remembered ? 'Saved on device' : 'Device settings' }));
    const control = pane.getByRole('button', {
      name: person.remembered ? 'Forget all passes on this device' : 'Remember this pass',
    }) as HTMLButtonElement;
    const enabled = !control.disabled;
    if (enabled) fireEvent.click(control);
    await step();
    const dismissed = !pane.queryByRole('dialog');
    await step(40_250);
    const actions = requestsOf(api).map((x) => (x.body as { action: string }).action);
    const shown = !!pane.queryByTestId('pass-show');
    const notice = pane.queryByRole('alert')?.textContent;
    console.log('RETRY059', action, JSON.stringify({ enabled, dismissed, actions, shown, notice }));
    expect(enabled && dismissed && !actions.includes(action) && !notice).toBe(false);
  }
);
