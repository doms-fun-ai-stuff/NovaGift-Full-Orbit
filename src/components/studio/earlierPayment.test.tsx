/**
 * Defect D1: a payment that reached Stellar from another browser or device (so this one holds no record of it)
 * must never be asked for again. Before the wallet is asked, the server looks on Stellar for it while it prepares
 * and reserves the payment (POST /deposits/prepare, the deposit reservation): found, it is recorded and the wallet
 * is not asked; while the server looks, the page says so and nothing is paid; when the look cannot be completed
 * nothing is paid and Check again is offered. Until the reservation these cases ran on the browser's own look
 * (the deposit scan); each now proves the same outcome through the server's answer. Check again asks the server
 * to look without reserving anything (POST /deposits/reconcile).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { HOST, makeFunding, mockApi as mockAllApis, requestsOf, TX_HASH } from '@/test/apiMocks';
import { earlierFound, historyIncomplete, looked, lookThrottled, PREPARE, prepared, RECONCILE, walletSigns } from '@/test/preparedDeposit';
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
import { withStop } from '@/lib/formatTime';

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const render = (ui: ReactElement) => rtlRender(ui, { wrapper });
const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
const SCAN = 'POST /api/qr/projects/proj_1/deposits/scan';
const NEW_HASH = 'e'.repeat(64);

/** The server's answers when it is asked to prepare the payment (it looks on Stellar while it does). */
const nothing = prepared(NEW_HASH); // no earlier payment: the payment is reserved
const foundInFull = earlierFound(makeFunding({ funded: 6 }));
const foundPart = earlierFound(makeFunding({ funded: 4 }));
const stillReading = historyIncomplete; // the wallet's history is not read to the present yet
const horizonDown = { status: 502, body: { error: 'horizon_unavailable', message: 'Could not read the Stellar network; nothing was recorded' } };
const newRecorded = {
  body: { deposit: { ...makeFunding({ funded: 6 }).deposits[0], txHash: NEW_HASH }, funding: makeFunding({ funded: 6 }), alreadyRecorded: false },
};

type Answer = Parameters<typeof mockAllApis>[0][string];
/**
 * The recorded funding still says 6 XLM is due (the payment made elsewhere was never recorded); the server answers
 * the prepare request as given and, when a test presses Check again, the look (reconcile) as given.
 */
const mockApi = (prepare: Answer, look?: Answer) =>
  mockAllApis({
    ['GET /accounts/' + HOST]: { body: {} },
    [FUNDING]: { body: { funding: makeFunding() } },
    [DEPOSITS]: newRecorded,
    [PREPARE]: prepare,
    ...(look ? { [RECONCILE]: look } : {}),
    // Check again that finds nothing also asks the scan by memo, which sees payments from other wallets.
    [SCAN]: { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } },
  });
const keys = (api: ReturnType<typeof mockAllApis>) =>
  requestsOf(api).map((r) => r.key).filter((k) => !k.startsWith('GET /accounts/'));
const prepares = (api: ReturnType<typeof mockAllApis>) => keys(api).filter((k) => k === PREPARE).length;
const looks = (api: ReturnType<typeof mockAllApis>) => keys(api).filter((k) => k === RECONCILE).length;
/** Holds the server's answers to prepare requests until release(): a slow Horizon behind the server, or a slow network. */
function slow(api: ReturnType<typeof mockAllApis>) {
  const answer = api.getMockImplementation()!;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  api.mockImplementation(async (input, init) => {
    if (String(input).endsWith('/deposits/prepare')) await held;
    return answer(input, init);
  });
  return release;
}

const CANNOT_CHECK =
  'NovaGift could not check Stellar for an earlier payment, so your wallet was not asked. A payment you already approved may still be on its way. Press Check again in a moment.';
const STILL_READING = (subject: string) =>
  `NovaGift is still reading this wallet's earlier payments on Stellar, to be sure this ${subject} is not paid twice, so your wallet was not asked. Press Check again in a moment.`;

function studio(onRecorded = vi.fn()) {
  const view = render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={onRecorded} />);
  return { onRecorded, ...view };
}

describe('before the wallet is asked, NovaGift looks on Stellar for an earlier payment (defect D1)', () => {
  beforeEach(() => {
    mocks.sendPreparedXlm.mockReset();
    // The wallet signs the prepared payment and it lands, whenever it is asked.
    mocks.sendPreparedXlm.mockImplementation(walletSigns());
    mocks.wallet.publicKey = HOST;
    localStorage.clear();
    sessionStorage.clear();
    storePendingDeposit('proj_1', null);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('Studio: a payment made in another browser is found and recorded, and the wallet is asked 0 times', async () => {
    const api = mockApi(foundInFull);
    const { onRecorded } = studio();
    expect(readPendingDeposit('proj_1')).toBeNull(); // this browser holds no record of the first payment
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(
      await screen.findByText('A payment for this project was already on Stellar. It is recorded now, and your wallet was not asked to pay again.'),
    ).toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(keys(api)).toEqual([FUNDING, PREPARE]); // nothing was signed or submitted
    expect(screen.queryByTestId('funding-error')).not.toBeInTheDocument();
  });

  it('front door: the payment step that opens by itself finds it too, asks the wallet 0 times and lets the gift go on', async () => {
    const api = mockApi(foundInFull);
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={onPaid} />);
    await waitFor(() => expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(await screen.findByTestId('gift-pay-notice')).toHaveTextContent(
      'A payment for this gift was already on Stellar. It is recorded now, and your wallet was not asked to pay again.',
    );
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(keys(api)).toEqual([FUNDING, PREPARE]);
  });

  it('front door: the sender\'s own press on the payment button is checked the same way', async () => {
    mockApi(foundInFull);
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={onPaid} />);
    await userEvent.click(screen.getByTestId('gift-pay'));
    await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('nothing on Stellar (the first payment never left): the look comes first, then the wallet is asked exactly once', async () => {
    const api = mockApi(nothing);
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-verified')).toHaveTextContent(NEW_HASH);
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(mocks.sendPreparedXlm.mock.calls[0][1]).toMatchObject({ amount: '6', memo: 'NG-ABCDEFGHIJ' });
    // The server is asked before the wallet, and once more after it, before the payment is submitted.
    expect(keys(api)).toEqual([FUNDING, PREPARE, PREPARE, DEPOSITS]);
    expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });

  it('an earlier payment that covers only part: it is recorded, the rest due is shown, and the wallet waits for the next press', async () => {
    mockApi(foundPart);
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(
      'An earlier payment for this project was already on Stellar and is recorded now. 2 XLM is still due, so your wallet was not asked. Check the amount and press again.',
    );
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ shortfallAtomic: makeFunding({ funded: 4 }).shortfallAtomic }));
  });

  // Until the reservation the browser waited out the scan's 15-second pace here and said so. The server now looks
  // itself, inside the prepare request, so there is no pace to wait for: what stays is that a look that takes time
  // is waited for on screen, and that the wallet is never asked meanwhile.
  it('a look that takes a while is waited out and said, never skipped: 0 wallet requests when the payment is then found', async () => {
    const api = mockApi(foundInFull);
    const answerNow = slow(api);
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toHaveTextContent('Checking for an earlier payment…'));
    expect(screen.getByTestId('funding-progress')).toHaveTextContent('Before your wallet is asked, NovaGift looks on Stellar for a payment already made for this event.');
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
    expect(prepares(api)).toBe(1); // still waiting for the one answer
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    answerNow();
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(prepares(api)).toBe(1);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('a look that takes a while and then finds nothing: the wallet is asked once, after the answer', async () => {
    const api = mockApi(nothing);
    const answerNow = slow(api);
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(prepares(api)).toBe(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    answerNow();
    expect(await screen.findByTestId('funding-verified')).toBeInTheDocument();
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(keys(api)).toEqual([FUNDING, PREPARE, PREPARE, DEPOSITS]);
    expect(screen.getByTestId('fund-with-wallet')).not.toHaveTextContent('Checking for an earlier payment…'); // the wait is no longer on screen
  });

  // Review B6. The server paces its look (429 look_throttled, with the wait). The cases this file had for the scan's
  // pace before the reservation, on the server's answer: the wait is spent on screen, once; never skipped.
  it('a look the server puts off (it looked a moment ago) is waited out and said, never skipped: 0 wallet requests when the payment is then found', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi([lookThrottled(7), foundInFull]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { onRecorded } = studio();
    await user.click(screen.getByTestId('fund-with-wallet'));
    expect(
      await screen.findByText(
        'NovaGift looked for payments for this project a moment ago and is looking once more. This takes about 7 seconds, and your wallet is not asked meanwhile.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    expect(screen.getByTestId('fund-with-wallet')).toHaveTextContent('Checking for an earlier payment…');
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(prepares(api)).toBe(1); // still waiting: the server said 7 seconds
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(prepares(api)).toBe(2);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('a look that is put off and then finds nothing: the wallet is asked once, after the wait', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi([lookThrottled(7), nothing]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    studio();
    await user.click(screen.getByTestId('fund-with-wallet'));
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(await screen.findByTestId('funding-verified')).toBeInTheDocument();
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(keys(api)).toEqual([FUNDING, PREPARE, PREPARE, PREPARE, DEPOSITS]); // put off, released, asked again after the wallet
    expect(screen.queryByText(/is looking once more/)).not.toBeInTheDocument(); // the wait is no longer on screen
  });

  it('a look the server puts off twice is given up after the one wait: nothing is paid, Check again is offered', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi(lookThrottled(5));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    studio();
    await user.click(screen.getByTestId('fund-with-wallet'));
    await screen.findByText(/is looking once more/);
    await act(() => vi.advanceTimersByTimeAsync(5_500));
    await waitFor(() => expect(screen.getByTestId('funding-error')).toHaveTextContent(CANNOT_CHECK));
    expect(prepares(api)).toBe(2);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(screen.getByTestId('deposit-recheck')).toHaveTextContent('Check again');
    expect(screen.queryByText(/is looking once more/)).not.toBeInTheDocument();
  });

  it('Check again that the server puts off says it is looking once more and that the wallet is not asked, then says what it found', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi(horizonDown, [lookThrottled(6), looked()]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    studio();
    await user.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(screen.getByTestId('funding-error')).toHaveTextContent(CANNOT_CHECK));
    await user.click(screen.getByTestId('deposit-recheck'));
    expect(
      await screen.findByText('NovaGift looked for payments for this project a moment ago and is looking once more. This takes about 6 seconds, and your wallet is not asked meanwhile.'),
    ).toBeInTheDocument();
    expect(looks(api)).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(6_500));
    expect(await screen.findByText('No earlier payment for this project was found on Stellar. You can pay now.')).toBeInTheDocument();
    expect(looks(api)).toBe(2);
    expect(prepares(api)).toBe(1);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('front door: the payment step that opens by itself says the same wait for the gift, then asks the wallet once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi([lookThrottled(7), nothing]);
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={onPaid} />);
    expect(await screen.findByTestId('gift-pay-notice')).toHaveTextContent(
      'NovaGift looked for payments for this gift a moment ago and is looking once more. This takes about 7 seconds, and your wallet is not asked meanwhile.',
    );
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(7_500));
    await waitFor(() => expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(prepares(api)).toBe(3);
  });

  it('a look that never answers is given up after 30 seconds: nothing is paid, Check again is offered', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi(nothing);
    const answer = api.getMockImplementation()!;
    api.mockImplementation((input, init) => (String(input).endsWith('/deposits/prepare') ? new Promise<Response>(() => {}) : answer(input, init)));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    studio();
    await user.click(screen.getByTestId('fund-with-wallet'));
    await act(() => vi.advanceTimersByTimeAsync(29_000));
    expect(screen.queryByTestId('funding-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    await waitFor(() => expect(screen.getByTestId('funding-error')).toHaveTextContent(CANNOT_CHECK));
    expect(prepares(api)).toBe(1);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(screen.getByTestId('deposit-recheck')).toHaveTextContent('Check again');
  });

  it.each([
    ['Stellar cannot be read (502)', horizonDown],
    ['the server fails (500)', { status: 500, body: { error: 'internal_server_error' } }],
    ['the connection drops', () => { throw new TypeError('Failed to fetch'); }],
    ['a general request limit answers (429)', { status: 429, body: { error: 'rate_limited' } }],
  ])('when %s the wallet is not asked: a payment may be on its way, and Check again finds it', async (_name, failure) => {
    const api = mockApi(failure, looked(makeFunding({ funded: 6 }), { recorded: 1 }));
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(CANNOT_CHECK);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(onRecorded).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toBeNull();
    await userEvent.click(screen.getByTestId('deposit-recheck'));
    expect(await screen.findByText('Found and recorded a payment for this event.')).toBeInTheDocument();
    expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(screen.queryByTestId('deposit-recheck')).not.toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    // The press asked the server to prepare; Check again asked it only to look.
    expect(keys(api)).toEqual([FUNDING, PREPARE, RECONCILE]);
  });

  it('front door: a look that fails stops the payment that opens by itself; Check again finds nothing, then one press pays once', async () => {
    const api = mockApi([horizonDown, nothing], looked());
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={onPaid} />);
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(CANNOT_CHECK);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('gift-pay-recheck'));
    expect(await screen.findByTestId('gift-pay-notice')).toHaveTextContent('No earlier payment for this gift was found on Stellar. You can pay now.');
    expect(screen.queryByTestId('gift-pay-recheck')).not.toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled(); // Check again never asks the wallet
    // The press pays at once: there is no pace to wait for any more, the server looks again inside the request.
    await userEvent.click(screen.getByTestId('gift-pay'));
    await waitFor(() => expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    // The failed look, Check again (a look and the scan by memo), then the press: what is due, the server before the wallet and after it, the record.
    expect(keys(api)).toEqual([FUNDING, PREPARE, RECONCILE, SCAN, FUNDING, PREPARE, PREPARE, DEPOSITS]);
  });

  it('Check again while another window holds the reservation: it says a payment is in progress and until when, asks nothing and reserves nothing', async () => {
    const until = new Date(Date.now() + 80_000).toISOString();
    const api = mockApi(horizonDown, looked(makeFunding(), { attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until, mine: false } }));
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await userEvent.click(await screen.findByTestId('deposit-recheck'));
    await waitFor(() =>
      expect(screen.getByTestId('funding-error')).toHaveTextContent(
        `A payment for this project is already in progress, so your wallet was not asked. It was prepared in another window, on another device or before this page was loaded, and can be completed until ${withStop(new Date(Date.parse(until)).toLocaleTimeString())} If it is not completed, press again about ten seconds after that, or press Check again now.`,
      ),
    );
    expect(screen.getByTestId('deposit-recheck'), 'the payment may arrive any moment: Check again, which the sentence names, stays').toHaveTextContent('Check again');
    expect(screen.queryByText(/You can pay now/)).not.toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: false }));
    expect(keys(api)).toEqual([FUNDING, PREPARE, RECONCILE]);
  });

  it("Check again while this window's own earlier payment is past its time limit and not yet proven expired: it says NovaGift is confirming that, and Check again stays", async () => {
    const mine = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(Date.now() - 2_000).toISOString(), mine: true, pastLimit: true };
    const api = mockApi(horizonDown, [looked(makeFunding(), { attempt: mine }), looked()]);
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await userEvent.click(await screen.findByTestId('deposit-recheck'));
    await waitFor(() =>
      expect(screen.getByTestId('funding-error')).toHaveTextContent(
        "The earlier payment's time limit has passed, and NovaGift is checking on Stellar whether it was made. This takes a few seconds: press Check again in a moment.",
      ),
    );
    expect(screen.queryByText(/You can pay now/)).not.toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    // A few seconds later the ledger has proven it: Check again now says it can be paid, and goes away.
    await waitFor(() => expect(screen.getByTestId('deposit-recheck')).toBeEnabled());
    await userEvent.click(screen.getByTestId('deposit-recheck'));
    expect(await screen.findByText('No earlier payment for this project was found on Stellar. You can pay now.')).toBeInTheDocument();
    expect(screen.queryByTestId('deposit-recheck')).not.toBeInTheDocument();
    expect(keys(api)).toEqual([FUNDING, PREPARE, RECONCILE, RECONCILE, SCAN]);
  });

  it('Check again while this wallet is paying another project: the sentence the pay button shows for it, and Check again stays', async () => {
    mockApi(horizonDown, looked(makeFunding(), { otherProjectId: 'proj_2' }));
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await userEvent.click(await screen.findByTestId('deposit-recheck'));
    await waitFor(() =>
      expect(screen.getByTestId('funding-error')).toHaveTextContent(
        'A payment from this wallet for another project is already in progress, so your wallet was not asked. Finish that payment first, or press again in a few minutes.',
      ),
    );
    expect(screen.getByTestId('deposit-recheck')).toBeEnabled();
    expect(screen.queryByText(/You can pay now/)).not.toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  // Review B9: long past its limit and still not settled is said plainly, with what to do, and Check again stays.
  it('Studio: a reservation more than ten minutes past its limit: the panel says NovaGift could not confirm it was never made, points to the hash field, and keeps Check again', async () => {
    const longPast = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(Date.now() - 11 * 60_000).toISOString() };
    const api = mockApi({ status: 409, body: { error: 'funding_in_progress', message: 'server words', attempt: longPast } }, looked(makeFunding(), { attempt: { ...longPast, mine: false, pastLimit: true } }));
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    const SENTENCE =
      "NovaGift could not confirm on Stellar that the earlier payment for this project was never made, more than ten minutes after its time limit. Until that is settled, nothing more can be prepared for this project from this wallet. If you did pay, paste that payment's transaction hash above to verify it. If you did not, contact NovaGift support. Check again looks on Stellar once more.";
    await waitFor(() => expect(screen.getByTestId('funding-error')).toHaveTextContent(SENTENCE));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('deposit-recheck'));
    await waitFor(() => expect(looks(api)).toBe(1));
    await waitFor(() => expect(screen.getByTestId('funding-error')).toHaveTextContent(SENTENCE));
    expect(screen.getByTestId('deposit-recheck'), 'Check again stays').toHaveTextContent('Check again');
    expect(prepares(api)).toBe(1);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('front door: the same for a gift, pointing to Studio for the hash, with Check again kept', async () => {
    const longPast = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(Date.now() - 11 * 60_000).toISOString() };
    mockApi({ status: 409, body: { error: 'funding_in_progress', message: 'server words', attempt: longPast } });
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={vi.fn()} />);
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(
      "NovaGift could not confirm on Stellar that the earlier payment for this gift was never made, more than ten minutes after its time limit. Until that is settled, nothing more can be prepared for this gift from this wallet. If you did pay, open this gift under Studio projects and paste that payment's transaction hash there to verify it. If you did not, contact NovaGift support. Check again looks on Stellar once more.",
    );
    expect(screen.getByTestId('gift-pay-recheck')).toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  // An event that has ended (the host's End) is no longer offered a payment (409 not_eligible, reason event_ended).
  it('Studio: an ended event: the panel says so in one sentence, asks no wallet and offers Check again, which still finds a payment', async () => {
    const api = mockApi({ status: 409, body: { error: 'not_eligible', reason: 'event_ended', message: 'server words' } }, looked(makeFunding({ funded: 6 }), { recorded: 1 }));
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(
      'This event has ended, so no payment was prepared and your wallet was not asked. A payment you already made is still found by Check again.',
    );
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('deposit-recheck'));
    expect(await screen.findByText('Found and recorded a payment for this event.')).toBeInTheDocument();
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(keys(api)).toEqual([FUNDING, PREPARE, RECONCILE]);
  });

  it('front door: an ended gift: the payment step says so, asks no wallet and offers Check again', async () => {
    mockApi({ status: 409, body: { error: 'not_eligible', reason: 'event_ended', message: 'server words' } });
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={onPaid} />);
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(
      'This gift has ended, so no payment was prepared and your wallet was not asked. A payment you already made is still found by Check again.',
    );
    expect(screen.getByTestId('gift-pay-recheck')).toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(onPaid).not.toHaveBeenCalled();
  });

  it('Studio: an ended event met after the wallet approved: nothing is sent, and the panel says the approved payment was not sent', async () => {
    mockApi([nothing, { status: 409, body: { error: 'not_eligible', reason: 'event_ended', message: 'server words' } }]);
    let submitted = false;
    mocks.sendPreparedXlm.mockImplementation(walletSigns({ submit: () => (submitted = true) }));
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(
      'This event has ended, so the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it).',
    );
    expect(submitted).toBe(false);
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('a look that fails twice keeps refusing: the wallet is never the fallback', async () => {
    mockApi(horizonDown, horizonDown);
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(CANNOT_CHECK);
    await userEvent.click(screen.getByTestId('deposit-recheck'));
    await waitFor(() => expect(screen.getByTestId('deposit-recheck')).toBeEnabled());
    await waitFor(() => expect(screen.getByTestId('funding-error')).toHaveTextContent(CANNOT_CHECK));
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toBeEnabled());
    await waitFor(() => expect(screen.getByTestId('funding-error')).toHaveTextContent(CANNOT_CHECK));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  // Rewritten for the deposit reservation (it was rewritten once before, for review P5). An incomplete look is the
  // server's history_incomplete now, and the owner's rule is that it authorizes nothing by any control: the separate
  // "I have not paid yet: ask my wallet" decision is gone. Only a complete history lets the wallet be asked.
  it('a history the server has not read to the end says so and asks nothing; no button pays past it, and a complete history then pays once', async () => {
    const api = mockApi([stillReading, stillReading, nothing], stillReading);
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(STILL_READING('project'));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(screen.getByTestId('deposit-recheck')).toHaveTextContent('Check again');
    expect(screen.queryByTestId('deposit-pay-unchecked'), 'there is no control that pays without the check').not.toBeInTheDocument();
    expect(screen.queryByText(/I have not paid yet/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(prepares(api)).toBe(2));
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toBeEnabled());
    expect(screen.getByTestId('funding-error')).toHaveTextContent(STILL_READING('project'));
    expect(mocks.sendPreparedXlm, 'pressing again is not a decision').not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('deposit-recheck'));
    await waitFor(() => expect(looks(api)).toBe(1));
    await waitFor(() => expect(screen.getByTestId('deposit-recheck')).toBeEnabled());
    expect(prepares(api), 'Check again prepares nothing').toBe(2);
    expect(screen.getByTestId('funding-error')).toHaveTextContent(STILL_READING('project'));
    expect(mocks.sendPreparedXlm, 'Check again never asks the wallet').not.toHaveBeenCalled();
    // The server has read the whole history: the same button pays, once.
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-verified')).toBeInTheDocument();
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('deposit-recheck')).not.toBeInTheDocument();
  });

  it('a history the server cannot read at all: nothing is asked, no Check again is offered, and the page points to the transaction hash', async () => {
    mockApi({ status: 409, body: { error: 'history_unreachable' } });
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(
      "NovaGift cannot read far enough back in this wallet's earlier payments on Stellar to be sure this project is not paid twice, so this cannot be checked here and your wallet was not asked. If you have already paid, paste that payment's transaction hash above to record it.",
    );
    expect(screen.queryByTestId('deposit-recheck')).not.toBeInTheDocument();
    expect(screen.queryByTestId('deposit-pay-unchecked')).not.toBeInTheDocument();
    expect(screen.getByTestId('deposit-hash-input')).toBeVisible();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('a payment in progress in another window or on another device: nothing is asked, and the page says until when it can be completed', async () => {
    const until = new Date(Date.now() + 90_000).toISOString();
    mockApi({ status: 409, body: { error: 'funding_in_progress', attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until } } });
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(
      `A payment for this project is already in progress, so your wallet was not asked. It was prepared in another window, on another device or before this page was loaded, and can be completed until ${withStop(new Date(Date.parse(until)).toLocaleTimeString())} If it is not completed, press again about ten seconds after that, or press Check again now.`,
    );
    expect(screen.getByTestId('deposit-recheck'), 'Check again is offered: that payment may have arrived already').toHaveTextContent('Check again');
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  // Follow-up F1: inside the other window's time limit the server may say "in progress" without a look on Stellar, also
  // when that payment has arrived. Check again asks it to look, and finds it.
  it('Studio: Check again after "a payment is in progress" finds the payment that has landed and says so; the wallet is asked 0 times', async () => {
    const until = new Date(Date.now() + 90_000).toISOString();
    const api = mockApi(
      { status: 409, body: { error: 'funding_in_progress', attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until } } },
      looked(makeFunding({ funded: 6 }), { recorded: 1 }),
    );
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await userEvent.click(await screen.findByTestId('deposit-recheck'));
    expect(await screen.findByText('Found and recorded a payment for this event.')).toBeInTheDocument();
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(screen.queryByTestId('deposit-recheck')).not.toBeInTheDocument();
    expect(screen.queryByTestId('funding-error')).not.toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(keys(api)).toEqual([FUNDING, PREPARE, RECONCILE]);
  });

  it('front door: the gift page offers Check again on "a payment is in progress" too; it finds the landed payment and the gift goes on, with 0 wallet requests', async () => {
    const until = new Date(Date.now() + 90_000).toISOString();
    const api = mockApi(
      { status: 409, body: { error: 'funding_in_progress', attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until } } },
      looked(makeFunding({ funded: 6 }), { recorded: 1 }),
    );
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={onPaid} />);
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(
      `A payment for this gift is already in progress, so your wallet was not asked. It was prepared in another window, on another device or before this page was loaded, and can be completed until ${withStop(new Date(Date.parse(until)).toLocaleTimeString())} If it is not completed, press again about ten seconds after that, or press Check again now.`,
    );
    expect(onPaid).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('gift-pay-recheck'));
    await waitFor(() => expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(keys(api)).toEqual([FUNDING, PREPARE, RECONCILE]);
  });

  it('front door: Check again when nothing has landed says the payment is still in progress until that time, and stays', async () => {
    const until = new Date(Date.now() + 90_000).toISOString();
    const held = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until };
    const api = mockApi({ status: 409, body: { error: 'funding_in_progress', attempt: held } }, looked(makeFunding(), { attempt: { ...held, mine: false } }));
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={onPaid} />);
    await userEvent.click(await screen.findByTestId('gift-pay-recheck'));
    await waitFor(() => expect(looks(api)).toBe(1));
    await waitFor(() => expect(screen.getByTestId('gift-pay')).toBeEnabled());
    expect(screen.getByTestId('gift-pay-error')).toHaveTextContent(new RegExp('^A payment for this gift is already in progress, so your wallet was not asked\\..* can be completed until .*\\. If it is not completed, press again about ten seconds after that, or press Check again now\\.$'));
    expect(screen.getByTestId('gift-pay-recheck')).toBeInTheDocument();
    expect(onPaid, 'the gift is not paid for, so it does not go on').not.toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(prepares(api)).toBe(1);
  });

  // A payment with the memo from another wallet is the server's to judge now (it never counts it while it prepares),
  // so the browser sees an ordinary prepared payment: the owner is not stopped.
  // What this case can still show in the browser is only its second half: when the server releases a payment, the
  // owner's wallet is asked exactly once. That a payment carrying the memo from another wallet does not count, and
  // so does not stop the release, is now decided on the server, which no longer tells the page that it saw one
  // (before the reservation the scan's answer did, with refused: 1). The server half proves it:
  // server/src/__tests__/deposit-history.test.ts, "counts only what the deposit rules accept: the owner's single
  // native payment to the distribution account under the memo" (the look reads the owner's own history and records
  // only what the deposit rules accept; a payment whose source is not the owner is refused by them as
  // deposit_wrong_source, server/src/lib/funding.ts). Look for a missing payment still reports such a payment to
  // the page: depositLock.test.tsx, "says a payment with the memo from another wallet cannot be counted".
  it('a payment with the memo from another wallet cannot count, so it does not stop the owner paying once', async () => {
    mockApi(nothing);
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-verified')).toBeInTheDocument();
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
  });

  it('a top-up: the deposit already recorded is not mistaken for a new one, and the rest is paid once', async () => {
    const half = makeFunding({ funded: 3 }); // 3 of 6 XLM recorded earlier; 3 XLM is due
    const api = mockAllApis({
      ['GET /accounts/' + HOST]: { body: {} },
      [FUNDING]: { body: { funding: half } },
      [PREPARE]: prepared(NEW_HASH, half),
      [DEPOSITS]: newRecorded,
    });
    render(<FundingPanel projectId="proj_1" funding={half} ownerWallet={HOST} onRecorded={vi.fn()} />);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-verified')).toBeInTheDocument();
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(mocks.sendPreparedXlm.mock.calls[0][1]).toMatchObject({ amount: '3' });
    expect(requestsOf(api).filter((r) => r.key === PREPARE).map((r) => r.body)).toEqual([{ expectedDueAtomic: '30000000' }, { expectedDueAtomic: '30000000' }]);
    expect(keys(api)).toEqual([FUNDING, PREPARE, PREPARE, DEPOSITS]);
  });

  it('two tabs: a payment signed in the other tab while this one waits stops this one, with 0 wallet requests here', async () => {
    const api = mockApi(nothing);
    const answerNow = slow(api);
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(prepares(api)).toBe(1));
    // The other tab signs its payment now (the record is shared through storage).
    act(() => storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() + 120_000 }));
    answerNow();
    await waitFor(() =>
      expect(screen.getByTestId('funding-error')).toHaveTextContent('An earlier payment is still being confirmed. Check it first; it will not be paid twice.'),
    );
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: TX_HASH });
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
  });

  it('leaving the page while the look waits: the wallet is not opened behind the sender\'s back', async () => {
    const api = mockApi(nothing);
    const answerNow = slow(api);
    const { unmount } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(prepares(api)).toBe(1));
    unmount();
    answerNow();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(prepares(api)).toBe(1);
    expect(keys(api)).not.toContain(DEPOSITS);
  });

  it('a double click runs one look and one payment', async () => {
    const api = mockApi(nothing);
    studio();
    const fund = screen.getByTestId('fund-with-wallet');
    act(() => {
      fund.click();
      fund.click();
    });
    expect(await screen.findByTestId('funding-verified')).toBeInTheDocument();
    expect(keys(api), 'one press: what is due, the server before the wallet and after it, the record').toEqual([FUNDING, PREPARE, PREPARE, DEPOSITS]);
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
  });
});
