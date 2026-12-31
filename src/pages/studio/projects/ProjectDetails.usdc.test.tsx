/**
 * Funding from USDC on the pages: only a Studio QR event's own page offers it, and
 * what a conversion step learns about the event's money reaches the whole page. The card itself is
 * components/studio/usdcFunding.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import type { Funding } from '@/api/funding.api';
import { HOST, makeFunding, makePayout, makeProjectResponse, makeStandardProjectResponse, mockApi, requestsOf, SETTINGS_KEY } from '@/test/apiMocks';
import { fundingWithConversion, makeAttempt, makeUsdcPayment, SETTINGS_USDC_ON, USDC_ISSUER } from '@/test/conversionMocks';
import { renderRoute } from '@/test/renderRoute';
import { useBalances } from '@/hooks/useBalances';

const mocks = vi.hoisted(() => {
  const wallet = { connected: true, publicKey: '', walletType: 'dev', connect: vi.fn(), liveAddress: vi.fn(), signXdr: vi.fn() };
  wallet.liveAddress.mockImplementation(async () => wallet.publicKey);
  return { wallet };
});
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (state: typeof mocks.wallet) => unknown) => select(mocks.wallet), { getState: () => mocks.wallet, subscribe: () => () => {} }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));
vi.mock('@/lib/session', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/session')>()), storedSessionWallet: () => HOST }));
vi.mock('@/lib/wallet/rigWallet', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/wallet/rigWallet')>()), rigWalletInUse: () => true }));

import ProjectDetails from './ProjectDetails';

const C = '/api/qr/projects/proj_1/funding/conversions';
const BALANCES = 'GET /api/wallet/balances/' + HOST;
const open = (id: string) => renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/' + id });
const eventRoutes = (funding: Funding, status = 'DRAFT') => ({
  [SETTINGS_KEY]: { body: SETTINGS_USDC_ON },
  ['GET /accounts/' + HOST]: { body: {} },
  'GET /api/qr/projects/proj_1': { body: makeProjectResponse({ status, funding }) },
  'GET /api/qr/projects/proj_1/funding': { body: { funding } },
  'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
  [BALANCES]: { body: { ok: true, xlm: '100', balances: [{ code: 'XLM', issuer: null, balance: '100' }] } },
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  mocks.wallet.publicKey = HOST;
  mocks.wallet.signXdr.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('where funding from USDC is offered', () => {
  it("a Studio QR event's own page offers it beside XLM", async () => {
    mockApi(eventRoutes(fundingWithConversion()));
    open('proj_1');
    expect(await screen.findByTestId('funding-source-usdc')).toBeEnabled();
    expect(screen.getByTestId('funding-source-xlm')).toBeChecked();
  });

  it('a Standard project never does, whatever its funding answer carries', async () => {
    const funding = fundingWithConversion({}, makeFunding({ required: 9 }));
    mockApi({
      [SETTINGS_KEY]: { body: SETTINGS_USDC_ON },
      ['GET /accounts/' + HOST]: { body: {} },
      'GET /api/qr/projects/proj_std': { body: makeStandardProjectResponse({ funding }) },
      'GET /api/qr/projects/proj_std/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_std/payouts': { body: { payouts: [] } },
      'GET /api/qr/projects/proj_std/claim-passes': { body: { claimPasses: [] } },
    });
    open('proj_std');
    await screen.findByTestId('fund-with-wallet');
    expect(screen.queryByTestId('funding-source-usdc')).toBeNull();
    expect(screen.queryByTestId('usdc-panel')).toBeNull();
  });
});

// Only the project's own reads and the conversion routes say anything about a conversion. A deposit, a scan or a refund
// answers with the event's money alone, and the page shows that answer at once, before (or without) reading again.
describe('an unfinished conversion is not hidden by an answer that says nothing about conversions', () => {
  const later = () => new Date(Date.now() + 100_000).toISOString();
  it.each([
    ['a prepared conversion', () => makeAttempt('PREPARED', { validUntil: later() }), 'usdc-checking'],
    ['a converted attempt whose XLM is not in the event yet', () => makeAttempt('CONVERTED'), 'usdc-resume'],
  ])('%s stays on the card after Look for a missing payment, also when the page cannot read again', async (_what, attempt, shown) => {
    const funding = fundingWithConversion({ attempt: attempt() });
    let down = false;
    const unless = (body: unknown) => () => (down ? { status: 500, body: { error: 'internal_error' } } : { body });
    mockApi({
      ...eventRoutes(funding),
      'GET /api/qr/projects/proj_1': unless(makeProjectResponse({ status: 'DRAFT', funding })),
      'GET /api/qr/projects/proj_1/funding': unless({ funding }),
      'GET /api/outbox/projects/proj_1/payouts': unless({ payouts: [] }),
      'POST /api/qr/projects/proj_1/deposits/scan': () => {
        down = true;
        return { body: { funding: makeFunding(), recorded: 0, refused: 0, scanned: 0, complete: true } };
      },
    });
    open('proj_1');
    await screen.findByTestId(shown);
    await act(async () => void fireEvent.click(screen.getByTestId('deposit-scan')));
    await screen.findByText('No unrecorded payment for this event was found.');
    expect(screen.getByTestId(shown)).toBeInTheDocument();
    expect(screen.queryByTestId('fund-with-wallet'), 'the plain button does not come back beside it').toBeNull();
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });
});

it("what a conversion step learned about the event's money is shown on the whole page, not in the card alone", async () => {
  const funding = fundingWithConversion();
  const paid = fundingWithConversion({ eligible: false, reason: 'nothing_due' }, makeFunding({ funded: 6 }));
  mockApi({ ...eventRoutes(funding), ['POST ' + C + '/quote']: { status: 409, body: { error: 'nothing_due', message: 'server words', funding: paid, recorded: 0 } } });
  open('proj_1');
  fireEvent.click(await screen.findByTestId('funding-source-usdc'));
  await waitFor(() => expect(screen.getByTestId('usdc-get-quote')).toBeEnabled());
  expect(screen.getByTestId('studio-funded')).toHaveTextContent('0');
  await act(async () => void fireEvent.click(screen.getByTestId('usdc-get-quote')));
  await waitFor(() => expect(screen.getByTestId('studio-funded')).toHaveTextContent('6'));
  expect(screen.getByTestId('funding-status')).toHaveTextContent('Funded');
  expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
});

describe("the event's wallet, through a payment from USDC and a refund", () => {
  const holds = (xlm: string, usdc: string) => ({ body: { ok: true, xlm, balances: [{ code: 'XLM', issuer: null, balance: xlm }, { code: 'USDC', issuer: USDC_ISSUER, balance: usdc }] } });

  it('the card says what it holds after each step that was confirmed, reads it once for each, and keeps the record of the payment', async () => {
    const paid: Funding = { ...makeFunding({ funded: 6 }), usdcHistory: [makeUsdcPayment()] };
    const back = (status: 'queued' | 'confirmed') => [makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, amountAtomic: '60000000', status })];
    /** What the server answers now, step by step; the ledger is ahead of the page, as it is in life. */
    let now: { funding: Funding; payouts?: ReturnType<typeof back>; status?: string; wallet: ReturnType<typeof holds> } = { funding: fundingWithConversion(), wallet: holds('100', '250') };
    const api = mockApi({
      ...eventRoutes(fundingWithConversion()),
      'GET /api/qr/projects/proj_1': () => ({ body: makeProjectResponse({ status: now.status ?? 'DRAFT', funding: now.funding }) }),
      'GET /api/qr/projects/proj_1/funding': () => ({ body: { funding: now.funding } }),
      'GET /api/outbox/projects/proj_1/payouts': () => ({ body: { payouts: now.payouts ?? [] } }),
      [BALANCES]: () => now.wallet,
    });
    const reads = () => requestsOf(api).filter((r) => r.key === BALANCES).length;
    /** The page reads its money again: the server has moved on. */
    const next = async (step: typeof now) => {
      now = step;
      const before = requestsOf(api).length;
      const button = screen.getAllByRole('button', { name: 'Refresh' })[0];
      await waitFor(() => expect(button).toBeEnabled());
      await act(async () => void fireEvent.click(button));
      await waitFor(() => expect(requestsOf(api).length).toBeGreaterThan(before));
      await waitFor(() => expect(button).toBeEnabled());
    };
    open('proj_1');
    await waitFor(() => expect(screen.getByTestId('funding-wallet')).toHaveTextContent('holds 100 XLM and 250 USDC (simulated)'));
    await next(now);
    expect(reads(), 'nothing happened: nothing is asked').toBe(1);

    await next({ funding: fundingWithConversion({ attempt: makeAttempt('CONVERTED') }), wallet: holds('105.99999', '248.8') });
    await waitFor(() => expect(screen.getByTestId('funding-wallet')).toHaveTextContent('holds 105.99999 XLM and 248.8 USDC (simulated)'));
    expect(reads()).toBe(2);

    await next({ funding: { ...fundingWithConversion({ eligible: false, reason: 'nothing_due' }, paid), usdcHistory: paid.usdcHistory }, status: 'ACTIVE', wallet: holds('99.99998', '248.8') });
    await waitFor(() => expect(screen.getByTestId('funding-wallet')).toHaveTextContent('holds 99.99998 XLM and 248.8 USDC (simulated)'));
    expect(screen.getByTestId('usdc-history-item')).toHaveTextContent('Paid from USDC: you spent 1.2 USDC (simulated) for 6 XLM');
    expect(reads()).toBe(3);

    // Ended, and the refund on its way: nothing has come back yet. Then Stellar confirms it.
    const ended = { ...makeFunding({ funded: 6, refunded: 6 }), usdcHistory: paid.usdcHistory };
    await next({ funding: ended, payouts: back('queued'), status: 'ENDED', wallet: holds('99.99998', '248.8') });
    await waitFor(() => expect(screen.getByTestId('funding-status')).toHaveTextContent('Funding closed'));
    expect(reads()).toBe(3);
    await next({ funding: ended, payouts: back('confirmed'), status: 'ENDED', wallet: holds('105.99998', '248.8') });
    await waitFor(() => expect(screen.getByTestId('funding-wallet')).toHaveTextContent('holds 105.99998 XLM and 248.8 USDC (simulated)'));
    expect(reads()).toBe(4);
    expect(screen.getAllByTestId('usdc-history-item')).toHaveLength(1);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  // The number that whoever limits these requests (scripts/qa/page.mjs) has to allow for one visit.
  it('one visit with a conversion, a deposit and a refund asks eight times what the wallet holds: the header and the card as they open, then twice for each change', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      /** The header's own reading (UnifiedHeaderPill), which is on every page. */
      const Header = () => <output data-testid="header-xlm">{useBalances(HOST).xlm}</output>;
      const paid = { ...makeFunding({ funded: 6 }), usdcHistory: [makeUsdcPayment()] };
      let now: { funding: Funding; status?: string; payouts?: unknown[] } = { funding: fundingWithConversion() };
      const api = mockApi({
        ...eventRoutes(fundingWithConversion()),
        'GET /api/qr/projects/proj_1': () => ({ body: makeProjectResponse({ status: now.status ?? 'DRAFT', funding: now.funding }) }),
        'GET /api/qr/projects/proj_1/funding': () => ({ body: { funding: now.funding } }),
        'GET /api/outbox/projects/proj_1/payouts': () => ({ body: { payouts: now.payouts ?? [] } }),
      });
      const reads = () => requestsOf(api).filter((r) => r.key === BALANCES).length;
      const next = async (step: typeof now) => {
        now = step;
        const button = screen.getAllByRole('button', { name: 'Refresh' })[0];
        await waitFor(() => expect(button).toBeEnabled());
        await act(async () => void fireEvent.click(button));
        await act(() => vi.advanceTimersByTimeAsync(7_000));
        return reads();
      };
      renderRoute(<><Header /><ProjectDetails /></>, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
      await waitFor(() => expect(screen.getByTestId('funding-wallet')).toHaveTextContent('holds 100 XLM'));
      const counts = [reads()];
      counts.push(await next({ funding: fundingWithConversion({ attempt: makeAttempt('CONVERTED') }) }));
      counts.push(await next({ funding: paid, status: 'ACTIVE' }));
      const refund = makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, amountAtomic: '60000000', status: 'confirmed' });
      counts.push(await next({ funding: { ...makeFunding({ funded: 6, refunded: 6 }), usdcHistory: paid.usdcHistory }, payouts: [refund], status: 'ENDED' }));
      expect(counts).toEqual([2, 4, 6, 8]);
      await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
      expect(reads(), 'nothing by the clock').toBe(8);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  // Ended in another tab while the conversion was on its way: the server closes it at once, and no funding answer names it.
  it('a conversion that is closed as soon as it is confirmed: the wallet is read again, once, and the line no longer shows what it held before', async () => {
    const prepared = makeAttempt('PREPARED', { validUntil: new Date(Date.now() + 100_000).toISOString() });
    let landed = false;
    const api = mockApi({
      ...eventRoutes(fundingWithConversion({ attempt: prepared })),
      ['POST ' + C + '/att_1/confirm']: () => {
        landed = true;
        return { body: { attempt: { ...prepared, ...makeAttempt('CLOSED'), validUntil: prepared.validUntil }, funding: fundingWithConversion({ eligible: false, reason: 'project_closed' }), serverTime: new Date().toISOString() } };
      },
      [BALANCES]: () => (landed ? holds('105.99999', '248.8') : holds('100', '250')),
    });
    const reads = () => requestsOf(api).filter((r) => r.key === BALANCES).length;
    open('proj_1');
    await waitFor(() => expect(screen.getByTestId('funding-wallet')).toHaveTextContent('holds 100 XLM and 250 USDC (simulated)'));
    const before = reads();
    const check = await screen.findByTestId('usdc-check-again');
    await waitFor(() => expect(check).toBeEnabled());
    await act(async () => void fireEvent.click(check));
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent('The 6 XLM you converted arrived in your wallet and is yours.');
    await waitFor(() => expect(screen.getByTestId('funding-wallet')).toHaveTextContent('holds 105.99999 XLM and 248.8 USDC (simulated)'));
    expect(reads()).toBe(before + 1);
  });
});
