/**
 * A payment NovaGift prepared for an event and that is not settled yet can still arrive, whoever prepared it. So, from the
 * look (Check again) that names it until a later look that names nothing:
 *   - the panel says what that look said, also when the press that made it is over, the page read the event again, or the
 *     event has ended;
 *   - nobody is told how to pay by hand, and there is one Check again;
 *   - this window's own payment is handed to the wallet again by the pay button, and so is made once.
 * The same holds for a payment prepared in this tab before the page was loaded again (the last part).
 * And what a wallet approved is not sent once the page knows that funding is closed or that nothing is due any more.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { HOST, makeFunding, mockApi, requestsOf, TX_HASH } from '@/test/apiMocks';
import { looked, PREPARE, prepared, RECONCILE, refused, walletSigns } from '@/test/preparedDeposit';
import type { Funding } from '@/api/funding.api';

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

import { GiftPayment } from '@/components/gift/GiftPayment';
import { WalletProblemError } from '@/lib/wallet/walletProblems';
import { PaymentSubmitError } from '@/services/xlm';
import { FundingPanel } from './FundingPanel';
import { forgetPaymentLocksForTest } from './paymentLock';
import { readPendingDeposit, storePendingDeposit } from './pendingDeposit';
import { useEventDeposit } from './useEventDeposit';
import { withStop } from '@/lib/formatTime';

const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
const SCAN = 'POST /api/qr/projects/proj_1/deposits/scan';
const TRANSFER = ['funding-destination', 'funding-memo', 'funding-source', 'funding-second-way'];
const NOT_SENT = 'the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it).';

type Routes = Parameters<typeof mockApi>[0];
const unavailable = refused(502, 'horizon_unavailable');
const paid = { body: { deposit: makeFunding({ funded: 6 }).deposits[0], funding: makeFunding({ funded: 6 }), alreadyRecorded: false } };
const api = (routes: Routes) =>
  mockApi({
    ['GET /accounts/' + HOST]: { body: {} },
    [FUNDING]: { body: { funding: makeFunding() } },
    [SCAN]: { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } },
    [DEPOSITS]: paid,
    ...routes,
  });
const keysOf = (fetchMock: ReturnType<typeof api>) => requestsOf(fetchMock).map((r) => r.key).filter((key) => !key.startsWith('GET /accounts/'));
/** The Idempotency-Key of every request that carried one. */
const windowKeys = (fetchMock: ReturnType<typeof api>) =>
  fetchMock.mock.calls.map(([, init]) => (init?.headers as Record<string, string> | undefined)?.['Idempotency-Key']).filter(Boolean);
/** What a look answers about the payment it found prepared: this window's own (the server names its hash then) or another's. */
const naming = (validUntil: string, own: boolean) =>
  looked(makeFunding(), { attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil, mine: own, pastLimit: false, ...(own ? { txHash: TX_HASH } : {}) } });

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const onRecorded = vi.fn();
function show(funding: Funding = makeFunding()) {
  const panel = (now: Funding, closed: string | null = null) => <FundingPanel projectId="proj_1" funding={now} ownerWallet={HOST} onRecorded={onRecorded} closed={closed} />;
  let view = render(panel(funding), { wrapper });
  return {
    pageReads: (now: Funding, closed: string | null = null) => act(async () => view.rerender(panel(now, closed))),
    /** What a reload leaves is the tab's storage: nothing of the first page's memory reaches the new one. */
    loadedAgain: (now: Funding = makeFunding(), closed: string | null = null) => {
      view.unmount();
      view = render(panel(now, closed), { wrapper });
    },
  };
}
/** Waits for the button: what an earlier press set off may still be on its way. */
const press = async (id: string) => userEvent.click(await screen.findByTestId(id));
/** No other way to pay is explained, and there is one Check again. */
const nobodyIsToldToPay = () => {
  for (const id of TRANSFER) expect(screen.queryByTestId(id), id).toBeNull();
  expect(screen.queryAllByRole('button', { name: /copy/i }), 'nothing to copy').toEqual([]);
  expect(screen.getAllByRole('button', { name: 'Check again' })).toHaveLength(1);
  expect(document.body).not.toHaveTextContent('You can pay now');
};
const lastLook = (validUntil: string) =>
  'When NovaGift last looked, a payment of 6 XLM for this event was not settled yet: it could be completed until ' + withStop(new Date(validUntil).toLocaleTimeString()) + ' Check again looks once more.';

beforeEach(() => {
  forgetPaymentLocksForTest();
  localStorage.clear();
  sessionStorage.clear();
  storePendingDeposit('proj_1', null);
  onRecorded.mockReset();
  mocks.wallet.publicKey = HOST;
  mocks.sendPreparedXlm.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a payment that the last look found prepared and not settled', () => {
  it("this window's own, approved, its confirmation lost: Check again says that it can still arrive, and the pay button hands the wallet the same payment, which is sent once", async () => {
    const own = prepared(TX_HASH);
    const until = own.body.attempt.validUntil;
    const submitted = vi.fn();
    const fetchMock = api({ [PREPARE]: [own, unavailable, own, own], [RECONCILE]: naming(until, true) });
    mocks.sendPreparedXlm.mockImplementation(walletSigns({ submit: submitted }));
    show();
    await press('fund-with-wallet');
    await press('deposit-recheck');
    expect((await screen.findByTestId('funding-error')).textContent).toBe(
      'The payment NovaGift prepared here for this project can still arrive until ' +
        new Date(until).toLocaleTimeString() +
        ', so do not make another payment for it. Press Check again after that time. As long as it is open, pressing Fund with wallet asks your wallet for this same payment again, not for a second one.',
    );
    nobodyIsToldToPay();
    expect(screen.queryByTestId('funding-last-look'), 'said once').toBeNull();
    expect(submitted, 'nothing was sent by NovaGift').not.toHaveBeenCalled();
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, PREPARE, RECONCILE]);

    await press('fund-with-wallet');
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(mocks.sendPreparedXlm.mock.calls.map(([payment]) => payment.attempt.txHash)).toEqual([TX_HASH, TX_HASH]);
    expect(new Set(windowKeys(fetchMock)).size, 'one key').toBe(1);
    expect(submitted).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('deposit-recheck')).toBeNull();
  });

  it("this window's own, declined when the wallet was asked for it again: what the look said stays until a later look finds nothing", async () => {
    const own = prepared(TX_HASH);
    const until = own.body.attempt.validUntil;
    api({ [PREPARE]: [unavailable, own], [RECONCILE]: [naming(until, true), unavailable, looked()] });
    mocks.sendPreparedXlm.mockRejectedValue(new WalletProblemError({ kind: 'rejected', message: 'declined' }));
    const page = show();
    await press('fund-with-wallet');
    await press('deposit-recheck');
    await press('fund-with-wallet');
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    expect((await screen.findByTestId('funding-last-look')).textContent).toBe(lastLook(until));
    nobodyIsToldToPay();
    await page.pageReads(makeFunding()); // the page reads the event once more: its funding says nothing about it
    expect(screen.getByTestId('funding-last-look')).toBeInTheDocument();
    nobodyIsToldToPay();
    await press('deposit-recheck'); // that look fails: nothing new is known
    await screen.findByTestId('funding-error');
    nobodyIsToldToPay();
    await press('deposit-recheck');
    await waitFor(() => expect(screen.getByTestId('funding-memo')).toBeInTheDocument());
    for (const id of TRANSFER) expect(screen.getByTestId(id), id).toBeInTheDocument();
    expect(screen.queryByTestId('funding-last-look')).toBeNull();
    expect(screen.queryByTestId('deposit-recheck')).toBeNull();
  });

  it("another window's: a look for a missing payment that finds none does not end it, and it stays on the card of an event that has ended", async () => {
    const until = new Date(Date.now() + 100_000).toISOString();
    api({ [PREPARE]: unavailable, [RECONCILE]: naming(until, false) });
    const page = show();
    await press('fund-with-wallet');
    await press('deposit-recheck');
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('A payment for this project is already in progress');
    nobodyIsToldToPay();
    await press('deposit-scan');
    expect((await screen.findByTestId('funding-last-look')).textContent).toBe(lastLook(until));
    nobodyIsToldToPay();
    await page.pageReads(makeFunding(), 'This event has ended.');
    expect(screen.getByTestId('funding-closed')).toHaveTextContent('This event has ended.');
    expect(screen.getByTestId('deposit-recheck')).toBeEnabled();
    expect(screen.getByTestId('funding-last-look').textContent).toBe(lastLook(until));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });
});

// Second recheck. The page forgot at a reload what it had prepared: destination, memo and amount were back to be
// copied, and there was no Check again, while the payment could still arrive. The tab keeps the released payment beside its key.
describe('a payment prepared in this tab, and the page is loaded again before it is settled', () => {
  const declines = () => mocks.sendPreparedXlm.mockRejectedValue(new WalletProblemError({ kind: 'rejected', message: 'declined' }));
  const preparedEarlier = (validUntil: string, what = 'event') =>
    'A payment of 6 XLM that NovaGift prepared here earlier for this ' + what + ' may still arrive: it could be completed until ' + withStop(new Date(validUntil).toLocaleTimeString()) + ' Check again looks for it on Stellar.';
  const transferIsShown = () => {
    for (const id of TRANSFER) expect(screen.getByTestId(id), id).toBeInTheDocument();
    expect(screen.queryByTestId('funding-last-look')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  };
  const leftInTheTab = () => Object.keys(sessionStorage).filter((name) => name.startsWith('novagift.reservation'));

  it('declined: no transfer details, that it may still arrive, one Check again, and the pay button hands the same payment; a look that names nothing ends it', async () => {
    const own = prepared(TX_HASH);
    const fetchMock = api({ [PREPARE]: own, [RECONCILE]: [naming(own.body.attempt.validUntil, true), looked()] });
    declines();
    const page = show();
    await press('fund-with-wallet');
    await screen.findByText(/You declined the payment in your wallet/);
    page.loadedAgain();
    expect(screen.getByTestId('funding-last-look').textContent).toBe(preparedEarlier(own.body.attempt.validUntil));
    nobodyIsToldToPay();
    expect(keysOf(fetchMock), 'a page that is loaded asks nothing by itself').toEqual([FUNDING, PREPARE]);

    await press('fund-with-wallet');
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(2));
    expect((await screen.findByTestId('funding-last-look')).textContent, 'the same payment, declined again').toBe(preparedEarlier(own.body.attempt.validUntil));
    nobodyIsToldToPay();

    await press('deposit-recheck'); // the server names it: what the look said is what is known from here on
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('can still arrive until');
    page.loadedAgain();
    expect(screen.getByTestId('funding-last-look')).toBeInTheDocument();
    nobodyIsToldToPay();

    await press('deposit-recheck');
    await waitFor(() => expect(screen.getByTestId('funding-memo')).toBeInTheDocument());
    transferIsShown();
    expect(leftInTheTab()).toEqual([]);
    page.loadedAgain();
    transferIsShown();
    expect(new Set(windowKeys(fetchMock)).size, 'one key').toBe(1);
  });

  it('approved, its confirmation lost: the same, and pressed again the same payment is sent once and recorded, which ends it', async () => {
    const own = prepared(TX_HASH);
    const submitted = vi.fn();
    api({ [PREPARE]: [own, unavailable, own, own] });
    mocks.sendPreparedXlm.mockImplementation(walletSigns({ submit: submitted }));
    const page = show();
    await press('fund-with-wallet');
    await screen.findByTestId('deposit-recheck');
    page.loadedAgain();
    expect(screen.getByTestId('funding-last-look').textContent).toBe(preparedEarlier(own.body.attempt.validUntil));
    nobodyIsToldToPay();
    await press('fund-with-wallet');
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(submitted).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('deposit-recheck')).toBeNull();
    expect(leftInTheTab()).toEqual([]);
  });

  it.each([
    ['the page that is loaded again lists it', true],
    ['a later reading of the event lists it', false],
  ])('it was recorded meanwhile, and %s: that ends it, also when more is due', async (_when, atOnce) => {
    const part = makeFunding({ funded: 2 });
    expect(part.deposits[0].txHash, 'the payment prepared here').toBe(TX_HASH);
    api({ [PREPARE]: prepared(TX_HASH) });
    declines();
    const page = show();
    await press('fund-with-wallet');
    await screen.findByText(/You declined the payment in your wallet/);
    page.loadedAgain(atOnce ? part : makeFunding());
    if (!atOnce) {
      nobodyIsToldToPay();
      await page.pageReads(part);
    }
    transferIsShown();
    expect(leftInTheTab()).toEqual([]);
  });

  it('another payment is listed, not this one: this one may still arrive', async () => {
    api({ [PREPARE]: prepared('b'.repeat(64)) });
    declines();
    const page = show();
    await press('fund-with-wallet');
    await screen.findByText(/You declined the payment in your wallet/);
    page.loadedAgain(makeFunding({ funded: 2 }));
    expect(screen.getByTestId('funding-last-look')).toBeInTheDocument();
    nobodyIsToldToPay();
  });

  it('nothing was ever prepared (the server refused, or could not look): the key alone says nothing about a payment', async () => {
    api({ [PREPARE]: unavailable, [RECONCILE]: unavailable });
    const page = show();
    await press('fund-with-wallet');
    await press('deposit-recheck');
    await screen.findByTestId('funding-error');
    expect(leftInTheTab(), 'the key is there').toHaveLength(1);
    page.loadedAgain();
    transferIsShown();
  });

  it('on the card of an event that has ended as well', async () => {
    const own = prepared(TX_HASH);
    api({ [PREPARE]: own });
    declines();
    const page = show();
    await press('fund-with-wallet');
    await screen.findByText(/You declined the payment in your wallet/);
    page.loadedAgain(makeFunding(), 'This event has ended.');
    expect(screen.getByTestId('funding-last-look').textContent).toBe(preparedEarlier(own.body.attempt.validUntil));
    expect(screen.getByTestId('deposit-recheck')).toBeEnabled();
  });

  it('sent, its outcome unknown: the payment held here says it, with the one Check again; refused for good, it cannot arrive any more', async () => {
    api({ [PREPARE]: prepared(TX_HASH), [DEPOSITS]: [unavailable, { status: 422, body: { error: 'deposit_failed', message: 'It failed on Stellar.' } }] });
    mocks.sendPreparedXlm.mockImplementation(async (payment, _expected, steps) => {
      steps.onSigned?.({ hash: payment.attempt.txHash, validUntil: Date.now() + 120_000 });
      throw new PaymentSubmitError('No answer.', payment.attempt.txHash, 'unknown', Date.now() + 120_000);
    });
    const page = show();
    await press('fund-with-wallet');
    await screen.findByTestId('funding-error');
    page.loadedAgain();
    expect(screen.queryByTestId('funding-last-look')).toBeNull();
    nobodyIsToldToPay();
    await press('deposit-check-again');
    await waitFor(() => expect(readPendingDeposit('proj_1')).toBeNull());
    expect(screen.queryByTestId('deposit-recheck')).toBeNull();
    page.loadedAgain();
    transferIsShown();
  });

  it('held as not found on the card of an ended event, and the host forgets it: nothing more is said of it, also after the next load', async () => {
    api({ [PREPARE]: prepared(TX_HASH) });
    declines();
    const page = show();
    await press('fund-with-wallet');
    await screen.findByText(/You declined the payment in your wallet/);
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() - 60_000, unresolved: true });
    page.loadedAgain(makeFunding(), 'This event has ended.');
    expect(screen.queryByTestId('funding-last-look')).toBeNull();
    await press('deposit-forget');
    expect(screen.queryByTestId('deposit-recheck')).toBeNull();
    page.loadedAgain(makeFunding(), 'This event has ended.');
    expect(screen.queryByTestId('deposit-recheck')).toBeNull();
  });

  // Independent review, N4: "may still arrive: it could be completed until 7:02:00 AM", read at noon.
  it.each(['event', 'gift'])('declined, and loaded again long after its time limit (%s): when that was, that Check again finds it if the wallet sent it, and no claim either way', async (what) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 7, 0, 0) });
    const own = prepared(TX_HASH);
    const limit = new Date(own.body.attempt.validUntil);
    const later = (until: string) => 'NovaGift prepared a payment of 6 XLM here earlier for this ' + what + '. It could be completed until ' + withStop(until) + ' If your wallet sent it, Check again finds it.';
    api({ [PREPARE]: own, [RECONCILE]: looked() });
    declines();
    const card = () =>
      render(what === 'gift' ? <GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={vi.fn()} /> : <FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={onRecorded} />, { wrapper });
    const [pay, says, recheck] = what === 'gift' ? ['gift-pay', 'gift-pay-earlier', 'gift-pay-recheck'] : ['fund-with-wallet', 'funding-last-look', 'deposit-recheck'];
    let page = card();
    await press(pay);
    await screen.findByText(/You declined the payment in your wallet/);
    for (const [now, said] of [
      [new Date(2026, 11, 23, 7, 1, 59), preparedEarlier(own.body.attempt.validUntil, what)],
      [new Date(2026, 11, 23, 12, 0, 0), later(limit.toLocaleTimeString())],
      [new Date(2026, 11, 24, 6, 0, 0), later(limit.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' }))],
    ] as const) {
      vi.setSystemTime(now);
      page.unmount();
      page = card();
      expect(screen.getByTestId(says).textContent).toBe(said);
      nobodyIsToldToPay();
      expect(screen.getByTestId(pay)).toBeEnabled();
    }
    expect(leftInTheTab(), 'declined is no proof that the wallet did not send it').toHaveLength(2);

    await press(recheck); // a look that finds nothing ends it, as before
    await waitFor(() => expect(screen.queryByTestId(says)).toBeNull());
    await waitFor(() => expect(screen.queryByTestId(recheck)).toBeNull());
    expect(leftInTheTab()).toEqual([]);
    if (what === 'event') transferIsShown();
  });

  it('the payment step of a gift says it too, and keeps its button', async () => {
    const own = prepared(TX_HASH);
    api({ [PREPARE]: own, [RECONCILE]: looked() });
    declines();
    const step = () => render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart={false} onPaid={vi.fn()} />, { wrapper });
    const first = step();
    expect(screen.queryByTestId('gift-pay-earlier')).toBeNull();
    await press('gift-pay');
    await screen.findByText(/You declined the payment in your wallet/);
    first.unmount();
    step();
    expect(screen.getByTestId('gift-pay-earlier').textContent).toBe(preparedEarlier(own.body.attempt.validUntil, 'gift'));
    expect(screen.getByTestId('gift-pay')).toBeEnabled();
    expect(screen.getAllByRole('button', { name: 'Check again' })).toHaveLength(1);
    await press('gift-pay-recheck');
    await waitFor(() => expect(screen.queryByTestId('gift-pay-recheck')).toBeNull());
    expect(screen.queryByTestId('gift-pay-earlier')).toBeNull();
  });
});

// Independent review, N3. What was said last stays on the card when funding is closed; its invitation to pay does not.
describe('funding is closed while the last sentence still invites to pay', () => {
  const closes = async (page: ReturnType<typeof show>) => {
    await page.pageReads(makeFunding(), 'This event has ended.');
    expect(screen.getByTestId('funding-closed')).toBeInTheDocument();
  };
  const until = new Date(Date.now() + 100_000).toISOString();
  const elsewhere = { attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until } };

  it.each<[string, Routes, string, string, boolean]>([
    ['the approval could not be confirmed: that it was not sent, and what finds it if it was', { [PREPARE]: [prepared(TX_HASH), unavailable] }, 'NovaGift could not confirm this payment with its server just now, so ' + NOT_SENT, 'Press again to pay.', true],
    ['a payment is in progress elsewhere: until when it can be completed', { [PREPARE]: refused(409, 'funding_in_progress', elsewhere) }, 'A payment for this project is already in progress, so your wallet was not asked. It was prepared in another window, on another device or before this page was loaded, and can be completed until ' + withStop(new Date(until).toLocaleTimeString()) + '', 'If it is not completed, press again about ten seconds after that, or press Check again now.', true],
    ['the last payment is past its time limit, and being looked for', { [PREPARE]: refused(409, 'payment_expired') }, 'The payment NovaGift prepared for this project has passed its time limit, and NovaGift is checking on Stellar whether it arrived, so your wallet was not asked.', 'Press again in a few seconds.', false],
    ['not enough XLM', { [PREPARE]: refused(409, 'insufficient_xlm') }, "Your wallet's account does not hold enough XLM for this payment, so your wallet was not asked. It needs the amount and the network fee, beyond the minimum that Stellar makes every account keep.", 'Add XLM to it and press again.', false],
    ['a high network fee', { [PREPARE]: refused(503, 'network_fee_high') }, 'The Stellar network asks for an unusually high fee right now, so no payment was prepared and your wallet was not asked.', 'Try again later.', false],
    ['what is due could not be read', { [FUNDING]: unavailable }, 'NovaGift could not check what is still due, so your wallet was not asked.', 'Please try again.', false],
  ])('%s', async (_what, routes, stays, invitation, checkAgain) => {
    api(routes);
    mocks.sendPreparedXlm.mockImplementation(walletSigns());
    const page = show();
    await press('fund-with-wallet');
    expect((await screen.findByTestId('funding-error')).textContent).toBe(stays + ' ' + invitation);
    await closes(page);
    expect(screen.getByTestId('funding-error').textContent).toBe(stays);
    if (checkAgain) expect(screen.getByTestId('deposit-recheck')).toBeEnabled();
  });

  it('a look that found nothing no longer says that the project can be paid now', async () => {
    api({ [PREPARE]: unavailable, [RECONCILE]: looked() });
    const page = show();
    await press('fund-with-wallet');
    await press('deposit-recheck');
    await screen.findByText('No earlier payment for this project was found on Stellar. You can pay now.');
    await closes(page);
    expect(screen.getByText('No earlier payment for this project was found on Stellar.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('You can pay now');
  });

  it("this window's own payment can still arrive: that stays, with the time and Check again, and not the button that is gone", async () => {
    const own = prepared(TX_HASH);
    const limit = own.body.attempt.validUntil;
    api({ [PREPARE]: [own, unavailable], [RECONCILE]: naming(limit, true) });
    mocks.sendPreparedXlm.mockImplementation(walletSigns());
    const page = show();
    await press('fund-with-wallet');
    await press('deposit-recheck');
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('pressing Fund with wallet asks your wallet');
    await closes(page);
    expect(screen.getByTestId('funding-error').textContent).toBe(
      'The payment NovaGift prepared here for this project can still arrive until ' + new Date(limit).toLocaleTimeString() + ', so do not make another payment for it. Press Check again after that time.',
    );
    expect(screen.getByTestId('deposit-recheck')).toBeEnabled();
  });

  it('what the closed card itself still offers keeps its words: when to look for a missing payment again', async () => {
    api({ [SCAN]: { status: 429, body: { error: 'scan_throttled', message: 'server words', retryAfterSeconds: 15 }, headers: { 'Retry-After': '15' } } as Routes[string] });
    await closes(show());
    await press('deposit-scan');
    expect((await screen.findByTestId('funding-error')).textContent).toMatch(/^NovaGift looked for payments a moment ago\. Try again in \d+ seconds\.$/);
  });
});

describe('what the page hears while the server is asked once more, after the wallet approved', () => {
  it.each<['project' | 'gift', string, { funding?: Funding; closed?: boolean }, string]>([
    ['project', 'funding is closed', { closed: true }, 'Funding was closed while your wallet was open, so ' + NOT_SENT],
    ['gift', 'funding is closed', { closed: true }, 'Funding was closed while your wallet was open, so ' + NOT_SENT],
    ['project', 'another payment covers it', { funding: makeFunding({ funded: 6 }) }, 'This project is already funded in full, so ' + NOT_SENT],
    ['gift', 'another payment covers it', { funding: makeFunding({ funded: 6 }) }, 'This gift is already paid in full, so ' + NOT_SENT],
  ])('a %s, and %s: the payment is not sent, and Check again is on offer', async (subject, _what, heard, said) => {
    const fetchMock = api({ [PREPARE]: prepared(TX_HASH) });
    const answer = fetchMock.getMockImplementation()!;
    let prepares = 0;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/deposits/prepare') && ++prepares === 2) await held;
      return answer(input, init);
    });
    const submitted = vi.fn();
    mocks.sendPreparedXlm.mockImplementation(walletSigns({ submit: submitted }));
    const before = { funding: makeFunding(), closed: false };
    const view = renderHook(({ funding, closed }) => useEventDeposit('proj_1', funding, HOST, onRecorded, subject, closed), { wrapper, initialProps: before });
    let paying: Promise<unknown> = Promise.resolve();
    act(() => {
      paying = Promise.resolve(view.result.current.payWithWallet());
    });
    await waitFor(() => expect(prepares).toBe(2));
    view.rerender({ ...before, ...heard });
    await act(async () => {
      release();
      await paying;
    });
    expect(view.result.current.error).toBe(said);
    expect(submitted).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1'), 'no payment is held as on its way').toBeNull();
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
  });
});
