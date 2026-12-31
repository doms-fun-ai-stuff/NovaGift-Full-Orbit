/**
 * Bug fix for the second funds review, finding 1: a host payment that reached
 * Stellar but was not recorded by NovaGift must never be requested again.
 * Paths: (a) the record call fails after a successful submit, (b) a reload while
 * confirming, (c) a reload then Start over / Delete draft, (d) a second tab,
 * (e) the funding refresh after paying fails.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { HOST, makeFunding, mockApi as mockAllApis, requestsOf, TX_HASH } from '@/test/apiMocks';
import { PREPARE, prepared, walletSigns } from '@/test/preparedDeposit';
import { FundingPanel } from './FundingPanel';
import { GiftPayment } from '@/components/gift/GiftPayment';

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

import { readPendingDeposit, storePendingDeposit } from './pendingDeposit';

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const render = (ui: ReactElement) => rtlRender(ui, { wrapper });
const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
const SCAN = 'POST /api/qr/projects/proj_1/deposits/scan';
const KEY = 'novagift.pendingDeposit.proj_1';
const recorded = (funded = 6) => ({
  body: { deposit: makeFunding({ funded }).deposits[0], funding: makeFunding({ funded }), alreadyRecorded: false },
});
// Before any wallet request the page reads what is due again (review round 5); by default 6 XLM is due.
// Before the wallet is asked, the server prepares and reserves the payment, looking on Stellar for an earlier one while
// it does (deposit reservation); by default it finds none and reserves the transaction with TX_HASH.
const mockApi = (routes: Parameters<typeof mockAllApis>[0]) =>
  mockAllApis({ ['GET /accounts/' + HOST]: { body: {} }, 'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding() } }, [PREPARE]: prepared(TX_HASH), ...routes });
const deposits = (api: ReturnType<typeof mockAllApis>) => requestsOf(api).filter((r) => r.key === DEPOSITS).length;

/** The wallet signs the prepared payment (the hash is known), then the submit reaches the ledger. */
function paysAndLands() {
  mocks.sendPreparedXlm.mockImplementation(walletSigns());
}

describe('a payment that reached Stellar but was not recorded', () => {
  beforeEach(() => {
    mocks.sendPreparedXlm.mockReset();
    mocks.wallet.publicKey = HOST;
    localStorage.clear();
    sessionStorage.clear();
    storePendingDeposit('proj_1', null);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    ['502 horizon_unavailable', { status: 502, body: { error: 'horizon_unavailable', message: 'Could not reach Stellar' } }],
    ['500', { status: 500, body: { error: 'internal_server_error' } }],
    ['401', { status: 401, body: { error: 'unauthorized' } }],
  ])('(a) stays locked when the record call answers %s: the hash is kept, paying is refused, the wallet is never asked again', async (_name, failure) => {
    const api = mockApi({ [DEPOSITS]: failure });
    paysAndLands();
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(deposits(api)).toBeGreaterThanOrEqual(1));
    await waitFor(() => expect(screen.getByTestId('funding-pending')).toHaveTextContent(TX_HASH.slice(0, 6)));
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: TX_HASH });
    expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toMatchObject({ hash: TX_HASH }); // shared by every tab
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
  });

  it('(a) stays locked when the network drops during the record call', async () => {
    const api = mockApi({
      [DEPOSITS]: () => {
        throw new TypeError('Failed to fetch');
      },
    });
    paysAndLands();
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(screen.getByTestId('funding-pending')).toBeInTheDocument());
    expect(api).toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: TX_HASH });
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
  });

  it('(a) keeps retrying the record call by itself, then unlocks once it is recorded, without asking the wallet again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const onRecorded = vi.fn();
    const api = mockApi({ [DEPOSITS]: [{ status: 502, body: { error: 'horizon_unavailable' } }, { status: 502, body: { error: 'horizon_unavailable' } }, recorded(6)] });
    paysAndLands();
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={onRecorded} />);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(screen.getByTestId('funding-pending')).toBeInTheDocument());
    // The automatic retries, with backoff (in steps, so each answer is read before the clock moves on).
    for (let s = 0; s < 12; s++) await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(readPendingDeposit('proj_1')).toBeNull());
    expect(deposits(api)).toBe(3);
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    // (e) the funding from the deposit answer is handed on, so nothing has to be fetched again to show Funded
    expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });

  it('Check again asks the server to scan for the payment when the hash is still not recorded', async () => {
    const api = mockApi({
      // Still not recordable by hash; the scan finds and records it, then the hash reads as recorded.
      [DEPOSITS]: [{ status: 502, body: { error: 'horizon_unavailable' } }, recorded(6)],
      [SCAN]: { body: { recorded: 1, funding: makeFunding({ funded: 6 }) } },
    });
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() + 60_000 });
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    await userEvent.click(screen.getByTestId('deposit-check-again'));
    await waitFor(() => expect(requestsOf(api).map((r) => r.key)).toContain(SCAN));
    await waitFor(() => expect(readPendingDeposit('proj_1')).toBeNull());
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('finds a payment whose hash this browser lost, through the server scan', async () => {
    const onRecorded = vi.fn();
    const api = mockApi({ [SCAN]: { body: { recorded: 1, funding: makeFunding({ funded: 6 }) } } });
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={onRecorded} />);
    await userEvent.click(screen.getByTestId('deposit-scan'));
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(requestsOf(api).map((r) => r.key).filter((k) => !k.startsWith('GET /accounts/'))).toEqual([SCAN]);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('says a payment with the memo from another wallet cannot be counted', async () => {
    mockApi({ [SCAN]: { body: { recorded: 0, found: 1, refused: 1, complete: true, funding: makeFunding() } } });
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    await userEvent.click(screen.getByTestId('deposit-scan'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('arrived from a different wallet, so it cannot be counted');
  });

  it('waits when the server says it scanned a moment ago (429 scan_throttled)', async () => {
    mockApi({ [SCAN]: { status: 429, body: { error: 'scan_throttled', message: 'Too soon', retryAfterSeconds: 11 } } });
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    await userEvent.click(screen.getByTestId('deposit-scan'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('NovaGift looked for payments a moment ago. Try again in 11 seconds.');
  });

  it('while a payment waits to be recorded, scans by itself no more than once every 15 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi({
      [DEPOSITS]: { status: 502, body: { error: 'horizon_unavailable' } },
      [SCAN]: { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } },
    });
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() + 10 * 60_000 });
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    const scanTimes: number[] = [];
    const seen = () => requestsOf(api).filter((r) => r.key === SCAN).length;
    let last = 0;
    for (let s = 0; s < 24; s++) {
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      if (seen() > last) {
        scanTimes.push(Date.now());
        last = seen();
      }
    }
    expect(scanTimes.length).toBeGreaterThanOrEqual(2);
    scanTimes.slice(1).forEach((t, i) => expect(t - scanTimes[i]).toBeGreaterThanOrEqual(15_000));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: TX_HASH }); // still locked: nothing recorded
  });

  it('(b) after a reload while confirming, the front-door payment does not open the wallet again, and offers Check again', async () => {
    mockApi({ [DEPOSITS]: { status: 502, body: { error: 'horizon_unavailable' } } });
    // The earlier page signed and submitted; the record never arrived.
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() + 60_000 });
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={vi.fn()} />);
    expect(await screen.findByTestId('gift-pay-check')).toBeInTheDocument();
    expect(screen.getByTestId('gift-pay-pending')).toHaveTextContent(TX_HASH.slice(0, 6));
    expect(screen.queryByTestId('gift-pay')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('(d) a payment pending in another tab locks this tab too, through the storage event', async () => {
    mockApi({});
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    expect(screen.getByTestId('fund-with-wallet')).toBeEnabled();
    const value = JSON.stringify({ projectId: 'proj_1', hash: TX_HASH, validUntil: Date.now() + 60_000 });
    act(() => {
      localStorage.setItem(KEY, value);
      window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: value, storageArea: localStorage }));
    });
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toBeDisabled());
    expect(screen.getByTestId('funding-pending')).toBeInTheDocument();
    act(() => {
      localStorage.removeItem(KEY);
      window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: null, storageArea: localStorage }));
    });
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toBeEnabled());
  });

  it('the front-door payment refuses a wallet that switched to another account, before anything is signed', async () => {
    mockApi({});
    mocks.wallet.publicKey = 'GDIFFERENTACCOUNTXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX';
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={vi.fn()} />);
    await userEvent.click(screen.getByTestId('gift-pay'));
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(/belongs to/);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('(d) two tabs past the lock check before either signs: only the first payment is submitted', async () => {
    // From the reviewer's reproduction. Rewritten in review round 3
    // (finding 5): the two tabs used to be two panels in one page, both asked by the wallet. Two panels in one
    // page are now one tab, where the second is not asked at all (accountSwitchDeposit.test.tsx). The other
    // tab is therefore what it really is here: a payment record that appears in the shared storage while this
    // tab's wallet is still open. The rule under test is unchanged.
    const HA = 'a'.repeat(64);
    const HB = 'b'.repeat(64);
    const api = mockApi({ [PREPARE]: prepared(HB), [DEPOSITS]: { status: 502, body: { error: 'horizon_unavailable' } } });
    const gates: Array<() => void> = [];
    const submitted: string[] = [];
    mocks.sendPreparedXlm.mockImplementation(
      walletSigns({
        wallet: () => new Promise<void>((resolve) => gates.push(resolve)), // waiting in the wallet app
        // The signed payment is then handed to the page (onSigned): as in the real payment, a throw there stops the submit.
        submit: () => submitted.push(HB),
      }),
    );
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    await userEvent.click(screen.getByTestId('fund-with-wallet')); // tab B: past the lock check, its wallet is open
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    // Tab A, which passed the lock check at the same time, signs first and stores its payment.
    act(() => {
      localStorage.setItem(KEY, JSON.stringify({ projectId: 'proj_1', hash: HA, validUntil: Date.now() + 120_000 }));
      window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
    });
    gates[0]();
    // Tab B's payment is refused at signing and never submitted; the first lock stays.
    await waitFor(() => expect(screen.getByText(/approved in another tab while your wallet was open, so this one was not sent/)).toBeInTheDocument());
    expect(submitted).toEqual([]);
    expect(requestsOf(api).filter((r) => r.key === PREPARE), 'the server was asked once, before the wallet, and not again for a payment that is not sent').toHaveLength(1);
    expect(readPendingDeposit('proj_1')?.hash).toBe(HA);
    // This tab shows the first payment as pending, and only it is looked up.
    expect(screen.getByTestId('funding-pending')).toHaveTextContent(HA);
    expect(requestsOf(api).filter((r) => r.key === DEPOSITS).every((r) => (r.body as { txHash: string }).txHash === HA)).toBe(true);
  });

  it('the hash is stored before the payment is submitted', async () => {
    mockApi({ [DEPOSITS]: recorded(6) });
    let storedAtSubmit: unknown = 'not checked';
    let storedWhenAskedAgain: unknown = 'not checked';
    mocks.sendPreparedXlm.mockImplementation(
      walletSigns({
        remembered: () => (storedWhenAskedAgain = readPendingDeposit('proj_1')), // before the server is asked again
        submit: () => (storedAtSubmit = readPendingDeposit('proj_1')), // what a crash right now would leave behind
      }),
    );
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await screen.findByTestId('funding-verified');
    expect(storedWhenAskedAgain).toMatchObject({ hash: TX_HASH });
    expect(storedAtSubmit).toMatchObject({ hash: TX_HASH });
    expect(readPendingDeposit('proj_1')).toBeNull(); // recorded: the lock is released
  });
});
