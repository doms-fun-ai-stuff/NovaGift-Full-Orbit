import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager } from '@tanstack/react-query';
import { confirmedPayout, HOST, makeFunding, makePayout, makeProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

/**
 * Round 6, R1c (hands-on finding H1): a second device of the same host must never go on offering "Take back" or
 * showing Available, Refunds requested or the event's state from an old reading. The page keeps reading, slowly,
 * while anything it shows can still change elsewhere, reads again at once after a refusal that contradicts it, and
 * says the figures are final once nothing can change.
 */
const PROJECT = 'GET /api/qr/projects/proj_1';
const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const PAYOUTS = 'GET /api/outbox/projects/proj_1/payouts';
const SPOTS = 'GET /api/qr/projects/proj_1/claim-passes';
const REFUND = 'POST /api/qr/projects/proj_1/refund';
const MONEY = [PROJECT, FUNDING, PAYOUTS, SPOTS];

function server(initial: { status: string; funding: ReturnType<typeof makeFunding>; payouts: unknown[] }) {
  const s = { ...initial, refund: { status: 400, body: { error: 'nothing_to_refund', message: 'Nothing to refund' } } as { status?: number; body: unknown } };
  const api = mockApi({
    [PROJECT]: () => ({ body: makeProjectResponse({ status: s.status, funding: s.funding }) }),
    [FUNDING]: () => ({ body: { funding: s.funding } }),
    [PAYOUTS]: () => ({ body: { payouts: s.payouts } }),
    [SPOTS]: () => ({ body: { claimPasses: [] } }),
    [REFUND]: () => s.refund,
    'POST /api/qr/projects/proj_1/end': () => ({ status: 400, body: { error: 'project_not_active', message: 'Project is not active' } }),
  });
  const reads = () => requestsOf(api).filter((r) => MONEY.includes(r.key)).length;
  return { s, reads };
}
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
async function steps(totalMs: number) {
  for (let t = 0; t < totalMs; t += 500) await tick(500);
}
async function open() {
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
  await screen.findByTestId('funding-status');
  await tick(1_000);
}
const refund = (status: 'queued' | 'confirmed') => makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, amountAtomic: '30000000', status, ...(status === 'confirmed' ? { txHash: 'c'.repeat(64) } : {}) });

describe('a second device never shows old money as current after the event ends (round 6, R1c, H1)', () => {
  afterEach(() => {
    cleanup();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('another device takes the money back after End: this page shows it, without its Take back button', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { s } = server({ status: 'ENDED', funding: makeFunding({ funded: 6, paid: 3 }), payouts: [confirmedPayout()] });
    await open();
    expect(screen.getByTestId('refund-unspent')).toHaveTextContent('Take back 3 XLM');
    // Device 1 takes back the 3 XLM left; its refund is queued, then confirmed.
    s.funding = makeFunding({ funded: 6, paid: 3, refunded: 3 });
    s.payouts = [refund('queued'), confirmedPayout()];
    await steps(35_000);
    expect(screen.queryByTestId('refund-unspent'), 'no Take back for money already asked back').toBeNull();
    expect(screen.getByTestId('studio-refunded')).toHaveTextContent('3 XLM');
    expect(screen.getByTestId('studio-available')).toHaveTextContent('0 XLM');
    expect(screen.getByTestId('refund-status')).toBeInTheDocument();
    s.payouts = [refund('confirmed'), confirmedPayout()];
    await steps(15_000);
    expect(screen.getByTestId('refund-status')).toHaveAttribute('data-status', 'confirmed');
  });

  it('the event is ended from another device while funds are still available: this page shows it ended within 10 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { s } = server({ status: 'ACTIVE', funding: makeFunding({ funded: 6, paid: 3 }), payouts: [confirmedPayout()] });
    await open();
    expect(screen.getByTestId('event-window-badge')).toHaveAttribute('data-state', 'open');
    s.status = 'ENDED';
    await steps(11_000);
    expect(screen.getByTestId('event-window-badge')).not.toHaveAttribute('data-state', 'open');
    expect(screen.getByTestId('refund-unspent')).toHaveTextContent('Take back 3 XLM');
  });

  it('Take back refused because the money was already taken back elsewhere: the page reads again at once and shows why', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { s, reads } = server({ status: 'ENDED', funding: makeFunding({ funded: 6, paid: 3 }), payouts: [confirmedPayout()] });
    await open();
    s.funding = makeFunding({ funded: 6, paid: 3, refunded: 3 });
    s.payouts = [refund('queued'), confirmedPayout()];
    const before = reads();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    await tick(1_000);
    expect(reads(), 'read again at once').toBeGreaterThan(before);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('refund-unspent')).toBeNull();
    expect(screen.getByTestId('studio-refunded')).toHaveTextContent('3 XLM');
  });

  it('End refused because the event was already ended elsewhere: the page reads again at once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { s, reads } = server({ status: 'ACTIVE', funding: makeFunding({ funded: 6, paid: 3 }), payouts: [confirmedPayout()] });
    await open();
    s.status = 'ENDED';
    const before = reads();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByTestId('end-event'));
    await user.click(screen.getByTestId('end-event-confirm'));
    await tick(1_000);
    expect(reads(), 'read again at once').toBeGreaterThan(before);
    expect(screen.getByTestId('event-window-badge')).not.toHaveAttribute('data-state', 'open');
  });

  it('when nothing can change any more, the figures say they are final, and the page stops reading', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { reads } = server({ status: 'ENDED', funding: makeFunding({ funded: 6, paid: 3, refunded: 3 }), payouts: [refund('confirmed'), confirmedPayout()] });
    await open();
    const before = reads();
    await steps(90_000);
    expect(reads()).toBe(before);
    expect(within(screen.getByTestId('studio-funded').closest('section') as HTMLElement).getByTestId('money-as-of')).toHaveTextContent(/^Final figures as of/);
    expect(screen.queryAllByTestId('money-stale')).toHaveLength(0);
  });

  it('an active event with nothing left to move is still read, every 30 s, since it can be ended or refunded elsewhere', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { reads } = server({ status: 'ACTIVE', funding: makeFunding({ funded: 6, paid: 6 }), payouts: [confirmedPayout(), confirmedPayout({ id: 'job_2' })] });
    await open();
    const before = reads();
    await steps(25_000);
    expect(reads(), 'not at the 10 s pace').toBe(before);
    await steps(10_000);
    expect(reads(), 'but read again within 35 s').toBeGreaterThan(before);
    expect(screen.queryAllByTestId('money-stale')).toHaveLength(0);
  });
});
