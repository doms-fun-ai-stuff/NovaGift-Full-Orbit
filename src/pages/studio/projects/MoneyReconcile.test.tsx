import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, screen, within } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import type { PayoutStatus } from '@/api/funding.api';
import { confirmedPayout, HOST, makeFunding, makePayout, makeProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

/**
 * Round 6, R1c (hands-on finding H3): one reading is two requests (the project, with the funding, and the payouts
 * list). A payment confirmed between them made "Paid 39 XLM" sit beside 12 confirmed rows for 10 s. The counters and
 * the rows shown together must agree, or the page must say they are being reconciled.
 */
const PROJECT = 'GET /api/qr/projects/proj_1';
const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const PAYOUTS = 'GET /api/outbox/projects/proj_1/payouts';
const SPOTS = 'GET /api/qr/projects/proj_1/claim-passes';
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const confirmedRows = () => screen.queryAllByTestId('payout-row').filter((r) => r.getAttribute('data-status') === 'confirmed').length;
const paidShown = () => screen.getByTestId('studio-paid').textContent;
const counters = () => screen.getByTestId('studio-funded').closest('section') as HTMLElement;

/** A live event whose payouts list can lag the funding figures by one payment for the next `lagging` list reads. */
function event() {
  const s = { paid: 3, lagging: 0 };
  const rows = (paid: number) => Array.from({ length: paid / 3 }, (_, i) => confirmedPayout({ id: `job_${i}`, codeId: `code_${i}` }));
  const funding = () => makeFunding({ required: 30, funded: 30, paid: s.paid, reserved: 3 });
  mockApi({
    [PROJECT]: () => ({ body: makeProjectResponse({ status: 'ACTIVE', funding: funding() }) }),
    [FUNDING]: () => ({ body: { funding: funding() } }),
    [PAYOUTS]: () => {
      if (s.lagging > 0) {
        s.lagging -= 1;
        // The last payment is still "signed, being sent" in this answer: it confirmed just after the list was read.
        return { body: { payouts: [makePayout({ id: `job_${s.paid / 3 - 1}`, status: 'submitted', txHash: 'd'.repeat(64) }), ...rows(s.paid - 3)] } };
      }
      return { body: { payouts: rows(s.paid) } };
    },
    [SPOTS]: { body: { claimPasses: [] } },
  });
  return s;
}

describe('the Paid counter and the payout rows shown together always agree (round 6, R1c, H3)', () => {
  afterEach(() => {
    cleanup();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a payment confirmed between the two requests of a reading: both are read again before they are shown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const s = event();
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await screen.findByTestId('funding-status');
    await tick(1_000);
    s.paid = 6;
    s.lagging = 1;
    for (let t = 0; t < 11_000; t += 500) {
      await tick(500);
      expect({ paid: paidShown(), rows: confirmedRows() }, 'never Paid beside fewer confirmed rows').toEqual({ paid: `${confirmedRows() * 3} XLM`, rows: confirmedRows() });
    }
    expect(paidShown()).toBe('6 XLM');
    expect(within(counters()).queryByTestId('money-stale')).toBeNull();
  });

  it('if they still disagree after reading again, the page says the figures are being reconciled', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const s = event();
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await screen.findByTestId('funding-status');
    await tick(1_000);
    s.paid = 6;
    s.lagging = 2;
    await tick(11_000);
    const note = within(counters()).queryByTestId('money-stale');
    expect(note, 'the disagreement is said').not.toBeNull();
    expect(note).toHaveTextContent(/being reconciled/);
    await tick(11_000);
    expect(within(counters()).queryByTestId('money-stale')).toBeNull();
    expect({ paid: paidShown(), rows: confirmedRows() }).toEqual({ paid: '6 XLM', rows: 2 });
  });
});

/**
 * The same for a refund. The server adds it to Refunds requested in the step that queues it, so a list read a moment
 * earlier does not have it. On an ended event those figures looked empty and final: the page stopped reading, and the
 * refund appeared only after a reload.
 */
describe('Refunds requested and the refunds in the list always agree, and nothing is final before they do', () => {
  /** An ended event with 3 XLM unspent. The next `lagging` list reads still come from before the refund was asked for. */
  function endedEvent() {
    const s = { refund: null as PayoutStatus | null, lagging: 0 };
    const row = (status: PayoutStatus) =>
      makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, status, ...(status === 'confirmed' ? { txHash: 'c'.repeat(64) } : {}) });
    const funding = () => makeFunding({ funded: 6, paid: 3, refunded: s.refund ? 3 : 0 });
    const api = mockApi({
      [PROJECT]: () => ({ body: makeProjectResponse({ status: 'ENDED', funding: funding() }) }),
      [FUNDING]: () => ({ body: { funding: funding() } }),
      [PAYOUTS]: () => {
        const behind = s.lagging > 0;
        if (behind) s.lagging -= 1;
        return { body: { payouts: [...(s.refund && !behind ? [row(s.refund)] : []), confirmedPayout()] } };
      },
      [SPOTS]: { body: { claimPasses: [] } },
    });
    return { s, reads: () => requestsOf(api).length };
  }
  const refundsShown = () => screen.getByTestId('studio-refunded').textContent;
  const refundRows = () => screen.queryAllByText(/Refund to you/).length;
  const saysFinal = () => screen.queryAllByTestId('money-as-of').some((line) => line.dataset.final === 'true');
  async function open() {
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await screen.findByTestId('funding-status');
    await tick(1_000);
  }

  afterEach(() => {
    cleanup();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a refund asked for between the two requests of a reading: both are read again before they are shown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { s } = endedEvent();
    await open();
    s.refund = 'queued'; // from another device
    s.lagging = 1;
    for (let t = 0; t < 31_000; t += 500) {
      await tick(500);
      expect(refundsShown(), 'never Refunds requested without its row').toBe(`${refundRows() * 3} XLM`);
      expect(saysFinal()).toBe(false);
    }
    expect(refundsShown()).toBe('3 XLM');
    expect(screen.getByTestId('refund-status')).toHaveAttribute('data-status', 'queued');
    expect(within(counters()).queryByTestId('money-stale')).toBeNull();
  });

  it('if the list is still behind after reading again, nothing is called final, and the refund and its end appear by themselves', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { s, reads } = endedEvent();
    await open();
    s.refund = 'queued';
    s.lagging = 2;
    for (let t = 0; t < 31_000 && refundsShown() === '0 XLM'; t += 500) await tick(500);
    expect({ refunds: refundsShown(), rows: refundRows() }).toEqual({ refunds: '3 XLM', rows: 0 });
    expect(saysFinal()).toBe(false);
    expect(within(counters()).getByTestId('money-stale')).toHaveTextContent(/being reconciled/);

    await tick(11_000);
    expect(screen.getByTestId('refund-status')).toHaveAttribute('data-status', 'queued');
    expect(within(counters()).queryByTestId('money-stale')).toBeNull();
    expect(saysFinal()).toBe(false);

    s.refund = 'confirmed';
    await tick(11_000);
    expect(screen.getByTestId('refund-status')).toHaveAttribute('data-status', 'confirmed');
    expect(saysFinal()).toBe(true);
    const settled = reads();
    await tick(60_000);
    expect(reads(), 'then the page stops reading').toBe(settled);
  });

  it('a page opened at that very moment is not final either', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { s } = endedEvent();
    s.refund = 'queued';
    s.lagging = 2;
    await open();
    expect(refundRows()).toBe(0);
    expect(saysFinal()).toBe(false);
    await tick(11_000);
    expect(refundRows()).toBe(1);
  });
});
