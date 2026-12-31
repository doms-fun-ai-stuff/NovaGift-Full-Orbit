import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen } from '@testing-library/react';
import { makeFunding, makeProjectResponse, mockApi } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import { formatDateTime } from '@/lib/formatTime';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const MINUTE = 60_000;
const at = (minutes: number) => new Date(Date.now() + minutes * MINUTE).toISOString();
/** `server`: what the server's clock says, when it is not the clock of this device. */
function open(
  status: string,
  { endsIn, graceMinutes = 0, server, money = { funded: 6, paid: 3 } }: { endsIn: number; graceMinutes?: number; server?: { status: string; endsAt?: string }; money?: Parameters<typeof makeFunding>[0] },
) {
  const funding = makeFunding(money);
  const response = makeProjectResponse({ status, funding });
  Object.assign(response.project.qrEvent, { startAt: at(-60), endAt: at(endsIn), graceMinutes });
  Object.assign(response, { windowStatus: server ? { message: '', endedByHost: false, ...server } : null });
  mockApi({
    'GET /api/qr/projects/proj_1': { body: response },
    'GET /api/qr/projects/proj_1/funding': { body: { funding } },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
    'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
  });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
  return response.project.qrEvent;
}
const noNewGuests = () => {
  expect(screen.getByTestId('invites-closed')).toHaveTextContent("The event's end time has passed, so no more tickets can be generated or emailed.");
  expect(screen.queryByTestId('invite-send')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Generate More' })).toBeNull();
  expect(screen.queryByText(/Event active/)).toBeNull();
};

describe('an event past its end time that the host has not ended (walk 1.3, 2.6)', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('takes no new guests and never says that it is active', async () => {
    open('ACTIVE', { endsIn: -1 });
    expect(await screen.findByTestId('event-window-state')).toHaveTextContent('Closed for new claims');
    noNewGuests();
    expect(screen.getByTestId('end-event')).toBeInTheDocument();
  });

  it("follows the server's clock when this device's is behind: one state on the whole page", async () => {
    open('ACTIVE', { endsIn: 20, server: { status: 'redemption-only', endsAt: at(5 * 24 * 60) } });
    const state = await screen.findByTestId('event-window-state');
    expect(state).toHaveAttribute('data-state', 'closed');
    expect(screen.getByTestId('end-event-effect')).toHaveTextContent('Claims already closed');
    expect(screen.getByTestId('studio-available').parentElement).toHaveTextContent('No new claims after the end');
    noNewGuests();
  });

  it('in its grace period: tickets already out can be claimed until it is over, and that is what it says', async () => {
    const event = open('ACTIVE', { endsIn: -1, graceMinutes: 5 });
    const state = await screen.findByTestId('event-window-state');
    expect(state).toHaveAttribute('data-state', 'grace');
    const graceEnd = formatDateTime(new Date(Date.parse(event.endAt) + 5 * MINUTE).toISOString());
    expect(state).toHaveTextContent(`The event's end time has passed. Tickets already out can still be claimed until ${graceEnd}.`);
    expect(screen.getByTestId('end-event-effect')).toHaveTextContent('End stops new claims now.');
    expect(screen.getByTestId('studio-available').parentElement).toHaveTextContent('Left for new claims');
    noNewGuests();
  });

  it('never activated: takes no new guests either', async () => {
    open('FUNDED', { endsIn: -1 });
    await screen.findByTestId('ticket-row').catch(() => screen.findAllByTestId('ticket-row'));
    noNewGuests();
  });

  // The server still accepts the activation, but every claim is refused then: the button would promise what nobody gets.
  describe('never activated: activating it is not offered any more', () => {
    const over = () => screen.findByTestId('activation-over');
    const words = (event: { endAt: string }) => `The event's end time (${formatDateTime(event.endAt)}) has passed, so nobody can claim`;
    const TAKE_BACK = '; take the money back with End event, then Take back.';

    it('says so instead, and how the money comes back', async () => {
      const event = open('FUNDED', { endsIn: -1, money: { funded: 6 } });
      expect(await over()).toHaveTextContent(words(event) + TAKE_BACK);
      expect(screen.queryByTestId('activate-project')).toBeNull();
      expect(screen.getByTestId('end-event')).toHaveTextContent('End event');
      // Nothing else on the page promises that activating it opens it.
      expect(screen.getByTestId('event-window-message')).toHaveTextContent('It was never activated, and its end time has passed.');
      expect(screen.queryByText(/once the event is activated/)).toBeNull();
      expect(screen.queryByText('Not open yet')).toBeNull();
    });

    // Review 6, S5: another payment could not buy a claim any more. What may already be on its way can still be found.
    it('no way to pay is offered either, and an earlier payment can still be looked for', async () => {
      open('DRAFT', { endsIn: -1, money: { funded: 3 } });
      await over();
      expect(screen.getByTestId('funding-closed')).toHaveTextContent("The event's end time has passed, so paying is no longer offered here.");
      expect(screen.getByTestId('funding-settled')).toHaveTextContent('Funded3 XLM');
      for (const id of ['fund-with-wallet', 'funding-amount-due', 'funding-destination', 'funding-memo', 'funding-source']) expect(screen.queryByTestId(id), id).toBeNull();
      expect(screen.getByTestId('deposit-scan')).toBeEnabled();
      expect(screen.getByTestId('deposit-hash-input')).toBeInTheDocument();
      expect(screen.getByTestId('end-event')).toBeInTheDocument();
    });

    it('part paid: the same', async () => {
      const event = open('DRAFT', { endsIn: -1, money: { funded: 3 } });
      expect(await over()).toHaveTextContent(words(event) + TAKE_BACK);
      expect(screen.queryByTestId('activate-project')).toBeNull();
    });

    it('never paid: nothing is said about money', async () => {
      const event = open('DRAFT', { endsIn: -1, money: { funded: 0 } });
      expect((await over()).textContent).toBe(`${words(event)}.`);
      expect(screen.queryByTestId('activate-project')).toBeNull();
    });

    it("follows the server's clock when this device's is behind", async () => {
      open('FUNDED', { endsIn: 20, server: { status: 'redemption-only', endsAt: at(5 * 24 * 60) }, money: { funded: 6 } });
      await over();
      expect(screen.queryByTestId('activate-project')).toBeNull();
    });

    it('in the grace period it is still offered, because tickets can be claimed until that is over; then it goes by itself', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      open('FUNDED', { endsIn: -1, graceMinutes: 3, money: { funded: 6 } });
      expect(await screen.findByTestId('activate-project')).toBeEnabled();
      expect(screen.queryByTestId('activation-over')).toBeNull();
      expect(screen.getByTestId('fund-with-wallet')).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(3 * MINUTE));
      expect(screen.queryByTestId('activate-project')).toBeNull();
      expect(screen.getByTestId('activation-over')).toBeInTheDocument();
      expect(screen.queryByTestId('fund-with-wallet')).toBeNull();
    });
  });

  it('a page that stays open over the end closes them by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open('ACTIVE', { endsIn: 1 });
    expect(await screen.findByTestId('invite-send')).toBeInTheDocument();
    expect(screen.getByText(/Event active: guests can claim until/)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(2 * MINUTE));
    noNewGuests();
  });
});
