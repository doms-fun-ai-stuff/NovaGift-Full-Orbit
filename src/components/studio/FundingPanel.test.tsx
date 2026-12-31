import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup as cleanupPanels, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { DISTRIBUTION, GUEST_A, HOST, makeFunding, mockApi as mockAllApis, onLedger, requestsOf as allRequests, TX_HASH } from '@/test/apiMocks';
import { looked, PREPARE, prepared, RECONCILE, refused, walletSigns } from '@/test/preparedDeposit';
import { FundingPanel } from './FundingPanel';

const mocks = vi.hoisted(() => {
  const wallet = { connected: true, publicKey: '', connect: vi.fn(), liveAddress: vi.fn() };
  // The wallet app's current account; tests change publicKey to simulate a switch.
  wallet.liveAddress.mockImplementation(async () => wallet.publicKey);
  return { sendPreparedXlm: vi.fn(), wallet };
});
vi.mock('@/services/xlm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/xlm')>()),
  sendPreparedXlm: mocks.sendPreparedXlm,
}));
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => mocks.wallet } }));

import { PaymentSubmitError } from '@/services/xlm';
import { WalletProblemError } from '@/lib/wallet/walletProblems';
import { announceBalanceChange } from '@/lib/walletBalance';
import { forgetPaymentLocksForTest } from './paymentLock';
import { readPendingDeposit, storePendingDeposit } from './pendingDeposit';

// Components here read the shared public settings (the network name) through React Query.
const queryWrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: queryWrapper });

const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
// Before the wallet is asked, the server prepares and reserves the payment, looking on Stellar for an earlier one
// while it does (deposit reservation); by default it finds none and reserves the transaction with TX_HASH.
const PREPARED_FIRST = { key: PREPARE, body: { expectedDueAtomic: '60000000' } };
// The panel also asks Horizon whether the owner account exists; it does in these tests.
const OWNER_ACCOUNT = `GET /accounts/${HOST}`;
// Before any wallet request the panel reads what is due again (review round 5); by default 6 XLM is due.
const mockApi = (routes: Parameters<typeof mockAllApis>[0]) =>
  mockAllApis({ [OWNER_ACCOUNT]: { body: {} }, 'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding() } }, [PREPARE]: prepared(TX_HASH), ...routes });
/** API calls the panel made, leaving out the Horizon account lookups and the read of what is due before paying. */
const requestsOf = (api: ReturnType<typeof mockAllApis>) =>
  allRequests(api).filter((r) => !r.key.startsWith('GET /accounts/') && r.key !== 'GET /api/qr/projects/proj_1/funding');
const recorded = (funded: number) => ({
  body: { deposit: makeFunding({ funded }).deposits[0], funding: makeFunding({ funded }), alreadyRecorded: false },
});

function renderPanel(funding = makeFunding(), onRecorded = vi.fn(), ownerWallet: string | null = HOST) {
  render(<FundingPanel projectId="proj_1" funding={funding} ownerWallet={ownerWallet} onRecorded={onRecorded} />);
  return onRecorded;
}

const notFound = { status: 404, body: { error: 'deposit_not_found' } };

describe('FundingPanel', () => {
  beforeEach(() => {
    forgetPaymentLocksForTest();
    mocks.sendPreparedXlm.mockReset();
    mocks.wallet.publicKey = HOST;
    storePendingDeposit('proj_1', null);
    sessionStorage.clear(); // a payment prepared by the test before is remembered by the tab
    // Every render asks Horizon whether the owner account exists: answer it here, so a
    // test that sets no routes of its own never reaches the public Testnet.
    mockApi({});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    [makeFunding({ funded: 0 }), 'Not funded', '6 XLM'],
    [makeFunding({ funded: 3 }), 'Partially funded', '3 XLM'],
  ])('shows %#: status, destination, memo and amount due', (funding, status, due) => {
    renderPanel(funding);
    expect(screen.getByTestId('funding-status')).toHaveTextContent(status);
    expect(screen.getByTestId('funding-destination')).toHaveTextContent(DISTRIBUTION);
    expect(screen.getByTestId('funding-memo')).toHaveTextContent('NG-ABCDEFGHIJ');
    expect(screen.getByTestId('funding-amount-due')).toHaveTextContent(due);
  });

  it('disables wallet funding once nothing is due', () => {
    renderPanel(makeFunding({ funded: 6 }));
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
  });

  it('explains when the server has no distribution account', () => {
    renderPanel({ ...makeFunding(), deposit: null });
    expect(screen.getByText(/no distribution account/)).toBeInTheDocument();
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
  });

  it('a double click on Fund with wallet asks the wallet once and records one deposit', async () => {
    const api = mockApi({ [DEPOSITS]: recorded(6) });
    mocks.sendPreparedXlm.mockImplementation(walletSigns());
    renderPanel();
    const fund = screen.getByTestId('fund-with-wallet');
    act(() => {
      fund.click();
      fund.click();
    });
    expect(await screen.findByTestId('funding-verified')).toBeInTheDocument();
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(requestsOf(api).filter((r) => r.key === DEPOSITS)).toHaveLength(1);
  });

  it('pays the amount due with the memo from the owner wallet, then records the hash', async () => {
    const api = mockApi({ ...onLedger('testnet'), [DEPOSITS]: recorded(6) });
    mocks.sendPreparedXlm.mockImplementation(walletSigns());
    const onRecorded = renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));

    expect(await screen.findByTestId('funding-verified')).toHaveTextContent(`Deposit of 6 XLM verified on Stellar. Transaction ${TX_HASH}`);
    expect(mocks.sendPreparedXlm).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: expect.objectContaining({ txHash: TX_HASH }) }), // the transaction the server reserved
      // What the page expects it to be, on the network its funding answer named.
      { sourcePublicKey: HOST, destination: DISTRIBUTION, amount: '6', memo: 'NG-ABCDEFGHIJ', networkPassphrase: 'Test SDF Network ; September 2015' },
      {
        onStage: expect.any(Function),
        onAnswered: expect.any(Function),
        onSigned: expect.any(Function), // the hash is remembered before the payment is submitted
        mayAsk: expect.any(Function), // asked again right before the wallet is (review P2)
        askServerAgain: expect.any(Function), // the server is asked once more before anything is submitted
      },
    );
    // The server is asked before the wallet and again after it; then the hash is recorded.
    expect(requestsOf(api)).toEqual([PREPARED_FIRST, PREPARED_FIRST, { key: DEPOSITS, body: { txHash: TX_HASH } }]);
    expect(onRecorded).toHaveBeenCalled();
  });

  it('refuses to pay from a wallet that does not own the event', async () => {
    mockApi({});
    mocks.wallet.publicKey = GUEST_A;
    renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(/using account GAGD…Q2BS, but this event belongs to GAPW…23JP/);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('shows each approval stage: waiting for the wallet, then submitting', async () => {
    mockApi({ [DEPOSITS]: recorded(6) });
    let approve: () => void = () => {};
    mocks.sendPreparedXlm.mockImplementation(walletSigns({ wallet: () => new Promise<void>((resolve) => (approve = resolve)) }));
    renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(screen.getByTestId('funding-progress')).toHaveTextContent('approve the payment'));
    expect(screen.getByTestId('fund-with-wallet')).toHaveTextContent('Waiting for approval in your wallet');
    await act(async () => approve());
    expect(await screen.findByTestId('funding-verified')).toHaveTextContent(TX_HASH);
  });

  it('after the wallet approved, says that NovaGift is asked once more before the payment is sent', async () => {
    const api = mockApi({ [DEPOSITS]: recorded(6) });
    const answer = api.getMockImplementation()!;
    let prepares = 0;
    let confirm: () => void = () => {};
    const held = new Promise<void>((resolve) => (confirm = resolve));
    api.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/deposits/prepare') && ++prepares === 2) await held; // the asking after the wallet answered
      return answer(input, init);
    });
    mocks.sendPreparedXlm.mockImplementation(walletSigns());
    renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toHaveTextContent('Approved. Checking with NovaGift…'));
    expect(screen.getByTestId('funding-progress')).toHaveTextContent(
      'Approved. Before the payment is sent, NovaGift checks once more that it is still the one payment for this event.',
    );
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    expect(screen.queryByTestId('funding-verified')).not.toBeInTheDocument();
    await act(async () => confirm());
    expect(await screen.findByTestId('funding-verified')).toHaveTextContent(TX_HASH);
  });

  it('returns calmly when the payment is declined in the wallet', async () => {
    const api = mockApi({});
    mocks.sendPreparedXlm.mockRejectedValue(new WalletProblemError({ kind: 'rejected', message: 'declined' }));
    renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByText('You declined the payment in your wallet, so nothing was sent.')).toBeInTheDocument();
    expect(screen.queryByTestId('funding-error')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('fund-with-wallet')).toBeEnabled();
    expect(requestsOf(api)).toEqual([PREPARED_FIRST]);
  });

  it('uses the live wallet account: a switch after sign-in is refused before signing', async () => {
    mockApi({});
    mocks.wallet.publicKey = GUEST_A; // the host switched accounts in the wallet app
    renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(/Switch to that account in your wallet.*Nothing was signed/);
    expect(mocks.wallet.liveAddress).toHaveBeenCalled();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('offers Friendbot and a re-check while the owner account is not on Testnet', async () => {
    mockAllApis({
      [OWNER_ACCOUNT]: [{ status: 404, body: {} }, { status: 404, body: {} }, { body: {} }],
      'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding() } },
      [PREPARE]: prepared(TX_HASH),
    });
    const user = userEvent.setup();
    renderPanel();
    const notice = await screen.findByTestId('account-unfunded');
    expect(notice).toHaveTextContent('not funded on Stellar Testnet yet');
    expect(screen.getByTestId('friendbot-link')).toHaveAttribute('href', `https://friendbot.stellar.org?addr=${HOST}`);

    await user.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('Get free test XLM from Friendbot');
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('account-check-again'));
    await waitFor(() => expect(screen.queryByTestId('account-unfunded')).not.toBeInTheDocument());
  });

  // The dev wallet asks its faucet when the page opens (lib/wallet/devWallet.ts), which takes seconds on Testnet.
  it('that notice goes by itself once the account has received money, and an account that is there is not looked for again', async () => {
    const api = mockApi({ [OWNER_ACCOUNT]: [{ status: 404, body: {} }, { body: {} }] });
    const lookups = () => allRequests(api).filter((r) => r.key === OWNER_ACCOUNT).length;
    renderPanel();
    await screen.findByTestId('account-unfunded');
    act(() => announceBalanceChange(GUEST_A)); // somebody else's
    expect(lookups()).toBe(1);
    act(() => announceBalanceChange(HOST));
    await waitFor(() => expect(screen.queryByTestId('account-unfunded')).not.toBeInTheDocument());
    await act(async () => {}); // the panel stops listening in an effect, which on a slow machine runs after the notice has gone
    act(() => announceBalanceChange(HOST));
    expect(lookups()).toBe(2);
  });

  it('refuses to sign when the event has no owner wallet on record', async () => {
    mockApi({});
    renderPanel(makeFunding(), vi.fn(), null);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(/no owner wallet on record.*Nothing was signed/);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('keeps wallet funding locked and offers Pay again only after the payment is still missing past its time limit', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const validUntil = Date.now() + 60_000;
    mockApi({ [DEPOSITS]: notFound });
    mocks.sendPreparedXlm.mockRejectedValue(new PaymentSubmitError('timeout', TX_HASH, 'unknown', validUntil));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPanel();

    await user.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByText('Your payment is being confirmed. Please do not pay again now. This page keeps checking by itself.')).toBeVisible();
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    expect(document.body).not.toHaveTextContent(/paused|choose to pay again|Pay again has/i);
    expect(screen.queryByTestId('deposit-pay-again')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(20_000)); // the automatic lookups
    expect(screen.getByTestId('funding-error')).toHaveTextContent(/not on the Stellar ledger yet.*Press Check again in a moment\.$/);
    expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled();
    expect(screen.getByTestId('funding-pending')).toHaveTextContent('This payment is not confirmed yet. Please do not pay again now. This page keeps checking by itself.');
    expect(document.body).not.toHaveTextContent(/paused|choose to pay again|Pay again has|nothing more to do/i);
    expect(screen.queryByTestId('deposit-pay-again')).toBeNull();
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();

    await act(() => vi.advanceTimersByTimeAsync(60_000)); // past the time bound and its margin
    // Not found past its time limit is not proof nothing left the wallet: it stays recorded as unresolved.
    await waitFor(() => expect(screen.getByTestId('funding-unresolved')).toHaveTextContent(/was not found on Stellar, and it may still arrive/));
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    expect(screen.getByTestId('deposit-check-again')).toBeEnabled();
    expect(screen.getByTestId('deposit-pay-again')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Pay again' })).toBeVisible();
    expect(screen.getByTestId('funding-unresolved')).toHaveTextContent('Pay again has NovaGift check Stellar for the first payment once more');
    expect(screen.queryByTestId('funding-pending')).toBeNull();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: TX_HASH, unresolved: true });
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
  });

  it.each(['the page stays open', 'the page is loaded again'])('a fast device clock is no proof that a time limit has passed: the payment is said to be able to arrive, and nothing else is offered (%s)', async (how) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const serverNow = Date.now();
    const reservation = prepared(TX_HASH);
    const api = mockApi({
      [PREPARE]: { body: { ...reservation.body, serverTime: new Date(serverNow).toISOString() } },
      [DEPOSITS]: notFound,
      [RECONCILE]: refused(502, 'horizon_unavailable'),
    });
    mocks.sendPreparedXlm.mockImplementation(
      walletSigns({
        submit: (signed) => {
          vi.setSystemTime(serverNow + 300_000); // this device's clock jumps: on the server's the limit is still ahead
          throw new PaymentSubmitError('timeout', signed.hash, 'unknown', signed.validUntil);
        },
      }),
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPanel();
    await user.click(screen.getByTestId('fund-with-wallet'));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(requestsOf(api).some((r) => r.key === RECONCILE)).toBe(true);
    if (how === 'the page is loaded again') {
      cleanupPanels();
      renderPanel();
    }
    expect(screen.getByTestId('funding-unresolved')).toHaveTextContent("This payment was not found on Stellar, and it may still arrive. Check your wallet's history first.");
    expect(document.body).not.toHaveTextContent('has passed');
    expect(screen.getByTestId('deposit-check-again')).toBeEnabled();
    await user.click(screen.getByTestId('deposit-pay-again'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('Your first payment can still arrive');
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(readPendingDeposit('proj_1')?.hash).toBe(TX_HASH);
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    for (const id of ['funding-memo', 'funding-destination', 'funding-second-way']) expect(screen.queryByTestId(id), id).toBeNull();
  });

  it('before the details of a transfer can be copied it says that they are a second way to pay', () => {
    renderPanel();
    const said = screen.getByTestId('funding-second-way');
    expect(said.textContent).toBe("These details are a second way to pay: if you have just approved a payment in your wallet, do not use them as well, because both payments can arrive.");
    for (const name of ['Copy destination', 'Copy memo', 'Copy amount due']) expect(said.compareDocumentPosition(screen.getByRole('button', { name })) & Node.DOCUMENT_POSITION_FOLLOWING, name).toBeTruthy();
    cleanupPanels();
    renderPanel(makeFunding({ funded: 6 }));
    expect(screen.queryByTestId('funding-second-way'), 'nothing to transfer').toBeNull();
  });

  it('round 3: while a payment is unresolved, Check again stays reachable, also once the project takes no more funding', async () => {
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() - 60_000, unresolved: true });
    mockApi({ [DEPOSITS]: notFound });
    render(<FundingPanel projectId="proj_1" funding={makeFunding({ funded: 0 })} ownerWallet={HOST} onRecorded={vi.fn()} />);
    expect(screen.getByTestId('funding-unresolved')).toHaveTextContent('Check your wallet\'s history first.');
    expect(screen.getByTestId('deposit-check-again')).toBeEnabled();
    expect(screen.getByTestId('deposit-pay-again')).toBeInTheDocument();
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    cleanupPanels();
    render(<FundingPanel projectId="proj_1" funding={makeFunding({ funded: 6 })} ownerWallet={HOST} onRecorded={vi.fn()} closed="Gifts were sent, so this project takes no more funding." />);
    expect(screen.getByTestId('funding-unresolved')).toBeInTheDocument();
    expect(screen.getByTestId('deposit-check-again')).toBeEnabled();
    expect(screen.queryByTestId('deposit-pay-again')).not.toBeInTheDocument(); // nothing more is paid into a sent project
    expect(screen.getByTestId('funding-unresolved')).not.toHaveTextContent(/pay again/i);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    storePendingDeposit('proj_1', null);
  });

  it('credits a pending payment that turns up by the final lookup', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockApi({ ...onLedger('testnet'), [DEPOSITS]: [...Array(10).fill(notFound), recorded(6)] });
    mocks.sendPreparedXlm.mockRejectedValue(new PaymentSubmitError('timeout', TX_HASH, 'unknown', Date.now() + 60_000));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPanel();
    await user.click(screen.getByTestId('fund-with-wallet'));
    // In steps, so each lookup's answer is read before the clock moves on.
    for (let s = 0; s < 16; s++) await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(await screen.findByTestId('funding-verified')).toHaveTextContent(`Deposit of 6 XLM verified on Stellar. Transaction ${TX_HASH}`);
    expect(screen.queryByTestId('funding-pending')).not.toBeInTheDocument();
  });

  // On the simulation the headline said "on Stellar" and the words after the hash "on the local simulation".
  it.each([
    ['simulated', `Deposit of 6 XLM verified on the local simulation. Transaction ${TX_HASH} (no public explorer page)`],
    ['testnet', `Deposit of 6 XLM verified on Stellar. Transaction ${TX_HASH}`],
    [null, `Deposit of 6 XLM verified. Transaction ${TX_HASH}`],
  ] as const)('the line of a verified deposit names one ledger, once, and the one the server named: %s', async (network, line) => {
    const { body } = recorded(6);
    const deposit = { ...body.deposit, explorerUrl: network === 'simulated' ? null : body.deposit.explorerUrl };
    for (const closed of [null, 'This event has ended, so it takes no more funding.']) {
      mockApi({ ...onLedger(network), [DEPOSITS]: { body: { ...body, deposit } } });
      render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} closed={closed} />);
      await userEvent.type(screen.getByTestId('deposit-hash-input'), TX_HASH);
      await userEvent.click(screen.getByTestId('deposit-hash-submit'));
      await waitFor(() => expect(screen.getByTestId('funding-verified').textContent, closed ?? 'open').toBe(line));
      cleanupPanels();
    }
  });

  it('a notice that names no ledger itself says it after the hash, as before', async () => {
    const { body } = recorded(6);
    mockApi({ ...onLedger('simulated'), [DEPOSITS]: { body: { ...body, deposit: { ...body.deposit, explorerUrl: null }, alreadyRecorded: true } } });
    renderPanel();
    await userEvent.type(screen.getByTestId('deposit-hash-input'), TX_HASH);
    await userEvent.click(screen.getByTestId('deposit-hash-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('funding-verified').textContent).toBe(
        `That deposit was already recorded for this event. Transaction ${TX_HASH} (on the local simulation, so there is no public explorer page)`,
      ),
    );
  });

  it('keeps the pause after a reload', () => {
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() + 60_000 });
    renderPanel();
    expect(screen.getByTestId('funding-pending')).toBeInTheDocument();
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
  });

  it('looks up the hash instead of paying again when the submit outcome is unknown', async () => {
    const api = mockApi({ [DEPOSITS]: recorded(6) });
    mocks.sendPreparedXlm.mockRejectedValue(new PaymentSubmitError('timeout', TX_HASH, 'unknown'));
    renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await screen.findByTestId('funding-verified');
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(requestsOf(api).slice(0, 2)).toEqual([PREPARED_FIRST, { key: DEPOSITS, body: { txHash: TX_HASH } }]);
  });

  it('shows a payment that failed at the submit in plain words, keeps it held and asks the server about it', async () => {
    const api = mockApi({ [DEPOSITS]: { status: 404, body: { error: 'deposit_not_found' } } });
    mocks.sendPreparedXlm.mockRejectedValue(new PaymentSubmitError('The payment failed on the Stellar network: its amount did not move; the network may have charged its fee.', TX_HASH, 'rejected'));
    renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('The payment failed on the Stellar network: its amount did not move; the network may have charged its fee. NovaGift keeps checking; Check again looks now. Your wallet will not be asked again until this is settled.');
    expect(screen.getByTestId('funding-pending')).toHaveTextContent(TX_HASH);
    expect(screen.getByTestId('funding-pending')).not.toHaveTextContent(/nothing more to do|Your payment is being confirmed|choose to pay again|Pay again has/i);
    expect(screen.queryByTestId('deposit-pay-again')).toBeNull();
    expect(screen.getByTestId('deposit-check-again')).toHaveTextContent('Check again');
    expect(requestsOf(api).slice(0, 2)).toEqual([PREPARED_FIRST, { key: DEPOSITS, body: { txHash: TX_HASH } }]);
  });

  it('checks a pasted hash locally before asking the API', async () => {
    const api = mockApi({});
    const user = userEvent.setup();
    renderPanel();
    await user.type(screen.getByTestId('deposit-hash-input'), 'not-a-hash');
    await user.click(screen.getByTestId('deposit-hash-submit'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(/64-character hash/);
    expect(requestsOf(api)).toEqual([]);
  });

  it.each([
    [422, 'deposit_memo_mismatch', /memo does not match this event/],
    [409, 'deposit_already_used', /already recorded for another event/],
    [422, 'deposit_wrong_source', /came from a different wallet/],
    [502, 'horizon_unavailable', /Nothing was recorded/],
  ])('explains a %i %s answer for a pasted hash', async (status, error, message) => {
    const api = mockApi({ [DEPOSITS]: { status, body: { error } } });
    const user = userEvent.setup();
    renderPanel();
    await user.type(screen.getByTestId('deposit-hash-input'), ` ${TX_HASH.toUpperCase()} `);
    await user.click(screen.getByTestId('deposit-hash-submit'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(message);
    expect(requestsOf(api)[0].body).toEqual({ txHash: TX_HASH });
  });

  it('keeps the hash for another try when the ledger has not shown it yet', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockApi({ [DEPOSITS]: notFound });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPanel();
    await user.type(screen.getByTestId('deposit-hash-input'), TX_HASH);
    await user.click(screen.getByTestId('deposit-hash-submit'));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await waitFor(() => expect(screen.getByTestId('funding-error')).toHaveTextContent(/not on the Stellar ledger yet/));
    expect(screen.getByTestId('deposit-hash-input')).toHaveValue(TX_HASH);
    // Walk round, 4.17: the sentence stands under the field, and Verify is the button that checks it.
    expect(screen.getByTestId('funding-error')).toHaveTextContent(/The hash is still in the field above: press Verify again in a moment\.$/);
    expect(screen.getByRole('button', { name: 'Verify' })).toBeEnabled();
  });
});

// Ninth review (the whole stack), B5. Someone who pays from another app copies the address and the memo: which
// wallet counts must be read before that, and nobody is told how to transfer while a payment may already be on its way.
describe('the instructions for a transfer from another app (review 9, B5)', () => {
  const SOURCE = `Only pay from this event's own wallet (${HOST}). Payments from other wallets cannot be credited or returned here.`;
  const CHECK_FIRST = 'A payment may already be on the way. Choose Check again before making any transfer.';
  /** The three texts of a transfer, and the amount to copy: the amount itself stays, but not as something to paste into a wallet. */
  const shown = () => [
    ...['funding-source', 'funding-destination', 'funding-memo'].map((id) => screen.queryByTestId(id) !== null),
    screen.queryByRole('button', { name: 'Copy amount due' }) !== null,
  ];
  const TRANSFER = [true, true, true, true];
  const NO_TRANSFER = [false, false, false, false];
  /** What must stay on the panel whatever is held or running: the lookup, the hash field with Verify, and what is due. */
  const staysOnThePanel = (due = '6 XLM') => {
    expect(screen.getByTestId('deposit-scan')).toBeInTheDocument();
    expect(screen.getByTestId('deposit-hash-input')).toBeInTheDocument();
    expect(screen.getByTestId('deposit-hash-submit')).toBeInTheDocument();
    expect(screen.getByTestId('funding-amount-due')).toHaveTextContent(due);
    expect(screen.getByTestId('funding-network')).toBeInTheDocument(); // which network it all is on
  };

  beforeEach(() => {
    forgetPaymentLocksForTest();
    mocks.sendPreparedXlm.mockReset();
    mocks.wallet.publicKey = HOST;
    storePendingDeposit('proj_1', null);
    sessionStorage.clear();
    mockApi({});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('name the one wallet that counts, with its whole address, above everything that is copied', () => {
    renderPanel();
    const source = screen.getByTestId('funding-source');
    expect(source).toHaveTextContent(SOURCE);
    for (const id of ['funding-network', 'funding-destination', 'funding-memo', 'funding-amount-due']) {
      expect(source.compareDocumentPosition(screen.getByTestId(id)) & Node.DOCUMENT_POSITION_FOLLOWING, id).toBeTruthy();
    }
    expect(screen.queryByText(CHECK_FIRST)).toBeNull();
    staysOnThePanel();
  });

  it('are not shown when nothing is due', () => {
    renderPanel(makeFunding({ funded: 6 }));
    expect(screen.getByTestId('funding-status')).toHaveTextContent('Funded');
    expect(shown()).toEqual(NO_TRANSFER);
    expect(screen.queryByText(CHECK_FIRST)).toBeNull();
    staysOnThePanel('0 XLM');
  });

  it.each([
    ['held', { hash: TX_HASH, validUntil: Date.now() + 60_000 }],
    ['past its time limit and not found', { hash: TX_HASH, validUntil: Date.now() - 60_000, unresolved: true as const }],
  ])('are not shown while a payment is %s: Check again comes first', (_state, held) => {
    storePendingDeposit('proj_1', held);
    renderPanel();
    expect(shown()).toEqual(NO_TRANSFER);
    expect(screen.getByText(CHECK_FIRST)).toBeInTheDocument();
    expect(screen.getByTestId('deposit-check-again')).toBeInTheDocument();
    staysOnThePanel();
  });

  it('are not shown while the panel is busy, and are back once the wallet has declined', async () => {
    let decline!: (reason: Error) => void;
    mocks.sendPreparedXlm.mockImplementation(walletSigns({ wallet: () => new Promise((_resolve, reject) => (decline = reject)) }));
    renderPanel();
    expect(shown()).toEqual(TRANSFER);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toHaveTextContent('Waiting for approval in your wallet…'));
    expect(shown()).toEqual(NO_TRANSFER);
    staysOnThePanel();
    await act(async () => decline(new WalletProblemError({ kind: 'rejected', message: 'declined' })));
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toHaveTextContent('Fund with wallet'));
    expect(shown()).toEqual(TRANSFER);
  });

  it('are not shown while it is unknown whether an earlier payment arrived, and are back once Check again found none', async () => {
    mockApi({
      [PREPARE]: refused(502, 'horizon_unavailable'),
      [RECONCILE]: looked(),
      'POST /api/qr/projects/proj_1/deposits/scan': { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } },
    });
    renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await screen.findByTestId('deposit-recheck');
    expect(shown()).toEqual(NO_TRANSFER);
    expect(screen.getByText(CHECK_FIRST)).toBeInTheDocument();
    staysOnThePanel();
    await userEvent.click(screen.getByTestId('deposit-recheck'));
    await screen.findByText(/No earlier payment for this project was found on Stellar/);
    expect(shown()).toEqual(TRANSFER);
    expect(screen.queryByText(CHECK_FIRST)).toBeNull();
  });

  it.each([
    ['is on Stellar and could not be matched (it needs support)', refused(502, 'attempt_unverifiable'), /could not match it to this project/],
    ['has passed its time limit and is being looked for', refused(409, 'payment_expired'), /NovaGift is checking on Stellar whether it arrived/],
  ])('are not shown while a payment prepared earlier %s; no Check again is named, for none is offered', async (_state, refusal, said) => {
    mockApi({ [PREPARE]: refusal });
    renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(said);
    expect(shown()).toEqual(NO_TRANSFER);
    expect(screen.queryByText(CHECK_FIRST)).toBeNull();
    staysOnThePanel();
    // The next press gets a payment: what became of the earlier one is settled.
    mockApi({});
    mocks.sendPreparedXlm.mockRejectedValue(new WalletProblemError({ kind: 'rejected', message: 'declined' }));
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await screen.findByText(/You declined the payment in your wallet/);
    expect(shown()).toEqual(TRANSFER);
  });

  it('stay where NovaGift cannot read the wallet far enough back: no payment is known there, and a transfer is the one way left', async () => {
    mockApi({ [PREPARE]: refused(409, 'history_unreachable') });
    renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(/cannot read far enough back/);
    expect(shown()).toEqual(TRANSFER);
  });

  it('are not shown once the server says that the event takes no more funding', async () => {
    mockApi({ [PREPARE]: refused(409, 'not_eligible', { reason: 'event_ended' }) });
    renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(/This event has ended/);
    expect(shown()).toEqual(NO_TRANSFER);
    expect(screen.queryByText(CHECK_FIRST)).toBeNull(); // there is no transfer to make after it either
    staysOnThePanel();
  });

  it('nor when Check again then finds a payment of part of it: the event stays closed, whatever is still due', async () => {
    mockApi({
      [PREPARE]: refused(409, 'not_eligible', { reason: 'event_ended' }),
      [RECONCILE]: looked({ ...makeFunding({ funded: 3 }) }, { recorded: 1 }),
    });
    renderPanel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await userEvent.click(await screen.findByTestId('deposit-recheck'));
    await screen.findByText('Found and recorded a payment for this event.');
    expect(screen.queryByTestId('deposit-recheck')).toBeNull();
    expect(shown()).toEqual(NO_TRANSFER);
  });
});

// Ninth review, S15. The server counts everything that ever came in, also what the host has requested back since.
describe('what the panel says is in the project (review 9, S15)', () => {
  /** `funded` in and `refunded` of it requested back, of the 6 XLM: what is due is counted from what is left, as the server does. */
  const figures = (funded: number, refunded: number) => {
    const due = (BigInt(6 - funded + refunded) * 10_000_000n).toString();
    const base = makeFunding({ funded, refunded });
    return { ...base, shortfallAtomic: due, isFullyFunded: due === '0', deposit: { ...base.deposit!, amountDueAtomic: due } };
  };
  beforeEach(() => {
    storePendingDeposit('proj_1', null);
    mockApi({});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [6, 6, 'Not funded', 'Budget 6 XLM · verified deposits 6 XLM · refunds requested 6 XLM · credited now 0 XLM', '6 XLM'],
    [6, 2, 'Partially funded', 'Budget 6 XLM · verified deposits 6 XLM · refunds requested 2 XLM · credited now 4 XLM', '2 XLM'],
    [3, 0, 'Partially funded', 'Budget 6 XLM · verified deposits 3 XLM', '3 XLM'],
    [0, 0, 'Not funded', 'Budget 6 XLM · verified deposits 0 XLM', '6 XLM'],
  ])('%i XLM in and %i XLM requested back: %s', (funded, refunded, status, line, due) => {
    renderPanel(figures(funded, refunded));
    expect(screen.getByTestId('funding-status')).toHaveTextContent(status);
    expect(screen.getByText(/^Budget/)).toHaveTextContent(new RegExp(`^${line}$`));
    expect(screen.getByTestId('funding-amount-due')).toHaveTextContent(due);
  });
});
