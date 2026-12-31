/**
 * Funding a Studio event from USDC on the reservation, through the
 * funding card itself: the real hooks (useEventDeposit, useUsdcConversion), the real services (sendPreparedXlm,
 * approveConversion) and real Stellar transactions. Only the wallet's signing, the Horizon submit and fetch are
 * stand-ins.
 *
 * In one sentence: the FIRST approval (a strict-receive path payment from the organizer to themselves) is prepared
 * by the conversion routes with the window's key, and the SECOND approval is nothing but the deposit path.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { DISTRIBUTION, makeFunding, mockApi, requestsOf, SETTINGS_KEY } from '@/test/apiMocks';
import { EXPIRES_AT, makeAttempt, makeConversion, SERVER_NOW, SIM_HORIZON, USDC_ISSUER } from '@/test/conversionMocks';
import { withHeldConversion, type ConversionAttempt, type FundingConversion } from '@/api/conversion.api';
import type { Funding } from '@/api/funding.api';

// Stellar key operations need Node's own Uint8Array (jsdom brings another one); this file's page needs jsdom.
const jsdomUint8Array = globalThis.Uint8Array;
globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor as Uint8ArrayConstructor;
afterAll(() => {
  globalThis.Uint8Array = jsdomUint8Array;
});

const mocks = vi.hoisted(() => {
  const wallet = { connected: true, publicKey: '', walletType: 'dev', connect: vi.fn(), liveAddress: vi.fn(), signXdr: vi.fn() };
  wallet.liveAddress.mockImplementation(async () => wallet.publicKey);
  return { wallet, scope: { now: 0 }, submitTransaction: vi.fn(), serverCtor: vi.fn(), session: { wallet: '' as string | null, generation: 0 }, pinned: { issuer: null as string | null }, rig: { inUse: true } };
});
// The pages of the tab are thrown away when it changes hands (lib/walletScope): the count of that.
vi.mock('@/lib/walletScope', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/walletScope')>()), walletScopeNow: () => mocks.scope.now }));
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
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => mocks.wallet, subscribe: () => () => {} } }));
vi.mock('@/lib/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/session')>()),
  storedSessionWallet: () => mocks.session.wallet,
  sessionGeneration: () => mocks.session.generation,
}));
vi.mock('@/lib/wallet/rigWallet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/wallet/rigWallet')>()),
  rigWalletInUse: () => mocks.rig.inUse,
}));
vi.mock('@/config/studioUsdc', () => ({
  get STUDIO_USDC_ISSUER() {
    return mocks.pinned.issuer;
  },
}));

// The window itself has tests of its own (DevWalletPrompt.test.tsx); here a request to the simulated wallet only waits.
vi.mock('@/components/wallet/mountDevWalletPrompt', () => ({ mountDevWalletPrompt: () => {} }));

import { answerRequest, pendingRequest } from '@/lib/wallet/devWalletPrompt';
import { signWithDevWalletSeam } from '@/lib/wallet/devWalletSeam';
import { leaveConversionNote, takeConversionNote } from './conversionNote';
import { FundingPanel } from './FundingPanel';
import { forgetPaymentLocksForTest, heldHereForTest, PAYMENT_BUSY, withPaymentLock } from './paymentLock';
import { storePendingDeposit } from './pendingDeposit';
import { noteQuote, readQuoteNote } from './quoteMemory';
import { keepPreparedPayment, keptPreparedPayment, reservationKeyName } from './reservationKey';
import { formatRate, rateUpAtomic } from './useUsdcConversion';
import { withStop } from '@/lib/formatTime';

const owner = Keypair.random();
const OWNER = owner.publicKey();
const stranger = Keypair.random();
const MEMO = 'NG-ABCDEFGHIJ';
const C = '/api/qr/projects/proj_1/funding/conversions';
const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const QUOTE = 'POST ' + C + '/quote';
const PREPARE_CONVERSION = 'POST ' + C + '/att_1/prepare';
const CONFIRM = 'POST ' + C + '/att_1/confirm';
const PREPARE = 'POST /api/qr/projects/proj_1/deposits/prepare';
const RECONCILE = 'POST /api/qr/projects/proj_1/deposits/reconcile';
const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
const KEPT = reservationKeyName('proj_1', OWNER);
/** What the wallet holds, for the card's own line: read once as the card opens. FundingWallet.test.tsx counts and checks that one. */
const BALANCES = 'GET /api/wallet/balances/' + OWNER;

/** The server's real clock as it answers, and a time limit 30 seconds after it, on a whole ledger second. */
const serverTime = () => new Date().toISOString();
const limitIn = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;

type SwapOver = { issuer?: string; sendMax?: string; maxTime?: number };
/** The conversion the server releases: 6 XLM for at most 1.206 USDC, from the owner to the owner. */
function swapXdr(over: SwapOver = {}) {
  const maxTime = over.maxTime ?? limitIn(28); // the last whole second before the end of a quote of 30 (server, lastLedgerSecond)
  const tx = new TransactionBuilder(new Account(OWNER, '41'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(
      Operation.pathPaymentStrictReceive({ destination: OWNER, sendAsset: new Asset('USDC', over.issuer ?? USDC_ISSUER), sendMax: over.sendMax ?? '1.206', destAsset: Asset.native(), destAmount: '6', path: [] }),
    )
    .setTimebounds(0, maxTime)
    .build();
  return { xdr: tx.toXDR(), hash: tx.hash().toString('hex'), validUntil: new Date(maxTime * 1000).toISOString() };
}
/** The deposit the server releases: one native payment of what is due, from the owner, with the memo. */
function depositXdr(fee = '100') {
  const tx = new TransactionBuilder(new Account(OWNER, '42'), { fee, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: DISTRIBUTION, asset: Asset.native(), amount: '6' }))
    .addMemo(Memo.text(MEMO))
    .setTimeout(120)
    .build();
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  return { xdr: tx.toXDR(), hash: tx.hash().toString('hex'), validUntil: new Date(maxTime * 1000).toISOString() };
}

const conversionOf = (over: Partial<FundingConversion> = {}) => makeConversion({ ownerWallet: OWNER, ...over });
/** The event's funding as its owner gets it with USDC funding on. */
const fundingWith = (over: Partial<FundingConversion> = {}, funding: Funding = makeFunding()): Funding => ({ ...funding, conversion: conversionOf(over) });
const QUOTED = makeAttempt('QUOTED');
const quoteAnswer = (attempt: ConversionAttempt = QUOTED) => ({ status: 201, body: { attempt, funding: fundingWith(), serverTime: serverTime() } });
/** The 200 answer of the conversion's prepare for this transaction. */
const preparedConversion = (built: ReturnType<typeof swapXdr>, over: Partial<ConversionAttempt> = {}) => ({
  body: {
    attempt: makeAttempt('PREPARED', { txHash: built.hash, validUntil: built.validUntil, ...over }),
    xdr: built.xdr,
    networkPassphrase: Networks.TESTNET,
    horizonUrl: SIM_HORIZON,
    serverTime: serverTime(),
  },
});
const CONVERTED = (hash: string, over: Partial<ConversionAttempt> = {}) => makeAttempt('CONVERTED', { txHash: hash, validUntil: EXPIRES_AT, ...over });
const confirmed = (attempt: ConversionAttempt) => ({ body: { attempt, funding: fundingWith(attempt.state === 'PREPARED' || attempt.state === 'CONVERTED' ? { attempt } : {}), serverTime: serverTime() } });
/** The 200 answer of POST /deposits/prepare for the payment that follows a conversion. */
const reservedDeposit = (built: ReturnType<typeof depositXdr>) => ({
  body: {
    attempt: { id: 'dep_1', kind: 'DEPOSIT', route: 'USDC', state: 'PREPARED', txHash: built.hash, amountAtomic: '60000000', validUntil: built.validUntil },
    xdr: built.xdr,
    networkPassphrase: Networks.TESTNET,
    horizonUrl: 'https://horizon-testnet.stellar.org',
    deposit: { destination: DISTRIBUTION, memo: MEMO, memoType: 'text', amountAtomic: '60000000', networkFeeAtomic: '100' },
    funding: makeFunding(),
    serverTime: serverTime(),
  },
});
const paidWith = (hash: string): Funding => {
  const paid = makeFunding({ funded: 6 });
  return { ...paid, deposits: [{ ...paid.deposits[0], txHash: hash, source: OWNER }] };
};
const refusal = (status: number, error: string, extras: Record<string, unknown> = {}) => ({ status, body: { error, message: 'server words', serverTime: serverTime(), ...extras } });

type Routes = Parameters<typeof mockApi>[0];
/** By default 6 XLM is due, the owner's account exists, and a deposit is recorded as soon as its hash is posted. */
const api = (routes: Routes) =>
  mockApi({
    ['GET /accounts/' + OWNER]: { body: {} },
    [BALANCES]: { body: { ok: true, xlm: '100', balances: [{ code: 'XLM', issuer: null, balance: '100' }, { code: 'USDC', issuer: USDC_ISSUER, balance: '250' }] } },
    [FUNDING]: { body: { funding: fundingWith() } },
    [DEPOSITS]: (body) => ({ body: { deposit: paidWith((body as { txHash: string }).txHash).deposits[0], funding: paidWith((body as { txHash: string }).txHash), alreadyRecorded: false } }),
    ...routes,
  });
const keysOf = (fetchMock: ReturnType<typeof mockApi>) => requestsOf(fetchMock).map((r) => r.key).filter((k) => !k.startsWith('GET /accounts/') && k !== BALANCES);
const conversionRequests = (fetchMock: ReturnType<typeof mockApi>) => keysOf(fetchMock).filter((k) => k.includes('/funding/conversions'));
/** The Idempotency-Key of every request to this route, in order. */
const keysSent = (fetchMock: ReturnType<typeof mockApi>, route: string) =>
  fetchMock.mock.calls
    .filter(([input, init]) => (init?.method ?? 'GET') + ' ' + new URL(String(input), 'http://localhost').pathname === route)
    .map(([, init]) => (init?.headers as Record<string, string> | undefined)?.['Idempotency-Key']);

/** What a wallet returns: the transaction it was given, signed by these keys. */
const signs = (keys: Keypair) => async (xdr: string) => {
  const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
  tx.sign(keys);
  return tx.toXDR();
};

const recorded = vi.fn();
const ENDED_WORDS = 'This event has ended, so it takes no more funding.';
/** The page hears that the event has ended, while the card is on screen. */
let endEvent: () => void = () => {};
/** The page itself reads the event's funding, and gives the card what it read. */
let pageReads: (funding: Funding) => void = () => {};
/** What the card handed to the page (its cache). */
const handed = vi.fn();
function Page({ initial, usdcOption = true, closed: closedFirst = null }: { initial: Funding; usdcOption?: boolean; closed?: string | null }) {
  const [funding, setFunding] = useState<Funding>(initial);
  const [closed, setClosed] = useState(closedFirst);
  endEvent = () => setClosed(ENDED_WORDS);
  pageReads = setFunding;
  return (
    <FundingPanel
      projectId="proj_1"
      funding={funding}
      ownerWallet={OWNER}
      usdcOption={usdcOption}
      closed={closed}
      onFundingRead={(fresh) => {
        handed(fresh);
        setFunding(fresh);
      }}
      onRecorded={(fresh) => {
        recorded(fresh);
        if (fresh) setFunding((held) => withHeldConversion(fresh, held)); // as the event's page does (ProjectDetails, refreshMoney)
      }}
    />
  );
}
const show = (initial: Funding = fundingWith(), props: { usdcOption?: boolean; closed?: string | null } = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Page initial={initial} {...props} />
    </QueryClientProvider>,
  );
const press = async (testId: string) => {
  const button = await screen.findByTestId(testId);
  await waitFor(() => expect(button).toBeEnabled());
  await act(async () => {
    fireEvent.click(button);
  });
};
const chooseUsdc = async () => {
  const usdc = await screen.findByTestId('funding-source-usdc');
  await act(async () => {
    fireEvent.click(usdc);
  });
};
/** Chooses USDC and presses for a quote; resolves when the quote card is on screen. */
const getQuote = async () => {
  await chooseUsdc();
  await press('usdc-get-quote');
  await screen.findByTestId('usdc-quote');
};
/** The nth request to this route is answered only when the returned function is called. */
const hold = (fetchMock: ReturnType<typeof mockApi>, route: string, nth = 1) => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const answered = fetchMock.getMockImplementation() as typeof fetch;
  let seen = 0;
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = (init?.method ?? 'GET') + ' ' + new URL(String(input), 'http://localhost').pathname;
    if (key === route && ++seen === nth) await gate;
    return answered(input, init);
  });
  return () => act(async () => release());
};
/** Every answer comes a moment after its request, as from a server: the page is drawn in between. */
const answersLate = (fetchMock: ReturnType<typeof mockApi>) => {
  const answered = fetchMock.getMockImplementation() as typeof fetch;
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return answered(input, init);
  });
};
const nothingSigned = () => {
  expect(mocks.wallet.signXdr, 'the wallet was not asked').not.toHaveBeenCalled();
  expect(mocks.submitTransaction, 'nothing was submitted').not.toHaveBeenCalled();
};

beforeEach(() => {
  forgetPaymentLocksForTest();
  localStorage.clear();
  sessionStorage.clear();
  storePendingDeposit('proj_1', null);
  recorded.mockReset();
  handed.mockReset();
  mocks.serverCtor.mockClear();
  mocks.wallet.publicKey = OWNER;
  mocks.wallet.connected = true;
  mocks.session.wallet = OWNER;
  mocks.session.generation = 0;
  mocks.scope.now += 1; // what an earlier test left looking for its payment belongs to another wallet's panel from here on, and ends
  mocks.pinned.issuer = USDC_ISSUER;
  mocks.rig.inUse = true;
  mocks.wallet.signXdr.mockReset().mockImplementation(signs(owner));
  mocks.submitTransaction.mockReset().mockResolvedValue({ hash: 'as Horizon answers' });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('which market the prices on the card come from', () => {
  const NETWORK = { label: 'Stellar Testnet', passphrase: Networks.TESTNET, horizonUrl: 'https://horizon-testnet.stellar.org' };
  const ON_TESTNET: Partial<FundingConversion> = { simulated: false, network: NETWORK };
  const NOTE = 'Testnet only: Testnet prices are not real and these tokens have no value.';
  const note = () => screen.queryByTestId('usdc-testnet')?.textContent ?? null;
  const answer = (over: Partial<FundingConversion>) => {
    const attempt = makeAttempt('QUOTED', { simulated: over.simulated ?? true });
    return { status: 201, body: { attempt, funding: fundingWith(over), serverTime: serverTime() } };
  };
  beforeEach(() => {
    vi.stubEnv('VITE_STUDIO_USDC_TESTNET_ROUTE', 'true');
    vi.stubEnv('VITE_SOROSWAP_SWAP', 'true');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('on Stellar Testnet: not real, before the quote and beside it, and there that the Swap page may have another price', async () => {
    api({ [QUOTE]: answer(ON_TESTNET) });
    show(fundingWith(ON_TESTNET));
    await chooseUsdc();
    expect(within(await screen.findByTestId('usdc-intro')).getByTestId('usdc-testnet')).toHaveTextContent(NOTE);
    await press('usdc-get-quote');
    expect(within(await screen.findByTestId('usdc-quote')).getByTestId('usdc-testnet').textContent).toBe(NOTE + ' The Swap page uses another test market, so its price may differ.');
    expect(screen.queryByTestId('usdc-simulated')).toBeNull();
  });

  it('a build without the Swap page does not speak of it', async () => {
    vi.stubEnv('VITE_SOROSWAP_SWAP', 'false');
    api({ [QUOTE]: answer(ON_TESTNET) });
    show(fundingWith(ON_TESTNET));
    await getQuote();
    expect(note()).toBe(NOTE);
  });

  it('beside what was paid on Stellar Testnet, too', async () => {
    api({});
    show(fundingWith({ ...ON_TESTNET, attempt: CONVERTED('c'.repeat(64), { simulated: false }) }), { closed: ENDED_WORDS });
    expect(within(await screen.findByTestId('usdc-receipt')).getByTestId('usdc-testnet').textContent).toBe(NOTE);
  });

  it('the simulation keeps its own sentence and never has both', async () => {
    api({ [QUOTE]: answer({}) });
    show();
    await getQuote();
    expect(screen.getByTestId('usdc-simulated')).toHaveTextContent('Simulated prices: this is the local simulation');
    expect(note()).toBeNull();
  });
});

// Ruling of 29 December 2026, 1:44 AM: no moment at which the page shows another limit than the one that is signed.
it('one limit: the quote, the page while the wallet is asked and the transaction name the same maximum, whatever the page reads meanwhile', async () => {
  const swap = swapXdr();
  const own = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
  const cheaper = makeAttempt('PREPARED', { id: 'att_9', estimatedSourceAtomic: '10000000', sendMaxAtomic: '10050000', txHash: 'e'.repeat(64), validUntil: swap.validUntil });
  const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(CONVERTED(swap.hash)) });
  let approve: () => Promise<void> = async () => {};
  mocks.wallet.signXdr.mockImplementation((xdr: string) => new Promise<string>((resolve) => (approve = async () => resolve(await signs(owner)(xdr)))));
  /** Every "at most" on the card, in whatever words. */
  const limits = () => [...(screen.queryByTestId('usdc-panel')?.textContent ?? '').matchAll(/at most[^0-9]*(?:0\.50% for a price that moves)?([\d.]+) USDC/g)].map(([, usdc]) => usdc);
  show();
  await getQuote();
  expect(screen.getByTestId('usdc-max')).toHaveTextContent('1.2060000 USDC');
  expect(limits()).toEqual(['1.2060000']);
  await press('usdc-convert');
  await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(limits()).toEqual(['1.2060000']));

  // The market moved, and this wallet has a conversion on other terms: another window's, once this one's time was over.
  act(() => pageReads(fundingWith({ attempt: cheaper, serverNow: '2026-12-23T12:00:04.000Z' })));
  expect(screen.getByTestId('usdc-checking')).toHaveAttribute('data-stage', 'checking');
  expect(limits(), "another conversion's limit is not said beside this one's wallet window").toEqual([]);
  // Nothing is asked about it while the press runs, and the card does not say that it is.
  expect(screen.getByTestId('usdc-checking')).toHaveTextContent('This is another conversion of your wallet, not the one it was just asked for. NovaGift checks the ledger for it once that request is over.');
  expect(screen.getByTestId('usdc-checking')).not.toHaveTextContent('keeps checking by itself');
  // An answer from before the conversion was prepared names none.
  act(() => pageReads(fundingWith({ serverNow: '2026-12-23T12:00:05.000Z' })));
  expect(limits()).toEqual([]);
  act(() => pageReads(fundingWith({ attempt: own, serverNow: '2026-12-23T12:00:06.000Z' })));
  expect(limits()).toEqual(['1.2060000']);

  const signed = TransactionBuilder.fromXDR(mocks.wallet.signXdr.mock.calls[0][0] as string, Networks.TESTNET);
  expect(signed.operations[0]).toMatchObject({ type: 'pathPaymentStrictReceive', sendMax: '1.2060000', destAmount: '6.0000000' });
  await act(() => approve());
  expect(await screen.findByTestId('usdc-converted')).toHaveTextContent('1.2000000 USDC');
  expect((mocks.submitTransaction.mock.calls[0][0] as { hash: () => Buffer }).hash().toString('hex')).toBe(swap.hash);
  expect(keysSent(fetchMock, QUOTE), 'no quote is asked for by the page itself').toHaveLength(1);
});

describe('the two approvals', () => {
  it('the first is prepared by the conversion routes with the window key, signed, asked about again and submitted; the second is the deposit path and never a conversions route', async () => {
    const swap = swapXdr();
    const payment = depositXdr();
    const order: string[] = [];
    mocks.wallet.signXdr.mockImplementation(async (xdr: string) => {
      order.push(xdr === swap.xdr ? 'wallet: conversion' : 'wallet: payment');
      return signs(owner)(xdr);
    });
    mocks.submitTransaction.mockImplementation(async (tx: { hash: () => Buffer }) => {
      order.push(tx.hash().toString('hex') === swap.hash ? 'submitted: conversion' : 'submitted: payment');
      return {};
    });
    const fetchMock = api({
      [QUOTE]: quoteAnswer(),
      [PREPARE_CONVERSION]: () => {
        order.push('server: prepare conversion');
        return preparedConversion(swap);
      },
      [CONFIRM]: confirmed(CONVERTED(swap.hash)),
      [PREPARE]: () => {
        order.push('server: prepare deposit');
        return reservedDeposit(payment);
      },
    });
    show();
    await getQuote();
    await press('usdc-convert');
    // Converted: the card says so and stops. Nothing of the deposit has been asked for.
    await screen.findByTestId('usdc-converted');
    expect(order).toEqual(['server: prepare conversion', 'wallet: conversion', 'server: prepare conversion', 'submitted: conversion']);
    expect(keysOf(fetchMock)).not.toContain(PREPARE);

    // The first approval's requests: the quote under its own key, both prepares under the window's key.
    const [quoteKey] = keysSent(fetchMock, QUOTE);
    const windowKeys = keysSent(fetchMock, PREPARE_CONVERSION);
    expect(windowKeys).toHaveLength(2);
    expect(windowKeys[0]).toBe(windowKeys[1]);
    expect(quoteKey).toMatch(/^usdc-quote-/);
    expect(quoteKey).not.toBe(windowKeys[0]);
    expect(requestsOf(fetchMock).filter((r) => r.key === PREPARE_CONVERSION).map((r) => r.body)).toEqual([{}, {}]);

    // The second approval: Fund event is the deposit hook's own press.
    const before = conversionRequests(fetchMock).length;
    await press('usdc-fund-event');
    await waitFor(() => expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(order.slice(4)).toEqual(['server: prepare deposit', 'wallet: payment', 'server: prepare deposit', 'submitted: payment']);
    expect(conversionRequests(fetchMock), 'no conversions route is asked for the second approval').toHaveLength(before);
    expect(requestsOf(fetchMock).filter((r) => r.key === PREPARE).map((r) => r.body)).toEqual([{ expectedDueAtomic: '60000000' }, { expectedDueAtomic: '60000000' }]);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(2);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(2);
  });

  // Third review of the prototype, Serious 1: no account is loaded from Horizon between the last check and the POST.
  it('the conversion is submitted with skipMemoRequiredCheck; the deposit, which carries a memo, as before', async () => {
    const swap = swapXdr();
    const payment = depositXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(CONVERTED(swap.hash)), [PREPARE]: reservedDeposit(payment) });
    show();
    await getQuote();
    await press('usdc-convert');
    await screen.findByTestId('usdc-converted');
    expect(mocks.submitTransaction.mock.calls[0][1]).toEqual({ skipMemoRequiredCheck: true });
    await press('usdc-fund-event');
    await waitFor(() => expect(mocks.submitTransaction).toHaveBeenCalledTimes(2));
    expect(mocks.submitTransaction.mock.calls[1]).toHaveLength(1);
  });

  it('the window key of the conversion is the one this tab keeps for the project and wallet (the deposit hook\'s own), and it is forgotten once the conversion is settled', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    const payment = depositXdr();
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(CONVERTED(swap.hash)), [PREPARE]: reservedDeposit(payment) });
    show();
    await getQuote();
    await press('usdc-convert');
    await screen.findByTestId('usdc-converted');
    expect(keysSent(fetchMock, PREPARE_CONVERSION)).toEqual(['kept-by-this-tab-0001', 'kept-by-this-tab-0001']);
    expect(keysSent(fetchMock, CONFIRM)[0], 'the preparing key asks what became of it').toBe('kept-by-this-tab-0001');
    expect(keysSent(fetchMock, QUOTE)[0]).not.toBe('kept-by-this-tab-0001');
    // Settled: the deposit that follows is prepared under a new key, as after any settled reservation.
    expect(sessionStorage.getItem(KEPT)).toBeNull();
    await press('usdc-fund-event');
    await waitFor(() => expect(keysSent(fetchMock, PREPARE)).toHaveLength(2));
    const depositKeys = keysSent(fetchMock, PREPARE);
    expect(depositKeys[0]).toBe(depositKeys[1]);
    expect(depositKeys[0]).not.toBe('kept-by-this-tab-0001');
  });

  it('Resume funding, after a reload on a converted attempt, is the deposit path too: deposits/prepare and no conversions route', async () => {
    const payment = depositXdr();
    const converted = fundingWith({ attempt: CONVERTED('c'.repeat(64)) });
    const fetchMock = api({ [FUNDING]: { body: { funding: converted } }, [PREPARE]: reservedDeposit(payment) });
    show(converted);
    await screen.findByTestId('usdc-resume');
    expect(screen.queryByTestId('fund-with-wallet')).toBeNull();
    await press('usdc-resume-funding');
    await waitFor(() => expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, PREPARE, DEPOSITS]);
    expect(conversionRequests(fetchMock)).toEqual([]);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(mocks.wallet.signXdr.mock.calls[0][0]).toBe(payment.xdr);
  });

  it('a deposit the event\'s funding names after a conversion is shown with its amount and time limit, and never with a hash', async () => {
    const held = fundingWith({ attempt: CONVERTED('c'.repeat(64), { deposit: { state: 'PREPARED', amountAtomic: '60000000', validUntil: EXPIRES_AT } }) });
    api({ [FUNDING]: { body: { funding: held } } });
    show(held);
    const box = await screen.findByTestId('usdc-checking-deposit');
    expect(screen.getByTestId('usdc-deposit-amount')).toHaveTextContent('6 XLM');
    expect(box.textContent).not.toMatch(/[0-9a-f]{64}/);
    expect(screen.queryByTestId('fund-with-wallet')).toBeNull();
  });
});

describe('the conversion transaction is checked against the pinned issuer before the wallet is asked', () => {
  it('a transaction that sells USDC of another issuer than the pinned one is refused, whatever the answer says about itself', async () => {
    const foreign = swapXdr({ issuer: stranger.publicKey() });
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(foreign), [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: foreign.hash, validUntil: foreign.validUntil })) });
    show();
    await getQuote();
    await press('usdc-convert');
    const refused = await screen.findByTestId('usdc-refusal');
    expect(refused).toHaveTextContent('The conversion NovaGift built has the wrong asset to convert, so your wallet was not asked. Please try again.');
    nothingSigned();
    expect(keysSent(fetchMock, PREPARE_CONVERSION), 'the server was not asked again either').toHaveLength(1);
  });

  it('a server that names another issuer than this build pins is never offered as a way to pay', async () => {
    api({});
    show(fundingWith({ sourceAsset: { type: 'credit_alphanum4', code: 'USDC', issuer: stranger.publicKey() } }));
    await screen.findByTestId('fund-with-wallet');
    expect(screen.queryByTestId('funding-source-usdc')).toBeNull();
  });

  it('a build that pins no issuer never offers USDC', async () => {
    mocks.pinned.issuer = null;
    api({});
    show();
    await screen.findByTestId('fund-with-wallet');
    expect(screen.queryByTestId('funding-source-usdc')).toBeNull();
  });
});

describe('after the wallet answers the server is asked again with the same key, and anything but the same transaction discards the signature', () => {
  const converting = async (second: Routes[string]) => {
    const swap = swapXdr();
    const fetchMock = api({
      [QUOTE]: quoteAnswer(),
      [PREPARE_CONVERSION]: [preparedConversion(swap), second] as Routes[string],
      [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })),
    });
    show();
    await getQuote();
    await press('usdc-convert');
    const refused = await screen.findByTestId('usdc-refusal');
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(mocks.submitTransaction, 'nothing was submitted').not.toHaveBeenCalled();
    const keys = keysSent(fetchMock, PREPARE_CONVERSION);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    return { refused, swap };
  };
  // What NovaGift did, and that only Stellar can say what the wallet did: never that nothing left the wallet.
  const NOT_SENT = 'Your wallet approved, but the conversion was not sent to Stellar by NovaGift: ';
  const DISCARDED = 'If your wallet sent it by itself, NovaGift finds it: it keeps checking Stellar for this conversion.';

  it('another hash', async () => {
    const other = swapXdr({ sendMax: '1.2060001' });
    const { refused } = await converting(preparedConversion(other));
    expect(refused).toHaveTextContent(NOT_SENT + 'NovaGift no longer stands behind this transaction. ' + DISCARDED);
  });

  it.each([
    ['quote_expired', 409, {}, 'the quote it was made from has expired'],
    ['funding_changed', 409, { funding: fundingWith(), recorded: 0 }, 'this event, or the amount due for it, was changed after it was prepared'],
    ['conversion_disabled', 403, {}, 'paying from USDC has been switched off'],
    ['not_eligible', 409, { reason: 'event_ended', eligibilityReason: 'project_closed' }, 'this event has ended'],
    ['conversion_pending', 409, {}, 'it can no longer be used: your wallet has made another transaction since it was prepared, or it was prepared in another window'],
  ])('a refusal (%s)', async (error, status, extras, why) => {
    const { refused } = await converting(refusal(status as number, error as string, extras as Record<string, unknown>));
    expect(refused).toHaveTextContent(NOT_SENT + why + '. ' + DISCARDED);
  });

  it('an answer that cannot be read', async () => {
    const { refused } = await converting({ body: { xdr: 42 } });
    expect(refused).toHaveTextContent(NOT_SENT + 'NovaGift could not confirm that it is still good. ' + DISCARDED);
  });

  it('asked again, the server says the conversion is already on the ledger (another window sent it): nothing is submitted and the card moves on', async () => {
    const swap = swapXdr();
    const landed = CONVERTED(swap.hash);
    api({
      [QUOTE]: quoteAnswer(),
      [PREPARE_CONVERSION]: [preparedConversion(swap), refusal(409, 'conversion_settled', { attempt: landed, funding: fundingWith({ attempt: landed }) })] as Routes[string],
    });
    show();
    await getQuote();
    await press('usdc-convert');
    await screen.findByTestId('usdc-converted');
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
  });
});

// The acceptance verifier's rule: that no money moved is said on the ledger's word, or where no signature was ever given.
describe('the card never says that no money moved without evidence', () => {
  /** Anything that means it, in the words of this path. The two outcome sentences have a test of their own. */
  const CLAIM = /nothing (was|is) (signed|sent|submitted|converted|paid)|nothing left|nothing moved|no (USDC|XLM|money|funds) (left|moved|was spent)|nothing has been paid|not been paid|stays in your wallet|is in your wallet/i;

  it('a payment after the conversion that the page cannot see arrive: the resume card says what NovaGift has recorded, not that nothing was paid', async () => {
    api({});
    show(fundingWith({ attempt: CONVERTED('c'.repeat(64)) }));
    const card = await screen.findByTestId('usdc-resume');
    expect(card).toHaveTextContent('You converted USDC into 6 XLM for this event, and it arrived in your wallet. NovaGift has not recorded a payment to the event from it yet.');
    expect(card.textContent).not.toMatch(CLAIM);
  });

  it('right after the conversion: what arrived, by the ledger; not that it is still there', async () => {
    const swap = swapXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(CONVERTED(swap.hash)) });
    show();
    await getQuote();
    await press('usdc-convert');
    const card = await screen.findByTestId('usdc-converted');
    expect(screen.getByTestId('usdc-heading')).toHaveTextContent('6 XLM arrived in your wallet. Your event still needs funding.');
    expect(card).toHaveTextContent('The XLM is yours. Fund event asks your wallet to approve one payment of 6 XLM');
    expect(card.textContent).not.toMatch(CLAIM);
  });

  // A local copy's throwaway test wallet signs at once (lib/wallet/walletNeverAsks): nobody is sent to a window that never opens.
  /** Any sentence that has a person look for the wallet's own window. */
  const WAITS_FOR_A_WINDOW = /Open your wallet|Waiting for approval in your wallet|your wallet shows/i;
  it('with a wallet that never asks, both approvals say that it approves by itself; with its prompt on they are said as for any wallet', async () => {
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    try {
      const swap = swapXdr();
      const payment = depositXdr();
      api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(CONVERTED(swap.hash)), [PREPARE]: reservedDeposit(payment) });
      let approve: () => Promise<void> = async () => {};
      mocks.wallet.signXdr.mockImplementation((xdr: string) => new Promise<string>((resolve) => (approve = async () => resolve(await signs(owner)(xdr)))));
      show();
      await getQuote();
      await press('usdc-convert');
      await waitFor(() => expect(screen.getByTestId('usdc-checking')).toHaveAttribute('data-stage', 'approving'));
      expect(screen.getByTestId('usdc-checking')).toHaveTextContent('Your test wallet approves the conversion by itself: at most 1.2060000 USDC (simulated) for exactly 6 XLM');
      expect(screen.getByTestId('usdc-heading')).toHaveTextContent(/^Your test wallet is approving the conversion$/);
      expect(document.body).not.toHaveTextContent(WAITS_FOR_A_WINDOW);
      await act(() => approve());
      expect(await screen.findByTestId('usdc-converted')).toHaveTextContent('This is an estimate: the fee is read again when the payment is prepared, so it can differ.');
      expect(document.body).not.toHaveTextContent(WAITS_FOR_A_WINDOW);
      await press('usdc-fund-event');
      await waitFor(() => expect(screen.getByTestId('funding-progress')).toHaveTextContent('Your test wallet approves the payment by itself: no wallet window opens.'));
      expect(document.body).not.toHaveTextContent(WAITS_FOR_A_WINDOW);
      cleanup();
      forgetPaymentLocksForTest();
      sessionStorage.clear();
      localStorage.clear();
      vi.stubEnv('VITE_DEV_WALLET_PROMPT', 'true');
      show();
      await getQuote();
      await press('usdc-convert');
      await waitFor(() => expect(screen.getByTestId('usdc-checking')).toHaveTextContent('Open your wallet and approve the conversion: at most 1.2060000 USDC (simulated)'));
      expect(screen.getByTestId('usdc-heading')).toHaveTextContent(/^Waiting for approval in your wallet$/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('the same where the payment itself is approved: paid in XLM, and the payment after a conversion', async () => {
    const payment = depositXdr();
    const deposit = { state: 'PREPARED', amountAtomic: '60000000', validUntil: payment.validUntil } as const;
    const afterConversion = fundingWith({ attempt: CONVERTED('c'.repeat(64), { deposit }), reason: 'unresolved_attempt', eligible: false });
    const ways = [
      { funding: fundingWith(), button: 'fund-with-wallet', testId: 'fund-with-wallet', asked: 'Waiting for approval in your wallet…', byItself: 'Your test wallet is approving…' },
      { funding: afterConversion, button: 'usdc-fund-event', testId: 'usdc-heading', asked: 'Waiting for approval in your wallet', byItself: 'Your test wallet is approving the payment' },
    ];
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    try {
      for (const prompt of ['false', 'true']) {
        vi.stubEnv('VITE_DEV_WALLET_PROMPT', prompt);
        for (const { funding, button, testId, asked, byItself } of ways) {
          api({ [PREPARE]: reservedDeposit(payment), [FUNDING]: { body: { funding } } });
          mocks.wallet.signXdr.mockReset().mockImplementation(() => new Promise<string>(() => {}));
          show(funding);
          await press(button);
          await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
          await waitFor(() => expect(screen.getByTestId(testId).textContent).toBe(prompt === 'true' ? asked : byItself));
          if (prompt === 'false') expect(document.body).not.toHaveTextContent(WAITS_FOR_A_WINDOW);
          cleanup();
          forgetPaymentLocksForTest();
          sessionStorage.clear();
          localStorage.clear();
        }
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // It cannot be known: another tab with the same key may have had it signed, and once the wallet has answered it is wrong anyway.
  it('that nothing moves before an approval is never said: not while the wallet is asked, nor after it has answered, nor when it is asked again', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(prepared) });
    const release = hold(fetchMock, PREPARE_CONVERSION, 2);
    let approve: () => Promise<void> = async () => {};
    mocks.wallet.signXdr.mockImplementation((xdr: string) => new Promise<string>((resolve) => (approve = async () => resolve(await signs(owner)(xdr)))));
    const said = () => screen.getByTestId('usdc-checking').textContent ?? '';
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(screen.getByTestId('usdc-checking')).toHaveAttribute('data-stage', 'approving'));
    expect(said()).toContain('Open your wallet and approve the conversion: at most 1.2060000 USDC (simulated) for exactly 6 XLM');
    expect(said()).not.toMatch(/until you approve/);
    // The wallet has answered, and NovaGift is asked once more: it is no longer the wallet that is waited for.
    await act(() => approve());
    await waitFor(() => expect(screen.getByTestId('usdc-checking')).toHaveAttribute('data-stage', 'verifying'));
    expect(said()).toContain('Your wallet has answered. NovaGift is asked once more, and only then is the conversion sent to Stellar.');
    expect(said()).not.toMatch(/until you approve|Open your wallet|You do not need to stay/);
    await release();
    cleanup();
    forgetPaymentLocksForTest();
    show(fundingWith({ attempt: prepared }));
    await press('usdc-ask-again');
    await waitFor(() => expect(screen.getByTestId('usdc-checking')).toHaveAttribute('data-stage', 'approving'));
    expect(said()).not.toMatch(/until you approve/);
  });

  it('"No USDC was spent" and "No USDC left your wallet" are said on the server\'s FAILED and EXPIRED, and on no other state', async () => {
    const swap = swapXdr();
    const at = { txHash: swap.hash, validUntil: swap.validUntil };
    const claims = /No USDC was spent|No USDC left your wallet/;
    const said: Record<string, string> = {};
    for (const state of ['PREPARED', 'CONVERTED', 'FAILED', 'EXPIRED', 'COMPLETE', 'CLOSED'] as const) {
      api({ [CONFIRM]: { body: { attempt: makeAttempt(state, at), funding: fundingWith(state === 'PREPARED' || state === 'CONVERTED' ? { attempt: makeAttempt(state, at) } : {}), serverTime: serverTime() } } });
      const view = show(fundingWith({ attempt: makeAttempt('PREPARED', at) }));
      await press('usdc-check-again');
      await waitFor(() => expect(screen.queryByTestId('usdc-progress')).toBeNull());
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      said[state] = claims.exec(view.container.textContent ?? '')?.[0] ?? '';
      cleanup();
    }
    expect(said).toEqual({ PREPARED: '', CONVERTED: '', FAILED: 'No USDC was spent', EXPIRED: 'No USDC left your wallet', COMPLETE: '', CLOSED: '' });
  });

  it('a wallet answer that is not the transaction it was given: not submitted by NovaGift, and the wallet\'s own history is the place to look', async () => {
    const swap = swapXdr();
    mocks.wallet.signXdr.mockImplementation(async () => signs(owner)(swapXdr({ sendMax: '1.2060001' }).xdr));
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })) });
    show();
    await getQuote();
    await press('usdc-convert');
    const refused = await screen.findByTestId('usdc-refusal');
    expect(refused).toHaveTextContent("Your wallet returned a different transaction than the one it was asked to sign, so NovaGift did not submit it. Check your wallet's history before you try again; NovaGift keeps checking Stellar for this conversion.");
    expect(refused.textContent).not.toMatch(CLAIM);
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it('an account change that is only noticed says nothing about what was signed: a conversion may be on its way', async () => {
    const swap = swapXdr();
    api({ [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })) });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
    await screen.findByTestId('usdc-checking');
    mocks.wallet.publicKey = stranger.publicKey();
    await act(async () => void window.dispatchEvent(new Event('focus')));
    const changed = await screen.findByTestId('usdc-account-changed');
    expect(changed).toHaveTextContent(/the account that owns this event\. Switch back to/);
    expect(changed.textContent).not.toMatch(CLAIM);
  });
});

describe('the quote card', () => {
  it('shows the XLM due, the USDC at most, both rates rounded up and said so, both fees, and that refunds are paid in XLM', async () => {
    // 1.2000001 USDC estimated for 6 XLM: neither rate is a whole number of stroops, so each is seen rounded up.
    const quoted = makeAttempt('QUOTED', { estimatedSourceAtomic: '12000001', sendMaxAtomic: '12060002', networkFeeAtomic: '100', depositNetworkFeeAtomic: '200' });
    api({ [QUOTE]: quoteAnswer(quoted) });
    show();
    await getQuote();
    expect(screen.getByTestId('usdc-receive')).toHaveTextContent('XLM due: you receive, exactly');
    expect(screen.getByTestId('usdc-receive')).toHaveTextContent('6 XLM');
    expect(screen.getByTestId('usdc-max')).toHaveTextContent('USDC at most');
    expect(screen.getByTestId('usdc-max')).toHaveTextContent('1.2060002 USDC');
    // 12000001 x 10^7 / 60000000 = 2000000.17 stroops: shown as 0.2000001, never 0.2000000.
    expect(screen.getByTestId('usdc-rate')).toHaveTextContent('rounded up');
    expect(screen.getByTestId('usdc-rate')).toHaveTextContent('0.2000001 USDC for 1 XLM');
    // 12060002 x 10^7 / 60000000 = 2010000.33 stroops.
    expect(screen.getByTestId('usdc-rate-worst')).toHaveTextContent('rounded up');
    expect(screen.getByTestId('usdc-rate-worst')).toHaveTextContent('0.2010001 USDC for 1 XLM');
    expect(screen.getByTestId('usdc-fee')).toHaveTextContent('Network fee of the conversion');
    expect(screen.getByTestId('usdc-fee')).toHaveTextContent('0.00001 XLM');
    expect(screen.getByTestId('usdc-deposit-fee')).toHaveTextContent('Estimated network fee of funding the event afterwards');
    expect(screen.getByTestId('usdc-deposit-fee')).toHaveTextContent('0.00002 XLM');
    expect(screen.getByTestId('usdc-refunds')).toHaveTextContent('Refunds are paid in XLM.');
  });

  // The conversion's fee is in the transaction that is built from the quote. The deposit's fee is read again when the
  // deposit is prepared, and can then be another one: on this card it is an estimate, and it is never added up.
  it('the fee of the second approval is said to be an estimate, on the quote card and after the conversion, and no total of the two fees is shown as exact', async () => {
    const swap = swapXdr();
    const fees = { networkFeeAtomic: '100', depositNetworkFeeAtomic: '200' };
    const quoted = makeAttempt('QUOTED', fees);
    api({ [QUOTE]: quoteAnswer(quoted), [PREPARE_CONVERSION]: preparedConversion(swap, fees), [CONFIRM]: confirmed(CONVERTED(swap.hash, fees)) });
    show();
    await getQuote();
    expect(screen.getByTestId('usdc-fee')).toHaveTextContent('Network fee of the conversion, paid separately in XLM0.00001 XLM');
    expect(screen.getByTestId('usdc-fee').textContent).not.toMatch(/about|estimate/i);
    expect(screen.getByTestId('usdc-deposit-fee')).toHaveTextContent('Estimated network fee of funding the event afterwards, paid separately in XLM. It is read again then and can differ.about 0.00002 XLM');
    expect(screen.getByTestId('usdc-quote').textContent, 'the two fees are not added up').not.toContain('0.00003');
    await press('usdc-convert');
    await screen.findByTestId('usdc-converted');
    expect(screen.getByTestId('usdc-next-fee')).toHaveTextContent('about 0.00002 XLM');
    expect(screen.getByTestId('usdc-converted')).toHaveTextContent('This is an estimate: the fee is read again when the payment is prepared, and your wallet shows the one that is paid.');
  });

  it("the amount named when XLM for the fees is missing is said to be an estimate too: it counts the second approval's fee", async () => {
    api({ [QUOTE]: refusal(422, 'insufficient_fee_balance', { neededAtomic: '200' }) });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(
      'Your wallet does not have enough XLM available for the network fees: the two approvals need about 0.00002 XLM between them. Add XLM to your wallet, then ask for a quote again. Your event is unchanged.',
    );
  });

  it("the deposit's fee is checked against its own prepare's answer, never against the card's estimate: a higher one than estimated is still paid, a higher one than stated is not signed", async () => {
    const converted = fundingWith({ attempt: CONVERTED('c'.repeat(64), { depositNetworkFeeAtomic: '100' }) });
    const dearer = depositXdr('300');
    const stating = (fee: string) => {
      const answer = reservedDeposit(dearer);
      return { body: { ...answer.body, deposit: { ...answer.body.deposit, networkFeeAtomic: fee } } };
    };
    api({ [FUNDING]: { body: { funding: converted } }, [PREPARE]: stating('300') });
    show(converted);
    await press('usdc-resume-funding');
    await waitFor(() => expect(mocks.submitTransaction).toHaveBeenCalledTimes(1));
    cleanup();
    storePendingDeposit('proj_1', null);
    sessionStorage.clear();
    mocks.wallet.signXdr.mockClear();
    api({ [FUNDING]: { body: { funding: converted } }, [PREPARE]: stating('100') });
    show(converted);
    await press('usdc-resume-funding');
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('carries a higher network fee than NovaGift stated');
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  // 9007199254740993 is 2^53 + 1: read as a floating-point number anywhere on the way, it becomes 9007199254740992.
  it('every amount on the card is the server\'s own to the last stroop, also where a floating-point number would not be', async () => {
    const due = '9007199254740993';
    const estimated = '9007199254740995';
    const most = ((BigInt(estimated) * 10_050n + 9_999n) / 10_000n).toString();
    const base = makeFunding();
    const funding = { ...base, requiredAtomic: due, shortfallAtomic: due, deposit: base.deposit && { ...base.deposit, amountDueAtomic: due } };
    const quoted = makeAttempt('QUOTED', { destAtomic: due, estimatedSourceAtomic: estimated, sendMaxAtomic: most });
    const fetchMock = api({ [QUOTE]: { status: 201, body: { attempt: quoted, funding: fundingWith({}, funding), serverTime: serverTime() } } });
    show(fundingWith({}, funding));
    await getQuote();
    expect(requestsOf(fetchMock).find((r) => r.key === QUOTE)?.body).toMatchObject({ expectedDueAtomic: due });
    const plain = (testId: string) => (screen.getByTestId(testId).textContent ?? '').replace(/[,\s]/g, '');
    expect(plain('usdc-receive')).toContain('900719925.4740993XLM');
    expect(plain('usdc-estimate')).toContain('900719925.4740995USDC');
    expect(most).toBe('9052235251014700');
    expect(plain('usdc-max')).toContain('905223525.1014700USDC');
    // ceil(9007199254740995 x 10^7 / 9007199254740993) = 10000001 stroops: just above 1, so never shown as 1.0000000.
    expect(plain('usdc-rate')).toContain('1.0000001USDCfor1XLM');
  });

  it('rates are computed in whole stroops and rounded up, never down', () => {
    expect(rateUpAtomic('12000000', '60000000')).toBe(2000000n);
    expect(rateUpAtomic('12000001', '60000000')).toBe(2000001n);
    expect(rateUpAtomic('1', '9223372036854775807')).toBe(1n);
    expect(rateUpAtomic('9223372036854775807', '1')).toBe(92233720368547758070000000n);
    expect(formatRate('12060000', '60000000')).toBe('0.2010000 USDC for 1 XLM');
    expect(() => rateUpAtomic('1', '0')).toThrow();
  });

  it("the countdown starts from the server's time, not this device's, and runs down with the time that passes here", async () => {
    // The server's business clock in these answers is a day behind this device's: by the device's own clock the
    // quote would have expired long ago.
    expect(Date.now()).toBeGreaterThan(Date.parse(EXPIRES_AT));
    api({ [QUOTE]: quoteAnswer() });
    show();
    await getQuote();
    expect(screen.getByTestId('usdc-countdown')).toHaveTextContent('Quote expires in 30 seconds');
    const then = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(then + 10_000);
    await waitFor(() => expect(screen.getByTestId('usdc-countdown')).toHaveTextContent('Quote expires in 20 seconds'));
    // In its last seconds it is shown as expired, and Convert in my wallet can no longer be pressed.
    vi.setSystemTime(then + 27_000);
    await screen.findByTestId('usdc-quote-expired');
    expect(screen.getByTestId('usdc-convert')).toBeDisabled();
    expect(SERVER_NOW < EXPIRES_AT).toBe(true);
  });
});

it("a slow answer costs the quote its time: the countdown runs from when the server was asked, also once the page hands the answer back to the card", async () => {
  const at = (seconds: number) => '2026-12-23T12:00:' + String(seconds).padStart(2, '0') + '.000Z';
  api({
    [QUOTE]: () => {
      // The answer takes four seconds to arrive.
      const then = Date.now();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(then + 4_000);
      return { status: 201, body: { attempt: makeAttempt('QUOTED', { quotedAt: at(20), expiresAt: at(50) }), funding: fundingWith({ serverNow: at(20) }), serverTime: serverTime() } };
    },
  });
  show();
  await getQuote();
  // Past the card's next tick or two: the time shown is still the time that is left.
  await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
  expect(screen.getByTestId('usdc-countdown')).toHaveTextContent('Quote expires in 26 seconds');
});

describe('the plain payment never depends on the settings (Serious 4)', () => {
  it.each([
    ['unavailable', { status: 500, body: { error: 'internal_error' } }],
    ['saying USDC funding is off', { body: { network: 'simulated', studioUsdcFunding: false } }],
  ])('settings %s: Fund with wallet still asks deposits/prepare, and the wallet only after it', async (_what, settings) => {
    const payment = depositXdr();
    const fetchMock = api({ [SETTINGS_KEY]: settings, [FUNDING]: { body: { funding: makeFunding() } }, [PREPARE]: reservedDeposit(payment) });
    show(makeFunding());
    await press('fund-with-wallet');
    await waitFor(() => expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, PREPARE, DEPOSITS]);
  });

  it('settings still loading: the same; and with USDC on in the funding answer the choice is there without them, XLM still going through deposits/prepare', async () => {
    const payment = depositXdr();
    const fetchMock = mockApi({
      ['GET /accounts/' + OWNER]: { body: {} },
      [FUNDING]: { body: { funding: fundingWith() } },
      [DEPOSITS]: (body) => ({ body: { deposit: paidWith((body as { txHash: string }).txHash).deposits[0], funding: paidWith((body as { txHash: string }).txHash), alreadyRecorded: false } }),
      [PREPARE]: reservedDeposit(payment),
    });
    // The settings request is never answered.
    const answered = fetchMock.getMockImplementation() as typeof fetch;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith('/api/qr/settings') ? new Promise<Response>(() => {}) : answered(input, init)));
    show();
    await screen.findByTestId('funding-source-usdc');
    await press('fund-with-wallet');
    await waitFor(() => expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, PREPARE, DEPOSITS]);
  });
});

describe('with the server flag off the panel is the base\'s panel', () => {
  /** Everything the panel asks of the network and of the wallet, from opening it to a recorded payment. */
  const journey = async (usdcOption: boolean, payment: ReturnType<typeof depositXdr>) => {
    mocks.wallet.liveAddress.mockClear();
    mocks.wallet.signXdr.mockClear();
    const fetchMock = api({ [FUNDING]: { body: { funding: makeFunding() } }, [PREPARE]: reservedDeposit(payment) });
    const view = show(makeFunding(), { usdcOption });
    await screen.findByTestId('fund-with-wallet');
    const opened = fetchMock.mock.calls.length;
    const markup = view.container.innerHTML;
    await press('fund-with-wallet');
    await waitFor(() => expect(recorded).toHaveBeenCalled());
    const all = fetchMock.mock.calls.map(([input, init]) => ({
      key: (init?.method ?? 'GET') + ' ' + new URL(String(input), 'http://localhost').pathname,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }));
    const result = { all, opened, markup, walletReads: mocks.wallet.liveAddress.mock.calls.length, signatures: mocks.wallet.signXdr.mock.calls.length, stored: Object.keys(sessionStorage).length };
    cleanup();
    recorded.mockReset();
    forgetPaymentLocksForTest();
    sessionStorage.clear();
    storePendingDeposit('proj_1', null);
    return result;
  };

  it('it sends exactly the requests the base\'s panel sends, reads the wallet as often, and shows the same card', async () => {
    // One transaction for both: built twice, a second passing in between would give it another time limit and hash.
    const payment = depositXdr();
    const base = await journey(false, payment);
    const withOption = await journey(true, payment);
    expect(withOption.all).toEqual(base.all);
    expect(withOption.opened).toBe(base.opened);
    expect(withOption.walletReads).toBe(base.walletReads);
    expect(withOption.signatures).toBe(base.signatures);
    expect(withOption.markup).toBe(base.markup);
    expect(withOption.all.some((r) => r.key.includes('/funding/conversions'))).toBe(false);
  });

  it('a funding answer whose conversion says disabled offers no choice either', async () => {
    api({});
    show(fundingWith({ enabled: false, eligible: false, reason: 'disabled', sourceAsset: null }));
    await screen.findByTestId('fund-with-wallet');
    expect(screen.queryByTestId('funding-source-usdc')).toBeNull();
    expect(screen.queryByTestId('usdc-panel')).toBeNull();
  });
});

// Review 10, finding 6. An answer counts only for what it speaks about: this event, this owner, this attempt, this hash.
describe('an answer about something else is no answer', () => {
  const EVIDENCE = /No USDC was spent|No USDC left your wallet|did not go through|did not happen/;
  /** Converts and submits, with these answers of confirm in turn. */
  const submitted = async (swap: ReturnType<typeof swapXdr>, answers: Routes[string][]) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: answers as Routes[string] });
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(keysOf(fetchMock)).toContain(CONFIRM));
    return fetchMock;
  };

  it.each<[string, (hash: string) => ConversionAttempt]>([
    ["another transaction's failure", () => makeAttempt('FAILED', { txHash: 'b'.repeat(64) })],
    ["another attempt's failure", () => makeAttempt('FAILED', { id: 'att_9', txHash: 'b'.repeat(64) })],
    ["another attempt's failure under this hash", (hash) => makeAttempt('FAILED', { id: 'att_9', txHash: hash })],
    ["another transaction's expiry", () => makeAttempt('EXPIRED', { txHash: 'b'.repeat(64) })],
    ['an expiry that names no transaction, for one that was prepared', () => makeAttempt('EXPIRED', { txHash: null, validUntil: null })],
    ["another transaction's success", () => CONVERTED('b'.repeat(64))],
  ])('%s: this conversion is still being checked, and the answer about it then settles it', async (_what, wrong) => {
    const swap = swapXdr();
    await submitted(swap, [confirmed(wrong(swap.hash)), confirmed(wrong(swap.hash)), confirmed(CONVERTED(swap.hash))]);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    expect(document.body.textContent).not.toMatch(EVIDENCE);
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    await screen.findByTestId('usdc-converted');
  });

  it.each<[string, (funding: Funding) => Funding]>([
    ['another event', (funding) => ({ ...funding, eventId: 'evt_other' })],
    ['another owner', (funding) => ({ ...funding, conversion: conversionOf({ ownerWallet: stranger.publicKey() }) })],
  ])('a quote whose funding is about %s is not shown', async (_what, other) => {
    const answer = quoteAnswer();
    api({ [QUOTE]: { ...answer, body: { ...answer.body, funding: other(answer.body.funding) } } });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent("NovaGift's answer about the quote could not be read, so nothing was started. Please try again.");
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
  });

  it('a failure of this transaction that comes with the funding of another event is not believed', async () => {
    const swap = swapXdr();
    const { body } = confirmed(makeAttempt('FAILED', { txHash: swap.hash }));
    api({ [CONFIRM]: { body: { ...body, funding: { ...body.funding, eventId: 'evt_other' } } } });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('the outcome of this conversion is not known yet');
    expect(document.body.textContent).not.toMatch(EVIDENCE);
  });

  it('a further conversion that was not asked for is not shown as a first one, nor a first one as further', async () => {
    const previous = { id: 'att_0', state: 'CONVERTED' as const, destAtomic: '60000000', actualSourceAtomic: '12000000' };
    api({ [QUOTE]: quoteAnswer(makeAttempt('QUOTED', { previous })) });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent("NovaGift's answer about the quote could not be read");
    cleanup();
    api({ [QUOTE]: quoteAnswer(makeAttempt('QUOTED', { id: 'att_2' })) });
    show(fundingWith({ attempt: CONVERTED('c'.repeat(64)) }));
    await press('usdc-convert-again');
    await press('usdc-get-quote');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent("NovaGift's answer about the quote could not be read");
  });

  it('the confirmation names another attempt for the same bytes: nothing is submitted', async () => {
    const swap = swapXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: [preparedConversion(swap), preparedConversion(swap, { id: 'att_9' })] as Routes[string], [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })) });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('was not sent to Stellar by NovaGift: NovaGift no longer stands behind this transaction.');
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it('"already on Stellar" (conversion_settled) about another transaction settles nothing: the ledger is asked about this one', async () => {
    const swap = swapXdr();
    const other = CONVERTED('b'.repeat(64));
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: [preparedConversion(swap), refusal(409, 'conversion_settled', { attempt: other, funding: fundingWith({ attempt: other }) })] as Routes[string], [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })) });
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(keysOf(fetchMock)).toContain(CONFIRM));
    expect(await screen.findByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    expect(screen.queryByTestId('usdc-converted')).toBeNull();
  });

  it('nor when it names another attempt for this transaction', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    const other = CONVERTED(swap.hash, { id: 'att_9' });
    api({ [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt: other, funding: fundingWith({ attempt: other }) }) });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
    await press('usdc-ask-again');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent("NovaGift's answer was not about this conversion, so it is still being checked.");
    expect(screen.queryByTestId('usdc-converted')).toBeNull();
  });

  it.each<[string, Partial<ConversionAttempt>, 'QUOTED' | 'PREPARED']>([
    ['USDC of another issuer', { sourceAsset: { type: 'credit_alphanum4', code: 'USDC', issuer: stranger.publicKey() } }, 'QUOTED'],
    ['another amount than is due', { destAtomic: '60000001' }, 'QUOTED'],
    ['something that is prepared already', {}, 'PREPARED'],
  ])('a quote for %s is not shown', async (_what, over, state) => {
    api({ [QUOTE]: quoteAnswer(makeAttempt(state, over)) });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent("NovaGift's answer about the quote could not be read");
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
  });

  it('asked for again, "already on Stellar" counts for this very transaction only', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    const held = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const other = CONVERTED('b'.repeat(64));
    api({ [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt: other, funding: fundingWith({ attempt: other }) }), [CONFIRM]: confirmed(held) });
    show(fundingWith({ attempt: held }));
    await press('usdc-ask-again');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent("NovaGift's answer was not about this conversion, so it is still being checked.");
    expect(screen.getByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    expect(screen.queryByTestId('usdc-converted')).toBeNull();
    cleanup();
    const landed = CONVERTED(swap.hash);
    api({ [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt: landed, funding: fundingWith({ attempt: landed }) }) });
    show(fundingWith({ attempt: held }));
    await press('usdc-ask-again');
    await screen.findByTestId('usdc-converted');
    expect(mocks.wallet.signXdr).not.toHaveBeenCalled();
  });

  it('Check again that is answered about something else says that this conversion is still being checked', async () => {
    const swap = swapXdr();
    api({ [CONFIRM]: confirmed(makeAttempt('FAILED', { txHash: 'b'.repeat(64) })) });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('NovaGift answered about something else, so the outcome of this conversion is not known yet: it may have happened. Press Check again in a moment to look once more.');
    expect(screen.getByTestId('usdc-checking')).toHaveTextContent(swap.hash);
  });

  it("the event's own funding answer names another owner: its conversion is not shown as this one's", async () => {
    api({});
    show(fundingWith({ ownerWallet: stranger.publicKey(), attempt: CONVERTED('c'.repeat(64)) }));
    await screen.findByTestId('usdc-unreadable');
    expect(screen.queryByTestId('usdc-resume')).toBeNull();
  });
});

// Review 10, finding 8. An answer that comes late acts on nothing: not on the card, the page's cache, the clock or a key.
describe('a late answer', () => {
  const LATER = '2026-12-23T12:00:13.000Z'; // the answers of this file are made at 12:00:00
  const held = (swap: ReturnType<typeof swapXdr>, over: Partial<ConversionAttempt> = {}) => makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil, ...over });
  const failed = (swap: ReturnType<typeof swapXdr>) => makeAttempt('FAILED', { txHash: swap.hash, failureCode: 'op_over_source_max' });
  /** The card of a prepared conversion, whose own first look is on its way. */
  const looking = async (swap: ReturnType<typeof swapXdr>, routes: Routes) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = api(routes);
    const release = hold(fetchMock, CONFIRM);
    show(fundingWith({ attempt: held(swap) }));
    await screen.findByTestId('usdc-checking');
    await act(() => vi.advanceTimersByTimeAsync(3200));
    expect(keysSent(fetchMock, CONFIRM)).toHaveLength(1);
    return { fetchMock, release };
  };

  it('a quote answered after the page has read that the event was converted: the conversion stays on the card, and no quote is offered', async () => {
    const fetchMock = api({ [QUOTE]: quoteAnswer() });
    const release = hold(fetchMock, QUOTE);
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    await act(async () => pageReads(fundingWith({ attempt: CONVERTED('c'.repeat(64)), serverNow: LATER })));
    expect(screen.getByTestId('usdc-resume')).toBeInTheDocument();
    await release();
    expect(screen.getByTestId('usdc-resume')).toBeInTheDocument();
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
    expect(handed).not.toHaveBeenCalled();
    expect(readQuoteNote('proj_1')).toBeNull();
  });

  it('a quote answered after the page has read the same event again is still offered, and the older reading in it is not shown', async () => {
    const fetchMock = api({ [QUOTE]: quoteAnswer() });
    const release = hold(fetchMock, QUOTE);
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    await act(async () => pageReads(fundingWith({ serverNow: LATER })));
    await release();
    await screen.findByTestId('usdc-quote');
    expect(handed).not.toHaveBeenCalled();
    expect(screen.getByTestId('usdc-countdown'), "the page's later reading of the clock").toHaveTextContent('Quote expires in 17 seconds');
  });

  it('for a panel that was left, or after the wallet or the session became another: nothing is handed to the page', async () => {
    const fetchMock = api({ [QUOTE]: quoteAnswer() });
    const release = hold(fetchMock, QUOTE);
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    cleanup();
    await release();
    expect(handed).not.toHaveBeenCalled();

    const swap = swapXdr();
    const other = await looking(swap, { [CONFIRM]: confirmed(failed(swap)) });
    mocks.session.wallet = stranger.publicKey();
    await other.release();
    expect(handed).not.toHaveBeenCalled();
  });

  it('about a conversion that is no longer the one on the card says and shows nothing, and leaves the key alone', async () => {
    const swap = swapXdr();
    const { release } = await looking(swap, { [CONFIRM]: confirmed(failed(swap)) });
    const next = swapXdr({ maxTime: limitIn(25) });
    await act(async () => pageReads(fundingWith({ attempt: held(next, { id: 'att_2' }), serverNow: LATER })));
    sessionStorage.setItem(KEPT, 'the-key-of-the-second');
    await release();
    expect(screen.getByTestId('usdc-checking')).toHaveTextContent(next.hash);
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
    expect(sessionStorage.getItem(KEPT)).toBe('the-key-of-the-second');
    expect(handed).not.toHaveBeenCalled();
  });

  it('that the conversion succeeded, when the payment after it has been prepared: the key of that payment stays', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    const landed = CONVERTED(swap.hash);
    const { fetchMock, release } = await looking(swap, { [CONFIRM]: confirmed(landed), [FUNDING]: { body: { funding: fundingWith({ attempt: landed }) } }, [PREPARE]: reservedDeposit(depositXdr()) });
    await press('usdc-check-again');
    await screen.findByTestId('usdc-converted');
    mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');
    await press('usdc-fund-event');
    const [key] = keysSent(fetchMock, PREPARE);
    expect(sessionStorage.getItem(KEPT)).toBe(key);
    await press('usdc-finish-later');
    await release();
    expect(sessionStorage.getItem(KEPT)).toBe(key);
    expect(screen.queryByTestId('usdc-converted'), 'said once: a card put away stays away').toBeNull();
  });

  it('the same, when the page had read the success and the payment was prepared with the key the conversion had', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    const landed = CONVERTED(swap.hash);
    const converted = fundingWith({ attempt: landed, serverNow: LATER });
    const { fetchMock, release } = await looking(swap, { [CONFIRM]: confirmed(landed), [FUNDING]: { body: { funding: converted } }, [PREPARE]: reservedDeposit(depositXdr()) });
    await act(async () => pageReads(converted));
    mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');
    await press('usdc-resume-funding');
    const [key] = keysSent(fetchMock, PREPARE);
    await release();
    expect(sessionStorage.getItem(KEPT)).toBe(key);
  });

  it('about an earlier conversion, once a new quote is on the card or a payment is being made, is not said beside it', async () => {
    const swap = swapXdr();
    const first = await looking(swap, { [CONFIRM]: confirmed(failed(swap)), [QUOTE]: quoteAnswer(makeAttempt('QUOTED', { id: 'att_2' })) });
    await act(async () => pageReads(fundingWith({ serverNow: LATER })));
    await getQuote();
    await first.release();
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
    expect(screen.getByTestId('usdc-quote')).toBeInTheDocument();
    cleanup();

    const second = await looking(swap, { [CONFIRM]: confirmed(failed(swap)), [PREPARE]: reservedDeposit(depositXdr()) });
    await act(async () => pageReads(fundingWith({ serverNow: LATER })));
    mocks.wallet.signXdr.mockImplementation(() => new Promise(() => {}));
    await press('funding-source-xlm');
    await press('fund-with-wallet');
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalled());
    await second.release();
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
  });

  // Second pass of the browser review, findings 5 and 8.
  it('that recorded an earlier payment, when the page has read a newer state: its funding does not go to the page, which reads again', async () => {
    const swap = swapXdr();
    const part = makeFunding({ funded: 1 });
    const fetchMock = api({ [QUOTE]: refusal(409, 'funding_changed', { recorded: 1, funding: fundingWith({}, part) }) });
    const release = hold(fetchMock, QUOTE);
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    await act(async () => pageReads(fundingWith({ attempt: held(swap), serverNow: LATER }, part)));
    await release();
    expect(screen.getByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    await waitFor(() => expect(recorded).toHaveBeenCalledWith(undefined));
  });

  it('a reading of the page that was made before what the card shows does not take a conversion off it: it is asked about until it is settled', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const swap = swapXdr();
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(CONVERTED(swap.hash)) });
    const release = hold(fetchMock, PREPARE_CONVERSION, 2);
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(keysSent(fetchMock, PREPARE_CONVERSION)).toHaveLength(2));
    await act(async () => pageReads(fundingWith({ serverNow: '2026-12-23T11:59:58.000Z' })));
    expect(screen.getByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    await release();
    await screen.findByTestId('usdc-converted');
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
  });

  it("but a server whose clock was set back is believed: that is no late reading", async () => {
    const swap = swapXdr();
    api({});
    show(fundingWith({ attempt: held(swap) }));
    await screen.findByTestId('usdc-checking');
    await act(async () => pageReads(fundingWith({ serverNow: '2026-12-23T11:50:00.000Z' })));
    expect(screen.queryByTestId('usdc-checking')).toBeNull();
  });

  it('a quote for a further conversion carries its own warning, whatever the card has read about the earlier one since', async () => {
    const previous = { id: 'att_1', state: 'CONVERTED' as const, destAtomic: '60000000', actualSourceAtomic: '12000000' };
    api({ [QUOTE]: quoteAnswer(makeAttempt('QUOTED', { id: 'att_2', previous })) });
    show(fundingWith({ attempt: CONVERTED('c'.repeat(64)) }));
    await press('usdc-convert-again');
    await press('usdc-get-quote');
    await screen.findByTestId('usdc-quote');
    await act(async () => pageReads(fundingWith({ serverNow: '2026-12-23T12:00:01.000Z' })));
    expect(screen.getByTestId('usdc-quote')).toBeInTheDocument();
    expect(screen.getByTestId('usdc-previous')).toHaveTextContent('This is a further conversion: approving it spends USDC once more.');
  });

  it('that a conversion failed, after a payment was prepared with the same key, or under a new one: neither key is removed', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    const first = await looking(swap, { [CONFIRM]: confirmed(failed(swap)), [PREPARE]: reservedDeposit(depositXdr()) });
    await act(async () => pageReads(fundingWith({ serverNow: LATER })));
    mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');
    await press('funding-source-xlm');
    await press('fund-with-wallet');
    expect(sessionStorage.getItem(KEPT)).toBe('kept-by-this-tab-0001');
    await first.release();
    expect(sessionStorage.getItem(KEPT)).toBe('kept-by-this-tab-0001');
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
    cleanup();

    const fetchMock = api({ [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(CONVERTED(swap.hash)) });
    const release = hold(fetchMock, CONFIRM);
    show(fundingWith({ attempt: held(swap) }));
    await press('usdc-ask-again'); // from here the card holds the key itself
    await waitFor(() => expect(keysSent(fetchMock, CONFIRM)).toEqual(['kept-by-this-tab-0001']));
    sessionStorage.setItem(KEPT, 'another-reservation-1');
    await release();
    await screen.findByTestId('usdc-converted');
    expect(sessionStorage.getItem(KEPT)).toBe('another-reservation-1');
  });

  it('of two answers made at the same moment, the one that was asked for later stays', async () => {
    const swap = swapXdr();
    const part = (funded: number) => ({ body: { ...confirmed(held(swap)).body, funding: fundingWith({ attempt: held(swap) }, makeFunding({ funded })) } });
    const { release } = await looking(swap, { [CONFIRM]: [part(1), part(2)] as Routes[string] });
    // The answers are handed out as they are released: the held one is the second made here, and the first asked for.
    await press('usdc-check-again');
    await waitFor(() => expect(handed).toHaveBeenCalledTimes(1));
    await release();
    expect(handed).toHaveBeenCalledTimes(1);
  });

  it('that a conversion is settled deletes the key it was asked about with, and no other', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    const { release } = await looking(swap, { [CONFIRM]: confirmed(CONVERTED(swap.hash)) });
    sessionStorage.setItem(KEPT, 'another-reservation-1');
    await release();
    await screen.findByTestId('usdc-converted');
    expect(sessionStorage.getItem(KEPT)).toBe('another-reservation-1');
  });

  it('to the repeated question for a quote after a reload, once the session has become another: the quote is not shown', async () => {
    noteQuote('proj_1', { key: 'usdc-quote-key-0001', owner: OWNER, dueAtomic: '60000000', issuer: USDC_ISSUER, attemptId: 'att_1', expiresAt: EXPIRES_AT });
    const fetchMock = api({ [QUOTE]: quoteAnswer() });
    const release = hold(fetchMock, QUOTE);
    show();
    await waitFor(() => expect(keysSent(fetchMock, QUOTE)).toHaveLength(1));
    mocks.session.wallet = stranger.publicKey();
    await release();
    mocks.session.wallet = OWNER;
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
  });

  it("does not set the server's clock: a later reading of it stays", async () => {
    const swap = swapXdr({ maxTime: limitIn(29) });
    const prepared = confirmed(held(swap));
    const { release } = await looking(swap, { [CONFIRM]: () => ({ body: { ...prepared.body, serverTime: serverTime() } }) });
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-ask-again')).toBeEnabled();
    // 14 seconds on its way: read as if it had been made when it was asked for, it would put the server 14 seconds ahead.
    await act(() => vi.advanceTimersByTimeAsync(14_000));
    await release();
    await act(async () => pageReads(fundingWith({ attempt: held(swap), serverNow: '2026-12-23T12:00:17.000Z' })));
    expect(screen.getByTestId('usdc-ask-again')).toBeEnabled();
  });

  it('funding that a refusal carries, or that is read because of one, is held to the same: another event is never shown', async () => {
    const strangeEvent = { ...fundingWith({}, makeFunding({ funded: 6 })), eventId: 'evt_other' };
    for (const [answer, own] of [
      [refusal(409, 'nothing_due', { funding: strangeEvent }), fundingWith()],
      [refusal(409, 'conversion_awaiting_deposit'), strangeEvent],
    ] as const) {
      api({ [QUOTE]: answer, [FUNDING]: { body: { funding: own } } });
      show();
      await chooseUsdc();
      await press('usdc-get-quote');
      await screen.findByTestId(own.eventId === 'evt_other' ? 'usdc-state-unknown' : 'usdc-refusal');
      expect(handed).not.toHaveBeenCalledWith(expect.objectContaining({ eventId: 'evt_other' }));
      cleanup();
    }
    // Nor does it go to the page with the news that an earlier payment was recorded: the page reads its own.
    api({ [QUOTE]: refusal(409, 'nothing_due', { funding: strangeEvent, recorded: 1 }) });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    await waitFor(() => expect(recorded).toHaveBeenCalledTimes(1));
    expect(recorded).toHaveBeenCalledWith(undefined);
    cleanup();
    const swap = swapXdr();
    api({ [PREPARE_CONVERSION]: refusal(409, 'nothing_due', { funding: strangeEvent }), [CONFIRM]: { body: { ...confirmed(held(swap)).body, funding: strangeEvent } } });
    show(fundingWith({ attempt: held(swap) }));
    await press('usdc-ask-again');
    await screen.findByTestId('usdc-refusal');
    expect(handed).not.toHaveBeenCalledWith(expect.objectContaining({ eventId: 'evt_other' }));
  });
});

// Review 10, finding 10. A preparation whose answer is lost may have reserved the conversion all the same.
describe('it is not known whether a conversion was prepared', () => {
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const UNREACHABLE = refusal(503, 'horizon_unavailable');
  /** Converts, and the answer to the preparation does not arrive (the connection is lost). */
  const convertUnanswered = async (routes: Routes) => {
    const fetchMock = api({ [QUOTE]: quoteAnswer(), ...routes });
    const answered = fetchMock.getMockImplementation() as typeof fetch;
    let lost = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/att_1/prepare') && ++lost === 1 ? Promise.reject(new TypeError('Failed to fetch')) : answered(input, init),
    );
    show();
    await getQuote();
    await press('usdc-convert');
    return fetchMock;
  };
  const beingChecked = async () => {
    expect(await screen.findByTestId('usdc-state-unknown')).toHaveTextContent(
      'NovaGift could not find out yet whether a conversion is prepared for this event, so that is being checked. This page did not ask your wallet for one. Until it is known, no new quote is offered here.',
    );
    for (const id of ['usdc-get-quote', 'usdc-convert', 'usdc-quote', 'funding-source-usdc', 'fund-with-wallet']) expect(screen.queryByTestId(id), id).toBeNull();
    await waitFor(() => expect(screen.getByTestId('usdc-check-again')).toBeEnabled());
    nothingSigned();
  };

  it('the server had prepared it: it is asked about that conversion, and the conversion is on the card, to be checked or approved', async () => {
    const swap = swapXdr();
    const attempt = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const fetchMock = await convertUnanswered({ [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: [confirmed(attempt), confirmed(CONVERTED(swap.hash))] as Routes[string] });
    expect(await screen.findByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    expect(screen.getByTestId('usdc-refusal')).toHaveTextContent("NovaGift's answer did not arrive or could not be used, so your wallet was not asked. What NovaGift has prepared for this event is shown here.");
    nothingSigned();
    await press('usdc-ask-again');
    await screen.findByTestId('usdc-converted');
    const keys = keysSent(fetchMock, PREPARE_CONVERSION);
    expect(new Set(keys).size, 'one key').toBe(1);
  });

  it('that cannot be found out either: it is being checked, by itself too, and no new quote is offered', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const swap = swapXdr();
    const attempt = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const fetchMock = await convertUnanswered({ [CONFIRM]: [UNREACHABLE, UNREACHABLE, confirmed(attempt)] as Routes[string] });
    await beingChecked();
    expect(readQuoteNote('proj_1')).toBeNull();
    await press('usdc-check-again');
    await waitFor(() => expect(keysSent(fetchMock, CONFIRM)).toHaveLength(2));
    await beingChecked();
    expect(screen.getByTestId('usdc-refusal')).toHaveTextContent('NovaGift could not read Stellar, so it is not known yet whether a conversion was prepared for this event. Press Check again in a moment to look once more.');
    await wait(5200);
    expect(await screen.findByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    expect(screen.queryByTestId('usdc-state-unknown')).toBeNull();
  });

  it('it is only a quote so far: that can still change while the quote is live, so it is asked until the quote is over, and then a new one is offered', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = await convertUnanswered({ [CONFIRM]: [confirmed(QUOTED), confirmed(QUOTED), confirmed(makeAttempt('EXPIRED', { txHash: null, validUntil: null }))] as Routes[string] });
    await beingChecked();
    await wait(3100);
    expect(keysSent(fetchMock, CONFIRM)).toHaveLength(2);
    await beingChecked();
    await wait(5100);
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent('No conversion was prepared, and your wallet was not asked for one. You can get a new quote or pay with XLM.');
    expect(screen.getByTestId('usdc-get-quote')).toBeEnabled();
    expect(screen.queryByTestId('usdc-state-unknown')).toBeNull();
    nothingSigned();
  });

  it.each<[string, Routes[string]]>([
    ['a failure of the server that says nothing (500)', refusal(500, 'internal_server_error')],
    ['quote_expired, which the server also says after it has prepared the conversion', refusal(409, 'quote_expired')],
    ['an answer that is not about the quote', preparedConversion(swapXdr(), { networkFeeAtomic: '101' })],
  ])('the preparation is answered with %s: the conversion it was asked for is looked at', async (_what, answer) => {
    const swap = swapXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: answer, [CONFIRM]: [UNREACHABLE, confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }))] as Routes[string] });
    show();
    await getQuote();
    await press('usdc-convert');
    await beingChecked();
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    nothingSigned();
  });

  it('for a further conversion too: the earlier one on the card is no answer about it', async () => {
    const swap = swapXdr();
    const previous = { id: 'att_0', state: 'CONVERTED' as const, destAtomic: '60000000', actualSourceAtomic: '12000000' };
    const earlier = fundingWith({ attempt: CONVERTED('c'.repeat(64), { id: 'att_0' }) });
    const answer = quoteAnswer(makeAttempt('QUOTED', { previous }));
    api({
      [QUOTE]: { ...answer, body: { ...answer.body, funding: earlier } },
      [PREPARE_CONVERSION]: refusal(500, 'internal_server_error'),
      [CONFIRM]: [UNREACHABLE, confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil, previous }))] as Routes[string],
    });
    show(earlier);
    await press('usdc-convert-again');
    await press('usdc-get-quote');
    await press('usdc-convert');
    await beingChecked();
    expect(screen.queryByTestId('usdc-resume')).toBeNull();
    await act(async () => pageReads({ ...earlier, conversion: conversionOf({ attempt: CONVERTED('c'.repeat(64), { id: 'att_0' }), serverNow: '2026-12-23T12:00:02.000Z' }) }));
    await beingChecked();
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    expect(screen.getByTestId('usdc-previous')).toBeInTheDocument();
  });

  it.each([
    ['another window has prepared one (conversion_pending)', refusal(409, 'conversion_pending', { attempt: makeAttempt('PREPARED') })],
    ['one has been converted (conversion_awaiting_deposit)', refusal(409, 'conversion_awaiting_deposit')],
  ])('%s, and the event cannot be read: the same, at the quote and at the preparation', async (_what, answer) => {
    api({ [QUOTE]: [quoteAnswer(), answer] as Routes[string], [PREPARE_CONVERSION]: answer, [FUNDING]: UNREACHABLE });
    show();
    await getQuote();
    await press('usdc-convert');
    await beingChecked();
    cleanup();
    api({ [QUOTE]: answer, [FUNDING]: UNREACHABLE });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    await beingChecked();
    cleanup();
    // Converting again: the earlier conversion on the card does not say what is in the way.
    api({ [QUOTE]: answer, [FUNDING]: [UNREACHABLE, UNREACHABLE, { body: { funding: fundingWith({ serverNow: '2026-12-23T12:00:02.000Z' }) } }] as Routes[string] });
    show(fundingWith({ attempt: CONVERTED('c'.repeat(64)) }));
    await press('usdc-convert-again');
    await press('usdc-get-quote');
    await beingChecked();
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('NovaGift could not be reached, so this is still being checked.');
    await beingChecked();
    await press('usdc-check-again');
    await waitFor(() => expect(screen.queryByTestId('usdc-state-unknown')).toBeNull());
  });

  it('it stays on the card of an event that ends, until it is known', async () => {
    const swap = swapXdr();
    await convertUnanswered({ [CONFIRM]: UNREACHABLE });
    await beingChecked();
    await act(async () => endEvent());
    expect(screen.getByTestId('usdc-state-unknown')).toBeInTheDocument();
    await act(async () => pageReads(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }), serverNow: '2026-12-23T12:00:13.000Z' })));
    expect(screen.queryByTestId('usdc-state-unknown')).toBeNull();
    expect(screen.getByTestId('usdc-checking')).toHaveTextContent(swap.hash);
  });

  // Second pass of the browser review, finding 7.
  it('a settlement that names another transaction than the one the page has read of meanwhile is not believed', async () => {
    const swap = swapXdr();
    const attempt = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const other = makeAttempt('FAILED', { txHash: 'b'.repeat(64) });
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt: other, funding: fundingWith() }), [CONFIRM]: [confirmed(other), confirmed(attempt)] as Routes[string] });
    const release = hold(fetchMock, PREPARE_CONVERSION);
    show();
    await getQuote();
    await press('usdc-convert');
    await act(async () => pageReads(fundingWith({ attempt, serverNow: '2026-12-23T12:00:01.000Z' })));
    await release();
    expect(screen.getByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    expect(document.body.textContent).not.toMatch(/No USDC was spent/);
  });

  it('it was prepared and is on Stellar already (conversion_settled to the first question): that is what the card shows', async () => {
    const swap = swapXdr();
    const landed = CONVERTED(swap.hash);
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt: landed, funding: fundingWith({ attempt: landed }) }) });
    show();
    await getQuote();
    await press('usdc-convert');
    await screen.findByTestId('usdc-converted');
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
    nothingSigned();
  });

  it('after the submission nothing is held: the payment lock is free and Check again can be pressed, however long NovaGift takes to say what happened', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const swap = swapXdr();
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap) });
    const answered = fetchMock.getMockImplementation() as typeof fetch;
    let settled = false;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/confirm') ? (settled ? Promise.resolve(new Response(JSON.stringify(confirmed(CONVERTED(swap.hash)).body), { status: 200 })) : new Promise<Response>(() => {})) : answered(input, init),
    );
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(mocks.submitTransaction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(keysSent(fetchMock, CONFIRM)).toHaveLength(1));
    expect(await withPaymentLock('proj_1', OWNER, async () => 'free')).toBe('free');
    expect(screen.getByTestId('usdc-check-again')).toBeEnabled();
    settled = true;
    await press('usdc-check-again');
    await screen.findByTestId('usdc-converted');
  });

  it('the first looks after a submission are close together: at once, then every two seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const swap = swapXdr();
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })) });
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(keysSent(fetchMock, CONFIRM)).toHaveLength(1));
    await wait(4100);
    expect(keysSent(fetchMock, CONFIRM)).toHaveLength(3);
  });
});

// Review 10, finding 11. A sentence about money belongs to one conversion in one state.
describe('what is said about a conversion goes when the card moves on', () => {
  const LATER = '2026-12-23T12:00:13.000Z';
  const prepared = (swap: ReturnType<typeof swapXdr>) => makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });

  it('that a conversion failed and spent nothing: not beside a later one, nor again after that', async () => {
    const swap = swapXdr();
    api({ [CONFIRM]: confirmed(makeAttempt('FAILED', { txHash: swap.hash })) });
    show(fundingWith({ attempt: prepared(swap) }));
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent('No USDC was spent');
    await act(async () => pageReads(fundingWith({ serverNow: '2026-12-23T12:00:05.000Z' })));
    expect(screen.getByTestId('usdc-notice'), 'the same event, read again').toHaveTextContent('No USDC was spent');
    await act(async () => pageReads(fundingWith({ attempt: CONVERTED('b'.repeat(64), { id: 'att_2' }), serverNow: LATER })));
    expect(screen.getByTestId('usdc-resume')).toBeInTheDocument();
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
    await act(async () => pageReads(fundingWith({ serverNow: '2026-12-23T12:00:20.000Z' })));
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
  });

  it('that a conversion failed and spent nothing, in an answer whose funding already holds the next one: not beside that one', async () => {
    const swap = swapXdr();
    const next = makeAttempt('PREPARED', { id: 'att_2', txHash: 'e'.repeat(64) });
    api({ [CONFIRM]: { body: { attempt: makeAttempt('FAILED', { txHash: swap.hash }), funding: fundingWith({ attempt: next, serverNow: LATER }), serverTime: serverTime() } } });
    show(fundingWith({ attempt: prepared(swap) }));
    await press('usdc-check-again');
    await waitFor(() => expect(screen.getByTestId('usdc-checking')).toHaveTextContent('e'.repeat(64)));
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
  });

  it('what one way of paying said goes when the other begins: a declined payment at the next quote, a failed conversion at the next payment', async () => {
    const converted = fundingWith({ attempt: CONVERTED('c'.repeat(64)) });
    api({ [FUNDING]: { body: { funding: converted } }, [PREPARE]: reservedDeposit(depositXdr()), [QUOTE]: quoteAnswer(makeAttempt('QUOTED', { id: 'att_2' })) });
    show(converted);
    mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');
    await press('usdc-resume-funding');
    const DECLINED = 'You declined the payment in your wallet, so nothing was sent.';
    await screen.findByText(DECLINED);
    await press('usdc-convert-again');
    await press('usdc-get-quote');
    expect(screen.queryByText(DECLINED)).toBeNull();
    cleanup();

    const swap = swapXdr();
    api({ [CONFIRM]: confirmed(makeAttempt('FAILED', { txHash: swap.hash })), [PREPARE]: reservedDeposit(depositXdr()) });
    show(fundingWith({ attempt: prepared(swap) }));
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent('No USDC was spent');
    mocks.wallet.signXdr.mockImplementation(() => new Promise(() => {}));
    await press('funding-source-xlm');
    await press('fund-with-wallet');
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
  });

  it('that nothing was sent from this page, or that an approval was not used: not once the conversion has succeeded', async () => {
    const swap = swapXdr();
    const succeeded = fundingWith({ attempt: CONVERTED(swap.hash), serverNow: LATER });
    mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(prepared(swap)) });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent('You declined in your wallet, so nothing was sent from this page.');
    await act(async () => pageReads(succeeded));
    expect(screen.getByTestId('usdc-resume')).toBeInTheDocument();
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
    cleanup();

    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: [preparedConversion(swap), refusal(503, 'horizon_unavailable')] as Routes[string], [CONFIRM]: confirmed(prepared(swap)) });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('was not sent to Stellar by NovaGift');
    await act(async () => pageReads(succeeded));
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
  });
});

it('a conversion that succeeds as the event ends keeps its receipt on the closed card, and nothing is offered', async () => {
  const swap = swapXdr();
  const held = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
  const fetchMock = api({ [CONFIRM]: confirmed(CONVERTED(swap.hash, { actualSourceAtomic: '11990000' })) });
  const release = hold(fetchMock, CONFIRM);
  show(fundingWith({ attempt: held }));
  await press('usdc-check-again');
  await act(async () => endEvent());
  await release();
  const receipt = await screen.findByTestId('usdc-receipt');
  expect(receipt).toHaveTextContent('6 XLM arrived in your wallet.');
  expect(receipt).toHaveTextContent('You converted USDC into 6 XLM for this event. The event takes no more funding, and the XLM is yours.');
  expect(screen.getByTestId('usdc-spent')).toHaveTextContent('1.1990000 USDC');
  expect(screen.getByTestId('usdc-tx')).toHaveTextContent(swap.hash);
  for (const id of ['usdc-fund-event', 'usdc-resume-funding', 'usdc-convert-again', 'usdc-finish-later', 'usdc-check-again', 'funding-source-usdc']) expect(screen.queryByTestId(id), id).toBeNull();
  expect(screen.getByTestId('funding-closed')).toBeInTheDocument();
});

// Second pass of the browser review, finding 3: the same payment is said only of the same payment.
describe('a payment prepared after the conversion, and what the wallet would be asked for now', () => {
  const waiting = (amountAtomic: string, seconds: number, funded = 0) =>
    fundingWith({ attempt: CONVERTED('c'.repeat(64), { deposit: { state: 'PREPARED', amountAtomic, validUntil: new Date(Date.now() + seconds * 1000).toISOString() } }), reason: 'unresolved_attempt', eligible: false }, makeFunding({ funded }));
  const SAME = 'as long as it is open, pressing Fund event asks your wallet for this same payment again, not for a second one.';

  it('inside its time limit and for what is due: the same payment', async () => {
    api({});
    show(waiting('60000000', 60));
    expect(await screen.findByTestId('usdc-checking-deposit')).toHaveTextContent(SAME);
    expect(screen.getByTestId('usdc-deposit-amount')).toHaveTextContent('6 XLM');
    expect(screen.getByTestId('usdc-fund-event')).toBeEnabled();
  });

  it('past its time limit: the card says that its time is over and what is due now, and the wallet is asked for that', async () => {
    const tx = new TransactionBuilder(new Account(OWNER, '45'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: DISTRIBUTION, asset: Asset.native(), amount: '3' }))
      .addMemo(Memo.text(MEMO))
      .setTimeout(120)
      .build();
    const built = { xdr: tx.toXDR(), hash: tx.hash().toString('hex'), validUntil: new Date(Number(tx.timeBounds?.maxTime) * 1000).toISOString() };
    const reserved = reservedDeposit(built);
    const part = makeFunding({ funded: 3 });
    const current = waiting('60000000', -20, 3);
    api({ [FUNDING]: { body: { funding: current } }, [PREPARE]: { body: { ...reserved.body, funding: part, attempt: { ...reserved.body.attempt, amountAtomic: '30000000' }, deposit: { ...reserved.body.deposit, amountAtomic: '30000000' } } } });
    show(current);
    const card = await screen.findByTestId('usdc-checking-deposit');
    expect(card, 'by this device alone it is not known to have passed').toHaveTextContent('Its time limit is ' + withStop(new Date(Date.parse(current.conversion?.attempt?.deposit?.validUntil ?? '')).toLocaleTimeString()) + ' If it has not reached Stellar by then, it can no longer happen and you can resume funding.');
    expect(card).not.toHaveTextContent('has passed');
    expect(card).toHaveTextContent('3 XLM is due now. Fund event has NovaGift look for the earlier payment first, and then asks your wallet for a new payment of 3 XLM.');
    expect(card.textContent).not.toMatch(/same payment|This is what is due now/);
    mocks.wallet.signXdr.mockImplementation(() => new Promise(() => {}));
    await press('usdc-fund-event');
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
    expect(mocks.wallet.signXdr.mock.calls[0][0]).toBe(built.xdr);
    expect(card).toHaveTextContent('Open your wallet and approve one payment of 3 XLM to fund the event.');
  });

  it("past its time limit by the server's own time: then the card says that it has passed", async () => {
    const swap = swapXdr();
    const past = new Date(Date.now() - 20_000).toISOString();
    const converted = CONVERTED(swap.hash, { deposit: { state: 'PREPARED', amountAtomic: '60000000', validUntil: past } });
    api({ [CONFIRM]: { body: { attempt: converted, funding: fundingWith({ attempt: converted, reason: 'unresolved_attempt', eligible: false }), serverTime: serverTime() } } });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-checking-deposit')).toHaveTextContent('Its time limit, ' + new Date(past).toLocaleTimeString() + ', has passed. If that payment had not reached Stellar by then, it can no longer happen.');
  });

  it('its time runs out while the card is on screen: the words change by themselves, and a press that comes first asks no wallet', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const current = waiting('60000000', 20);
    const fetchMock = api({ [FUNDING]: { body: { funding: current } }, [PREPARE]: reservedDeposit(depositXdr()) });
    show(current);
    const card = await screen.findByTestId('usdc-checking-deposit');
    expect(card).toHaveTextContent(SAME);
    vi.setSystemTime(Date.now() + 21_000); // the page has not been drawn again yet
    await press('usdc-fund-event');
    expect(card).toHaveTextContent('Fund event has NovaGift look for the earlier payment first');
    expect(keysOf(fetchMock)).toEqual([]);
    cleanup();
    show(waiting('60000000', 5));
    expect(await screen.findByTestId('usdc-checking-deposit')).toHaveTextContent(SAME);
    await act(() => vi.advanceTimersByTimeAsync(5200));
    expect(screen.getByTestId('usdc-checking-deposit')).not.toHaveTextContent('same payment');
  });

  it('inside its time limit, but for another amount than is due now: nothing is offered until it is over', async () => {
    api({});
    show(waiting('60000000', 60, 3));
    const card = await screen.findByTestId('usdc-checking-deposit');
    expect(card).toHaveTextContent('3 XLM is due now, not the 6 XLM of that payment. Press Check again once its time limit has passed.');
    expect(card.textContent).not.toMatch(/same payment/);
    expect(screen.queryByTestId('usdc-fund-event')).toBeNull();
    expect(screen.getByTestId('usdc-check-again')).toBeEnabled();
  });
});

// Review 10, finding 9: another payment covered the event while the one prepared after the conversion is unresolved.
it('a payment prepared after the conversion stays on the card although nothing is due any more, and Check again asks the server about it', async () => {
  sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
  const deposit = { state: 'PREPARED' as const, amountAtomic: '60000000', validUntil: new Date(Date.now() - 60_000).toISOString() };
  const covered = makeFunding({ funded: 6 });
  const waiting = fundingWith({ attempt: CONVERTED('c'.repeat(64), { deposit }), reason: 'unresolved_attempt', eligible: false }, covered);
  const fetchMock = api({
    [RECONCILE]: { body: { funding: covered, recorded: 0, attempt: null, otherProjectId: null, serverTime: serverTime() } },
    [FUNDING]: { body: { funding: fundingWith({ serverNow: '2026-12-23T12:00:13.000Z' }, covered) } },
  });
  show(waiting);
  await screen.findByTestId('usdc-checking-deposit');
  await press('usdc-check-again');
  await waitFor(() => expect(keysSent(fetchMock, RECONCILE)).toEqual(['kept-by-this-tab-0001']));
  await waitFor(() => expect(screen.queryByTestId('usdc-checking-deposit')).toBeNull());
  nothingSigned();
});

// What the server released must be the conversion the organizer was shown and pressed for.
describe('the prepared conversion is not the quote on screen: the wallet is not asked', () => {
  it.each<[string, Partial<ConversionAttempt>]>([
    ['another attempt', { id: 'att_9' }],
    ['a higher maximum', { estimatedSourceAtomic: '12000100', sendMaxAtomic: '12060101' }],
    ['a higher network fee', { networkFeeAtomic: '101' }],
    ['another expiry', { expiresAt: '2026-12-23T12:01:30.000Z' }],
    // Each alone, around the very transaction the organizer agreed to: nothing else would refuse it.
    ['another amount of XLM', { destAtomic: '60000001' }],
    ['a higher maximum for the same estimate', { toleranceBps: 100, sendMaxAtomic: '12120000' }],
    ['another estimate under the same maximum', { estimatedSourceAtomic: '12060000', toleranceBps: 0 }],
    ['USDC of another issuer', { sourceAsset: { type: 'credit_alphanum4', code: 'USDC', issuer: stranger.publicKey() } }],
    ['a further conversion, when the quote was for a first one', { previous: { id: 'att_0', state: 'CONVERTED', destAtomic: '60000000', actualSourceAtomic: '12000000' } }],
  ])('%s', async (_what, over) => {
    const swap = swapXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap, over), [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })) });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent("NovaGift's answer did not arrive or could not be used, so your wallet was not asked. What NovaGift has prepared for this event is shown here.");
    nothingSigned();
  });

  // Review 10, finding 4. The quote was good for 30 seconds: so is what is approved.
  it('a transaction that would be good for longer than the quote: the wallet is not asked, now or again', async () => {
    const swap = swapXdr({ maxTime: limitIn(3600) });
    const attempt = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [FUNDING]: { body: { funding: fundingWith({ attempt }) } }, [CONFIRM]: confirmed(attempt) });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent("NovaGift's answer did not arrive or could not be used, so your wallet was not asked. What NovaGift has prepared for this event is shown here.");
    expect(screen.getByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    nothingSigned();
    await press('usdc-ask-again');
    await screen.findByTestId('usdc-refusal');
    nothingSigned();
  });

  it('a quote that took its time to arrive does not make its own transaction look too long', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = api({
      // Made as it leaves the server, five seconds after it was asked for.
      [QUOTE]: () => ({ status: 201, body: { attempt: makeAttempt('QUOTED', { quotedAt: '2026-12-23T12:00:05.000Z', expiresAt: '2026-12-23T12:00:35.000Z' }), funding: fundingWith({ serverNow: '2026-12-23T12:00:05.000Z' }), serverTime: serverTime() } }),
      [PREPARE_CONVERSION]: () => {
        const swap = swapXdr({ maxTime: limitIn(29) });
        return preparedConversion(swap, { quotedAt: '2026-12-23T12:00:05.000Z', expiresAt: '2026-12-23T12:00:35.000Z' });
      },
    });
    const release = hold(fetchMock, QUOTE);
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await release();
    await press('usdc-convert');
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
  });

  it('asked for again, another transaction for the same conversion: the wallet is not asked', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    api({ [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: 'e'.repeat(64), validUntil: swap.validUntil })) });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: 'e'.repeat(64), validUntil: swap.validUntil }) }));
    await press('usdc-ask-again');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent("NovaGift's answer could not be read, so the outcome of this conversion is not known yet: it may have happened.");
    nothingSigned();
  });

  it('asked for again, the same transaction on other terms than the card shows: the wallet is not asked', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    api({ [PREPARE_CONVERSION]: preparedConversion(swap, { networkFeeAtomic: '101' }) });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
    await press('usdc-ask-again');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent("NovaGift's answer could not be read, so the outcome of this conversion is not known yet: it may have happened.");
    nothingSigned();
  });

  it('asked for again with a later time limit than the one on screen: the wallet is not asked, and the limit on screen does not grow', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr({ maxTime: limitIn(28) });
    const shorter = new Date(limitIn(12) * 1000).toISOString();
    const held = (validUntil: string) => makeAttempt('PREPARED', { txHash: swap.hash, validUntil });
    api({ [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(held(swap.validUntil)) });
    show(fundingWith({ attempt: held(shorter) }));
    const shown = () => screen.getByTestId('usdc-again-until').textContent;
    await screen.findByTestId('usdc-again-until');
    const first = shown();
    await act(async () => pageReads(fundingWith({ attempt: held(swap.validUntil), serverNow: '2026-12-23T12:00:01.000Z' })));
    expect(shown()).toBe(first);
    await press('usdc-ask-again');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent("NovaGift's answer could not be read, so the outcome of this conversion is not known yet: it may have happened.");
    nothingSigned();
  });

  it('the quote ran out while the server prepared: the wallet is not asked, and the card says why', async () => {
    const swap = swapXdr();
    api({
      [QUOTE]: quoteAnswer(),
      [PREPARE_CONVERSION]: () => {
        const then = Date.now();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(then + 31_000);
        return preparedConversion(swap);
      },
      [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })),
    });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('This quote expired before your wallet could be asked, so your wallet was not asked.');
    nothingSigned();
  });
});

// The confirmation is asked for after the wallet signed; until it is here, and good, nothing is submitted.
describe('the confirmation before the submit', () => {
  const LATER = '2026-12-23T12:05:00.000Z'; // the quote's end, moved far away: only the transaction's own limit is near
  const terms = { expiresAt: LATER };
  /** Moves this device's clock while an answer is on its way (or while the wallet is open). */
  const passes = (ms: number) => {
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now + ms);
  };
  const withheld = async () => {
    const refused = await screen.findByTestId('usdc-refusal');
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(mocks.submitTransaction, 'nothing was submitted').not.toHaveBeenCalled();
    return refused;
  };

  it('arrives after the time limit, measured from when the request left: it is not acted on', async () => {
    const swap = swapXdr({ maxTime: limitIn(30) });
    api({
      [QUOTE]: quoteAnswer(makeAttempt('QUOTED', terms)),
      // The confirmation states the server's time as it left the server, and takes 29 seconds to get here.
      [PREPARE_CONVERSION]: [preparedConversion(swap, terms), () => {
        const answer = preparedConversion(swap, terms);
        passes(29_000);
        return answer;
      }] as Routes[string],
      [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil, ...terms })),
    });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await withheld()).toHaveTextContent("Your wallet approved, but the conversion was not sent to Stellar by NovaGift: less than 2 seconds were left before its time limit when it was to be sent.");
  });

  it("states a later server time than this page reckoned (the device's clock was set back while the wallet was open): the server's is believed", async () => {
    const swap = swapXdr({ maxTime: limitIn(30) });
    const real = Date.now();
    mocks.wallet.signXdr.mockImplementation(async (xdr: string) => {
      passes(-60_000);
      return signs(owner)(xdr);
    });
    api({
      [QUOTE]: quoteAnswer(makeAttempt('QUOTED', terms)),
      [PREPARE_CONVERSION]: [preparedConversion(swap, terms), () => ({ body: { ...preparedConversion(swap, terms).body, serverTime: new Date(real + 29_500).toISOString() } })] as Routes[string],
      [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil, ...terms })),
    });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await withheld()).toHaveAttribute('data-code', 'too_late');
  });

  it('the sign-in was replaced while it was asked for, by the same wallet: it was for a sign-in that is over', async () => {
    const swap = swapXdr();
    api({
      [QUOTE]: quoteAnswer(),
      [PREPARE_CONVERSION]: [preparedConversion(swap), () => {
        mocks.session.generation += 1;
        return preparedConversion(swap);
      }] as Routes[string],
      [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })),
    });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await withheld()).toHaveTextContent('was not sent to Stellar by NovaGift: your sign-in ended before NovaGift could confirm it.');
  });

  /** Without the browser's own locks a lease stands in, and a tab that slept can wake to find it taken over (jsdom has none). */
  const takenOver = () => localStorage.setItem('novagift.pay.proj_1.' + OWNER, JSON.stringify({ id: 'another-tab', at: Date.now() }));

  it('the wallet was disconnected while it was asked again, and still names the account: nothing is submitted', async () => {
    const swap = swapXdr();
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })) });
    const release = hold(fetchMock, PREPARE_CONVERSION, 2);
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(keysSent(fetchMock, PREPARE_CONVERSION)).toHaveLength(2));
    mocks.wallet.connected = false;
    await release();
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it('the tab changed hands and came back to the same wallet and session while the wallet was open: nothing is submitted', async () => {
    const swap = swapXdr();
    mocks.wallet.signXdr.mockImplementation(async (xdr: string) => {
      mocks.scope.now += 1;
      return signs(owner)(xdr);
    });
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })) });
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(keysSent(fetchMock, PREPARE_CONVERSION)).toHaveLength(1);
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it('another tab took the payment lock over while the wallet was open: nothing is submitted', async () => {
    const swap = swapXdr();
    mocks.wallet.signXdr.mockImplementation(async (xdr: string) => {
      takenOver();
      return signs(owner)(xdr);
    });
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })) });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await withheld()).toHaveTextContent('was not sent to Stellar by NovaGift: a payment for this event was started in another tab or window of this browser meanwhile.');
    expect(keysSent(fetchMock, PREPARE_CONVERSION), 'the server is not asked for a press that may not go on').toHaveLength(1);
  });

  it('the lock was lost before the wallet: it is not asked, and the page says where the payment is', async () => {
    const swap = swapXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: () => { takenOver(); return preparedConversion(swap); }, [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })) });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('A payment for this project is in progress in another tab or window of this browser, so your wallet was not asked here. Finish or cancel it there first; it will not be paid twice.');
    nothingSigned();
  });
});

// The wallet app can move to another account while the server prepares, without a word to any page.
it('the account is read from the wallet once more right before it is asked: moved on during the preparation, the wallet is not asked', async () => {
  const swap = swapXdr();
  try {
    api({
      [QUOTE]: quoteAnswer(),
      [PREPARE_CONVERSION]: () => {
        mocks.wallet.liveAddress.mockImplementation(async () => stranger.publicKey()); // the store still says the owner
        return preparedConversion(swap);
      },
    });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-account-changed')).toHaveTextContent('Your wallet was not asked.');
    nothingSigned();
  } finally {
    mocks.wallet.liveAddress.mockImplementation(async () => mocks.wallet.publicKey);
  }
});

// The panel that asked can be gone when the wallet answers (another page of the app was opened).
describe('the panel is left while the wallet is open', () => {
  const LEFT = 'You left this page while your wallet was open for a conversion, or before NovaGift could confirm it, so it was not sent to Stellar by NovaGift. If your wallet sent it by itself, NovaGift finds it: it keeps checking Stellar for this conversion.';
  const waiting = async () => {
    const swap = swapXdr();
    let approve: () => Promise<void> = async () => {};
    mocks.wallet.signXdr.mockImplementation((xdr: string) => new Promise<string>((resolve) => (approve = async () => resolve(await signs(owner)(xdr)))));
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(prepared) });
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
    const answer = () => act(async () => { await approve(); await new Promise((resolve) => setTimeout(resolve, 30)); });
    return { fetchMock, answer, held: fundingWith({ attempt: prepared }) };
  };

  it.each(['before the wallet answers', 'after it'])('nothing is submitted and the server is not asked for a panel nobody sees; the next panel, opened %s, says it once', async (when) => {
    const { fetchMock, answer, held } = await waiting();
    cleanup();
    if (when === 'before the wallet answers') {
      show(held);
      await screen.findByTestId('usdc-checking');
      expect(screen.queryByTestId('usdc-refusal')).toBeNull();
      await answer();
    } else {
      await answer();
      show(held);
    }
    const said = await screen.findByTestId('usdc-refusal');
    expect(said).toHaveTextContent(LEFT);
    expect(said).toHaveAttribute('data-code', 'panel_left');
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
    expect(keysSent(fetchMock, PREPARE_CONVERSION)).toHaveLength(1);
    cleanup();
    show(held);
    await screen.findByTestId('usdc-checking');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
  });

  it('and it does not say that anything was approved: the wallet may never have answered', async () => {
    const swap = swapXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap) });
    let lost: () => void = () => {};
    mocks.wallet.signXdr.mockImplementation(() => new Promise((_resolve, reject) => (lost = () => reject(new Error('Wallet did not answer')))));
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
    cleanup();
    await act(async () => { lost(); await new Promise((resolve) => setTimeout(resolve, 30)); });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
    const said = await screen.findByTestId('usdc-refusal');
    expect(said).toHaveTextContent(LEFT);
    expect(said.textContent).not.toMatch(/approved/);
  });

  it('nothing is left to say after a decline, nor when another wallet is in the tab by then', async () => {
    const swap = swapXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap) });
    for (const end of ['declined', 'another wallet'] as const) {
      let answer: () => void = () => {};
      mocks.wallet.signXdr.mockReset().mockImplementation((xdr: string) => new Promise<string>((resolve, reject) => (answer = () => (end === 'declined' ? reject('User declined access') : void signs(owner)(xdr).then(resolve)))));
      api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap) });
      show();
      await getQuote();
      await press('usdc-convert');
      await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
      cleanup();
      if (end === 'another wallet') mocks.wallet.publicKey = stranger.publicKey();
      await act(async () => { answer(); await new Promise((resolve) => setTimeout(resolve, 30)); });
      expect(takeConversionNote('proj_1', OWNER, 'att_1'), end).toBeNull();
    }
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it('the next press takes the sentence off the card, for good', async () => {
    const swap = swapXdr();
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    api({ [CONFIRM]: confirmed(prepared) });
    leaveConversionNote('proj_1', OWNER, 'panel_left', 'att_1');
    show(fundingWith({ attempt: prepared }));
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(LEFT);
    await press('usdc-check-again');
    await waitFor(() => expect(screen.queryByTestId('usdc-refusal')).toBeNull());
    expect(takeConversionNote('proj_1', OWNER, 'att_1')).toBeNull();
  });

  // Review 10, findings 11 and 13.
  it('the sentence waits for the card of its own conversion while that is unresolved: with USDC funding off, or nothing of a conversion read yet, nothing is said', async () => {
    leaveConversionNote('proj_1', OWNER, 'panel_left', 'att_1');
    api({});
    show(makeFunding());
    await screen.findByTestId('fund-with-wallet');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(screen.queryByTestId('usdc-panel')).toBeNull();
    expect(document.body.textContent).not.toMatch(/conversion/i);
    const swap = swapXdr();
    await act(async () => pageReads(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) })));
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(LEFT);
  });

  it.each<[string, () => ConversionAttempt]>([
    ['its conversion has succeeded', () => CONVERTED('c'.repeat(64))],
    ['the card is about another one', () => makeAttempt('PREPARED', { id: 'att_2', txHash: 'd'.repeat(64) })],
  ])('and when %s, it is not said any more', async (_what, attempt) => {
    leaveConversionNote('proj_1', OWNER, 'panel_left', 'att_1');
    api({});
    show(fundingWith({ attempt: attempt() }));
    await screen.findByTestId('usdc-panel');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
    expect(takeConversionNote('proj_1', OWNER, 'att_1')).toBeNull();
  });
});

// Asked for again, a conversion may have been signed before: a refusal then says what the page did, not that nothing happened.
describe('Ask my wallet again is refused by the server', () => {
  const held = () => {
    const swap = swapXdr();
    return { swap, prepared: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) };
  };
  it.each<[string, number, Record<string, unknown>, string]>([
    // Past the limit the server hands nothing out any more, whatever became of it: confirm is asked for that.
    ['quote_expired', 409, {}, 'the quote it was made from has expired'],
    ['nothing_due', 409, { funding: makeFunding({ funded: 6 }), recorded: 0 }, 'nothing is due for this event any more'],
    ['funding_changed', 409, { funding: fundingWith(), recorded: 0 }, 'this event, or the amount due for it, was changed after it was prepared'],
    ['not_eligible', 409, { reason: 'event_ended' }, 'this event has ended'],
    ['insufficient_usdc', 422, { neededAtomic: '12060000' }, 'your wallet no longer has enough USDC available for it'],
  ])('%s: the wallet is not asked, why is said, and the conversion is still being checked', async (error, status, extras, why) => {
    const { prepared } = held();
    const fetchMock = api({ [PREPARE_CONVERSION]: refusal(status, error, 'funding' in extras ? { ...extras, funding: { ...(extras.funding as Funding), conversion: conversionOf({ attempt: prepared }) } } : extras), [CONFIRM]: confirmed(prepared) });
    show(fundingWith({ attempt: prepared }));
    await press('usdc-ask-again');
    const refused = await screen.findByTestId('usdc-refusal');
    expect(refused).toHaveTextContent('Your wallet was not asked for this conversion again: ' + why + '. NovaGift keeps checking Stellar for it.');
    expect(screen.getByTestId('usdc-checking')).toBeInTheDocument();
    expect(keysOf(fetchMock), 'the ledger is asked at once').toContain(CONFIRM);
    // What cannot change for this transaction is not offered again; what the organizer can put right is.
    if (error === 'insufficient_usdc' || error === 'funding_changed') expect(screen.getByTestId('usdc-ask-again')).toBeEnabled();
    else expect(screen.queryByTestId('usdc-ask-again')).toBeNull();
    nothingSigned();
  });

  it('and the ledger has it: that is the news, and no refusal is said beside it', async () => {
    const { swap, prepared } = held();
    api({ [PREPARE_CONVERSION]: refusal(409, 'quote_expired'), [CONFIRM]: confirmed(CONVERTED(swap.hash)) });
    show(fundingWith({ attempt: prepared }));
    await press('usdc-ask-again');
    await screen.findByTestId('usdc-converted');
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
    nothingSigned();
  });
});

// The base's rule for its own checks: what the page does by itself never makes a press be ignored.
it('Check again pressed while the page is checking by itself is a check of its own, however long that one takes', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const swap = swapXdr();
  const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
  const fetchMock = api({ [CONFIRM]: confirmed(makeAttempt('EXPIRED', { txHash: swap.hash, validUntil: swap.validUntil })) });
  const answered = fetchMock.getMockImplementation() as typeof fetch;
  let asked = 0;
  let late: () => void = () => {};
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).endsWith('/confirm')) return answered(input, init);
    if (++asked > 1) return answered(input, init);
    await new Promise<void>((resolve) => (late = resolve)); // the page's own check waits for its answer
    return new Response(JSON.stringify(confirmed(prepared).body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  show(fundingWith({ attempt: prepared }));
  await screen.findByTestId('usdc-checking');
  await act(() => vi.advanceTimersByTimeAsync(3_100));
  await waitFor(() => expect(asked).toBe(1));
  await press('usdc-check-again');
  expect(await screen.findByTestId('usdc-notice')).toHaveAttribute('data-code', 'expired');
  // The first check's answer is older than what is shown now: it does not bring the conversion back.
  await act(async () => { late(); await vi.advanceTimersByTimeAsync(100); });
  expect(screen.queryByTestId('usdc-checking')).toBeNull();
  expect(screen.getByTestId('usdc-notice')).toHaveAttribute('data-code', 'expired');
});

// The base's rule for the key: another key would read this panel's own reservation as another window's.
it('the key this card has asked with stays its key until the conversion settles, also when the tab\'s storage is emptied meanwhile', async () => {
  const swap = swapXdr();
  mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');
  const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: [confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })), confirmed(CONVERTED(swap.hash))] as Routes[string] });
  show();
  await getQuote();
  await press('usdc-convert');
  await waitFor(() => expect(screen.getByTestId('usdc-notice')).toHaveAttribute('data-code', 'declined'));
  sessionStorage.clear();
  sessionStorage.setItem(KEPT, 'made-anew-meanwhile-01'); // as the deposit half of the card makes one when it finds none
  await press('usdc-ask-again');
  await screen.findByTestId('usdc-converted');
  const keys = [...keysSent(fetchMock, PREPARE_CONVERSION), ...keysSent(fetchMock, CONFIRM)];
  expect(keys.length).toBeGreaterThan(3);
  expect(new Set(keys).size, 'one key throughout').toBe(1);
});

// The event ends while something of a press is still on its way: whatever arrives after that never opens the wallet.
describe('the page is closed for funding while a press is on its way', () => {
  /** Holds this route's nth answer back until the returned function lets it go. */
  const hold = (fetchMock: ReturnType<typeof mockApi>, route: string, nth = 1) => {
    const answered = fetchMock.getMockImplementation() as typeof fetch;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let seen = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = (init?.method ?? 'GET') + ' ' + new URL(String(input), 'http://localhost').pathname;
      if (key === route && ++seen === nth) await gate;
      return answered(input, init);
    });
    return () => act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 20)); });
  };
  const CLOSED = 'Funding was closed while this conversion was being prepared, so your wallet was not asked.';
  const held = (swap: ReturnType<typeof swapXdr>) => confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }));

  it('the prepared conversion arrives late: the wallet is not asked, the page says why, and what the server holds stays on the closed card', async () => {
    const swap = swapXdr();
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: held(swap) });
    const release = hold(fetchMock, PREPARE_CONVERSION);
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(keysOf(fetchMock)).toContain(PREPARE_CONVERSION));
    await act(async () => endEvent());
    await release();
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(CLOSED);
    expect(screen.getByTestId('funding-closed')).toBeInTheDocument();
    expect(screen.getByTestId('usdc-checking')).toBeInTheDocument();
    expect(screen.queryByTestId('usdc-ask-again')).toBeNull();
    nothingSigned();
  });

  it('it closes while the pace of the look is waited out: nothing is prepared any more', async () => {
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(429, 'look_throttled', { retryAfterSeconds: 0.3 }) });
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(keysOf(fetchMock)).toContain(PREPARE_CONVERSION));
    await act(async () => endEvent());
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(CLOSED);
    expect(keysSent(fetchMock, PREPARE_CONVERSION)).toHaveLength(1);
    nothingSigned();
  });

  it('it closes while the account is being read: no price is asked for and nothing is prepared', async () => {
    const fetchMock = api({ [QUOTE]: quoteAnswer() });
    show();
    await chooseUsdc();
    await waitFor(() => expect(screen.getByTestId('usdc-get-quote')).toBeEnabled());
    let answer: (account: string) => void = () => {};
    mocks.wallet.liveAddress.mockImplementationOnce(() => new Promise<string>((resolve) => (answer = resolve)));
    await press('usdc-get-quote');
    await act(async () => endEvent());
    await act(async () => answer(OWNER));
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(CLOSED);
    expect(conversionRequests(fetchMock)).toEqual([]);
  });

  it('it closes while the account is being read for the conversion: nothing is prepared', async () => {
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swapXdr()) });
    show();
    await getQuote();
    let answer: (account: string) => void = () => {};
    mocks.wallet.liveAddress.mockImplementationOnce(() => new Promise<string>((resolve) => (answer = resolve)));
    await press('usdc-convert');
    await act(async () => endEvent());
    await act(async () => answer(OWNER));
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(CLOSED);
    expect(keysOf(fetchMock)).not.toContain(PREPARE_CONVERSION);
    nothingSigned();
  });

  it('a quote that arrives late is not offered, nor kept for a reload', async () => {
    const fetchMock = api({ [QUOTE]: quoteAnswer() });
    const release = hold(fetchMock, QUOTE);
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    await waitFor(() => expect(keysOf(fetchMock)).toContain(QUOTE));
    await act(async () => endEvent());
    await release();
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(CLOSED);
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
    expect(readQuoteNote('proj_1')).toBeNull();
  });

  it('it closes after the wallet was opened: what the wallet approves is not sent', async () => {
    const swap = swapXdr();
    mocks.wallet.signXdr.mockImplementation(async (xdr: string) => {
      await act(async () => endEvent());
      return signs(owner)(xdr);
    });
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: held(swap) });
    show();
    await getQuote();
    await press('usdc-convert');
    const refused = await screen.findByTestId('usdc-refusal');
    expect(refused).toHaveTextContent('Your wallet approved, but the conversion was not sent to Stellar by NovaGift: this event was closed for funding while your wallet was open. If your wallet sent it by itself, NovaGift finds it: it keeps checking Stellar for this conversion.');
    expect(keysSent(fetchMock, PREPARE_CONVERSION), 'the server is not asked for it again').toHaveLength(1);
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it("the event's own funding says so before the page does (project_closed), while the server is asked once more: not sent either, and nothing is offered", async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    const over = (attempt: ConversionAttempt) => fundingWith({ attempt, reason: 'project_closed', eligible: false, serverNow: '2026-12-23T12:00:05.000Z' });
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: { body: { attempt: prepared, funding: over(prepared), serverTime: serverTime() } } });
    const release = hold(fetchMock, PREPARE_CONVERSION, 2);
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(keysSent(fetchMock, PREPARE_CONVERSION)).toHaveLength(2));
    await act(async () => pageReads(over(prepared)));
    await release();
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('this event was closed for funding while your wallet was open');
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
    expect(screen.queryByTestId('usdc-ask-again')).toBeNull();
    // Had it been made before the event ended: its receipt, and no payment that would be refused.
    await act(async () => pageReads({ ...over(CONVERTED(swap.hash)), conversion: conversionOf({ attempt: CONVERTED(swap.hash), reason: 'project_closed', eligible: false, serverNow: '2026-12-23T12:00:06.000Z' }) }));
    expect(screen.getByTestId('usdc-receipt')).toBeInTheDocument();
    expect(screen.queryByTestId('usdc-resume-funding')).toBeNull();
  });

  // Second pass of the browser review, findings 1 and 2: closed is closed, for both approvals.
  const AFTER = '2026-12-23T12:00:05.000Z';
  const converted = () => fundingWith({ attempt: CONVERTED('c'.repeat(64)) });
  const NOT_SENT = 'the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it).';

  it.each<[string, () => void, string]>([
    ['the page closes', () => endEvent(), `Funding was closed while your wallet was open, so ${NOT_SENT}`],
    ["the event's funding says project_closed", () => pageReads({ ...converted(), conversion: conversionOf({ attempt: CONVERTED('c'.repeat(64)), reason: 'project_closed', eligible: false, serverNow: AFTER }) }), `Funding was closed while your wallet was open, so ${NOT_SENT}`],
    ['another payment covers the event', () => pageReads(fundingWith({ attempt: CONVERTED('c'.repeat(64)), serverNow: AFTER }, makeFunding({ funded: 6 }))), `This project is already funded in full, so ${NOT_SENT}`],
  ])('the second approval, %s while the server is asked once more: not sent', async (_what, happens, said) => {
    const fetchMock = api({ [FUNDING]: { body: { funding: converted() } }, [PREPARE]: reservedDeposit(depositXdr()) });
    const release = hold(fetchMock, PREPARE, 2);
    show(converted());
    await press('usdc-resume-funding');
    await waitFor(() => expect(keysSent(fetchMock, PREPARE)).toHaveLength(2));
    await act(async () => happens());
    await release();
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(said);
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it("the second approval, the event's funding says project_closed while it is prepared: the wallet is not asked", async () => {
    const fetchMock = api({ [FUNDING]: { body: { funding: converted() } }, [PREPARE]: reservedDeposit(depositXdr()) });
    const release = hold(fetchMock, PREPARE);
    show(converted());
    await press('usdc-resume-funding');
    await waitFor(() => expect(keysSent(fetchMock, PREPARE)).toHaveLength(1));
    await act(async () => pageReads({ ...converted(), conversion: conversionOf({ attempt: CONVERTED('c'.repeat(64)), reason: 'project_closed', eligible: false, serverNow: AFTER }) }));
    await release();
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('Funding was closed while this payment was being prepared, so your wallet was not asked.');
    nothingSigned();
  });

  it("the event's funding says project_closed while the conversion is prepared: the answer to that does not open it again", async () => {
    const swap = swapXdr();
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: held(swap) });
    const release = hold(fetchMock, PREPARE_CONVERSION);
    show();
    await getQuote();
    await press('usdc-convert');
    await act(async () => pageReads(fundingWith({ attempt: prepared, reason: 'project_closed', eligible: false, serverNow: '2026-12-23T12:00:00.500Z' })));
    let answer: (account: string) => void = () => {};
    mocks.wallet.liveAddress.mockImplementationOnce(() => new Promise<string>((resolve) => (answer = resolve)));
    await release();
    await act(async () => answer(OWNER));
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(CLOSED);
    nothingSigned();
  });

  it.each<[string, number, string]>([
    ['prepared: the wallet is not asked', 1, 'Nothing is due for this event any more, so your wallet was not asked.'],
    ['confirmed: what the wallet has approved is not sent', 2, 'Your wallet approved, but the conversion was not sent to Stellar by NovaGift: nothing is due for this event any more.'],
  ])('nothing is due any more while the conversion is being %s', async (_what, nth, said) => {
    const swap = swapXdr();
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const covered = fundingWith({ attempt: prepared, serverNow: '2026-12-23T12:00:00.500Z' }, makeFunding({ funded: 6 }));
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: { body: { attempt: prepared, funding: covered, serverTime: serverTime() } } });
    const release = hold(fetchMock, PREPARE_CONVERSION, nth);
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(keysSent(fetchMock, PREPARE_CONVERSION)).toHaveLength(nth));
    await act(async () => pageReads(covered));
    await release();
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(said);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(nth - 1);
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it('a refusal on the USDC route that says so closes the payment in XLM as well', async () => {
    api({ [QUOTE]: refusal(409, 'not_eligible', { reason: 'event_ended', eligibilityReason: 'project_closed' }) });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('This event has ended, so no conversion was prepared and your wallet was not asked.');
    for (const id of ['usdc-get-quote', 'funding-source-usdc', 'funding-destination']) expect(screen.queryByTestId(id), id).toBeNull();
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
  });

  it("the server says that the event has ended before the page knows: neither way of paying is offered any more", async () => {
    api({ [PREPARE]: refusal(409, 'not_eligible', { reason: 'event_ended' }) });
    show();
    await screen.findByTestId('funding-source-usdc');
    await press('fund-with-wallet');
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('This event has ended, so no payment was prepared and your wallet was not asked.');
    await waitFor(() => expect(screen.queryByTestId('funding-source-usdc')).toBeNull());
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    expect(screen.getByTestId('deposit-recheck')).toBeEnabled();
  });
});

// Whatever Horizon answers to the submit, only the server's look at the ledger (confirm) settles the conversion.
describe('the answer to the submit is no verdict', () => {
  const answers: Array<[string, unknown, boolean]> = [
    ['tx_bad_seq', { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } }, true],
    ['tx_too_late', { status: 400, data: { extras: { result_codes: { transaction: 'tx_too_late' } } } }, true],
    ['tx_failed with op_bad_auth', { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_bad_auth'] } } } }, true],
    ['tx_failed with op_over_source_max', { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_over_source_max'] } } } }, true],
    ['a 400 without a code', { status: 400 }, true],
    ['403', { status: 403 }, false],
    ['408', { status: 408 }, false],
    ['429', { status: 429 }, false],
  ];
  it.each(answers)('%s: the conversion is being checked, nothing is said about the money, and the ledger then settles it', async (_what, response, told) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const swap = swapXdr();
    mocks.submitTransaction.mockRejectedValue(Object.assign(new Error('not accepted'), { response }));
    let landed = false;
    const fetchMock = api({
      [QUOTE]: quoteAnswer(),
      [PREPARE_CONVERSION]: preparedConversion(swap),
      [CONFIRM]: () => confirmed(landed ? CONVERTED(swap.hash) : makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })),
    });
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(keysOf(fetchMock)).toContain(CONFIRM));
    const card = await screen.findByTestId('usdc-checking');
    await waitFor(() => expect(card).toHaveAttribute('data-stage', 'checking'));
    if (told) {
      expect(screen.getByTestId('usdc-notice')).toHaveTextContent('Not confirmed yet. This also happens when your wallet or another tab has already sent the conversion. NovaGift keeps checking; Check again looks now.');
      expect(screen.getByTestId('usdc-notice')).toHaveAttribute('data-code', 'not_confirmed');
    } else {
      expect(screen.queryByTestId('usdc-notice')).toBeNull();
    }
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
    expect(screen.getByTestId('usdc-panel').textContent).not.toMatch(/did not go through|did not accept|tx_|op_|No USDC|rejected/);
    expect(screen.queryByTestId('usdc-ask-again'), 'this tab has sent it: the ledger is awaited').toBeNull();
    // It had arrived after all: the next look says so, and the notice goes with it.
    landed = true;
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await screen.findByTestId('usdc-converted');
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
  });
});

// Past the limit the server answers the preparing key quote_expired whatever became of the conversion: only the look tells.
describe('the wallet sent the conversion by itself: what the ledger says is the news, and nothing is said about why NovaGift did not send it', () => {
  it.each<[string, (swap: ReturnType<typeof swapXdr>) => void, Routes[string]]>([
    ['the confirmation was refused', () => {}, refusal(409, 'quote_expired')],
    ['the wallet handed nothing usable back', () => mocks.wallet.signXdr.mockResolvedValue(''), refusal(409, 'quote_expired')],
  ])('%s', async (_what, arrange, second) => {
    const swap = swapXdr();
    arrange(swap);
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: [preparedConversion(swap), second] as Routes[string], [CONFIRM]: confirmed(CONVERTED(swap.hash)) });
    show();
    await getQuote();
    await press('usdc-convert');
    await screen.findByTestId('usdc-converted');
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it('it had arrived before the wallet was to be asked again, and the quote ran out while the server answered', async () => {
    const swap = swapXdr();
    api({
      [PREPARE_CONVERSION]: () => {
        const now = Date.now();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(now + 31_000);
        return preparedConversion(swap);
      },
      [CONFIRM]: confirmed(CONVERTED(swap.hash)),
    });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
    await press('usdc-ask-again');
    await screen.findByTestId('usdc-converted');
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
    nothingSigned();
  });
});

it('a conversion this tab has handed to Stellar, with no clear answer, is waited for: asking the wallet again is not offered for it', async () => {
  const swap = swapXdr();
  mocks.submitTransaction.mockRejectedValue(new Error('timeout'));
  const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })) });
  show();
  await getQuote();
  await press('usdc-convert');
  await waitFor(() => expect(keysOf(fetchMock)).toContain(CONFIRM));
  await waitFor(() => expect(screen.getByTestId('usdc-checking')).toHaveAttribute('data-stage', 'checking'));
  expect(screen.queryByTestId('usdc-ask-again')).toBeNull();
  expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
});

// The server never says that a conversion in the way is this window's, and the conversion was prepared under this very key.
it("the deposit's Check again that meets a conversion keeps this tab's key: the conversion's own card still needs it", async () => {
  sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
  const validUntil = new Date(Date.now() + 100_000).toISOString();
  const held = { kind: 'CONVERSION', route: 'USDC', state: 'PREPARED', amountAtomic: '60000000', validUntil };
  const fetchMock = api({
    [PREPARE]: refusal(409, 'funding_in_progress', { attempt: held }),
    [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: { ...held, mine: false, pastLimit: false }, otherProjectId: null, serverTime: serverTime() } },
  });
  show();
  await press('fund-with-wallet');
  expect(await screen.findByTestId('funding-error')).toHaveTextContent('A conversion from USDC for this project is already in progress, so your wallet was not asked.');
  await press('deposit-recheck');
  await waitFor(() => expect(keysSent(fetchMock, RECONCILE)).toEqual(['kept-by-this-tab-0001']));
  await screen.findByTestId('deposit-recheck');
  expect(sessionStorage.getItem(KEPT)).toBe('kept-by-this-tab-0001');
  nothingSigned();
});

// A press that prepares holds the payment lock of the project and wallet until it ends, in every tab of the browser.
describe('a request that is never answered is given up after 30 seconds, as in the deposit', () => {
  /** This route is not answered from its nth request on. */
  const silent = (fetchMock: ReturnType<typeof mockApi>, route: string, from = 1) => {
    const answered = fetchMock.getMockImplementation() as typeof fetch;
    let seen = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const key = (init?.method ?? 'GET') + ' ' + new URL(String(input), 'http://localhost').pathname;
      return key === route && ++seen >= from ? new Promise<Response>(() => {}) : answered(input, init);
    });
  };
  const lockIsFree = () => withPaymentLock('proj_1', OWNER, async () => 'free');
  const NO_ANSWER = 'NovaGift did not answer in time, so your wallet was not asked. Press again in a moment.';
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('preparing the conversion: the card says so, the wallet is not asked, and the lock is free again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    silent(api({ [QUOTE]: quoteAnswer() }), PREPARE_CONVERSION);
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(screen.getByTestId('usdc-progress')).toHaveTextContent('Preparing the conversion…'));
    expect(await lockIsFree(), 'held while the server is waited for').toBe(PAYMENT_BUSY);
    await wait(31_000);
    expect(await screen.findByTestId('usdc-state-unknown')).toHaveTextContent('This page did not ask your wallet for one.');
    expect(await lockIsFree()).toBe('free');
    nothingSigned();
  });

  it('asking the server again after the wallet signed: the signature is discarded, nothing is submitted, and the lock is free again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const swap = swapXdr({ maxTime: limitIn(60) });
    const long = { expiresAt: '2026-12-23T12:02:00.000Z' }; // a quote that is still good when the request is given up
    silent(api({ [QUOTE]: quoteAnswer(makeAttempt('QUOTED', long)), [PREPARE_CONVERSION]: preparedConversion(swap, long), [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil, ...long })) }), PREPARE_CONVERSION, 2);
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
    await wait(31_000);
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('Your wallet approved, but the conversion was not sent to Stellar by NovaGift: NovaGift could not confirm that it is still good. If your wallet sent it by itself, NovaGift finds it: it keeps checking Stellar for this conversion.');
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
    expect(await lockIsFree()).toBe('free');
  });

  it('Ask my wallet again: a conversion was prepared before, so its outcome is not known; the wallet is not asked, and the lock is free again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const swap = swapXdr();
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    silent(api({ [CONFIRM]: confirmed(prepared) }), PREPARE_CONVERSION);
    show(fundingWith({ attempt: prepared }));
    await press('usdc-ask-again');
    await wait(31_000);
    expect((await screen.findByTestId('usdc-refusal')).textContent).toBe('NovaGift did not answer in time, so the outcome of this conversion is not known yet: it may have happened. Press Check again in a moment to look once more.');
    expect(await lockIsFree()).toBe('free');
    nothingSigned();
  });

  it('a quote and Check again: the card says so and can be pressed again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    silent(api({}), QUOTE);
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    await wait(31_000);
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(NO_ANSWER);
    expect(screen.getByTestId('usdc-get-quote')).toBeEnabled();
    cleanup();
    const swap = swapXdr();
    silent(api({}), CONFIRM);
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
    await press('usdc-check-again');
    await wait(31_000);
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('NovaGift did not answer in time, so the outcome of this conversion is not known yet: it may have happened. Press Check again in a moment to look once more.');
    await waitFor(() => expect(screen.getByTestId('usdc-check-again')).toBeEnabled());
  });
});

// The sign-in can end between the approval and the asking of the server (sign-ins last fifteen minutes).
describe('the session or the wallet changes after the wallet has signed', () => {
  it.each<[string, () => Routes[string]]>([
    ['the sign-in ended: the server answers 401', () => () => {
      mocks.session.wallet = null;
      return { status: 401, body: { error: 'unauthorized' } };
    }],
    ['the wallet became another account while the server was asked again', () => () => {
      mocks.wallet.publicKey = stranger.publicKey();
      return refusal(409, 'quote_expired');
    }],
  ])('%s: nothing is submitted, and the card says what NovaGift did, not that nothing was signed or sent', async (_what, second) => {
    const swap = swapXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: [preparedConversion(swap), second()] as Routes[string] });
    show();
    await getQuote();
    await press('usdc-convert');
    const changed = await screen.findByTestId('usdc-account-changed');
    await waitFor(() => expect(changed).toHaveTextContent('NovaGift did not send the conversion (if your wallet sent it by itself, NovaGift finds it on Stellar).'));
    expect(changed.textContent).not.toContain('Nothing was signed.');
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });
});

// A wallet's account can be switched in the wallet app while its window is open, and no page is told: only asking the
// wallet again finds it.
it('the wallet app moved to another account while it was asked, and the page was told nothing: the account is read again, and the signature is discarded', async () => {
  const swap = swapXdr();
  mocks.wallet.signXdr.mockImplementation(async (xdr: string) => {
    mocks.wallet.liveAddress.mockImplementation(async () => stranger.publicKey());
    return signs(owner)(xdr);
  });
  try {
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap) });
    show();
    await getQuote();
    await press('usdc-convert');
    const changed = await screen.findByTestId('usdc-account-changed');
    expect(changed).toHaveTextContent('NovaGift did not send the conversion (if your wallet sent it by itself, NovaGift finds it on Stellar).');
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
    expect(keysSent(fetchMock, PREPARE_CONVERSION), 'the server is not asked again for another account').toHaveLength(1);
  } finally {
    mocks.wallet.liveAddress.mockImplementation(async () => mocks.wallet.publicKey);
  }
});

// Third review of the prototype, Serious 6: an account change during preparation.
describe('the account changes while the conversion is being prepared', () => {
  it('the wallet is never asked (so its prompt never opens), nothing is submitted, and the card shows the account change and nothing else', async () => {
    const swap = swapXdr();
    api({
      [QUOTE]: quoteAnswer(),
      [PREPARE_CONVERSION]: () => {
        // While the server prepares, the wallet app is switched to another account.
        mocks.wallet.publicKey = stranger.publicKey();
        return preparedConversion(swap);
      },
      [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })),
    });
    show();
    await getQuote();
    await press('usdc-convert');
    await screen.findByTestId('usdc-account-changed');
    nothingSigned();
    expect(screen.queryByTestId('funding-destination'), 'nothing of the card is shown for another account').toBeNull();
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
  });

  it('the session becomes another account\'s while the server prepares: the same', async () => {
    const swap = swapXdr();
    api({
      [QUOTE]: quoteAnswer(),
      [PREPARE_CONVERSION]: () => {
        mocks.session.wallet = stranger.publicKey();
        return preparedConversion(swap);
      },
      [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })),
    });
    show();
    await getQuote();
    await press('usdc-convert');
    await screen.findByTestId('usdc-account-changed');
    nothingSigned();
  });

  it('the wallet is told which account the transaction was prepared for, and is given the page\'s own answer to ask again before its prompt', async () => {
    const swap = swapXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(CONVERTED(swap.hash)) });
    show();
    await getQuote();
    await press('usdc-convert');
    await screen.findByTestId('usdc-converted');
    const [xdr, account, mayAsk] = mocks.wallet.signXdr.mock.calls[0];
    expect(xdr).toBe(swap.xdr);
    expect(account).toBe(OWNER);
    expect(mayAsk()).toBe(true);
    mocks.wallet.publicKey = stranger.publicKey();
    expect(mayAsk(), 'the same answer says no once the wallet is another account').toBe(false);
  });
});

describe('what the conversion routes refuse, in the organizer\'s words', () => {
  const refusedQuote = async (answer: Routes[string], routes: Routes = {}) => {
    const fetchMock = api({ [QUOTE]: answer, ...routes });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    return fetchMock;
  };

  // Independent review, N3: the same as the deposit's own sentences.
  it.each<[string, Routes[string], string, string]>([
    ['no route', refusal(422, 'no_route'), 'USDC cannot be converted to XLM right now: no conversion route was found. Your event is unchanged.', ' You can pay with XLM.'],
    ['the earlier payments are still being read', refusal(409, 'history_incomplete'), "NovaGift is still reading this wallet's earlier payments on Stellar, to be sure this event is not paid twice, so no price was asked for and your wallet was not asked.", ' Press again in a moment.'],
    ['the event was changed', refusal(409, 'funding_changed', { funding: fundingWith({}, makeFunding()), recorded: 0 }), 'This event was changed after this page showed it, so nothing was started.', ' The amount due is still 6 XLM: get a new quote to go on.'],
  ])('%s, and then the event ends: what was refused stays, and nobody is invited to convert or to pay', async (_what, answer, stays, invitation) => {
    await refusedQuote(answer);
    expect((await screen.findByTestId('usdc-refusal')).querySelector('p')?.textContent).toBe(stays + invitation);
    await act(async () => endEvent());
    expect(screen.getByTestId('funding-closed')).toBeInTheDocument();
    expect(screen.getByTestId('usdc-refusal').textContent).toBe(stays);
  });

  it('look_throttled is waited out once, on screen, and the same request is made once more', async () => {
    const fetchMock = api({ [QUOTE]: [refusal(429, 'look_throttled', { retryAfterSeconds: 0.4 }), quoteAnswer()] as Routes[string] });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    const waiting = await screen.findByTestId('usdc-notice');
    expect(waiting).toHaveTextContent('NovaGift looked at Stellar for this event a moment ago and is looking once more. This takes about 1 seconds, and your wallet is not asked meanwhile.');
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
    await screen.findByTestId('usdc-quote', undefined, { timeout: 3000 });
    const keys = keysSent(fetchMock, QUOTE);
    expect(keys).toHaveLength(2);
    expect(keys[0], 'the same quote key: nothing was priced the first time').toBe(keys[1]);
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
  });

  it('look_throttled before the conversion is prepared: waited out once the same way, with the same window key, and the wallet is asked only after it', async () => {
    const swap = swapXdr();
    const fetchMock = api({
      [QUOTE]: quoteAnswer(),
      [PREPARE_CONVERSION]: [refusal(429, 'look_throttled', { retryAfterSeconds: 0.4 }), preparedConversion(swap)] as Routes[string],
      [CONFIRM]: confirmed(CONVERTED(swap.hash)),
    });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent('is looking once more. This takes about 1 seconds, and your wallet is not asked meanwhile.');
    nothingSigned();
    await screen.findByTestId('usdc-converted', undefined, { timeout: 3000 });
    const keys = keysSent(fetchMock, PREPARE_CONVERSION);
    expect(keys, 'put off, prepared, asked again after the wallet').toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
  });

  it('the wait costs the conversion none of its time: the server built it after the wait, and its limit counts from then', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const far = { expiresAt: '2026-12-23T12:05:00.000Z' };
    let swap = swapXdr();
    let asked = 0;
    mocks.wallet.signXdr.mockImplementation(async (xdr: string) => {
      await new Promise((resolve) => setTimeout(resolve, 16_000)); // the person takes a while
      return signs(owner)(xdr);
    });
    api({
      [QUOTE]: quoteAnswer(makeAttempt('QUOTED', far)),
      [PREPARE_CONVERSION]: () => {
        asked += 1;
        if (asked === 1) return refusal(429, 'look_throttled', { retryAfterSeconds: 14 });
        if (asked === 2) swap = swapXdr({ maxTime: limitIn(30) });
        return preparedConversion(swap, far);
      },
      [CONFIRM]: () => confirmed(CONVERTED(swap.hash, far)),
    });
    show();
    await getQuote();
    await press('usdc-convert');
    await act(() => vi.advanceTimersByTimeAsync(14_100));
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
    await act(() => vi.advanceTimersByTimeAsync(16_100));
    await screen.findByTestId('usdc-converted');
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
  });

  it('put off a second time, it says so and asks no more', async () => {
    const fetchMock = await refusedQuote([refusal(429, 'look_throttled', { retryAfterSeconds: 0.2 }), refusal(429, 'look_throttled', { retryAfterSeconds: 9 })] as Routes[string]);
    const refused = await screen.findByTestId('usdc-refusal', undefined, { timeout: 3000 });
    expect(refused).toHaveTextContent('NovaGift looked at Stellar for this event a moment ago and has to wait before it looks again, so nothing was started. Press again in about 9 seconds.');
    expect(keysSent(fetchMock, QUOTE)).toHaveLength(2);
  });

  it.each([['event_ended', { reason: 'event_ended', eligibilityReason: 'project_closed' }], ['project_closed', { reason: 'project_closed' }]])('an ended event (reason %s) is said the way the deposit says it', async (_reason, extras) => {
    await refusedQuote(refusal(409, 'not_eligible', extras));
    const refused = await screen.findByTestId('usdc-refusal');
    expect(refused).toHaveTextContent('This event has ended, so no conversion was prepared and your wallet was not asked. A payment you already made is still found by Look for a missing payment.');
    expect(refused).toHaveAttribute('data-code', 'event_ended');
    expect(screen.getByTestId('deposit-scan')).toBeInTheDocument();
    nothingSigned();
  });

  it('a deposit in the way (funding_in_progress) names the payment and its time, and starts nothing', async () => {
    const until = new Date(Date.now() + 100_000).toISOString();
    await refusedQuote(refusal(409, 'funding_in_progress', { attempt: { kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: until } }));
    const refused = await screen.findByTestId('usdc-refusal');
    expect(refused).toHaveTextContent(
      'A payment for this event is already in progress, so no conversion was started and your wallet was not asked. It can be completed until ' + withStop(new Date(until).toLocaleTimeString()) + ' If it is not completed, press again about ten seconds after that.',
    );
  });

  // Found with two browsers on 24 December: "Funded", 0 XLM due, and in red below it "already in progress".
  it.each<[string, Routes[string]]>([
    ['a payment for this event is in progress', refusal(409, 'funding_in_progress', { attempt: { kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(Date.now() + 100_000).toISOString() } })],
    ['a payment for another event is in progress', refusal(409, 'funding_in_progress', { otherProjectId: 'proj_2' })],
    ['a conversion for another event is being checked', refusal(409, 'conversion_pending', { otherProjectId: 'proj_2' })],
    ['a quote for another event is open', refusal(409, 'conversion_pending', { otherProjectId: 'proj_2', quoteExpiresAt: '2026-12-23T12:00:20.000Z' })],
    ['another quote was being made', refusal(409, 'conversion_pending', { otherProjectId: null })],
    ['the event was changed', refusal(409, 'funding_changed', { funding: fundingWith({}, makeFunding()), recorded: 0 })],
    ['no route was found', refusal(422, 'no_route')],
    ['there is too little USDC', refusal(422, 'insufficient_usdc', { neededAtomic: '12060000' })],
    ['there is too little XLM for the fees', refusal(422, 'insufficient_fee_balance', { neededAtomic: '200' })],
    ['earlier payments are still being read', refusal(409, 'history_incomplete')],
    ['earlier payments cannot be read', refusal(409, 'history_unreachable')],
    ['the look was put off', refusal(429, 'look_throttled', { retryAfterSeconds: 60 })],
  ])('refused because %s: said while something is due, and gone for good once nothing is', async (_why, answer) => {
    await refusedQuote(answer);
    const said = (await screen.findByTestId('usdc-refusal')).textContent;
    await act(async () => pageReads(fundingWith({}, makeFunding({ funded: 2 }))));
    expect(screen.getByTestId('usdc-refusal').textContent).toBe(said);
    await act(async () => pageReads(fundingWith({ eligible: false, reason: 'nothing_due' }, makeFunding({ funded: 6 }))));
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
    // A larger budget later: more is due, and the old sentence is not about that.
    await act(async () => pageReads(fundingWith({}, makeFunding({ funded: 6, required: 9 }))));
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
  });

  it('what needs NovaGift support stays, also when nothing is due any more', async () => {
    await refusedQuote(refusal(409, 'attempt_unverifiable', { attempt: { txHash: 'e'.repeat(64) } }));
    const said = (await screen.findByTestId('usdc-refusal')).textContent;
    await act(async () => pageReads(fundingWith({ eligible: false, reason: 'nothing_due' }, makeFunding({ funded: 6 }))));
    expect(screen.getByTestId('usdc-refusal').textContent).toBe(said);
  });

  it('a payment or conversion of this wallet for another event is named with a way to it', async () => {
    await refusedQuote(refusal(409, 'conversion_pending', { otherProjectId: 'proj_2' }));
    const refused = await screen.findByTestId('usdc-refusal');
    expect(refused).toHaveTextContent('A conversion from this wallet for another event is still being checked, so nothing was started here. Finish it there first, or press again in a few minutes.');
    expect(screen.getByTestId('usdc-other-event')).toHaveAttribute('href', '/studio/projects/proj_2#funding');
  });

  it('a mere quote for another event is said as that: nothing was converted with it, and until when it is open, on the server\'s clock', async () => {
    const OPEN = 'A quote for another event of this wallet is still open, so no quote was made here. It is only a price: nothing was converted with it. You can ask for a quote here in about ';
    // The server's business clock stands at 12:00:00 in the funding this card shows, whatever this device's says.
    for (const [otherProjectId, quoteExpiresAt, said] of [
      ['proj_2', '2026-12-23T12:00:20.000Z', /(1[5-9]|20) seconds\.$/],
      [null, '2026-12-23T12:00:20.000Z', /(1[5-9]|20) seconds\.$/],
      ['proj_2', '2026-12-23T11:59:59.000Z', /about 1 second\./],
    ] as const) {
      await refusedQuote(refusal(409, 'conversion_pending', { otherProjectId, quoteExpiresAt }));
      const refused = await screen.findByTestId('usdc-refusal');
      expect(refused).toHaveTextContent(OPEN);
      expect(refused.querySelector('p')?.textContent).toMatch(said);
      expect(refused.textContent).not.toMatch(/being checked|Finish it/);
      expect(screen.queryByTestId('usdc-state-unknown')).toBeNull();
      expect(screen.getByTestId('usdc-get-quote')).toBeEnabled();
      cleanup();
    }
  });

  it('the network asks for an unusually high fee (503 network_fee_high), at the quote and at the preparation: said as that, and paying with XLM, which pays the same fee, is not offered as a way round', async () => {
    const HIGH = 'The Stellar network asks for an unusually high fee right now, so no conversion was prepared and your wallet was not asked. Try again later.';
    await refusedQuote(refusal(503, 'network_fee_high'));
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(HIGH);
    expect(screen.getByTestId('usdc-refusal')).toHaveAttribute('data-code', 'network_fee_high');
    expect(screen.queryByTestId('usdc-use-xlm')).toBeNull();
    cleanup();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(503, 'network_fee_high') });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(HIGH);
    nothingSigned();
  });

  it('two quotes made at the same moment: the one that lost says so', async () => {
    await refusedQuote(refusal(409, 'conversion_pending', { otherProjectId: null }));
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('Another quote for this event, or for this wallet, was being made at the same moment, so this one was not started. Press again.');
  });

  it('the history is still being read, or cannot be read: no price was asked for, and paying with XLM is not offered as a way round', async () => {
    await refusedQuote(refusal(409, 'history_incomplete'));
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(
      "NovaGift is still reading this wallet's earlier payments on Stellar, to be sure this event is not paid twice, so no price was asked for and your wallet was not asked. Press again in a moment.",
    );
    expect(screen.queryByTestId('usdc-use-xlm')).toBeNull();
    cleanup();
    await refusedQuote(refusal(409, 'history_unreachable'));
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(
      "NovaGift cannot read far enough back in this wallet's earlier payments on Stellar to be sure this event is not paid twice, so this cannot be checked here: no price was asked for and your wallet was not asked. If you already paid for this event, paste the payment's transaction hash below.",
    );
    expect(screen.getByTestId('deposit-hash-input')).toBeInTheDocument();
  });

  it('the look before the quote found and recorded an earlier payment: the page hears it, and nothing is converted', async () => {
    await refusedQuote(refusal(409, 'nothing_due', { funding: paidWith('f'.repeat(64)), recorded: 1 }));
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent('A payment for this event was already on Stellar. It is recorded now, and no conversion was started.');
    expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(screen.getByTestId('funding-status')).toHaveTextContent('Funded');
    nothingSigned();
  });

  it('an earlier payment was recorded and part is still due: the amount is said, and a new quote is needed', async () => {
    const part = { ...makeFunding({ funded: 2 }), conversion: conversionOf() };
    await refusedQuote(refusal(409, 'funding_changed', { funding: part, recorded: 1 }));
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(
      'An earlier payment for this event was already on Stellar and is recorded now. 4 XLM is still due, so no conversion was started and your wallet was not asked. Check the amount, then get a new quote.',
    );
    expect(recorded).toHaveBeenCalled();
  });

  it('a landed conversion that does not add up (attempt_unverifiable) is said as the deposit says its own', async () => {
    await refusedQuote(refusal(502, 'attempt_unverifiable'));
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(
      'A payment or conversion prepared earlier for this event is on Stellar, but NovaGift could not match it to this event, so nothing was started and your wallet was not asked. This needs NovaGift support: nothing more can be paid for it from here until that is settled.',
    );
  });
});

it("a conversion or payment of ANOTHER event that does not add up is not blamed on this one, also when the server cannot name it", async () => {
  for (const otherProjectId of ['proj_2', null]) {
    api({ [QUOTE]: refusal(502, 'attempt_unverifiable', { otherProjectId }) });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(
      'A payment or conversion prepared earlier for another event of this wallet is on Stellar, but NovaGift could not match it to that event, so nothing was started and your wallet was not asked. This needs NovaGift support: nothing more can be paid from this wallet through NovaGift until that is settled.',
    );
    cleanup();
  }
});

// The base's rule (review 9, B5) for this route: nobody is told how to transfer while an attempt of either kind is unresolved.
describe('how to pay from another app', () => {
  const told = () => [
    ...['funding-source', 'funding-destination', 'funding-memo'].map((id) => screen.queryByTestId(id) !== null),
    screen.queryByRole('button', { name: 'Copy amount due' }) !== null,
  ];
  const TOLD = [true, true, true, true];
  const NOT_TOLD = [false, false, false, false];
  const prepared = (swap: ReturnType<typeof swapXdr>) => makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });

  it('is told while nothing is on its way: with the choice, with a quote on screen, and once the conversion has succeeded', async () => {
    api({ [QUOTE]: quoteAnswer() });
    show();
    await getQuote();
    expect(told()).toEqual(TOLD);
    cleanup();
    show(fundingWith({ attempt: CONVERTED('c'.repeat(64)) }));
    await screen.findByTestId('usdc-resume');
    expect(told()).toEqual(TOLD);
  });

  it('is not told from the press that prepares a conversion until its outcome is known', async () => {
    const swap = swapXdr();
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: [confirmed(prepared(swap)), confirmed(CONVERTED(swap.hash))] as Routes[string] });
    const release = hold(fetchMock, PREPARE_CONVERSION);
    let decline: () => void = () => {};
    mocks.wallet.signXdr.mockImplementation(() => new Promise((_resolve, reject) => (decline = () => reject('User declined access'))));
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(keysSent(fetchMock, PREPARE_CONVERSION)).toHaveLength(1));
    expect(told(), 'being prepared').toEqual(NOT_TOLD);
    await release();
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
    expect(told(), 'the wallet is asked').toEqual(NOT_TOLD);
    await act(async () => decline());
    await screen.findByTestId('usdc-notice');
    expect(told(), 'declined, and still held by the server').toEqual(NOT_TOLD);
    expect(screen.getByTestId('funding-amount-due')).toHaveTextContent('6 XLM');
    await press('usdc-check-again');
    await screen.findByTestId('usdc-converted');
    expect(told(), 'it has succeeded').toEqual(TOLD);
  });

  it.each<[string, () => Funding, string]>([
    ['a conversion that is being checked, after a reload', () => fundingWith({ attempt: prepared(swapXdr()) }), 'usdc-checking'],
    ['a payment prepared after a conversion', () => fundingWith({ attempt: CONVERTED('c'.repeat(64), { deposit: { state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(Date.now() + 60_000).toISOString() } }) }), 'usdc-checking-deposit'],
    ['a conversion status that cannot be read', () => ({ ...makeFunding(), conversion: { enabled: true } as unknown as FundingConversion }), 'usdc-unreadable'],
  ])('is not told beside %s', async (_what, funding, card) => {
    api({});
    show(funding());
    await screen.findByTestId(card);
    expect(told()).toEqual(NOT_TOLD);
  });

  it('is not told while it is not known whether a conversion was prepared', async () => {
    api({ [QUOTE]: refusal(409, 'conversion_awaiting_deposit'), [FUNDING]: refusal(503, 'horizon_unavailable') });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    await screen.findByTestId('usdc-state-unknown');
    expect(told()).toEqual(NOT_TOLD);
  });

  it('the card of a finished conversion points to nothing that can be hidden', async () => {
    const swap = swapXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(CONVERTED(swap.hash)) });
    show();
    await getQuote();
    await press('usdc-convert');
    expect((await screen.findByTestId('usdc-converted')).textContent).not.toContain('shown above');
  });
});

// Two elements of this card had one test id: the base's line about the event's own wallet keeps it.
it('the choice between XLM and USDC has a test id of its own', async () => {
  api({});
  show();
  const choice = await screen.findByTestId('usdc-source-choice');
  expect(choice).toContainElement(screen.getByTestId('funding-source-xlm'));
  expect(choice).toContainElement(screen.getByTestId('funding-source-usdc'));
  expect(screen.getByTestId('funding-source')).toHaveTextContent("Only pay from this event's own wallet");
});

describe('nothing is offered for an ended event', () => {
  it('a closed card shows no choice and no quote button, whatever the funding answer says', async () => {
    api({});
    show(fundingWith(), { closed: 'This event has ended, so it takes no more funding.' });
    await screen.findByTestId('funding-closed');
    expect(screen.queryByTestId('funding-source-usdc')).toBeNull();
    expect(screen.queryByTestId('usdc-panel')).toBeNull();
  });

  it("the funding answer's own reason (project_closed) offers nothing either, before the page has heard that the event ended", async () => {
    api({});
    show(fundingWith({ eligible: false, reason: 'project_closed' }));
    await screen.findByTestId('fund-with-wallet');
    expect(screen.queryByTestId('funding-source-usdc')).toBeNull();
  });

  it('a conversion that is still unresolved when the event ends stays on the closed card', async () => {
    const swap = swapXdr();
    const held = fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) });
    api({ [CONFIRM]: confirmed(makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil })) });
    show(held, { closed: 'This event has ended, so it takes no more funding.' });
    await screen.findByTestId('usdc-checking');
    expect(screen.getByTestId('funding-closed')).toBeInTheDocument();
  });
});

// Ended: nothing is offered any more, on either route (section 15), and nothing unfinished is hidden.
describe('the card of an ended event shows what is unfinished and offers only to look', () => {
  const ENDED = { closed: 'This event has ended, so it takes no more funding.' };

  it('a prepared conversion: Check again, and no asking of the wallet again although its time limit is ahead', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const closedNow = makeAttempt('CLOSED', { txHash: swap.hash, validUntil: swap.validUntil });
    const fetchMock = api({ [CONFIRM]: { body: { attempt: closedNow, funding: makeFunding(), serverTime: serverTime() } } });
    show(fundingWith({ attempt: prepared }), ENDED);
    await screen.findByTestId('usdc-checking');
    expect(screen.queryByTestId('usdc-ask-again'), 'the server refuses it for an ended event, so it is not offered').toBeNull();
    // It landed after all: what it came to is said on the closed card too.
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent('Nothing more is being paid for this event from this conversion. The 6 XLM you converted arrived in your wallet and is yours.');
    expect(keysOf(fetchMock)).toEqual([CONFIRM]);
    nothingSigned();
  });

  it('a payment prepared after the conversion: its amount and Check again, and no Fund event, in a button or in words', async () => {
    const until = new Date(Date.now() + 100_000).toISOString();
    api({});
    show(fundingWith({ attempt: CONVERTED('c'.repeat(64), { deposit: { state: 'PREPARED', amountAtomic: '60000000', validUntil: until } }) }), ENDED);
    const box = await screen.findByTestId('usdc-checking-deposit');
    expect(screen.getByTestId('usdc-deposit-amount')).toHaveTextContent('6 XLM');
    expect(screen.getByTestId('usdc-check-again')).toBeEnabled();
    expect(screen.queryByTestId('usdc-fund-event')).toBeNull();
    expect(box).toHaveTextContent('Check again asks NovaGift to look on Stellar for it; it never asks your wallet.');
    expect(box.textContent).not.toMatch(/Fund event|resume funding/i);
  });

  it('a conversion status that cannot be read is said here too: something unfinished may be behind it', async () => {
    api({});
    show({ ...makeFunding(), conversion: { enabled: true } as unknown as FundingConversion }, ENDED);
    expect(await screen.findByTestId('usdc-unreadable')).toHaveTextContent('NovaGift could not read the status of a USDC conversion for this event, so funding is paused here. Refresh the page.');
    expect(screen.getByTestId('funding-closed')).toBeInTheDocument();
  });
});

// R-10: with the server flag off nothing is prepared, also not again; what was released is followed to its end.
it('the route is switched off while a conversion is prepared: it stays on the card with Check again, and asking the wallet again is not offered', async () => {
  sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
  const swap = swapXdr();
  api({});
  show(fundingWith({ enabled: false, reason: 'disabled', attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
  await screen.findByTestId('usdc-checking');
  expect(screen.getByTestId('usdc-check-again')).toBeEnabled();
  expect(screen.queryByTestId('usdc-ask-again')).toBeNull();
  expect(screen.queryByTestId('fund-with-wallet')).toBeNull();
});

describe('a prepared conversion after a reload', () => {
  it('Ask my wallet again asks the server with the tab\'s kept key, gets the same transaction, and it is signed and submitted once', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const fetchMock = api({ [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(CONVERTED(swap.hash)) });
    show(fundingWith({ attempt: prepared }));
    await screen.findByTestId('usdc-checking');
    expect(screen.getByTestId('usdc-again-max')).toHaveTextContent('1.2060000 USDC');
    await press('usdc-ask-again');
    await screen.findByTestId('usdc-converted');
    expect(keysSent(fetchMock, PREPARE_CONVERSION)).toEqual(['kept-by-this-tab-0001', 'kept-by-this-tab-0001']);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.submitTransaction.mock.calls[0][1]).toEqual({ skipMemoRequiredCheck: true });
  });

  it('the offer to ask the wallet again names what, the most, the fee and the limit before any press, and goes away by itself before the quote is over', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const swap = swapXdr();
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const fetchMock = api({ [CONFIRM]: confirmed(prepared) });
    show(fundingWith({ attempt: prepared }));
    expect(await screen.findByTestId('usdc-ask-again')).toBeEnabled();
    expect(screen.getByTestId('usdc-again-receive')).toHaveTextContent('6 XLM, into your own wallet');
    expect(screen.getByTestId('usdc-again-max')).toHaveTextContent(/Spend at most.*simulated.*1\.2060000 USDC/);
    expect(screen.getByTestId('usdc-again-fee')).toHaveTextContent('At most 0.00001 XLM');
    expect(screen.getByTestId('usdc-again-until')).toHaveTextContent('Approve before ');
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.getByTestId('usdc-ask-again'), '10 of the quote\'s 30 seconds are left').toBeEnabled();
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(screen.queryByTestId('usdc-ask-again'), 'too few seconds are left to sign it').toBeNull();
    expect(screen.queryByTestId('usdc-ask-again-terms')).toBeNull();
    expect(screen.getByTestId('usdc-checking'), 'only the ledger says what became of it').toBeInTheDocument();
    expect(keysOf(fetchMock)).not.toContain(PREPARE_CONVERSION);
    nothingSigned();
  });

  it('in a window whose key did not prepare it, the server hands out nothing: the page says so, asks no wallet and stops offering it', async () => {
    const swap = swapXdr();
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    api({ [PREPARE_CONVERSION]: refusal(409, 'conversion_pending', { attempt: prepared }), [CONFIRM]: confirmed(prepared) });
    show(fundingWith({ attempt: prepared }));
    await press('usdc-ask-again');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(
      'This conversion was prepared in another window, or your wallet has made another transaction since it was prepared, so this page did not ask your wallet for it. NovaGift keeps checking Stellar for it.',
    );
    nothingSigned();
    expect(screen.queryByTestId('usdc-ask-again')).toBeNull();
  });

  it('Check again asks the server what became of it and never the wallet', async () => {
    const swap = swapXdr();
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    const fetchMock = api({ [CONFIRM]: confirmed(makeAttempt('EXPIRED', { txHash: swap.hash, validUntil: swap.validUntil })) });
    show(fundingWith({ attempt: prepared }));
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent(
      'The conversion did not happen, and it no longer can: it did not reach Stellar before its time limit, or another transaction from your wallet took its place. No USDC left your wallet for it. You can get a new quote or pay with XLM.',
    );
    expect(keysOf(fetchMock)).toEqual([CONFIRM]);
    nothingSigned();
  });

  it('a conversion that failed on Stellar is said with Horizon\'s own name for why', async () => {
    const swap = swapXdr();
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    api({ [CONFIRM]: confirmed(makeAttempt('FAILED', { txHash: swap.hash, validUntil: swap.validUntil, failureCode: 'op_over_source_max' })) });
    show(fundingWith({ attempt: prepared }));
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent(
      'The conversion did not go through: the price moved above your maximum, so Stellar cancelled it. No USDC was spent. The network fee of 0.00001 XLM was charged. You can get a new quote or pay with XLM.',
    );
  });
});

// Whoever began to pay from USDC is not put back on XLM, with its button live, because the conversion came to nothing.
describe('after a conversion that did not go through the choice stays on USDC', () => {
  const stays = async () => {
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent('You can get a new quote or pay with XLM.');
    expect(screen.getByTestId('funding-source-usdc')).toBeChecked();
    expect(screen.getByTestId('usdc-get-quote')).toBeEnabled();
    expect(screen.queryByTestId('fund-with-wallet')).toBeNull();
  };
  const ends = ['FAILED', 'EXPIRED'] as const;

  it.each(ends)('%s, in the page that made it', async (state) => {
    const built = swapXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(built), [CONFIRM]: confirmed(makeAttempt(state, { txHash: built.hash })) });
    mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    await press('usdc-convert');
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
    await stays();
  });

  it.each(ends)('%s, after the page was loaded again in between; XLM is still there for whoever chooses it', async (state) => {
    const swap = swapXdr();
    api({ [CONFIRM]: confirmed(makeAttempt(state, { txHash: swap.hash })) });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
    await press('usdc-check-again');
    await stays();
    nothingSigned();
    await press('funding-source-xlm');
    expect(screen.getByTestId('fund-with-wallet')).toBeEnabled();
  });

  it('an event without a conversion opens on XLM as before', async () => {
    api({});
    show();
    expect(await screen.findByTestId('funding-source-xlm')).toBeChecked();
    expect(screen.getByTestId('fund-with-wallet')).toBeEnabled();
  });
});

// A reload mounts the card afresh over what the server and this tab still hold. Whatever that is, the wallet waits for a press.
describe('a reload never opens a wallet prompt without a press', () => {
  const swap = () => swapXdr();
  it.each<[string, () => Funding, string]>([
    ['a prepared conversion this tab may ask for again', () => { const s = swap(); return fundingWith({ attempt: makeAttempt('PREPARED', { txHash: s.hash, validUntil: s.validUntil }) }); }, 'usdc-ask-again'],
    ['a converted attempt', () => fundingWith({ attempt: CONVERTED('c'.repeat(64)) }), 'usdc-resume-funding'],
    ['a deposit prepared after the conversion', () => fundingWith({ attempt: CONVERTED('c'.repeat(64), { deposit: { state: 'PREPARED', amountAtomic: '60000000', validUntil: new Date(Date.now() + 100_000).toISOString() } }) }), 'usdc-fund-event'],
    ['a live quote', () => fundingWith(), 'usdc-convert'],
  ])('%s: the way on is on screen, and nothing is prepared or signed however long the page stays open', async (_what, held, button) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    if (button === 'usdc-convert') noteQuote('proj_1', { key: 'usdc-quote-noted-0001', owner: OWNER, dueAtomic: '60000000', issuer: USDC_ISSUER, attemptId: 'att_1', expiresAt: EXPIRES_AT });
    const funding = held();
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [FUNDING]: { body: { funding } }, [CONFIRM]: () => ({ body: { attempt: funding.conversion?.attempt, funding, serverTime: serverTime() } }) });
    show(funding);
    await waitFor(() => expect(screen.getByTestId(button)).toBeEnabled());
    // Long enough for several of the page's own checks, and the page gets the focus back meanwhile.
    for (let i = 0; i < 4; i++) {
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      await act(async () => void window.dispatchEvent(new Event('focus')));
    }
    nothingSigned();
    const asked = keysOf(fetchMock);
    expect(asked.filter((k) => k === PREPARE || k === PREPARE_CONVERSION), 'nothing is prepared without a press').toEqual([]);
  });
});

describe("the quote's own key (quoteMemory) is never the window's key", () => {
  it('a quote is asked for under a key of its own, which is what the tab notes for a reload; no window key is made for a quote', async () => {
    const fetchMock = api({ [QUOTE]: quoteAnswer() });
    show();
    await getQuote();
    const [quoteKey] = keysSent(fetchMock, QUOTE);
    expect(readQuoteNote('proj_1')).toMatchObject({ key: quoteKey, owner: OWNER, dueAtomic: '60000000', issuer: USDC_ISSUER, attemptId: 'att_1' });
    expect(sessionStorage.getItem(KEPT), 'asking for a price reserves nothing, so it needs no window key').toBeNull();
  });

  it('after a reload the same quote is asked for again with its own key and shown; the window key is not sent with it', async () => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    noteQuote('proj_1', { key: 'usdc-quote-noted-0001', owner: OWNER, dueAtomic: '60000000', issuer: USDC_ISSUER, attemptId: 'att_1', expiresAt: EXPIRES_AT });
    const fetchMock = api({ [QUOTE]: quoteAnswer() });
    show();
    await screen.findByTestId('usdc-quote');
    expect(keysSent(fetchMock, QUOTE)).toEqual(['usdc-quote-noted-0001']);
    expect(requestsOf(fetchMock).find((r) => r.key === QUOTE)?.body).toEqual({ expectedDueAtomic: '60000000', sourceAsset: { code: 'USDC', issuer: USDC_ISSUER } });
    nothingSigned();
  });

  it("a note of another wallet's quote asks nothing and is dropped", async () => {
    noteQuote('proj_1', { key: 'usdc-quote-key-0001', owner: stranger.publicKey(), dueAtomic: '60000000', issuer: USDC_ISSUER, attemptId: 'att_1', expiresAt: EXPIRES_AT });
    const fetchMock = api({ [QUOTE]: quoteAnswer() });
    show();
    await waitFor(() => expect(readQuoteNote('proj_1')).toBeNull());
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(conversionRequests(fetchMock)).toEqual([]);
  });

  it.each<[string, Partial<ConversionAttempt>]>([
    ['another quote on the same terms', { id: 'att_7' }],
    ['of USDC of another issuer', { sourceAsset: { type: 'credit_alphanum4', code: 'USDC', issuer: stranger.publicKey() } }],
    ['good until another time', { expiresAt: '2026-12-23T12:00:45.000Z' }],
  ])('the repeated answer is %s: it is not shown, and the note goes', async (_what, over) => {
    noteQuote('proj_1', { key: 'usdc-quote-key-0001', owner: OWNER, dueAtomic: '60000000', issuer: USDC_ISSUER, attemptId: 'att_1', expiresAt: EXPIRES_AT });
    const fetchMock = api({ [QUOTE]: quoteAnswer(makeAttempt('QUOTED', over)) });
    show();
    await waitFor(() => expect(keysSent(fetchMock, QUOTE)).toEqual(['usdc-quote-key-0001']));
    await waitFor(() => expect(readQuoteNote('proj_1')).toBeNull());
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
  });

  it('a note for another amount, or one whose quote is over on the server\'s clock, asks nothing and is dropped', async () => {
    noteQuote('proj_1', { key: 'usdc-quote-noted-0001', owner: OWNER, dueAtomic: '50000000', issuer: USDC_ISSUER, attemptId: 'att_1', expiresAt: EXPIRES_AT });
    const fetchMock = api({ [QUOTE]: quoteAnswer() });
    show();
    await screen.findByTestId('funding-source-usdc');
    await waitFor(() => expect(readQuoteNote('proj_1')).toBeNull());
    cleanup();
    noteQuote('proj_1', { key: 'usdc-quote-noted-0002', owner: OWNER, dueAtomic: '60000000', issuer: USDC_ISSUER, attemptId: 'att_1', expiresAt: SERVER_NOW });
    show();
    await screen.findByTestId('funding-source-usdc');
    await waitFor(() => expect(readQuoteNote('proj_1')).toBeNull());
    expect(conversionRequests(fetchMock)).toEqual([]);
  });
});

// Review 10, finding 7. A reloaded page knows of the first purchase only what the server says (attempt.previous).
describe('a further conversion, although an earlier one was converted, after a reload', () => {
  const PREVIOUS = { id: 'att_0', state: 'CONVERTED' as const, destAtomic: '60000000', actualSourceAtomic: '11990000' };
  const reloaded = (over: Partial<ConversionAttempt> = {}) => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    const swap = swapXdr();
    const attempt = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil, previous: PREVIOUS, ...over });
    const fetchMock = api({ [PREPARE_CONVERSION]: preparedConversion(swap, { previous: PREVIOUS, ...over }), [CONFIRM]: confirmed(CONVERTED(swap.hash, { previous: PREVIOUS })) });
    show(fundingWith({ attempt }));
    return { fetchMock, swap };
  };

  it('the card still says that USDC was converted before, what it cost, and that approving spends USDC once more', async () => {
    reloaded();
    const card = await screen.findByTestId('usdc-checking');
    expect(screen.getByTestId('usdc-previous')).toHaveTextContent(
      'You already converted 1.1990000 USDC (simulated) into 6 XLM for this event, and NovaGift has not recorded a payment to the event from it. This is a further conversion: approving it spends USDC once more.',
    );
    expect(card, 'which would be untrue beside it').not.toHaveTextContent('Nothing is converted twice');
  });

  it('the wallet is not asked again before that is acknowledged, each time', async () => {
    mocks.wallet.signXdr.mockRejectedValueOnce('User declined access');
    const { fetchMock } = reloaded();
    const ask = await screen.findByTestId('usdc-ask-again');
    expect(ask).toBeDisabled();
    const know = screen.getByTestId('usdc-again-acknowledge') as HTMLInputElement;
    expect(know).not.toBeChecked();
    expect(screen.getByLabelText('I know that I already converted USDC for this event, and that this spends USDC once more.')).toBe(know);
    await act(async () => void fireEvent.click(ask));
    expect(conversionRequests(fetchMock)).toEqual([]);
    await act(async () => void fireEvent.click(know));
    await press('usdc-ask-again');
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
  });

  it('declined, the acknowledgement is asked for once more; a first conversion asks for none', async () => {
    mocks.wallet.signXdr.mockRejectedValue('User declined access');
    const swap = swapXdr();
    const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil, previous: PREVIOUS });
    api({ [PREPARE_CONVERSION]: preparedConversion(swap, { previous: PREVIOUS }), [CONFIRM]: confirmed(prepared) });
    show(fundingWith({ attempt: prepared }));
    await act(async () => void fireEvent.click(await screen.findByTestId('usdc-again-acknowledge')));
    await press('usdc-ask-again');
    expect(await screen.findByTestId('usdc-notice')).toHaveAttribute('data-code', 'declined');
    expect(screen.getByTestId('usdc-again-acknowledge')).not.toBeChecked();
    expect(screen.getByTestId('usdc-ask-again')).toBeDisabled();
    cleanup();
    const first = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    show(fundingWith({ attempt: first }));
    await waitFor(() => expect(screen.getByTestId('usdc-ask-again')).toBeEnabled());
    expect(screen.queryByTestId('usdc-again-acknowledge')).toBeNull();
    expect(screen.queryByTestId('usdc-previous')).toBeNull();
    expect(screen.getByTestId('usdc-checking')).toHaveTextContent('Nothing is converted twice.');
  });

  it("asking again shows what the quote card showed: the estimated fee of the second approval, and that refunds are paid in XLM", async () => {
    reloaded({ previous: null, depositNetworkFeeAtomic: '200' });
    const box = await screen.findByTestId('usdc-ask-again-box');
    expect(screen.getByTestId('usdc-again-deposit-fee')).toHaveTextContent('Estimated network fee of funding the event afterwards, paid separately in XLM. It is read again then and can differ.about 0.00002 XLM');
    expect(box).toHaveTextContent('Refunds are paid in XLM.');
  });
});

describe('a converted attempt whose XLM is gone', () => {
  it('converting again is the organizer\'s explicit choice: it warns, and the new quote names the conversion it sets aside', async () => {
    const converted = fundingWith({ attempt: CONVERTED('c'.repeat(64)) });
    const previous = { id: 'att_1', state: 'CONVERTED' as const, destAtomic: '60000000', actualSourceAtomic: '12000000' };
    const fetchMock = api({ [QUOTE]: quoteAnswer(makeAttempt('QUOTED', { id: 'att_2', previous })) });
    show(converted);
    await press('usdc-convert-again');
    expect(await screen.findByTestId('usdc-again-warning')).toHaveTextContent('Converting again spends more USDC.');
    expect(conversionRequests(fetchMock), 'the choice alone asks nothing').toEqual([]);
    await press('usdc-get-quote');
    await screen.findByTestId('usdc-quote');
    expect(requestsOf(fetchMock).find((r) => r.key === QUOTE)?.body).toEqual({ expectedDueAtomic: '60000000', sourceAsset: { code: 'USDC', issuer: USDC_ISSUER }, acknowledgeConversionId: 'att_1' });
    expect(readQuoteNote('proj_1'), 'that choice is not kept across a reload, so its quote is not either').toBeNull();
  });

  it('Go back without converting again: the warning and the further quote are gone, nothing was asked of the wallet, and Resume funding pays from the first conversion', async () => {
    const payment = depositXdr();
    const converted = fundingWith({ attempt: CONVERTED('c'.repeat(64)) });
    const previous = { id: 'att_1', state: 'CONVERTED' as const, destAtomic: '60000000', actualSourceAtomic: '12000000' };
    const further = quoteAnswer(makeAttempt('QUOTED', { id: 'att_2', previous }));
    const fetchMock = api({ [FUNDING]: { body: { funding: converted } }, [QUOTE]: { ...further, body: { ...further.body, funding: converted } }, [PREPARE]: reservedDeposit(payment) });
    show(converted);
    await press('usdc-convert-again');
    await press('usdc-get-quote');
    await screen.findByTestId('usdc-quote');
    await press('usdc-convert-again-cancel');
    for (const gone of ['usdc-again-warning', 'usdc-quote', 'usdc-convert']) expect(screen.queryByTestId(gone), gone).toBeNull();
    nothingSigned();
    await press('usdc-resume-funding');
    await waitFor(() => expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(mocks.wallet.signXdr.mock.calls.map(([xdr]) => xdr), 'the payment, and no second conversion').toEqual([payment.xdr]);
    expect(conversionRequests(fetchMock), 'the one further quote').toEqual([QUOTE]);
  });

  // Third review of the prototype, a minor finding: the retry showed nothing, and one more press was needed. The
  // server hands its live quote out again (findings-boundaries.test.ts); here it must reach the card.
  it('the answer with that further quote is lost: the choice stands, and one more press shows the quote the server still holds, with the time it has left', async () => {
    const previous = { id: 'att_1', state: 'CONVERTED' as const, destAtomic: '60000000', actualSourceAtomic: '12000000' };
    let asked = 0;
    const fetchMock = api({
      [QUOTE]: () => {
        asked += 1;
        if (asked === 1) throw new TypeError('Failed to fetch'); // the server made it, and its answer never came
        return quoteAnswer(makeAttempt('QUOTED', { id: 'att_2', previous }));
      },
    });
    show(fundingWith({ attempt: CONVERTED('c'.repeat(64)) }));
    await press('usdc-convert-again');
    await press('usdc-get-quote');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('Could not reach NovaGift.');
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
    expect(screen.getByTestId('usdc-again-warning'), 'the choice still stands').toHaveTextContent('Converting again spends more USDC.');
    await press('usdc-get-quote');
    expect(await screen.findByTestId('usdc-quote')).toBeInTheDocument();
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
    expect(screen.getByTestId('usdc-convert'), 'and it can be used').toBeInTheDocument();
    const asks = requestsOf(fetchMock).filter((r) => r.key === QUOTE).map((r) => r.body as { acknowledgeConversionId?: string });
    expect(asks.map((body) => body.acknowledgeConversionId), 'both name the conversion they set aside').toEqual(['att_1', 'att_1']);
    nothingSigned();
  });

  it('that choice is for the conversion it named: when the card shows another one, it is over', async () => {
    api({});
    show(fundingWith({ attempt: CONVERTED('c'.repeat(64)) }));
    await press('usdc-convert-again');
    await screen.findByTestId('usdc-again-warning');
    await act(async () => pageReads(fundingWith({ attempt: CONVERTED('d'.repeat(64), { id: 'att_3' }), serverNow: '2026-12-23T12:00:13.000Z' })));
    expect(screen.queryByTestId('usdc-again-warning')).toBeNull();
    expect(screen.getByTestId('usdc-resume')).toBeInTheDocument();
  });

  it('right after the conversion the card offers Fund event and Finish later; loaded again, the same event offers Resume funding', async () => {
    const swap = swapXdr();
    const converted = CONVERTED(swap.hash);
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(converted) });
    show();
    await getQuote();
    await press('usdc-convert');
    await screen.findByTestId('usdc-converted');
    await waitFor(() => expect(screen.getByTestId('usdc-fund-event')).toBeEnabled());
    expect(screen.getByTestId('usdc-fund-event')).toHaveTextContent('Fund event');
    expect(screen.getByTestId('usdc-finish-later')).toHaveTextContent('Finish later');
    expect(screen.queryByTestId('usdc-resume-funding')).toBeNull();
    expect(screen.queryByTestId('fund-with-wallet'), 'one way to pay, not two').toBeNull();
    cleanup();
    show(fundingWith({ attempt: converted }));
    await screen.findByTestId('usdc-resume-funding');
    expect(screen.getByTestId('usdc-resume')).toHaveTextContent('Your event still needs funding.');
    expect(screen.queryByTestId('usdc-fund-event')).toBeNull();
  });

  it('Finish later puts the converted card away without asking anything; Resume funding is then the way on', async () => {
    const swap = swapXdr();
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(CONVERTED(swap.hash)) });
    show();
    await getQuote();
    await press('usdc-convert');
    await screen.findByTestId('usdc-converted');
    expect(screen.getByTestId('usdc-next-fee')).toHaveTextContent('0.00001 XLM');
    const before = keysOf(fetchMock).length;
    await press('usdc-finish-later');
    await screen.findByTestId('usdc-resume-funding');
    expect(keysOf(fetchMock)).toHaveLength(before);
  });
});

it('the reconcile route is the deposit hook\'s own: nothing here asks it by itself', async () => {
  const fetchMock = api({ [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: null } } });
  show();
  await screen.findByTestId('funding-source-usdc');
  expect(keysOf(fetchMock)).toEqual([]);
});

// Review 13, finding 1. After a payment in XLM that was declined, or left, and a reload, the server says that something of
// this wallet is unresolved, and this page has no conversion to show for it. USDC went away without a word, and only a
// press on Fund with wallet made NovaGift look again.
describe('something of this wallet that is not settled keeps USDC away, and there is no conversion of this event to show', () => {
  const SCAN = 'POST /api/qr/projects/proj_1/deposits/scan';
  const inTheWay = (): Funding => fundingWith({ eligible: false, reason: 'unresolved_attempt', attempt: null });
  const nothingScanned = { body: { funding: makeFunding(), recorded: 0, found: 0, refused: 0, complete: true } };
  type Look = { recorded?: number; funding?: Funding; attempt?: Record<string, unknown> | null; otherProjectId?: string | null };
  /** The 200 answer of POST /deposits/reconcile: its funding has no word about a conversion. */
  const looked = (over: Look = {}) => ({ body: { funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: null, serverTime: serverTime(), ...over } });
  const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
  const reserved = (validUntil: string, over: Record<string, unknown> = {}) => ({ kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil, mine: false, pastLimit: false, ...over });
  const at = (iso: string) => new Date(iso).toLocaleTimeString();
  const theCard = () => screen.findByTestId('usdc-in-the-way');
  const offered = async () => {
    await waitFor(() => expect(screen.getByTestId('funding-source-usdc')).toBeEnabled());
    expect(screen.queryByTestId('usdc-in-the-way')).toBeNull();
  };
  /** One Check again on the page, whoever would offer it. */
  const oneCheckAgain = () => expect(screen.getAllByRole('button', { name: 'Check again' })).toEqual([screen.getByTestId('usdc-check-again')]);

  it('after a reload the card says so and offers Check again; nothing is asked by itself, paying in XLM stays, and nobody is told how to transfer by hand', async () => {
    const fetchMock = api({});
    show(inTheWay());
    expect(await theCard()).toHaveTextContent(
      'An earlier payment or conversion is not settled yetA payment or a conversion was prepared for this wallet earlier, here or in another window or device, for this event or for another one, and its outcome is not known yet. Until it is, USDC is not offered here, and a transfer by hand could pay for this event twice.Check again has NovaGift look on Stellar for it; it never asks your wallet. The details for a transfer by hand are shown again once it is settled.Check again',
    );
    oneCheckAgain();
    expect(screen.queryByTestId('funding-source-usdc')).toBeNull();
    expect(screen.getByTestId('fund-with-wallet')).toBeEnabled();
    expect(screen.getByTestId('funding-amount-due')).toHaveTextContent('6 XLM');
    for (const id of ['funding-destination', 'funding-memo']) expect(screen.queryByTestId(id), id).toBeNull();
    expect(keysOf(fetchMock)).toEqual([]);
    nothingSigned();
  });

  it('Check again has NovaGift look and reads the event again: once it is over USDC is offered, and no wallet was asked', async () => {
    const fetchMock = api({ [RECONCILE]: looked(), [SCAN]: nothingScanned });
    show(inTheWay());
    await press('usdc-check-again');
    await offered();
    const asked = keysOf(fetchMock);
    expect(asked.filter((key) => key === RECONCILE)).toHaveLength(1);
    expect(asked.at(-1), 'what is offered is the server\'s word after the look').toBe(FUNDING);
    expect(asked).not.toContain(PREPARE);
    expect(screen.getByTestId('funding-destination')).toBeInTheDocument();
    nothingSigned();
  });

  it.each([
    ['prepared by this very window', true],
    ['prepared in another window, or before the tab was closed', false],
  ])('a payment of this event that can still be completed (%s): how much and until when, and Check again stays', async (_what, mine) => {
    const until = inSeconds(120);
    const fetchMock = api({ [RECONCILE]: [looked({ attempt: reserved(until, { mine }) }), looked()] as Routes[string], [SCAN]: nothingScanned, [FUNDING]: [{ body: { funding: inTheWay() } }, { body: { funding: fundingWith() } }] as Routes[string] });
    show(inTheWay());
    await press('usdc-check-again');
    await waitFor(() => expect(screen.getByTestId('usdc-in-the-way')).toHaveTextContent('can be completed until'));
    expect(await theCard()).toHaveTextContent(
      'An earlier payment is not settled yetA payment of 6 XLM for this event was prepared earlier, here or in another window or device, and its outcome is not known yet. Until it is, USDC is not offered here, and a transfer by hand could pay for this event twice. It can be completed until ' + withStop(at(until)) + ' If it is not, press Check again about ten seconds after that.Check again has NovaGift look on Stellar for it; it never asks your wallet. The details for a transfer by hand are shown again once it is settled.Check again',
    );
    oneCheckAgain();
    expect(screen.queryByTestId('funding-error'), 'said once').toBeNull();
    expect(document.body, 'nor the opposite beside it').not.toHaveTextContent('You can pay now');
    expect(screen.queryByTestId('funding-source-usdc')).toBeNull();
    await press('usdc-check-again');
    await offered();
    expect(keysOf(fetchMock).filter((key) => key === RECONCILE)).toHaveLength(2);
    nothingSigned();
  });

  it.each([
    ['the server says so', () => reserved(inSeconds(-8), { pastLimit: true })],
    ['its time is before the server\'s', () => reserved(inSeconds(-2))],
  ])('past its time limit and not proven over yet (%s): said as that, and never as over', async (_what, attempt) => {
    const held = attempt();
    api({ [RECONCILE]: looked({ attempt: held }), [FUNDING]: { body: { funding: inTheWay() } } });
    show(inTheWay());
    await press('usdc-check-again');
    await waitFor(() => expect(screen.getByTestId('usdc-in-the-way')).toHaveTextContent('Its time limit, ' + at(held.validUntil) + ', has passed, and NovaGift is confirming with Stellar that it can no longer happen. Press Check again in about ten seconds.'));
    expect(screen.queryByTestId('funding-source-usdc')).toBeNull();
    oneCheckAgain();
  });

  it('more than ten minutes past it and still not settled: that this needs support is said, as the deposit says it', async () => {
    api({ [RECONCILE]: looked({ attempt: reserved(inSeconds(-11 * 60), { pastLimit: true }) }), [FUNDING]: { body: { funding: inTheWay() } } });
    show(inTheWay());
    await press('usdc-check-again');
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('contact NovaGift support');
    expect(await theCard()).not.toHaveTextContent('ten seconds');
    oneCheckAgain();
  });

  it('a payment or conversion of this wallet for another event: the way to it stays, and Check again here is enough once it is over', async () => {
    const fetchMock = api({ [RECONCILE]: [looked({ otherProjectId: 'proj_2' }), looked()] as Routes[string], [SCAN]: nothingScanned, [FUNDING]: [{ body: { funding: inTheWay() } }, { body: { funding: fundingWith() } }] as Routes[string] });
    show(inTheWay());
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-other-event')).toHaveAttribute('href', '/studio/projects/proj_2#funding');
    expect(await theCard()).toHaveTextContent(
      'An earlier payment or conversion is not settled yetA payment or a conversion of this wallet for another event is not settled yet. Until it is, nothing can be prepared for this event, in USDC or in XLM. You can finish it there. If you do not, press Check again here in a few minutes: once its time limit has passed, that is enough.Check again has NovaGift look on Stellar for it; it never asks your wallet. The details for a transfer by hand are shown again once it is settled.Check againOpen that event',
    );
    expect(screen.queryByTestId('funding-error'), 'said once').toBeNull();
    oneCheckAgain();
    await press('usdc-check-again');
    await offered();
    expect(screen.queryByTestId('usdc-other-event')).toBeNull();
    expect(keysOf(fetchMock)).not.toContain(PREPARE);
    nothingSigned();
  });

  it('a quote right after that Check again is put off by the server (that was a look), and waited out by itself', async () => {
    const fetchMock = api({ [RECONCILE]: looked(), [SCAN]: nothingScanned, [QUOTE]: [refusal(429, 'look_throttled', { retryAfterSeconds: 0.4 }), quoteAnswer()] as Routes[string] });
    show(inTheWay());
    await press('usdc-check-again');
    await offered();
    await chooseUsdc();
    await press('usdc-get-quote');
    expect(await screen.findByTestId('usdc-notice')).toHaveAttribute('data-code', 'look_wait');
    await screen.findByTestId('usdc-quote', undefined, { timeout: 3000 });
    expect(new Set(keysSent(fetchMock, QUOTE)).size).toBe(1);
  });

  it('Check again itself is put off: waited out on screen, once, and then it looks', async () => {
    const fetchMock = api({ [RECONCILE]: [refusal(429, 'look_throttled', { retryAfterSeconds: 0.3 }), looked()] as Routes[string], [SCAN]: nothingScanned });
    show(inTheWay());
    await press('usdc-check-again');
    expect(await screen.findByText(/is looking once more/)).toBeInTheDocument();
    await waitFor(() => expect(keysOf(fetchMock).filter((key) => key === RECONCILE)).toHaveLength(2), { timeout: 3000 });
    await offered();
  });

  it('the look finds a payment that was made: it is recorded, the page hears it, and nothing is offered any more', async () => {
    const paid = makeFunding({ funded: 6 });
    api({ [RECONCILE]: looked({ recorded: 1, funding: paid }), [FUNDING]: { body: { funding: fundingWith({ eligible: false, reason: 'nothing_due' }, paid) } } });
    show(inTheWay());
    await press('usdc-check-again');
    await waitFor(() => expect(screen.getByTestId('funding-status')).toHaveTextContent('Funded'));
    expect(recorded).toHaveBeenCalled();
    expect(screen.queryByTestId('usdc-in-the-way')).toBeNull();
    nothingSigned();
  });

  it.each<[string, Routes, string]>([
    ['NovaGift could not look on Stellar', { [RECONCILE]: refusal(502, 'horizon_unavailable') }, 'funding-error'],
    ['the event could not be read after the look', { [RECONCILE]: looked(), [SCAN]: nothingScanned, [FUNDING]: refusal(503, 'horizon_unavailable') }, 'usdc-refusal'],
  ])('%s: said, the card stays, and Check again can be pressed again', async (_what, routes, where) => {
    api({ [FUNDING]: { body: { funding: inTheWay() } }, ...routes });
    show(inTheWay());
    await press('usdc-check-again');
    expect(await screen.findByTestId(where)).toHaveTextContent('Press Check again in a moment.');
    await theCard();
    expect(screen.queryByTestId('funding-source-usdc')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('usdc-check-again')).toBeEnabled());
    oneCheckAgain();
  });

  it('declined in this window and read again by the page: the same card, the same way on', async () => {
    const fetchMock = api({ [FUNDING]: [{ body: { funding: fundingWith() } }, { body: { funding: fundingWith() } }] as Routes[string], [PREPARE]: reservedDeposit(depositXdr()), [RECONCILE]: looked(), [SCAN]: nothingScanned });
    mocks.wallet.signXdr.mockRejectedValue(new Error('The user rejected this request.'));
    show();
    await press('fund-with-wallet');
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toBeEnabled());
    await act(async () => pageReads(inTheWay()));
    await theCard();
    await press('usdc-check-again');
    await offered();
    expect(keysOf(fetchMock).filter((key) => key === PREPARE), 'no second preparation was needed').toHaveLength(1);
    expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1);
  });

  it('while this window makes that payment, or waits for it, the payment\'s own words are shown and not this card', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const built = depositXdr();
    let approve: (signed: string) => void = () => {};
    mocks.wallet.signXdr.mockImplementation(() => new Promise<string>((resolve) => (approve = resolve)));
    api({ [PREPARE]: reservedDeposit(built), [FUNDING]: { body: { funding: inTheWay() } }, [DEPOSITS]: refusal(404, 'deposit_not_found') });
    show(inTheWay());
    await theCard();
    await press('fund-with-wallet');
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('usdc-in-the-way'), 'the wallet is asked').toBeNull();
    const signed = await signs(owner)(built.xdr);
    await act(async () => approve(signed));
    await screen.findByTestId('funding-pending');
    expect(screen.queryByTestId('usdc-in-the-way'), 'it is being confirmed').toBeNull();
    // The press asks again after two seconds and holds the lock meanwhile. It ends here, for another wallet's panel, and
    // not in the middle of a later example, whose lock it would take away.
    mocks.scope.now += 1;
    await act(() => vi.advanceTimersByTimeAsync(2_100));
    expect(heldHereForTest(), 'the press has ended').toEqual([]);
  });

  it('Fund with wallet is refused because of it: the page still has one Check again, and it settles both ways of paying', async () => {
    const until = inSeconds(90);
    api({ [PREPARE]: refusal(409, 'funding_in_progress', { attempt: reserved(until) }), [RECONCILE]: looked(), [SCAN]: nothingScanned, [FUNDING]: [{ body: { funding: inTheWay() } }, { body: { funding: fundingWith() } }] as Routes[string] });
    show(inTheWay());
    await press('fund-with-wallet');
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('can be completed until ' + at(until));
    await theCard();
    oneCheckAgain();
    await press('usdc-check-again');
    await offered();
    expect(screen.queryByTestId('deposit-recheck')).toBeNull();
    expect(screen.queryByTestId('funding-error')).toBeNull();
    nothingSigned();
  });

  it('USDC pressed while another window\'s payment waits: the refusal, and the card already says how much and until when', async () => {
    const until = inSeconds(100);
    api({ [QUOTE]: refusal(409, 'funding_in_progress', { attempt: reserved(until) }), [FUNDING]: { body: { funding: inTheWay() } } });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    const refused = await screen.findByTestId('usdc-refusal');
    expect(refused).toHaveAttribute('data-code', 'funding_in_progress');
    expect(refused.textContent).toBe('A payment for this event is already in progress, so no conversion was started and your wallet was not asked.');
    expect(await theCard()).toHaveTextContent('A payment of 6 XLM for this event was prepared earlier, here or in another window or device, and its outcome is not known yet. Until it is, USDC is not offered here, and a transfer by hand could pay for this event twice. It can be completed until ' + withStop(at(until)));
    oneCheckAgain();
  });

  it('the look meets a conversion of this event: the event\'s own answer shows it, as every conversion', async () => {
    const swap = swapXdr();
    const held = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    api({ [RECONCILE]: looked({ attempt: reserved(swap.validUntil, { kind: 'CONVERSION', route: 'USDC' }) }), [FUNDING]: { body: { funding: fundingWith({ attempt: held }) } } });
    show(inTheWay());
    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    expect(screen.queryByTestId('usdc-in-the-way')).toBeNull();
    oneCheckAgain();
  });

  it('what a look named goes with it: something new in the way is not said to be that', async () => {
    api({ [RECONCILE]: looked({ otherProjectId: 'proj_2' }), [FUNDING]: { body: { funding: inTheWay() } } });
    show(inTheWay());
    await press('usdc-check-again');
    await screen.findByTestId('usdc-other-event');
    await waitFor(() => expect(screen.getByTestId('usdc-check-again')).toBeEnabled()); // its own reading is over too
    await act(async () => pageReads(fundingWith()));
    await offered();
    await act(async () => pageReads(inTheWay()));
    expect(await theCard()).toHaveTextContent('for this event or for another one');
    expect(screen.queryByTestId('usdc-other-event')).toBeNull();
  });

  it('the wallet is another account\'s by now: nothing of it is shown, and nothing is asked', async () => {
    const fetchMock = api({});
    mocks.wallet.publicKey = stranger.publicKey();
    show(inTheWay());
    await screen.findByTestId('usdc-account-changed');
    expect(screen.queryByTestId('usdc-in-the-way')).toBeNull();
    expect(keysOf(fetchMock)).toEqual([]);
  });

  it('an ended event, or one that is funded, says nothing of it', async () => {
    api({});
    show(inTheWay(), { closed: ENDED_WORDS });
    await screen.findByTestId('funding-closed');
    expect(screen.queryByTestId('usdc-in-the-way')).toBeNull();
    cleanup();
    show(fundingWith({ eligible: false, reason: 'unresolved_attempt', attempt: null }, makeFunding({ funded: 6 })));
    await screen.findByTestId('funding-status');
    expect(screen.queryByTestId('usdc-in-the-way')).toBeNull();
  });
});

// Review 13, finding 2. Check again on a conversion that may have happened was answered in the words of a press that had
// started nothing.
describe('Check again could not find out what became of a conversion', () => {
  const STILL_UNKNOWN = ', so the outcome of this conversion is not known yet: it may have happened. ';
  const SOON = 'Press Check again in a moment to look once more.';
  const UNREADABLE = "NovaGift's answer could not be read" + STILL_UNKNOWN + SOON;
  const JUST_NOW = 'NovaGift could not check it just now' + STILL_UNKNOWN + SOON;
  type Answer = [what: string, answer: Routes[string], code: string, said: string | RegExp];
  const answers: Answer[] = [
    ['Stellar could not be read (502)', refusal(502, 'horizon_unavailable'), 'horizon_unavailable', 'NovaGift could not read Stellar' + STILL_UNKNOWN + SOON],
    ['a limit on requests (429)', refusal(429, 'rate_limited'), 'rate_limited', 'NovaGift was asked too often in a short time' + STILL_UNKNOWN + SOON],
    ['the same, with the time to wait', refusal(429, 'rate_limited', { retryAfterSeconds: 40 }), 'rate_limited', /^NovaGift was asked too often in a short time, so the outcome of this conversion is not known yet: it may have happened\. Press Check again in about (39|40) seconds to look once more\.$/],
    ['the pace of its look (429)', refusal(429, 'look_throttled', { retryAfterSeconds: 9 }), 'look_throttled', 'NovaGift was asked too often in a short time' + STILL_UNKNOWN + 'Press Check again in about 9 seconds to look once more.'],
    ['a transaction it cannot match (502)', refusal(502, 'attempt_unverifiable'), 'attempt_unverifiable', 'A transaction prepared for this event is on Stellar, but NovaGift could not match it' + STILL_UNKNOWN + 'This needs NovaGift support. Check again looks once more.'],
    ['the same for another event of the wallet', refusal(502, 'attempt_unverifiable', { otherProjectId: 'proj_2' }), 'attempt_unverifiable', 'A transaction prepared for another event of this wallet is on Stellar, but NovaGift could not match it' + STILL_UNKNOWN + 'This needs NovaGift support. Check again looks once more.'],
    ['not the owner (403)', refusal(403, 'forbidden'), 'forbidden', 'NovaGift checks this only for the wallet that owns this event' + STILL_UNKNOWN + 'Sign in with that wallet, then press Check again to look once more.'],
    ['the event is not found (404)', refusal(404, 'project_not_found'), 'project_not_found', JUST_NOW],
    ['the event is not one of Studio (409)', refusal(409, 'not_eligible', { reason: 'not_studio_event' }), 'not_eligible', JUST_NOW],
    ['the request was not accepted (400)', refusal(400, 'validation_failed'), 'validation_failed', JUST_NOW],
    ['its key was not accepted (400)', refusal(400, 'invalid_idempotency_key'), 'invalid_idempotency_key', JUST_NOW],
    ['a failure that says nothing (500)', refusal(500, 'internal_server_error'), 'internal_server_error', JUST_NOW],
    ['an answer without the conversion in it', { body: { hello: 'there' } }, 'outcome_unknown', UNREADABLE],
    ['an answer whose funding cannot be read', () => ({ body: { attempt: makeAttempt('CONVERTED'), funding: null, serverTime: serverTime() } }), 'outcome_unknown', UNREADABLE],
  ];
  /** Words of a press that started nothing: about a conversion that may have happened none of them is known. */
  const NEVER = /nothing was|no conversion was|was not asked|not started|no USDC|is unchanged/i;

  it.each(answers)('%s', async (_what, answer, code, said) => {
    const swap = swapXdr();
    api({ [CONFIRM]: [answer, confirmed(CONVERTED(swap.hash))] as Routes[string] });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
    await press('usdc-check-again');
    const refused = await screen.findByTestId('usdc-refusal');
    expect(refused).toHaveAttribute('data-code', code);
    if (typeof said === 'string') expect(refused.textContent).toBe(said);
    else expect(refused.textContent).toMatch(said);
    expect(refused.textContent).not.toMatch(NEVER);
    expect(screen.getByTestId('usdc-checking'), 'the conversion stays on the card').toHaveTextContent(swap.hash);
    await press('usdc-check-again');
    await screen.findByTestId('usdc-converted');
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
    nothingSigned();
  });

  it('the connection is lost, or the sign-in has ended', async () => {
    const swap = swapXdr();
    for (const [failure, code, said] of [
      [new TypeError('Failed to fetch'), 'outcome_unknown', 'NovaGift could not be reached' + STILL_UNKNOWN + SOON],
      [Object.assign(new Error('Authentication required'), { code: 'AUTH_REQUIRED' }), 'session_ended', 'Your Studio session has ended' + STILL_UNKNOWN + 'Sign in again, then press Check again to look once more.'],
    ] as const) {
      const fetchMock = api({});
      const answered = fetchMock.getMockImplementation() as typeof fetch;
      fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith('/confirm') ? Promise.reject(failure) : answered(input, init)));
      show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
      await press('usdc-check-again');
      const refused = await screen.findByTestId('usdc-refusal');
      expect(refused).toHaveAttribute('data-code', code);
      expect(refused.textContent).toBe(said);
      cleanup();
    }
  });

  // Fourteenth review, B3: this one was prepared before, and may be on Stellar whatever this press came to.
  it.each<Answer>([
    ['Stellar could not be read (502)', refusal(502, 'horizon_unavailable'), 'horizon_unavailable', 'NovaGift could not read Stellar' + STILL_UNKNOWN + SOON],
    ['a failure that says nothing (500)', refusal(500, 'internal_server_error'), 'internal_server_error', JUST_NOW],
    ['the network asks for a high fee (503)', refusal(503, 'network_fee_high'), 'network_fee_high', JUST_NOW],
    ['a limit on requests (429)', refusal(429, 'rate_limited'), 'rate_limited', 'NovaGift was asked too often in a short time' + STILL_UNKNOWN + SOON],
    ['the pace of its look (429)', refusal(429, 'look_throttled', { retryAfterSeconds: 9 }), 'look_throttled', 'NovaGift was asked too often in a short time' + STILL_UNKNOWN + 'Press Check again in about 9 seconds to look once more.'],
    ['a transaction it cannot match (502)', refusal(502, 'attempt_unverifiable'), 'attempt_unverifiable', 'A transaction prepared for this event is on Stellar, but NovaGift could not match it' + STILL_UNKNOWN + 'This needs NovaGift support. Check again looks once more.'],
    ['a refusal this page has no words for (409)', refusal(409, 'something_new'), 'something_new', JUST_NOW],
    ['an answer that cannot be read', { body: { hello: 'there' } }, 'outcome_unknown', UNREADABLE],
    ['another transaction than the one on the card', () => preparedConversion(swapXdr({ maxTime: limitIn(20) })), 'outcome_unknown', UNREADABLE],
  ])('Ask my wallet again, answered with %s: the same words, and never that nothing was started', async (_what, answer, code, said) => {
    const swap = swapXdr();
    api({ [PREPARE_CONVERSION]: answer, [CONFIRM]: confirmed(CONVERTED(swap.hash)) });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
    await press('usdc-ask-again');
    const refused = await screen.findByTestId('usdc-refusal');
    expect(refused).toHaveAttribute('data-code', code);
    expect(refused.textContent).toBe(said);
    expect(refused.textContent).not.toMatch(NEVER);
    expect(screen.getByTestId('usdc-checking'), 'the conversion stays on the card').toHaveTextContent(swap.hash);
    expect(screen.getByTestId('usdc-ask-again'), 'and can be asked for again').toBeEnabled();
    await press('usdc-check-again');
    await screen.findByTestId('usdc-converted');
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
    nothingSigned();
  });

  it('Ask my wallet again, and the connection is lost or the sign-in has ended: the same', async () => {
    const swap = swapXdr();
    for (const [failure, code, said] of [
      [new TypeError('Failed to fetch'), 'outcome_unknown', 'NovaGift could not be reached' + STILL_UNKNOWN + SOON],
      [Object.assign(new Error('Authentication required'), { code: 'AUTH_REQUIRED' }), 'session_ended', 'Your Studio session has ended' + STILL_UNKNOWN + 'Sign in again, then press Check again to look once more.'],
    ] as const) {
      const fetchMock = api({});
      const answered = fetchMock.getMockImplementation() as typeof fetch;
      fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith('/att_1/prepare') ? Promise.reject(failure) : answered(input, init)));
      show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil }) }));
      await press('usdc-ask-again');
      const refused = await screen.findByTestId('usdc-refusal');
      expect(refused).toHaveAttribute('data-code', code);
      expect(refused.textContent).toBe(said);
      cleanup();
    }
    nothingSigned();
  });

  it('a conversion this window handed to Stellar: the same', async () => {
    const swap = swapXdr();
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: refusal(502, 'horizon_unavailable') });
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(mocks.submitTransaction).toHaveBeenCalledTimes(1));
    await press('usdc-check-again');
    expect((await screen.findByTestId('usdc-refusal')).textContent).toBe('NovaGift could not read Stellar' + STILL_UNKNOWN + SOON);
    expect(screen.getByTestId('usdc-checking')).toHaveTextContent(swap.hash);
  });
});

// Review 13, finding 4. "Your event is unchanged: you can get a new quote or pay with XLM" was said of an event that had
// been funded another way meanwhile, and of one that had ended.
describe('a conversion that is over: what became of it, and then what can be done now', () => {
  const FAILED = 'The conversion did not go through: the price moved above your maximum, so Stellar cancelled it. No USDC was spent. The network fee of 0.00001 XLM was charged.';
  const EXPIRED = 'The conversion did not happen, and it no longer can: it did not reach Stellar before its time limit, or another transaction from your wallet took its place. No USDC left your wallet for it.';
  const NEW_QUOTE = ' You can get a new quote or pay with XLM.';
  const FUNDED = ' This event is funded in full, so nothing more is due.';
  const ENDED = ' This event has ended, so it takes no more funding.';
  const paid = makeFunding({ funded: 6 });
  const NOW: [what: string, funding: Funding, closed: string | null, advice: string][] = [
    ['the amount is still due', fundingWith(), null, NEW_QUOTE],
    ['part of it is still due', fundingWith({}, makeFunding({ funded: 4 })), null, NEW_QUOTE],
    ['the event was funded another way', fundingWith({ eligible: false, reason: 'nothing_due' }, paid), null, FUNDED],
    ['the event has ended, as the page knows', fundingWith({ eligible: false, reason: 'project_closed' }), ENDED_WORDS, ENDED],
    ['the event has ended, as this answer says first', fundingWith({ eligible: false, reason: 'project_closed' }), null, ENDED],
    ['it has ended and was funded', fundingWith({ eligible: false, reason: 'project_closed' }, paid), ENDED_WORDS, ENDED],
    ['paying from USDC is switched off', fundingWith({ enabled: false, eligible: false, reason: 'disabled' }), null, ' You can pay with XLM.'],
    ['something else of this wallet is in the way', fundingWith({ eligible: false, reason: 'unresolved_attempt', attempt: null }), null, ' Something else that was prepared is not settled yet, as said above.'],
  ];
  const over = (state: 'FAILED' | 'EXPIRED', funding: Funding) => {
    const swap = swapXdr();
    const attempt = { txHash: swap.hash, validUntil: swap.validUntil };
    api({ [CONFIRM]: { body: { attempt: makeAttempt(state, attempt), funding, serverTime: serverTime() } } });
    return fundingWith({ attempt: makeAttempt('PREPARED', attempt) });
  };

  it.each(NOW)('%s', async (_what, funding, closed, advice) => {
    for (const [state, became] of [['FAILED', FAILED], ['EXPIRED', EXPIRED]] as const) {
      show(over(state, funding), { closed });
      await press('usdc-check-again');
      expect((await screen.findByTestId('usdc-notice')).textContent).toBe(became + advice);
      cleanup();
    }
  });

  it('what can be done changes while the sentence is on screen: only that changes with it', async () => {
    show(over('EXPIRED', fundingWith()));
    await press('usdc-check-again');
    expect((await screen.findByTestId('usdc-notice')).textContent).toBe(EXPIRED + NEW_QUOTE);
    await act(async () => pageReads(fundingWith({ eligible: false, reason: 'nothing_due', serverNow: '2026-12-23T12:00:09.000Z' }, paid)));
    expect(screen.getByTestId('usdc-notice').textContent).toBe(EXPIRED + FUNDED);
    await act(async () => endEvent());
    expect(screen.getByTestId('usdc-notice').textContent).toBe(EXPIRED + ENDED);
  });

  it('nothing was prepared, on an event that has been funded meanwhile: the same', async () => {
    api({
      [QUOTE]: quoteAnswer(),
      [PREPARE_CONVERSION]: refusal(500, 'internal_server_error'),
      [CONFIRM]: { body: { attempt: makeAttempt('EXPIRED', { txHash: null, validUntil: null }), funding: fundingWith({ eligible: false, reason: 'nothing_due' }, paid), serverTime: serverTime() } },
    });
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(screen.getByTestId('usdc-notice').textContent).toBe('No conversion was prepared, and your wallet was not asked for one.' + FUNDED));
    nothingSigned();
  });
});

// Review 13, finding 6. An event whose end time was changed under a quote: "The amount due is now 6 XLM, not the amount
// this page showed", of an amount that had not changed.
describe('the event was changed under a quote', () => {
  const pressed = async (routes: Routes) => {
    const fetchMock = api(routes);
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    if (routes[PREPARE_CONVERSION]) await press('usdc-convert');
    const refused = await screen.findByTestId('usdc-refusal');
    expect(refused).toHaveAttribute('data-code', 'funding_changed');
    expect(screen.queryByTestId('usdc-quote'), 'the quote is used up').toBeNull();
    expect(screen.getByTestId('usdc-get-quote')).toBeEnabled();
    nothingSigned();
    return { fetchMock, said: refused.textContent };
  };
  const SAME = 'This event was changed after this page showed it, so nothing was started. The amount due is still 6 XLM: get a new quote to go on.';

  it('the amount due is the same: it is not called changed, and a new quote is needed', async () => {
    expect((await pressed({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(409, 'funding_changed', { funding: fundingWith(), recorded: 0 }) })).said).toBe(SAME);
    cleanup();
    expect((await pressed({ [QUOTE]: refusal(409, 'funding_changed', { funding: fundingWith(), recorded: 0 }) })).said).toBe(SAME);
  });

  it('another amount is due: both are not the same, and that is said', async () => {
    const more = fundingWith({}, makeFunding({ required: 9 }));
    expect((await pressed({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(409, 'funding_changed', { funding: more, recorded: 0 }) })).said).toBe(
      'The amount due is now 9 XLM, not the amount this page showed, so nothing was started. Check the amount, then press again.',
    );
  });

  it('the refusal does not say what is due: nor does the page', async () => {
    expect((await pressed({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(409, 'funding_changed') })).said).toBe(
      'This event was changed after this page showed it, so nothing was started. Check the amount due, then get a new quote.',
    );
  });
});

// Review 13, finding 3. A quote is for the event, and its owner can have it on two devices. The server answers the second
// one's Convert with the conversion that the first one made.
describe('a quote that another device has converted already', () => {
  it.each<[string, () => Funding, string]>([
    ['the event still needs funding', () => fundingWith({ attempt: CONVERTED('c'.repeat(64)) }), 'usdc-converted'],
    ['the other device has funded it too', () => fundingWith({ eligible: false, reason: 'nothing_due' }, makeFunding({ funded: 6 })), 'funding-status'],
  ])('%s: the card shows it as it is, the quote is gone, and the wallet is not asked', async (_what, funding, shown) => {
    const paid = shown === 'funding-status';
    const attempt = paid ? makeAttempt('COMPLETE', { txHash: 'c'.repeat(64), validUntil: EXPIRES_AT }) : CONVERTED('c'.repeat(64));
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt, funding: funding() }), [FUNDING]: { body: { funding: funding() } } });
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(screen.queryByTestId('usdc-convert')).toBeNull());
    if (paid) expect(screen.getByTestId('funding-status')).toHaveTextContent('Funded');
    else {
      expect(await screen.findByTestId('usdc-converted')).toHaveTextContent('6 XLM arrived in your wallet. Your event still needs funding.');
      expect(screen.getByTestId('usdc-fund-event')).toBeEnabled();
    }
    expect(screen.queryByTestId('usdc-refusal')?.textContent ?? null).toBe(paid ? 'This event is now funded in full, so the quote was withdrawn.' : null);
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
    expect(keysSent(fetchMock, PREPARE_CONVERSION), 'asked once').toHaveLength(1);
    nothingSigned();
  });

  // Fourteenth review, B4: the card still shows the earlier purchase, and the answer is about the one this press asked for.
  it.each(['with the event beside it', 'without it'])('a further purchase, settled by another device (%s): it is taken, the used quote is gone, and the card shows what arrived', async (what) => {
    const previous = { id: 'att_0', state: 'CONVERTED' as const, destAtomic: '60000000', actualSourceAtomic: '12000000' };
    const earlier = fundingWith({ attempt: CONVERTED('a'.repeat(64), { id: 'att_0' }) });
    const second = CONVERTED('b'.repeat(64), { previous });
    const quote = quoteAnswer(makeAttempt('QUOTED', { previous }));
    const after = fundingWith({ attempt: second, serverNow: '2026-12-23T12:00:03.000Z' });
    const fetchMock = api({
      [QUOTE]: { ...quote, body: { ...quote.body, funding: earlier } },
      [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt: second, ...(what === 'without it' ? {} : { funding: after }) }),
    });
    show(earlier);
    await press('usdc-convert-again');
    await press('usdc-get-quote');
    handed.mockClear();
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-converted')).toHaveTextContent('6 XLM arrived in your wallet.');
    expect(screen.getByTestId('usdc-converted')).toHaveTextContent('b'.repeat(64));
    expect(screen.getByTestId('usdc-converted')).not.toHaveTextContent('a'.repeat(64));
    expect(screen.queryByTestId('usdc-convert')).toBeNull();
    expect(screen.queryByTestId('usdc-again-warning')).toBeNull();
    expect(handed, 'the page hears it').toHaveBeenCalled();
    expect(keysOf(fetchMock)).toEqual([QUOTE, PREPARE_CONVERSION]);
    nothingSigned();
  });

  it('the session is another wallet\'s by the time it is answered, without the event beside it: nothing is shown, and nothing is handed to the page', async () => {
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt: CONVERTED('c'.repeat(64)) }) });
    const release = hold(fetchMock, PREPARE_CONVERSION);
    show();
    await getQuote();
    await press('usdc-convert');
    handed.mockClear();
    mocks.session.wallet = stranger.publicKey();
    await release();
    expect(handed).not.toHaveBeenCalled();
    expect(document.body).not.toHaveTextContent('c'.repeat(64));
    nothingSigned();
  });

  it('the event beside it says that this conversion is over by now: the event is believed', async () => {
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt: CONVERTED('c'.repeat(64)), funding: fundingWith({ serverNow: '2026-12-23T12:00:03.000Z' }) }) });
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(screen.queryByTestId('usdc-convert')).toBeNull());
    expect(screen.queryByTestId('usdc-converted')).toBeNull();
    expect(screen.getByTestId('usdc-get-quote')).toBeEnabled();
    nothingSigned();
  });

  // Fourteenth review, B5: the notice offered a new quote, and the card offered the used one, press after press.
  it.each<[string, ConversionAttempt, string]>([
    ['failed on Stellar', makeAttempt('FAILED', { txHash: 'c'.repeat(64), failureCode: 'op_over_source_max' }), 'The conversion did not go through: the price moved above your maximum, so Stellar cancelled it.'],
    ['never arrived', makeAttempt('EXPIRED', { txHash: 'c'.repeat(64) }), 'The conversion did not happen, and it no longer can'],
    ['was closed', makeAttempt('CLOSED', { txHash: 'c'.repeat(64) }), 'Nothing more is being paid for this event from this conversion.'],
  ])('the conversion of the quote on this card %s, by another device: the used quote is gone, and a new one can be asked for', async (_what, attempt, said) => {
    const fetchMock = api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt, funding: fundingWith({ serverNow: '2026-12-23T12:00:03.000Z' }) }) });
    show();
    await getQuote();
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent(said);
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
    expect(screen.queryByTestId('usdc-convert')).toBeNull();
    expect(screen.getByTestId('usdc-get-quote')).toBeEnabled();
    expect(Object.keys(sessionStorage).filter((name) => name.startsWith('novagift.usdcQuote')), 'nor kept for a reload').toEqual([]);
    expect(keysOf(fetchMock)).toEqual([QUOTE, PREPARE_CONVERSION]);
    nothingSigned();
  });

  it.each(['with the event beside it', 'without it'])('the same for a further purchase (%s): what became of it is said, and the earlier one stays set aside until the organizer goes back', async (what) => {
    const previous = { id: 'att_0', state: 'CONVERTED' as const, destAtomic: '60000000', actualSourceAtomic: '12000000' };
    const earlier = fundingWith({ attempt: CONVERTED('a'.repeat(64), { id: 'att_0' }) });
    const quote = quoteAnswer(makeAttempt('QUOTED', { previous }));
    api({
      [QUOTE]: { ...quote, body: { ...quote.body, funding: earlier } },
      [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt: makeAttempt('FAILED', { txHash: 'b'.repeat(64), previous }), ...(what === 'without it' ? {} : { funding: earlier }) }),
    });
    show(earlier);
    await press('usdc-convert-again');
    await press('usdc-get-quote');
    await press('usdc-convert');
    expect(await screen.findByTestId('usdc-notice')).toHaveTextContent('The conversion did not go through');
    expect(screen.queryByTestId('usdc-convert')).toBeNull();
    expect(screen.getByTestId('usdc-get-quote')).toBeEnabled();
    expect(screen.getByTestId('usdc-again-warning')).toBeInTheDocument();
    nothingSigned();
  });

  // Fourteenth review, B6: "Funded" above, "Your event still needs funding" and "one payment of 0 XLM" below.
  it.each(['after Convert on another device\'s quote', 'on a page that was loaded again'])('converted, and the event was funded another way (%s): the card asks for no payment', async (how) => {
    const attempt = CONVERTED('c'.repeat(64));
    const funding = fundingWith({ attempt, eligible: false, reason: 'nothing_due', serverNow: '2026-12-23T12:00:03.000Z' }, makeFunding({ funded: 6 }));
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt, funding }) });
    if (how.startsWith('after')) {
      show();
      await getQuote();
      await press('usdc-convert');
    } else show(funding);
    const receipt = await screen.findByTestId('usdc-receipt');
    expect(receipt).toHaveTextContent('6 XLM arrived in your wallet.');
    expect(receipt).toHaveTextContent('You converted USDC into 6 XLM for this event. This event is funded in full, so nothing more is due.');
    expect(receipt).toHaveTextContent('c'.repeat(64));
    expect(screen.getByTestId('funding-status')).toHaveTextContent('Funded');
    expect(document.body).not.toHaveTextContent('still needs funding');
    expect(document.body).not.toHaveTextContent('payment of 0 XLM');
    for (const id of ['usdc-fund-event', 'usdc-resume-funding', 'usdc-finish-later', 'usdc-convert-again']) expect(screen.queryByTestId(id), id).toBeNull();
    nothingSigned();
  });
});

// Review 13, finding 5: the rig's own wallet window, left open past the time limit of its transaction.
describe('the simulated wallet closes a request nobody answered when its time is over', () => {
  const lockIsFree = () => withPaymentLock('proj_1', OWNER, async () => 'free');
  const CLOSED = "Your wallet closed its request without signing: by this device's clock, its time limit passed before you answered.";
  beforeEach(() => {
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    vi.stubEnv('VITE_NETWORK', 'testnet');
    vi.stubEnv('VITE_DEV_WALLET_PROMPT', 'true');
    localStorage.setItem('novagift_dev_wallet_secret', owner.secret());
    mocks.wallet.signXdr.mockImplementation((xdr: string, account: string, mayAsk: () => boolean) => signWithDevWalletSeam(xdr, Networks.TESTNET, { account, mayAsk }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    for (let open = pendingRequest(); open; open = pendingRequest()) answerRequest(open.id, false);
    vi.unstubAllEnvs();
  });

  it('a conversion: the payment lock is free, the card says so, and it is still being checked', async () => {
    const swap = swapXdr();
    const attempt = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(attempt) });
    show();
    await getQuote();
    await press('usdc-convert');
    await waitFor(() => expect(pendingRequest()).not.toBeNull());
    expect(await lockIsFree(), 'held while the wallet is asked').toBe(PAYMENT_BUSY);
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    await waitFor(() => expect(pendingRequest()).toBeNull());
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(CLOSED);
    expect(document.body).not.toHaveTextContent('You declined');
    expect(screen.getByTestId('usdc-checking')).toHaveTextContent(swap.hash);
    expect(await lockIsFree()).toBe('free');
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it('a payment: the same, and it is not held as one that may be on its way', async () => {
    api({ [PREPARE]: reservedDeposit(depositXdr()) });
    show();
    await press('fund-with-wallet');
    await waitFor(() => expect(pendingRequest()).not.toBeNull());
    await act(() => vi.advanceTimersByTimeAsync(121_000));
    await waitFor(() => expect(pendingRequest()).toBeNull());
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(CLOSED);
    expect(screen.queryByTestId('funding-pending')).toBeNull();
    expect(await lockIsFree()).toBe('free');
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });
});

// Found by the browser journeys. A quote on one device, a payment in XLM handed to the other: Convert then ends in "not
// prepared", and the page said "You can get a new quote or pay with XLM" and showed where to transfer by hand. Whoever did
// that, and then approved on the other device, paid twice.
describe('while something prepared for this event may still land, the page tells nobody to pay', () => {
  const held = (over: Partial<FundingConversion> = {}): Funding => fundingWith({ eligible: false, reason: 'unresolved_attempt', attempt: null, ...over });
  const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
  const payment = (validUntil: string) => ({ kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil, mine: false, pastLimit: false });
  const looked = (over: Record<string, unknown> = {}) => ({ body: { funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: null, serverTime: serverTime(), ...over } });
  const scanned = { body: { funding: makeFunding(), recorded: 0, found: 0, refused: 0, complete: true } };
  const TRANSFER = ['funding-destination', 'funding-memo', 'funding-source'];
  const noWayToPay = () => {
    for (const id of TRANSFER) expect(screen.queryByTestId(id), id).toBeNull();
    expect(screen.queryAllByRole('button', { name: /copy/i }), 'nothing to copy').toEqual([]);
    expect(document.body.textContent).not.toMatch(/you can (now )?(get|pay|ask)|pay with XLM|asks your wallet to approve/i);
    expect(screen.queryByTestId('funding-source-usdc')).toBeNull();
  };
  const waysToPay = async () => {
    expect(await screen.findByTestId('funding-source-usdc')).toBeEnabled();
    for (const id of TRANSFER) expect(screen.getByTestId(id), id).toBeInTheDocument();
  };

  it.each(['quote_expired', 'internal_server_error'])('Convert, after another device was handed a payment (%s): what is in the way, how much and until when, and no other way to pay before it is over', async (code) => {
    const until = inSeconds(100);
    const swap = makeAttempt('EXPIRED', { txHash: null, validUntil: null });
    const fetchMock = api({
      [QUOTE]: quoteAnswer(),
      [PREPARE_CONVERSION]: refusal(code === 'quote_expired' ? 409 : 500, code),
      [CONFIRM]: { body: { attempt: swap, funding: held(), serverTime: serverTime() } },
      [RECONCILE]: [looked({ attempt: payment(until) }), looked()] as Routes[string],
      ['POST /api/qr/projects/proj_1/deposits/scan']: scanned,
      [FUNDING]: [{ body: { funding: held() } }, { body: { funding: fundingWith() } }] as Routes[string],
    });
    show();
    await getQuote();
    for (const id of TRANSFER) expect(screen.getByTestId(id), id).toBeInTheDocument();
    await press('usdc-convert');
    await waitFor(() => expect(screen.getByTestId('usdc-in-the-way')).toHaveTextContent('A payment of 6 XLM for this event was prepared earlier, here or in another window or device'));
    expect(screen.getByTestId('usdc-in-the-way')).toHaveTextContent('It can be completed until ' + withStop(new Date(until).toLocaleTimeString()) + '');
    expect(screen.getByTestId('usdc-notice').textContent).toBe('No conversion was prepared, and your wallet was not asked for one. Something else that was prepared is not settled yet, as said above.');
    expect(screen.getByTestId('usdc-notice')).toHaveAttribute('data-code', 'not_prepared');
    noWayToPay();
    expect(keysOf(fetchMock).filter((key) => key === RECONCILE), 'one look, by the same press').toHaveLength(1);
    await press('usdc-check-again');
    await waysToPay();
    nothingSigned();
  });

  it('a refusal says that a payment is in progress, and the event cannot be read now: the refusal is believed', async () => {
    const until = inSeconds(100);
    api({ [QUOTE]: refusal(409, 'funding_in_progress', { attempt: payment(until) }), [FUNDING]: refusal(500, 'internal_server_error') });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    expect(await screen.findByTestId('usdc-refusal')).toHaveAttribute('data-code', 'funding_in_progress');
    expect(screen.getByTestId('usdc-in-the-way')).toHaveTextContent('It can be completed until ' + withStop(new Date(until).toLocaleTimeString()) + '');
    noWayToPay();
    await act(async () => pageReads(fundingWith({ serverNow: '2026-12-23T12:00:09.000Z' })));
    await waysToPay();
  });

  it('Fund with wallet is refused because of it: the same', async () => {
    api({ [PREPARE]: refusal(409, 'funding_in_progress', { attempt: payment(inSeconds(100)) }), [FUNDING]: { body: { funding: held() } } });
    show();
    await press('fund-with-wallet');
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('already in progress');
    for (const id of TRANSFER) expect(screen.queryByTestId(id), id).toBeNull();
    expect(screen.queryAllByRole('button', { name: /copy/i })).toEqual([]);
    nothingSigned();
  });

  it('an earlier conversion is on the card: still nobody is told how to transfer', async () => {
    api({});
    show(held({ attempt: CONVERTED('c'.repeat(64)) }));
    await screen.findByTestId('usdc-resume');
    for (const id of TRANSFER) expect(screen.queryByTestId(id), id).toBeNull();
    expect(screen.queryAllByRole('button', { name: /copy/i })).toEqual([]);
  });

  it('a refusal that offered XLM instead is not left beside it', async () => {
    api({ [QUOTE]: refusal(409, 'no_trustline') });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent('XLM');
    await act(async () => pageReads(held({ serverNow: '2026-12-23T12:00:09.000Z' })));
    await screen.findByTestId('usdc-in-the-way');
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
    noWayToPay();
  });

  it('a refusal for that reason alone offers no XLM either', async () => {
    api({ [QUOTE]: refusal(409, 'not_eligible', { reason: 'unresolved_attempt' }) });
    show();
    await chooseUsdc();
    await press('usdc-get-quote');
    expect((await screen.findByTestId('usdc-refusal')).textContent).toBe('Something that was prepared for this event earlier is not settled yet, so nothing was started. Press again in a few minutes.');
  });

  it('the wallet\'s other event was named, and then a payment for this one is made and declined: the card no longer speaks of the other event', async () => {
    api({ [RECONCILE]: looked({ otherProjectId: 'proj_2' }), ['POST /api/qr/projects/proj_1/deposits/scan']: scanned, [FUNDING]: { body: { funding: held() } }, [PREPARE]: reservedDeposit(depositXdr()) });
    mocks.wallet.signXdr.mockRejectedValue('User declined access');
    show(held());
    await press('usdc-check-again');
    await screen.findByTestId('usdc-other-event');
    await press('fund-with-wallet');
    await waitFor(() => expect(mocks.wallet.signXdr).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('usdc-in-the-way')).toBeInTheDocument());
    expect(screen.queryByTestId('usdc-other-event')).toBeNull();
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  // Fourteenth review, B2: the look named it, and the event's funding, read right after, says nothing about conversions.
  const quiet: Array<[string, () => Funding]> = [
    ['an ended event without a conversion block', () => makeFunding()],
    ['the setting is off now', () => fundingWith({ eligible: false, reason: 'disabled' })],
  ];
  it.each(quiet)('the look names a payment, and the funding read after it says nothing of it (%s): what the look said stays until a later look finds nothing', async (_what, after) => {
    const until = inSeconds(100);
    const fetchMock = api({
      [RECONCILE]: [looked({ attempt: payment(until) }), refusal(502, 'horizon_unavailable'), looked()] as Routes[string],
      ['POST /api/qr/projects/proj_1/deposits/scan']: scanned,
      [FUNDING]: { body: { funding: after() } },
    });
    show(held());
    await press('usdc-check-again');
    await waitFor(() => expect(screen.queryByTestId('usdc-in-the-way')).toBeNull());
    const hidden = () => {
      for (const id of TRANSFER) expect(screen.queryByTestId(id), id).toBeNull();
      expect(screen.queryAllByRole('button', { name: /copy/i }), 'nothing to copy').toEqual([]);
      expect(screen.getAllByRole('button', { name: 'Check again' })).toHaveLength(1);
      expect(document.body).not.toHaveTextContent('You can pay now');
    };
    hidden();
    expect(screen.getByTestId('funding-last-look').textContent).toBe(
      'When NovaGift last looked, a payment of 6 XLM for this event was not settled yet: it could be completed until ' + withStop(new Date(until).toLocaleTimeString()) + ' Check again looks once more.',
    );
    await act(async () => pageReads({ ...after() })); // the page reads it once more
    hidden();
    await press('deposit-recheck'); // that look fails: nothing new is known
    await screen.findByTestId('funding-error');
    hidden();
    await press('deposit-recheck');
    await waitFor(() => expect(screen.getByTestId('funding-memo')).toBeInTheDocument());
    for (const id of TRANSFER) expect(screen.getByTestId(id), id).toBeInTheDocument();
    expect(screen.queryByTestId('funding-last-look')).toBeNull();
    expect(screen.queryByTestId('deposit-recheck')).toBeNull();
    expect(keysOf(fetchMock).filter((key) => key === RECONCILE)).toHaveLength(3);
    nothingSigned();
  });

  it('what the look named is a conversion from another device: the same, in its own words', async () => {
    const until = inSeconds(100);
    api({ [RECONCILE]: looked({ attempt: { ...payment(until), kind: 'CONVERSION', route: 'USDC' } }), [FUNDING]: { body: { funding: makeFunding() } } });
    show(held());
    await press('usdc-check-again');
    expect((await screen.findByTestId('funding-last-look')).textContent).toBe(
      'When NovaGift last looked, a conversion from USDC to 6 XLM for this event was not settled yet: it could be completed until ' + withStop(new Date(until).toLocaleTimeString()) + ' Check again looks once more.',
    );
    for (const id of TRANSFER) expect(screen.queryByTestId(id), id).toBeNull();
  });

  it('a conversion that the event itself shows has its own card from then on: when that says it is over, nothing of the look is left', async () => {
    const swap = swapXdr();
    const held1 = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
    api({
      [RECONCILE]: looked({ attempt: { ...payment(swap.validUntil), kind: 'CONVERSION', route: 'USDC' } }),
      [FUNDING]: { body: { funding: fundingWith({ attempt: held1 }) } },
      [CONFIRM]: confirmed(makeAttempt('EXPIRED', { txHash: swap.hash, validUntil: swap.validUntil })),
    });
    show(held());
    await press('usdc-check-again');
    await screen.findByTestId('usdc-checking');
    expect(screen.getAllByRole('button', { name: 'Check again' })).toHaveLength(1);
    await press('usdc-check-again');
    await waitFor(() => expect(screen.getByTestId('funding-memo')).toBeInTheDocument());
    expect(screen.queryByTestId('deposit-recheck')).toBeNull();
    expect(screen.queryByTestId('funding-last-look')).toBeNull();
  });

  it('and the page hears that the event has ended: Check again stays there too, with what the look said', async () => {
    api({ [RECONCILE]: looked({ attempt: payment(inSeconds(100)) }), [FUNDING]: { body: { funding: makeFunding() } } });
    show(held());
    await press('usdc-check-again');
    await screen.findByTestId('deposit-recheck');
    await act(async () => endEvent());
    expect(screen.getByTestId('funding-closed')).toHaveTextContent(ENDED_WORDS);
    expect(screen.getByTestId('deposit-recheck')).toBeEnabled();
    expect(screen.getByTestId('funding-last-look')).toHaveTextContent('a payment of 6 XLM for this event was not settled yet');
  });

  // Fourteenth review, B1: one person, one tab, and it needs no conversion at all.
  it.each([
    ['on', () => fundingWith()],
    ['off', () => makeFunding()],
  ])("the setting %s: an approved payment whose confirmation was lost, then Check again: this window's own payment can still arrive, so nobody is told how to transfer", async (_setting, funding) => {
    const own = depositXdr();
    const lost = refusal(502, 'horizon_unavailable');
    const mine = { ...payment(own.validUntil), mine: true, txHash: own.hash };
    const SCAN = 'POST /api/qr/projects/proj_1/deposits/scan';
    const fetchMock = api({
      [FUNDING]: { body: { funding: funding() } },
      [PREPARE]: [reservedDeposit(own), lost, reservedDeposit(own), reservedDeposit(own)] as Routes[string],
      [RECONCILE]: looked({ attempt: mine, funding: funding() }),
      [SCAN]: scanned,
    });
    show(funding());
    await press('fund-with-wallet');
    await press('deposit-recheck');
    const until = new Date(own.validUntil).toLocaleTimeString();
    expect((await screen.findByTestId('funding-error')).textContent).toBe(
      'The payment NovaGift prepared here for this project can still arrive until ' + until + ', so do not make another payment for it. Press Check again after that time. As long as it is open, pressing Fund with wallet asks your wallet for this same payment again, not for a second one.',
    );
    for (const id of TRANSFER) expect(screen.queryByTestId(id), id).toBeNull();
    expect(screen.queryAllByRole('button', { name: /copy/i }), 'nothing to copy').toEqual([]);
    expect(document.body).not.toHaveTextContent('You can pay now');
    expect(screen.getAllByRole('button', { name: 'Check again' })).toHaveLength(1);
    expect(screen.queryByTestId('funding-last-look'), 'said once').toBeNull();
    expect(mocks.submitTransaction, 'nothing was sent by NovaGift').not.toHaveBeenCalled();
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, PREPARE, RECONCILE]);
    // The button does what the sentence says: the very same transaction, under the same key, and it is sent once.
    await press('fund-with-wallet');
    await waitFor(() => expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(mocks.wallet.signXdr.mock.calls.map(([xdr]) => xdr)).toEqual([own.xdr, own.xdr]);
    expect(new Set([...keysSent(fetchMock, PREPARE), ...keysSent(fetchMock, RECONCILE)]).size).toBe(1);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('deposit-recheck')).toBeNull();
  });
});

// Second recheck: one person, one tab. The second approval is declined, the page is loaded again and Check again is
// pressed while that payment can still land: there were two Check again buttons, the lower one named a button that is not
// there, and after the limit it said "You can pay now" beside a card that still said that the outcome is not known.
describe("the payment after a conversion is the conversion card's own", () => {
  const at = (second: number) => '2026-12-23T12:01:' + String(second).padStart(2, '0') + '.000Z';
  const looked = (over: Record<string, unknown> = {}) => ({ body: { funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: null, serverTime: serverTime(), ...over } });
  const own = (built: ReturnType<typeof depositXdr>, over: Record<string, unknown> = {}) => ({
    kind: 'DEPOSIT', route: 'USDC', state: 'PREPARED', amountAtomic: '60000000', validUntil: built.validUntil, mine: true, pastLimit: false, txHash: built.hash, ...over,
  });
  /** The event while that payment is open, and once it is over. */
  const open = (built: ReturnType<typeof depositXdr>, second: number) =>
    fundingWith({ eligible: false, reason: 'unresolved_attempt', serverNow: at(second), attempt: CONVERTED('c'.repeat(64), { deposit: { state: 'PREPARED', amountAtomic: '60000000', validUntil: built.validUntil } }) });
  const over = (second: number) => fundingWith({ eligible: false, reason: 'awaiting_deposit', serverNow: at(second), attempt: CONVERTED('c'.repeat(64)) });
  const checks = () => screen.queryAllByRole('button', { name: 'Check again' }).map((button) => button.dataset.testid);
  const nothingElseIsSaid = () => {
    expect(document.body).not.toHaveTextContent('You can pay now');
    expect(document.body).not.toHaveTextContent('Fund with wallet');
    for (const id of ['funding-last-look', 'funding-error']) expect(screen.queryByTestId(id), id).toBeNull();
    // How to transfer from another app is shown again once nothing is open any more, and only then.
    expect(screen.queryByTestId('funding-memo') === null, 'transfer details').toBe(checks().length > 0);
  };

  it('declined, loaded again, and Check again before the limit, after it and once it is over: one button, one state, and only buttons that are there are named', async () => {
    const built = depositXdr();
    const until = new Date(built.validUntil).toLocaleTimeString();
    const late = new Date(Date.parse(built.validUntil) + 2_000).toISOString();
    const fetchMock = api({
      [PREPARE]: reservedDeposit(built),
      [RECONCILE]: [looked({ attempt: own(built) }), looked({ attempt: own(built, { pastLimit: true }), serverTime: late }), looked({ serverTime: late })] as Routes[string],
      [FUNDING]: [{ body: { funding: over(1) } }, { body: { funding: open(built, 3) } }, { body: { funding: open(built, 4) } }, { body: { funding: over(5) } }] as Routes[string],
    });
    mocks.wallet.signXdr.mockRejectedValue('User declined access');
    show(over(0));
    await press('usdc-resume-funding');
    await screen.findByText(/You declined the payment in your wallet/);
    cleanup();

    show(open(built, 2));
    const card = await screen.findByTestId('usdc-checking-deposit');
    expect(card).toHaveTextContent('its outcome is not known yet');
    expect(card).toHaveTextContent('as long as it is open, pressing Fund event asks your wallet for this same payment again, not for a second one.');
    expect(screen.getByRole('button', { name: 'Fund event' })).toBeEnabled();
    expect(checks()).toEqual(['usdc-check-again']);
    nothingElseIsSaid();

    await press('usdc-check-again');
    await waitFor(() => expect(screen.getByTestId('usdc-check-again')).toBeEnabled());
    expect(card).toHaveTextContent(withStop('Its time limit is ' + until));
    expect(checks()).toEqual(['usdc-check-again']);
    expect(screen.queryByTestId('usdc-notice'), 'the look found it open').toBeNull();
    nothingElseIsSaid();

    await press('usdc-check-again');
    await waitFor(() => expect(card).toHaveTextContent('Its time limit, ' + until + ', has passed. If that payment had not reached Stellar by then, it can no longer happen.'));
    expect(card).toHaveTextContent('its outcome is not known yet');
    expect(checks()).toEqual(['usdc-check-again']);
    nothingElseIsSaid();

    await press('usdc-check-again');
    expect(await screen.findByTestId('usdc-resume-funding')).toBeEnabled();
    expect(screen.queryByTestId('usdc-checking-deposit')).toBeNull();
    expect(screen.getByTestId('usdc-notice').textContent).toBe('No earlier payment from your wallet for this event was found on Stellar.');
    expect(checks()).toEqual([]);
    nothingElseIsSaid();
    expect(keysOf(fetchMock), 'one look and one reading of the event for each press').toEqual([FUNDING, PREPARE, RECONCILE, FUNDING, RECONCILE, FUNDING, RECONCILE, FUNDING]);
    expect(new Set([...keysSent(fetchMock, PREPARE), ...keysSent(fetchMock, RECONCILE)]).size, 'one key').toBe(1);
    expect(keptPreparedPayment('proj_1', OWNER)).toBeNull();
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it('approved and its confirmation lost, before the event was read again: that Check again too is the card\'s look, and the card takes over', async () => {
    const built = depositXdr();
    const fetchMock = api({
      [PREPARE]: [reservedDeposit(built), refusal(502, 'horizon_unavailable')] as Routes[string],
      [RECONCILE]: [looked({ attempt: own(built) }), looked()] as Routes[string],
      [FUNDING]: [{ body: { funding: over(1) } }, { body: { funding: open(built, 2) } }, { body: { funding: over(3) } }] as Routes[string],
    });
    show(over(0));
    await press('usdc-resume-funding');
    await screen.findByTestId('funding-error');
    expect(checks()).toEqual(['deposit-recheck']);
    await press('deposit-recheck');
    await screen.findByTestId('usdc-checking-deposit');
    await waitFor(() => expect(checks()).toEqual(['usdc-check-again']));
    nothingElseIsSaid();
    await press('usdc-check-again');
    await screen.findByTestId('usdc-notice');
    expect(checks()).toEqual([]);
    nothingElseIsSaid();
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, PREPARE, RECONCILE, FUNDING, RECONCILE, FUNDING]);
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it('the same, and that look finds nothing: the card says so, without "You can pay now" or another scan', async () => {
    const built = depositXdr();
    const fetchMock = api({
      [PREPARE]: [reservedDeposit(built), refusal(502, 'horizon_unavailable')] as Routes[string],
      [RECONCILE]: looked(),
      [FUNDING]: [{ body: { funding: over(1) } }, { body: { funding: over(2) } }] as Routes[string],
    });
    show(over(0));
    await press('usdc-resume-funding');
    await press('deposit-recheck');
    expect((await screen.findByTestId('usdc-notice')).textContent).toBe('No earlier payment from your wallet for this event was found on Stellar.');
    expect(checks()).toEqual([]);
    nothingElseIsSaid();
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, PREPARE, RECONCILE, FUNDING]);
  });

  it('the look answers and the event cannot be read after it: that is said, and Check again stays', async () => {
    const built = depositXdr();
    api({ [RECONCILE]: looked(), [FUNDING]: refusal(500, 'internal_server_error') });
    show(open(built, 1));
    await press('usdc-check-again');
    expect((await screen.findByTestId('usdc-refusal')).textContent).toBe('NovaGift could not be reached, so this is still being checked. Press Check again in a moment.');
    expect(checks()).toEqual(['usdc-check-again']);
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
    nothingElseIsSaid();
  });

  it('what the look found besides is still said: another event of this wallet, and one long past its limit', async () => {
    const built = depositXdr();
    api({
      [RECONCILE]: [looked({ otherProjectId: 'proj_2' }), looked({ attempt: own(built), serverTime: new Date(Date.parse(built.validUntil) + 11 * 60_000).toISOString() })] as Routes[string],
      [FUNDING]: [{ body: { funding: open(built, 2) } }, { body: { funding: open(built, 3) } }] as Routes[string],
    });
    show(open(built, 1));
    await press('usdc-check-again');
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('A payment from this wallet for another project is already in progress');
    await press('usdc-check-again');
    await waitFor(() => expect(screen.getByTestId('funding-error')).toHaveTextContent('more than ten minutes after its time limit'));
    expect(checks()).toEqual(['usdc-check-again']);
  });

  it('approved in this browser and held as on its way: the Check again of that payment is the only one, and the card names no button it does not have', async () => {
    const built = depositXdr();
    storePendingDeposit('proj_1', { hash: built.hash, validUntil: Date.parse(built.validUntil) });
    api({});
    show(open(built, 1));
    const card = await screen.findByTestId('usdc-checking-deposit');
    expect(checks()).toEqual(['deposit-check-again']);
    expect(card).not.toHaveTextContent('Fund event');
    expect(card).not.toHaveTextContent('Check again asks');
    expect(screen.queryByTestId('usdc-fund-event')).toBeNull();
  });

  it('it is settled elsewhere, and the event shows it no more: nothing of it is said, here or after the next load', async () => {
    const built = depositXdr();
    keepPreparedPayment('proj_1', OWNER, { hash: built.hash, amountAtomic: '60000000', validUntil: built.validUntil });
    api({});
    show(open(built, 1));
    await screen.findByTestId('usdc-checking-deposit');
    expect(checks()).toEqual(['usdc-check-again']);
    await act(async () => pageReads(over(2)));
    expect(await screen.findByTestId('usdc-resume-funding')).toBeEnabled();
    expect(checks()).toEqual([]);
    nothingElseIsSaid();
    expect(keptPreparedPayment('proj_1', OWNER)).toBeNull();
  });

  it('an event read before it was prepared says nothing about it: that it may still arrive is said, with a Check again that is the card\'s look', async () => {
    const built = depositXdr();
    keepPreparedPayment('proj_1', OWNER, { hash: built.hash, amountAtomic: '60000000', validUntil: built.validUntil });
    const fetchMock = api({ [RECONCILE]: looked({ attempt: own(built) }), [FUNDING]: { body: { funding: open(built, 2) } } });
    show(over(1));
    expect(await screen.findByTestId('funding-last-look')).toHaveTextContent('A payment of 6 XLM that NovaGift prepared here earlier for this event may still arrive');
    expect(checks()).toEqual(['deposit-recheck']);
    await press('deposit-recheck');
    await screen.findByTestId('usdc-checking-deposit');
    await waitFor(() => expect(checks()).toEqual(['usdc-check-again']));
    nothingElseIsSaid();
    expect(keysOf(fetchMock)).toEqual([RECONCILE, FUNDING]);
  });

  it('a payment in XLM prepared before a conversion is over once the server has prepared the conversion: nothing of it is said beside that', async () => {
    keepPreparedPayment('proj_1', OWNER, { hash: 'd'.repeat(64), amountAtomic: '60000000', validUntil: '2026-12-23T11:59:00.000Z' });
    api({});
    show(fundingWith({ eligible: false, reason: 'unresolved_attempt', serverNow: at(0), attempt: makeAttempt('PREPARED', { txHash: 'c'.repeat(64), validUntil: EXPIRES_AT }) }));
    await screen.findByTestId('usdc-checking');
    expect(checks()).toEqual(['usdc-check-again']);
    await act(async () => pageReads(over(2)));
    await screen.findByTestId('usdc-resume-funding');
    expect(checks()).toEqual([]);
    nothingElseIsSaid();
  });

  const lostThenUsdc = async (fetchMock: ReturnType<typeof mockApi>) => {
    answersLate(fetchMock);
    show();
    await press('fund-with-wallet');
    await screen.findByTestId('deposit-recheck');
    await chooseUsdc();
    expect(screen.queryByTestId('fund-with-wallet')).toBeNull();
    await press('deposit-recheck');
  };

  it('a payment in XLM, its confirmation lost, and USDC is chosen then: Check again shows what is in the way, and no absent button is named', async () => {
    const built = depositXdr();
    const inTheWay = fundingWith({ eligible: false, reason: 'unresolved_attempt', attempt: null, serverNow: at(2) });
    const fetchMock = api({
      [PREPARE]: [reservedDeposit(built), refusal(502, 'horizon_unavailable')] as Routes[string],
      [RECONCILE]: looked({ attempt: own(built, { route: 'XLM' }) }),
      [FUNDING]: [{ body: { funding: fundingWith() } }, { body: { funding: inTheWay } }] as Routes[string],
    });
    await lostThenUsdc(fetchMock);
    await waitFor(() => expect(screen.getByTestId('usdc-in-the-way')).toHaveTextContent('It can be completed until ' + new Date(built.validUntil).toLocaleTimeString()));
    await waitFor(() => expect(checks()).toEqual(['usdc-check-again']));
    expect(screen.queryByTestId('funding-error')).toBeNull();
    expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, PREPARE, RECONCILE, FUNDING]);
  });

  it.each<[string, Routes[string]]>([
    ['says that nothing is in the way any more', { body: { funding: fundingWith({ serverNow: at(2) }) } }],
    ['could not be read', refusal(502, 'horizon_unavailable')],
  ])('what that look named is gone when the reading after it %s: something new in the way later is not said to be that', async (_what, after) => {
    const built = depositXdr();
    const fetchMock = api({
      [PREPARE]: [reservedDeposit(built), refusal(502, 'horizon_unavailable')] as Routes[string],
      [RECONCILE]: looked({ attempt: own(built, { route: 'XLM' }) }),
      [FUNDING]: [{ body: { funding: fundingWith() } }, after] as Routes[string],
    });
    await lostThenUsdc(fetchMock);
    await waitFor(() => expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, PREPARE, RECONCILE, FUNDING]));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByTestId('usdc-in-the-way')).toBeNull();
    await act(async () => pageReads(fundingWith({ eligible: false, reason: 'unresolved_attempt', attempt: null, serverNow: at(4) })));
    const card = await screen.findByTestId('usdc-in-the-way');
    expect(card).toHaveTextContent('for this event or for another one');
    expect(card).not.toHaveTextContent('It can be completed until');
  });

  it('what that look named is gone when the reading after it says that nothing is in the way, also where the page reads something new in the same instant', async () => {
    const built = depositXdr();
    const fetchMock = api({
      [PREPARE]: [reservedDeposit(built), refusal(502, 'horizon_unavailable')] as Routes[string],
      [RECONCILE]: looked({ attempt: own(built, { route: 'XLM' }) }),
      [FUNDING]: [{ body: { funding: fundingWith() } }, { body: { funding: fundingWith({ serverNow: at(6) }) } }] as Routes[string],
    });
    answersLate(fetchMock);
    // Both are drawn at once: the page hears of the new thing right as the card hands it its own reading.
    let together = false;
    handed.mockImplementation(() => {
      if (together) queueMicrotask(() => pageReads(fundingWith({ eligible: false, reason: 'unresolved_attempt', attempt: null, serverNow: at(8) })));
      together = false;
    });
    const release = hold(fetchMock, FUNDING, 2);
    show();
    await press('fund-with-wallet');
    await screen.findByTestId('deposit-recheck');
    await chooseUsdc();
    await press('deposit-recheck');
    await waitFor(() => expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, PREPARE, RECONCILE, FUNDING]));
    together = true;
    await release();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    handed.mockReset();
    const card = await screen.findByTestId('usdc-in-the-way');
    expect(card).toHaveTextContent('for this event or for another one');
    expect(card).not.toHaveTextContent('It can be completed until');
  });

  it.each<[string, Routes[string]]>([
    ['could not be read', refusal(502, 'horizon_unavailable')],
    ['was made before what the page has read since', { body: { funding: fundingWith({ eligible: false, reason: 'unresolved_attempt', attempt: null, serverNow: at(2) }) } }],
    ['was asked for before what the page has read since, and made at the same moment', { body: { funding: fundingWith({ eligible: false, reason: 'unresolved_attempt', attempt: null, serverNow: at(8) }) } }],
  ])('what that look named does not come back beside something new in the way when the reading after it %s', async (_what, after) => {
    const built = depositXdr();
    const fetchMock = api({
      [PREPARE]: [reservedDeposit(built), refusal(502, 'horizon_unavailable')] as Routes[string],
      [RECONCILE]: looked({ attempt: own(built, { route: 'XLM' }) }),
      [FUNDING]: [{ body: { funding: fundingWith() } }, after] as Routes[string],
    });
    answersLate(fetchMock);
    const release = hold(fetchMock, FUNDING, 2);
    show();
    await press('fund-with-wallet');
    await screen.findByTestId('deposit-recheck');
    await chooseUsdc();
    await press('deposit-recheck');
    await waitFor(() => expect(keysOf(fetchMock)).toEqual([FUNDING, PREPARE, PREPARE, RECONCILE, FUNDING]));
    await act(async () => pageReads(fundingWith({ serverNow: at(6) })));
    await act(async () => pageReads(fundingWith({ eligible: false, reason: 'unresolved_attempt', attempt: null, serverNow: at(8) })));
    await release();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const card = await screen.findByTestId('usdc-in-the-way');
    expect(card).toHaveTextContent('for this event or for another one');
    expect(card).not.toHaveTextContent('It can be completed until');
  });
});

// Second recheck, the other two: what is said beside a purchase that was made.
describe('beside a completed purchase', () => {
  const later = (attempt: ConversionAttempt, funding: Funding = makeFunding()) => fundingWith({ attempt, eligible: false, reason: 'awaiting_deposit', serverNow: '2026-12-23T12:00:20.000Z' }, funding);
  const second = makeAttempt('CONVERTED', { id: 'att_2', txHash: 'e'.repeat(64), validUntil: EXPIRES_AT, actualSourceAtomic: '18000000', estimatedSourceAtomic: '18000000', sendMaxAtomic: '18090000' });

  it.each<[string, ConversionAttempt]>([
    ['failed on Stellar', makeAttempt('FAILED', { txHash: 'c'.repeat(64), validUntil: EXPIRES_AT, failureCode: 'op_over_source_max' })],
    ['never arrived', makeAttempt('EXPIRED', { txHash: 'c'.repeat(64), validUntil: EXPIRES_AT })],
  ])('the conversion this press asked for %s, and another device has bought the XLM since: nothing is said of money that was not spent', async (_what, first) => {
    sessionStorage.setItem(KEPT, 'kept-by-this-tab-0001');
    api({ [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt: first, funding: later(second) }) });
    show(fundingWith({ attempt: makeAttempt('PREPARED', { txHash: 'c'.repeat(64), validUntil: swapXdr().validUntil }), serverNow: '2026-12-23T12:00:01.000Z' }));
    await press('usdc-ask-again');
    expect(await screen.findByTestId('usdc-resume')).toHaveTextContent('6 XLM');
    expect(screen.queryByTestId('usdc-notice')).toBeNull();
    expect(document.body.textContent).not.toMatch(/No USDC (was spent|left your wallet)/);
    expect(handed).toHaveBeenCalledWith(expect.objectContaining({ conversion: expect.objectContaining({ attempt: expect.objectContaining({ id: 'att_2' }) }) }));
    expect(sessionStorage.getItem(KEPT), 'its key has done its work all the same').toBeNull();
    nothingSigned();
  });

  const noOtherQuote = () => {
    expect(document.body.textContent).not.toMatch(/new quote/i);
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
  };
  it.each(['the answer to Convert', 'the page reading the event again'])('the quote on this card was converted by another device, and part of the event was funded by hand (%s): Fund event for what is due, and nothing else', async (how) => {
    const bought = later(CONVERTED('c'.repeat(64)), makeFunding({ funded: 3 }));
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: refusal(409, 'conversion_settled', { attempt: CONVERTED('c'.repeat(64)), funding: bought }) });
    show();
    await getQuote();
    if (how.startsWith('the answer')) {
      await press('usdc-convert');
      expect(await screen.findByTestId('usdc-converted')).toHaveTextContent('Fund event pays 3 XLM');
      expect(screen.getByTestId('usdc-fund-event')).toBeEnabled();
    } else {
      await act(async () => pageReads(bought));
      expect(await screen.findByTestId('usdc-resume-funding')).toBeEnabled();
    }
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
    noOtherQuote();
    nothingSigned();
  });

  const earlier = (second: number, funded = 0) => fundingWith({ attempt: CONVERTED('a'.repeat(64), { id: 'att_0' }), eligible: false, reason: 'awaiting_deposit', serverNow: '2026-12-23T12:00:0' + second + '.000Z' }, makeFunding({ funded }));
  const furtherQuote = () => {
    const quote = quoteAnswer(makeAttempt('QUOTED', { previous: { id: 'att_0', state: 'CONVERTED', destAtomic: '60000000', actualSourceAtomic: '12000000' } }));
    return { ...quote, body: { ...quote.body, funding: earlier(0) } };
  };
  it('a quote for a further purchase, and part is funded by hand meanwhile: it is withdrawn, and no other one is recommended', async () => {
    api({ [QUOTE]: furtherQuote() });
    show(earlier(0));
    await press('usdc-convert-again');
    await press('usdc-get-quote');
    await screen.findByTestId('usdc-quote');
    await act(async () => pageReads(earlier(2, 3)));
    expect((await screen.findByTestId('usdc-refusal')).textContent).toBe('The amount due is now 3 XLM, not the 6 XLM this quote was for, so the quote was withdrawn.');
    expect(screen.queryByTestId('usdc-quote')).toBeNull();
  });

  it.each<[string, number, Record<string, unknown>, string]>([
    ['the same amount', 0, { funding: earlier(2) }, 'This event was changed after this page showed it, so nothing was started. The amount due is still 6 XLM.'],
    ['another amount', 3, { funding: earlier(2, 3) }, 'The amount due is now 3 XLM, not the amount this page showed, so nothing was started.'],
    ['not said', 0, {}, 'This event was changed after this page showed it, so nothing was started.'],
  ])('a further purchase is refused because the event was changed (due now: %s): the same', async (_what, _funded, extras, said) => {
    api({ [QUOTE]: furtherQuote(), [PREPARE_CONVERSION]: refusal(409, 'funding_changed', extras) });
    show(earlier(0));
    await press('usdc-convert-again');
    await press('usdc-get-quote');
    await press('usdc-convert');
    expect((await screen.findByTestId('usdc-refusal')).textContent).toBe(said);
    nothingSigned();
  });
});

// The prototype's journeys "the whole journey with the keyboard only" (screens) and "a second tab ... asks nothing while it is hidden" (follow-ups).
describe('with the keyboard alone, and in a tab nobody looks at', () => {
  it('Tab, arrows, Enter and Space go from the choice of USDC to the funded event; what a press removes never drops the focus to the top of the page', async () => {
    const user = userEvent.setup();
    const [swap, payment] = [swapXdr(), depositXdr()];
    api({ [QUOTE]: quoteAnswer(), [PREPARE_CONVERSION]: preparedConversion(swap), [CONFIRM]: confirmed(CONVERTED(swap.hash)), [PREPARE]: reservedDeposit(payment) });
    show();
    /** Tab, and Tab alone, until this has the focus. */
    const tabTo = async (testId: string) => {
      const target = await screen.findByTestId(testId);
      await waitFor(() => expect(target).toBeEnabled());
      for (let presses = 0; presses < 40 && document.activeElement !== target; presses += 1) await user.tab();
      expect(target, testId).toHaveFocus();
    };
    const headed = (step: string) => waitFor(() => {
      expect(document.activeElement?.tagName, step).toMatch(/^H[1-6]$/);
      expect(screen.getByTestId('usdc-panel')).toContainElement(document.activeElement as HTMLElement);
    });

    await tabTo('funding-source-xlm');
    await user.keyboard('{ArrowDown}');
    expect(screen.getByTestId('funding-source-usdc')).toBeChecked();
    expect(screen.getByTestId('funding-source-usdc')).toHaveFocus();
    await tabTo('usdc-get-quote');
    await user.keyboard('{Enter}');
    await screen.findByTestId('usdc-quote');
    await headed('the quote');
    await tabTo('usdc-convert');
    await user.keyboard('{Enter}');
    await screen.findByTestId('usdc-converted');
    await headed('converted');
    await tabTo('usdc-finish-later');
    await user.keyboard('{Enter}');
    await screen.findByTestId('usdc-resume');
    await headed('finish later');
    await tabTo('usdc-resume-funding');
    await user.keyboard(' ');
    await waitFor(() => expect(screen.getByTestId('funding-status')).toHaveTextContent('Funded'));
    expect(mocks.wallet.signXdr, 'two approvals').toHaveBeenCalledTimes(2);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(2);
  });

  it('a second tab that shows a conversion under way asks nothing while it is hidden, asks at once when it is shown again, says by itself that it arrived, and never asks the wallet', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      const swap = swapXdr();
      const prepared = makeAttempt('PREPARED', { txHash: swap.hash, validUntil: swap.validUntil });
      const fetchMock = api({ [CONFIRM]: [confirmed(prepared), confirmed(CONVERTED(swap.hash))] as Routes[string] });
      show(fundingWith({ attempt: prepared }));
      await screen.findByTestId('usdc-checking');
      const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      await pass(20_000);
      expect(keysOf(fetchMock), 'hidden').toEqual([]);
      visible.mockReturnValue('visible');
      await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
      await pass(50);
      expect(keysOf(fetchMock), 'shown again').toEqual([CONFIRM]);
      await pass(10_000);
      expect(await screen.findByTestId('usdc-converted')).toHaveTextContent('6 XLM arrived in your wallet. Your event still needs funding.');
      nothingSigned();
    } finally {
      visible.mockRestore();
    }
  });
});
