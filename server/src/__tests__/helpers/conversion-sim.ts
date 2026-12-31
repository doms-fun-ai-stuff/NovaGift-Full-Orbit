/**
 * A small world for the tests of funding from USDC: the in-memory database and the fake Horizon of the
 * deposit reservation (deposit-attempt-sim.ts), plus what only the conversion needs. The simulator's
 * own answers (health, the strict-receive path request) are served over fetch, as the server asks for
 * them; an owner's account holds USDC; a conversion can be put on the ledger with the result and the
 * operation record a real one has. The settings and the business clock are substituted, so a test can
 * switch the flag off or let a quote run out. No network, no rig, nothing persisted.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { Asset, Keypair, TransactionBuilder, xdr, type Operation, type Transaction } from '@stellar/stellar-sdk';

const { config, clock } = vi.hoisted(() => ({
  config: {
    STUDIO_USDC_FUNDING: 'true' as 'true' | 'false',
    STUDIO_USDC_FUNDING_TESTNET: 'false' as 'true' | 'false',
    STUDIO_USDC_TOLERANCE_BPS: 50,
    STUDIO_USDC_QUOTE_SECONDS: 30,
    USDC_ISSUER: '',
    HORIZON_URL: 'http://127.0.0.1:9',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  },
  clock: { offset: 0 },
}));
vi.mock('../../config/env.js', () => ({ env: config }));
vi.mock('../../lib/clock.js', () => ({ now: () => new Date(Date.now() + clock.offset) }));
vi.mock('../../db/client.js', () => ({ prisma: {} }));

import { invalidateFloat } from '../../lib/funding.js';
import { forgetLooks, prepareDeposit, reconcileProject, type PrepareDeps } from '../../lib/deposit-attempt.js';
import { confirmConversion, forgetConfirmations, ownerFunding, prepareConversion, quoteConversion } from '../../lib/studio-conversion.js';
import { NETWORK, T0, XLM, fakeHorizon, memoryDb, payment, xlmText } from './deposit-attempt-sim.js';

export { NETWORK, T0, XLM } from './deposit-attempt-sim.js';
export { config, clock };
export const SIM = 'http://127.0.0.1:9';
/** The public Testnet's Horizon and Circle's USDC there: what the experimental Testnet mode pins (conversionWorld({ testnet: true })). */
export const TESTNET = 'https://horizon-testnet.stellar.org';
export const CIRCLE = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
export const issuer = Keypair.random().publicKey();
const simIssuer = issuer;
const SIM_BASE = SIM;
export const distribution = Keypair.random();
/** USDC and XLM both have seven decimals. */
export const USDC = XLM;

beforeEach(() => {
  invalidateFloat();
  forgetLooks();
  forgetConfirmations();
  clock.offset = 0;
  Object.assign(config, { STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_FUNDING_TESTNET: 'false', STUDIO_USDC_TOLERANCE_BPS: 50, STUDIO_USDC_QUOTE_SECONDS: 30, USDC_ISSUER: issuer, HORIZON_URL: SIM });
  vi.stubEnv('HORIZON_URL', SIM);
  vi.stubEnv('NETWORK_PASSPHRASE', NETWORK);
  vi.stubEnv('RIG_MODE', 'sim');
  vi.stubEnv('SIM_ASSETS_URL', SIM + '/__sim/assets');
  vi.stubEnv('USDC_ISSUER', issuer);
  vi.stubEnv('DISTRIBUTION_SECRET', distribution.secret());
});
/**
 * The settings of a server on the public Testnet with the experimental switch on: Horizon Testnet's address,
 * Circle's issuer, nothing of the rig's simulation. Call it in a test before conversionWorld({ testnet: true }).
 * No request leaves the process: fetch is the world's own stand-in, which answers for that address.
 */
export function onTestnet(switchedOn: 'true' | 'false' = 'true'): void {
  Object.assign(config, { STUDIO_USDC_FUNDING_TESTNET: switchedOn, USDC_ISSUER: CIRCLE, HORIZON_URL: TESTNET });
  vi.stubEnv('HORIZON_URL', TESTNET);
  vi.stubEnv('RIG_MODE', 'testnet');
  vi.stubEnv('SIM_ASSETS_URL', '');
  vi.stubEnv('USDC_ISSUER', CIRCLE);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  invalidateFloat();
});

/** The result of a one-operation strict-receive path payment, as the network encodes it. */
export function conversionResultXdr(owner: string, destAtomic: bigint, outcome: 'success' | 'over_sendmax' | 'too_few_offers', fee = '100'): string {
  const result =
    outcome === 'success'
      ? xdr.PathPaymentStrictReceiveResult.pathPaymentStrictReceiveSuccess(
          new xdr.PathPaymentStrictReceiveResultSuccess({
            offers: [],
            last: new xdr.SimplePaymentResult({
              destination: Keypair.fromPublicKey(owner).xdrAccountId(),
              asset: Asset.native().toXDRObject(),
              amount: xdr.Int64.fromString(destAtomic.toString()),
            }),
          })
        )
      : outcome === 'over_sendmax'
        ? xdr.PathPaymentStrictReceiveResult.pathPaymentStrictReceiveOverSendmax()
        : xdr.PathPaymentStrictReceiveResult.pathPaymentStrictReceiveTooFewOffers();
  const results = [xdr.OperationResult.opInner(xdr.OperationResultTr.pathPaymentStrictReceive(result))];
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString(fee),
    result: outcome === 'success' ? xdr.TransactionResultResult.txSuccess(results) : xdr.TransactionResultResult.txFailed(results),
    ext: new xdr.TransactionResultExt(0),
  }).toXDR('base64');
}

const stroops = (text: string) => BigInt(text.replace('.', ''));

export interface ConversionWorldOptions {
  /** The look's and the held lookup's 15-second paces as in production (default: both switched off). */
  paced?: boolean;
  /** USDC the owner holds (default 500). null: no trustline. */
  usdc?: string | null;
  /** The owner's account says in which ledger it last changed, as the simulator's does (default: it does not). */
  lastModified?: boolean;
  /** The project: gifts and the amount of each (default 2 x 3 XLM). */
  poolSize?: number;
  amountAtomic?: bigint;
  /** The market is the public Testnet's (Horizon Testnet's address, Circle's USDC, a root answer instead of the simulator's health). Default: the simulator. */
  testnet?: boolean;
}

/** A draft that needs 6 XLM, owned by a wallet with 100 XLM and 500 USDC, on a market where 1 XLM costs 0.25 USDC. */
export function conversionWorld(options: ConversionWorldOptions = {}) {
  // Inside this function "issuer" and "SIM" are this world's own market: the simulator's, or the public Testnet's.
  const issuer = options.testnet ? CIRCLE : simIssuer;
  const SIM = options.testnet ? TESTNET : SIM_BASE;
  const db = memoryDb();
  const horizon = fakeHorizon(db);
  const ownerKeys = Keypair.random();
  const owner = ownerKeys.publicKey();
  const project = db.seedProject({ ownerWallet: owner, poolSize: options.poolSize, amountAtomic: options.amountAtomic });
  const line = (balance: string) => ({
    asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance, buying_liabilities: '0.0000000', selling_liabilities: '0.0000000', is_authorized: true,
  });
  const fundOwner = (xlm = '100.0000000', usdc: string | null = options.usdc === undefined ? '500.0000000' : options.usdc) =>
    horizon.fund(owner, xlm, {
      balances: [
        { asset_type: 'native', balance: xlm, buying_liabilities: '0.0000000', selling_liabilities: '0.0000000' },
        ...(usdc === null ? [] : [line(usdc)]),
      ],
      subentry_count: usdc === null ? 0 : 1,
      ...(options.lastModified ? { last_modified_ledger: horizon.chain.ledger } : {}),
    });
  fundOwner();
  /** Real time, as the reservation reads it. (The quote's own times run on the business clock: see clock.offset.) */
  const time = { now: T0 };
  /** The simulator's own answers, and what was asked of it. */
  const market = {
    healthy: true,
    /** What a Testnet Horizon's root answer names as its network (Testnet worlds only). */
    rootNetwork: NETWORK,
    /** USDC stroops asked for an amount of XLM stroops; null: no route. */
    price: ((due: bigint) => due / 4n) as ((due: bigint) => bigint) | null,
    health: 0,
    paths: 0,
    /** Runs before a path answer (a deposit that lands while the price is read, a slow market). */
    beforePath: null as null | (() => unknown),
    other: [] as string[],
    /** The path list itself when it is not one direct route at `price`: Horizon's own records, as they came. */
    listed: null as null | unknown[],
    /** What Horizon answers about the pool of XLM and this USDC: its records, or an HTTP status. None unless a test says so. */
    pool: [] as unknown[] | number | { body: unknown },
    pools: 0,
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    if (db.inTransaction()) horizon.readsInsideTransaction.push('fetch ' + url.pathname);
    if (!options.testnet && url.origin === SIM && url.pathname === '/health') {
      market.health += 1;
      return json(market.healthy ? { ok: true, role: 'sim-horizon', networkPassphrase: NETWORK, usdcIssuer: issuer } : { ok: true, role: 'horizon' });
    }
    // A public Horizon has no /health of the simulator's kind: its root answer names its network. Counted as the same live check.
    if (options.testnet && url.origin === SIM && url.pathname === '/' && url.search === '') {
      market.health += 1;
      return market.healthy ? json({ horizon_version: 'test', network_passphrase: market.rootNetwork, current_protocol_version: 30 }) : json({ status: 503 }, 503);
    }
    if (url.origin === SIM && url.pathname === '/paths/strict-receive') {
      market.paths += 1;
      await market.beforePath?.();
      const due = stroops(url.searchParams.get('destination_amount') ?? '0');
      if (market.listed) return json({ _embedded: { records: market.listed } });
      const records = market.price === null ? [] : [{
        source_asset_type: 'credit_alphanum4', source_asset_code: 'USDC', source_asset_issuer: issuer, source_amount: xlmText(market.price(due)),
        destination_asset_type: 'native', destination_amount: xlmText(due), path: [],
      }];
      return json({ _embedded: { records } });
    }
    if (url.origin === SIM && url.pathname === '/liquidity_pools') {
      market.pools += 1;
      if (url.search !== '?' + new URLSearchParams({ reserves: 'native,USDC:' + issuer })) return json({ status: 400 }, 400);
      if (typeof market.pool === 'number') return json({ status: market.pool }, market.pool);
      return json(Array.isArray(market.pool) ? { _embedded: { records: market.pool } } : market.pool.body);
    }
    // Anything else is the funding summary's own float read, which has no network here.
    market.other.push(url.pathname);
    throw new Error('no network in unit tests');
  }));

  const deps = (): PrepareDeps => ({
    db: db.client, horizon: horizon.reader, clock: () => time.now,
    ...(options.paced ? {} : { lookIntervalMs: 0, heldLookupIntervalMs: 0 }),
  });
  /** The project and its ledger row as the route would have loaded them, for this wallet. */
  const scope = (target = project, wallet = owner) => {
    const raw = db.raw();
    return {
      project: structuredClone(raw.projects.find((p) => p.id === target.projectId)) as never,
      event: structuredClone(raw.events.find((e) => e.id === target.eventId)) as never,
      wallet,
    };
  };
  const quote = (key = 'quote-key-0001', ask: { expectedDueAtomic?: bigint; issuer?: string; acknowledgeConversionId?: string; target?: typeof project; body?: unknown } = {}) =>
    quoteConversion({
      ...scope(ask.target), key,
      body: 'body' in ask ? ask.body : {
        expectedDueAtomic: (ask.expectedDueAtomic ?? XLM(6)).toString(),
        sourceAsset: { code: 'USDC', issuer: ask.issuer ?? issuer },
        ...(ask.acknowledgeConversionId ? { acknowledgeConversionId: ask.acknowledgeConversionId } : {}),
      },
    }, deps());
  const prepare = (attemptId: string, key = 'window-A-key', target = project) => prepareConversion({ ...scope(target), attemptId, key, body: {} }, deps());
  const confirm = (attemptId: string, key?: string, target = project) => confirmConversion({ ...scope(target), attemptId, key, body: {} }, deps());
  const projectScope = (target = project) => ({
    project: { id: target.projectId, ownerWallet: owner, createdAt: target.createdAt }, eventId: target.eventId, distributionAddress: distribution.publicKey(),
  });
  /** The ordinary deposit: POST .../deposits/prepare. */
  const depositPrepare = (key = 'window-A-key', expectedDueAtomic = XLM(6), target = project) =>
    prepareDeposit({ ...projectScope(target), idempotencyKey: key, expectedDueAtomic }, deps());
  /** "Check again": POST .../deposits/reconcile. */
  const check = (key?: string, target = project) => reconcileProject({ ...projectScope(target), idempotencyKey: key }, deps());
  const funding = (wallet: string | undefined = owner, target = project) => {
    const s = scope(target, wallet ?? owner);
    return ownerFunding(db.client, s.project, s.event, wallet) as Promise<Record<string, any>>;
  };

  /** A quote that must succeed, and its attempt. */
  const quoted = async (key = 'quote-key-0001', ask: Parameters<typeof quote>[1] = {}) => {
    const answer = await quote(key, ask);
    expect([answer.status, answer.body.error]).toEqual([201, undefined]);
    return answer.body.attempt as Record<string, any>;
  };
  /** A conversion prepared by this window, and its transaction. */
  const prepared = async (attemptId: string, key = 'window-A-key') => {
    const answer = await prepare(attemptId, key);
    expect([answer.status, answer.body.error]).toEqual([200, undefined]);
    return { body: answer.body as Record<string, any>, tx: TransactionBuilder.fromXDR(answer.body.xdr as string, NETWORK) as Transaction };
  };
  /** The owner signs the conversion and the network applies it: it succeeds for what the market asks, or fails. */
  const convert = (tx: Transaction, outcome: 'success' | 'over_sendmax' | 'too_few_offers' = 'success', options: { closedAtMs?: number; spentAtomic?: bigint } = {}) => {
    const op = tx.operations[0] as Operation.PathPaymentStrictReceive;
    const dest = stroops(op.destAmount);
    const spent = options.spentAtomic ?? dest / 4n;
    tx.sign(ownerKeys);
    const hash = tx.hash().toString('hex');
    return horizon.land(tx, {
      successful: outcome === 'success',
      closedAtMs: options.closedAtMs,
      resultXdr: conversionResultXdr(owner, dest, outcome),
      operations: [{
        type: 'path_payment_strict_receive', transaction_hash: hash, transaction_successful: outcome === 'success', source_account: owner, from: owner, to: owner,
        asset_type: 'native', amount: op.destAmount, source_max: op.sendMax, source_amount: xlmText(spent),
        source_asset_type: 'credit_alphanum4', source_asset_code: 'USDC', source_asset_issuer: issuer, path: [],
      }],
    });
  };
  /** The owner signs a prepared deposit and the network applies it. */
  const pay = (xdrText: string, outcome: { successful?: boolean; closedAtMs?: number } = {}) => {
    const tx = TransactionBuilder.fromXDR(xdrText, NETWORK) as Transaction;
    tx.sign(ownerKeys);
    return horizon.land(tx, outcome);
  };
  /** The owner pays the project by hand, outside the app; nobody reports the hash. */
  const payByHand = (amount: bigint, options: { closedAtMs?: number; target?: typeof project } = {}) => {
    const account = horizon.chain.accounts.get(owner)!;
    return horizon.land(
      payment({ from: owner, to: distribution.publicKey(), memo: (options.target ?? project).memo, stroops: amount, signer: ownerKeys, sequence: (BigInt(account.sequence) + 1n).toString() }),
      { closedAtMs: options.closedAtMs ?? T0 - 600_000 }
    );
  };
  /** The reads made since the last call: through the reader, and of the simulator's own answers. */
  const reads = () => {
    const made = horizon.calls.map((c) => c.method);
    horizon.forget();
    const answer = { made, health: market.health, paths: market.paths };
    market.health = 0;
    market.paths = 0;
    return answer;
  };
  const conversion = (id?: string) => db.conversions().find((c) => id === undefined || c.id === id)!;
  return {
    db, horizon, project, owner, ownerKeys, time, market, fundOwner, scope, quote, prepare, confirm, depositPrepare, check, funding,
    quoted, prepared, convert, pay, payByHand, reads, conversion, deps,
  };
}

export type ConversionWorld = ReturnType<typeof conversionWorld>;
