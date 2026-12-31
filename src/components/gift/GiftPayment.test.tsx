/**
 * Round 3, defect 2: after a reload, the payment step must never ask the wallet to pay again by itself.
 * The reviewer's table: the gift is resumed while its payment is pending; two checks fail; a check past the
 * payment's time limit fails; only Pay again asks the wallet, exactly once. And an unresolved payment
 * survives a reload: storage keeps it, nothing pays by itself.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactElement, type ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { HOST, makeFunding, mockApi as mockAllApis, requestsOf, TX_HASH } from '@/test/apiMocks';
import { PREPARE, prepared, refused, walletSigns } from '@/test/preparedDeposit';
import type { Funding } from '@/api/funding.api';
import { GiftPayment } from './GiftPayment';

const mocks = vi.hoisted(() => {
  const wallet = { connected: true, publicKey: '', connect: vi.fn(), liveAddress: vi.fn() };
  wallet.liveAddress.mockImplementation(async () => wallet.publicKey);
  return { sendPreparedXlm: vi.fn(), wallet };
});
vi.mock('@/services/xlm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/xlm')>()),
  sendPreparedXlm: mocks.sendPreparedXlm,
}));
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => mocks.wallet } }));

import { forgetPaymentLocksForTest } from '@/components/studio/paymentLock';
import { readPendingDeposit, storePendingDeposit } from '@/components/studio/pendingDeposit';
import { useEventDeposit } from '@/components/studio/useEventDeposit';

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const render = (ui: ReactElement) => rtlRender(ui, { wrapper });
const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
const SCAN = 'POST /api/qr/projects/proj_1/deposits/scan';
const KEY = 'novagift.pendingDeposit.proj_1';
const NEW_HASH = 'e'.repeat(64);
const notFound = { status: 404, body: { error: 'deposit_not_found' } };
const recorded = { body: { deposit: makeFunding({ funded: 6 }).deposits[0], funding: makeFunding({ funded: 6 }), alreadyRecorded: false } };
/** The old payment is never found; the server prepares a new one (NEW_HASH), which is recorded at once. */
const routes = () =>
  mockAllApis({
    ['GET /accounts/' + HOST]: { body: {} },
    'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding() } }, // read again before any wallet request (review round 5)
    [PREPARE]: prepared(NEW_HASH), // the server settles the earlier attempt and reserves a new payment (deposit reservation)
    [DEPOSITS]: (body) => ((body as { txHash?: string } | undefined)?.txHash === NEW_HASH ? recorded : notFound),
    [SCAN]: { body: { recorded: 0, funding: makeFunding() } },
  });
/** The wallet signs the payment the server prepared (NEW_HASH) when asked. */
function walletPays() {
  mocks.sendPreparedXlm.mockImplementation(walletSigns());
}

describe('the gift payment step after a reload (round 3, defect 2)', () => {
  beforeEach(() => {
    forgetPaymentLocksForTest();
    mocks.sendPreparedXlm.mockReset();
    mocks.wallet.publicKey = HOST;
    localStorage.clear();
    storePendingDeposit('proj_1', null);
    walletPays();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('the reviewer\'s table: resumed 0, two failed checks 0, a failed check past the deadline 0 with the notice, Pay again exactly 1', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes();
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() + 60_000 });
    const used = vi.fn();
    const onPaid = vi.fn();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    // Resumed with the payment pending: the sender's Continue armed the auto-start, which is used up, not fired.
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onAutoStartUsed={used} onPaid={onPaid} />);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(used).toHaveBeenCalledTimes(1);
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(0);
    expect(screen.queryByTestId('gift-pay')).toBeNull();

    // Two checks that do not find it, before its time limit.
    const check = screen.getByTestId('gift-pay-check');
    for (let i = 0; i < 2; i++) {
      await user.click(check);
      await waitFor(() => expect(screen.getByTestId('gift-pay-check')).toBeEnabled());
    }
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(0);
    expect(screen.queryByTestId('gift-pay-unresolved')).toBeNull();

    // Past its time limit: a check that does not find it leaves it unresolved, still recorded, still unpaid.
    await act(() => vi.advanceTimersByTimeAsync(80_000));
    await user.click(screen.getByTestId('gift-pay-check'));
    expect(await screen.findByTestId('gift-pay-unresolved')).toHaveTextContent(
      "This payment was not found on Stellar, and it may still arrive. Check your wallet's history first.",
    );
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(0);
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: TX_HASH, unresolved: true });
    expect(screen.queryByTestId('gift-pay')).toBeNull();
    expect(screen.getByText(/Use it only if your wallet shows that the first payment did not leave your account/)).toBeInTheDocument();

    // Only Pay again asks the wallet, once.
    await user.click(screen.getByTestId('gift-pay-again'));
    await waitFor(() => expect(onPaid).toHaveBeenCalled());
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
  });

  it('deposit reservation: the step names each stage of one payment, the asking after the wallet approved included', async () => {
    const api = routes();
    const answer = api.getMockImplementation()!;
    const steps: Array<() => void> = [];
    api.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/deposits/prepare')) await new Promise<void>((resolve) => steps.push(resolve)); // each asking waits for the test
      return answer(input, init);
    });
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={onPaid} />);
    await userEvent.click(screen.getByTestId('gift-pay'));
    await waitFor(() => expect(screen.getByTestId('gift-pay-status')).toHaveTextContent('Checking Stellar for an earlier payment for this gift…'));
    expect(mocks.sendPreparedXlm, 'the wallet waits for the server').not.toHaveBeenCalled();
    await act(async () => steps[0]());
    await waitFor(() => expect(screen.getByTestId('gift-pay-status')).toHaveTextContent('Checking your payment with NovaGift before it is sent…'));
    expect(screen.getByTestId('gift-pay-pending'), 'the approved payment is held from signing on').toHaveTextContent(NEW_HASH);
    expect(onPaid).not.toHaveBeenCalled();
    await act(async () => steps[1]());
    await waitFor(() => expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
  });

  it('deposit reservation: there is no control that pays without the check, whatever the server answers', async () => {
    const api = routes();
    const answer = api.getMockImplementation()!;
    const refusals = [
      { error: 'history_incomplete' },
      { error: 'history_unreachable' },
      { error: 'funding_in_progress', otherProjectId: 'proj_2' },
    ];
    api.mockImplementation(async (input, init) =>
      String(input).endsWith('/deposits/prepare')
        ? new Response(JSON.stringify(refusals.shift() ?? { error: 'history_incomplete' }), { status: 409, headers: { 'Content-Type': 'application/json' } })
        : answer(input, init),
    );
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={vi.fn()} />);
    const noWayAround = () => {
      expect(screen.queryByTestId('gift-pay-unchecked')).toBeNull();
      expect(screen.queryByText(/I have not paid yet/)).toBeNull();
    };
    await userEvent.click(screen.getByTestId('gift-pay'));
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(/NovaGift is still reading this wallet's earlier payments on Stellar, to be sure this gift is not paid twice/);
    expect(screen.getByTestId('gift-pay-recheck')).toHaveTextContent('Check again');
    noWayAround();
    await userEvent.click(screen.getByTestId('gift-pay'));
    await waitFor(() => expect(screen.getByTestId('gift-pay-error')).toHaveTextContent(/open this gift under Studio projects and paste that payment's transaction hash there/));
    expect(screen.queryByTestId('gift-pay-recheck'), 'asking again cannot help here').toBeNull();
    noWayAround();
    await userEvent.click(screen.getByTestId('gift-pay'));
    await waitFor(() => expect(screen.getByTestId('gift-pay-error')).toHaveTextContent('A payment from this wallet for another project is already in progress, so your wallet was not asked.'));
    noWayAround();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('too little XLM in the wallet: the amount can be changed; no other refusal offers it (walk round, 1.6)', async () => {
    const onChangeAmount = vi.fn();
    const step = <GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={vi.fn()} onChangeAmount={onChangeAmount} />;
    mockAllApis({
      'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding() } },
      [PREPARE]: [refused(503, 'network_fee_high'), refused(422, 'insufficient_xlm', { neededAtomic: '60000100' })],
    });
    render(step);
    await userEvent.click(screen.getByTestId('gift-pay'));
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent('unusually high fee');
    expect(screen.queryByTestId('gift-change-amount')).toBeNull();
    await userEvent.click(screen.getByTestId('gift-pay'));
    await waitFor(() => expect(screen.getByTestId('gift-pay-error')).toHaveTextContent('does not hold enough XLM for this payment, so your wallet was not asked. It needs 6.00001 XLM'));
    await userEvent.click(screen.getByTestId('gift-change-amount'));
    expect(onChangeAmount).toHaveBeenCalledTimes(1);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('mounting with an unresolved payment and the auto-start armed asks the wallet 0 times', async () => {
    routes();
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() - 60_000, unresolved: true });
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={vi.fn()} />);
    expect(screen.getByTestId('gift-pay-unresolved')).toBeInTheDocument();
    expect(screen.queryByTestId('gift-pay')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('the auto-start fires at most once per mount, and only when nothing is held', async () => {
    routes();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={vi.fn()} />);
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
  });

  it('an unresolved payment survives a reload: the stored record keeps it, and nothing pays by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes();
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() - 60_000 }); // already past its time limit
    const first = renderHook(() => useEventDeposit('proj_1', makeFunding(), HOST, vi.fn()), { wrapper });
    await act(() => vi.advanceTimersByTimeAsync(4_000)); // its first automatic check finds nothing
    expect(first.result.current.unresolved).toBe(true);
    first.unmount();
    // The reload: only storage carries over.
    expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toMatchObject({ hash: TX_HASH, unresolved: true });
    const again = renderHook(() => useEventDeposit('proj_1', makeFunding(), HOST, vi.fn()), { wrapper });
    expect(again.result.current.unresolved).toBe(true);
    await act(() => again.result.current.payWithWallet());
    expect(again.result.current.error).toMatch(/was not found on Stellar/);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: TX_HASH, unresolved: true });
  });

  it('review round 4, A3: Pay again tells the page, so the sent gift can say where an earlier payment is found', async () => {
    routes();
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() - 60_000, unresolved: true });
    const onPayAgain = vi.fn();
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={onPaid} onPayAgain={onPayAgain} />);
    await userEvent.click(screen.getByTestId('gift-pay-again'));
    expect(onPayAgain).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1)); // until then this payment is under way, also for the next test
  });

  it('review round 4, A2: the scan after Pay again runs even once the step is gone, and never reports a second payment to it', async () => {
    const one = makeFunding({ funded: 6 }).deposits[0];
    const NEW_FUNDING = { ...makeFunding({ funded: 6 }), deposits: [{ ...one, txHash: NEW_HASH }] };
    const OLD_FUNDING = { ...makeFunding({ funded: 12 }), deposits: [NEW_HASH, TX_HASH].map((txHash) => ({ ...one, txHash })) };
    const newRecorded = { body: { deposit: NEW_FUNDING.deposits[0], funding: NEW_FUNDING, alreadyRecorded: false } };
    const api = mockAllApis({
      ['GET /accounts/' + HOST]: { body: {} },
      'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding() } },
      [DEPOSITS]: (body) => ((body as { txHash?: string } | undefined)?.txHash === NEW_HASH ? newRecorded : notFound),
      // Rewritten for the deposit reservation: before the wallet is asked the server looks itself while it prepares
      // the new payment, so the only scan is the one by itself after the new payment; that scan is the one held here.
      [PREPARE]: prepared(NEW_HASH),
      [SCAN]: { body: { recorded: 1, funding: OLD_FUNDING } },
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const inner = globalThis.fetch;
    let scansSeen = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/deposits/scan') && ++scansSeen === 1) await held;
        return inner(input, init);
      }),
    );
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() - 60_000, unresolved: true });
    const onPaid = vi.fn();
    const { unmount } = render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={onPaid} />);
    try {
      await user.click(screen.getByTestId('gift-pay-again'));
      await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
      expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
      unmount(); // the gift is sent: the payment step is gone
      await waitFor(() => expect(scansSeen).toBe(1));
      expect(localStorage.getItem('novagift.supersededDeposits.proj_1'), 'the replaced payment is still listed while the scan is on its way').not.toBeNull();
      release();
      await waitFor(() => expect(localStorage.getItem('novagift.supersededDeposits.proj_1')).toBeNull());
      expect(requestsOf(api).filter((r) => r.key === SCAN)).toHaveLength(1);
      await act(() => vi.advanceTimersByTimeAsync(20));
      expect(onPaid).toHaveBeenCalledTimes(1);
    } finally {
      release();
      vi.useRealTimers();
    }
  });
});

// Review round 5, item 1: a tab left open must not pay a gift that was already paid another way.
describe('before any wallet request, what is still due is read again (review round 5, item 1)', () => {
  const FUNDING = 'GET /api/qr/projects/proj_1/funding';
  const withFresh = (fresh: { status?: number; body: unknown }) =>
    mockAllApis({
      ['GET /accounts/' + HOST]: { body: {} },
      [FUNDING]: fresh,
      [DEPOSITS]: (body) => ((body as { txHash?: string } | undefined)?.txHash === NEW_HASH ? recorded : notFound),
      // The server's look for an earlier payment while it prepares finds none: it reserves a payment of what the read says is due.
      [PREPARE]: prepared(NEW_HASH, (fresh.body as { funding?: Funding } | null)?.funding ?? makeFunding()),
    });
  beforeEach(() => {
    forgetPaymentLocksForTest();
    mocks.sendPreparedXlm.mockReset();
    mocks.wallet.publicKey = HOST;
    localStorage.clear();
    storePendingDeposit('proj_1', null);
    walletPays();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('Pay again on a gift already paid another way asks the wallet 0 times, says so, and lets the page move on', async () => {
    withFresh({ body: { funding: makeFunding({ funded: 6 }) } });
    // Another payment than the recorded one (TX_HASH): a held payment that the funding lists is settled at once.
    storePendingDeposit('proj_1', { hash: 'c'.repeat(64), validUntil: Date.now() - 60_000, unresolved: true });
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={onPaid} />);
    await userEvent.click(screen.getByTestId('gift-pay-again'));
    expect(await screen.findByText('This gift is already paid in full, so your wallet was not asked.')).toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: 'c'.repeat(64), unresolved: true }); // nothing was set aside
  });

  it('the auto-start asks the wallet 0 times for a gift already paid, and the plain pay neither', async () => {
    withFresh({ body: { funding: makeFunding({ funded: 6 }) } });
    const onPaid = vi.fn();
    const { unmount } = render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={onPaid} />);
    await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
    unmount();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={onPaid} />);
    await userEvent.click(screen.getByTestId('gift-pay'));
    await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(2));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('when what is due cannot be read, the wallet is not asked and the sender is told to try again', async () => {
    withFresh({ status: 502, body: { error: 'horizon_unavailable' } });
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={onPaid} />);
    await userEvent.click(screen.getByTestId('gift-pay'));
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(
      'NovaGift could not check what is still due, so your wallet was not asked. Please try again.',
    );
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(onPaid).not.toHaveBeenCalled();
  });

  it.each(['destination', 'memo', 'networkPassphrase'] as const)(
    'stops before the wallet when the funding %s changes at the same price',
    async field => {
      const changed = makeFunding();
      changed.deposit![field] = field === 'destination' ? HOST : field === 'memo' ? 'NG-NEWDEPOSIT' : 'another test network';
      const api = withFresh({ body: { funding: changed } });
      render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={vi.fn()} />);
      expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent('Payment instructions changed');
      expect(requestsOf(api).some(r => r.key === PREPARE)).toBe(false);
      expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    },
  );

  it('holds a changed memo returned during preparation before signing', async () => {
    const changed = makeFunding();
    changed.deposit!.memo = 'NG-NEWDEPOSIT';
    mockAllApis({
      ['GET /accounts/' + HOST]: { body: {} },
      [FUNDING]: { body: { funding: makeFunding() } },
      [PREPARE]: prepared(NEW_HASH, changed),
    });
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={vi.fn()} />);
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent('Payment instructions changed');
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('does not submit an approved payment if the final funding check changes the memo', async () => {
    const changed = makeFunding();
    changed.deposit!.memo = 'NG-NEWDEPOSIT';
    const submit = vi.fn();
    mocks.sendPreparedXlm.mockImplementation(walletSigns({ submit }));
    mockAllApis({
      ['GET /accounts/' + HOST]: { body: {} },
      [FUNDING]: { body: { funding: makeFunding() } },
      [PREPARE]: [prepared(NEW_HASH), prepared(NEW_HASH, changed)],
      [DEPOSITS]: recorded,
    });
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={vi.fn()} />);
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent('Payment instructions changed');
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it('after such a stop the page has the new instructions, and one more press asks for that payment', async () => {
    const user = userEvent.setup();
    const changed = makeFunding();
    changed.deposit!.memo = 'NG-NEWDEPOSIT';
    const submit = vi.fn();
    mocks.sendPreparedXlm.mockImplementation(walletSigns({ submit }));
    const api = mockAllApis({
      ['GET /accounts/' + HOST]: { body: {} },
      [FUNDING]: [{ body: { funding: makeFunding() } }, { body: { funding: changed } }],
      [PREPARE]: [prepared(NEW_HASH), prepared(NEW_HASH, changed)],
      [DEPOSITS]: recorded,
    });
    function Page() {
      const [funding, setFunding] = useState(makeFunding());
      return <GiftPayment projectId="proj_1" funding={funding} ownerWallet={HOST} autoStart onPaid={next => next && setFunding(next)} />;
    }
    render(<Page />);
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent('Payment instructions changed');
    expect(submit).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('gift-pay'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(2));
    expect(mocks.sendPreparedXlm.mock.calls[1][1]).toMatchObject({ memo: 'NG-NEWDEPOSIT' });
    expect(requestsOf(api).filter(r => r.key === FUNDING)).toHaveLength(2);
  });

  it('when the amount due changed, the page shows the new amount first and asks the wallet only on the next press, for that amount', async () => {
    const api = withFresh({ body: { funding: makeFunding({ funded: 4 }) } }); // 2 XLM due now; the page still shows 6
    const onPaid = vi.fn();
    const { rerender } = render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={onPaid} />);
    await userEvent.click(screen.getByTestId('gift-pay'));
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(
      'The amount due is now 2 XLM, not the amount this page showed, so your wallet was not asked. Check the amount and press again.',
    );
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled(); // the button said 6 XLM: the wallet is not asked for another amount
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ shortfallAtomic: makeFunding({ funded: 4 }).shortfallAtomic }));
    // The page now shows what the server has; the same press then pays exactly that.
    rerender(<GiftPayment projectId="proj_1" funding={makeFunding({ funded: 4 })} ownerWallet={HOST} autoStart={false} onPaid={onPaid} />);
    expect(screen.getByTestId('gift-pay')).toHaveTextContent('Approve 2 XLM in your wallet');
    await userEvent.click(screen.getByTestId('gift-pay'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    expect(mocks.sendPreparedXlm.mock.calls[0][1]).toMatchObject({ amount: '2' });
    expect(requestsOf(api).filter((r) => r.key === PREPARE)[0].body, 'the server was asked for that amount too').toEqual({ expectedDueAtomic: '20000000' });
  });
});
