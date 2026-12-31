/**
 * Review round 4, item A: after Pay again, a first payment that really landed can still be recorded from the
 * screen. (A1) the memo scan in every panel state, at the server's pace; (A2) Pay again keeps the payment it
 * replaces as superseded until a record or the host's dismissal, and one scan runs by itself once the new
 * payment is recorded; (A4) a closed panel's unresolved payment can be forgotten on purpose; (D) the closed
 * panel's pending sentence offers only what it shows.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { HOST, makeFunding, mockApi as mockAllApis, onLedger, requestsOf, TX_HASH } from '@/test/apiMocks';
import { PREPARE, prepared, walletSigns } from '@/test/preparedDeposit';
import type { Funding } from '@/api/funding.api';
import { FundingPanel } from './FundingPanel';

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

import { readPendingDeposit, readSupersededDeposits, storePendingDeposit } from './pendingDeposit';

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const render = (ui: ReactElement) => rtlRender(ui, { wrapper });
const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
const SCAN = 'POST /api/qr/projects/proj_1/deposits/scan';
const OLD = TX_HASH; // the first payment, replaced by Pay again
const NEW = 'e'.repeat(64);
const notFound = { status: 404, body: { error: 'deposit_not_found' } };
/** Funding with these deposits recorded (6 XLM each). */
function withDeposits(...hashes: string[]): Funding {
  const base = makeFunding({ funded: 6 * hashes.length });
  const one = makeFunding({ funded: 6 }).deposits[0];
  return { ...base, deposits: hashes.map((txHash) => ({ ...one, txHash })) };
}
// Before any wallet request the panel reads what is due again (review round 5); by default 6 XLM is due.
// Before the wallet is asked, the server prepares and reserves the payment, looking on Stellar for an earlier one while
// it does (deposit reservation); by default it finds none and reserves the transaction NEW.
const mockApi = (routes: Parameters<typeof mockAllApis>[0]) =>
  mockAllApis({
    ['GET /accounts/' + HOST]: { body: {} },
    'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding() } },
    [PREPARE]: prepared(NEW),
    [SCAN]: { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } },
    ...routes,
  });
const scans = (api: ReturnType<typeof mockAllApis>) => requestsOf(api).filter((r) => r.key === SCAN).length;
const CLOSED = 'Gifts were sent, so this project takes no more funding.';
/** The wallet signs the new payment the server prepared (NEW). */
function walletPaysNew() {
  mocks.sendPreparedXlm.mockImplementation(walletSigns());
}
const unresolvedOld = () => storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() - 120_000, unresolved: true });

describe('recovering a payment after Pay again (review round 4, item A)', () => {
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

  it('A1: the closed panel offers Look for a missing payment, with the scan\'s own sentences, at the server\'s pace', async () => {
    const api = mockApi({ [SCAN]: { body: { recorded: 0, funding: makeFunding({ funded: 6 }) } } });
    render(<FundingPanel projectId="proj_1" funding={makeFunding({ funded: 6, paid: 6 })} ownerWallet={HOST} onRecorded={vi.fn()} closed={CLOSED} />);
    const scan = screen.getByTestId('deposit-scan');
    expect(scan).toHaveTextContent('Look for a missing payment');
    await userEvent.click(scan);
    expect(await screen.findByText('No unrecorded payment for this event was found.')).toBeInTheDocument();
    // Again at once: the server's wait between scans is respected here, without asking it.
    await userEvent.click(screen.getByTestId('deposit-scan'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(/^NovaGift looked for payments a moment ago\. Try again in 1[45] seconds\.$/);
    expect(scans(api)).toBe(1);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('A1: a fully funded open panel offers it too, and a recorded find is reported and passed on', async () => {
    const onRecorded = vi.fn();
    mockApi({ [SCAN]: { body: { recorded: 1, funding: withDeposits(OLD, NEW) } } });
    render(<FundingPanel projectId="proj_1" funding={makeFunding({ funded: 6 })} ownerWallet={HOST} onRecorded={onRecorded} />);
    await userEvent.click(screen.getByTestId('deposit-scan'));
    expect(await screen.findByText('Found and recorded a payment for this event.')).toBeInTheDocument();
    expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ fundedAtomic: '120000000' }));
  });

  it('A1: a scan the server throttles says when to try again', async () => {
    mockApi({ [SCAN]: { status: 429, body: { error: 'scan_throttled', retryAfterSeconds: 9 } } });
    render(<FundingPanel projectId="proj_1" funding={makeFunding({ funded: 6, paid: 6 })} ownerWallet={HOST} onRecorded={vi.fn()} closed={CLOSED} />);
    await userEvent.click(screen.getByTestId('deposit-scan'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('NovaGift looked for payments a moment ago. Try again in 9 seconds.');
  });

  it('A2: Pay again keeps the replaced payment, shows it, and one scan runs by itself once the new payment is recorded', async () => {
    // Rewritten for the deposit reservation (and before that for review P4): Pay again looks for the first payment by
    // its hash, then the server looks while it prepares the new payment (no scan from the browser before the wallet).
    // So there is one scan: the one by itself after the new payment is recorded.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    walletPaysNew();
    const api = mockApi({
      [DEPOSITS]: (body) => ((body as { txHash?: string }).txHash === NEW ? { body: { deposit: withDeposits(NEW).deposits[0], funding: withDeposits(NEW), alreadyRecorded: false } } : notFound),
      [SCAN]: { body: { recorded: 0, funding: withDeposits(NEW) } },
    });
    unresolvedOld();
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    await user.click(screen.getByTestId('deposit-pay-again'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    expect(requestsOf(api).map((r) => r.key).filter((k) => k === DEPOSITS || k === PREPARE || k === SCAN).slice(0, 2), 'the first payment is looked for, and the server asked, before the wallet is asked').toEqual([DEPOSITS, PREPARE]);
    await waitFor(() => expect(readPendingDeposit('proj_1')).toBeNull());
    await waitFor(() => expect(scans(api)).toBe(1));
    await act(() => vi.advanceTimersByTimeAsync(15_100)); // and no further scan follows by itself
    expect(scans(api)).toBe(1);
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(readSupersededDeposits('proj_1').map((s) => s.hash)).toEqual([OLD]);
    const note = await screen.findByTestId('funding-superseded');
    expect(note).toHaveTextContent(
      `Payment ${OLD} was replaced by Pay again. If your wallet shows it left your account too, Check this payment records it by its hash. Look for a missing payment finds it only while it is among the funding account's recent payments.`,
    );
    expect(note).toHaveTextContent('Dismiss this only if your wallet shows that payment never left your account. Dismissing it moves no money.');
    // The host's explicit dismissal ends it.
    await user.click(screen.getByTestId('deposit-superseded-dismiss'));
    expect(readSupersededDeposits('proj_1')).toEqual([]);
    expect(screen.queryByTestId('funding-superseded')).not.toBeInTheDocument();
    expect(scans(api)).toBe(1);
  });

  it('A2: the scan after the new payment finds the replaced one: it is recorded and no longer shown', async () => {
    // Rewritten for the deposit reservation (and before that for review P4): the server's look while it prepares
    // finds nothing (the first payment appears only later); the scan by itself after the new payment finds it. That
    // scan no longer waits for a pace (the browser made none before it), so its answer is held here to see both states.
    const user = userEvent.setup();
    walletPaysNew();
    const onRecorded = vi.fn();
    const api = mockApi({
      [DEPOSITS]: (body) => ((body as { txHash?: string }).txHash === NEW ? { body: { deposit: withDeposits(NEW).deposits[0], funding: withDeposits(NEW), alreadyRecorded: false } } : notFound),
      [SCAN]: { body: { recorded: 1, funding: withDeposits(NEW, OLD) } },
    });
    const answer = api.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    api.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/deposits/scan')) await held;
      return answer(input, init);
    });
    unresolvedOld();
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={onRecorded} />);
    await user.click(screen.getByTestId('deposit-pay-again'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(scans(api)).toBe(1));
    expect(readSupersededDeposits('proj_1').map((s) => s.hash)).toEqual([OLD]);
    release();
    await waitFor(() => expect(readSupersededDeposits('proj_1')).toEqual([]));
    expect(screen.queryByTestId('funding-superseded')).not.toBeInTheDocument();
    expect(await screen.findByText('Found and recorded a payment for this event.')).toBeInTheDocument();
    expect(onRecorded).toHaveBeenLastCalledWith(expect.objectContaining({ fundedAtomic: '120000000' }));
  });

  it('A2: recording the replaced payment by its hash clears it, also on a closed panel', async () => {
    localStorage.setItem('novagift.supersededDeposits.proj_1', JSON.stringify([{ hash: OLD, replacedAt: Date.now() }]));
    mockApi({ [DEPOSITS]: { body: { deposit: withDeposits(NEW, OLD).deposits[1], funding: withDeposits(NEW, OLD), alreadyRecorded: false } } });
    render(<FundingPanel projectId="proj_1" funding={withDeposits(NEW)} ownerWallet={HOST} onRecorded={vi.fn()} />);
    expect(screen.getByTestId('funding-superseded')).toBeInTheDocument();
    await userEvent.type(screen.getByTestId('deposit-hash-input'), OLD);
    await userEvent.click(screen.getByTestId('deposit-hash-submit'));
    await waitFor(() => expect(readSupersededDeposits('proj_1')).toEqual([]));
    expect(screen.queryByTestId('funding-superseded')).not.toBeInTheDocument();
  });

  it('A2: a replaced payment is shown on the closed panel too, and one already among the deposits is dropped by itself', async () => {
    localStorage.setItem('novagift.supersededDeposits.proj_1', JSON.stringify([{ hash: OLD, replacedAt: Date.now() }]));
    mockApi({});
    const { unmount } = render(<FundingPanel projectId="proj_1" funding={withDeposits(NEW)} ownerWallet={HOST} onRecorded={vi.fn()} closed={CLOSED} />);
    expect(screen.getByTestId('funding-superseded')).toBeInTheDocument();
    unmount();
    render(<FundingPanel projectId="proj_1" funding={withDeposits(NEW, OLD)} ownerWallet={HOST} onRecorded={vi.fn()} closed={CLOSED} />);
    await waitFor(() => expect(readSupersededDeposits('proj_1')).toEqual([]));
    expect(screen.queryByTestId('funding-superseded')).not.toBeInTheDocument();
  });

  it('A4: a closed panel offers Forget this payment for an unresolved one; it moves no money', async () => {
    const api = mockApi({});
    unresolvedOld();
    render(<FundingPanel projectId="proj_1" funding={makeFunding({ funded: 6, paid: 6 })} ownerWallet={HOST} onRecorded={vi.fn()} closed={CLOSED} />);
    expect(screen.getByTestId('funding-unresolved')).toHaveTextContent(
      "Forget this payment only if your wallet shows it never left your account. Forgetting it moves no money; if it did leave after all, Look for a missing payment can find it only while it is among the funding account's recent payments.",
    );
    await userEvent.click(screen.getByTestId('deposit-forget'));
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(screen.queryByTestId('funding-unresolved')).not.toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(requestsOf(api).filter((r) => !r.key.startsWith('GET /accounts/'))).toEqual([]);
  });

  it('D: a closed panel\'s pending sentence offers only Check again, never paying again', () => {
    mockApi({ [DEPOSITS]: notFound, [SCAN]: { body: { recorded: 0, funding: makeFunding({ funded: 6 }) } } });
    storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() + 60_000 });
    render(<FundingPanel projectId="proj_1" funding={makeFunding({ funded: 6, paid: 6 })} ownerWallet={HOST} onRecorded={vi.fn()} closed={CLOSED} />);
    const pending = screen.getByTestId('funding-pending');
    expect(pending).toHaveTextContent(/^A payment for this event is being confirmed\. NovaGift keeps checking by itself; if it is still not found after .+, you can check again\./);
    expect(pending).not.toHaveTextContent(/pay again|Fund with wallet/);
  });
});

// Review round 5, items 1 and 3 (Studio).
describe('review round 5: Studio funding panel', () => {
  beforeEach(() => {
    mocks.sendPreparedXlm.mockReset();
    mocks.wallet.publicKey = HOST;
    localStorage.clear();
    storePendingDeposit('proj_1', null);
  });
  afterEach(() => vi.unstubAllGlobals());
  const replacedOld = () => localStorage.setItem('novagift.supersededDeposits.proj_1', JSON.stringify([{ hash: OLD, replacedAt: Date.now() }]));

  it('item 1: Fund with wallet reads what is due first; a project already funded asks the wallet 0 times', async () => {
    const onRecorded = vi.fn();
    mockApi({ 'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding({ funded: 6 }) } } });
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={onRecorded} />);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByText('This project is already funded in full, so your wallet was not asked.')).toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });

  it('item 3: Check this payment records a replaced payment by its stored hash, also on a closed panel', async () => {
    replacedOld();
    const onRecorded = vi.fn();
    const api = mockApi({ ...onLedger('testnet'), [DEPOSITS]: { body: { deposit: withDeposits(NEW, OLD).deposits[1], funding: withDeposits(NEW, OLD), alreadyRecorded: false } } });
    render(<FundingPanel projectId="proj_1" funding={withDeposits(NEW)} ownerWallet={HOST} onRecorded={onRecorded} closed={CLOSED} />);
    await userEvent.click(screen.getByTestId('deposit-superseded-check'));
    await waitFor(() => expect(readSupersededDeposits('proj_1')).toEqual([]));
    expect(requestsOf(api).filter((r) => r.key === DEPOSITS).map((r) => r.body)).toEqual([{ txHash: OLD }]);
    expect(await screen.findByText(/Deposit of 6 XLM verified on Stellar\./)).toBeInTheDocument();
    expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ fundedAtomic: '120000000' }));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('item 3: a replaced payment still not found stays listed, and the panel says so', async () => {
    replacedOld();
    mockApi({ [DEPOSITS]: notFound });
    render(<FundingPanel projectId="proj_1" funding={withDeposits(NEW)} ownerWallet={HOST} onRecorded={vi.fn()} closed={CLOSED} />);
    expect(screen.getByTestId('deposit-superseded-check')).toHaveTextContent('Check this payment');
    await userEvent.click(screen.getByTestId('deposit-superseded-check'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('This payment is still not found on Stellar.');
    expect(readSupersededDeposits('proj_1').map((s) => s.hash)).toEqual([OLD]);
  });
});
