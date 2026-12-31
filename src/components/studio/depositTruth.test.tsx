/**
 * What the paying page may say and do about money (sixth review of the browser half, and the acceptance rule that goes
 * with it): "nothing left your wallet", or anything that means it, is said only on evidence from the ledger or because
 * no signature was ever given. Everything else is not known yet, with Check again.
 *
 * The hook runs with the real wallet store, the real wallet scope, the real session and the real payment service
 * (services/xlm sendPreparedXlm) on real Stellar transactions; only the wallet's signing, the Horizon submit and fetch
 * are stand-ins. Every describe names the point of the review it belongs to.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { Account, Asset, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { DISTRIBUTION, makeFunding, makeRecipientRow, makeStandardProjectResponse, mockApi, onLedger, requestsOf } from '@/test/apiMocks';
import { looked, lookThrottled, PREPARE, prepared, RECONCILE, refused } from '@/test/preparedDeposit';
import type { Funding } from '@/api/funding.api';
import { useWalletStore } from '@/stores/useWalletStore';
import { watchWalletScope } from '@/lib/walletScope';
import { clearSessionToken, getSessionToken, setSessionToken } from '@/lib/session';
import { AuthError } from '@/lib/auth';
import { readPendingDeposit, readSupersededDeposits, storePendingDeposit } from './pendingDeposit';
import { kit, type ConnectResult } from '@/lib/wallet/kit';
import { SignNotWantedError } from '@/lib/wallet/signNotWanted';
import { WALLET_MESSAGES, WalletProblemError } from '@/lib/wallet/walletProblems';
import { forgetPaymentLocksForTest, PAYMENT_OPEN_ELSEWHERE, paymentOpenHere } from './paymentLock';
import { leaveDepositNote, reservationKeyName } from './reservationKey';
import { useEventDeposit } from './useEventDeposit';
import { FundingPanel } from './FundingPanel';
import { GiftPayment } from '@/components/gift/GiftPayment';
import { GiftProgress } from '@/components/gift/GiftProgress';
import { starter } from '@/components/gift/useDesign';
import { saveGiftDraft } from '@/lib/giftDraft';
import { useSendGift } from '@/hooks/useSendGift';

// The wallet's sign-in itself (SEP-10) is a stand-in; what the page does with it is not.
const auth = vi.hoisted(() => ({ loginWithWallet: vi.fn() }));
vi.mock('@/lib/auth', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/auth')>()), loginWithWallet: auth.loginWithWallet }));

// Stellar key operations need Node's own Uint8Array (jsdom brings another one); this file's page needs jsdom.
const jsdomUint8Array = globalThis.Uint8Array;
globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor as Uint8ArrayConstructor;
afterAll(() => {
  globalThis.Uint8Array = jsdomUint8Array;
});

const owner = Keypair.random();
const OWNER = owner.publicKey();
const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
const SCAN = 'POST /api/qr/projects/proj_1/deposits/scan';
const PENDING = 'novagift.pendingDeposit.proj_1';
const notFound = refused(404, 'deposit_not_found');

/** The 200 answer of POST /deposits/prepare for a real transaction, with the server's time in it. `ttl`: seconds to its limit; `fee`: in stroops, and stated as such. */
function answer(sequence = '41', ttl = 120, fee = '100') {
  const tx = new TransactionBuilder(new Account(OWNER, sequence), { fee, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: DISTRIBUTION, asset: Asset.native(), amount: '6' }))
    .addMemo(Memo.text('NG-ABCDEFGHIJ'))
    .setTimeout(ttl)
    .build();
  const { body } = prepared(tx.hash().toString('hex'));
  return {
    body: {
      ...body,
      xdr: tx.toXDR(),
      serverTime: new Date().toISOString(),
      attempt: { ...body.attempt, validUntil: new Date(Number(tx.timeBounds?.maxTime) * 1000).toISOString() },
      deposit: { ...body.deposit, networkFeeAtomic: fee },
    },
  };
}
/** The funding once the payment with this hash is recorded (`funded` of the 6 XLM). */
function paidWith(hash: string, funded = 6): Funding {
  const paid = makeFunding({ funded });
  return { ...paid, deposits: [{ ...paid.deposits[0], txHash: hash, source: OWNER }] };
}
const recordedAs = (hash: string) => ({ body: { deposit: paidWith(hash).deposits[0], funding: paidWith(hash), alreadyRecorded: false } });

type Api = ReturnType<typeof mockApi>;
/** By default 6 XLM is due, the owner's account exists, a deposit is recorded as soon as its hash is posted, and a scan finds nothing. */
const api = (routes: Parameters<typeof mockApi>[0]): Api =>
  mockApi({
    ['GET /accounts/' + OWNER]: { body: {} },
    [FUNDING]: { body: { funding: makeFunding() } },
    [DEPOSITS]: (body) => recordedAs((body as { txHash: string }).txHash),
    [SCAN]: { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } },
    ...routes,
  });
const count = (fetchMock: Api, key: string) => requestsOf(fetchMock).filter((r) => r.key === key).length;

const signedByOwner = (xdr: string) => {
  const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
  tx.sign(owner);
  return tx.toXDR();
};
/** A session of the owner's wallet, as the server issues one (unsigned here: only its subject is read in the browser). */
const session = (mark = 'first') => `${btoa('{}')}.${btoa(JSON.stringify({ sub: OWNER, mark }))}.signature`;
const signedOut = refused(401, 'unauthorized');
const sign = vi.fn(async (xdr: string, _account?: string, _mayAsk?: () => boolean) => signedByOwner(xdr));
const submit = vi.fn(async (tx: Transaction) => ({ hash: tx.hash().toString('hex') }));
const connect = vi.fn(async (): Promise<ConnectResult> => ({ connected: false, publicKey: '', outcome: 'cancelled' }));
/** The store's own signing, through the real wallet layer (lib/wallet/kit): for what happens around a late answer. */
const realSignXdr = useWalletStore.getState().signXdr;

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
function mount(subject: 'project' | 'gift' = 'project') {
  const told = vi.fn();
  return { ...renderHook(() => useEventDeposit('proj_1', makeFunding(), OWNER, told, subject), { wrapper }), told };
}
type View = ReturnType<typeof mount>;
const press = (view: View) => act(() => view.result.current.payWithWallet());
/** Starts a press without waiting for its end. */
function begin(view: View) {
  let running!: Promise<void>;
  act(() => {
    running = view.result.current.payWithWallet();
  });
  return running;
}
/** Holds back the `nth` answer of the requests whose path ends so; `arrived` once the server has answered, `release` lets the page have it. */
function hold(fetchMock: Api, path: string, nth = 1) {
  const real = fetchMock.getMockImplementation()!;
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  let seen = 0;
  fetchMock.mockImplementation(async (input, init) => {
    const reply = await real(input, init);
    if (String(input).endsWith(path) && ++seen === nth) {
      reached();
      await gate;
    }
    return reply;
  });
  return { arrived: () => act(() => arrived), release };
}
const checkAgain = (view: View) => act(() => view.result.current.checkAgain());

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetPaymentLocksForTest();
  storePendingDeposit('proj_1', null);
  sign.mockReset().mockImplementation(async (xdr) => signedByOwner(xdr));
  submit.mockReset().mockImplementation(async (tx) => ({ hash: tx.hash().toString('hex') }));
  connect.mockClear();
  auth.loginWithWallet.mockReset().mockImplementation(async () => ({ token: session('second') }));
  vi.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(submit as never);
  watchWalletScope();
  useWalletStore.setState({ connected: true, publicKey: OWNER, walletType: 'freighter', liveAddress: async () => OWNER, signXdr: sign, connect } as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  clearSessionToken();
  useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
});

describe('point 5: a payment that is recorded is said to be recorded, and a payment is remembered when localStorage refuses', () => {
  const RECORDED = 'The payment you just approved is already on Stellar, and NovaGift has recorded it.';

  it.each([
    ['nothing more is due', 'nothing_due', 6],
    ['more is due (the budget changed)', 'funding_changed', 2],
  ])('the asking after the wallet signed lists that very payment, and %s: the page says it is recorded, and sends nothing', async (_what, code, funded) => {
    const first = answer();
    const hash = first.body.attempt.txHash;
    const funding = paidWith(hash, funded);
    api({ [PREPARE]: [first, refused(409, code, { funding, recorded: 1 })] });
    const view = mount();
    await press(view);
    expect(view.result.current.error, 'never "nothing left your wallet"').toBeNull();
    expect(view.result.current.notice).toEqual({ text: RECORDED, deposit: funding.deposits[0] });
    expect(view.told).toHaveBeenCalledWith(funding);
    expect(submit).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(sessionStorage.getItem(reservationKeyName('proj_1', OWNER)), 'its reservation is settled').toBeNull();
  });

  /** localStorage refuses the pending record (full, say); everything else can be stored. */
  const pendingCannotBeStored = () => {
    const real = Storage.prototype.setItem;
    return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name: string, value: string) {
      if (this === localStorage && name === PENDING) throw new DOMException('full', 'QuotaExceededError');
      real.call(this, name, value);
    });
  };

  it('localStorage refuses the record, the submit times out, the page is loaded again: the payment is still held and the wallet is not asked twice', async () => {
    const first = answer();
    const hash = first.body.attempt.txHash;
    const fetchMock = api({ [PREPARE]: first, [DEPOSITS]: refused(502, 'horizon_unavailable') });
    pendingCannotBeStored();
    submit.mockRejectedValueOnce({ response: { status: 504 } });
    const before = mount();
    await press(before);
    expect(before.result.current.pending?.hash).toBe(hash);
    before.unmount();
    // A reload: the page's memory is gone, the tab's storage is not.
    const tab = { ...sessionStorage };
    storePendingDeposit('proj_1', null);
    Object.entries(tab).forEach(([name, value]) => sessionStorage.setItem(name, value));
    expect(localStorage.getItem(PENDING)).toBeNull();

    const after = mount();
    expect(after.result.current.pending).toMatchObject({ hash, amountAtomic: '60000000' });
    await press(after);
    expect(after.result.current.error).toBe('An earlier payment is still being confirmed. Check it first; it will not be paid twice.');
    expect(sign, 'once in all').toHaveBeenCalledTimes(1);
    expect(count(fetchMock, PREPARE), 'and the server is not asked for another payment').toBe(2);
  });

  it("the tab's own copy goes when the payment is settled, when localStorage takes the record again, and when another tab changes it", () => {
    const record = { hash: 'c'.repeat(64), validUntil: null };
    const full = pendingCannotBeStored();
    storePendingDeposit('proj_1', record);
    expect(sessionStorage.getItem(PENDING)).toContain(record.hash);
    storePendingDeposit('proj_1', null);
    expect([readPendingDeposit('proj_1'), sessionStorage.getItem(PENDING)]).toEqual([null, null]);

    storePendingDeposit('proj_1', record);
    full.mockRestore();
    storePendingDeposit('proj_1', { ...record, unresolved: true });
    expect(localStorage.getItem(PENDING)).toContain(record.hash);
    expect(sessionStorage.getItem(PENDING), 'one record, shared by every tab').toBeNull();
    localStorage.removeItem(PENDING); // removed on purpose in another tab
    expect(readPendingDeposit('proj_1')).toBeNull();

    const again = pendingCannotBeStored();
    storePendingDeposit('proj_1', record);
    again.mockRestore();
    const view = mount(); // it listens for what other tabs do
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: PENDING })));
    expect([readPendingDeposit('proj_1'), sessionStorage.getItem(PENDING)]).toEqual([null, null]);
    view.unmount();
  });

  // Test gap 1 of the review: the safeguard existed (payNow, rememberedHere) and no test saw it removed.
  it('gap 1: a payment that was held before this signature stays held when the signature is discarded', async () => {
    const first = answer();
    const hash = first.body.attempt.txHash;
    api({ [PREPARE]: [first, refused(502, 'horizon_unavailable')] });
    sign.mockImplementationOnce(async (xdr) => {
      // Another tab holding the same key signed the same transaction meanwhile, and may have sent it.
      storePendingDeposit('proj_1', { hash, validUntil: Date.parse(first.body.attempt.validUntil) });
      return signedByOwner(xdr);
    });
    await press(mount());
    expect(submit).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash });
  });
});

describe('point 4: an answer that does not say whether a reservation stands is no proof that nothing was paid', () => {
  const HELD = 'b'.repeat(64);

  it.each([
    ['says nothing about a reservation', { funding: makeFunding(), recorded: 0 }],
    ['names one without its time limit', { funding: makeFunding(), recorded: 0, attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', mine: false } }],
  ])('Check again for a payment past its limit, and the look %s: the payment stays held, and nothing is said to be over', async (_what, body) => {
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() - 60_000, unresolved: true });
    const fetchMock = api({ [DEPOSITS]: notFound, [RECONCILE]: { body } });
    const view = mount();
    await checkAgain(view);
    expect(count(fetchMock, RECONCILE)).toBe(1);
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: HELD });
    expect(view.result.current.notice).toBeNull();
    expect(view.result.current.error).toBe('The payment is still not found on Stellar.');
  });

  it('the explicit null of the same answer still settles it', async () => {
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() - 60_000, unresolved: true });
    api({ [DEPOSITS]: notFound, [RECONCILE]: looked() });
    const view = mount();
    await checkAgain(view);
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(view.result.current.notice?.text).toMatch(/was never made/);
  });
});

describe('point 12: "No funds moved" is not said after a failure on the ledger, where the network fee may have been charged', () => {
  const refusedWith = (transaction: string) => submit.mockRejectedValueOnce({ response: { status: 400, data: { extras: { result_codes: { transaction } } } } });

  it('tx_failed: the page says so, names the fee, keeps the payment held and looks', async () => {
    const first = answer();
    const fetchMock = api({ [PREPARE]: first, [DEPOSITS]: notFound, [RECONCILE]: refused(502, 'horizon_unavailable') });
    refusedWith('tx_failed');
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBe('The payment failed on the Stellar network: its amount did not move; the network may have charged its fee. NovaGift keeps checking; Check again looks now. Your wallet will not be asked again until this is settled.');
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: first.body.attempt.txHash });
    expect([count(fetchMock, DEPOSITS), count(fetchMock, RECONCILE)]).toEqual([1, 1]);
  });

  it('a request limit answers the submit (429): nothing is known, so nothing is claimed; the payment stays held and is looked up by its hash', async () => {
    const first = answer();
    const fetchMock = api({ [PREPARE]: first, [DEPOSITS]: refused(502, 'horizon_unavailable') });
    submit.mockRejectedValueOnce({ response: { status: 429 } });
    const view = mount();
    await press(view);
    expect(view.result.current.error).not.toMatch(/No funds moved/);
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: first.body.attempt.txHash });
    expect(count(fetchMock, DEPOSITS)).toBe(1);
  });

  it('Check again, and the reservation is over because its payment failed on the ledger: never "was never made", never "nothing left your wallet"', async () => {
    storePendingDeposit('proj_1', { hash: 'b'.repeat(64), validUntil: Date.now() - 60_000, unresolved: true });
    // Horizon did not list it yet at the first two askings; the server's look then found it, failed.
    api({ [DEPOSITS]: [notFound, notFound, refused(400, 'deposit_failed')], [RECONCILE]: looked() });
    const view = mount();
    await checkAgain(view);
    expect(view.result.current.error).toBe('That transaction failed on the Stellar ledger, so no funds arrived. The network charged its fee.');
    expect(view.result.current.notice).toBeNull();
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('Check again, and the hash cannot be asked for after the look: nothing is dropped and nothing is claimed', async () => {
    storePendingDeposit('proj_1', { hash: 'b'.repeat(64), validUntil: Date.now() - 60_000, unresolved: true });
    api({ [DEPOSITS]: [notFound, notFound, refused(502, 'horizon_unavailable')], [RECONCILE]: looked() });
    const view = mount();
    await checkAgain(view);
    expect(readPendingDeposit('proj_1')).not.toBeNull();
    expect(view.result.current.notice).toBeNull();
  });
});

describe('the rule: after a signature was given, only the ledger can say that nothing left the wallet', () => {
  const NOT_SENT = 'the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it)';
  const recheck = (view: View) => act(() => view.result.current.checkEarlierPayment());

  // NovaGift discards the signature and submits nothing. It asks every wallet only to sign, but it cannot see what the
  // wallet does with what it signed: some can submit by themselves.
  it.each([
    ['the server cannot be heard', refused(502, 'horizon_unavailable'), `NovaGift could not confirm this payment with its server just now, so ${NOT_SENT}. Press again to pay.`],
    ['the event has ended', refused(409, 'not_eligible', { reason: 'event_ended' }), `This event has ended, so ${NOT_SENT}.`],
    ['the time limit has passed', refused(409, 'payment_expired'), `The payment's time limit passed before it could be sent, so ${NOT_SENT}. Press again in a few seconds for a new one.`],
  ])('the signature is discarded because %s: the page says what NovaGift did, not what the wallet did, and offers Check again', async (_what, second, sentence) => {
    api({ [PREPARE]: [answer(), second] });
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBe(sentence);
    expect(view.result.current.error).not.toMatch(/nothing left your wallet/);
    expect(view.result.current.earlierPaymentUnknown, 'Check again is on offer').toBe(true);
    expect(submit).not.toHaveBeenCalled();
  });

  it('the wallet did send it by itself: Check again finds and records it', async () => {
    const first = answer();
    const paid = paidWith(first.body.attempt.txHash);
    api({ [PREPARE]: [first, refused(502, 'horizon_unavailable')], [RECONCILE]: looked(paid, { recorded: 1 }) });
    const view = mount();
    await press(view);
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('Found and recorded a payment for this event.');
    expect(view.told).toHaveBeenCalledWith(paid);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it('the wallet signed another payment than the reserved one: Check again is on offer, and nothing is said about the wallet', async () => {
    api({ [PREPARE]: answer('41') });
    sign.mockImplementationOnce(async () => signedByOwner(answer('42').body.xdr));
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBe("Your wallet signed a different payment than the one NovaGift prepared, so NovaGift did not submit it. Check your wallet's history before you pay again.");
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(submit).not.toHaveBeenCalled();
  });

  it('another tab took the payment over while the wallet was open: Check again is on offer for the one approved here', async () => {
    const first = answer();
    const paid = paidWith(first.body.attempt.txHash);
    api({ [PREPARE]: first, [DEPOSITS]: notFound, [SCAN]: { body: { recorded: 1, found: 1, refused: 0, complete: true, funding: paid } }, [RECONCILE]: refused(502, 'horizon_unavailable') });
    sign.mockImplementationOnce(async (xdr) => {
      storePendingDeposit('proj_1', { hash: 'c'.repeat(64), validUntil: Date.now() + 60_000 });
      return signedByOwner(xdr);
    });
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBe(
      'A payment for this event was approved in another tab while your wallet was open, so this one was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). The other payment is shown below while it is confirmed.',
    );
    expect(submit).not.toHaveBeenCalled();
    // The Check again beside the other payment finds this one, if the wallet sent it by itself: it is said and passed on.
    expect(view.result.current.pending).toMatchObject({ hash: 'c'.repeat(64) });
    await checkAgain(view);
    expect(view.result.current.error).toContain('Found and recorded a payment for this event.');
    expect(view.told).toHaveBeenCalledWith(paid);
  });

  it.each<[string, unknown]>([
    ['a bare text', 'User declined access'],
    ["Rabet's answer", { error: 'user-rejected' }],
    ["Albedo's answer", { error: { message: 'Action request was rejected by the user.', code: -4 } }],
  ])('declined in the wallet, %s: no signature was ever given, and only then is it said that nothing was sent', async (_, no) => {
    api({ [PREPARE]: answer() });
    sign.mockRejectedValueOnce(no);
    const view = mount();
    await press(view);
    expect(view.result.current.notice?.text).toBe('You declined the payment in your wallet, so nothing was sent.');
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
  });
});

describe("point 14: the sign-in ends while the wallet is open, on the front page's payment step", () => {
  const NOT_SENT = 'the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it)';
  const AURA = 'GET /api/aura';
  const aura = { body: { wallet: OWNER, auraPoints: 0, giftsDelivered: 0, pointsPerGift: 10, skins: [], nextUnlock: null } };
  function step() {
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={OWNER} autoStart={false} onPaid={onPaid} />, { wrapper });
    return onPaid;
  }
  const pay = () => userEvent.click(screen.getByTestId('gift-pay'));
  const signIn = () => screen.queryByTestId('gift-pay-sign-in');

  it('between the signature and the confirmation: the step offers Sign in again; signed in, one press pays once', async () => {
    setSessionToken(session());
    const first = answer();
    const fetchMock = api({ [AURA]: aura, [PREPARE]: [first, signedOut, first, first] });
    const onPaid = step();
    expect(signIn()).toBeNull();
    await pay();
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(
      `Your sign-in ended before this payment could be confirmed with NovaGift, so ${NOT_SENT}. Sign in again and press once more: your wallet will be asked again.`,
    );
    expect(getSessionToken(), 'the 401 ended the session').toBeNull();
    expect(submit).not.toHaveBeenCalled();

    expect(signIn()).toHaveTextContent('Sign in again');
    await userEvent.click(signIn()!);
    await waitFor(() => expect(signIn(), 'signed in: the button has done its work').toBeNull());
    expect(auth.loginWithWallet, "the page's own sign-in, once").toHaveBeenCalledTimes(1);
    expect(getSessionToken()).toBe(session('second'));
    expect(screen.getByTestId('gift-pay-error')).toHaveTextContent(
      'Your sign-in ended before the payment you approved could be confirmed with NovaGift, so it was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). You are signed in again: press once more and your wallet will be asked again.',
    );
    expect(sign, 'signing in asks for no payment').toHaveBeenCalledTimes(1);

    await pay();
    await waitFor(() => expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(sign).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(count(fetchMock, DEPOSITS)).toBe(1);
  });

  it('the first funding answer is a 401: it is said as what it is, the wallet is not asked, and after signing in one press pays once', async () => {
    setSessionToken(session());
    const fetchMock = api({ [AURA]: aura, [FUNDING]: [signedOut, { body: { funding: makeFunding() } }], [PREPARE]: answer() });
    const onPaid = step();
    await pay();
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(
      'Your sign-in has ended, so NovaGift could not check what is still due and your wallet was not asked. Sign in again and press once more.',
    );
    expect([sign.mock.calls.length, count(fetchMock, PREPARE)]).toEqual([0, 0]);

    await userEvent.click(signIn()!);
    await waitFor(() => expect(signIn()).toBeNull());
    expect(screen.queryByTestId('gift-pay-error')).toBeNull();
    expect(screen.getByTestId('gift-pay-notice')).toHaveTextContent('You are signed in again. Press once more to go on.');
    await pay();
    await waitFor(() => expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect([sign.mock.calls.length, submit.mock.calls.length]).toEqual([1, 1]);
  });

  it("a sign-in that fails says why in the header's own words, and the button stays", async () => {
    setSessionToken(session());
    api({ [AURA]: aura, [FUNDING]: signedOut });
    auth.loginWithWallet.mockRejectedValueOnce(new AuthError('server words', 'verify_limit'));
    step();
    await pay();
    await userEvent.click(await screen.findByTestId('gift-pay-sign-in'));
    expect(await screen.findByTestId('gift-pay-sign-in-error')).toHaveTextContent('Too many sign-in attempts for this wallet. Try again in a minute.');
    expect(signIn()).toBeEnabled();
  });

  it('signed in again from the header: the button goes by itself', async () => {
    setSessionToken(session());
    api({ [AURA]: aura, [FUNDING]: signedOut });
    step();
    await pay();
    expect(await screen.findByTestId('gift-pay-sign-in')).toBeInTheDocument();
    act(() => void setSessionToken(session('from the header')));
    await waitFor(() => expect(signIn()).toBeNull());
  });

  it.each([
    [403, 'forbidden', 'You do not have access to this event.'],
    [502, 'bad_gateway', 'NovaGift could not check what is still due, so your wallet was not asked. Please try again.'],
  ])('another failure of that first answer (%i) offers no sign-in: a refusal in its own words, a failure as before', async (status, code, sentence) => {
    setSessionToken(session());
    api({ [FUNDING]: refused(status, code) });
    step();
    await pay();
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(sentence);
    expect(signIn()).toBeNull();
    expect(sign).not.toHaveBeenCalled();
  });
});

describe('point 15: a payment that cannot be matched and belongs to another project of this wallet is not blamed on this one', () => {
  const unverifiable = (extras = {}) => refused(502, 'attempt_unverifiable', extras);
  const ELSEWHERE =
    'A payment prepared earlier for another project of this wallet is on Stellar, but NovaGift could not match it to that project, so no payment was prepared and your wallet was not asked. This needs NovaGift support: nothing more can be paid from this wallet through NovaGift until that is settled.';
  const HERE = (subject: string) =>
    `A payment prepared earlier for this ${subject} is on Stellar, but NovaGift could not match it to this ${subject}, so no payment was prepared and your wallet was not asked. This needs NovaGift support: nothing more can be paid for it from here until that is settled.`;

  it.each(['project', 'gift'] as const)('the pay button, for a %s: named, it is another project; not named, the sentence is as before', async (subject) => {
    api({ [PREPARE]: [unverifiable({ otherProjectId: 'proj_2' }), unverifiable()] });
    const view = mount(subject);
    await press(view);
    expect(view.result.current.error).toBe(ELSEWHERE);
    expect(view.result.current.earlierPaymentUnknown, 'asking again cannot help').toBe(false);
    await press(view);
    expect(view.result.current.error).toBe(HERE(subject));
    expect(sign).not.toHaveBeenCalled();
  });

  it('after the wallet signed', async () => {
    api({ [PREPARE]: [answer(), unverifiable({ otherProjectId: 'proj_2' })] });
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBe(
      'A payment prepared earlier for another project of this wallet is on Stellar, but NovaGift could not match it to that project, so the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). This needs NovaGift support.',
    );
    expect(submit).not.toHaveBeenCalled();
  });

  // The server sends the field for another project only; it is null when that project's row is gone (projectOf).
  it('another project that has no id any more: this one is not blamed either', async () => {
    api({ [PREPARE]: unverifiable({ otherProjectId: null }) });
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBe(ELSEWHERE);
  });

  it('Check again meets it too', async () => {
    api({ [RECONCILE]: unverifiable({ otherProjectId: 'proj_2' }) });
    const view = mount();
    await act(() => view.result.current.checkEarlierPayment());
    expect(view.result.current.error).toBe(ELSEWHERE);
  });
});

describe('point 1: after the first funding answer the press goes on only for the same panel and the same wallet', () => {
  const stranger = Keypair.random().publicKey();
  const readAccount = 'GET /accounts/' + OWNER;

  it('the wallet was disconnected and the panel left meanwhile: no wallet connection is opened, nothing is read, prepared or said', async () => {
    const fetchMock = api({ [PREPARE]: answer() });
    const due = hold(fetchMock, '/funding');
    const view = mount();
    const pressed = begin(view);
    await due.arrived();
    act(() => useWalletStore.setState({ connected: false, publicKey: '' }));
    view.unmount();
    due.release();
    await act(() => pressed);
    expect(connect).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect([count(fetchMock, readAccount), count(fetchMock, PREPARE)]).toEqual([0, 0]);
    expect(view.told).not.toHaveBeenCalled();
  });

  it.each([
    ['the panel was left', () => {}, true],
    ['another wallet took over', () => useWalletStore.setState({ publicKey: stranger }), false],
    ['the wallet was disconnected', () => useWalletStore.setState({ connected: false, publicKey: '' }), false],
  ])('%s: it stops there, silently, whatever the answer was', async (_what, change, leave) => {
    for (const due of [{ body: { funding: makeFunding() } }, { body: { funding: makeFunding({ required: 0 }) } }, refused(500, 'internal_server_error')]) {
      useWalletStore.setState({ connected: true, publicKey: OWNER });
      const fetchMock = api({ [FUNDING]: due, [PREPARE]: answer() });
      const read = hold(fetchMock, '/funding');
      const view = mount();
      const pressed = begin(view);
      await read.arrived();
      act(change);
      if (leave) view.unmount();
      read.release();
      await act(() => pressed);
      expect(connect).not.toHaveBeenCalled();
      expect([count(fetchMock, readAccount), count(fetchMock, PREPARE)]).toEqual([0, 0]);
      expect(view.told).not.toHaveBeenCalled();
      expect([view.result.current.error, view.result.current.notice]).toEqual([null, null]);
      view.unmount();
    }
  });
});

describe('point 2: the live account is read again before the prompt, and nothing is submitted for a session or a panel that is gone', () => {
  const NOT_SENT = 'the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it)';
  const SIGN_IN_ENDED = `Your sign-in ended before this payment could be confirmed with NovaGift, so ${NOT_SENT}. Sign in again and press once more: your wallet will be asked again.`;
  const SIGNED_IN_AGAIN =
    'Your sign-in ended before the payment you approved could be confirmed with NovaGift, so it was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). You are signed in again: press once more and your wallet will be asked again.';
  const LEFT =
    'You left this page before the payment you approved could be confirmed with NovaGift, so it was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). Press once more and your wallet will be asked again.';
  /** A panel mounted later for the same project and wallet says `sentence`, with Check again; the one after it says nothing. */
  async function nextPanelSays(sentence: string) {
    const next = mount();
    await waitFor(() => expect(next.result.current.error).toBe(sentence));
    expect(next.result.current.earlierPaymentUnknown).toBe(true);
    next.unmount();
    const later = mount();
    expect(later.result.current.error).toBeNull();
    later.unmount();
  }

  it('the wallet app moved to another account while the payment was prepared, and told nobody: the wallet is not asked', async () => {
    const other = Keypair.random().publicKey();
    const fetchMock = api({ [PREPARE]: answer() });
    const reserving = hold(fetchMock, '/prepare');
    let active = OWNER;
    const liveAddress = vi.fn(async () => active);
    useWalletStore.setState({ liveAddress });
    const view = mount();
    const pressed = begin(view);
    await reserving.arrived();
    active = other;
    reserving.release();
    await act(() => pressed);
    expect(liveAddress).toHaveBeenCalledTimes(2);
    expect(sign).not.toHaveBeenCalled();
    expect(view.result.current.error).toMatch(/^Your wallet is using account .+, but this event belongs to .+\. Switch to that account in your wallet, then try again\. Nothing was signed\.$/);
  });

  it('Pay again with the wallet app on another account: the first payment is not set aside', async () => {
    const first = 'b'.repeat(64);
    storePendingDeposit('proj_1', { hash: first, validUntil: Date.now() - 60_000, unresolved: true });
    api({ [PREPARE]: answer(), [DEPOSITS]: (body) => ((body as { txHash: string }).txHash === first ? notFound : recordedAs((body as { txHash: string }).txHash)) });
    const accounts = [OWNER, Keypair.random().publicKey()];
    useWalletStore.setState({ liveAddress: async () => accounts.shift()! });
    const view = mount();
    await act(() => view.result.current.payAgain());
    expect(sign).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: first, unresolved: true });
  });

  it('the session ends and the panel goes while the confirmation is on its way: nothing is submitted, and the next panel says so once', async () => {
    setSessionToken(session());
    const fetchMock = api({ [PREPARE]: answer() });
    const confirming = hold(fetchMock, '/prepare', 2);
    const view = mount();
    const pressed = begin(view);
    await confirming.arrived();
    act(() => clearSessionToken());
    view.unmount();
    confirming.release();
    await act(() => pressed);
    expect(submit).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1'), 'a payment NovaGift did not send is not held as on its way').toBeNull();
    await nextPanelSays(SIGNED_IN_AGAIN);
  });

  it.each([
    ['ended', () => clearSessionToken()],
    ['ended, and the same wallet signed in again', () => { clearSessionToken(); setSessionToken(session('second')); }],
  ])('the session %s while the confirmation was on its way, and the panel stayed: nothing is submitted, and the panel says so', async (_what, change) => {
    setSessionToken(session());
    const fetchMock = api({ [PREPARE]: answer() });
    const confirming = hold(fetchMock, '/prepare', 2);
    const view = mount();
    const pressed = begin(view);
    await confirming.arrived();
    act(change);
    confirming.release();
    await act(() => pressed);
    expect(submit).not.toHaveBeenCalled();
    expect(view.result.current.error).toBe(SIGN_IN_ENDED);
    expect(view.result.current.signInEnded).toBe(true);
  });

  it('the panel is left while the confirmation is on its way: nothing is submitted, and the next panel says so once', async () => {
    const fetchMock = api({ [PREPARE]: answer() });
    const confirming = hold(fetchMock, '/prepare', 2);
    const view = mount();
    const pressed = begin(view);
    await confirming.arrived();
    view.unmount();
    confirming.release();
    await act(() => pressed);
    expect(submit).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toBeNull();
    await nextPanelSays(LEFT);
  });

  it('the panel is left while the wallet is open: the approval sends nothing and asks nothing more, and the next panel says so', async () => {
    const fetchMock = api({ [PREPARE]: answer() });
    const view = mount();
    sign.mockImplementationOnce(async (xdr) => {
      view.unmount();
      return signedByOwner(xdr);
    });
    await press(view);
    expect(count(fetchMock, PREPARE)).toBe(1);
    expect(submit).not.toHaveBeenCalled();
    await nextPanelSays(LEFT);
  });

  it('the panel is left and the confirmation fails: the next panel still says that the payment was not sent', async () => {
    const fetchMock = api({ [PREPARE]: [answer(), refused(502, 'horizon_unavailable')] });
    const confirming = hold(fetchMock, '/prepare', 2);
    const view = mount();
    const pressed = begin(view);
    await confirming.arrived();
    view.unmount();
    confirming.release();
    await act(() => pressed);
    await nextPanelSays(LEFT);
  });
});

describe('point 3: the confirmation must be the identical unsigned transaction on the same network, not only the same hash', () => {
  const NOT_THE_SAME = 'NovaGift\'s confirmation did not describe the same payment that your wallet was shown, so the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). Press again to pay.';

  it.each([
    ['another transaction under the same hash', () => ({ xdr: answer('42').body.xdr })],
    ['the same transaction for another network', () => ({ networkPassphrase: Networks.PUBLIC })],
    ['the same transaction with another address to submit it to', () => ({ horizonUrl: 'https://horizon.example.org' })],
  ])('%s: the signature is discarded, nothing is submitted, and the page says so', async (_what, over) => {
    const first = answer();
    const fetchMock = api({ [PREPARE]: [first, { body: { ...first.body, ...over() } }] });
    const view = mount();
    await press(view);
    expect(count(fetchMock, PREPARE)).toBe(2);
    expect(submit).not.toHaveBeenCalled();
    expect(view.result.current.error).toBe(NOT_THE_SAME);
    expect(readPendingDeposit('proj_1')).toBeNull();
  });
});

describe("point 6: a confirmation that arrives after the payment's own time limit is not acted on", () => {
  const EXPIRED = "The payment's time limit passed before it could be sent, so the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). Press again in a few seconds for a new one.";
  /** The wallet answers with `left` seconds to the limit; the confirmation, with what the server says then, takes `seconds` to arrive. */
  async function confirmedLate(left: number, seconds: number, saysTime: boolean) {
    vi.useFakeTimers();
    const first = answer('41', 60);
    const limit = Date.parse(first.body.attempt.validUntil);
    sign.mockImplementationOnce(async (xdr) => {
      vi.setSystemTime(limit - left * 1000);
      return signedByOwner(xdr);
    });
    const fetchMock = api({ [PREPARE]: [first, { body: { ...first.body, serverTime: saysTime ? new Date(limit - left * 1000).toISOString() : undefined } }] });
    const confirming = hold(fetchMock, '/prepare', 2);
    const view = mount();
    const pressed = begin(view);
    await confirming.arrived();
    await act(() => vi.advanceTimersByTimeAsync(seconds * 1000));
    confirming.release();
    await act(() => pressed);
    return view;
  }

  it.each([
    ["by the server's time in it", true],
    ['by the time in the first answer, when it states none', false],
  ])('2 seconds were left and it took 8 to arrive (%s): nothing is submitted, and the page says that the limit passed', async (_what, saysTime) => {
    const view = await confirmedLate(2, 8, saysTime);
    expect(submit).not.toHaveBeenCalled();
    expect(view.result.current.error).toBe(EXPIRED);
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('10 seconds were left and it took 8: the payment is still sent', async () => {
    const view = await confirmedLate(10, 8, true);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(view.result.current.error).toBeNull();
  });

  // Test gap 3 of the review: the safeguard existed (payNow, lostLock before the second asking) and no test saw it removed.
  it("gap 3: a tab whose lease another tab took over during the server's wait does not reserve a payment", async () => {
    vi.useFakeTimers();
    const fetchMock = api({ [PREPARE]: [lookThrottled(8), answer()] });
    const view = mount();
    const pressed = begin(view);
    await act(() => vi.advanceTimersByTimeAsync(200));
    localStorage.setItem('novagift.pay.proj_1.' + OWNER, JSON.stringify({ id: 'another tab', at: Date.now() }));
    await act(() => vi.advanceTimersByTimeAsync(8_500));
    await act(() => pressed);
    expect(count(fetchMock, PREPARE)).toBe(1);
    expect(view.result.current.error).toBe(PAYMENT_OPEN_ELSEWHERE);
    expect(sign).not.toHaveBeenCalled();
  });

  // Test gap 4: the safeguard existed (mayAsk, tooClose) and no test saw it removed.
  it("gap 4: the wallet layer's own check takes the last seconds: the wallet is not asked for a payment too close to its limit", async () => {
    vi.useFakeTimers();
    api({ [PREPARE]: answer('41', 32) });
    const prompted = vi.fn();
    sign.mockImplementationOnce(async (xdr, _account, mayAsk) => {
      vi.setSystemTime(Date.now() + 3_000); // reading the wallet's network
      if (!mayAsk!()) throw new SignNotWantedError();
      prompted();
      return signedByOwner(xdr);
    });
    const view = mount();
    await press(view);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(prompted).not.toHaveBeenCalled();
    expect(view.result.current.error).toMatch(/is too close to its time limit/);
  });
});

describe("point 8: a changed device clock does not stop recovery, and an uncertain payment is called uncertain", () => {
  const HELD = 'b'.repeat(64);
  const HOUR = 3_600_000;
  const NEVER_MADE =
    'NovaGift checked Stellar: the payment that was held here was never made, and its time limit has passed, so it can no longer arrive. It is no longer held, and nothing left your wallet for it.';
  const UNCERTAIN =
    'It is not known yet whether your payment reached Stellar, and NovaGift has not recorded it yet. It keeps checking by itself, and your wallet will not be asked to pay again.';
  /** What the server's look answers: `limit` of the standing reservation of the held payment, or none; and the server's own time. */
  const look = (serverTime: number, limit: number | null) => ({
    body: {
      funding: makeFunding(),
      recorded: 0,
      attempt: limit === null ? null : { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(limit).toISOString(), mine: true, pastLimit: serverTime > limit, txHash: HELD },
      otherProjectId: null,
      serverTime: new Date(serverTime).toISOString(),
    },
  });
  const minutes = (n: number) => act(() => vi.advanceTimersByTimeAsync(n * 60_000));

  it("a device clock a day behind: Check again still reaches the server's look, which settles the payment by the server's time", async () => {
    const now = Date.now();
    storePendingDeposit('proj_1', { hash: HELD, validUntil: now - 60_000 });
    vi.useFakeTimers();
    vi.setSystemTime(now - 24 * HOUR);
    const fetchMock = api({ [DEPOSITS]: notFound, [RECONCILE]: look(now, null) });
    const view = mount();
    await checkAgain(view);
    expect(count(fetchMock, RECONCILE)).toBe(1);
    expect(view.result.current.notice?.text).toBe(NEVER_MADE);
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it.each([
    ['was throttled', refused(429, 'scan_throttled', { retryAfterSeconds: 10 })],
    ['failed', refused(502, 'horizon_unavailable')],
  ])("the scan of Check again %s: the server's look is still reached", async (_what, scan) => {
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() - 60_000, unresolved: true });
    const fetchMock = api({ [DEPOSITS]: notFound, [SCAN]: scan, [RECONCILE]: looked() });
    const view = mount();
    await checkAgain(view);
    expect(count(fetchMock, RECONCILE)).toBe(1);
    expect(view.result.current.notice?.text).toBe(NEVER_MADE);
  });

  it("before the limit by the server's time, a clock an hour ahead neither ends the waiting nor says that the limit has passed", async () => {
    const now = Date.now();
    const limit = now + 90_000;
    storePendingDeposit('proj_1', { hash: HELD, validUntil: limit });
    vi.useFakeTimers();
    vi.setSystemTime(now + HOUR);
    const fetchMock = api({ [DEPOSITS]: notFound, [RECONCILE]: look(now, limit) });
    const view = mount();
    await checkAgain(view);
    expect(view.result.current.unresolved).toBe(false);
    expect(view.result.current.error).toBe(UNCERTAIN);
    await minutes(2);
    expect(view.result.current.unresolved).toBe(false);
    expect(count(fetchMock, DEPOSITS), 'it goes on looking by itself').toBeGreaterThan(4);
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: HELD });
  });

  it('the clock jumps an hour while the submit times out: the payment is still found by itself once it lands', async () => {
    vi.useFakeTimers();
    const first = answer();
    const hash = first.body.attempt.txHash;
    api({ [PREPARE]: first, [DEPOSITS]: notFound, [RECONCILE]: refused(502, 'horizon_unavailable') });
    submit.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + HOUR);
      throw { response: { status: 504 } };
    });
    const view = mount();
    const pressed = begin(view);
    await minutes(1);
    await act(() => pressed);
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash });
    api({ [DEPOSITS]: recordedAs(hash) }); // it lands now
    await minutes(1);
    expect(view.told).toHaveBeenCalledWith(paidWith(hash));
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it('past its limit and still reserved on the server: it goes on looking at its pace, and ends by itself when the server says it is over', async () => {
    vi.useFakeTimers();
    const limit = Date.now() - 60_000;
    storePendingDeposit('proj_1', { hash: HELD, validUntil: limit, unresolved: true });
    let over = false;
    const fetchMock = api({ [DEPOSITS]: notFound, [RECONCILE]: () => look(Date.now(), over ? null : limit) });
    const view = mount();
    await minutes(5);
    const looks = count(fetchMock, RECONCILE);
    expect(looks, 'every 30 seconds at most').toBeLessThanOrEqual(12);
    expect(looks).toBeGreaterThanOrEqual(8);
    expect(view.result.current.unresolved, 'Check again and Pay again are on offer meanwhile').toBe(true);
    over = true;
    await minutes(1);
    expect(view.result.current.pending).toBeNull();
    expect(view.result.current.notice?.text).toBe(NEVER_MADE);
    const after = count(fetchMock, RECONCILE);
    await minutes(5);
    expect(count(fetchMock, RECONCILE), 'and it is over').toBe(after);
    expect(sign).not.toHaveBeenCalled();
  });

  it('a clock set back does not hold back Look for a missing payment', async () => {
    vi.useFakeTimers();
    const fetchMock = api({});
    const view = mount();
    await act(() => view.result.current.lookForPayment());
    vi.setSystemTime(Date.now() - 24 * HOUR);
    await act(() => view.result.current.lookForPayment());
    expect(view.result.current.error, 'the usual pace, not a day').toMatch(/^NovaGift looked for payments a moment ago\. Try again in 1[45] seconds\.$/);
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    await act(() => view.result.current.lookForPayment());
    expect(view.result.current.error).toBeNull();
    expect(count(fetchMock, SCAN)).toBe(2);
  });

  it('a payment the network accepted has reached Stellar; one whose submit got no answer may not have', async () => {
    api({ [PREPARE]: answer(), [DEPOSITS]: refused(502, 'horizon_unavailable') });
    const accepted = mount();
    await press(accepted);
    expect(accepted.result.current.error).toBe(
      'Your payment reached Stellar, but NovaGift has not recorded it yet. It keeps checking by itself, and your wallet will not be asked to pay again.',
    );
    accepted.unmount();
    storePendingDeposit('proj_1', null);

    submit.mockRejectedValueOnce({ response: { status: 504 } });
    const unanswered = mount();
    await press(unanswered);
    expect(unanswered.result.current.error).toBe(UNCERTAIN);
    await checkAgain(unanswered);
    expect(unanswered.result.current.error, 'nor does Check again know more').toBe(UNCERTAIN);
  });

  // Test gap 2 of the review, one test for each of the three checks: they existed and no test saw them removed.
  const stranger = Keypair.random().publicKey();
  const takeOver = () => act(() => useWalletStore.setState({ publicKey: stranger }));

  it.each([
    ['gap 2a: Check again before paying (checkEarlierPayment)', false],
    ['gap 2b: Check again for a held payment (the look)', true],
  ])("%s waits out the server's pace; another wallet takes over meanwhile: nothing more is asked with its session", async (_what, held) => {
    vi.useFakeTimers();
    if (held) storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() - 60_000, unresolved: true });
    const fetchMock = api({ [DEPOSITS]: notFound, [RECONCILE]: [lookThrottled(8), looked()] });
    const view = mount();
    let checked!: Promise<void>;
    await act(async () => {
      checked = held ? view.result.current.checkAgain() : view.result.current.checkEarlierPayment();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(count(fetchMock, RECONCILE)).toBe(1);
    takeOver();
    await act(() => vi.advanceTimersByTimeAsync(8_500));
    await act(() => checked);
    expect(count(fetchMock, RECONCILE)).toBe(1);
    expect(view.told).not.toHaveBeenCalled();
  });

  it('gap 2c: another wallet takes over while Check again waits for the scan: the hash is not looked up with its session', async () => {
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() - 60_000, unresolved: true });
    const fetchMock = api({ [DEPOSITS]: notFound, [RECONCILE]: looked() });
    const scanning = hold(fetchMock, '/scan');
    const view = mount();
    let checked!: Promise<void>;
    act(() => {
      checked = view.result.current.checkAgain();
    });
    await scanning.arrived();
    takeOver();
    scanning.release();
    await act(() => checked);
    expect(count(fetchMock, DEPOSITS)).toBe(1);
    expect(readPendingDeposit('proj_1'), 'kept for its owner').toMatchObject({ hash: HELD });
  });
});

describe('point 9: a payment that is listed as recorded settles at once, nothing hangs, and only a scheduled check is promised', () => {
  const HELD = 'b'.repeat(64);
  const unresolved = () => storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() - 60_000, amountAtomic: '60000000', unresolved: true });
  /** The budget grew: the held payment is recorded, and 6 XLM is still due. */
  const listedAndMoreDue = (): Funding => ({ ...makeFunding(), deposits: paidWith(HELD).deposits });

  it('Pay again: the funding it reads first lists the held payment, and nothing is due: it is settled, and nothing is prepared', async () => {
    unresolved();
    const fetchMock = api({ [FUNDING]: { body: { funding: paidWith(HELD) } } });
    const view = mount();
    await act(() => view.result.current.payAgain());
    expect(view.result.current.notice?.text).toBe('This project is already funded in full, so your wallet was not asked.');
    expect(view.result.current.pending).toBeNull();
    expect(count(fetchMock, PREPARE)).toBe(0);
  });

  it('Pay again: that funding lists the held payment and more is due: it is settled and said to be recorded, and the wallet is not asked by this press', async () => {
    unresolved();
    const fetchMock = api({ [FUNDING]: { body: { funding: listedAndMoreDue() } }, [PREPARE]: answer() });
    const view = mount();
    await act(() => view.result.current.payAgain());
    expect(view.result.current.notice?.text).toBe('Your first payment is recorded, so it was not replaced and your wallet was not asked.');
    expect(view.result.current.pending).toBeNull();
    expect(view.told).toHaveBeenCalledWith(listedAndMoreDue());
    expect(count(fetchMock, PREPARE)).toBe(0);
    expect(sign).not.toHaveBeenCalled();
  });

  it.each([
    [1, 'Found and recorded a payment for this event.'],
    [0, 'That deposit was already recorded for this event.'],
  ])('Check again: the scan lists the held payment (%i newly recorded) and the record call fails: it is settled by the scan', async (recorded, said) => {
    unresolved();
    api({ [DEPOSITS]: [notFound, refused(502, 'horizon_unavailable')], [SCAN]: { body: { recorded, complete: true, funding: paidWith(HELD) } } });
    const view = mount();
    await checkAgain(view);
    expect(view.result.current.pending).toBeNull();
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.notice?.text).toBe(said);
    expect(view.told).toHaveBeenCalledWith(paidWith(HELD));
  });

  it('the automatic check: its scan lists the held payment while the record call fails: settled by the scan', async () => {
    vi.useFakeTimers();
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() + 120_000 });
    api({ [DEPOSITS]: refused(502, 'horizon_unavailable'), [SCAN]: { body: { recorded: 1, complete: true, funding: paidWith(HELD) } } });
    const view = mount();
    await act(() => vi.advanceTimersByTimeAsync(3_500));
    expect(view.result.current.pending).toBeNull();
    expect(view.told).toHaveBeenCalledWith(paidWith(HELD));
  });

  it('an automatic scan that never answers: Check again works at once, and the automatic checks go on after 30 seconds', async () => {
    vi.useFakeTimers();
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() + 600_000 });
    const fetchMock = api({ [DEPOSITS]: notFound, [RECONCILE]: refused(502, 'horizon_unavailable') });
    hold(fetchMock, '/scan'); // never released
    const view = mount();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect([count(fetchMock, DEPOSITS), count(fetchMock, SCAN)]).toEqual([1, 1]);
    await checkAgain(view);
    expect(count(fetchMock, DEPOSITS), 'the press was not ignored').toBeGreaterThan(1);
    expect(view.result.current.error).not.toBeNull();
    const before = count(fetchMock, DEPOSITS);
    await act(() => vi.advanceTimersByTimeAsync(70_000));
    expect(count(fetchMock, DEPOSITS), 'and the page goes on by itself').toBeGreaterThan(before);
  });

  it('the scan a press asks for never answers either: the press ends', async () => {
    vi.useFakeTimers();
    const fetchMock = api({});
    hold(fetchMock, '/scan');
    const view = mount();
    act(() => void view.result.current.lookForPayment());
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(view.result.current.stage).toBe('idle');
    expect(view.result.current.error).not.toBeNull();
  });

  const throttled = refused(429, 'scan_throttled', { retryAfterSeconds: 10 });
  it('a throttled Check again for a held payment promises the next check, and there is one', async () => {
    vi.useFakeTimers();
    unresolved();
    const fetchMock = api({ [DEPOSITS]: notFound, [SCAN]: throttled, [RECONCILE]: refused(502, 'horizon_unavailable') });
    const view = mount();
    await checkAgain(view);
    expect(view.result.current.error).toBe('NovaGift looked for this payment a moment ago. It keeps checking by itself.');
    const before = count(fetchMock, DEPOSITS);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(count(fetchMock, DEPOSITS)).toBeGreaterThan(before);
  });

  it('the same with nothing held any more: no check is scheduled, so none is promised', async () => {
    api({ [SCAN]: throttled });
    const view = mount();
    await checkAgain(view);
    expect(view.result.current.error).toBe('NovaGift looked for payments a moment ago. Try again in 10 seconds.');
  });

  // Test gap 5 of the review: the safeguard existed (recordOnce, within) and no test saw it removed.
  it('gap 5: a record call that never answers ends the press after 30 seconds: the payment lock is free again, and the payment stays held', async () => {
    vi.useFakeTimers();
    const first = answer();
    const fetchMock = api({ [PREPARE]: first });
    const recording = hold(fetchMock, '/deposits'); // never released
    const view = mount();
    const pressed = begin(view);
    await recording.arrived();
    expect(paymentOpenHere('proj_1', OWNER)).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(paymentOpenHere('proj_1', OWNER)).toBe(false);
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: first.body.attempt.txHash });
    view.unmount();
    recording.release();
    await pressed;
  });
});

describe('point 7: a panel that is closed for funding opens no wallet, and an ended event is not offered again', () => {
  const CLOSED = 'This event has ended, so it takes no more funding.';
  const CLOSED_MEANWHILE = 'Funding was closed while this payment was being prepared, so your wallet was not asked.';
  const ended = refused(409, 'not_eligible', { reason: 'event_ended' });
  const panel = (closed: string | null = null) => <FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={OWNER} onRecorded={vi.fn()} closed={closed} />;

  it.each([
    ['what is still due', '/funding', [0, 0]],
    ['the prepared payment', '/deposits/prepare', [1, 0]],
  ])('the panel is closed while %s is on its way: the late answer opens no wallet, and the panel says so', async (_what, path, [prepares, signatures]) => {
    const fetchMock = api({ [PREPARE]: answer() });
    const late = hold(fetchMock, path);
    const view = render(panel(), { wrapper });
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await late.arrived();
    view.rerender(panel(CLOSED));
    late.release();
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(CLOSED_MEANWHILE);
    expect([count(fetchMock, PREPARE), sign.mock.calls.length]).toEqual([prepares, signatures]);
    expect(screen.getByTestId('funding-closed')).toHaveTextContent(CLOSED);
  });

  it("the panel is closed during the wallet layer's own check: the wallet is not asked", async () => {
    api({ [PREPARE]: answer() });
    const prompted = vi.fn();
    const view = render(panel(), { wrapper });
    sign.mockImplementationOnce(async (xdr, _account, mayAsk) => {
      view.rerender(panel(CLOSED));
      if (!mayAsk!()) throw new SignNotWantedError();
      prompted();
      return signedByOwner(xdr);
    });
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(CLOSED_MEANWHILE);
    expect(prompted).not.toHaveBeenCalled();
  });

  it('the server says that the event has ended: the pay button is disabled, and Check again stays, also after it found nothing', async () => {
    api({ [PREPARE]: ended, [RECONCILE]: looked() });
    render(panel(), { wrapper });
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(/^This event has ended, so no payment was prepared and your wallet was not asked\./);
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    await userEvent.click(screen.getByTestId('deposit-recheck'));
    expect(await screen.findByText(/^No earlier payment for this event was found on Stellar\. This event has ended/)).toBeInTheDocument();
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    expect(screen.getByTestId('deposit-recheck')).toBeEnabled();
  });

  it('the event ends between the approval and the confirmation, and the panel closes: Check again, which the sentence names, is there, and never says "You can pay now"', async () => {
    const fetchMock = api({ [PREPARE]: [answer(), ended], [RECONCILE]: looked() });
    const confirming = hold(fetchMock, '/deposits/prepare', 2);
    const view = render(panel(), { wrapper });
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await confirming.arrived();
    view.rerender(panel(CLOSED));
    confirming.release();
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('This event has ended, so the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it).');
    expect(submit).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('deposit-recheck'));
    expect(await screen.findByText(/^No earlier payment for this event was found on Stellar\./)).toBeInTheDocument();
    expect(screen.queryByText(/You can pay now/)).toBeNull();
    expect(screen.getByTestId('deposit-recheck')).toBeEnabled();
  });

  it('closed for another reason (the gifts were sent): Check again that finds nothing does not offer a payment either', async () => {
    api({ [PREPARE]: [answer(), refused(502, 'horizon_unavailable')], [RECONCILE]: looked() });
    const view = render(panel(), { wrapper });
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await screen.findByTestId('funding-error');
    view.rerender(panel('Gifts were sent, so this project takes no more funding.'));
    await userEvent.click(screen.getByTestId('deposit-recheck'));
    expect(await screen.findByText('No earlier payment for this project was found on Stellar. Funding is closed, so no new payment can be prepared for it.')).toBeInTheDocument();
  });

  it("the same on the front page's payment step", async () => {
    api({ [PREPARE]: ended });
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={OWNER} autoStart={false} onPaid={vi.fn()} />, { wrapper });
    await userEvent.click(screen.getByTestId('gift-pay'));
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(/^This gift has ended/);
    expect(screen.getByTestId('gift-pay')).toBeDisabled();
    expect(screen.getByTestId('gift-pay-recheck')).toBeEnabled();
  });

  it('any other refusal leaves the pay button as it was', async () => {
    api({ [PREPARE]: refused(409, 'history_incomplete') });
    render(panel(), { wrapper });
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await screen.findByTestId('funding-error');
    expect(screen.getByTestId('fund-with-wallet')).toBeEnabled();
  });
});

describe('point 10: a payment that failed at the submit is known to every tab of this browser', () => {
  const failedAtSubmit = () => submit.mockRejectedValueOnce({ response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed' } } } } });
  const look = (first: ReturnType<typeof answer>) =>
    looked(makeFunding(), { attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: first.body.attempt.validUntil, mine: true, pastLimit: false } });
  /** A tab duplicated while the first one's payment is being prepared: it has a copy of the tab's storage, and hears of the failure in no other way. */
  async function duplicateOfAFailedTab(fetchMock: Api) {
    const reserving = hold(fetchMock, '/prepare');
    const original = mount();
    const pressed = begin(original);
    await reserving.arrived();
    const copy = { ...sessionStorage };
    expect(copy[reservationKeyName('proj_1', OWNER)]).toBeDefined();
    reserving.release();
    await act(() => pressed);
    expect(original.result.current.error).toMatch(/^The payment failed on the Stellar network: /);
    original.unmount();
    sessionStorage.clear();
    Object.entries(copy).forEach(([name, value]) => sessionStorage.setItem(name, value));
    return mount();
  }

  it('a duplicated tab does not ask the wallet for the same payment: it is held there too', async () => {
    const first = answer();
    const fetchMock = api({ [PREPARE]: first, [DEPOSITS]: notFound, [RECONCILE]: look(first) });
    failedAtSubmit();
    const duplicate = await duplicateOfAFailedTab(fetchMock);
    expect(duplicate.result.current.pending).toMatchObject({ hash: first.body.attempt.txHash });
    await press(duplicate);
    expect(sign, 'once in all').toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(duplicate.result.current.error).toBe('An earlier payment is still being confirmed. Check it first; it will not be paid twice.');
  });

  it('once the server has settled it, the duplicated tab pays the new one', async () => {
    const first = answer('41');
    const fresh = answer('42');
    const fetchMock = api({
      [PREPARE]: [first, first, fresh, fresh],
      [DEPOSITS]: (body) => ((body as { txHash: string }).txHash === first.body.attempt.txHash ? notFound : recordedAs((body as { txHash: string }).txHash)),
      [RECONCILE]: [look(first), looked()],
    });
    failedAtSubmit();
    const duplicate = await duplicateOfAFailedTab(fetchMock);
    await checkAgain(duplicate);
    await press(duplicate);
    expect(sign.mock.calls.map(([xdr]) => xdr)).toEqual([first.body.xdr, fresh.body.xdr]);
    expect(duplicate.told).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });
});

describe('point 11: one mounted panel keeps its key until the reservation settles, also when a storage write fails once', () => {
  const NAME = reservationKeyName('proj_1', OWNER);
  const keys = (fetchMock: Api) =>
    fetchMock.mock.calls.filter(([url]) => /\/deposits\/(prepare|reconcile)$/.test(String(url))).map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
  /** The next write of the key fails, and only that one. */
  function oneWriteFails() {
    const real = Storage.prototype.setItem;
    let failed = false;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name: string, value: string) {
      if (this === sessionStorage && name === NAME && !failed) {
        failed = true;
        throw new DOMException('full', 'QuotaExceededError');
      }
      real.call(this, name, value);
    });
  }

  it('the write fails once, the wallet is declined, the next press and Check again ask with the same key, which is then kept for a reload too', async () => {
    const first = answer();
    const fetchMock = api({ [PREPARE]: first, [RECONCILE]: looked() });
    oneWriteFails();
    sign.mockRejectedValueOnce('User declined access');
    sign.mockRejectedValueOnce('User declined access');
    const view = mount();
    await press(view);
    expect(sessionStorage.getItem(NAME)).toBeNull();
    await press(view);
    expect(new Set(keys(fetchMock)).size).toBe(1);
    expect(sessionStorage.getItem(NAME), 'storage takes it again').toBe(keys(fetchMock)[0]);
    await act(() => view.result.current.checkEarlierPayment());
    expect(keys(fetchMock)).toHaveLength(3);
    expect(new Set(keys(fetchMock)).size).toBe(1);
  });

  it('gap 6: storage silently ignores the write: the panel holds its own key through a decline, a second press and the confirmation', async () => {
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name: string, value: string) {
      if (this !== sessionStorage) real.call(this, name, value);
    });
    const fetchMock = api({ [PREPARE]: answer() });
    sign.mockRejectedValueOnce('User declined access');
    const view = mount();
    await press(view);
    await press(view);
    expect(view.told).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(keys(fetchMock)).toHaveLength(3);
    expect(new Set(keys(fetchMock)).size).toBe(1);
  });

  it("the tab's storage loses the key while the panel is open: the panel goes on with its own", async () => {
    const fetchMock = api({ [PREPARE]: answer() });
    sign.mockRejectedValueOnce('User declined access');
    const view = mount();
    await press(view);
    sessionStorage.clear();
    await press(view);
    expect(view.told).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(new Set(keys(fetchMock)).size).toBe(1);
  });

  it('settled, the key is gone from the panel as well: the next reservation has a new one', async () => {
    const fetchMock = api({ [PREPARE]: refused(409, 'history_incomplete'), [RECONCILE]: looked() });
    const view = mount();
    await press(view);
    await act(() => view.result.current.checkEarlierPayment()); // nothing is reserved any more
    await press(view);
    const [first, checked, next] = keys(fetchMock);
    expect(checked).toBe(first);
    expect(next).not.toBe(first);
  });
});

describe('the safeguards of points 2, 5, 7, 8 and 9 at their other places', () => {
  const HELD = 'b'.repeat(64);
  const CLOSED = 'This event has ended, so it takes no more funding.';
  const CLOSED_MEANWHILE = 'Funding was closed while this payment was being prepared, so your wallet was not asked.';
  const panel = (closed: string | null = null) => <FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={OWNER} onRecorded={vi.fn()} closed={closed} />;

  it('point 2: the panel was left while the wallet was open and opened again before the approval: the panel on screen says at once that the payment was not sent', async () => {
    api({ [PREPARE]: answer() });
    let approve!: () => void;
    sign.mockImplementationOnce((xdr) => new Promise((resolve) => (approve = () => resolve(signedByOwner(xdr)))));
    const first = mount();
    const pressed = begin(first);
    await waitFor(() => expect(sign).toHaveBeenCalledTimes(1));
    first.unmount();
    const returned = mount();
    expect(returned.result.current.error).toBeNull();
    await act(async () => {
      approve();
      await pressed;
    });
    expect(submit).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(returned.result.current.error).toBe(
        'You left this page before the payment you approved could be confirmed with NovaGift, so it was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). Press once more and your wallet will be asked again.',
      ),
    );
    expect(returned.result.current.earlierPaymentUnknown).toBe(true);
    expect(returned.result.current.pending).toBeNull();
  });

  it('point 5: the confirmation is a 200 whose funding already lists the signed payment: it is recorded, and nothing is sent', async () => {
    const first = answer();
    const funding = paidWith(first.body.attempt.txHash);
    api({ [PREPARE]: [first, { body: { ...first.body, funding } }] });
    const view = mount();
    await press(view);
    expect(submit).not.toHaveBeenCalled();
    expect(view.result.current.notice?.text).toBe('The payment you just approved is already on Stellar, and NovaGift has recorded it.');
  });

  it('point 7: closed while what is due is read, with no wallet connected: no wallet connection is opened', async () => {
    useWalletStore.setState({ connected: false, publicKey: '' });
    const fetchMock = api({});
    const late = hold(fetchMock, '/funding');
    const view = render(panel(), { wrapper });
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await late.arrived();
    view.rerender(panel(CLOSED));
    late.release();
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(CLOSED_MEANWHILE);
    expect(connect).not.toHaveBeenCalled();
  });

  it('point 7: closed while the account is read: nothing is reserved', async () => {
    const fetchMock = api({ [PREPARE]: answer() });
    const view = render(panel(), { wrapper });
    await screen.findByTestId('fund-with-wallet');
    const late = hold(fetchMock, '/accounts/' + OWNER);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await late.arrived();
    view.rerender(panel(CLOSED));
    late.release();
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(CLOSED_MEANWHILE);
    expect(count(fetchMock, PREPARE)).toBe(0);
  });

  it('point 7: closed while Pay again is prepared: the first payment is not set aside', async () => {
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() - 60_000, unresolved: true });
    const fetchMock = api({ [PREPARE]: answer(), [DEPOSITS]: notFound });
    const late = hold(fetchMock, '/deposits/prepare');
    const view = render(panel(), { wrapper });
    await userEvent.click(screen.getByTestId('deposit-pay-again'));
    await late.arrived();
    view.rerender(panel(CLOSED));
    late.release();
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(CLOSED_MEANWHILE);
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: HELD, unresolved: true });
    expect(readSupersededDeposits('proj_1')).toEqual([]);
    expect(sign).not.toHaveBeenCalled();
  });

  it.each([
    ['the look', '/deposits/reconcile', 1],
    ['the record call after it', '/deposits', 2],
  ])('point 8: the payment is forgotten while an automatic check waits for %s: the late answer says nothing about it, and the key of the next reservation stays', async (_what, path, nth) => {
    vi.useFakeTimers();
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() - 60_000, unresolved: true });
    const fetchMock = api({ [DEPOSITS]: notFound, [RECONCILE]: looked() });
    const late = hold(fetchMock, path, nth);
    const view = mount();
    await act(() => vi.advanceTimersByTimeAsync(3_500));
    await late.arrived();
    act(() => view.result.current.forgetUnresolved());
    sessionStorage.setItem(reservationKeyName('proj_1', OWNER), 'the-next-reservation');
    late.release();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(view.result.current.notice).toBeNull();
    expect(sessionStorage.getItem(reservationKeyName('proj_1', OWNER))).toBe('the-next-reservation');
  });

  it('point 8: another tab settles the payment while Check again waits for the look: the late answer says nothing about it', async () => {
    const limit = Date.now() - 60_000;
    storePendingDeposit('proj_1', { hash: HELD, validUntil: limit, unresolved: true });
    const standing = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(limit).toISOString(), mine: true, pastLimit: true, txHash: HELD };
    const fetchMock = api({ [DEPOSITS]: notFound, [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: standing, otherProjectId: null } } });
    const late = hold(fetchMock, '/deposits/reconcile');
    const view = mount();
    let checked!: Promise<void>;
    act(() => {
      checked = view.result.current.checkAgain();
    });
    await late.arrived();
    act(() => storePendingDeposit('proj_1', null));
    late.release();
    await act(() => checked);
    expect([view.result.current.error, view.result.current.notice]).toEqual([null, null]);
  });

  it('point 9: Pay again reads what is due a second time (the wallet took long), and that answer lists the first payment: it is settled and said', async () => {
    vi.useFakeTimers();
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() - 60_000, unresolved: true });
    const listed = { ...makeFunding(), deposits: paidWith(HELD).deposits };
    const fetchMock = api({ [FUNDING]: [{ body: { funding: makeFunding() } }, { body: { funding: listed } }], [DEPOSITS]: notFound, [PREPARE]: answer() });
    useWalletStore.setState({ liveAddress: () => new Promise((resolve) => setTimeout(() => resolve(OWNER), 6_000)) });
    const view = mount();
    let pressed!: Promise<void>;
    act(() => {
      pressed = view.result.current.payAgain();
    });
    await act(() => vi.advanceTimersByTimeAsync(7_000));
    await act(() => pressed);
    expect(view.result.current.pending).toBeNull();
    expect(view.result.current.notice?.text).toBe('Your first payment is recorded, so it was not replaced and your wallet was not asked.');
    expect(count(fetchMock, PREPARE)).toBe(0);
  });
});

describe('a project that is offered no payment for the two newer reasons (gifts_sent, distribution_wallet)', () => {
  const notOffered = (reason: string) => refused(409, 'not_eligible', { reason });
  const OWN_ACCOUNT = (subject: string) =>
    `The wallet that owns this ${subject} is the account NovaGift pays gifts from, so it cannot fund this ${subject}: no payment was prepared and your wallet was not asked.`;

  it.each([
    ['project', 'Gifts were sent, so this project takes no more funding: the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it).'],
    ['gift', 'This gift was sent, so it takes no more funding: the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it).'],
  ] as const)('gifts_sent after the wallet signed, for a %s: what NovaGift did, not what the wallet did, with Check again on offer and no further payment', async (subject, sentence) => {
    api({ [PREPARE]: [answer(), notOffered('gifts_sent')] });
    const view = mount(subject);
    await press(view);
    expect(view.result.current.error).toBe(sentence);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(view.result.current.ended, 'the page no longer offers the payment').toBe(true);
    expect(submit).not.toHaveBeenCalled();
  });

  it('gifts_sent before the wallet: the pay button is disabled and Check again stays, also after it found nothing', async () => {
    api({ [PREPARE]: notOffered('gifts_sent'), [RECONCILE]: looked() });
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={OWNER} onRecorded={vi.fn()} />, { wrapper });
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(/^Gifts were sent, so this project takes no more funding\. No payment was prepared/);
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    await userEvent.click(screen.getByTestId('deposit-recheck'));
    expect(await screen.findByText('No earlier payment for this project was found on Stellar. Gifts were sent, so this project takes no more funding.')).toBeInTheDocument();
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    expect(screen.getByTestId('deposit-recheck')).toBeEnabled();
  });

  it.each(['project', 'gift'] as const)("distribution_wallet, for a %s: one plain sentence says why, and no wallet is asked; there is no earlier payment to look for", async (subject) => {
    api({ [PREPARE]: notOffered('distribution_wallet') });
    const view = mount(subject);
    await press(view);
    expect(view.result.current.error).toBe(OWN_ACCOUNT(subject));
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
    expect(sign).not.toHaveBeenCalled();
  });
});

// The lead's second ruling on tx_bad_seq. It proves only that the sequence number was used, and what used it can be this
// very payment, submitted before from another tab or by the wallet itself.
describe('the network did not take the submit (tx_bad_seq): not known yet whether the payment arrived; held, looked for, and settled by the server', () => {
  const NOT_TAKEN =
    'Not confirmed yet. This also happens when your wallet or another tab has already paid. NovaGift keeps checking; Check again looks now. Your wallet will not be asked again until this is settled.';
  const NEVER_TAKEN =
    'NovaGift checked Stellar: the payment that was held here was never made, and another transaction of your account took its place, so it can no longer arrive. It is no longer held, and nothing left your wallet for it.';
  const refusedWith = (transaction?: string) => submit.mockRejectedValueOnce({ response: { status: 400, data: { extras: { result_codes: { transaction } } } } });
  /** The server's look: the payment's reservation still stands, or (null) it is over. Its limit is still ahead by the server's time. */
  const look = (first: ReturnType<typeof answer> | null) => ({
    body: {
      funding: makeFunding(),
      recorded: 0,
      attempt: first && { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: first.body.attempt.validUntil, mine: true, pastLimit: false, txHash: first.body.attempt.txHash },
      otherProjectId: null,
      serverTime: new Date().toISOString(),
    },
  });

  it('this very payment had arrived: it is recorded at once, and never said not to have moved', async () => {
    const first = answer();
    api({ ...onLedger('testnet'), [PREPARE]: first });
    refusedWith('tx_bad_seq');
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBeNull();
    await waitFor(() => expect(view.result.current.notice?.text).toBe('Deposit of 6 XLM verified on Stellar.'));
    expect(view.told).toHaveBeenCalledWith(paidWith(first.body.attempt.txHash));
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it("the server's look finds it where the hash was not listed yet: recorded as well", async () => {
    const first = answer();
    const paid = paidWith(first.body.attempt.txHash);
    api({ [PREPARE]: first, [DEPOSITS]: notFound, [RECONCILE]: looked(paid, { recorded: 1 }) });
    refusedWith('tx_bad_seq');
    const view = mount();
    await press(view);
    expect(view.result.current.notice?.text).toBe('Found and recorded a payment for this event.');
    expect(view.told).toHaveBeenCalledWith(paid);
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('not found, and its reservation still stands: not known yet, held in every tab, Check again on offer, no second wallet request; then its own look settles it, before the time limit', async () => {
    vi.useFakeTimers();
    const first = answer('41', 600);
    const hash = first.body.attempt.txHash;
    let arrived = false;
    const fetchMock = api({ [PREPARE]: first, [DEPOSITS]: notFound, [RECONCILE]: () => (arrived ? looked(paidWith(hash), { recorded: 1 }) : look(first)) });
    refusedWith('tx_bad_seq');
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBe(NOT_TAKEN);
    expect(view.result.current.error).not.toMatch(/No funds moved|nothing left your wallet/);
    expect(view.result.current.pending).toMatchObject({ hash });
    expect(view.result.current.unresolved, 'its limit has not passed').toBe(false);
    expect(localStorage.getItem(PENDING), 'every tab holds it').toContain(hash);
    await press(view);
    expect(sign, 'the wallet is not asked again').toHaveBeenCalledTimes(1);
    expect(count(fetchMock, PREPARE)).toBe(2);
    await checkAgain(view);
    expect(view.result.current.pending).toMatchObject({ hash });
    arrived = true;
    await act(() => vi.advanceTimersByTimeAsync(60_000)); // nobody presses anything
    expect(view.told).toHaveBeenCalledWith(paidWith(hash));
    expect(view.result.current.pending).toBeNull();
  });

  it('the server has proven that it never arrived (another transaction holds its place): said so before the time limit, and the next press pays with a new one', async () => {
    const first = answer('41');
    const fresh = answer('42');
    api({ [PREPARE]: [first, first, fresh, fresh], [DEPOSITS]: (body) => ((body as { txHash: string }).txHash === first.body.attempt.txHash ? notFound : recordedAs((body as { txHash: string }).txHash)), [RECONCILE]: look(null) });
    refusedWith('tx_bad_seq');
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.notice?.text).toBe(NEVER_TAKEN);
    expect(readPendingDeposit('proj_1')).toBeNull();
    await press(view);
    expect(sign.mock.calls.map(([xdr]) => xdr)).toEqual([first.body.xdr, fresh.body.xdr]);
    expect(view.told).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });

  it('proven over a few seconds after its time limit: the time limit is named, not another transaction, which nobody may have made', async () => {
    const limit = Date.now() - 7_000;
    storePendingDeposit('proj_1', { hash: 'b'.repeat(64), validUntil: limit, notTaken: true });
    api({ [DEPOSITS]: notFound, [RECONCILE]: look(null) });
    const view = mount();
    await checkAgain(view);
    expect(view.result.current.notice?.text).toBe(
      'NovaGift checked Stellar: the payment that was held here was never made, and its time limit has passed, so it can no longer arrive. It is no longer held, and nothing left your wallet for it.',
    );
  });

  it('the page is loaded again meanwhile: what the network answered is remembered with the payment, and Check again settles it the same way', async () => {
    const first = answer();
    api({ [PREPARE]: first, [DEPOSITS]: notFound, [RECONCILE]: [look(first), look(null)] });
    refusedWith('tx_bad_seq');
    const before = mount();
    await press(before);
    before.unmount();
    const after = mount();
    expect(after.result.current.pending).toMatchObject({ hash: first.body.attempt.txHash });
    await checkAgain(after);
    expect(after.result.current.notice?.text).toBe(NEVER_TAKEN);
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('the look cannot be completed, or the hash cannot be asked for: nothing is known, so it stays held', async () => {
    for (const routes of [{ [DEPOSITS]: notFound, [RECONCILE]: refused(502, 'horizon_unavailable') }, { [DEPOSITS]: refused(502, 'horizon_unavailable'), [RECONCILE]: look(null) }]) {
      const first = answer();
      api({ [PREPARE]: first, ...routes });
      refusedWith('tx_bad_seq');
      const view = mount();
      await press(view);
      expect(view.result.current.error).toBe(NOT_TAKEN);
      expect(readPendingDeposit('proj_1')).toMatchObject({ hash: first.body.attempt.txHash });
      view.unmount();
      storePendingDeposit('proj_1', null);
    }
  });

  it("the server's pace is waited out on screen, and the look is asked once more", async () => {
    vi.useFakeTimers();
    const first = answer('41', 600);
    const fetchMock = api({ [PREPARE]: first, [DEPOSITS]: notFound, [RECONCILE]: [lookThrottled(8), look(null)] });
    refusedWith('tx_bad_seq');
    const view = mount();
    const pressed = begin(view);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(view.result.current.notice?.text).toBe('NovaGift looked for payments for this project a moment ago and is looking once more. This takes about 8 seconds, and your wallet is not asked meanwhile.');
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    await act(() => pressed);
    expect(count(fetchMock, RECONCILE)).toBe(2);
    expect(view.result.current.notice?.text).toBe(NEVER_TAKEN);
  });

  it('it failed on the ledger: said as that', async () => {
    api({ [PREPARE]: answer(), [DEPOSITS]: refused(400, 'deposit_failed') });
    refusedWith('tx_bad_seq');
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBe('That transaction failed on the Stellar ledger, so no funds arrived. The network charged its fee.');
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it.each([
    'tx_too_late', 'tx_too_early', 'tx_insufficient_fee', 'tx_insufficient_balance', 'tx_bad_auth', 'tx_bad_auth_extra', 'tx_no_source_account',
    'tx_missing_operation', 'tx_not_supported', 'tx_internal_error', 'a code nobody knows', undefined,
  ])(
    'every refusal of the submit except tx_failed is the same question (%s): not known yet, and held',
    async (code) => {
      const first = answer();
      api({ [PREPARE]: first, [DEPOSITS]: notFound, [RECONCILE]: look(first) });
      refusedWith(code);
      const view = mount();
      await press(view);
      expect(view.result.current.error).toBe(NOT_TAKEN);
      expect(readPendingDeposit('proj_1')).toMatchObject({ hash: first.body.attempt.txHash });
    },
  );

  it('a payment that is only held is still never dropped before its own time limit', async () => {
    storePendingDeposit('proj_1', { hash: 'b'.repeat(64), validUntil: Date.now() + 60_000 });
    api({ [DEPOSITS]: notFound, [RECONCILE]: look(null) });
    const view = mount();
    await checkAgain(view);
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: 'b'.repeat(64) });
  });
});

// Nothing simulated is presented as real: on the local simulation a deposit was said to be "verified on Stellar".
describe('a verified deposit is said to be on the ledger that the server names, and on none until it has', () => {
  it.each([
    ['simulated', 'Deposit of 6 XLM verified on the local simulation.'],
    ['testnet', 'Deposit of 6 XLM verified on Stellar.'],
    [null, 'Deposit of 6 XLM verified.'],
  ] as const)('%s', async (network, headline) => {
    const first = answer();
    api({ ...onLedger(network), [PREPARE]: first });
    const view = mount();
    await press(view);
    await waitFor(() => expect(view.result.current.notice?.text).toBe(headline));
    expect(view.result.current.notice?.deposit).toEqual(paidWith(first.body.attempt.txHash).deposits[0]);
  });

  it('verified before the settings have answered: it names no ledger, and names the right one as soon as they have', async () => {
    const fetchMock = api({ ...onLedger('simulated'), [PREPARE]: answer() });
    const settings = hold(fetchMock, '/api/qr/settings');
    const view = mount();
    await settings.arrived();
    await press(view);
    expect(view.result.current.notice?.text).toBe('Deposit of 6 XLM verified.');
    settings.release();
    await waitFor(() => expect(view.result.current.notice?.text).toBe('Deposit of 6 XLM verified on the local simulation.'));
  });
});

// The verifier's five corrections before the freeze (V1 to V5) and the smaller ones after them.
describe('V1: Check again looks, also when the project is paid in full by then', () => {
  /** The page as it is once it was told that the project is paid by another payment, while this one was approved. */
  async function discardedWhilePaid(subject: 'project' | 'gift', look: ReturnType<typeof looked>) {
    const other = paidWith('c'.repeat(64));
    const fetchMock = api({ [PREPARE]: [answer(), refused(409, 'nothing_due', { funding: other, recorded: 1 })], [RECONCILE]: look });
    const view = renderHook(({ funding }: { funding: Funding }) => useEventDeposit('proj_1', funding, OWNER, vi.fn(), subject), { wrapper, initialProps: { funding: makeFunding() } });
    await act(() => view.result.current.payWithWallet());
    expect(view.result.current.error).toContain('Check again finds it');
    view.rerender({ funding: other }); // the page heard the paid funding
    await act(() => view.result.current.checkEarlierPayment());
    return { fetchMock, view, other };
  }

  it.each([
    ['project', 'No other payment for this project was found on Stellar. It is already funded in full.'],
    ['gift', 'No other payment for this gift was found on Stellar. It is already paid in full.'],
  ] as const)('for a %s: the look is asked, and what is said is not that the wallet was not asked', async (subject, sentence) => {
    const { fetchMock, view } = await discardedWhilePaid(subject, looked(paidWith('c'.repeat(64))));
    expect(count(fetchMock, RECONCILE)).toBe(1);
    expect(view.result.current.notice?.text).toBe(sentence);
    expect(view.result.current.error).toBeNull();
  });

  it('the approved payment did arrive: found and recorded', async () => {
    const both = { ...paidWith('c'.repeat(64)), deposits: [...paidWith('c'.repeat(64)).deposits, ...paidWith('d'.repeat(64)).deposits] };
    const { view } = await discardedWhilePaid('project', looked(both, { recorded: 1 }));
    expect(view.result.current.notice?.text).toBe('Found and recorded a payment for this event.');
  });

  it('its reservation still stands, so it may yet arrive: Check again stays', async () => {
    const standing = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(Date.now() + 90_000).toISOString(), mine: false };
    const { view } = await discardedWhilePaid('project', looked(paidWith('c'.repeat(64)), { attempt: standing }));
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
  });
});

describe('V2: Check again also asks the scan by memo, which sees a payment from another wallet', () => {
  const otherWallet = (named: string) =>
    `No unrecorded payment for this ${named} was found. A payment with this ${named}'s memo arrived from a different wallet, so it cannot be counted. Only payments from the ${named}'s own wallet are credited.`;
  const NOT_LOOKED = (subject: string) =>
    `No earlier payment for this ${subject} was found on Stellar, but NovaGift could not look for one from another wallet just now. Press Check again in a moment, or pay now.`;
  const recheck = (view: View) => act(() => view.result.current.checkEarlierPayment());
  const refusedScan = { body: { recorded: 0, found: 1, refused: 1, complete: true, funding: makeFunding() } };

  it.each([
    ['project', 'event'],
    ['gift', 'gift'],
  ] as const)('for a %s: one from another wallet is said, never "You can pay now"', async (subject, named) => {
    const fetchMock = api({ [RECONCILE]: looked(), [SCAN]: refusedScan });
    const view = mount(subject);
    await recheck(view);
    expect([count(fetchMock, RECONCILE), count(fetchMock, SCAN)]).toEqual([1, 1]);
    expect(view.result.current.error).toBe(otherWallet(named));
    expect(view.result.current.notice).toBeNull();
  });

  it('nothing from any wallet: it can be paid now', async () => {
    api({ [RECONCILE]: looked() });
    const view = mount();
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('No earlier payment for this project was found on Stellar. You can pay now.');
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
  });

  it('the scan records one: said and passed on', async () => {
    const paid = paidWith('c'.repeat(64));
    api({ [RECONCILE]: looked(), [SCAN]: { body: { recorded: 1, complete: true, funding: paid } } });
    const view = mount();
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('Found and recorded a payment for this event.');
    expect(view.told).toHaveBeenCalledWith(paid);
  });

  it.each([
    ['throttled by the server', refused(429, 'scan_throttled', { retryAfterSeconds: 9 })],
    ['failed', refused(502, 'horizon_unavailable')],
  ])('the scan %s: what was not looked at is said, and Check again stays', async (_what, scan) => {
    api({ [RECONCILE]: looked(), [SCAN]: scan });
    const view = mount();
    await recheck(view);
    expect(view.result.current.notice?.text).toBe(NOT_LOOKED('project'));
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
  });

  it('asked again within its pace: the scan is not asked, and that is said', async () => {
    const fetchMock = api({ [RECONCILE]: looked() });
    const view = mount('gift');
    await recheck(view);
    await recheck(view);
    expect([count(fetchMock, RECONCILE), count(fetchMock, SCAN)]).toEqual([2, 1]);
    expect(view.result.current.notice?.text).toBe(NOT_LOOKED('gift'));
  });

  it('the last few seconds of its pace are waited out: a second press as soon as the look can be asked again sees everything', async () => {
    vi.useFakeTimers();
    const fetchMock = api({ [RECONCILE]: looked() });
    const view = mount();
    await recheck(view);
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    let checked!: Promise<void>;
    act(() => {
      checked = view.result.current.checkEarlierPayment();
    });
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    await act(() => checked);
    expect(count(fetchMock, SCAN)).toBe(2);
    expect(view.result.current.notice?.text).toBe('No earlier payment for this project was found on Stellar. You can pay now.');
  });

  it('the scan never answers: the press ends', async () => {
    vi.useFakeTimers();
    const fetchMock = api({ [RECONCILE]: looked() });
    hold(fetchMock, '/scan');
    const view = mount();
    act(() => void view.result.current.checkEarlierPayment());
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(view.result.current.stage).toBe('idle');
    expect(view.result.current.notice?.text).toBe(NOT_LOOKED('project'));
  });

  it('the scan did not read back to the start: only recent payments from other wallets were seen, and that is said', async () => {
    api({ [RECONCILE]: looked(), [SCAN]: { body: { recorded: 0, found: 0, refused: 0, complete: false, funding: makeFunding() } } });
    const view = mount();
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('No earlier payment for this project was found on Stellar. You can pay now. Of payments from other wallets, only recent ones were checked.');
  });

  it('nothing can be paid now (the event has ended), and the scan failed: the same is said there', async () => {
    api({ [PREPARE]: refused(409, 'not_eligible', { reason: 'event_ended' }), [RECONCILE]: looked(), [SCAN]: refused(502, 'horizon_unavailable') });
    const view = mount();
    await press(view);
    await recheck(view);
    expect(view.result.current.notice?.text).toBe(
      'No earlier payment for this event was found on Stellar. This event has ended, so no new payment can be prepared for it. NovaGift could not look for one from another wallet just now: press Check again in a moment.',
    );
  });

  it('the panel was left while the scan was on its way: nothing is said or passed on', async () => {
    const fetchMock = api({ [RECONCILE]: looked(), [SCAN]: refusedScan });
    const scanning = hold(fetchMock, '/scan');
    const view = mount();
    let checked!: Promise<void>;
    act(() => {
      checked = view.result.current.checkEarlierPayment();
    });
    await scanning.arrived();
    act(() => useWalletStore.setState({ publicKey: Keypair.random().publicKey() }));
    view.told.mockClear();
    scanning.release();
    await act(() => checked);
    expect(view.told).not.toHaveBeenCalled();
    expect([view.result.current.error, view.result.current.notice]).toEqual([null, null]);
  });
});

describe('V4: whatever the wallet hands back, a signature may exist: NovaGift did not submit it, and Check again is on offer', () => {
  it('signed with another account', async () => {
    api({ [PREPARE]: answer() });
    sign.mockImplementationOnce(async (xdr) => {
      const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
      tx.sign(Keypair.random());
      return tx.toXDR();
    });
    const view = mount();
    await press(view);
    expect(view.result.current.error).toMatch(/^Your wallet signed with a different account than G.+, so NovaGift did not submit it\. Switch back to that account/);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([['something that is no transaction', 'not a transaction'], ['nothing', undefined]])('an answer that cannot be read (%s): said in our words, not the library\'s', async (_what, given) => {
    api({ [PREPARE]: answer() });
    sign.mockImplementationOnce(async () => given as string);
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBe("Your wallet's answer could not be read, so NovaGift did not submit it. Check your wallet's history before you pay again.");
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('declined, or never answered: no signature was handed over, and nothing changes', async () => {
    api({ [PREPARE]: answer() });
    sign.mockRejectedValueOnce('User declined access');
    const view = mount();
    await press(view);
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
  });
});

describe('V5: Pay again waits for the look with a payment held: it does not say that nothing is paid meanwhile', () => {
  it('only the wallet is spoken for', async () => {
    vi.useFakeTimers();
    storePendingDeposit('proj_1', { hash: 'b'.repeat(64), validUntil: Date.now() - 60_000, unresolved: true });
    api({ [PREPARE]: lookThrottled(8), [DEPOSITS]: notFound });
    const view = mount();
    act(() => void view.result.current.payAgain());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(view.result.current.notice?.text).toBe('NovaGift looked for payments for this project a moment ago and is looking once more. This takes about 8 seconds, and your wallet is not asked meanwhile.');
    await act(() => vi.advanceTimersByTimeAsync(10_000));
  });
});

// Ninth review, S30: the same person, one tab. The wallet has signed, NovaGift withheld the payment, and nothing is held here.
describe('a wait for the look after an approval that NovaGift did not send: it does not say that nothing is paid meanwhile', () => {
  const ONLY_THE_WALLET = 'NovaGift looked for payments for this gift a moment ago and is looking once more. This takes about 8 seconds, and your wallet is not asked meanwhile.';

  it.each([
    ['Check again', (view: View) => view.result.current.checkEarlierPayment(), RECONCILE],
    ['Approve once more', (view: View) => view.result.current.payWithWallet(), PREPARE],
  ])('%s: only the wallet is spoken for', async (_what, go, route) => {
    vi.useFakeTimers();
    api({ [PREPARE]: [answer(), refused(502, 'horizon_unavailable')] });
    const view = mount('gift');
    await press(view);
    expect(sign, 'a signature was given').toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();

    api({ [PREPARE]: refused(502, 'horizon_unavailable'), [RECONCILE]: looked(), [route]: lookThrottled(8) });
    act(() => void go(view));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(view.result.current.notice?.text).toBe(ONLY_THE_WALLET);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
  });
});

describe('the smaller ones of the same verdict', () => {
  const HELD = 'b'.repeat(64);

  it('(a) an automatic check does not use up the pace of the look while a payment is being prepared in any tab', async () => {
    vi.useFakeTimers();
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() - 60_000, unresolved: true });
    const fetchMock = api({ [DEPOSITS]: notFound, [RECONCILE]: refused(502, 'horizon_unavailable') });
    const lease = 'novagift.pay.proj_1.' + OWNER;
    localStorage.setItem(lease, JSON.stringify({ id: 'another tab', at: Date.now() })); // Pay again, waiting for the look there
    mount();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(count(fetchMock, DEPOSITS), 'the hash is still asked for').toBeGreaterThan(1);
    expect(count(fetchMock, RECONCILE)).toBe(0);
    localStorage.removeItem(lease);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(count(fetchMock, RECONCILE), 'and the look afterwards').toBeGreaterThan(0);
  });

  it("(b) the front page's payment that opens by itself leaves the note about an unsent payment on screen: the sender reads it, and the next press pays", async () => {
    leaveDepositNote('proj_1', OWNER, 'panel_left');
    api({ [PREPARE]: answer() });
    const used = vi.fn();
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={OWNER} autoStart onAutoStartUsed={used} onPaid={onPaid} />, { wrapper });
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(/^You left this page before the payment you approved could be confirmed/);
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(screen.getByTestId('gift-pay-error')).toHaveTextContent(/^You left this page/);
    expect(used, 'the start by itself is used up all the same').toHaveBeenCalledTimes(1);
    expect(sign).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('gift-pay'));
    await waitFor(() => expect(onPaid).toHaveBeenCalled());
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("(d) the held payment is proven over because the owner's own payment by hand took its place: that one is named as recorded", async () => {
    const byHand = paidWith('c'.repeat(64));
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() + 60_000, notTaken: true });
    api({ [DEPOSITS]: notFound, [RECONCILE]: looked(byHand, { recorded: 1 }) });
    const view = mount();
    await checkAgain(view);
    expect(view.result.current.notice?.text).toBe(
      'NovaGift checked Stellar: the payment that was held here was never made, and another transaction of your account took its place, so it can no longer arrive. It is no longer held, and nothing left your wallet for it. Found and recorded a payment for this event.',
    );
    expect(view.told).toHaveBeenCalledWith(byHand);
  });
});

// The wallet layer gives up on a wallet after two minutes. Its window may still be open, and the person may approve in it
// later. The payment is known from its reservation, so it is held like any other whose outcome is unknown.
describe('a wallet that does not answer for two minutes: the outcome is unknown, and the payment is held like any other such', () => {
  const NO_ANSWER =
    'Your wallet did not answer. If a wallet window was blocked, allow pop-ups for this site. It is not known yet whether your payment reached Stellar, and NovaGift has not recorded it yet. It keeps checking by itself, and your wallet will not be asked to pay again.';
  const HELD_FIRST = 'An earlier payment is still being confirmed. Check it first; it will not be paid twice.';
  const NEVER_MADE =
    'NovaGift checked Stellar: the payment that was held here was never made, and its time limit has passed, so it can no longer arrive. It is no longer held, and nothing left your wallet for it.';
  const seconds = (n: number) => act(() => vi.advanceTimersByTimeAsync(n * 1000));
  const noAnswer = () => sign.mockRejectedValueOnce(new WalletProblemError({ kind: 'no_answer', message: WALLET_MESSAGES.no_answer }));

  /**
   * The real wallet layer in front of a wallet that answers only when `approve[n]` is called, and a server that keeps the
   * first payment's reservation until the ledger has proven it over, a few seconds after its time limit (120 seconds,
   * the same time the wallet layer waits). Then it prepares a second one.
   */
  function openWallet() {
    vi.useFakeTimers();
    useWalletStore.setState({ signXdr: realSignXdr });
    const approve: Array<() => void> = [];
    const asked: string[] = [];
    vi.spyOn(kit, 'signTx').mockImplementation(({ xdr }) => {
      asked.push(xdr);
      return new Promise((resolve) => approve.push(() => resolve({ result: signedByOwner(xdr) })));
    });
    const first = answer('41');
    const limit = Date.parse(first.body.attempt.validUntil);
    const over = () => Date.now() > limit + 6_000;
    let second: ReturnType<typeof answer> | null = null;
    const standing = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: first.body.attempt.validUntil, mine: true, txHash: first.body.attempt.txHash };
    const fetchMock = api({
      [PREPARE]: () => (over() ? (second ??= answer('42')) : first),
      [DEPOSITS]: (body) => ((body as { txHash: string }).txHash === first.body.attempt.txHash ? notFound : recordedAs((body as { txHash: string }).txHash)),
      [RECONCILE]: () => ({ body: { funding: makeFunding(), recorded: 0, attempt: over() ? null : { ...standing, pastLimit: Date.now() > limit }, otherProjectId: null, serverTime: new Date().toISOString() } }),
    });
    return { approve, asked, first, limit, fetchMock, second: () => second! };
  }

  it('says that it is not known yet, holds the payment and frees the payment lock; nothing was submitted', async () => {
    const first = answer();
    api({ [PREPARE]: first, [DEPOSITS]: notFound });
    noAnswer();
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBe(NO_ANSWER);
    expect(view.result.current.pending).toMatchObject({ hash: first.body.attempt.txHash, validUntil: Date.parse(first.body.attempt.validUntil), amountAtomic: '60000000' });
    expect(paymentOpenHere('proj_1', OWNER)).toBe(false);
    expect(submit).not.toHaveBeenCalled();
  });

  it('Check again is there, in Studio and on the front page', async () => {
    api({ [PREPARE]: answer(), [DEPOSITS]: notFound });
    noAnswer();
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={OWNER} onRecorded={vi.fn()} />, { wrapper });
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('deposit-check-again')).toBeEnabled();
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    cleanup();
    storePendingDeposit('proj_1', null);
    noAnswer();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={OWNER} autoStart={false} onPaid={vi.fn()} />, { wrapper });
    await userEvent.click(screen.getByTestId('gift-pay'));
    expect(await screen.findByTestId('gift-pay-check')).toBeEnabled();
    expect(screen.queryByTestId('gift-pay')).toBeNull();
  });

  it('the wallet sent it by itself without answering: found by its hash and recorded, without a press', async () => {
    vi.useFakeTimers();
    const first = answer();
    api({ [PREPARE]: first });
    noAnswer();
    const view = mount();
    await press(view);
    await seconds(4);
    expect(view.told).toHaveBeenCalledWith(paidWith(first.body.attempt.txHash));
    expect(view.result.current.error).toBeNull();
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('approved after the page gave up: the late signature is ignored and never submitted, and by then the payment is past its time limit', async () => {
    const { approve, asked, first, limit } = openWallet();
    const view = mount();
    const pressed = begin(view);
    await seconds(124);
    await act(() => pressed);
    expect(view.result.current.error).toBe(NO_ANSWER);
    expect(Date.now(), 'no ledger can take it any more').toBeGreaterThan(limit);
    approve[0]();
    await seconds(1);
    expect(submit).not.toHaveBeenCalled();
    expect(view.result.current.pending, 'still held as it was').toMatchObject({ hash: first.body.attempt.txHash });
    expect(view.result.current.stage).toBe('idle');
    expect(asked).toEqual([first.body.xdr]);
  });

  it('a second press while the first wallet window is still open does not ask the wallet again, here or in another tab, so the sentence is true', async () => {
    const { asked, first, fetchMock } = openWallet();
    const view = mount();
    const pressed = begin(view);
    await seconds(124);
    await act(() => pressed);
    begin(view);
    await seconds(2);
    expect(view.result.current.error).toBe(HELD_FIRST);
    view.unmount();
    const elsewhere = mount(); // it reads the same record
    begin(elsewhere);
    await seconds(2);
    expect(elsewhere.result.current.error).toBe(HELD_FIRST);
    expect(asked, 'one window, for these bytes').toEqual([first.body.xdr]);
    expect(count(fetchMock, PREPARE)).toBe(1);
  });

  it('after its time limit it clears by itself; the next press pays with new bytes, and an approval in the old window changes nothing', async () => {
    const { approve, asked, first, second } = openWallet();
    const view = mount();
    const pressed = begin(view);
    await seconds(124);
    await act(() => pressed);
    await seconds(60); // nobody presses anything
    expect(view.result.current.pending).toBeNull();
    expect(view.result.current.notice?.text).toBe(NEVER_MADE);
    expect(view.result.current.error).toBeNull();

    const again = begin(view);
    await seconds(3);
    expect(asked).toEqual([first.body.xdr, second().body.xdr]);
    approve[0](); // the first window, at last
    await seconds(1);
    expect(submit, 'its signature is not taken for the second payment').not.toHaveBeenCalled();
    approve[1]();
    await seconds(1);
    await act(() => again);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][0].hash().toString('hex')).toBe(second().body.attempt.txHash);
    expect(view.told).toHaveBeenCalledWith(paidWith(second().body.attempt.txHash));
  });

  it('the panel was left while the wallet was open: the next one shows the payment held, and it clears there', async () => {
    const { first } = openWallet();
    const view = mount();
    const pressed = begin(view);
    await seconds(10);
    view.unmount();
    await seconds(114);
    await act(() => pressed);
    const next = mount();
    expect(next.result.current.pending).toMatchObject({ hash: first.body.attempt.txHash });
    await seconds(60);
    expect(next.result.current.pending).toBeNull();
  });

  it('a wallet that does not answer when it is only being connected was asked for no signature: nothing is held', async () => {
    api({ [PREPARE]: answer() });
    useWalletStore.setState({ connected: false, publicKey: '' });
    connect.mockResolvedValueOnce({ connected: false, publicKey: '', outcome: 'timed_out' });
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBe(WALLET_MESSAGES.no_answer);
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
  });
});

describe('the network fee has a bound of the page\'s own: 10,000 stroops for the one payment, whatever the server states', () => {
  it('10,000 stroops: the wallet is asked, and the payment is sent', async () => {
    api({ [PREPARE]: answer('41', 120, '10000') });
    const view = mount();
    await press(view);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(view.result.current.error).toBeNull();
  });

  it.each(['10001', '4000000000'])('%s stroops, stated by the server as well: the wallet is not asked, and the page says why', async (fee) => {
    const fetchMock = api({ [PREPARE]: answer('41', 120, fee) });
    const view = mount();
    await press(view);
    expect(view.result.current.error).toBe('The payment NovaGift prepared carries an unusually high network fee, so it was not signed. Please try again.');
    expect(sign).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(count(fetchMock, PREPARE)).toBe(1);
  });

  // The server has the same bound, and then prepares nothing: 503 network_fee_high.
  const HIGH = 'The Stellar network asks for an unusually high fee right now, so no payment was prepared and your wallet was not asked. Try again later.';
  const tooHigh = refused(503, 'network_fee_high');

  it('the server refuses for it: said in Studio, with no Check again, since nothing earlier is in doubt', async () => {
    api({ [PREPARE]: tooHigh });
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={OWNER} onRecorded={vi.fn()} />, { wrapper });
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(HIGH);
    expect(screen.queryByTestId('deposit-recheck')).toBeNull();
    expect(screen.getByTestId('fund-with-wallet')).toBeEnabled();
    expect(sign).not.toHaveBeenCalled();
  });

  it('and on the front page', async () => {
    api({ [PREPARE]: tooHigh });
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={OWNER} autoStart={false} onPaid={vi.fn()} />, { wrapper });
    await userEvent.click(screen.getByTestId('gift-pay'));
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(HIGH);
    expect(screen.queryByTestId('gift-pay-recheck')).toBeNull();
    expect(sign).not.toHaveBeenCalled();
  });
});

describe("the page's own checks for a held payment that never resolves become rarer", () => {
  const HELD = 'b'.repeat(64);
  const MINUTE = 60_000;
  /** A held payment whose reservation the server never settles; `ahead`: how far its limit lies ahead by this device's clock. */
  function neverResolves(ahead: number) {
    const limit = Date.now() + ahead;
    storePendingDeposit('proj_1', { hash: HELD, validUntil: limit });
    const standing = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(limit).toISOString(), mine: true, txHash: HELD };
    return api({ [DEPOSITS]: notFound, [RECONCILE]: () => ({ body: { funding: makeFunding(), recorded: 0, attempt: { ...standing, pastLimit: Date.now() > limit }, otherProjectId: null, serverTime: new Date().toISOString() } }) });
  }
  /** The moments (in ms from now) of the page's own checks over the next `minutes`, each a question for the hash. */
  async function checksOver(fetchMock: Api, minutes: number) {
    const from = Date.now();
    const at: number[] = [];
    let seen = count(fetchMock, DEPOSITS);
    for (let s = 0; s < minutes * 60; s += 5) {
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      const now = count(fetchMock, DEPOSITS);
      if (now > seen) at.push(Date.now() - from);
      seen = now;
    }
    return at;
  }
  const gaps = (at: number[]) => at.slice(1).map((t, i) => (t - at[i]) / 1000);
  const pass = (minutes: number) => act(() => vi.advanceTimersByTimeAsync(minutes * MINUTE));

  it('every 30 seconds until five minutes after its time limit, then doubling up to once every five minutes: the hash, the scan and the look alike', async () => {
    vi.useFakeTimers();
    const fetchMock = neverResolves(MINUTE);
    const view = mount();
    const often = await checksOver(fetchMock, 6);
    expect(Math.max(...gaps(often))).toBeLessThanOrEqual(35); // steps of five seconds
    expect(often.length).toBeGreaterThanOrEqual(12);
    const before = [DEPOSITS, SCAN, RECONCILE].map((key) => count(fetchMock, key));
    const rare = gaps(await checksOver(fetchMock, 40));
    expect(rare.slice(0, 3), 'one minute, two, four').toEqual([60, 120, 240]);
    rare.slice(3).forEach((gap) => expect(gap).toBe(300));
    const after = [DEPOSITS, SCAN, RECONCILE].map((key) => count(fetchMock, key));
    after.forEach((n, i) => expect(n - before[i], 'ten questions of each kind in forty minutes, not eighty').toBeLessThanOrEqual(11));
    expect(view.result.current.pending, 'still held').toMatchObject({ hash: HELD });
  });

  it('it does keep checking by itself: a payment that arrives an hour later is found without a press', async () => {
    vi.useFakeTimers();
    neverResolves(MINUTE);
    const view = mount();
    await pass(60);
    api({ [DEPOSITS]: recordedAs(HELD) });
    await act(() => vi.advanceTimersByTimeAsync(5 * MINUTE + 1_000));
    expect(view.told).toHaveBeenCalledWith(paidWith(HELD));
    expect(view.result.current.pending).toBeNull();
  });

  it('a press of Check again is never slowed down, and brings the 30 seconds back for another five minutes', async () => {
    vi.useFakeTimers();
    const fetchMock = neverResolves(MINUTE);
    const view = mount();
    await pass(40);
    const looks = count(fetchMock, RECONCILE);
    await checkAgain(view);
    expect(count(fetchMock, RECONCILE), 'the press looks at once').toBe(looks + 1);
    const at = await checksOver(fetchMock, 5);
    expect(at[0], 'and the next check by itself is not minutes away').toBeLessThanOrEqual(35_000);
    expect(at[0]).toBeGreaterThanOrEqual(30_000);
    expect(Math.max(...gaps(at))).toBeLessThanOrEqual(35);
    const rare = gaps(await checksOver(fetchMock, 20));
    expect(Math.max(...rare), 'then rarer again').toBe(300);
  });

  it('the page is opened again: it starts afresh', async () => {
    vi.useFakeTimers();
    const fetchMock = neverResolves(MINUTE);
    const view = mount();
    await pass(40);
    view.unmount();
    mount();
    const at = await checksOver(fetchMock, 5);
    expect(at[0]).toBeLessThanOrEqual(5_000);
    expect(Math.max(...gaps(at))).toBeLessThanOrEqual(35);
  });

  it.each([
    ['a day behind', 24 * 60 * MINUTE],
    ['a day ahead', -24 * 60 * MINUTE],
  ])('a device clock %s neither holds the rarer pace back nor starts with it', async (_what, off) => {
    vi.useFakeTimers();
    const fetchMock = neverResolves(MINUTE + off);
    mount();
    const often = await checksOver(fetchMock, 5);
    expect(Math.max(...gaps(often))).toBeLessThanOrEqual(35);
    await pass(25);
    expect(gaps(await checksOver(fetchMock, 20)), 'half an hour later').toEqual([300, 300, 300]);
  });
});

// Ninth review (the whole stack), B3. The page shows 6 due; in Studio 6 is paid and requested back; 6 is due once
// more, and a press on the old page asked for it, because only the amount due was compared. What came in and what was
// requested back must be the same as well, at every place where the funding is read again before the payment goes out.
describe('review 9, B3: a press goes on only for the figures the page shows, not only for the same amount due', () => {
  /** `funded` in and `refunded` of it requested back, of `required`: what is due is counted from what is left, as the server does. */
  const figures = (funded: number, refunded: number, required = 6): Funding => {
    const due = (BigInt(required - funded + refunded) * 10_000_000n).toString();
    const base = makeFunding({ funded, refunded, required });
    return { ...base, shortfallAtomic: due, isFullyFunded: due === '0', deposit: { ...base.deposit!, amountDueAtomic: due } };
  };
  const PAID_AND_BACK = figures(6, 6);
  const changed = (subject: string, then: string, money = '6 XLM paid in, 6 XLM requested back, 6 XLM due') =>
    `The funding of this ${subject} has changed since this page showed it (now ${money}), so ${then}. Check the amounts and press again.`;
  const NOT_ASKED = 'your wallet was not asked';
  const NOT_SENT = 'the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it)';
  const takenBack = (then: string) => `The money paid into this gift was requested back, so ${then}. Open this gift under Studio projects to see the refund or to fund it again.`;
  const preparedWith = (funding: Funding, from = answer()) => ({ body: { ...from.body, funding } });
  const read = (funding: Funding) => ({ body: { funding } });

  /** The page as it is: it shows what the hook tells it. */
  function open(subject: 'project' | 'gift' = 'project', shown = makeFunding()) {
    const told = vi.fn();
    const hook = renderHook(
      () => {
        const [funding, setFunding] = useState(shown);
        return useEventDeposit('proj_1', funding, OWNER, (fresh) => {
          told(fresh);
          if (fresh) setFunding(fresh);
        }, subject);
      },
      { wrapper },
    );
    return { ...hook, told };
  }

  it('paid and requested back in another tab: the wallet is not asked, the page gets the new figures, and the next press pays for them', async () => {
    const fetchMock = api({ [FUNDING]: read(PAID_AND_BACK), [PREPARE]: preparedWith(PAID_AND_BACK) });
    const view = open();
    await press(view);
    expect(sign).not.toHaveBeenCalled();
    expect(count(fetchMock, PREPARE), 'nothing is reserved either').toBe(0);
    expect(view.result.current.error).toBe(changed('project', NOT_ASKED));
    expect(view.told).toHaveBeenLastCalledWith(PAID_AND_BACK);

    await press(view);
    expect(sign, 'pressed again, knowingly').toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(view.result.current.error).toBeNull();
  });

  it.each([
    ['more came in and as much was requested back', figures(3, 0, 9), figures(5, 2, 9), '5 XLM paid in, 2 XLM requested back, 6 XLM due'],
    ['more came in while the gift grew by as much', figures(3, 0, 9), figures(4, 0, 10), '4 XLM paid in, 0 XLM requested back, 6 XLM due'],
    ['some was requested back while the gift shrank by as much', figures(3, 0, 9), figures(3, 2, 7), '3 XLM paid in, 2 XLM requested back, 6 XLM due'],
  ])('a gift, and %s: the same amount due is not the same gift, so the sender presses again', async (_what, shown, now, money) => {
    api({ [FUNDING]: read(now), [PREPARE]: preparedWith(now) });
    const view = open('gift', shown);
    await press(view);
    expect(sign).not.toHaveBeenCalled();
    expect(view.result.current.error).toBe(changed('gift', NOT_ASKED, money));
    expect(view.told).toHaveBeenLastCalledWith(now);
  });

  it('read once more after a slow wallet: the wallet is not asked', async () => {
    vi.useFakeTimers();
    useWalletStore.setState({ liveAddress: () => new Promise((resolve) => setTimeout(() => resolve(OWNER), 6_000)) });
    const fetchMock = api({ [FUNDING]: [read(makeFunding()), read(PAID_AND_BACK)], [PREPARE]: preparedWith(PAID_AND_BACK) });
    const view = open();
    const running = begin(view);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    await act(() => running);
    expect(count(fetchMock, FUNDING)).toBe(2);
    expect(sign).not.toHaveBeenCalled();
    expect(count(fetchMock, PREPARE)).toBe(0);
    expect(view.result.current.error).toBe(changed('project', NOT_ASKED));
    expect(view.told).toHaveBeenLastCalledWith(PAID_AND_BACK);
  });

  it('it happened between the read and the reservation: the answer that carries the payment shows it, and the wallet is not asked', async () => {
    api({ [PREPARE]: preparedWith(PAID_AND_BACK) });
    const view = open();
    await press(view);
    expect(sign).not.toHaveBeenCalled();
    expect(view.result.current.error).toBe(changed('project', NOT_ASKED));
    expect(view.told).toHaveBeenLastCalledWith(PAID_AND_BACK);
  });

  it('it happened while the wallet was open: the approved payment is not sent, and Check again is on offer', async () => {
    const first = answer();
    api({ [PREPARE]: [first, preparedWith(PAID_AND_BACK, first)] });
    const view = open();
    await press(view);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
    expect(view.result.current.error).toBe(changed('project', NOT_SENT));
    expect(view.told).toHaveBeenLastCalledWith(PAID_AND_BACK);
    expect(view.result.current.pending).toBeNull();
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
  });

  it('Pay again reads the same figures: the first payment stays held, and the wallet is not asked', async () => {
    storePendingDeposit('proj_1', { hash: 'c'.repeat(64), validUntil: Date.now() - 60_000, unresolved: true });
    api({
      [FUNDING]: read(PAID_AND_BACK),
      [DEPOSITS]: (body) => ((body as { txHash: string }).txHash === 'c'.repeat(64) ? notFound : recordedAs((body as { txHash: string }).txHash)),
      [PREPARE]: preparedWith(PAID_AND_BACK),
    });
    const view = open();
    await act(() => view.result.current.payAgain());
    expect(sign).not.toHaveBeenCalled();
    expect(view.result.current.error).toBe(changed('project', NOT_ASKED));
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: 'c'.repeat(64) });
  });

  describe("on the front page a gift whose money was all requested back is not asked for at all: that is Studio's", () => {
    it('however often it is pressed, also when the page shows those figures by then', async () => {
      const fetchMock = api({ [FUNDING]: read(PAID_AND_BACK), [PREPARE]: preparedWith(PAID_AND_BACK) });
      const view = open('gift');
      for (let pressed = 0; pressed < 2; pressed++) {
        await press(view);
        expect(view.result.current.error).toBe(takenBack(NOT_ASKED));
      }
      expect(sign).not.toHaveBeenCalled();
      expect(count(fetchMock, PREPARE)).toBe(0);
      expect(view.told, 'the page can show the refund').toHaveBeenLastCalledWith(PAID_AND_BACK);
    });

    it('nor when another amount is due by then', async () => {
      api({ [FUNDING]: read(figures(6, 6, 8)) });
      const view = open('gift');
      await press(view);
      expect(view.result.current.error).toBe(takenBack(NOT_ASKED));
      expect(sign).not.toHaveBeenCalled();
    });

    it('nor when it is read once more after a slow wallet, or shown by the answer that carries the payment', async () => {
      vi.useFakeTimers();
      const wait = vi.fn(async () => OWNER);
      useWalletStore.setState({ liveAddress: wait });
      api({ [PREPARE]: preparedWith(PAID_AND_BACK) });
      const view = open('gift');
      await press(view);
      expect(view.result.current.error).toBe(takenBack(NOT_ASKED));

      wait.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(OWNER), 6_000)));
      const fetchMock = api({ [FUNDING]: [read(makeFunding()), read(PAID_AND_BACK)] });
      const slow = open('gift');
      const running = begin(slow);
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      await act(() => running);
      expect(count(fetchMock, FUNDING)).toBe(2);
      expect(slow.result.current.error).toBe(takenBack(NOT_ASKED));
      expect(sign).not.toHaveBeenCalled();
    });

    it('nor sent when it happened while the wallet was open; the step stays, so that this can be read', async () => {
      const first = answer();
      api({ [PREPARE]: [first, preparedWith(PAID_AND_BACK, first)] });
      const view = open('gift');
      await press(view);
      expect(submit).not.toHaveBeenCalled();
      expect(view.result.current.error).toBe(takenBack(NOT_SENT));
      expect(view.told).not.toHaveBeenCalled();
      expect(view.result.current.earlierPaymentUnknown).toBe(true);
    });

    it('the whole front page: Approve is declined, the gift is paid and taken back in Studio, Approve is pressed again', async () => {
      const PROJECT = 'GET /api/qr/projects/proj_1';
      const recipient = { ...makeRecipientRow(1, { amount: '6' }), email: 'bob@example.test' };
      const project = (funding: Funding) => {
        const { project: row } = makeStandardProjectResponse({ status: 'DRAFT', recipients: [recipient] });
        return { body: { project: { ...row, id: 'proj_1', ownerWallet: OWNER }, funding } };
      };
      const form = { amount: '6', email: 'bob@example.test', senderName: '', note: '', expiresInMinutes: 60 };
      saveGiftDraft({ ...form, owner: OWNER, idempotencyKey: 'gift-key-0001', presentation: starter, projectId: 'proj_1' });
      setSessionToken(session());
      api({
        [PROJECT]: project(makeFunding()),
        'POST /api/qr/projects/proj_1/standard/prepare': { body: { funding: makeFunding(), totalAtomic: '60000000', recipients: 1 } },
        'GET /api/qr/projects/proj_1/payouts': { body: { payouts: [] } },
        [FUNDING]: [read(makeFunding()), read(PAID_AND_BACK)],
        [PREPARE]: answer(),
      });
      sign.mockRejectedValueOnce(new WalletProblemError({ kind: 'rejected', message: WALLET_MESSAGES.rejected }));
      function FrontPage() {
        const sender = useSendGift(OWNER);
        return sender.draft ? <GiftProgress sender={sender} draft={sender.draft} onContinue={() => void sender.start(form, starter)} /> : null;
      }
      render(<FrontPage />, { wrapper: ({ children }) => <MemoryRouter>{wrapper({ children })}</MemoryRouter> });
      await userEvent.click(await screen.findByTestId('gift-continue'));
      await screen.findByText(/You declined the payment in your wallet/);
      expect(sign).toHaveBeenCalledTimes(1);

      await userEvent.click(screen.getByTestId('gift-pay'));
      expect(await screen.findByTestId('gift-taken-back')).toHaveTextContent('A refund of 6 XLM was requested.');
      expect(screen.getByTestId('gift-paid-studio')).toHaveAttribute('href', '/studio/projects/proj_1');
      expect(screen.queryByTestId('gift-pay'), 'no Approve any more').toBeNull();
      expect(sign, 'and the wallet was not asked a second time').toHaveBeenCalledTimes(1);
      expect(submit).not.toHaveBeenCalled();
    });
  });
});
