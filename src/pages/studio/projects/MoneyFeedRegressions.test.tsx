import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, screen, within } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import { confirmedPayout, GUEST_A, HOST, makeFunding, makePayout, makeProjectResponse, makeStandardProjectResponse, mockApi } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

// The gift page's thank-you panel reads the connected wallet (none here), so the stand-in can be called as the store is.
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean; publicKey: string }) => unknown) => select({ connected: false, publicKey: '' }), {
    getState: () => ({}),
    subscribe: () => () => {},
  }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

/**
 * Round 6, R1b: regressions an independent review found in the money feed (review probes P1, P2, P3 and P7, made
 * permanent). Each passes on the 7fd0186 project page, which read the payouts list and the saved spots more often.
 */
const PROJECT = 'GET /api/qr/projects/proj_1';
const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const PAYOUTS = 'GET /api/outbox/projects/proj_1/payouts';
const SPOTS = 'GET /api/qr/projects/proj_1/claim-passes';
const spot = { id: 'pass_1', email: 'b@example.test', status: 'ISSUED', reservedAmount: '3', issuedAt: '2026-12-19T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z', redeemedAt: null, walletAddress: null };
const stats = (issued: number, redeemed: number) => ({ issued, redeemed, expired: 0, total: issued + redeemed, reservedAmount: 3 * issued });

/** A live QR event on a stand-in server whose answers the test changes as it goes. */
function qrServer(initial: { funding: ReturnType<typeof makeFunding>; stats: ReturnType<typeof stats>; spots: unknown[]; payouts: unknown[] }) {
  const s = { ...initial };
  const api = mockApi({
    [PROJECT]: () => ({ body: { ...makeProjectResponse({ status: 'ACTIVE', funding: s.funding }), claimPassStats: s.stats } }),
    [FUNDING]: () => ({ body: { funding: s.funding } }),
    [PAYOUTS]: () => ({ body: { payouts: s.payouts } }),
    [SPOTS]: () => ({ body: { claimPasses: s.spots } }),
  });
  return { s, api };
}
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
async function steps(totalMs: number) {
  for (let t = 0; t < totalMs; t += 500) await tick(500);
}
const open = () => renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
const payoutsSection = () => screen.getByText('PAYOUTS').closest('section') as HTMLElement;
const spotsSection = () => screen.getByText('SAVED SPOTS').closest('section') as HTMLElement;
const rowStatuses = () => within(payoutsSection()).queryAllByTestId('payout-row').map((r) => r.getAttribute('data-status'));

describe('Studio never presents an old payouts list or saved-spots list as current (round 6, R1b)', () => {
  afterEach(() => {
    cleanup();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('F1: a saved spot is redeemed and its payout fails: the failed payout appears with Try again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Funded 6; the saved spot holds 3. Redeeming it moves 3 from "held by a pass" to "committed": no total changes.
    const { s } = qrServer({ funding: makeFunding({ funded: 6, reserved: 3 }), stats: stats(1, 0), spots: [spot], payouts: [] });
    open();
    await screen.findByTestId('saved-spot-row');
    await tick(2_000);
    s.stats = stats(0, 1);
    s.spots = [{ ...spot, status: 'REDEEMED', redeemedAt: '2026-12-21T00:00:00Z', walletAddress: GUEST_A }];
    s.payouts = [makePayout({ id: 'job_p', kind: 'PASS', codeId: 'code_2', status: 'queued' })];
    await steps(12_000);
    s.payouts = [makePayout({ id: 'job_p', kind: 'PASS', codeId: 'code_2', status: 'failed' })];
    await steps(30_000);
    expect(rowStatuses(), 'the failed payout is listed').toEqual(['failed']);
    expect(within(payoutsSection()).getByTestId('payout-retry')).toBeInTheDocument();
    expect(within(spotsSection()).getByTestId('saved-spot-row')).toHaveTextContent('Claimed');
  });

  it('F1: an emailed Standard gift is claimed and its payout fails: the failed payout appears with Try again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const s = { payouts: [] as unknown[] };
    // Gifts sent: every recipient's gift is held (reserved 9); a claim moves one to "committed", no total changes.
    const funding = makeFunding({ required: 9, funded: 9, reserved: 9 });
    mockApi({
      [PROJECT]: () => ({ body: makeStandardProjectResponse({ status: 'ACTIVE', funding }) }),
      [FUNDING]: () => ({ body: { funding } }),
      [PAYOUTS]: () => ({ body: { payouts: s.payouts } }),
    });
    open();
    await screen.findByTestId('studio-reserved');
    await tick(2_000);
    s.payouts = [makePayout({ id: 'job_g', kind: 'GIFT', codeId: null, recipientId: 'rec_1', status: 'failed' })];
    await steps(30_000);
    expect(rowStatuses(), 'the failed gift payout is listed').toEqual(['failed']);
    expect(within(payoutsSection()).getByTestId('payout-retry')).toBeInTheDocument();
  });

  it('F2: a refund asked from another device on a live Standard project appears in the payouts list and the refund status', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const s = { funding: makeFunding({ required: 9, funded: 9, reserved: 3 }), payouts: [] as unknown[] };
    mockApi({
      [PROJECT]: () => ({ body: makeStandardProjectResponse({ status: 'ACTIVE', funding: s.funding }) }),
      [FUNDING]: () => ({ body: { funding: s.funding } }),
      [PAYOUTS]: () => ({ body: { payouts: s.payouts } }),
    });
    open();
    await screen.findByTestId('studio-refunded');
    await tick(2_000);
    const refund = (status: 'queued' | 'failed') => makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, amountAtomic: '60000000', status });
    s.funding = makeFunding({ required: 9, funded: 9, reserved: 3, refunded: 6 });
    s.payouts = [refund('queued')];
    await steps(30_000);
    s.payouts = [refund('failed')];
    await steps(30_000);
    expect(rowStatuses()).toEqual(['failed']);
    expect(screen.getByTestId('refund-status')).toHaveAttribute('data-status', 'failed');
    expect(screen.getByTestId('refund-retry')).toBeInTheDocument();
  });

  it('F3: a guest saves a spot and the project is read again elsewhere first (a quick tab switch): the spot is shown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { s } = qrServer({ funding: makeFunding({ funded: 6 }), stats: stats(0, 0), spots: [], payouts: [] });
    open();
    await screen.findByText('No one has saved a spot yet.');
    await steps(11_000); // past the first 10 s reading
    s.funding = makeFunding({ funded: 6, reserved: 3 });
    s.stats = stats(1, 0);
    s.spots = [spot];
    await tick(500);
    act(() => focusManager.setFocused(false));
    await tick(300);
    act(() => focusManager.setFocused(true)); // the page reads the project again on focus
    await steps(30_000);
    expect(within(spotsSection()).queryAllByTestId('saved-spot-row'), 'the new saved spot is listed').toHaveLength(1);
    expect(screen.getByTestId('studio-reserved')).toHaveTextContent('3 XLM');
  });

  it('F3: a saved-spots list that was not read again keeps its own time, and says when it was checked for changes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    qrServer({ funding: makeFunding({ funded: 6, reserved: 3 }), stats: stats(1, 0), spots: [spot], payouts: [] });
    open();
    await screen.findByTestId('saved-spot-row');
    await tick(1_000);
    const readAt = Number(within(spotsSection()).getByTestId('money-as-of').getAttribute('data-at'));
    await steps(30_000);
    const asOf = within(spotsSection()).getByTestId('money-as-of');
    expect(Number(asOf.getAttribute('data-at')), 'the list keeps the time of its own reading').toBe(readAt);
    expect(asOf).toHaveTextContent(/checked for changes at/);
    expect(within(spotsSection()).queryByTestId('money-stale')).toBeNull();
  });
  it('F4: the device clock goes back one hour on a busy event: the figures keep following the server', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let paid = 0;
    const { s } = qrServer({ funding: makeFunding({ required: 300, funded: 300 }), stats: stats(0, 0), spots: [], payouts: [] });
    const set = () => {
      s.funding = makeFunding({ required: 300, funded: 300, paid });
      s.payouts = Array.from({ length: paid / 3 }, (_, i) => confirmedPayout({ id: `job_${i}`, codeId: `code_${i}` }));
    };
    open();
    await screen.findByTestId('funding-status');
    for (let i = 0; i < 4; i++) {
      paid += 3;
      set();
      await steps(5_000);
    }
    vi.setSystemTime(Date.now() - 3_600_000);
    for (let i = 0; i < 12; i++) {
      paid += 3;
      set();
      await steps(5_000);
    }
    await steps(11_000);
    expect(screen.getByTestId('studio-paid')).toHaveTextContent(`${paid} XLM`);
    expect(screen.queryAllByTestId('money-stale')).toHaveLength(0);
  });
  it('F4: the device clock goes back while readings have stopped answering: the figures are still marked out of date', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { api } = qrServer({ funding: makeFunding({ funded: 6 }), stats: stats(0, 0), spots: [], payouts: [] });
    open();
    await screen.findByTestId('funding-status');
    await tick(1_000);
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => (String(input).includes('/api/') ? new Promise<Response>(() => {}) : api(input, init))));
    vi.setSystemTime(Date.now() - 3_600_000);
    await steps(40_000);
    const stale = within(payoutsSection()).queryByTestId('money-stale');
    expect(stale, 'figures 40 s old are marked, whatever the device clock says').not.toBeNull();
    expect(stale).toHaveTextContent(/may be out of date/);
  });
});
