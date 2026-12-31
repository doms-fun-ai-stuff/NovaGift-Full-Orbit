/**
 * Deposit reservation (Option C contract, section 5): a project's deposit is prepared and reserved by the server
 * before any wallet is asked, for every project, so two windows or two devices can never both pay for it.
 *
 * Here the hook runs with the real payment service (services/xlm sendPreparedXlm) and real Stellar transactions:
 * only the wallet's signing, the Horizon submit and fetch are stand-ins. What is proven:
 *   - the server is asked to prepare before any wallet, and again after the wallet answers, before anything is submitted;
 *   - a refusal of each kind asks no wallet and says why; a refusal, another transaction or an unreadable answer
 *     after the wallet signed submits nothing and drops the record made at signing;
 *   - the prepared transaction is checked field by field before it is signed (fail closed);
 *   - one key per tab, project and paying wallet, kept in sessionStorage: the same for the first request, a retry, the
 *     second asking, and for the page after a remount or a reload; gone with the wallet's scope and with its reservation;
 *   - Pay again asks the server, which alone decides whether the earlier payment is over;
 *   - the page builds no payment itself and requests nothing beside these.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { DISTRIBUTION, GUEST_A, makeFunding, mockApi, onLedger, requestsOf } from '@/test/apiMocks';
import { makeAttempt, makeConversion } from '@/test/conversionMocks';
import type { Funding } from '@/api/funding.api';

// Stellar key operations need Node's own Uint8Array (jsdom brings another one); this file's page needs jsdom.
const jsdomUint8Array = globalThis.Uint8Array;
globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor as Uint8ArrayConstructor;
afterAll(() => {
  globalThis.Uint8Array = jsdomUint8Array;
});

const mocks = vi.hoisted(() => {
  const wallet = { connected: true, publicKey: '', connect: vi.fn(), liveAddress: vi.fn(), signXdr: vi.fn() };
  wallet.liveAddress.mockImplementation(async () => wallet.publicKey);
  return { wallet, submitTransaction: vi.fn(), serverCtor: vi.fn() };
});
vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  class Server {
    constructor(url: string, opts: unknown) {
      mocks.serverCtor(url, opts);
    }
    submitTransaction = mocks.submitTransaction;
  }
  return { ...actual, Horizon: { ...actual.Horizon, Server } };
});
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => mocks.wallet } }));

import { readPendingDeposit, readSupersededDeposits, storePendingDeposit } from './pendingDeposit';
import { forgetPaymentLocksForTest, PAYMENT_OPEN_HERE } from './paymentLock';
import { CANNOT_CHECK_EARLIER, useEventDeposit } from './useEventDeposit';
import { withStop } from '@/lib/formatTime';

const owner = Keypair.random();
const OWNER = owner.publicKey();
const stranger = Keypair.random();
const MEMO = 'NG-ABCDEFGHIJ';
const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const PREPARE = 'POST /api/qr/projects/proj_1/deposits/prepare';
const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
const SCAN = 'POST /api/qr/projects/proj_1/deposits/scan';
const RECONCILE = 'POST /api/qr/projects/proj_1/deposits/reconcile';
const OLD = 'a'.repeat(64);
const KEY_SHAPE = /^[A-Za-z0-9._:-]{8,128}$/;
const NOT_SENT = 'the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it)';
const clock = (iso: string) => new Date(Date.parse(iso)).toLocaleTimeString();

type Over = {
  amount?: string; destination?: string; memo?: string; source?: string; timeout?: number; sequence?: string;
  fee?: string; bounds?: { minTime: number; maxTime: number }; network?: string;
};
/** The unsigned transaction the server releases: one native payment of what is due, from the owner, with the memo, valid 120 seconds. */
function unsignedXdr(over: Over = {}) {
  const builder = new TransactionBuilder(new Account(over.source ?? OWNER, over.sequence ?? '41'), {
    fee: over.fee ?? '100',
    networkPassphrase: over.network ?? Networks.TESTNET,
    ...(over.bounds ? { timebounds: over.bounds } : {}),
  })
    .addOperation(Operation.payment({ destination: over.destination ?? DISTRIBUTION, asset: Asset.native(), amount: over.amount ?? '6' }))
    .addMemo(Memo.text(over.memo ?? MEMO));
  if (!over.bounds) builder.setTimeout(over.timeout ?? 120);
  return builder.build().toXDR();
}
const hashOf = (xdr: string, network: string = Networks.TESTNET) => TransactionBuilder.fromXDR(xdr, network).hash().toString('hex');
/** The transaction's own time limit, as the server writes it into the reservation (an ISO time). */
const limitOf = (xdr: string, network: string = Networks.TESTNET) => {
  const tx = TransactionBuilder.fromXDR(xdr, network);
  return new Date(Number('timeBounds' in tx ? (tx.timeBounds?.maxTime ?? 0) : 0) * 1000).toISOString();
};
/** The 200 answer of POST /deposits/prepare for this transaction (`network`: the one it was built for, and is said to be for). */
function reserved(xdr = unsignedXdr(), over: Record<string, unknown> = {}, network: string = Networks.TESTNET) {
  return {
    body: {
      attempt: { id: 'att_1', route: 'XLM', state: 'PREPARED', txHash: hashOf(xdr, network), amountAtomic: '60000000', validUntil: limitOf(xdr, network) },
      xdr,
      networkPassphrase: network,
      horizonUrl: 'https://horizon-testnet.stellar.org',
      deposit: { destination: DISTRIBUTION, memo: MEMO, memoType: 'text', amountAtomic: '60000000', networkFeeAtomic: '100' },
      funding: makeFunding(),
      ...over,
    },
  };
}
/** Horizon's tx_failed: the payment was not applied. Every other refusal is in depositTruth.test.tsx. */
const failedAtSubmit = () => Object.assign(new Error('400'), { response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed' } } } } });
const refusal = (status: number, error: string, extras: Record<string, unknown> = {}) => ({ status, body: { error, message: 'server words', ...extras } });
const paidWith = (hash: string): Funding => {
  const paid = makeFunding({ funded: 6 });
  return { ...paid, deposits: [{ ...paid.deposits[0], txHash: hash, source: OWNER }] };
};
const recordedAs = (hash: string) => ({ body: { deposit: paidWith(hash).deposits[0], funding: paidWith(hash), alreadyRecorded: false } });
const notFound = { status: 404, body: { error: 'deposit_not_found' } };

type Routes = Parameters<typeof mockApi>[0];
type OneRoute = Exclude<Routes[string], unknown[]>;
/** By default 6 XLM is due, the owner's account exists, a deposit is recorded as soon as its hash is posted, and a scan by memo finds nothing. */
const api = (routes: Routes) =>
  mockApi({
    [SCAN]: { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } },
    ['GET /accounts/' + OWNER]: { body: {} },
    [FUNDING]: { body: { funding: makeFunding() } },
    [DEPOSITS]: (body) => recordedAs((body as { txHash: string }).txHash),
    ...routes,
  });
const keysOf = (fetchMock: ReturnType<typeof mockApi>) => requestsOf(fetchMock).map((r) => r.key).filter((k) => !k.startsWith('GET /accounts/'));
const count = (fetchMock: ReturnType<typeof mockApi>, key: string) => keysOf(fetchMock).filter((k) => k === key).length;
/** The Idempotency-Key of every prepare request, in order. */
const windowKeys = (fetchMock: ReturnType<typeof mockApi>) =>
  fetchMock.mock.calls
    .filter(([input, init]) => init?.method === 'POST' && String(input).endsWith('/deposits/prepare'))
    .map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
const prepareBodies = (fetchMock: ReturnType<typeof mockApi>) => requestsOf(fetchMock).filter((r) => r.key === PREPARE).map((r) => r.body);

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
function mountHook(subject: 'project' | 'gift' = 'project', funding = makeFunding()) {
  const onRecorded = vi.fn();
  const view = renderHook(() => useEventDeposit('proj_1', funding, OWNER, onRecorded, subject), { wrapper });
  return { onRecorded, ...view };
}
/** What a wallet returns: the transaction it was given, signed by these keys. */
const signs = (keys: Keypair) => async (xdr: string) => {
  const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
  tx.sign(keys);
  return tx.toXDR();
};
/** The press, to its end (the wallet, the second asking, the submit and the record call included). */
const press = (view: { result: { current: ReturnType<typeof useEventDeposit> } }) => act(() => view.result.current.payWithWallet());
const nothingLeftTheWallet = () => {
  expect(mocks.submitTransaction, 'nothing was submitted').not.toHaveBeenCalled();
  expect(readPendingDeposit('proj_1'), 'no payment is held as on its way').toBeNull();
};

beforeEach(() => {
  forgetPaymentLocksForTest();
  localStorage.clear();
  sessionStorage.clear();
  storePendingDeposit('proj_1', null);
  mocks.serverCtor.mockClear();
  mocks.wallet.publicKey = OWNER;
  mocks.wallet.signXdr.mockReset().mockImplementation(signs(owner));
  mocks.submitTransaction.mockReset().mockResolvedValue({ hash: 'as Horizon answers' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the server prepares and reserves the deposit before any wallet is asked', () => {
  it('asks the server first, the wallet second, the server once more and only then submits; nothing else is requested', async () => {
    const xdr = unsignedXdr();
    const hash = hashOf(xdr);
    const order: string[] = [];
    const fetchMock = api({ ...onLedger('testnet'), [PREPARE]: reserved(xdr) });
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path.includes('/projects/proj_1/')) order.push(`${init?.method ?? 'GET'} ${path}`);
      if (path.endsWith('/deposits/prepare') && order.includes('wallet')) {
        // The second asking: the payment is remembered already, and nothing has been submitted yet.
        expect(readPendingDeposit('proj_1')).toMatchObject({ hash, amountAtomic: '60000000', memo: MEMO });
        expect(mocks.submitTransaction).not.toHaveBeenCalled();
      }
      return answer(input, init);
    });
    mocks.wallet.signXdr.mockImplementation(async (given: string) => {
      order.push('wallet');
      expect(given, 'the wallet is shown the reserved transaction as it is').toBe(xdr);
      return signs(owner)(given);
    });
    mocks.submitTransaction.mockImplementation(async () => {
      order.push('submitted');
      return { hash };
    });
    const view = mountHook();
    await press(view);

    expect(order).toEqual([FUNDING, PREPARE, 'wallet', PREPARE, 'submitted', DEPOSITS]);
    expect(requestsOf(fetchMock).filter((r) => r.key === DEPOSITS).map((r) => r.body)).toEqual([{ txHash: hash }]);
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    await waitFor(() => expect(view.result.current.notice?.text).toBe('Deposit of 6 XLM verified on Stellar.'));
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(mocks.serverCtor).toHaveBeenCalledWith('https://horizon-testnet.stellar.org', { allowHttp: false });
    expect(keysOf(fetchMock), 'the page builds nothing itself').toEqual([FUNDING, PREPARE, PREPARE, DEPOSITS]);
  });

  it('both askings name the amount the page showed, in whole stroops', async () => {
    const fetchMock = api({ [PREPARE]: reserved() });
    await press(mountHook());
    expect(prepareBodies(fetchMock)).toEqual([{ expectedDueAtomic: '60000000' }, { expectedDueAtomic: '60000000' }]);
  });

  it('one key: the first request, the retry after a declined wallet and the second asking all carry it', async () => {
    const fetchMock = api({ [PREPARE]: reserved() });
    mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');
    const view = mountHook();
    await press(view);
    expect(view.result.current.notice?.text).toBe('You declined the payment in your wallet, so nothing was sent.');
    nothingLeftTheWallet();
    await press(view);
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    const keys = windowKeys(fetchMock);
    expect(keys, 'first request, retry, second asking').toHaveLength(3);
    expect(keys[0]).toMatch(KEY_SHAPE);
    expect(new Set(keys).size, 'the same key every time').toBe(1);
  });

  // Review S1. The key used to live in the mounted hook only, so a remounted or reloaded page asked with a new one and
  // was told that its own reservation was another window's, for about two minutes.
  it('a remounted hook, and a second hook on the same page, ask with the same key: the one this tab keeps for the project and wallet', async () => {
    const fetchMock = api({ [PREPARE]: refusal(409, 'history_incomplete') });
    const first = mountHook();
    await press(first);
    first.unmount();
    const second = mountHook();
    await press(second);
    const third = mountHook();
    await press(third);
    const keys = windowKeys(fetchMock);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size, 'three hooks, one key').toBe(1);
    expect(keys[0]).toMatch(KEY_SHAPE);
  });

  it("the key is kept in this tab's sessionStorage only, under a name that carries the project and the wallet; when the payment is recorded it is gone", async () => {
    let duringWallet = { local: '', session: {} as Record<string, string> };
    const answer = reserved();
    const fetchMock = api({ [PREPARE]: answer });
    mocks.wallet.signXdr.mockImplementation(async (given: string) => {
      duringWallet = { local: JSON.stringify({ ...localStorage }), session: { ...sessionStorage } };
      return signs(owner)(given);
    });
    await press(mountHook());
    const [key] = windowKeys(fetchMock);
    expect(key).toMatch(KEY_SHAPE);
    const { txHash, amountAtomic, validUntil } = answer.body.attempt;
    expect(duringWallet.session, 'while the wallet is asked: the key, and what was prepared under it').toEqual({
      ['novagift.reservationKey.proj_1.' + OWNER]: key,
      ['novagift.reservationPayment.proj_1.' + OWNER]: JSON.stringify({ hash: txHash, amountAtomic, validUntil }),
    });
    expect(duringWallet.local, 'never where other tabs can read it').not.toContain(key);
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }]), 'its reservation is settled: nothing holds it any more').not.toContain(key);
  });

  it('where the browser has no crypto.randomUUID (a page served over plain http), the key is still a fresh random one', async () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real), subtle: real.subtle });
    const fetchMock = api({ [PREPARE]: refusal(409, 'history_incomplete') });
    await press(mountHook());
    sessionStorage.clear(); // another tab's storage, say: each makes its own
    await press(mountHook());
    const keys = windowKeys(fetchMock);
    expect(keys).toHaveLength(2);
    keys.forEach((key) => expect(key).toMatch(/^[0-9a-f]{32}$/));
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('the unchecked control is gone: the hook offers no way to ask the wallet past an incomplete history', async () => {
    api({ [PREPARE]: refusal(409, 'history_incomplete') });
    const view = mountHook();
    await press(view);
    expect(Object.keys(view.result.current)).not.toContain('payUnchecked');
    expect(Object.keys(view.result.current)).not.toContain('earlierUnchecked');
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });
});

describe('a refusal by the server asks no wallet and says why', () => {
  const until = new Date(Date.now() + 90_000).toISOString();
  // An earlier payment is recorded now: a deposit the page's own read (no deposits, 6 XLM due) did not show.
  const part = makeFunding({ funded: 4 });
  const full = makeFunding({ funded: 6 });
  // Nothing new is recorded: the budget itself changed (to nothing, or to 2 XLM).
  const nothingOwed = makeFunding({ required: 0 });
  const lessOwed = makeFunding({ required: 2 });
  const STILL_READING = (subject: string) =>
    `NovaGift is still reading this wallet's earlier payments on Stellar, to be sure this ${subject} is not paid twice, so your wallet was not asked. Press Check again in a moment.`;

  it.each<[string, ReturnType<typeof refusal>, { error?: string | RegExp; notice?: string; recheck?: boolean; told?: Partial<Funding> }]>([
    [
      'funding_in_progress, this project, with its time limit',
      refusal(409, 'funding_in_progress', { attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until } }),
      {
        error: `A payment for this project is already in progress, so your wallet was not asked. It was prepared in another window, on another device or before this page was loaded, and can be completed until ${withStop(clock(until))} If it is not completed, press again about ten seconds after that, or press Check again now.`,
        recheck: true, // Check again looks on Stellar now: the payment may have arrived already
      },
    ],
    [
      'funding_in_progress, this project, without a readable time limit',
      refusal(409, 'funding_in_progress', { attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000' } }),
      {
        error:
          'A payment for this project is already in progress, so your wallet was not asked. It was prepared in another window, on another device or before this page was loaded. If it is not completed, press again in a few minutes, or press Check again now.',
        recheck: true,
      },
    ],
    [
      'funding_in_progress, another project of this wallet',
      refusal(409, 'funding_in_progress', { otherProjectId: 'proj_2' }),
      { error: 'A payment from this wallet for another project is already in progress, so your wallet was not asked. Finish that payment first, or press again in a few minutes.' },
    ],
    ['history_incomplete', refusal(409, 'history_incomplete'), { error: STILL_READING('project'), recheck: true }],
    [
      'history_unreachable',
      refusal(409, 'history_unreachable'),
      {
        error:
          "NovaGift cannot read far enough back in this wallet's earlier payments on Stellar to be sure this project is not paid twice, so this cannot be checked here and your wallet was not asked. If you have already paid, paste that payment's transaction hash above to record it.",
      },
    ],
    [
      'nothing_due after an earlier payment was found',
      refusal(409, 'nothing_due', { funding: full, recorded: 1 }),
      { notice: 'A payment for this project was already on Stellar. It is recorded now, and your wallet was not asked to pay again.', told: { isFullyFunded: true } },
    ],
    [
      'nothing_due with nothing newly found',
      refusal(409, 'nothing_due', { funding: nothingOwed, recorded: 0 }),
      { notice: 'This project is already funded in full, so your wallet was not asked.', told: { isFullyFunded: true } },
    ],
    [
      // The server settled an earlier attempt (a payment made through another browser) while preparing: its count of
      // what the history reading recorded is 0, but the funding lists a deposit this press's own read did not have.
      'nothing_due with a count of 0 but a deposit the page had not seen a moment ago: said as found',
      refusal(409, 'nothing_due', { funding: full, recorded: 0 }),
      { notice: 'A payment for this project was already on Stellar. It is recorded now, and your wallet was not asked to pay again.', told: { isFullyFunded: true } },
    ],
    [
      'funding_changed after an earlier payment was found',
      refusal(409, 'funding_changed', { funding: part, recorded: 1 }),
      {
        error: 'An earlier payment for this project was already on Stellar and is recorded now. 2 XLM is still due, so your wallet was not asked. Check the amount and press again.',
        told: { shortfallAtomic: part.shortfallAtomic },
      },
    ],
    [
      'funding_changed with nothing newly found',
      refusal(409, 'funding_changed', { funding: lessOwed, recorded: 0 }),
      {
        error: 'The amount due is now 2 XLM, not the amount this page showed, so your wallet was not asked. Check the amount and press again.',
        told: { shortfallAtomic: lessOwed.shortfallAtomic },
      },
    ],
    [
      'funding_changed with a count of 0 but a deposit the page had not seen a moment ago: said as an earlier payment',
      refusal(409, 'funding_changed', { funding: part, recorded: 0 }),
      {
        error: 'An earlier payment for this project was already on Stellar and is recorded now. 2 XLM is still due, so your wallet was not asked. Check the amount and press again.',
        told: { shortfallAtomic: part.shortfallAtomic },
      },
    ],
    [
      'payment_expired',
      refusal(409, 'payment_expired'),
      {
        error:
          'The payment NovaGift prepared for this project has passed its time limit, and NovaGift is checking on Stellar whether it arrived, so your wallet was not asked. Press again in a few seconds.',
      },
    ],
    [
      'insufficient_xlm',
      refusal(422, 'insufficient_xlm', { neededAtomic: '60000100' }),
      {
        error:
          "Your wallet's account does not hold enough XLM for this payment, so your wallet was not asked. It needs 6.00001 XLM to spend (the amount and the network fee), beyond the minimum that Stellar makes every account keep. Add XLM to it and press again.",
      },
    ],
    ['account_not_found', refusal(422, 'account_not_found'), { error: /^Your wallet account is not funded on .+ yet\. Get free test XLM from Friendbot, then check again\.$/ }],
    ['horizon_unavailable', refusal(502, 'horizon_unavailable'), { error: CANNOT_CHECK_EARLIER, recheck: true }],
    ['a server fault (500)', refusal(500, 'internal_server_error'), { error: CANNOT_CHECK_EARLIER, recheck: true }],
    ['a general request limit (429)', refusal(429, 'rate_limited'), { error: CANNOT_CHECK_EARLIER, recheck: true }],
    ['a project that is not the session\'s (403)', refusal(403, 'forbidden'), { error: 'You do not have access to this event.' }],
  ])('%s', async (_name, answer, expected) => {
    const fetchMock = api({ [PREPARE]: answer });
    const view = mountHook();
    await press(view);
    if (expected.error instanceof RegExp) expect(view.result.current.error).toMatch(expected.error);
    else expect(view.result.current.error).toBe(expected.error ?? null);
    expect(view.result.current.notice?.text).toBe(expected.notice);
    expect(view.result.current.earlierPaymentUnknown, 'Check again is offered only where asking again can help').toBe(expected.recheck === true);
    if (expected.told) expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining(expected.told));
    else expect(view.onRecorded).not.toHaveBeenCalled();
    expect(mocks.wallet.signXdr, 'the wallet is not asked').not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE]);
    expect(view.result.current.stage).toBe('idle');
  });

  it.each<[string, Routes[string]]>([
    ['cannot be read (no transaction in it)', { body: { attempt: { txHash: 'c'.repeat(64) } } }],
    ['is lost on the way', () => { throw new TypeError('Failed to fetch'); }],
  ])('an answer that %s asks no wallet either, and Check again is offered', async (_name, answer) => {
    const fetchMock = api({ [PREPARE]: answer });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBe(CANNOT_CHECK_EARLIER);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE]);
  });

  it('an answer that never comes is given up after 30 seconds: no wallet, and the lock is free for the next press', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = api({ [PREPARE]: reserved() });
    const answer = fetchMock.getMockImplementation()!;
    let hang = true;
    fetchMock.mockImplementation((input, init) => (hang && String(input).endsWith('/deposits/prepare') ? new Promise<Response>(() => {}) : answer(input, init)));
    const view = mountHook();
    let pressed!: Promise<void>;
    act(() => {
      pressed = view.result.current.payWithWallet();
    });
    await act(() => vi.advanceTimersByTimeAsync(29_000));
    expect(view.result.current.stage, 'still waiting for the server').toBe('checking');
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    await act(() => pressed);
    expect(view.result.current.error).toBe(CANNOT_CHECK_EARLIER);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    hang = false;
    await press(view);
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
  });

  it('for a gift the sentences name the gift, and the manual hash is pointed to where it is: in Studio', async () => {
    api({ [PREPARE]: [refusal(409, 'history_incomplete'), refusal(409, 'history_unreachable'), refusal(409, 'nothing_due', { funding: full, recorded: 1 })] });
    const view = mountHook('gift');
    await press(view);
    expect(view.result.current.error).toBe(STILL_READING('gift'));
    await press(view);
    expect(view.result.current.error).toBe(
      "NovaGift cannot read far enough back in this wallet's earlier payments on Stellar to be sure this gift is not paid twice, so this cannot be checked here and your wallet was not asked. If you have already paid, open this gift under Studio projects and paste that payment's transaction hash there.",
    );
    await press(view);
    expect(view.result.current.notice?.text).toBe('A payment for this gift was already on Stellar. It is recorded now, and your wallet was not asked to pay again.');
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it('a payment this browser holds as replaced that the server has recorded meanwhile is no longer listed as missing', async () => {
    localStorage.setItem('novagift.supersededDeposits.proj_1', JSON.stringify([{ hash: OLD, replacedAt: Date.now() }]));
    api({ [PREPARE]: refusal(409, 'nothing_due', { funding: paidWith(OLD), recorded: 1 }) });
    const view = mountHook();
    expect(readSupersededDeposits('proj_1')).toHaveLength(1);
    await press(view);
    expect(readSupersededDeposits('proj_1')).toEqual([]);
  });
});

describe('the prepared transaction is checked before the wallet sees it (fail closed)', () => {
  it.each<[string, () => ReturnType<typeof reserved>, RegExp]>([
    ['amount', () => reserved(unsignedXdr({ amount: '6.0000001' })), /wrong amount, so it was not signed/],
    ['destination', () => reserved(unsignedXdr({ destination: GUEST_A })), /wrong destination, so it was not signed/],
    ['memo', () => reserved(unsignedXdr({ memo: 'NG-OTHEREVENT' })), /wrong memo, so it was not signed/],
    ['source account', () => reserved(unsignedXdr({ source: stranger.publicKey() })), /wrong source account, so it was not signed/],
    ['time limit (it has none)', () => reserved(unsignedXdr({ timeout: 0 })), /has no time limit, so it was not signed/],
    // Review B1: what the reviewer got shown to the wallet.
    ['network fee (400 XLM, where NovaGift stated 0.00001 XLM)', () => reserved(unsignedXdr({ fee: '4000000000' })), /carries a higher network fee than NovaGift stated, so it was not signed/],
    [
      'start time (it is not valid for another hour)',
      () => reserved(unsignedXdr({ bounds: { minTime: Math.floor(Date.now() / 1000) + 3600, maxTime: Math.floor(Date.now() / 1000) + 3720 } })),
      /cannot be paid yet \(it starts at a later time\), so it was not signed/,
    ],
    [
      "time limit (ten years away, where the reservation's is two minutes)",
      () => {
        const answer = reserved(unsignedXdr({ bounds: { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 10 * 365 * 24 * 3600 } }));
        return { body: { ...answer.body, attempt: { ...answer.body.attempt, validUntil: new Date(Date.now() + 120_000).toISOString() } } };
      },
      /has another time limit than its reservation, so it was not signed/,
    ],
    [
      "network (a transaction for another network than the page's funding answer named)",
      () => reserved(unsignedXdr({ network: Networks.PUBLIC }), {}, Networks.PUBLIC),
      /is for another Stellar network than this page uses, so it was not signed/,
    ],
    [
      'hash (it is not the reserved transaction, attempt.txHash)',
      () => {
        const answer = reserved();
        return { body: { ...answer.body, attempt: { ...answer.body.attempt, txHash: hashOf(unsignedXdr({ sequence: '42' })) } } };
      },
      /does not match its reservation, so it was not signed/,
    ],
  ])('a transaction with the wrong %s is not signed, nothing is submitted and nothing is remembered', async (_what, answer, message) => {
    const fetchMock = api({ [PREPARE]: answer() });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toMatch(message);
    expect(mocks.wallet.signXdr, 'the wallet is not asked').not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(count(fetchMock, PREPARE), 'and the server is not asked a second time').toBe(1);
    expect(count(fetchMock, DEPOSITS)).toBe(0);
    expect(view.result.current.stage).toBe('idle');
  });

  it('a wallet that signs with another account is refused before the server is asked again: nothing is remembered or submitted', async () => {
    const fetchMock = api({ [PREPARE]: reserved() });
    mocks.wallet.signXdr.mockImplementation(signs(stranger));
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toMatch(/signed with a different account/);
    nothingLeftTheWallet();
    expect(count(fetchMock, PREPARE)).toBe(1);
  });

  it('a wallet that hands back another transaction than the reserved one is refused the same way', async () => {
    const fetchMock = api({ [PREPARE]: reserved() });
    mocks.wallet.signXdr.mockImplementation(async () => signs(owner)(unsignedXdr({ sequence: '42' })));
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBe('Your wallet signed a different payment than the one NovaGift prepared, so NovaGift did not submit it. Check your wallet\'s history before you pay again.');
    nothingLeftTheWallet();
    expect(count(fetchMock, PREPARE)).toBe(1);
  });
});

describe('after the wallet answers, the server is asked once more; only the same transaction is submitted', () => {
  const other = () => reserved(unsignedXdr({ sequence: '42' }));
  const until = new Date(Date.now() + 60_000).toISOString();

  it.each<[string, () => OneRoute, string | RegExp]>([
    [
      'refuses (another payment is in progress)',
      () => refusal(409, 'funding_in_progress', { attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until } }),
      `A payment for this project is already in progress, so ${NOT_SENT}. It was prepared in another window, on another device or before this page was loaded, and can be completed until ${withStop(clock(until))} If it is not completed, press again about ten seconds after that.`,
    ],
    [
      'refuses (the time limit has passed)',
      () => refusal(409, 'payment_expired'),
      `The payment's time limit passed before it could be sent, so ${NOT_SENT}. Press again in a few seconds for a new one.`,
    ],
    [
      'refuses (the amount due changed)',
      () => refusal(409, 'funding_changed', { funding: makeFunding({ funded: 4 }), recorded: 0 }),
      `The amount due for this project is now 2 XLM, so ${NOT_SENT}. Check the amount and press again.`,
    ],
    [
      'refuses (an earlier payment was found meanwhile)',
      () => refusal(409, 'nothing_due', { funding: makeFunding({ funded: 6 }), recorded: 1 }),
      `A payment for this project was already on Stellar and is recorded now, so ${NOT_SENT}.`,
    ],
    [
      'names another transaction',
      other,
      `NovaGift now holds a different payment for this project than the one your wallet was shown, so ${NOT_SENT}. Press again to pay.`,
    ],
    [
      'answers something unreadable',
      () => ({ body: { ok: true } }),
      `NovaGift could not confirm this payment with its server just now, so ${NOT_SENT}. Press again to pay.`,
    ],
    [
      'cannot reach Stellar (502)',
      () => refusal(502, 'horizon_unavailable'),
      `NovaGift could not confirm this payment with its server just now, so ${NOT_SENT}. Press again to pay.`,
    ],
    [
      'does not answer (the connection drops)',
      () => () => {
        throw new TypeError('Failed to fetch');
      },
      `NovaGift could not confirm this payment with its server just now, so ${NOT_SENT}. Press again to pay.`,
    ],
  ])('when the server %s, the signature is dropped: nothing is submitted and the record made at signing is cleared', async (_name, second, message) => {
    const xdr = unsignedXdr();
    const fetchMock = api({ [PREPARE]: [reserved(xdr), second()] });
    const remembered: Array<string | undefined> = [];
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/deposits/prepare')) remembered.push(readPendingDeposit('proj_1')?.hash);
      return answer(input, init);
    });
    const view = mountHook();
    await press(view);

    expect(mocks.wallet.signXdr, 'the wallet was asked once').toHaveBeenCalledTimes(1);
    expect(remembered, 'nothing held at the first asking; the signed payment held at the second').toEqual([undefined, hashOf(xdr)]);
    if (message instanceof RegExp) expect(view.result.current.error).toMatch(message);
    else expect(view.result.current.error).toBe(message);
    nothingLeftTheWallet();
    expect(count(fetchMock, DEPOSITS), 'a payment that was never sent is not looked up').toBe(0);
    expect(view.result.current.pending).toBeNull();
    expect(view.result.current.stage).toBe('idle');
  });

  it('the page hears the funding a refusal carries at that point, and the same key asked both times', async () => {
    const fetchMock = api({ [PREPARE]: [reserved(), refusal(409, 'nothing_due', { funding: makeFunding({ funded: 6 }), recorded: 1 })] });
    const view = mountHook();
    await press(view);
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    const keys = windowKeys(fetchMock);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  // Third review of the prototype, a minor finding: the address in the second answer is not compared. Whatever the page
  // makes of such an answer, the approved payment never goes to that address.
  it('the second answer names another Horizon address for the same bytes: that address is never used', async () => {
    const xdr = unsignedXdr();
    api({ [PREPARE]: [reserved(xdr), reserved(xdr, { horizonUrl: 'https://elsewhere.example' })] });
    await press(mountHook());
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect([...new Set(mocks.serverCtor.mock.calls.map(([url]) => url))].filter((url) => url !== 'https://horizon-testnet.stellar.org')).toEqual([]);
  });

  it('after a refused second asking the next press starts afresh: the same key, the wallet asked again, one payment submitted', async () => {
    const fetchMock = api({ [PREPARE]: [reserved(), refusal(502, 'horizon_unavailable'), reserved()] });
    const view = mountHook();
    await press(view);
    nothingLeftTheWallet();
    await press(view);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(2);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(new Set(windowKeys(fetchMock)).size).toBe(1);
    expect(count(fetchMock, PREPARE)).toBe(4);
  });

  it('the second asking shows its own stage, and the submit only starts once it is answered', async () => {
    const fetchMock = api({ [PREPARE]: reserved() });
    const answer = fetchMock.getMockImplementation()!;
    let prepares = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/deposits/prepare') && ++prepares === 2) await held;
      return answer(input, init);
    });
    const view = mountHook();
    let pressed!: Promise<void>;
    act(() => {
      pressed = view.result.current.payWithWallet();
    });
    await waitFor(() => expect(view.result.current.stage).toBe('confirming'));
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
    expect(view.result.current.pending, 'the signed payment is shown as held meanwhile').not.toBeNull();
    release();
    await act(() => pressed);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(view.result.current.stage).toBe('idle');
  });

  it('a submit whose outcome is unknown keeps the payment remembered and looks its hash up, as before', async () => {
    const xdr = unsignedXdr();
    const fetchMock = api({ [PREPARE]: reserved(xdr), [DEPOSITS]: { status: 502, body: { error: 'horizon_unavailable' } } });
    mocks.submitTransaction.mockRejectedValue(Object.assign(new Error('timeout'), { response: { status: 504 } }));
    const view = mountHook();
    await press(view);
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: hashOf(xdr) });
    expect(requestsOf(fetchMock).filter((r) => r.key === DEPOSITS).map((r) => r.body)).toEqual([{ txHash: hashOf(xdr) }]);
    expect(view.result.current.error).toMatch(/has not recorded it yet/);
    await press(view); // a payment is held: the server is not even asked
    expect(count(fetchMock, PREPARE)).toBe(2);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
  });

  // Review B7: the asking after the wallet signed is given up after 30 seconds like every step of a press, and by
  // then the signature is dropped: the server's answer coming late, even naming this very payment, sends nothing.
  it('the asking after the wallet signed gets no answer in 30 seconds: the payment is not sent, and the answer arriving late changes nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const first = reserved();
    const fetchMock = api({ [PREPARE]: first });
    const answer = fetchMock.getMockImplementation()!;
    let asked = 0;
    let lateAnswer: (() => void) | null = null;
    fetchMock.mockImplementation((input, init) => {
      if (!String(input).endsWith('/deposits/prepare') || ++asked !== 2) return answer(input, init);
      // The second asking: the server's answer (200, the same reservation) is on its way for longer than the page waits.
      return new Promise<Response>((resolve) => {
        lateAnswer = () => resolve(answer(input, init));
      });
    });
    const view = mountHook();
    let pressed!: Promise<void>;
    act(() => {
      pressed = view.result.current.payWithWallet();
    });
    await act(() => vi.advanceTimersByTimeAsync(29_000));
    expect(view.result.current.stage, 'approved, and waiting for the server').toBe('confirming');
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(readPendingDeposit('proj_1'), 'held from signing on').toMatchObject({ hash: first.body.attempt.txHash });
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    await act(() => pressed);
    const NOT_CONFIRMED = `NovaGift could not confirm this payment with its server just now, so ${NOT_SENT}. Press again to pay.`;
    expect(view.result.current.error).toBe(NOT_CONFIRMED);
    nothingLeftTheWallet();

    expect(lateAnswer, 'the second asking was the one that hung').not.toBeNull();
    await act(async () => {
      lateAnswer!(); // 200, and it names this very payment
      await vi.advanceTimersByTimeAsync(2_000);
    });
    nothingLeftTheWallet();
    expect(view.result.current.error).toBe(NOT_CONFIRMED);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(count(fetchMock, DEPOSITS), 'nothing is looked up as paid either').toBe(0);

    await press(view); // the next press starts over, and pays once
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(2);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(new Set(windowKeys(fetchMock)).size, 'still this window\'s one key').toBe(1);
  });

  // tx_failed at the submit is not always the ledger's word: a signature below the account's threshold is refused with it
  // before a ledger. So the payment stays held, like after every other refusal, until the server has settled it.
  const HELD = 'An earlier payment is still being confirmed. Check it first; it will not be paid twice.';
  const FAILED = 'The payment failed on the Stellar network: its amount did not move; the network may have charged its fee. NovaGift keeps checking; Check again looks now. Your wallet will not be asked again until this is settled.';
  const NEVER_TAKEN =
    'NovaGift checked Stellar: the payment that was held here was never made, and another transaction of your account took its place, so it can no longer arrive. It is no longer held, and nothing left your wallet for it.';
  const standing = (first: ReturnType<typeof reserved>) => ({
    body: { funding: makeFunding(), recorded: 0, attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: first.body.attempt.validUntil, mine: true, pastLimit: false, txHash: first.body.attempt.txHash }, otherProjectId: null },
  });
  const over = { body: { funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: null } };
  /** Only the payment with this hash is recorded; any other is not on the ledger. */
  const onlyRecords = (hash: string) => (body: unknown) => ((body as { txHash: string }).txHash === hash ? recordedAs(hash) : notFound);

  it('a payment that failed at the submit stays held while the server has no record of it: the page says what is known, and Check again is there', async () => {
    const answer = reserved();
    api({ [PREPARE]: answer, [DEPOSITS]: notFound, [RECONCILE]: standing(answer) });
    mocks.submitTransaction.mockRejectedValue(failedAtSubmit());
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBe(FAILED);
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: answer.body.attempt.txHash });
  });

  it("the server has the ledger's record of the failure: only then is the fee said to be charged, and the payment is no longer held", async () => {
    api({ [PREPARE]: reserved(), [DEPOSITS]: refusal(400, 'deposit_failed') });
    mocks.submitTransaction.mockRejectedValue(failedAtSubmit());
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBe('That transaction failed on the Stellar ledger, so no funds arrived. The network charged its fee.');
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  // Review B2. The server keeps the failed payment's reservation until it has settled it and hands this window the same
  // transaction on every press: the wallet used to be asked for that dead transaction again and again.
  it('after a failure the wallet is not asked for the same payment again, press after press; once the server has settled it, a new transaction is paid once', async () => {
    const first = reserved(unsignedXdr());
    const fresh = reserved(unsignedXdr({ sequence: '42' }));
    const fetchMock = api({ [PREPARE]: [first, first, fresh, fresh], [DEPOSITS]: onlyRecords(fresh.body.attempt.txHash), [RECONCILE]: [standing(first), over] });
    mocks.submitTransaction.mockRejectedValueOnce(failedAtSubmit());
    const view = mountHook();
    await press(view);
    for (const pressNumber of [2, 3]) {
      await press(view);
      expect(view.result.current.error, `press ${pressNumber}`).toBe(HELD);
      expect(mocks.wallet.signXdr, 'the wallet is not asked for the failed payment again').toHaveBeenCalledTimes(1);
    }
    expect(count(fetchMock, PREPARE), 'nor is the server asked for another one').toBe(2);
    // Review N3: a look settles its reservation at once, where waiting for its time limit takes up to two minutes.
    await act(() => view.result.current.checkAgain());
    expect(view.result.current.notice?.text).toBe(NEVER_TAKEN);
    expect(mocks.wallet.signXdr, 'Check again asked no wallet').toHaveBeenCalledTimes(1);
    await press(view);
    expect(mocks.wallet.signXdr.mock.calls.map(([xdr]) => xdr)).toEqual([first.body.xdr, fresh.body.xdr]);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(2);
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });

  it('Check again while the server still holds that very payment: it does not say "You can pay now", and the payment stays held', async () => {
    const first = reserved();
    api({ [PREPARE]: first, [DEPOSITS]: notFound, [RECONCILE]: standing(first) });
    mocks.submitTransaction.mockRejectedValueOnce(failedAtSubmit());
    const view = mountHook();
    await press(view);
    await act(() => view.result.current.checkAgain());
    expect(view.result.current.error).toMatch(/^It is not known yet whether your payment reached Stellar/);
    expect(view.result.current.notice).toBeNull();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: first.body.attempt.txHash });
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
  });

  // Review D1. The key survives a reload, so the server hands the reloaded page the same transaction again. What the page
  // knew about it survives with the held payment.
  it('the page is loaded again after the failure: the wallet is asked once in all, with one key; settled, the reloaded page pays a new transaction and keeps nothing', async () => {
    const first = reserved(unsignedXdr());
    const fresh = reserved(unsignedXdr({ sequence: '42' }));
    const fetchMock = api({ [PREPARE]: [first, first, fresh, fresh], [DEPOSITS]: onlyRecords(fresh.body.attempt.txHash), [RECONCILE]: [standing(first), over] });
    mocks.submitTransaction.mockRejectedValueOnce(failedAtSubmit());
    const before = mountHook();
    await press(before);
    before.unmount();
    const after = mountHook();
    await press(after);
    expect(after.result.current.error).toBe(HELD);
    expect(mocks.wallet.signXdr, 'once in all').toHaveBeenCalledTimes(1);
    expect(new Set(windowKeys(fetchMock)).size, 'the same key before and after').toBe(1);
    await act(() => after.result.current.checkAgain());
    await press(after);
    expect(mocks.wallet.signXdr.mock.calls[1][0]).toBe(fresh.body.xdr);
    expect(after.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(Object.keys(sessionStorage).filter((name) => name.startsWith('novagift.reservation')), 'recorded: nothing of that reservation is kept').toEqual([]);
  });
});

// Review B4. 502 attempt_unverifiable used to read as "could not check Stellar, press Check again", for ever: a payment
// the server reserved is on the ledger and the deposit rules refuse it, which no later look changes.
describe('a payment prepared earlier that is on Stellar but cannot be matched to the project (review B4)', () => {
  const UNMATCHED = (subject: string) =>
    `A payment prepared earlier for this ${subject} is on Stellar, but NovaGift could not match it to this ${subject}, so no payment was prepared and your wallet was not asked. This needs NovaGift support: nothing more can be paid for it from here until that is settled.`;
  const unverifiable = () => refusal(502, 'attempt_unverifiable');

  it.each(['project', 'gift'] as const)('the pay button says so for a %s, asks no wallet and does not offer Check again', async (subject) => {
    const fetchMock = api({ [PREPARE]: unverifiable() });
    const view = mountHook(subject);
    await press(view);
    expect(view.result.current.error).toBe(UNMATCHED(subject));
    expect(view.result.current.earlierPaymentUnknown, 'asking again cannot help').toBe(false);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE]);
  });

  it('Check again that meets it says the same and withdraws itself', async () => {
    api({ [PREPARE]: refusal(502, 'horizon_unavailable'), [RECONCILE]: unverifiable() });
    const view = mountHook();
    await press(view);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    await act(() => view.result.current.checkEarlierPayment());
    expect(view.result.current.error).toBe(UNMATCHED('project'));
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it('met after the wallet signed, the payment is not sent, and the page says why', async () => {
    api({ [PREPARE]: [reserved(), unverifiable()] });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBe(
      `A payment prepared earlier for this project is on Stellar, but NovaGift could not match it to this project, so ${NOT_SENT}. This needs NovaGift support.`,
    );
    nothingLeftTheWallet();
  });
});

// Review B3. The window prepared a payment, the wallet was declined, and part of the amount then arrived another way.
// The server refuses the next press with funding_changed because this window's own reservation is for the old amount,
// and it carries the amount that IS due, the very one the page sent. The page used to answer "The amount due is now
// 4 XLM, not the amount this page showed", which was wrong, press after press.
describe("the window's own earlier reservation is for another amount (review B3)", () => {
  const four = makeFunding({ funded: 2 }); // 2 of 6 XLM recorded by its hash meanwhile: 4 XLM is due, and the page shows 4
  const stillSix = () => refusal(409, 'funding_changed', { funding: four, recorded: 0 });

  it('says that a payment prepared earlier for another amount is still within its time limit, and until when; never that the amount changed', async () => {
    const first = reserved(); // for 6 XLM
    const fetchMock = api({ [PREPARE]: [first, stillSix(), stillSix()], [FUNDING]: [{ body: { funding: makeFunding() } }, { body: { funding: four } }] });
    mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');
    const onRecorded = vi.fn();
    const view = renderHook(({ funding }: { funding: Funding }) => useEventDeposit('proj_1', funding, OWNER, onRecorded), { wrapper, initialProps: { funding: makeFunding() } });
    await act(() => view.result.current.payWithWallet()); // 6 XLM prepared, declined in the wallet
    view.rerender({ funding: four }); // the page now shows 4 XLM due
    const SENTENCE = `A payment NovaGift prepared earlier for this project, for another amount, is still within its time limit (until ${clock(first.body.attempt.validUntil)}), so a new one cannot be prepared yet and your wallet was not asked. Press again shortly after that.`;
    for (const pressNumber of [2, 3]) {
      await act(() => view.result.current.payWithWallet());
      expect(view.result.current.error, `press ${pressNumber}`).toBe(SENTENCE);
      expect(view.result.current.error).not.toMatch(/The amount due is now/);
    }
    expect(prepareBodies(fetchMock).slice(1), 'the page asked for the amount that is due').toEqual([{ expectedDueAtomic: '40000000' }, { expectedDueAtomic: '40000000' }]);
    expect(mocks.wallet.signXdr, 'the wallet was asked once, for the first payment only').toHaveBeenCalledTimes(1);
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
    nothingLeftTheWallet();
  });

  it('without the earlier answer in this page (it was lost on the way) the sentence gives no time, and still does not say the amount changed', async () => {
    api({ [PREPARE]: stillSix(), [FUNDING]: { body: { funding: four } } });
    const view = mountHook('project', four);
    await press(view);
    expect(view.result.current.error).toBe(
      'A payment NovaGift prepared earlier for this project, for another amount, is still within its time limit, so a new one cannot be prepared yet and your wallet was not asked. Press again in a couple of minutes.',
    );
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it('a funding_changed that carries another amount than the page sent still says that the amount changed', async () => {
    api({ [PREPARE]: refusal(409, 'funding_changed', { funding: makeFunding({ required: 2 }), recorded: 0 }) });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBe('The amount due is now 2 XLM, not the amount this page showed, so your wallet was not asked. Check the amount and press again.');
  });
});

describe('Pay again asks the server, which alone decides whether the earlier payment is over', () => {
  // By this device's clock the first payment's time limit passed two minutes ago, and its hash is not on the ledger.
  const unresolvedOld = () => storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() - 120_000, amountAtomic: '60000000', unresolved: true });
  const byHash = (newHash: string) => (body: unknown) => ((body as { txHash: string }).txHash === newHash ? recordedAs(newHash) : notFound);
  const again = (view: { result: { current: ReturnType<typeof useEventDeposit> } }) => act(() => view.result.current.payAgain());

  it('the server names a new transaction: only then is the first payment set aside and the wallet asked, once', async () => {
    const xdr = unsignedXdr();
    const order: string[] = [];
    const fetchMock = api({ [PREPARE]: reserved(xdr), [DEPOSITS]: byHash(hashOf(xdr)), [SCAN]: { body: { recorded: 0, funding: paidWith(hashOf(xdr)) } } });
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path.endsWith('/deposits')) order.push(`record ${JSON.parse(String(init?.body)).txHash === OLD ? 'old' : 'new'}`);
      if (path.endsWith('/deposits/prepare')) order.push(`prepare (set aside: ${readSupersededDeposits('proj_1').length})`);
      return answer(input, init);
    });
    mocks.wallet.signXdr.mockImplementation(async (given: string) => {
      order.push(`wallet (set aside: ${readSupersededDeposits('proj_1').length})`);
      return signs(owner)(given);
    });
    unresolvedOld();
    const view = mountHook();
    await again(view);
    expect(order).toEqual(['record old', 'prepare (set aside: 0)', 'wallet (set aside: 1)', 'prepare (set aside: 1)', 'record new']);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(readSupersededDeposits('proj_1').map((s) => s.hash)).toEqual([OLD]);
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });

  it.each<[string, () => OneRoute, RegExp]>([
    [
      'says the first payment is still in progress',
      () => refusal(409, 'funding_in_progress', { attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(Date.now() + 30_000).toISOString() } }),
      /^A payment for this project is already in progress, so your wallet was not asked\./,
    ],
    ['cannot yet rule out that it still arrives (payment_expired)', () => refusal(409, 'payment_expired'), /has passed its time limit, and NovaGift is checking on Stellar whether it arrived, so your wallet was not asked/],
    ['is still reading the history', () => refusal(409, 'history_incomplete'), /is still reading this wallet's earlier payments/],
    ['cannot reach Stellar', () => refusal(502, 'horizon_unavailable'), /could not check Stellar for an earlier payment, so your wallet was not asked/],
    ['does not answer', () => () => { throw new TypeError('Failed to fetch'); }, /could not check Stellar for an earlier payment, so your wallet was not asked/],
  ])('the server %s: nothing is set aside and the wallet is not asked, whatever this device\'s clock says', async (_name, answer, message) => {
    api({ [PREPARE]: answer(), [DEPOSITS]: notFound });
    unresolvedOld();
    const view = mountHook();
    await again(view);
    expect(view.result.current.error).toMatch(message);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: OLD, unresolved: true });
    expect(readSupersededDeposits('proj_1')).toEqual([]);
  });

  it('the server still stands behind the first payment itself (it names the same transaction): nothing is replaced and the wallet is not asked', async () => {
    const xdr = unsignedXdr();
    const first = hashOf(xdr);
    storePendingDeposit('proj_1', { hash: first, validUntil: Date.now() - 120_000, amountAtomic: '60000000', unresolved: true });
    const answer = reserved(xdr);
    const fetchMock = api({ [PREPARE]: answer, [DEPOSITS]: notFound });
    const view = mountHook();
    await again(view);
    expect(view.result.current.error).toBe(
      `Your first payment can still arrive: NovaGift holds its place until ${clock(answer.body.attempt.validUntil)}, so nothing was replaced and your wallet was not asked. Press Check again after that.`,
    );
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: first, unresolved: true });
    expect(readSupersededDeposits('proj_1')).toEqual([]);
    expect(count(fetchMock, PREPARE)).toBe(1);
  });

  it('the server found and recorded the first payment while preparing: it is settled here, nothing is replaced, the wallet is not asked', async () => {
    api({ [PREPARE]: refusal(409, 'nothing_due', { funding: paidWith(OLD), recorded: 1 }), [DEPOSITS]: notFound });
    unresolvedOld();
    const view = mountHook();
    await again(view);
    expect(view.result.current.notice?.text).toBe('A payment for this project was already on Stellar. It is recorded now, and your wallet was not asked to pay again.');
    expect(readPendingDeposit('proj_1'), 'the server recorded this very payment').toBeNull();
    expect(readSupersededDeposits('proj_1')).toEqual([]);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });

  it('a payment that is held and not yet marked unresolved is never replaced: the server is not even asked', async () => {
    const fetchMock = api({ [PREPARE]: reserved(), [DEPOSITS]: notFound });
    storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() + 60_000 });
    const view = mountHook();
    await again(view);
    await press(view);
    expect(count(fetchMock, PREPARE)).toBe(0);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: OLD });
  });
});

describe('Check again, after the server could not finish its look, asks the server to look and never the wallet', () => {
  // Check again asks POST /deposits/reconcile: the server settles an earlier attempt and reads the history to the
  // present, and never builds, reserves or releases a transaction. (Until that request existed, Check again had to
  // ask prepare, and so could leave a reservation behind.)
  const recheck = (view: { result: { current: ReturnType<typeof useEventDeposit> } }) => act(() => view.result.current.checkEarlierPayment());
  const lookedAt = (funding: Funding = makeFunding(), over: { recorded?: number; attempt?: Record<string, unknown> | null; otherProjectId?: string | null } = {}) => ({
    body: { funding, recorded: over.recorded ?? 0, attempt: over.attempt ?? null, ...(over.otherProjectId === undefined ? {} : { otherProjectId: over.otherProjectId }) },
  });
  const OTHER_PROJECT = 'A payment from this wallet for another project is already in progress, so your wallet was not asked. Finish that payment first, or press again in a few minutes.';
  const PAST_LIMIT = "The earlier payment's time limit has passed, and NovaGift is checking on Stellar whether it was made. This takes a few seconds: press Check again in a moment.";
  const until = new Date(Date.now() + 75_000).toISOString();
  const reservation = (mine: boolean) => ({ route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until, mine });
  /** The Idempotency-Key of every reconcile request, in order. */
  const lookKeys = (fetchMock: ReturnType<typeof mockApi>) =>
    fetchMock.mock.calls
      .filter(([input, init]) => init?.method === 'POST' && String(input).endsWith('/deposits/reconcile'))
      .map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
  /** A press that could not be completed, so that Check again is on the page. */
  async function afterAFailedLook(routes: Routes, subject: 'project' | 'gift' = 'project', funding = makeFunding()) {
    const fetchMock = api({ [PREPARE]: refusal(502, 'horizon_unavailable'), ...routes });
    const view = mountHook(subject, funding);
    await press(view);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    return { fetchMock, view };
  }

  it('still reading, then complete with nothing found: it says so, asks no wallet, and the next press pays once with the same key', async () => {
    const fetchMock = api({ [PREPARE]: [refusal(409, 'history_incomplete'), reserved()], [RECONCILE]: [refusal(409, 'history_incomplete'), lookedAt()] });
    const view = mountHook();
    await press(view);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    await recheck(view);
    expect(view.result.current.error).toMatch(/is still reading this wallet's earlier payments/);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('No earlier payment for this project was found on Stellar. You can pay now.');
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
    expect(mocks.wallet.signXdr, 'Check again never asks the wallet').not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(count(fetchMock, PREPARE), 'Check again prepares and reserves nothing: only the first press asked prepare').toBe(1);
    expect(requestsOf(fetchMock).filter((r) => r.key === RECONCILE).map((r) => r.body), 'it asks the look, with an empty body').toEqual([{}, {}]);
    await press(view);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    // The first press and both looks carry one key. The second look found no reservation left, so that key had done
    // its work (review S5): the paying press makes its reservation under a new one, the same for both its askings.
    const [firstPress, ...paying] = windowKeys(fetchMock);
    expect(new Set([firstPress, ...lookKeys(fetchMock)]).size, 'the first press and the looks carry one key').toBe(1);
    expect(new Set(paying).size, 'the paying press asks twice with one key').toBe(1);
    expect(paying[0], 'a new key for the new reservation').not.toBe(firstPress);
    expect(lookKeys(fetchMock)).toHaveLength(2);
    expect(count(fetchMock, PREPARE), 'the paying press still asks prepare twice').toBe(3);
  });

  it.each([1, 0])('it finds the earlier payment (the server counts %i): recorded, said in the words the button has always used, and the page hears the funding', async (counted) => {
    const { fetchMock, view } = await afterAFailedLook({ [RECONCILE]: lookedAt(makeFunding({ funded: 6 }), { recorded: counted }) });
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('Found and recorded a payment for this event.');
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    expect(count(fetchMock, PREPARE), 'nothing was prepared by Check again').toBe(1);
  });

  it('less is due than the page showed, with a newly listed deposit: found, in the same words, and the page shows the rest', async () => {
    const part = makeFunding({ funded: 4 });
    const { view } = await afterAFailedLook({ [RECONCILE]: lookedAt(part, { recorded: 0 }) });
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('Found and recorded a payment for this event.');
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ shortfallAtomic: part.shortfallAtomic }));
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it('a reservation of another window is still unresolved: the already-in-progress sentence with its time limit, nothing is asked, and Check again stays', async () => {
    const { fetchMock, view } = await afterAFailedLook({ [RECONCILE]: lookedAt(makeFunding(), { attempt: reservation(false) }) });
    await recheck(view);
    expect(view.result.current.error).toBe(
      `A payment for this project is already in progress, so your wallet was not asked. It was prepared in another window, on another device or before this page was loaded, and can be completed until ${withStop(clock(until))} If it is not completed, press again about ten seconds after that, or press Check again now.`,
    );
    expect(view.result.current.notice).toBeNull();
    expect(view.result.current.earlierPaymentUnknown, 'that payment may arrive any moment: Check again, which the sentence names, stays').toBe(true);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(count(fetchMock, PREPARE)).toBe(1);
  });

  it("this window's own reservation is still unresolved and the same amount is due: it can still arrive, so nobody is told to pay; the pay button hands the same payment again", async () => {
    const { fetchMock, view } = await afterAFailedLook({ [RECONCILE]: lookedAt(makeFunding(), { attempt: reservation(true) }) });
    await recheck(view);
    expect(view.result.current.error).toBe(
      `The payment NovaGift prepared here for this project can still arrive until ${clock(until)}, so do not make another payment for it. Press Check again after that time. As long as it is open, pressing Fund with wallet asks your wallet for this same payment again, not for a second one.`,
    );
    expect(view.result.current.notice, 'never "You can pay now"').toBeNull();
    expect(view.result.current.earlierPaymentUnknown, 'Check again stays, and no transfer by hand is shown').toBe(true);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    expect(count(fetchMock, SCAN), 'nothing further is looked for before that is over').toBe(0);
  });

  it('the same for a gift, whose button has another name', async () => {
    const { view } = await afterAFailedLook({ [RECONCILE]: lookedAt(makeFunding(), { attempt: reservation(true) }) }, 'gift');
    await recheck(view);
    expect(view.result.current.error).toBe(
      `The payment NovaGift prepared here for this gift can still arrive until ${clock(until)}, so do not make another payment for it. Press Check again after that time. As long as it is open, pressing Approve 6 XLM in your wallet asks your wallet for this same payment again, not for a second one.`,
    );
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
  });

  it('it was prepared for another amount than is due now: the server hands no payment before its limit, so no button is said to', async () => {
    const part = makeFunding({ funded: 4 });
    const { view } = await afterAFailedLook({ [FUNDING]: { body: { funding: part } }, [RECONCILE]: lookedAt(part, { attempt: reservation(true) }) }, 'project', part);
    await recheck(view);
    expect(view.result.current.error).toBe(
      `The payment NovaGift prepared here for this project can still arrive until ${clock(until)}, so do not make another payment for it. It is for 6 XLM, not for the 2 XLM due now, so no other payment can be prepared before that time. Press Check again after that time.`,
    );
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
  });

  it('another payment was found and recorded, and this one is still not settled: found is said, and Check again stays', async () => {
    const part = makeFunding({ funded: 4 });
    const { view } = await afterAFailedLook({ [RECONCILE]: lookedAt(part, { recorded: 1, attempt: reservation(true) }) });
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('Found and recorded a payment for this event.');
    expect(view.result.current.earlierPaymentUnknown, 'the reservation the look named can still arrive').toBe(true);
  });

  it('Fund with wallet after that, declined: the same payment was handed again, so it can still arrive; a look that finds nothing left ends it', async () => {
    const own = reserved();
    const { limit, hash } = { limit: own.body.attempt.validUntil, hash: own.body.attempt.txHash };
    const { view } = await afterAFailedLook({
      [PREPARE]: [refusal(502, 'horizon_unavailable'), own],
      [RECONCILE]: [lookedAt(makeFunding(), { attempt: { ...reservation(true), validUntil: limit, txHash: hash } }), lookedAt()],
    });
    await recheck(view);
    mocks.wallet.signXdr.mockRejectedValueOnce(new Error('User declined access'));
    await press(view);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('No earlier payment for this project was found on Stellar. You can pay now.');
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
  });

  it('the server released another payment since: the one the look named is over, and nothing of it is said any more', async () => {
    const { view } = await afterAFailedLook({
      [PREPARE]: [refusal(502, 'horizon_unavailable'), reserved()],
      [RECONCILE]: lookedAt(makeFunding(), { attempt: { ...reservation(true), txHash: OLD } }),
    });
    await recheck(view);
    mocks.wallet.signXdr.mockRejectedValueOnce(new Error('User declined access'));
    await press(view);
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
  });

  it('approved, not confirmed, pressed again and declined: the payment approved before can still arrive', async () => {
    const own = reserved();
    api({ [PREPARE]: [own, refusal(502, 'horizon_unavailable'), own] });
    const view = mountHook();
    await press(view);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    mocks.wallet.signXdr.mockRejectedValueOnce(new Error('User declined access'));
    await press(view);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(2);
    nothingLeftTheWallet();
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
  });

  it('the payment held here is over, and the same look names one from another window: that one can still arrive', async () => {
    api({ [DEPOSITS]: notFound, [RECONCILE]: lookedAt(makeFunding(), { attempt: reservation(false) }) });
    storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() - 60_000 });
    const view = mountHook();
    await act(() => view.result.current.checkAgain());
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(view.result.current.notice?.text).toMatch(/^NovaGift checked Stellar: the payment that was held here was never made/);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
  });

  it('a payment in another window, and then the event is read as paid: only a look can say that the other one is over', async () => {
    const { view } = await afterAFailedLook({ [FUNDING]: [{ body: { funding: makeFunding() } }, { body: { funding: makeFunding({ funded: 6 }) } }], [RECONCILE]: lookedAt(makeFunding(), { attempt: reservation(false) }) });
    await recheck(view);
    await press(view);
    expect(view.result.current.notice?.text).toBe('This project is already funded in full, so your wallet was not asked.');
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(view.result.current.standing, 'and what the look said about it').toMatchObject({ mine: false, validUntil: until });
  });

  it('a payment held here has a Check again of its own: the one for what a look named is not on offer beside it', async () => {
    const own = reserved();
    const { view } = await afterAFailedLook({
      [PREPARE]: [refusal(502, 'horizon_unavailable'), own],
      [RECONCILE]: lookedAt(makeFunding(), { attempt: { ...reservation(true), validUntil: own.body.attempt.validUntil, txHash: own.body.attempt.txHash } }),
      [DEPOSITS]: notFound,
    });
    await recheck(view);
    mocks.submitTransaction.mockRejectedValue(failedAtSubmit());
    await press(view);
    expect(view.result.current.pending).toMatchObject({ hash: own.body.attempt.txHash });
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
  });

  it("signed by another account's key, pressed again and declined: that signature may have been used, so it can still arrive", async () => {
    api({ [PREPARE]: reserved() });
    mocks.wallet.signXdr.mockImplementationOnce(signs(stranger));
    const view = mountHook();
    await press(view);
    nothingLeftTheWallet();
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    mocks.wallet.signXdr.mockRejectedValueOnce(new Error('User declined access'));
    await press(view);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
  });

  it('its amount cannot be read: until when it can arrive is still said, and nothing about the button', async () => {
    const { view } = await afterAFailedLook({ [RECONCILE]: lookedAt(makeFunding(), { attempt: { ...reservation(true), amountAtomic: 'six' } }) });
    await recheck(view);
    expect(view.result.current.error).toBe(`The payment NovaGift prepared here for this project can still arrive until ${clock(until)}, so do not make another payment for it. Press Check again after that time.`);
  });

  it('a conversion that the event shows is another one than the look named: that says nothing about the one it named', async () => {
    const shown = { ...makeFunding(), conversion: makeConversion({ ownerWallet: OWNER, attempt: makeAttempt('CONVERTED', { txHash: 'c'.repeat(64), validUntil: '2026-12-23T11:00:00.000Z' }) }) };
    const { view } = await afterAFailedLook({ [FUNDING]: { body: { funding: shown } }, [RECONCILE]: lookedAt(shown, { attempt: { ...reservation(false), kind: 'CONVERSION', route: 'USDC' } }) }, 'project', shown);
    await recheck(view);
    expect(view.result.current.standing).toMatchObject({ conversion: true, validUntil: until });
  });

  it('paid after all: nothing of it is left', async () => {
    const own = reserved();
    const { view } = await afterAFailedLook({
      ...onLedger('testnet'),
      [PREPARE]: [refusal(502, 'horizon_unavailable'), own],
      [RECONCILE]: lookedAt(makeFunding(), { attempt: { ...reservation(true), txHash: own.body.attempt.txHash } }),
    });
    await recheck(view);
    await press(view);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(view.result.current.notice?.text).toBe('Deposit of 6 XLM verified on Stellar.'));
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
  });

  it("this window's own reservation is past its time limit and not yet proven expired: it says NovaGift is confirming that, keeps Check again on offer, and never says it can be paid", async () => {
    const { fetchMock, view } = await afterAFailedLook({ [RECONCILE]: [lookedAt(makeFunding(), { attempt: { ...reservation(true), pastLimit: true } }), lookedAt()] });
    await recheck(view);
    expect(view.result.current.error).toBe(PAST_LIMIT);
    expect(view.result.current.notice).toBeNull();
    expect(view.result.current.earlierPaymentUnknown, 'the ledger proves it within a few seconds: asking again helps').toBe(true);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(count(fetchMock, PREPARE)).toBe(1);
    // A few seconds later the server has settled it from the ledger: now it can be paid.
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('No earlier payment for this project was found on Stellar. You can pay now.');
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
  });

  it("this window's own reservation, said by the server not to be past its limit: it can still arrive", async () => {
    const { view } = await afterAFailedLook({ [RECONCILE]: lookedAt(makeFunding(), { attempt: { ...reservation(true), pastLimit: false }, otherProjectId: null }) });
    await recheck(view);
    expect(view.result.current.error).toMatch(/^The payment NovaGift prepared here for this project can still arrive until /);
    expect(view.result.current.notice).toBeNull();
  });

  it.each<[string, Record<string, unknown> | null]>([
    ['and no reservation of this project', null],
    ["and this window's own reservation of this project, not past its limit", { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until, mine: true, pastLimit: false }],
  ])('this wallet has a payment in progress for another project (%s): the sentence the pay button shows for it, as an error, and Check again stays', async (_name, attempt) => {
    const { fetchMock, view } = await afterAFailedLook({ [RECONCILE]: lookedAt(makeFunding(), { attempt, otherProjectId: 'proj_2' }) });
    await recheck(view);
    expect(view.result.current.error).toBe(OTHER_PROJECT);
    expect(view.result.current.notice).toBeNull();
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    expect(count(fetchMock, PREPARE)).toBe(1);
  });

  it('the pay button says the same sentence for that refusal', async () => {
    api({ [PREPARE]: refusal(409, 'funding_in_progress', { otherProjectId: 'proj_2' }) });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBe(OTHER_PROJECT);
  });

  it("the order: another window's reservation of this project is said before one that is past its limit or another project's", async () => {
    const { view } = await afterAFailedLook({ [RECONCILE]: lookedAt(makeFunding(), { attempt: { ...reservation(false), pastLimit: true }, otherProjectId: 'proj_2' }) });
    await recheck(view);
    expect(view.result.current.error, 'the server says it is past its limit: no time is named that has already passed').toMatch(/^A payment for this project was prepared in another window, on another device or before this page was loaded, and its time limit has passed\./);
    expect(view.result.current.earlierPaymentUnknown, 'Check again stays while that payment is in progress').toBe(true);
  });

  it('the order: a reservation of this window past its limit is said before another project', async () => {
    const { view } = await afterAFailedLook({ [RECONCILE]: lookedAt(makeFunding(), { attempt: { ...reservation(true), pastLimit: true }, otherProjectId: 'proj_2' }) });
    await recheck(view);
    expect(view.result.current.error).toBe(PAST_LIMIT);
  });

  it('the order: a payment recorded by the look, and nothing due, are said before any of them', async () => {
    const pastLimit = { ...reservation(true), pastLimit: true };
    const { view } = await afterAFailedLook({
      [RECONCILE]: [lookedAt(makeFunding({ funded: 4 }), { recorded: 1, attempt: pastLimit, otherProjectId: 'proj_2' }), lookedAt(makeFunding({ required: 0 }), { attempt: pastLimit, otherProjectId: 'proj_2' })],
    });
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('Found and recorded a payment for this event.');
    expect(view.result.current.error).toBeNull();
  });

  it('nothing due is said before a reservation past its limit or another project', async () => {
    const { view } = await afterAFailedLook({ [RECONCILE]: lookedAt(makeFunding({ required: 0 }), { attempt: { ...reservation(true), pastLimit: true }, otherProjectId: 'proj_2' }) });
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('This project is already funded in full, so your wallet was not asked.');
    expect(view.result.current.error).toBeNull();
  });

  it('a server that is not set up for funding says so in its own words, for the pay button and for Check again: it is final, so Check again is not offered', async () => {
    const notSetUp = { status: 503, body: { error: 'distribution_not_configured', message: 'Deposits are not enabled on this server' } };
    const SENTENCE = 'Funding is not set up on this server yet: there is no distribution account.';
    // The pay button (prepare).
    api({ [PREPARE]: notSetUp });
    const paying = mountHook();
    await press(paying);
    expect(paying.result.current.error).toBe(SENTENCE);
    expect(paying.result.current.earlierPaymentUnknown).toBe(false);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    paying.unmount();
    // Check again (reconcile), after a look that could not be completed.
    const { view } = await afterAFailedLook({ [RECONCILE]: notSetUp });
    await recheck(view);
    expect(view.result.current.error).toBe(SENTENCE);
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it('a found payment is said first, also while another window still holds a reservation', async () => {
    const { view } = await afterAFailedLook({ [RECONCILE]: lookedAt(makeFunding({ funded: 4 }), { recorded: 1, attempt: reservation(false) }) });
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('Found and recorded a payment for this event.');
    expect(view.result.current.error).toBeNull();
  });

  it('nothing is due any more and no payment is newly listed (the budget changed): it says so, and asks nothing', async () => {
    const { view } = await afterAFailedLook({ [RECONCILE]: lookedAt(makeFunding({ required: 0 })) });
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('This project is already funded in full, so your wallet was not asked.');
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it('a history that cannot be read at all ends the offer: asking again cannot help, and the hash is pointed to', async () => {
    api({ [PREPARE]: refusal(409, 'history_incomplete'), [RECONCILE]: refusal(409, 'history_unreachable') });
    const view = mountHook();
    await press(view);
    await recheck(view);
    expect(view.result.current.error).toMatch(/so this cannot be checked here and your wallet was not asked\. If you have already paid, paste that payment's transaction hash above/);
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it.each<[string, OneRoute]>([
    ['Stellar cannot be read (502)', refusal(502, 'horizon_unavailable')],
    ['the server fails (500)', refusal(500, 'internal_server_error')],
    ['a general request limit answers (429)', refusal(429, 'rate_limited')],
    ['the connection drops', () => { throw new TypeError('Failed to fetch'); }],
    ['the answer cannot be read (a reservation that does not say whose it is)', { body: { funding: makeFunding(), recorded: 0, attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until } } }],
    ['the answer cannot be read (no funding in it)', { body: { recorded: 0, attempt: null } }],
  ])('when %s the look was not completed: it says so, stays on offer, and never reads as "you can pay now"', async (_name, answer) => {
    const { fetchMock, view } = await afterAFailedLook({ [RECONCILE]: answer });
    await recheck(view);
    expect(view.result.current.error).toBe(CANNOT_CHECK_EARLIER);
    expect(view.result.current.notice).toBeNull();
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(view.onRecorded).not.toHaveBeenCalled();
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    expect(count(fetchMock, PREPARE)).toBe(1);
  });

  it("a refusal the server means for good (not this wallet's project) is said in its own words, and the offer ends", async () => {
    const { view } = await afterAFailedLook({ [RECONCILE]: refusal(403, 'forbidden') });
    await recheck(view);
    expect(view.result.current.error).toBe('You do not have access to this event.');
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it('for a gift the same answers name the gift', async () => {
    const { view } = await afterAFailedLook({ [RECONCILE]: [lookedAt(makeFunding(), { attempt: reservation(false) }), lookedAt()] }, 'gift');
    await recheck(view);
    expect(view.result.current.error).toMatch(/^A payment for this gift is already in progress, so your wallet was not asked\./);
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('No earlier payment for this gift was found on Stellar. You can pay now.');
  });

  it('while a payment is held, Check again for an earlier one asks nothing: the held payment is checked first', async () => {
    const { fetchMock, view } = await afterAFailedLook({ [RECONCILE]: lookedAt() });
    act(() => storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() + 60_000 }));
    await recheck(view);
    expect(view.result.current.error).toBe('An earlier payment is still being confirmed. Check it first; it will not be paid twice.');
    expect(count(fetchMock, RECONCILE)).toBe(0);
  });
});

// Review B5. A reload between the signature and the second asking leaves the record made at signing, and the payment
// was never sent. The page showed it as "being confirmed" until this device's clock passed its limit. Check again now
// asks the server to look: once it reports that payment neither recorded nor reserved for this project, the record
// is dropped. Never by this device's clock alone, and never before the record's own time limit has passed.
describe('a held payment that was never sent is settled by the look, not by the device clock (review B5)', () => {
  const HELD = 'd'.repeat(64);
  const NEVER_MADE =
    'NovaGift checked Stellar: the payment that was held here was never made, and its time limit has passed, so it can no longer arrive. It is no longer held, and nothing left your wallet for it.';
  const lookedAt = (attempt: Record<string, unknown> | null, funding: Funding = makeFunding()) => ({ body: { funding, recorded: 0, attempt, otherProjectId: null } });
  const place = (validUntil: number, over: Record<string, unknown> = {}) => ({ route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(validUntil).toISOString(), mine: false, pastLimit: validUntil <= Date.now(), ...over });
  const checkAgain = (view: { result: { current: ReturnType<typeof useEventDeposit> } }) => act(() => view.result.current.checkAgain());
  /** The page as it is after the reload: the record from signing, its hash not on the ledger. */
  function reloaded(validUntil: number, look: OneRoute | OneRoute[], over: Record<string, unknown> = {}) {
    storePendingDeposit('proj_1', { hash: HELD, validUntil, amountAtomic: '60000000', ...over });
    const fetchMock = api({ [DEPOSITS]: notFound, [RECONCILE]: look, [SCAN]: { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } } });
    return { fetchMock, view: mountHook() };
  }

  it('once the server reports it neither recorded nor reserved, the record is dropped and the page says so', async () => {
    const limit = Date.now() - 60_000;
    const { fetchMock, view } = reloaded(limit, lookedAt(null));
    expect(view.result.current.pending?.hash).toBe(HELD);
    await checkAgain(view);
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(view.result.current.pending).toBeNull();
    expect(view.result.current.notice?.text).toBe(NEVER_MADE);
    expect(view.result.current.error).toBeNull();
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: false }));
    expect(requestsOf(fetchMock).filter((r) => r.key === RECONCILE).map((r) => r.body), 'it asked the server to look').toEqual([{}]);
    expect(count(fetchMock, PREPARE), 'and prepared nothing').toBe(0);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it("while the server still holds that payment's place, the record stays: first within its limit, then past it and not yet proven expired", async () => {
    const limit = Date.now() - 20_000;
    const { view } = reloaded(limit, [lookedAt(place(limit)), lookedAt(null)]);
    await checkAgain(view);
    expect(readPendingDeposit('proj_1'), 'the place is still held on the server: it may yet arrive').toMatchObject({ hash: HELD });
    expect(view.result.current.notice).toBeNull();
    await checkAgain(view); // the ledger has proven it expired meanwhile
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(view.result.current.notice?.text).toBe(NEVER_MADE);
  });

  it('a record already marked unresolved by this device is settled the same way', async () => {
    const limit = Date.now() - 300_000;
    const { view } = reloaded(limit, lookedAt(null), { unresolved: true });
    expect(view.result.current.unresolved).toBe(true);
    await checkAgain(view);
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(view.result.current.notice?.text).toBe(NEVER_MADE);
  });

  it('a reservation that is another payment (another time limit) does not keep the record', async () => {
    const limit = Date.now() - 60_000;
    const { view } = reloaded(limit, lookedAt(place(Date.now() + 90_000)));
    await checkAgain(view);
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(view.result.current.notice?.text).toBe(NEVER_MADE);
  });

  it("when the server names the reservation's hash, the hash decides: the same hash keeps the record, another one does not", async () => {
    const limit = Date.now() - 60_000;
    const { view } = reloaded(limit, [lookedAt(place(Date.now() + 90_000, { txHash: HELD })), lookedAt(place(limit, { txHash: 'e'.repeat(64) }))]);
    await checkAgain(view);
    expect(readPendingDeposit('proj_1'), 'the very payment that is reserved').toMatchObject({ hash: HELD });
    await checkAgain(view);
    expect(readPendingDeposit('proj_1'), 'the reservation is another payment').toBeNull();
  });

  it('never before its own time limit has passed, whatever the server reports about reservations', async () => {
    const limit = Date.now() + 60_000;
    const { view } = reloaded(limit, lookedAt(null));
    await checkAgain(view);
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: HELD });
    expect(view.result.current.notice).toBeNull();
  });

  it('never by the device clock alone: a look that fails, or that could not finish, drops nothing', async () => {
    const limit = Date.now() - 600_000;
    const { view } = reloaded(limit, [refusal(502, 'horizon_unavailable'), refusal(409, 'history_incomplete'), { body: { recorded: 0, attempt: null } }]);
    for (let look = 1; look <= 3; look += 1) {
      await checkAgain(view);
      expect(readPendingDeposit('proj_1'), `look ${look}`).toMatchObject({ hash: HELD });
      expect(view.result.current.notice).toBeNull();
    }
  });

  it('a record without a time limit of its own is never dropped this way', async () => {
    storePendingDeposit('proj_1', { hash: HELD, validUntil: null });
    api({ [DEPOSITS]: notFound, [RECONCILE]: lookedAt(null), [SCAN]: { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } } });
    const view = mountHook();
    await checkAgain(view);
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: HELD });
  });

  it('a look that reports the payment recorded settles it as recorded, and the page hears the funding', async () => {
    const limit = Date.now() - 60_000;
    const { view } = reloaded(limit, lookedAt(null, paidWith(HELD)));
    await checkAgain(view);
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(view.result.current.notice?.text).not.toBe(NEVER_MADE);
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });
});

// Review B6. The server paces its look: asked to prepare or to look within 15 seconds of the last look for the same
// project and wallet, it answers 429 look_throttled with the wait and releases nothing. The page spends that wait on
// screen, once, holding the payment lock, and asks once more; put off again, or asked to wait longer than 20
// seconds, it says it could not check and offers Check again. The asking after the wallet signed is never waited on.
describe("the server's look is paced: the page waits it out once, on screen, and asks once more (review B6)", () => {
  const throttled = (seconds: number) => ({
    status: 429,
    body: { error: 'look_throttled', message: 'server words', retryAfterSeconds: seconds },
    headers: { 'Retry-After': String(seconds) },
  });
  const LOOKING_AGAIN = (subject: string, seconds: number) =>
    `NovaGift looked for payments for this ${subject} a moment ago and is looking once more. This takes about ${seconds} seconds, and your wallet is not asked meanwhile.`;
  const lookedAt = (funding: Funding = makeFunding()) => ({ body: { funding, recorded: 0, attempt: null, otherProjectId: null } });
  type View = { result: { current: ReturnType<typeof useEventDeposit> } };
  /** Starts a press without waiting for its end, so the test can look at the page while it waits. */
  const begin = (run: () => Promise<void>) => {
    let running!: Promise<void>;
    act(() => {
      running = run();
    });
    return running;
  };
  const pressNow = (view: View) => begin(() => view.result.current.payWithWallet());
  const after = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('the pay button waits under "checking" and says so; no wallet meanwhile, and the lock stays held; then it asks once more with the same key and pays once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = api({ [PREPARE]: [throttled(7), reserved()] });
    const view = mountHook();
    const otherPanel = mountHook(); // the same project, elsewhere in this browser
    const pressed = pressNow(view);
    await after(6_000);
    expect(view.result.current.stage).toBe('checking');
    expect(view.result.current.notice?.text).toBe(LOOKING_AGAIN('project', 7));
    expect(count(fetchMock, PREPARE), 'still waiting: the server said 7 seconds').toBe(1);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    await act(() => otherPanel.result.current.payWithWallet());
    expect(otherPanel.result.current.error, 'the payment lock is held through the wait').toBe(PAYMENT_OPEN_HERE);
    expect(count(fetchMock, PREPARE)).toBe(1);
    await after(1_500);
    await act(() => pressed);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(prepareBodies(fetchMock), 'put off, released, and asked again after the wallet').toEqual(Array(3).fill({ expectedDueAtomic: '60000000' }));
    expect(new Set(windowKeys(fetchMock)).size, 'one key for all three').toBe(1);
    expect(view.result.current.notice?.text, 'the wait is no longer on screen').not.toMatch(/looking once more/);
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });

  it('for a gift the waiting sentence names the gift', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api({ [PREPARE]: [throttled(3), reserved()] });
    const view = mountHook('gift');
    const pressed = pressNow(view);
    await after(2_000);
    expect(view.result.current.notice?.text).toBe(LOOKING_AGAIN('gift', 3));
    await after(1_500);
    await act(() => pressed);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
  });

  it('put off a second time, it does not wait again: it could not check, Check again is offered, and no wallet is asked', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = api({ [PREPARE]: throttled(5) });
    const view = mountHook();
    const pressed = pressNow(view);
    await after(5_500);
    await act(() => pressed);
    expect(view.result.current.error).toBe(CANNOT_CHECK_EARLIER);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(view.result.current.notice, 'the wait is no longer on screen').toBeNull();
    expect(view.result.current.stage).toBe('idle');
    expect(count(fetchMock, PREPARE), 'one wait, one more asking, and no third').toBe(2);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
  });

  it.each([21, 60, 3600])('a wait of %s seconds is longer than 20: it is not waited out, least of all holding the lock; Check again is offered at once', async (seconds) => {
    const fetchMock = api({ [PREPARE]: throttled(seconds) });
    const view = mountHook();
    await press(view); // ends at once: a press that waited would outlast this test
    expect(view.result.current.error).toBe(CANNOT_CHECK_EARLIER);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(count(fetchMock, PREPARE)).toBe(1);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it('the panel is gone when the wait ends: the server is not asked again, so nothing is reserved for a page nobody sees', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = api({ [PREPARE]: [throttled(7), reserved()] });
    const view = mountHook();
    const pressed = pressNow(view);
    await after(3_000);
    expect(view.result.current.notice?.text).toBe(LOOKING_AGAIN('project', 7));
    view.unmount();
    await after(5_000);
    await act(() => pressed);
    expect(count(fetchMock, PREPARE)).toBe(1);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
  });

  it('a payment signed in another tab while this one waits stops this one before the server is asked again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = api({ [PREPARE]: [throttled(7), reserved()], [DEPOSITS]: notFound });
    const view = mountHook();
    const pressed = pressNow(view);
    await after(3_000);
    act(() => storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() + 120_000 })); // the other tab signs now
    await after(4_500);
    await act(() => pressed);
    expect(view.result.current.error).toBe('An earlier payment is still being confirmed. Check it first; it will not be paid twice.');
    expect(count(fetchMock, PREPARE)).toBe(1);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: OLD });
  });

  it('the asking after the wallet signed is never waited on: put off there, the payment is not sent and the page says so at once', async () => {
    const fetchMock = api({ [PREPARE]: [reserved(), throttled(7)] });
    const view = mountHook();
    await press(view); // ends at once: a press that waited would outlast this test
    expect(view.result.current.error).toBe(`NovaGift could not confirm this payment with its server just now, so ${NOT_SENT}. Press again to pay.`);
    expect(count(fetchMock, PREPARE)).toBe(2);
    nothingLeftTheWallet();
  });

  it('Check again waits it out once under "checking", says so and that the wallet is not asked, then says what the look found', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = api({ [PREPARE]: refusal(502, 'horizon_unavailable'), [RECONCILE]: [throttled(6), lookedAt()] });
    const view = mountHook();
    await press(view);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    const checked = begin(() => view.result.current.checkEarlierPayment());
    await after(5_000);
    expect(view.result.current.stage).toBe('checking');
    expect(view.result.current.notice?.text).toBe(LOOKING_AGAIN('project', 6));
    expect(count(fetchMock, RECONCILE)).toBe(1);
    await after(1_500);
    await act(() => checked);
    expect(view.result.current.notice?.text).toBe('No earlier payment for this project was found on Stellar. You can pay now.');
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
    expect(count(fetchMock, RECONCILE)).toBe(2);
    expect(count(fetchMock, PREPARE), 'Check again prepares nothing').toBe(1);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it('Check again put off a second time does not wait again: it could not check, and Check again stays', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = api({ [PREPARE]: refusal(502, 'horizon_unavailable'), [RECONCILE]: throttled(4) });
    const view = mountHook();
    await press(view);
    const checked = begin(() => view.result.current.checkEarlierPayment());
    await after(4_500);
    await act(() => checked);
    expect(view.result.current.error).toBe(CANNOT_CHECK_EARLIER);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(view.result.current.notice).toBeNull();
    expect(count(fetchMock, RECONCILE)).toBe(2);
  });

  it('Check again asked to wait longer than 20 seconds does not wait: it could not check, and Check again stays', async () => {
    const fetchMock = api({ [PREPARE]: refusal(502, 'horizon_unavailable'), [RECONCILE]: throttled(25) });
    const view = mountHook();
    await press(view);
    await act(() => view.result.current.checkEarlierPayment()); // ends at once
    expect(view.result.current.error).toBe(CANNOT_CHECK_EARLIER);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(count(fetchMock, RECONCILE)).toBe(1);
  });

  it('Check again for a held payment past its limit waits out the pace too, then lets the look settle it (review B5)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() - 300_000, amountAtomic: '60000000', unresolved: true });
    const fetchMock = api({
      [DEPOSITS]: notFound,
      [SCAN]: { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } },
      [RECONCILE]: [throttled(4), lookedAt()],
    });
    const view = mountHook();
    const checked = begin(() => view.result.current.checkAgain());
    await after(3_000);
    expect(view.result.current.notice?.text, 'a payment is held: it may arrive meanwhile').toBe('NovaGift looked for payments for this project a moment ago and is looking once more. This takes about 4 seconds, and your wallet is not asked meanwhile.');
    expect(readPendingDeposit('proj_1'), 'nothing is dropped while it waits').toMatchObject({ hash: OLD });
    await after(1_500);
    await act(() => checked);
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(view.result.current.notice?.text).toMatch(/the payment that was held here was never made/);
    expect(count(fetchMock, RECONCILE)).toBe(2);
  });
});

// Review B9. A reservation whose time limit passed more than ten minutes ago and that the server still has not
// settled is not "a few seconds" away: the page says plainly that NovaGift could not confirm on Stellar that the
// earlier payment was never made, and what to do. The wording decides nothing (the server alone releases a
// payment); Check again stays on offer. One test per place: the pay button and Check again, each meeting another
// window's reservation and this window's own.
describe('a reservation long past its time limit and still not settled is said plainly (review B9)', () => {
  const NOT_SETTLED = (subject: 'project' | 'gift') =>
    `NovaGift could not confirm on Stellar that the earlier payment for this ${subject} was never made, more than ten minutes after its time limit. Until that is settled, nothing more can be prepared for this ${subject} from this wallet. ${
      subject === 'gift'
        ? "If you did pay, open this gift under Studio projects and paste that payment's transaction hash there to verify it."
        : "If you did pay, paste that payment's transaction hash above to verify it."
    } If you did not, contact NovaGift support. Check again looks on Stellar once more.`;
  const MINUTE = 60_000;
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const held = (validUntil: string) => ({ route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil });
  const lookedAt = (attempt: Record<string, unknown> | null, over: Record<string, unknown> = {}) => ({ body: { funding: makeFunding(), recorded: 0, attempt, otherProjectId: null, ...over } });
  const recheck = (view: { result: { current: ReturnType<typeof useEventDeposit> } }) => act(() => view.result.current.checkEarlierPayment());
  const stuck = (view: { result: { current: ReturnType<typeof useEventDeposit> } }, subject: 'project' | 'gift' = 'project') => {
    expect(view.result.current.error).toBe(NOT_SETTLED(subject));
    expect(view.result.current.earlierPaymentUnknown, 'Check again stays on offer').toBe(true);
    expect(mocks.wallet.signXdr, 'no wallet is asked').not.toHaveBeenCalled();
    nothingLeftTheWallet();
  };

  it("the pay button meets another window's reservation, 11 minutes past its limit", async () => {
    const fetchMock = api({ [PREPARE]: refusal(409, 'funding_in_progress', { attempt: held(ago(11 * MINUTE)) }) });
    const view = mountHook();
    await press(view);
    stuck(view);
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE]);
  });

  it("the pay button meets this window's own reservation, 11 minutes past its limit", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = api({ [PREPARE]: [reserved(), refusal(409, 'payment_expired')] });
    mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');
    const view = mountHook();
    await press(view); // prepared for this window, and declined in the wallet
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 13 * MINUTE); // its two minutes, and eleven more
    await press(view);
    expect(view.result.current.error).toBe(NOT_SETTLED('project'));
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(mocks.wallet.signXdr, 'the wallet was not asked again').toHaveBeenCalledTimes(1);
    nothingLeftTheWallet();
    expect(count(fetchMock, PREPARE)).toBe(2);
  });

  it("Check again meets another window's reservation, 11 minutes past its limit: it says so and stays", async () => {
    const fetchMock = api({ [PREPARE]: refusal(502, 'horizon_unavailable'), [RECONCILE]: lookedAt({ ...held(ago(11 * MINUTE)), mine: false, pastLimit: true }) });
    const view = mountHook();
    await press(view);
    await recheck(view);
    stuck(view);
    expect(count(fetchMock, PREPARE), 'Check again prepares nothing').toBe(1);
  });

  it("Check again meets this window's own reservation, 11 minutes past its limit: it says so and stays", async () => {
    api({ [PREPARE]: refusal(502, 'horizon_unavailable'), [RECONCILE]: lookedAt({ ...held(ago(11 * MINUTE)), mine: true, pastLimit: true }) });
    const view = mountHook();
    await press(view);
    await recheck(view);
    stuck(view);
  });

  it('for a gift the sentence names the gift and where its hash can be verified', async () => {
    api({ [PREPARE]: refusal(409, 'funding_in_progress', { attempt: held(ago(11 * MINUTE)) }) });
    const view = mountHook('gift');
    await press(view);
    stuck(view, 'gift');
  });

  it('ten minutes or less past the limit reads as before: a payment in progress, or one being confirmed, and nothing else changes', async () => {
    api({
      [PREPARE]: [refusal(409, 'funding_in_progress', { attempt: held(ago(9 * MINUTE)) }), refusal(409, 'payment_expired')],
      [RECONCILE]: [lookedAt({ ...held(ago(9 * MINUTE)), mine: false, pastLimit: true }), lookedAt({ ...held(ago(9 * MINUTE)), mine: true, pastLimit: true })],
    });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toMatch(/^A payment for this project is already in progress, so your wallet was not asked\./);
    expect(view.result.current.earlierPaymentUnknown, 'Check again is offered for a payment in progress').toBe(true);
    await press(view);
    expect(view.result.current.error).toBe(
      'The payment NovaGift prepared for this project has passed its time limit, and NovaGift is checking on Stellar whether it arrived, so your wallet was not asked. Press again in a few seconds.',
    );
    await recheck(view);
    expect(view.result.current.error, "another window's, past its limit by the server's word").toMatch(/^A payment for this project was prepared in another window, on another device or before this page was loaded, and its time limit has passed\./);
    await recheck(view);
    expect(view.result.current.error).toBe("The earlier payment's time limit has passed, and NovaGift is checking on Stellar whether it was made. This takes a few seconds: press Check again in a moment.");
  });

  it("the server's own time, when the answer states it, is what the limit is compared with: this device's clock is not asked", async () => {
    const limit = ago(11 * MINUTE); // eleven minutes ago by this device, whose clock runs ten minutes fast
    const serverSays = (minutesPast: number) => new Date(Date.parse(limit) + minutesPast * MINUTE).toISOString();
    api({
      [PREPARE]: [
        refusal(409, 'funding_in_progress', { attempt: held(limit), serverTime: serverSays(1) }),
        refusal(409, 'funding_in_progress', { attempt: held(ago(1 * MINUTE)), serverTime: new Date(Date.now() + 10 * MINUTE).toISOString() }),
        refusal(409, 'payment_expired', { attempt: { validUntil: limit }, serverTime: serverSays(10.5) }),
      ],
      [RECONCILE]: [lookedAt({ ...held(limit), mine: false, pastLimit: true }, { serverTime: serverSays(1) }), lookedAt({ ...held(ago(1 * MINUTE)), mine: true, pastLimit: true }, { serverTime: new Date(Date.now() + 10 * MINUTE).toISOString() })],
    });
    const view = mountHook();
    await press(view); // one minute past, by the server
    expect(view.result.current.error).toMatch(/^A payment for this project was prepared in another window, on another device or before this page was loaded, and its time limit has passed\./);
    await press(view); // eleven minutes past, by the server
    expect(view.result.current.error).toBe(NOT_SETTLED('project'));
    await press(view); // this window's own, whose limit the refusal states: ten and a half minutes past, by the server
    expect(view.result.current.error).toBe(NOT_SETTLED('project'));
    await recheck(view); // one minute past, by the server
    expect(view.result.current.error).toMatch(/^A payment for this project was prepared in another window, on another device or before this page was loaded, and its time limit has passed\./);
    await recheck(view); // eleven minutes past, by the server
    expect(view.result.current.error).toBe(NOT_SETTLED('project'));
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it('the wording releases nothing: once the server prepares a payment, the next press pays once, whatever was said before', async () => {
    const fetchMock = api({ [PREPARE]: [refusal(409, 'funding_in_progress', { attempt: held(ago(30 * MINUTE)) }), reserved()] });
    const view = mountHook();
    await press(view);
    stuck(view);
    await press(view);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
    expect(new Set(windowKeys(fetchMock)).size).toBe(1);
  });
});

// Follow-up F1. Another window's payment for this project is in progress: inside its time limit the server may answer
// so from its own records, without a look on Stellar, also when that payment has already arrived. So the refusal
// offers Check again, which asks the server to look (reconcile) and finds a payment that has landed; and the sentence
// no longer says "shortly after that": the server answers "in progress" until five seconds after the time it names
// and then needs a ledger closed after that.
describe("another window's payment is in progress: the pay button's refusal offers Check again (follow-up F1)", () => {
  const until = new Date(Date.now() + 100_000).toISOString();
  const held = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until };
  const inProgress = () => refusal(409, 'funding_in_progress', { attempt: held });
  const IN_PROGRESS = (subject: string) =>
    `A payment for this ${subject} is already in progress, so your wallet was not asked. It was prepared in another window, on another device or before this page was loaded, and can be completed until ${withStop(clock(until))} If it is not completed, press again about ten seconds after that, or press Check again now.`;
  const lookedAt = (funding: Funding, over: Record<string, unknown> = {}) => ({ body: { funding, recorded: 0, attempt: null, otherProjectId: null, ...over } });
  const recheck = (view: { result: { current: ReturnType<typeof useEventDeposit> } }) => act(() => view.result.current.checkEarlierPayment());

  it.each(['project', 'gift'] as const)('for a %s the refusal says so, with the time and both ways on, and offers Check again', async (subject) => {
    const fetchMock = api({ [PREPARE]: inProgress() });
    const view = mountHook(subject);
    await press(view);
    expect(view.result.current.error).toBe(IN_PROGRESS(subject));
    expect(view.result.current.earlierPaymentUnknown, 'Check again is offered').toBe(true);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE]);
  });

  it('Check again after it finds the payment that has landed, records it and says so; the wallet is never asked and nothing is prepared', async () => {
    const landed = 'f'.repeat(64);
    const fetchMock = api({ [PREPARE]: inProgress(), [RECONCILE]: lookedAt(paidWith(landed), { recorded: 1 }) });
    const view = mountHook();
    await press(view);
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('Found and recorded a payment for this event.');
    expect(view.result.current.error).toBeNull();
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(view.result.current.earlierPaymentUnknown, 'there is nothing more to check').toBe(false);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, RECONCILE]);
  });

  it('Check again after it, when nothing has landed: the payment is still in progress until that time, and Check again stays', async () => {
    const fetchMock = api({ [PREPARE]: inProgress(), [RECONCILE]: lookedAt(makeFunding(), { attempt: { ...held, mine: false, pastLimit: false } }) });
    const view = mountHook();
    await press(view);
    for (const look of [1, 2]) {
      await recheck(view);
      expect(view.result.current.error, `look ${look}`).toBe(IN_PROGRESS('project'));
      expect(view.result.current.notice).toBeNull();
      expect(view.result.current.earlierPaymentUnknown, 'Check again stays').toBe(true);
    }
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(count(fetchMock, PREPARE), 'Check again prepares nothing').toBe(1);
    expect(count(fetchMock, RECONCILE)).toBe(2);
  });

  it('a payment of this wallet for another project is no reason to look at this one: no Check again there, and the sentence is unchanged', async () => {
    api({ [PREPARE]: refusal(409, 'funding_in_progress', { otherProjectId: 'proj_2' }) });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBe('A payment from this wallet for another project is already in progress, so your wallet was not asked. Finish that payment first, or press again in a few minutes.');
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
  });
});

// Review S1. The window's key is kept for the tab, one per project and paying wallet, so that the organizer who
// declined the wallet and then reloaded, or came back to the panel, asks with the key their own reservation was made
// under: the server hands the identical transaction back and the wallet is asked again at once. The key is safe to
// keep: whoever holds it can only ever sign that one transaction, which lands at most once.
describe("the window's key is kept for the tab: a reload or a remount meets its own reservation (review S1)", () => {
  const NAME = (project: string, wallet: string) => `novagift.reservationKey.${project}.${wallet}`;
  const kept = () => Object.fromEntries(Object.entries({ ...sessionStorage }).filter(([name]) => name.startsWith('novagift.reservationKey.')));
  const lookKeys = (fetchMock: ReturnType<typeof mockApi>) =>
    fetchMock.mock.calls
      .filter(([input, init]) => init?.method === 'POST' && String(input).endsWith('/deposits/reconcile'))
      .map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
  /** The server as it is: the one reservation's transaction goes to the key that prepared it, and to no other. */
  function strictServer(routes: Routes = {}) {
    const answer = reserved();
    let holder: string | null = null;
    const fetchMock = api({ [PREPARE]: answer, ...routes });
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === 'POST' && String(input).endsWith('/deposits/prepare')) {
        const asking = (init.headers as Record<string, string>)['Idempotency-Key'];
        if (holder !== null && holder !== asking) {
          return new Response(JSON.stringify({ error: 'funding_in_progress', message: 'server words', attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: answer.body.attempt.validUntil } }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        holder = asking;
      }
      return real(input, init);
    });
    return { fetchMock, hash: answer.body.attempt.txHash };
  }
  const declineOnce = () => mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');

  it('(a) declined, then the panel is mounted again: one press gets the same transaction back and the wallet is asked again at once', async () => {
    const { fetchMock, hash } = strictServer();
    declineOnce();
    const first = mountHook();
    await press(first);
    expect(first.result.current.notice?.text).toBe('You declined the payment in your wallet, so nothing was sent.');
    first.unmount();
    const second = mountHook();
    await press(second);
    expect(second.result.current.error, 'not told that a payment is in progress').toBeNull();
    expect(mocks.wallet.signXdr, 'asked again, for the same transaction').toHaveBeenCalledTimes(2);
    expect(mocks.wallet.signXdr.mock.calls[1][0]).toBe(mocks.wallet.signXdr.mock.calls[0][0]);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(second.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(new Set(windowKeys(fetchMock)).size, 'one key before and after the remount').toBe(1);
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('(a) declined, then the page is loaded again (a fresh hook that holds nothing and reads the key the tab kept): the same', async () => {
    const { fetchMock } = strictServer();
    declineOnce();
    const before = mountHook();
    await press(before);
    const keptKey = sessionStorage.getItem(NAME('proj_1', OWNER));
    expect(keptKey, 'the tab kept the key through the declined request').toMatch(KEY_SHAPE);
    before.unmount();
    // What a reload leaves: the tab's storage. Nothing of the first page's memory reaches the new one.
    const after = mountHook('gift'); // and on the other surface, too: the gift page instead of the Studio panel
    expect(mocks.wallet.signXdr, 'a page that was only loaded asks no wallet').toHaveBeenCalledTimes(1);
    expect(count(fetchMock, PREPARE), 'and prepares nothing by itself').toBe(1);
    await press(after);
    expect(windowKeys(fetchMock)).toEqual([keptKey, keptKey, keptKey]);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(2);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(after.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });

  it('(b) a project owned by another wallet has a key of its own, under its own name: the first wallet\'s is never read for it', async () => {
    const fetchMock = api({ [PREPARE]: refusal(409, 'history_incomplete'), ['GET /accounts/' + stranger.publicKey()]: { body: {} } });
    await press(mountHook());
    mocks.wallet.publicKey = stranger.publicKey();
    const theirs = renderHook(() => useEventDeposit('proj_1', makeFunding(), stranger.publicKey(), vi.fn()), { wrapper });
    await act(() => theirs.result.current.payWithWallet());
    const keys = windowKeys(fetchMock);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
    // Under its own name; and what the tab kept for the first wallet went when the other wallet needed a key (review S3).
    expect(kept()).toEqual({ [NAME('proj_1', stranger.publicKey())]: keys[1] });
  });

  it("(b) a wallet that is not the project's owner neither reads the owner's kept key nor leaves one", async () => {
    sessionStorage.setItem(NAME('proj_1', OWNER), 'the-owners-kept-key');
    const fetchMock = api({ [PREPARE]: refusal(502, 'horizon_unavailable'), [RECONCILE]: refusal(403, 'forbidden') });
    mocks.wallet.publicKey = stranger.publicKey(); // connected as someone else, looking at the owner's project
    const view = mountHook();
    await act(() => view.result.current.checkEarlierPayment());
    const [asked] = lookKeys(fetchMock);
    expect(asked).toMatch(KEY_SHAPE);
    expect(asked).not.toBe('the-owners-kept-key');
    expect(kept(), 'nothing was added or changed').toEqual({ [NAME('proj_1', OWNER)]: 'the-owners-kept-key' });
  });

  it('(c) another project of the same wallet has a key of its own', async () => {
    const other = 'POST /api/qr/projects/proj_2/deposits/prepare';
    const fetchMock = api({ [PREPARE]: refusal(409, 'history_incomplete'), [other]: refusal(409, 'history_incomplete'), ['GET /api/qr/projects/proj_2/funding']: { body: { funding: makeFunding() } } });
    await press(mountHook());
    const second = renderHook(() => useEventDeposit('proj_2', makeFunding(), OWNER, vi.fn()), { wrapper });
    await act(() => second.result.current.payWithWallet());
    const sent = fetchMock.mock.calls.filter(([input, init]) => init?.method === 'POST' && String(input).endsWith('/deposits/prepare')).map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
    expect(sent).toHaveLength(2);
    expect(sent[0]).not.toBe(sent[1]);
    expect(kept()).toEqual({ [NAME('proj_1', OWNER)]: sent[0], [NAME('proj_2', OWNER)]: sent[1] });
  });

  it('(d) once its reservation is settled the key is gone: recorded by the payment itself, and the next payment for the project has a new one', async () => {
    const part = makeFunding({ funded: 2 }); // after the first payment 4 XLM is still due
    const fetchMock = api({
      [PREPARE]: reserved(),
      [FUNDING]: [{ body: { funding: makeFunding() } }, { body: { funding: part } }],
      [DEPOSITS]: (body) => ({ body: { deposit: paidWith((body as { txHash: string }).txHash).deposits[0], funding: part, alreadyRecorded: false } }),
    });
    const view = mountHook();
    await press(view); // paid and recorded: the reservation is settled, though more is due
    expect([mocks.wallet.signXdr.mock.calls.length, mocks.submitTransaction.mock.calls.length]).toEqual([1, 1]);
    expect(kept(), 'gone with its reservation').toEqual({});
    const [first] = windowKeys(fetchMock);
    await press(view); // this page still shows 6 XLM due; the read of what is due says 4, and stops the press
    expect(view.result.current.error).toBe('The amount due is now 4 XLM, not the amount this page showed, so your wallet was not asked. Check the amount and press again.');
    expect([mocks.wallet.signXdr.mock.calls.length, mocks.submitTransaction.mock.calls.length], 'nothing was signed or sent a second time').toEqual([1, 1]);
    expect(count(fetchMock, PREPARE), 'and nothing was prepared by it').toBe(2);
    // The page with the amount now due: its reservation is made under a new key.
    const later = api({ [PREPARE]: refusal(409, 'history_incomplete'), [FUNDING]: { body: { funding: part } } });
    const again = mountHook('project', part);
    await press(again);
    expect(windowKeys(later)).toHaveLength(1);
    expect(windowKeys(later)[0]).toMatch(KEY_SHAPE);
    expect(windowKeys(later)[0], 'a new key for the next reservation').not.toBe(first);
    expect(sessionStorage.getItem(NAME('proj_1', OWNER))).toBe(windowKeys(later)[0]);
  });

  it('(d) when the server says nothing is due any more (an earlier payment was found, or it is funded), the key is gone', async () => {
    api({ [PREPARE]: [refusal(409, 'history_incomplete'), refusal(409, 'nothing_due', { funding: makeFunding({ funded: 6 }), recorded: 1 })] });
    const view = mountHook();
    await press(view);
    expect(Object.keys(kept())).toEqual([NAME('proj_1', OWNER)]);
    await press(view);
    expect(kept()).toEqual({});
  });

  it.each(['getItem', 'setItem'] as const)('(e) sessionStorage throws on %s: a key held in the page, as before; one key through a declined wallet, a retry and the second asking, and one payment', async (which) => {
    const real = Storage.prototype[which];
    const refusing = vi.spyOn(Storage.prototype, which).mockImplementation(function (this: Storage, ...args: unknown[]) {
      if (this === sessionStorage) throw new DOMException('The operation is insecure.', 'SecurityError');
      return (real as (...given: unknown[]) => unknown).apply(this, args) as never;
    });
    try {
      const fetchMock = api({ [PREPARE]: reserved() });
      declineOnce();
      const view = mountHook();
      await press(view);
      await press(view);
      expect(view.result.current.error).toBeNull();
      expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
      const keys = windowKeys(fetchMock);
      expect(keys).toHaveLength(3);
      expect(new Set(keys).size).toBe(1);
      expect(keys[0]).toMatch(KEY_SHAPE);
      expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
      const remounted = mountHook(); // as before the key was kept: a new page has a new key
      const later = api({ [PREPARE]: refusal(409, 'history_incomplete') });
      await press(remounted);
      expect(windowKeys(later)[0]).toMatch(KEY_SHAPE);
      expect(windowKeys(later)[0]).not.toBe(keys[0]);
    } finally {
      refusing.mockRestore();
    }
    expect(kept()).toEqual({});
  });

  it('(f) a stored value that is not a well-formed key is discarded and replaced before anything is asked', async () => {
    sessionStorage.setItem(NAME('proj_1', OWNER), 'not a key: "quoted", with spaces');
    const fetchMock = api({ [PREPARE]: refusal(409, 'history_incomplete') });
    await press(mountHook());
    const [key] = windowKeys(fetchMock);
    expect(key).toMatch(KEY_SHAPE);
    expect(sessionStorage.getItem(NAME('proj_1', OWNER))).toBe(key);
  });

  it('(g) a reload never opens a wallet by itself: with a payment held from before and the kept key, the page asks nothing until a press, and Check again settles the held payment with that key', async () => {
    const HELD = 'd'.repeat(64);
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() - 60_000, amountAtomic: '60000000' });
    sessionStorage.setItem(NAME('proj_1', OWNER), 'kept-before-the-reload');
    const fetchMock = api({
      [PREPARE]: reserved(),
      [DEPOSITS]: notFound,
      [SCAN]: { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } },
      [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: null } },
    });
    const view = mountHook();
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(count(fetchMock, PREPARE), 'nothing is prepared by a page that was only loaded').toBe(0);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    await act(() => view.result.current.checkAgain());
    expect(lookKeys(fetchMock), 'the look is asked with the key the tab kept').toEqual(['kept-before-the-reload']);
    expect(readPendingDeposit('proj_1'), 'never sent, and no longer reserved: no longer held').toBeNull();
    expect(view.result.current.notice?.text).toMatch(/the payment that was held here was never made/);
    expect(mocks.wallet.signXdr, 'and still no wallet was asked').not.toHaveBeenCalled();
    expect(count(fetchMock, PREPARE)).toBe(0);
  });
});

// Review N1. After the wallet approved, the payment depends on one more answer of the server, which needs a valid
// sign-in; sign-ins last fifteen minutes. When that asking fails because the sign-in ended, the page says so and what
// to do, instead of "could not confirm".
describe('the sign-in ended between the approval and the asking of the server (review N1)', () => {
  const SIGN_IN_ENDED = `Your sign-in ended before this payment could be confirmed with NovaGift, so ${NOT_SENT}. Sign in again and press once more: your wallet will be asked again.`;
  const NOT_CONFIRMED = `NovaGift could not confirm this payment with its server just now, so ${NOT_SENT}. Press again to pay.`;

  it('says that the sign-in ended, that nothing was sent, and that signing in and pressing again asks the wallet again', async () => {
    const fetchMock = api({ [PREPARE]: [reserved(), { status: 401, body: { error: 'unauthorized', message: 'Unauthorized' } }] });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBe(SIGN_IN_ENDED);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(count(fetchMock, PREPARE)).toBe(2);
    nothingLeftTheWallet();
  });

  it('for a gift the same sentence', async () => {
    api({ [PREPARE]: [reserved(), { status: 401, body: { error: 'unauthorized' } }] });
    const view = mountHook('gift');
    await press(view);
    expect(view.result.current.error).toBe(SIGN_IN_ENDED);
  });

  it.each([
    ['the server fails (500)', { status: 500, body: { error: 'internal_server_error' } }],
    ['the project is not this wallet\'s (403)', { status: 403, body: { error: 'forbidden' } }],
  ])('any other failure of that asking keeps the general sentence: %s', async (_what, answer) => {
    api({ [PREPARE]: [reserved(), answer] });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBe(NOT_CONFIRMED);
    nothingLeftTheWallet();
  });
});

// Review N5. Between a reservation's time limit and the ledger's proof that it is over, the server still answers "in
// progress", and the page named a time that had already passed ("can be completed until HH:MM:SS"). When the server's
// own time in the answer is later than the limit, the page says that the limit has passed and what happens now.
describe("another window's payment is past its time limit and not yet proven over: no time already past is named (review N5)", () => {
  const SECOND = 1_000;
  const limit = () => new Date(Date.now() - 4 * SECOND).toISOString();
  const held = (validUntil: string) => ({ route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil });
  const later = (validUntil: string, ms: number) => new Date(Date.parse(validUntil) + ms).toISOString();
  const PAST = (subject: string, outcome = 'your wallet was not asked', check = ', or press Check again now') =>
    `A payment for this ${subject} was prepared in another window, on another device or before this page was loaded, and its time limit has passed. NovaGift is confirming with Stellar that it can no longer be completed, so ${outcome}. Press again in about ten seconds${check}.`;
  const recheck = (view: { result: { current: ReturnType<typeof useEventDeposit> } }) => act(() => view.result.current.checkEarlierPayment());

  it.each(['project', 'gift'] as const)("the pay button, for a %s: the server's time is past the limit, so the page says the limit has passed, and offers Check again", async (subject) => {
    const until = limit();
    api({ [PREPARE]: refusal(409, 'funding_in_progress', { attempt: held(until), serverTime: later(until, 3 * SECOND) }) });
    const view = mountHook(subject);
    await press(view);
    expect(view.result.current.error).toBe(PAST(subject));
    expect(view.result.current.error).not.toMatch(/can be completed until/);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
  });

  it("while the server's time is not past the limit the sentence names the time, whatever this device's clock says", async () => {
    const until = limit(); // already past by this device's clock, which runs ahead
    api({ [PREPARE]: [refusal(409, 'funding_in_progress', { attempt: held(until), serverTime: later(until, -20 * SECOND) }), refusal(409, 'funding_in_progress', { attempt: held(until), serverTime: until })] });
    const view = mountHook();
    for (const pressNumber of [1, 2]) {
      await press(view);
      expect(view.result.current.error, `press ${pressNumber}`).toBe(
        `A payment for this project is already in progress, so your wallet was not asked. It was prepared in another window, on another device or before this page was loaded, and can be completed until ${withStop(clock(until))} If it is not completed, press again about ten seconds after that, or press Check again now.`,
      );
    }
  });

  it('an answer that states no server time reads as before: the time is named', async () => {
    const until = limit();
    api({ [PREPARE]: refusal(409, 'funding_in_progress', { attempt: held(until) }) });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toMatch(/^A payment for this project is already in progress, so your wallet was not asked\..* can be completed until /);
  });

  it('after the wallet signed, the same refusal says that the approved payment was not sent, and does not ask for a Check again now', async () => {
    const until = limit();
    api({ [PREPARE]: [reserved(), refusal(409, 'funding_in_progress', { attempt: held(until), serverTime: later(until, 2 * SECOND) })] });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBe(PAST('project', NOT_SENT, ''));
    nothingLeftTheWallet();
  });

  it("Check again: past its limit by the server's own word (pastLimit) or by its time, the same sentence, and Check again stays", async () => {
    const until = limit();
    const ahead = new Date(Date.now() + 60 * SECOND).toISOString();
    const looked = (attempt: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ body: { funding: makeFunding(), recorded: 0, attempt, otherProjectId: null, ...over } });
    api({
      [PREPARE]: refusal(502, 'horizon_unavailable'),
      [RECONCILE]: [
        looked({ ...held(until), mine: false, pastLimit: true }, { serverTime: later(until, 3 * SECOND) }),
        looked({ ...held(until), mine: false, pastLimit: false }, { serverTime: later(until, 3 * SECOND) }),
        looked({ ...held(ahead), mine: false, pastLimit: false }, { serverTime: later(ahead, -30 * SECOND) }),
      ],
    });
    const view = mountHook();
    await press(view);
    for (const look of [1, 2]) {
      await recheck(view);
      expect(view.result.current.error, `look ${look}`).toBe(PAST('project'));
      expect(view.result.current.earlierPaymentUnknown).toBe(true);
    }
    await recheck(view); // a reservation still inside its limit: the time is named
    expect(view.result.current.error).toMatch(/^A payment for this project is already in progress, so your wallet was not asked\..* can be completed until /);
  });
});

// Review N2. The server hands its stored transaction out until the limit, also with seconds left (after a declined
// wallet, say), and a wallet request takes a person some seconds: the approval would come too late and be thrown away.
// Before the wallet is asked, and only then, the page compares the limit with the server's time in the same answer.
describe('a prepared payment too close to its time limit is not shown to the wallet (review N2)', () => {
  const TOO_CLOSE = (subject: string, until: string) =>
    `The payment NovaGift prepared for this ${subject} is too close to its time limit (${clock(until)}) to be approved in time, so your wallet was not asked. Press again about ten seconds after that time: a new payment is prepared then.`;
  /** The reserved payment as the server answers it with `left` milliseconds to its limit by its own clock. */
  const withLeft = (left: number, xdr = unsignedXdr()) => {
    const answer = reserved(xdr);
    return reserved(xdr, { serverTime: new Date(Date.parse(answer.body.attempt.validUntil) - left).toISOString() });
  };

  it.each(['project', 'gift'] as const)('for a %s with 20 seconds left: the wallet is not asked, and the page says why and when to press again', async (subject) => {
    const answer = withLeft(20_000);
    const fetchMock = api({ [PREPARE]: answer });
    const view = mountHook(subject);
    await press(view);
    expect(view.result.current.error).toBe(TOO_CLOSE(subject, answer.body.attempt.validUntil));
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(count(fetchMock, PREPARE), 'asked once: there is no second asking without a signature').toBe(1);
    expect(view.result.current.stage).toBe('idle');
  });

  // Measured when the wallet is about to be asked (review S4): the milliseconds this test itself takes count too, so
  // "exactly 30,000 at the server's answer" depends on them and is no longer a row here.
  it.each([[29_999, false], [31_000, true], [119_000, true]])('with %s ms left at the server\'s answer the wallet is asked: %s', async (left, asked) => {
    api({ [PREPARE]: withLeft(left) });
    const view = mountHook();
    await press(view);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(asked ? 1 : 0);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(asked ? 1 : 0);
  });

  it.each([['states no server time (an older server)', {}], ['states one that cannot be read', { serverTime: 'now' }]])('an answer that %s is handled as before: the wallet is asked, however little time is left', async (_what, over) => {
    const xdr = unsignedXdr({ timeout: 8 }); // eight seconds to its limit
    api({ [PREPARE]: reserved(xdr, over) });
    const view = mountHook();
    await press(view);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
  });

  it('never before submitting a payment that is already signed: the asking after the wallet may say 5 seconds are left, and the payment is still sent', async () => {
    const xdr = unsignedXdr();
    api({ [PREPARE]: [withLeft(100_000, xdr), withLeft(5_000, xdr)] });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBeNull();
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });

  it('Pay again: a new payment too close to its limit sets nothing aside and asks no wallet', async () => {
    storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() - 300_000, amountAtomic: '60000000', unresolved: true });
    const answer = withLeft(10_000);
    api({ [PREPARE]: answer, [DEPOSITS]: notFound });
    const view = mountHook();
    await act(() => view.result.current.payAgain());
    expect(view.result.current.error).toBe(TOO_CLOSE('project', answer.body.attempt.validUntil));
    expect(readPendingDeposit('proj_1'), 'the first payment is still held, as unresolved').toMatchObject({ hash: OLD, unresolved: true });
    expect(readSupersededDeposits('proj_1')).toEqual([]);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });
});

// An event that has ended (the host's End) is no longer offered a payment: the server answers deposits/prepare, also
// for the asking after the wallet answered, with 409 not_eligible, reason 'event_ended', and no transaction.
// Recording is unchanged, and Check again (reconcile) still works after the end.
describe('an event that has ended is no longer offered a payment (409 not_eligible)', () => {
  const ended = () => refusal(409, 'not_eligible', { reason: 'event_ended' });
  const recheck = (view: { result: { current: ReturnType<typeof useEventDeposit> } }) => act(() => view.result.current.checkEarlierPayment());

  it.each([
    ['project', 'This event has ended, so no payment was prepared and your wallet was not asked. A payment you already made is still found by Check again.'],
    ['gift', 'This gift has ended, so no payment was prepared and your wallet was not asked. A payment you already made is still found by Check again.'],
  ] as const)('the pay button, for a %s: one sentence, no wallet, and Check again on offer', async (subject, sentence) => {
    const fetchMock = api({ [PREPARE]: ended() });
    const view = mountHook(subject);
    await press(view);
    expect(view.result.current.error).toBe(sentence);
    expect(view.result.current.earlierPaymentUnknown, 'Check again still works after the end, and the sentence names it').toBe(true);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE]);
  });

  it.each([
    ['project', `This event has ended, so ${NOT_SENT}.`],
    ['gift', `This gift has ended, so ${NOT_SENT}.`],
  ] as const)('after the wallet answered, for a %s: the signature is discarded, and the page says the approved payment was not sent', async (subject, sentence) => {
    const fetchMock = api({ [PREPARE]: [reserved(), ended()] });
    const view = mountHook(subject);
    await press(view);
    expect(view.result.current.error).toBe(sentence);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(count(fetchMock, PREPARE)).toBe(2);
    nothingLeftTheWallet();
  });

  it.each([['no reason', {}], ['a reason this page does not know', { reason: 'something_new' }]])('with %s it falls back to a general sentence, before and after the wallet, and offers no Check again', async (_what, extras) => {
    api({ [PREPARE]: [refusal(409, 'not_eligible', extras), reserved(), refusal(409, 'not_eligible', extras)] });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBe('This project cannot be funded now, so no payment was prepared and your wallet was not asked.');
    expect(view.result.current.earlierPaymentUnknown).toBe(false);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    await press(view);
    expect(view.result.current.error).toBe(`This project cannot be funded now, so ${NOT_SENT}.`);
    nothingLeftTheWallet();
  });

  it('for a gift the general sentence names the gift', async () => {
    api({ [PREPARE]: refusal(409, 'not_eligible') });
    const view = mountHook('gift');
    await press(view);
    expect(view.result.current.error).toBe('This gift cannot be funded now, so no payment was prepared and your wallet was not asked.');
  });

  it('Check again still works after the end: it finds a payment that was made, records it and says so, and asks no wallet', async () => {
    const fetchMock = api({ [PREPARE]: ended(), [RECONCILE]: { body: { funding: paidWith('f'.repeat(64)), recorded: 1, attempt: null, otherProjectId: null } } });
    const view = mountHook();
    await press(view);
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('Found and recorded a payment for this event.');
    expect(view.result.current.error).toBeNull();
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    expect(count(fetchMock, PREPARE), 'Check again prepares nothing').toBe(1);
  });

  it('Check again after the end, with nothing found, never says "You can pay now": nothing earlier was found, and the event has ended', async () => {
    api({ [PREPARE]: ended(), [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: null } } });
    const view = mountHook();
    await press(view);
    await recheck(view);
    expect(view.result.current.notice?.text).toBe('No earlier payment for this event was found on Stellar. This event has ended, so no new payment can be prepared for it.');
    expect(view.result.current.notice?.text).not.toMatch(/You can pay now/);
    await press(view);
    expect(view.result.current.error).toMatch(/^This event has ended, so no payment was prepared/);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it("Check again after the end, and this window's own payment can still arrive: said, and no button of an ended event is named", async () => {
    const until = new Date(Date.now() + 75_000).toISOString();
    api({ [PREPARE]: ended(), [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until, mine: true, pastLimit: false }, otherProjectId: null } } });
    const view = mountHook();
    await press(view);
    await recheck(view);
    expect(view.result.current.error).toBe(`The payment NovaGift prepared here for this project can still arrive until ${clock(until)}, so do not make another payment for it. Press Check again after that time.`);
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
  });
});

// A Standard project or a gift whose gifts were all sent takes no more funding, as Studio says beside its panel. After a
// refund the amount is due again, and the server refuses the payment the same way: 409 not_eligible, reason 'gifts_sent'.
describe('a project whose gifts were all sent is no longer offered a payment (409 not_eligible, gifts_sent)', () => {
  const sent = () => refusal(409, 'not_eligible', { reason: 'gifts_sent' });
  const recheck = (view: { result: { current: ReturnType<typeof useEventDeposit> } }) => act(() => view.result.current.checkEarlierPayment());

  it.each([
    ['project', 'Gifts were sent, so this project takes no more funding. No payment was prepared and your wallet was not asked. A payment you already made is still found by Check again.'],
    ['gift', 'This gift was sent, so it takes no more funding. No payment was prepared and your wallet was not asked. A payment you already made is still found by Check again.'],
  ] as const)('the pay button, for a %s: Studio\'s sentence, no wallet, and Check again on offer', async (subject, sentence) => {
    const fetchMock = api({ [PREPARE]: sent() });
    const view = mountHook(subject);
    await press(view);
    expect(view.result.current.error).toBe(sentence);
    expect(view.result.current.earlierPaymentUnknown, 'Check again still works, and the sentence names it').toBe(true);
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE]);
  });

  it.each([
    ['project', `Gifts were sent, so this project takes no more funding: ${NOT_SENT}.`],
    ['gift', `This gift was sent, so it takes no more funding: ${NOT_SENT}.`],
  ] as const)('after the wallet answered, for a %s: the signature is discarded, and the page says the approved payment was not sent', async (subject, sentence) => {
    const fetchMock = api({ [PREPARE]: [reserved(), sent()] });
    const view = mountHook(subject);
    await press(view);
    expect(view.result.current.error).toBe(sentence);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(count(fetchMock, PREPARE)).toBe(2);
    nothingLeftTheWallet();
  });

  it.each([
    ['project', 'No earlier payment for this project was found on Stellar. Gifts were sent, so this project takes no more funding.'],
    ['gift', 'No earlier payment for this gift was found on Stellar. This gift was sent, so it takes no more funding.'],
  ] as const)('Check again with nothing found, for a %s, never says "You can pay now"; it finds and records a payment that was made', async (subject, sentence) => {
    const found = { body: { funding: paidWith('f'.repeat(64)), recorded: 1, attempt: null, otherProjectId: null } };
    const fetchMock = api({ [PREPARE]: sent(), [RECONCILE]: [{ body: { funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: null } }, found] });
    const view = mountHook(subject);
    await press(view);
    await recheck(view);
    expect(view.result.current.notice?.text).toBe(sentence);
    await press(view);
    await recheck(view);
    expect(view.result.current.error).toBeNull();
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    expect(count(fetchMock, RECONCILE)).toBe(2);
  });
});

// Review D2. On the Studio project page a 401 ends the session, and the page is replaced by the connect panel: the
// funding panel and its sentence are gone. The sentence is left as a one-shot note for the project and wallet, and
// the next panel shows it once.
describe('the sign-in ended after the approval: the next panel says that the payment was not sent (review D2)', () => {
  const SIGNED_IN_AGAIN =
    'Your sign-in ended before the payment you approved could be confirmed with NovaGift, so it was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). You are signed in again: press once more and your wallet will be asked again.';
  const signedOut = { status: 401, body: { error: 'unauthorized' } };

  it('a panel mounted afterwards shows it once; the one after that shows nothing', async () => {
    api({ [PREPARE]: [reserved(), signedOut] });
    const first = mountHook();
    await press(first);
    expect(first.result.current.error).toMatch(/^Your sign-in ended before this payment could be confirmed/);
    first.unmount(); // the project page shows the connect panel instead
    const next = mountHook(); // signed in again: a fresh panel
    await waitFor(() => expect(next.result.current.error).toBe(SIGNED_IN_AGAIN));
    expect(mocks.wallet.signXdr, 'showing it asks no wallet').toHaveBeenCalledTimes(1);
    next.unmount();
    const later = mountHook();
    await act(() => new Promise((done) => setTimeout(done, 30)));
    expect(later.result.current.error).toBeNull();
  });

  it('a press on the panel that stayed (the gift page) uses the note up: no later panel repeats a sentence that is over', async () => {
    api({ [PREPARE]: [reserved(), signedOut, reserved(), reserved()] });
    const view = mountHook('gift');
    await press(view);
    expect(view.result.current.error).toMatch(/^Your sign-in ended/);
    await press(view); // signed in again, pressed once more: paid
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    view.unmount();
    const later = mountHook();
    await act(() => new Promise((done) => setTimeout(done, 30)));
    expect(later.result.current.error).toBeNull();
  });

  it('another wallet looking at the project is never shown it', async () => {
    api({ [PREPARE]: [reserved(), signedOut] });
    const first = mountHook();
    await press(first);
    first.unmount();
    mocks.wallet.publicKey = stranger.publicKey();
    const theirs = mountHook();
    await act(() => new Promise((done) => setTimeout(done, 30)));
    expect(theirs.result.current.error).toBeNull();
  });
});

// Second review of the browser half, the smaller points.
describe('second review: the time left is measured when the wallet is about to be asked (S4)', () => {
  it('an answer that states 40 seconds left and takes 25 seconds to arrive: the wallet is not asked', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const xdr = unsignedXdr();
    const plain = reserved(xdr);
    const answer = reserved(xdr, { serverTime: new Date(Date.parse(plain.body.attempt.validUntil) - 40_000).toISOString() });
    const fetchMock = api({ [PREPARE]: answer });
    const real = fetchMock.getMockImplementation()!;
    let slow = true;
    fetchMock.mockImplementation(async (input, init) => {
      const response = await real(input, init);
      if (slow && String(input).endsWith('/deposits/prepare')) {
        slow = false;
        await new Promise((done) => setTimeout(done, 25_000)); // a slow way back for the first answer
      }
      return response;
    });
    const view = mountHook();
    let pressed!: Promise<void>;
    act(() => {
      pressed = view.result.current.payWithWallet();
    });
    await act(() => vi.advanceTimersByTimeAsync(26_000));
    await act(() => pressed);
    expect(view.result.current.error).toBe(
      `The payment NovaGift prepared for this project is too close to its time limit (${clock(answer.body.attempt.validUntil)}) to be approved in time, so your wallet was not asked. Press again about ten seconds after that time: a new payment is prepared then.`,
    );
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
    nothingLeftTheWallet();
  });

  it('the same answer arriving at once is shown to the wallet', async () => {
    const xdr = unsignedXdr();
    const plain = reserved(xdr);
    api({ [PREPARE]: reserved(xdr, { serverTime: new Date(Date.parse(plain.body.attempt.validUntil) - 40_000).toISOString() }) });
    const view = mountHook();
    await press(view);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
  });
});

describe('second review: the kept key goes on every path where its reservation settles (S5)', () => {
  const NAME = 'novagift.reservationKey.proj_1.' + OWNER;
  const HELD = 'd'.repeat(64);
  const part = makeFunding({ funded: 2 }); // 4 XLM still due
  const partWith = (hash: string): Funding => ({ ...part, deposits: [{ ...part.deposits[0], txHash: hash, source: OWNER }] });
  const keep = () => sessionStorage.setItem(NAME, 'kept-for-this-reservation');

  it('recorded after a reload, with more still due: Check again records the held payment, and the key is gone', async () => {
    keep();
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() + 60_000, amountAtomic: '20000000' });
    api({ [DEPOSITS]: { body: { deposit: partWith(HELD).deposits[0], funding: partWith(HELD), alreadyRecorded: false } } });
    const view = mountHook();
    await act(() => view.result.current.checkAgain());
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(sessionStorage.getItem(NAME)).toBeNull();
  });

  it('Look for a missing payment records the held payment: the key is gone', async () => {
    keep();
    storePendingDeposit('proj_1', { hash: HELD, validUntil: Date.now() + 60_000, amountAtomic: '20000000' });
    api({ [DEPOSITS]: notFound, [SCAN]: { body: { recorded: 1, found: 1, refused: 0, complete: true, funding: partWith(HELD) } } });
    const view = mountHook();
    await act(() => view.result.current.lookForPayment());
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(sessionStorage.getItem(NAME)).toBeNull();
  });

  it('prepare answers funding_changed with a payment recorded and more still due: the key is gone', async () => {
    keep();
    api({ [PREPARE]: refusal(409, 'funding_changed', { funding: partWith(HELD), recorded: 1 }) });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toMatch(/^An earlier payment for this project was already on Stellar and is recorded now\. 4 XLM is still due/);
    expect(sessionStorage.getItem(NAME)).toBeNull();
  });

  it('Check again with no reservation left: the key is gone; with this window\'s reservation still standing it is kept', async () => {
    keep();
    const mine = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(Date.now() + 100_000).toISOString(), mine: true, pastLimit: false };
    api({ [RECONCILE]: [{ body: { funding: makeFunding(), recorded: 0, attempt: mine, otherProjectId: null } }, { body: { funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: null } }] });
    const view = mountHook();
    await act(() => view.result.current.checkEarlierPayment());
    expect(view.result.current.error).toMatch(/^The payment NovaGift prepared here for this project can still arrive until /);
    expect(sessionStorage.getItem(NAME), 'its reservation still stands: the next press must be handed it').toBe('kept-for-this-reservation');
    await act(() => view.result.current.checkEarlierPayment());
    expect(view.result.current.notice?.text).toBe('No earlier payment for this project was found on Stellar. You can pay now.');
    expect(sessionStorage.getItem(NAME)).toBeNull();
  });
});

describe("second review: Check again's wording (S6)", () => {
  it("this window's own reservation with less than 30 seconds left: Check again says that it can still arrive and is too close to its limit, not \"You can pay now\"", async () => {
    const until = new Date(Date.now() + 100_000).toISOString();
    const mine = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until, mine: true, pastLimit: false };
    const at = (left: number) => new Date(Date.parse(until) - left).toISOString();
    api({ [RECONCILE]: [{ body: { funding: makeFunding(), recorded: 0, attempt: mine, otherProjectId: null, serverTime: at(20_000) } }, { body: { funding: makeFunding(), recorded: 0, attempt: mine, otherProjectId: null, serverTime: at(45_000) } }] });
    const view = mountHook();
    await act(() => view.result.current.checkEarlierPayment());
    expect(view.result.current.error).toBe(
      `The payment NovaGift prepared here for this project can still arrive until ${clock(until)}, so do not make another payment for it. That time is too close for your wallet to be asked again. Press Check again about ten seconds after it.`,
    );
    expect(view.result.current.notice).toBeNull();
    expect(view.result.current.earlierPaymentUnknown).toBe(true);
    await act(() => view.result.current.checkEarlierPayment()); // with 45 seconds left the wallet can be asked for it again
    expect(view.result.current.error).toMatch(/As long as it is open, pressing Fund with wallet asks your wallet for this same payment again, not for a second one\.$/);
  });
});

// Second review of the browser half, the test gaps.
describe('second review: gaps in the tests of the kept key (T3 to T5)', () => {
  const NAME = 'novagift.reservationKey.proj_1.' + OWNER;
  const keptNow = () => Object.keys(sessionStorage).filter((name) => name.startsWith('novagift.reservation'));
  const full = makeFunding({ funded: 6 });

  it('T3: a panel that is only mounted makes no key: with empty storage nothing is kept until a press or Check again', async () => {
    const fetchMock = api({ [PREPARE]: refusal(409, 'history_incomplete') });
    const view = mountHook();
    await act(() => new Promise((done) => setTimeout(done, 60)));
    expect(keptNow()).toEqual([]);
    expect(count(fetchMock, PREPARE)).toBe(0);
    await press(view);
    expect(keptNow()).toEqual([NAME]);
  });

  it('T4: the read of what is due says nothing is due: the key is gone (dueNow)', async () => {
    sessionStorage.setItem(NAME, 'kept-for-this-reservation');
    api({ [FUNDING]: { body: { funding: full } } });
    const view = mountHook();
    await press(view);
    expect(view.result.current.notice?.text).toBe('This project is already funded in full, so your wallet was not asked.');
    expect(sessionStorage.getItem(NAME)).toBeNull();
  });

  it('T4: Check again finds a held payment neither recorded nor reserved any more: the key is gone (settledByLook)', async () => {
    sessionStorage.setItem(NAME, 'kept-for-this-reservation');
    storePendingDeposit('proj_1', { hash: 'd'.repeat(64), validUntil: Date.now() - 60_000, amountAtomic: '60000000' });
    api({
      [DEPOSITS]: notFound,
      [SCAN]: { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } },
      [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: null } },
    });
    const view = mountHook();
    await act(() => view.result.current.checkAgain());
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(sessionStorage.getItem(NAME)).toBeNull();
  });

  it("T4: a payment recorded by its hash that is not this window's, with nothing more due: the key is gone (the nothing-due half of accept)", async () => {
    sessionStorage.setItem(NAME, 'kept-for-this-reservation');
    const pasted = 'e'.repeat(64);
    api({ [DEPOSITS]: { body: { deposit: paidWith(pasted).deposits[0], funding: paidWith(pasted), alreadyRecorded: false } } });
    const view = mountHook();
    act(() => view.result.current.setHashInput(pasted));
    await act(() => view.result.current.verifyManualHash());
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(sessionStorage.getItem(NAME)).toBeNull();
  });

  it('T4: where storage cannot be used, the key held in the page goes with its reservation too: the next payment asks with a new one', async () => {
    const real = Storage.prototype.setItem;
    const refusing = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, ...args: unknown[]) {
      if (this === sessionStorage) throw new DOMException('The operation is insecure.', 'SecurityError');
      return (real as (...given: unknown[]) => unknown).apply(this, args) as never;
    });
    try {
      const part = makeFunding({ funded: 2 });
      const fetchMock = api({
        [PREPARE]: [reserved(), reserved(), refusal(409, 'history_incomplete')],
        [FUNDING]: [{ body: { funding: makeFunding() } }, { body: { funding: part } }],
        [DEPOSITS]: (body) => ({ body: { deposit: paidWith((body as { txHash: string }).txHash).deposits[0], funding: part, alreadyRecorded: false } }),
      });
      const view = renderHook(({ funding }: { funding: Funding }) => useEventDeposit('proj_1', funding, OWNER, vi.fn()), { wrapper, initialProps: { funding: makeFunding() } });
      await act(() => view.result.current.payWithWallet()); // paid and recorded, with 4 XLM still due
      view.rerender({ funding: part });
      await act(() => view.result.current.payWithWallet()); // the same mounted panel pays the rest: a new reservation
      const keys = windowKeys(fetchMock);
      expect(keys).toHaveLength(3);
      expect(keys[0]).toBe(keys[1]);
      expect(keys[2], 'a new key after the first reservation settled').not.toBe(keys[0]);
    } finally {
      refusing.mockRestore();
    }
  });

  // T5. A duplicated tab copies sessionStorage, so two pages hold one key. The server hands that key the same stored
  // bytes whoever asks, so both can only ever sign the one transaction, and it lands at most once.
  it('T5: two holders of one key are handed the same transaction; one of them pays it, and the other is then told nothing is due', async () => {
    const answer = reserved();
    let recorded = false;
    const fetchMock = api({
      [PREPARE]: () => (recorded ? refusal(409, 'nothing_due', { funding: paidWith(answer.body.attempt.txHash), recorded: 0 }) : answer),
      [DEPOSITS]: (body) => {
        recorded = true;
        return recordedAs((body as { txHash: string }).txHash);
      },
    });
    mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');
    const original = mountHook();
    const duplicate = mountHook(); // the duplicated tab: the same sessionStorage, so the same key
    await press(original); // handed the transaction, declined in the wallet
    await press(duplicate); // handed the same transaction, approved, sent, recorded
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(2);
    expect(mocks.wallet.signXdr.mock.calls[1][0], 'the very same transaction').toBe(mocks.wallet.signXdr.mock.calls[0][0]);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(duplicate.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    await press(original); // the first tab presses again: nothing is due, and its wallet is not asked
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(2);
    expect(mocks.submitTransaction, 'one payment in all').toHaveBeenCalledTimes(1);
    const keys = windowKeys(fetchMock);
    expect(new Set(keys.slice(0, 3)).size, 'one key in both tabs while the reservation stood: the first tab once, the second twice').toBe(1);
    expect(keys).toHaveLength(4); // and the first tab's last asking, after the reservation was settled, with a new key
  });
});

// The USDC funding port, the deposit hook's part. The hook's signature and its paying
// path are unchanged: the second approval of the USDC route IS this path.
describe('the deposit hook beside USDC funding', () => {
  const until = new Date(Date.now() + 100_000).toISOString();
  const conversion = { kind: 'CONVERSION', route: 'USDC', state: 'PREPARED', amountAtomic: '60000000', validUntil: until };
  const recheck = (view: { result: { current: ReturnType<typeof useEventDeposit> } }) => act(() => view.result.current.checkEarlierPayment());

  describe('a funding_in_progress whose kind is CONVERSION is worded as a conversion in progress', () => {
    const IN_PROGRESS = (subject: string) =>
      `A conversion from USDC for this ${subject} is already in progress, so your wallet was not asked. It can be completed until ${clock(until)}, and until its outcome is known no payment for this ${subject} can be prepared. Press again about ten seconds after that, or press Check again now.`;

    it.each(['project', 'gift'] as const)('the pay button, for a %s: it names the conversion and its time, asks no wallet and offers Check again', async (subject) => {
      api({ [PREPARE]: refusal(409, 'funding_in_progress', { attempt: conversion }) });
      const view = mountHook(subject);
      await press(view);
      expect(view.result.current.error).toBe(IN_PROGRESS(subject));
      expect(view.result.current.error).not.toMatch(/A payment for this/);
      expect(view.result.current.earlierPaymentUnknown).toBe(true);
      expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
      nothingLeftTheWallet();
    });

    it("without a readable time, and past its limit by the server's time, it still speaks of the conversion", async () => {
      const past = new Date(Date.now() - 4_000).toISOString();
      api({
        [PREPARE]: [
          refusal(409, 'funding_in_progress', { attempt: { ...conversion, validUntil: undefined } }),
          refusal(409, 'funding_in_progress', { attempt: { ...conversion, validUntil: past }, serverTime: new Date(Date.parse(past) + 3_000).toISOString() }),
        ],
      });
      const view = mountHook();
      await press(view);
      expect(view.result.current.error).toBe(
        'A conversion from USDC for this project is already in progress, so your wallet was not asked. Until its outcome is known no payment for this project can be prepared. Press again in a few minutes, or press Check again now.',
      );
      await press(view);
      expect(view.result.current.error).toBe(
        'A conversion from USDC for this project is past its time limit, and NovaGift is confirming with Stellar that it can no longer happen, so your wallet was not asked. Press again in about ten seconds, or press Check again now.',
      );
    });

    it('after the wallet signed, the same refusal discards the signature and says the approved payment was not sent', async () => {
      api({ [PREPARE]: [reserved(), refusal(409, 'funding_in_progress', { attempt: conversion })] });
      const view = mountHook();
      await press(view);
      expect(view.result.current.error).toBe(
        `A conversion from USDC for this project is already in progress, so ${NOT_SENT}. It can be completed until ${clock(until)}, and until its outcome is known no payment for this project can be prepared. Press again about ten seconds after that.`,
      );
      nothingLeftTheWallet();
    });

    // The server sends mine: false and no hash for a conversion (the deposit page can never take it for its own
    // payment); a conversion that claimed to be this window's own is still worded as a conversion.
    it.each([true, false])('Check again that meets a conversion (mine: %s) says the same, whoever prepared it, and stays', async (mine) => {
      api({ [PREPARE]: refusal(502, 'horizon_unavailable'), [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: { ...conversion, mine, pastLimit: false }, otherProjectId: null } } });
      const view = mountHook();
      await press(view);
      await recheck(view);
      expect(view.result.current.error).toBe(IN_PROGRESS('project'));
      expect(view.result.current.notice, 'never "You can pay now" beside a conversion').toBeNull();
      expect(view.result.current.earlierPaymentUnknown).toBe(true);
    });
  });

  it("a prepared deposit whose route is 'USDC' (the payment after a conversion) is checked, signed, asked about again and submitted exactly like any other", async () => {
    const xdr = unsignedXdr();
    const answer = reserved(xdr);
    const usdcRoute = { body: { ...answer.body, attempt: { ...answer.body.attempt, kind: 'DEPOSIT', route: 'USDC' } } };
    const fetchMock = api({ [PREPARE]: usdcRoute });
    const view = mountHook();
    await press(view);
    expect(view.result.current.error).toBeNull();
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(view.onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, PREPARE, DEPOSITS]);
  });

  it('newWindowKey is exported: the conversion uses a key of the same make as the deposit', async () => {
    const hook = (await import('./useEventDeposit')) as unknown as { newWindowKey?: () => string };
    expect(typeof hook.newWindowKey).toBe('function');
    expect(hook.newWindowKey?.()).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
  });
});
