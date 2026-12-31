/**
 * Account isolation, review round 3, findings 3 and 5, in the one place every wallet deposit passes through.
 *
 * 3. A deposit answer that arrives after another wallet took over the tab tells the page nothing (the page's cache
 *    is the new wallet's now), while the payment itself is still settled for its owner: recorded means recorded.
 * 5. The guard against a second payment outlives the panel. A continuation of an earlier press that wakes up after
 *    its panel is gone (another page, or the pages mounted afresh for a wallet change) never opens the wallet, and
 *    while one wallet request for a project is open no other panel can open a second one.
 *
 * The real wallet store and wallet scope are used; only the payment itself (sendPreparedXlm) and fetch are stand-ins.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { GUEST_A as OTHER, HOST, makeFunding, mockApi as mockAllApis, requestsOf, TX_HASH } from '@/test/apiMocks';
import { PREPARE, prepared, walletSigns } from '@/test/preparedDeposit';
import type { Funding } from '@/api/funding.api';
import { FundingPanel } from './FundingPanel';

const mocks = vi.hoisted(() => ({ sendPreparedXlm: vi.fn() }));
vi.mock('@/services/xlm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/xlm')>()),
  sendPreparedXlm: mocks.sendPreparedXlm,
}));

import { watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { readPendingDeposit, readSupersededDeposits, storePendingDeposit } from './pendingDeposit';
import { forgetPaymentLocksForTest } from './paymentLock';

const UNDER_WAY =
  'A payment for this project is already under way here: your wallet is being asked, or is about to be. Answer that request first; it will not be asked twice.';

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const render = (ui: ReactElement) => rtlRender(ui, { wrapper });
const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
const SCAN = 'POST /api/qr/projects/proj_1/deposits/scan';
const OLD = TX_HASH;
const NEW = 'e'.repeat(64);
const notFound = { status: 404, body: { error: 'deposit_not_found' } };
function withDeposits(...hashes: string[]): Funding {
  const base = makeFunding({ funded: 6 * hashes.length });
  const one = makeFunding({ funded: 6 }).deposits[0];
  return { ...base, deposits: hashes.map((txHash) => ({ ...one, txHash })) };
}
const recorded = (hash: string) => ({ body: { deposit: withDeposits(hash).deposits[0], funding: withDeposits(hash), alreadyRecorded: false } });
const nothingFound = { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } };

const IN_PROGRESS = /^A payment for this project is already in progress, so your wallet was not asked\./;
/**
 * mockApi, with answers that can be held on their way back: `hold(key)` holds the next request for that route.
 * Its prepare answers as the real server does: the reserved payment goes to the key that prepared it and to no
 * other; any other key is refused 409 funding_in_progress until that payment is recorded.
 */
function heldApi(routes: Parameters<typeof mockAllApis>[0]) {
  // The server prepares and reserves the payment NEW before the wallet is asked (it finds no earlier payment).
  const api = mockAllApis({ ['GET /accounts/' + HOST]: { body: {} }, [FUNDING]: { body: { funding: makeFunding() } }, [PREPARE]: prepared(NEW), [SCAN]: nothingFound, ...routes });
  const answer = api.getMockImplementation()!;
  const gates = new Map<string, Array<Promise<void>>>();
  let holder: string | null = null; // the Idempotency-Key the one reservation was made under
  api.mockImplementation(async (input, init) => {
    const key = `${init?.method ?? 'GET'} ${new URL(String(input), 'http://localhost').pathname}`;
    const gate = gates.get(key)?.shift();
    if (gate) await gate;
    if (key === PREPARE) {
      const asking = (init?.headers as Record<string, string> | undefined)?.['Idempotency-Key'] ?? '';
      if (holder !== null && holder !== asking) {
        const attempt = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(Date.now() + 100_000).toISOString() };
        return new Response(JSON.stringify({ error: 'funding_in_progress', message: 'A payment for this project is already in progress.', attempt }), { status: 409, headers: { 'Content-Type': 'application/json' } });
      }
      const response = await answer(input, init);
      if (response.status === 200) holder = asking;
      return response;
    }
    if (key === DEPOSITS) {
      const response = await answer(input, init);
      if (response.status === 200) holder = null; // recorded: the reservation is settled
      return response;
    }
    return answer(input, init);
  });
  const hold = (key: string) => {
    let release!: () => void;
    gates.set(key, [...(gates.get(key) ?? []), new Promise<void>((resolve) => (release = resolve))]);
    return release;
  };
  return { api, hold };
}
const count = (api: ReturnType<typeof mockAllApis>, key: string) => requestsOf(api).filter((r) => r.key === key).length;
const settle = (ms = 50) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** The wallet signs the payment the server prepared, and it lands. */
function walletPays() {
  mocks.sendPreparedXlm.mockImplementation(walletSigns());
}
const panel = (onRecorded = vi.fn(), funding = makeFunding()) => ({
  onRecorded,
  ...render(<FundingPanel projectId="proj_1" funding={funding} ownerWallet={HOST} onRecorded={onRecorded} />),
});

describe('deposits across a wallet change or a remount (review round 3, findings 3 and 5)', () => {
  let liveAddress: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    mocks.sendPreparedXlm.mockReset();
    forgetPaymentLocksForTest();
    walletPays();
    localStorage.clear();
    sessionStorage.clear();
    storePendingDeposit('proj_1', null);
    liveAddress = vi.fn(async () => HOST);
    useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter', connect: vi.fn(), liveAddress } as never);
    watchWalletScope();
  });
  afterEach(() => {
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
    vi.unstubAllGlobals();
  });

  it("finding 3: wallet A's deposit answer arrives after wallet B took over: the payment is settled for A, and B's page is told nothing", async () => {
    const { api, hold } = heldApi({ [DEPOSITS]: recorded(OLD) });
    storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() + 5 * 60_000 });
    const release = hold(DEPOSITS);
    const { onRecorded, unmount } = panel();
    await userEvent.click(screen.getByTestId('deposit-check-again'));
    await waitFor(() => expect(count(api, DEPOSITS)).toBe(1));

    // Another wallet takes over the tab: the pages are mounted afresh for it.
    act(() => useWalletStore.setState({ publicKey: OTHER }));
    unmount();

    release();
    await settle();
    expect(readPendingDeposit('proj_1'), 'recorded on the server: the payment is no longer held as unknown').toBeNull();
    expect(onRecorded, "A's funding is not handed to the new wallet's page").not.toHaveBeenCalled();
  });

  it('finding 3: the same answer with the wallet unchanged still updates the page', async () => {
    heldApi({ [DEPOSITS]: recorded(OLD) });
    storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() + 5 * 60_000 });
    const { onRecorded } = panel();
    await userEvent.click(screen.getByTestId('deposit-check-again'));
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ fundedAtomic: '60000000' })));
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('finding 3: after the wallet changed, a payment not yet recorded is kept for its owner and nothing more is asked with the new session', async () => {
    const { api, hold } = heldApi({ [DEPOSITS]: notFound });
    storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() + 5 * 60_000 });
    const release = hold(DEPOSITS);
    const { onRecorded, unmount } = panel();
    await userEvent.click(screen.getByTestId('deposit-check-again'));
    await waitFor(() => expect(count(api, DEPOSITS)).toBe(1));
    act(() => useWalletStore.setState({ publicKey: OTHER }));
    unmount();
    release();
    await settle();
    expect(readPendingDeposit('proj_1')?.hash, 'still held: its owner finds it again on return').toBe(OLD);
    expect(count(api, SCAN), 'no scan with the new wallet\'s session').toBe(0);
    expect(count(api, DEPOSITS)).toBe(1);
    expect(onRecorded).not.toHaveBeenCalled();
  });

  // Rewritten for review P1/P2. It used to assert that a new panel's Pay again went ahead while the earlier press
  // was still waiting; that is now forbidden: one press at a time per project and wallet, until the earlier one ends.
  it('finding 5: Pay again whose read of what is due is held: a new panel is refused meanwhile, the old press asks nothing when it wakes, and the next press pays once', async () => {
    const { hold } = heldApi({ [DEPOSITS]: (body) => ((body as { txHash?: string }).txHash === NEW ? recorded(NEW) : notFound) });
    storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() - 120_000, unresolved: true });
    const release = hold(FUNDING);
    const first = panel();
    await userEvent.click(screen.getByTestId('deposit-pay-again'));
    // The sender leaves the page and comes back (or the pages mount afresh): a new panel, the old press still waiting.
    first.unmount();
    panel();
    await userEvent.click(screen.getByTestId('deposit-pay-again'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(UNDER_WAY);
    expect(mocks.sendPreparedXlm, 'nothing is asked while the earlier press is outstanding').not.toHaveBeenCalled();

    release(); // the old read answers; its panel is gone, so it replaces nothing and asks nothing
    await settle();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: OLD, unresolved: true });
    expect(readSupersededDeposits('proj_1')).toEqual([]);

    // The earlier press has ended: the same button now works, and pays exactly once.
    await userEvent.click(screen.getByTestId('deposit-pay-again'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(readPendingDeposit('proj_1')).toBeNull());
    expect(mocks.sendPreparedXlm, 'one wallet request in all').toHaveBeenCalledTimes(1);
    expect(readSupersededDeposits('proj_1').map((s) => s.hash)).toEqual([OLD]);
  });

  // Rewritten for review P1/P2, for the same reason as the test above.
  it('finding 5: Fund with wallet held while reading the wallet: a new panel is refused meanwhile, the old press asks nothing when it wakes, and the next press pays once', async () => {
    heldApi({ [DEPOSITS]: recorded(NEW) });
    let wake!: (address: string) => void;
    liveAddress.mockImplementationOnce(() => new Promise<string>((resolve) => (wake = resolve)));
    const first = panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(liveAddress).toHaveBeenCalledTimes(1));
    first.unmount();

    const second = panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(UNDER_WAY);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();

    wake(HOST); // the old press goes on: its panel is gone, so no wallet opens
    await settle();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(first.onRecorded).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(second.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ fundedAtomic: '60000000' })));
    expect(mocks.sendPreparedXlm, 'one wallet request in all').toHaveBeenCalledTimes(1);
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('finding 5: while the wallet is asked for one payment, a new panel for the same project cannot open a second request', async () => {
    heldApi({ [DEPOSITS]: recorded(NEW) });
    let approve!: () => void;
    mocks.sendPreparedXlm.mockImplementationOnce(walletSigns({ wallet: () => new Promise<void>((resolve) => (approve = resolve)) }));
    const first = panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1)); // the wallet window is open
    first.unmount();

    panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(UNDER_WAY);
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);

    // The open request is approved: it is recorded as usual, and the new panel shows it.
    await act(async () => approve());
    await waitFor(() => expect(readPendingDeposit('proj_1')).toBeNull());
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
  });

  it('finding 5: a wallet request that ends (declined) frees the project: a new panel can ask the wallet again', async () => {
    const { api } = heldApi({ [DEPOSITS]: recorded(NEW) });
    mocks.sendPreparedXlm.mockImplementationOnce(async () => {
      throw new Error('User declined access');
    });
    const first = panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toBeEnabled());
    first.unmount();
    // A new panel in this tab asks with the key the tab kept for this project and wallet, so the server hands it the
    // payment it reserved for the first panel, and this one may ask the wallet at once. (The server refuses every other
    // key while that reservation stands: with a key of its own this panel would be told "in progress" for two minutes.)
    const second = panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(second.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ fundedAtomic: '60000000' })));
    expect(screen.queryByText(IN_PROGRESS)).not.toBeInTheDocument();
    expect(readPendingDeposit('proj_1')).toBeNull();
    const keys = api.mock.calls.filter(([input, init]) => init?.method === 'POST' && String(input).endsWith('/deposits/prepare')).map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
    expect(new Set(keys).size, 'both panels asked with the same key').toBe(1);
    expect(mocks.sendPreparedXlm.mock.calls[1][0], 'and were handed the same reserved payment').toEqual(mocks.sendPreparedXlm.mock.calls[0][0]);
  });

  // Review S1, the edges of keeping the key: it belongs to one wallet in this tab and goes with that wallet's pages.
  it("review S1: after the wallet declined and another wallet took over the tab, the first wallet's key is gone from the tab", async () => {
    heldApi({ [DEPOSITS]: recorded(NEW) });
    mocks.sendPreparedXlm.mockImplementationOnce(async () => {
      throw new Error('User declined access');
    });
    const first = panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toBeEnabled());
    const name = 'novagift.reservationKey.proj_1.' + HOST;
    expect(sessionStorage.getItem(name), 'kept while this wallet stays').toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    act(() => useWalletStore.setState({ publicKey: OTHER })); // the pages are mounted afresh for the other wallet
    first.unmount();
    expect(Object.keys(sessionStorage).filter((kept) => kept.startsWith('novagift.reservationKey.'))).toEqual([]);
  });

  it('review S1: signing out removes it too; signed in again, the same wallet asks with a new key and is told that a payment is in progress', async () => {
    const { api } = heldApi({ [DEPOSITS]: recorded(NEW) });
    mocks.sendPreparedXlm.mockImplementationOnce(async () => {
      throw new Error('User declined access');
    });
    const first = panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toBeEnabled());
    act(() => useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined }));
    first.unmount();
    expect(Object.keys(sessionStorage).filter((kept) => kept.startsWith('novagift.reservationKey.'))).toEqual([]);
    act(() => useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter' } as never));
    panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(IN_PROGRESS);
    expect(mocks.sendPreparedXlm, 'the wallet was not asked a second time').toHaveBeenCalledTimes(1);
    const keys = api.mock.calls.filter(([input, init]) => init?.method === 'POST' && String(input).endsWith('/deposits/prepare')).map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
    expect(new Set(keys).size, 'a new key after the sign-out').toBe(2);
  });
  it('finding 5: when reading the wallet took long, what is due is read again before the wallet is asked, and a project paid meanwhile is not paid twice', async () => {
    // First read: 6 XLM due. While the wallet was being read (a wallet list left open), another tab paid and it was recorded.
    const { api } = heldApi({ [FUNDING]: [{ body: { funding: makeFunding() } }, { body: { funding: makeFunding({ funded: 6 }) } }] });
    const realNow = Date.now.bind(Date);
    let waited = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + waited);
    liveAddress.mockImplementationOnce(async () => {
      waited = 6_000;
      return HOST;
    });
    try {
      const { onRecorded } = panel();
      await userEvent.click(screen.getByTestId('fund-with-wallet'));
      await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ fundedAtomic: '60000000' })));
      expect(count(api, FUNDING)).toBe(2);
      expect(count(api, PREPARE), 'nothing is prepared for a project that is paid').toBe(0);
      expect(mocks.sendPreparedXlm, 'the wallet is not asked').not.toHaveBeenCalled();
      expect(await screen.findByText('This project is already funded in full, so your wallet was not asked.')).toBeInTheDocument();
    } finally {
      clock.mockRestore();
    }
  });

  it('finding 5: a quick read of the wallet asks it at once, with no extra read of what is due', async () => {
    const { api } = heldApi({ [DEPOSITS]: recorded(NEW) });
    const { onRecorded } = panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ fundedAtomic: '60000000' })));
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(count(api, FUNDING)).toBe(1);
  });
});
