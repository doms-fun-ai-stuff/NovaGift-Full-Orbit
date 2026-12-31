import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { confirmedPayout, HOST, makeFunding, makePayout, makeProjectResponse, makeRecipientRow, makeStandardProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import type { Payout } from '@/api/funding.api';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

type Money = Parameters<typeof makeFunding>[0];
const open = (id: string, project: unknown, funding: unknown, payouts: Payout[]) => {
  mockApi({
    [`GET /api/qr/projects/${id}`]: { body: project },
    [`GET /api/qr/projects/${id}/funding`]: { body: { funding } },
    [`GET /api/outbox/projects/${id}/payouts`]: { body: { payouts } },
    [`GET /accounts/${HOST}`]: { body: {} },
  });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: `/studio/projects/${id}` });
};
const MINUTE = 60_000;
/** An event that began an hour ago and ends in an hour, unless the test says otherwise. */
const openEvent = (status: string, money: Money, payouts: Payout[] = [], { endsIn = 60, graceMinutes = 0, startsIn = -60 } = {}) => {
  const funding = makeFunding(money);
  const response = makeProjectResponse({ status, funding });
  const at = (minutes: number) => new Date(Date.now() + minutes * MINUTE).toISOString();
  Object.assign(response.project.qrEvent, { startAt: at(startsIn), endAt: at(endsIn), graceMinutes });
  open('proj_1', response, funding, payouts);
};
const openGifts = (statuses: string[], money: Money, payouts: Payout[] = []) => {
  const funding = makeFunding({ required: 9, ...money });
  open('proj_std', makeStandardProjectResponse({ status: 'ACTIVE', funding, recipients: statuses.map((status, i) => makeRecipientRow(i + 1, { status })) }), funding, payouts);
};
const available = async () => (await screen.findByTestId('studio-available')).parentElement!.textContent;
const closedTickets = () => screen.getByTestId('invites-closed');

describe('what the money under Available is, in words that hold in the state the project is in', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a running event: left for new claims', async () => {
    openEvent('ACTIVE', { funded: 6, paid: 3 });
    expect(await available()).toBe('Available3 XLMLeft for new claims');
  });

  it('an event past its end that the host has not ended: takes no claim, and ending it is the way to the money', async () => {
    openEvent('ACTIVE', { required: 9, funded: 9, paid: 3, reserved: 3 }, [], { endsIn: -1 });
    expect(await available()).toBe('Available3 XLMNo new claims after the end; end the event to take it back');
    expect(screen.getByTestId('studio-reserved')).toHaveTextContent('3 XLM');
    expect(screen.getByTestId('end-event')).toBeInTheDocument();
    expect(screen.queryByTestId('refund-unspent')).toBeNull();
    expect(closedTickets()).not.toHaveTextContent(/take back|Show me where/);
  });

  it('an event past its end with nothing left: does not send the host to take back nothing', async () => {
    openEvent('ACTIVE', { funded: 6, paid: 6 }, [], { endsIn: -1 });
    expect(await available()).toBe('Available0 XLMNo new claims after the end');
  });

  it('an event past its end that was funded and never activated: the same, for it can be ended as well', async () => {
    openEvent('FUNDED', { funded: 6 }, [], { endsIn: -1 });
    expect(await available()).toBe('Available6 XLMNo new claims after the end; end the event to take it back');
    expect(screen.getByTestId('end-event')).toBeInTheDocument();
  });

  it.each([
    ['in its grace period, when tickets are still claimed', { endsIn: -1, graceMinutes: 5 }],
    ['before it starts', { startsIn: 30 }],
  ])('an event %s: left for new claims', async (_when, times) => {
    openEvent('ACTIVE', { funded: 6, paid: 3 }, [], times);
    expect(await available()).toBe('Available3 XLMLeft for new claims');
  });

  it('a page that stays open over the end changes the words by itself, with no new read of the project', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openEvent('ACTIVE', { funded: 6, paid: 3 }, [], { endsIn: 1 });
    expect(await available()).toBe('Available3 XLMLeft for new claims');
    await act(() => vi.advanceTimersByTimeAsync(2 * MINUTE));
    expect(await available()).toBe('Available3 XLMNo new claims after the end; end the event to take it back');
  });

  it('an ended event: not for new claims, and the host can take it back, as the panel below offers', async () => {
    openEvent('ENDED', { funded: 6, paid: 3 });
    expect(await available()).toBe('Available3 XLMNo longer for new claims; you can take it back');
    expect(screen.getByTestId('refund-unspent')).toHaveTextContent('Take back 3 XLM');
    expect(closedTickets()).toHaveTextContent('You can take back 3 XLM now. Show me where');
  });

  it('after End event, the hint excludes the saved spot, includes excess and only brings the existing control into focus', async () => {
    const user = userEvent.setup();
    const money = { funded: 7, paid: 3, reserved: 3 };
    const funding = makeFunding(money);
    const event = makeProjectResponse({ status: 'ACTIVE', funding });
    event.claimPassStats = { issued: 1, redeemed: 0, expired: 0, total: 1, reservedAmount: 3 };
    const refund = 'POST /api/qr/projects/proj_1/refund';
    const payout = makePayout({ id: 'job_refund', kind: 'REFUND', codeId: null, destination: HOST, amountAtomic: '10000000' });
    const api = mockApi({
      'GET /api/qr/projects/proj_1': { body: event },
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [confirmedPayout()] } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
      'POST /api/qr/projects/proj_1/end': () => {
        event.project.status = 'ENDED';
        return { body: { project: event.project } };
      },
      // The refund answer arrives before the next reading of the payouts includes it.
      [refund]: { body: { payout, refundAtomic: payout.amountAtomic, funding: makeFunding({ ...money, refunded: 1 }) } },
    });
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await user.click(await screen.findByTestId('end-event'));
    await user.click(screen.getByTestId('end-event-confirm'));
    const takeBack = await screen.findByRole('button', { name: 'Take back 1 XLM' });
    expect(closedTickets()).toHaveTextContent('You can take back 1 XLM now. Show me where');
    takeBack.scrollIntoView = vi.fn();
    await user.click(within(closedTickets()).getByRole('button', { name: 'Show me where' }));
    expect(takeBack.scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    expect(takeBack).toHaveFocus();
    expect(screen.queryByTestId('refund-confirm')).toBeNull();
    expect(requestsOf(api).filter(r => r.key === refund)).toHaveLength(0);

    await user.click(takeBack);
    expect(screen.getByTestId('refund-confirm')).toHaveTextContent('Send 1 XLM back');
    expect(closedTickets()).not.toHaveTextContent(/take back|Show me where/);
    await user.click(screen.getByTestId('refund-confirm'));
    expect(await screen.findByTestId('refund-status')).toHaveAttribute('data-status', 'queued');
    expect(requestsOf(api).filter(r => r.key === refund)).toHaveLength(1);
    expect(screen.queryByTestId('refund-unspent')).toBeNull();
    expect(closedTickets()).not.toHaveTextContent(/take back|Show me where/);
  });

  it('after an answer that does not say whether the refund was made, the hint offers no amount', async () => {
    const user = userEvent.setup();
    const refund = 'POST /api/qr/projects/proj_1/refund';
    const funding = makeFunding({ funded: 6, paid: 3 });
    mockApi({
      'GET /api/qr/projects/proj_1': { body: makeProjectResponse({ status: 'ENDED', funding }) },
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [confirmedPayout()] } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
      [refund]: { status: 502, body: {} },
    });
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await user.click(await screen.findByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    expect(await screen.findByText(/We could not confirm whether the funds were taken back/)).toBeVisible();
    expect(closedTickets()).not.toHaveTextContent(/take back|Show me where/);
  });

  it('nothing can be taken back while a saved spot holds all that is left', async () => {
    openEvent('ENDED', { funded: 6, paid: 3, reserved: 3 }, [confirmedPayout()], { endsIn: -1 });
    expect(await available()).toBe('Available0 XLMNo longer for new claims');
    expect(screen.queryByTestId('refund-unspent')).toBeNull();
    expect(closedTickets()).not.toHaveTextContent(/take back|Show me where/);
  });

  it('an ended event with nothing left, or with a refund on its way: promises nothing the panel does not offer', async () => {
    openEvent('ENDED', { funded: 6, paid: 6 });
    expect(await available()).toBe('Available0 XLMNo longer for new claims');
    expect(screen.queryByTestId('refund-unspent')).toBeNull();
    expect(closedTickets()).not.toHaveTextContent(/take back|Show me where/);
    cleanup();
    openEvent('ENDED', { funded: 6 }, [makePayout({ id: 'job_refund', kind: 'REFUND' })]);
    await screen.findByTestId('refund-status');
    expect(await available()).toBe('Available6 XLMNo longer for new claims');
    expect(screen.queryByTestId('refund-unspent')).toBeNull();
    expect(closedTickets()).not.toHaveTextContent(/take back|Show me where/);
    cleanup();
    // The refund arrived and a held gift came back since: there is something to take back again.
    openEvent('ENDED', { funded: 6, refunded: 3 }, [confirmedPayout({ id: 'job_refund', kind: 'REFUND' })], { endsIn: -1 });
    await screen.findByTestId('refund-status');
    expect(await available()).toBe('Available3 XLMNo longer for new claims; you can take it back');
    expect(screen.getByTestId('refund-unspent')).toBeInTheDocument();
    expect(closedTickets()).toHaveTextContent('You can take back 3 XLM now. Show me where');
  });

  it('a gift project whose gifts are all sent: held for no gift, and to be taken back while the panel offers it', async () => {
    openGifts(['OPENED', 'ISSUED', 'EXPIRED'], { funded: 9, paid: 3, reserved: 3 });
    expect(await available()).toBe('Available3 XLMNot held for a gift; you can take it back');
    expect(screen.getByTestId('refund-unspent')).toHaveTextContent('Take back 3 XLM');
    cleanup();
    openGifts(['OPENED', 'OPENED', 'OPENED'], { funded: 9, paid: 9 });
    expect(await available()).toBe('Available0 XLMNot held for a gift');
  });

  it('a gift project with a gift that is not sent yet keeps its words', async () => {
    openGifts(['OPENED', 'DRAFT', 'DRAFT'], { funded: 9, paid: 3 });
    expect(await available()).toBe('Available6 XLMLeft for new claims');
  });
});
