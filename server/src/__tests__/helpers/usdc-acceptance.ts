/**
 * The server half of the acceptance checks for funding from USDC (C-5, C-9, C-10, C-22, C-24, C-26) as
 * one small world: the real routes (the reservation, the conversion and the Studio routes of qr.ts,
 * mounted as server.ts mounts them) on the in-memory database, and behind them the repository's own
 * simulated Horizon, its engine and its request handler (scripts/rig/lib/conversion-fixture.mjs). Every
 * read is the fetch the server makes in production; the server submits nothing. One clock runs both the
 * server (its real time and its business time) and the simulated ledger. No port, no network, no file.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Account, Asset, Memo, Operation, TransactionBuilder, type Keypair, type Transaction } from '@stellar/stellar-sdk';

const { db, caller, config, clock } = vi.hoisted(() => ({
  db: {} as Record<string, unknown>,
  caller: { wallet: '' },
  config: {
    QR_BASE_URL: 'http://127.0.0.1:5173',
    STUDIO_USDC_FUNDING: 'true',
    STUDIO_USDC_FUNDING_TESTNET: 'false',
    STUDIO_USDC_TOLERANCE_BPS: 50,
    STUDIO_USDC_QUOTE_SECONDS: 30,
    USDC_ISSUER: '',
    HORIZON_URL: '',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  },
  clock: { now: 0 },
}));
vi.mock('../../db/client.js', () => ({ prisma: db }));
vi.mock('../../lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../../config/env.js', () => ({ env: config }));
vi.mock('../../lib/clock.js', () => ({ now: () => new Date(clock.now) }));
vi.mock('../../middlewares/requireAuth.js', () => ({
  requireAuth: (req: { auth: { wallet: string } }, _res: unknown, next: () => void) => {
    req.auth = { wallet: caller.wallet };
    next();
  },
}));

import { invalidateFloat } from '../../lib/funding.js';
import { forgetLooks } from '../../lib/deposit-attempt.js';
import { forgetConfirmations } from '../../lib/studio-conversion.js';
import { depositAttemptRouter } from '../../routes/deposit-attempts.js';
import { studioConversionRouter } from '../../routes/studio-conversions.js';
import qrRoutes from '../../routes/qr.js';
import { NETWORK, XLM, memoryDb } from './deposit-attempt-sim.js';
// @ts-expect-error The rig publishes this JavaScript fixture without declarations.
import { conversionFixture } from '../../../../scripts/rig/lib/conversion-fixture.mjs';

export { XLM } from './deposit-attempt-sim.js';
export { config };
/** The public Testnet's Horizon and Circle's USDC there: what the experimental Testnet mode pins (usdcAcceptance({ testnet: true })). */
export const TESTNET = 'https://horizon-testnet.stellar.org';
export const CIRCLE = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
export const SECOND = 1_000;
export const MINUTE = 60_000;

interface Included { successful: boolean; ledger: number; hash: string }
interface Fixture {
  base: string;
  host: Keypair;
  distribution: Keypair;
  issuer: string;
  maker: string;
  ledger: {
    state: Record<string, unknown>;
    idle: unknown;
    submit(envelope: string): { kind: string; code?: string; record?: Included };
    apply(tx: Transaction): Included;
    account(address: string): { sequence: string; balance: string } | null;
    transaction(hash: string): Included | null;
  };
  request(path: string, init?: { method?: string; body?: unknown }): Promise<Response>;
  control(name: string, body?: unknown): Promise<Record<string, any>>;
  dispose(): void;
}

const open: Fixture[] = [];
/** The paces kept in a server process's memory start empty, as they do when the process starts. */
const forgetProcess = () => {
  invalidateFloat();
  forgetLooks();
  forgetConfirmations();
};
beforeEach(forgetProcess);
afterEach(() => {
  open.splice(0).forEach((fixture) => fixture.dispose());
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  forgetProcess();
});

type Answer = request.Response;
type Paths = (path: string) => boolean;
type Row = Record<string, any>;

/** No transaction anywhere in the answer: not under its name, and nothing shaped like an envelope either. */
export const noTransaction = (answer: Answer) => {
  expect(Object.keys(answer.body)).not.toContain('xdr');
  expect(answer.text).not.toMatch(/AAAA[A-Za-z0-9+/=]{40,}/);
};
/** A refusal with this status and code, and no transaction in it. */
export const refused = (answer: Answer, status: number, error: string) => {
  expect([answer.status, answer.body.error]).toEqual([status, error]);
  noTransaction(answer);
};

/**
 * A draft that needs 6 XLM (two gifts of 3), owned by the simulator's host (100 XLM, 250 USDC), at
 * 1 XLM = 0.2 USDC. at: when this world's clock starts (default: now). paced: the paces of production
 * (default: a look and a lookup are allowed at every request).
 */
export function usdcAcceptance(options: { at?: number; paced?: boolean; kind?: 'QR_EVENT' | 'STANDARD'; testnet?: boolean } = {}) {
  clock.now = Math.floor((options.at ?? Date.now()) / 1000) * 1000;
  // testnet: the same engine stands behind Horizon Testnet's address with Circle's issuer, and the server's settings
  // are those of the experimental Testnet mode (nothing of the rig's simulation). Still no port and no network.
  const f: Fixture = conversionFixture({ now: () => clock.now, ...(options.testnet ? { issuer: CIRCLE } : {}) });
  open.push(f);
  const owner = f.host.publicKey();
  const distribution = f.distribution.publicKey();
  const address = options.testnet ? TESTNET : f.base;
  Object.assign(config, { USDC_ISSUER: f.issuer, HORIZON_URL: address, STUDIO_USDC_FUNDING_TESTNET: options.testnet ? 'true' : 'false' });
  for (const [name, value] of Object.entries({
    HORIZON_URL: address, NETWORK_PASSPHRASE: NETWORK, RIG_MODE: options.testnet ? 'testnet' : 'sim', SIM_ASSETS_URL: options.testnet ? '' : f.base + '/__sim/assets',
    USDC_ISSUER: f.issuer, DISTRIBUTION_SECRET: f.distribution.secret(),
  })) vi.stubEnv(name, value);

  /** Every path the server asked the ledger for, in order. */
  const asked: string[] = [];
  const horizon = {
    /** Paths this Horizon answers 410 Gone: that part of its history is not held any more. */
    gone: null as Paths | null,
    /** Paths answered by an instance that stands still (see lag), while every other path is answered by the present one. */
    stale: null as { of: Paths; view: Fixture } | null,
  };
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: { method?: string }) => {
    const url = String(input);
    expect([url.startsWith(address + '/'), init?.method ?? 'GET']).toEqual([true, 'GET']); // the server never submits anything
    const path = url.slice(address.length);
    asked.push(path);
    if (horizon.gone?.(path)) return new Response(JSON.stringify({ type: 'https://stellar.org/horizon-errors/before_history', status: 410 }), { status: 410 });
    return (horizon.stale?.of(path) ? horizon.stale.view : f).request(path);
  }));

  const memory = memoryDb();
  for (const key of Object.keys(db)) delete db[key];
  Object.assign(db, memory.client);
  // GET .../funding reads the ledger row together with its project; the stand-in's findUnique joins nothing.
  const events = memory.client.qrEvent as unknown as { findUnique(query: Row): Promise<Row | null> };
  db.qrEvent = {
    ...events,
    findUnique: async (query: Row) => {
      const event = await events.findUnique(query);
      return event && query.include?.project ? { ...event, project: structuredClone(memory.project(event.projectId)) } : event;
    },
  };
  const project = memory.seedProject({ ownerWallet: owner, createdAt: new Date(clock.now - 30 * SECOND), kind: options.kind });

  /** A server process: the routes as server.ts mounts them, with nothing remembered. */
  const start = () => {
    forgetProcess();
    const deps = { clock: () => clock.now, ...(options.paced ? {} : { lookIntervalMs: 0, heldLookupIntervalMs: 0 }) };
    return express().use(express.json())
      .use('/api/qr', depositAttemptRouter(deps)).use('/api/qr', studioConversionRouter(deps)).use('/api/qr', qrRoutes);
  };
  let app = start();
  const base = '/api/qr/projects/' + project.projectId;
  const post = (path: string, body: object = {}, key?: string): request.Test => {
    caller.wallet = owner;
    const call = request(app).post(base + path);
    return (key === undefined ? call : call.set('Idempotency-Key', key)).send(body);
  };
  const conversions = '/funding/conversions';

  const sign = (xdr: string) => {
    const tx = TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction;
    tx.sign(f.host);
    return tx.toEnvelope().toXDR('base64');
  };
  /** A transaction of this account on its next sequence number. */
  const build = (from: string, operation: Parameters<TransactionBuilder['addOperation']>[0], memo?: string) => {
    const builder = new TransactionBuilder(new Account(from, f.ledger.account(from)!.sequence), { fee: '100', networkPassphrase: NETWORK })
      .addOperation(operation).setTimebounds(0, Math.floor(clock.now / 1000) + 60);
    if (memo !== undefined) builder.addMemo(Memo.text(memo));
    return builder.build();
  };
  const payment = (destination: string, amount: string) => Operation.payment({ destination, asset: Asset.native(), amount });

  return {
    f, memory, project, owner, distribution, asked, horizon, sign,
    /** Moves the one clock on. */
    wait: (ms: number) => { clock.now += ms; },
    now: () => clock.now,
    /** The server process ends and another starts: it knows only what the database holds. */
    restart: () => { app = start(); },

    // What a page asks.
    quote: (key: string, ask: { expectedDueAtomic?: bigint; acknowledgeConversionId?: string } = {}) =>
      post(conversions + '/quote', {
        expectedDueAtomic: String(ask.expectedDueAtomic ?? XLM(6)), sourceAsset: { code: 'USDC', issuer: f.issuer },
        ...(ask.acknowledgeConversionId ? { acknowledgeConversionId: ask.acknowledgeConversionId } : {}),
      }, key),
    prepare: (attemptId: string, key: string) => post(conversions + '/' + attemptId + '/prepare', {}, key),
    confirm: (attemptId: string, key?: string) => post(conversions + '/' + attemptId + '/confirm', {}, key),
    depositPrepare: (key: string, expectedDueAtomic = XLM(6)) => post('/deposits/prepare', { expectedDueAtomic: String(expectedDueAtomic) }, key),
    /** "Check again". */
    check: (key?: string) => post('/deposits/reconcile', {}, key),
    /** A transaction hash posted as a deposit: by the page after the wallet answered, or typed in by hand. */
    postHash: (txHash: string) => post('/deposits', { txHash }),
    end: () => post('/end'),
    refund: () => post('/refund'),
    funding: async () => {
      caller.wallet = owner;
      const answer = await request(app).get(base + '/funding');
      expect(answer.status).toBe(200);
      return answer.body.funding as Record<string, any>;
    },

    // What happens outside the server.
    /** The organizer signs a released transaction and it goes to the ledger by itself: no page is involved. */
    submit: (xdr: string) => f.ledger.submit(sign(xdr)),
    /** The next ledger closes, empty. */
    closeLedger: () => f.control('tick', {}),
    /** A path payment of the organizer's own, like the one the app builds (USDC to exactly this much XLM). */
    convertByHand: (destination: string, xlm: string, memo?: string) => {
      const tx = build(owner, Operation.pathPaymentStrictReceive({
        sendAsset: new Asset('USDC', f.issuer), sendMax: '10.0000000', destination, destAsset: Asset.native(), destAmount: xlm, path: [],
      }), memo);
      tx.sign(f.host);
      return f.ledger.submit(tx.toEnvelope().toXDR('base64')).record!;
    },
    /** The organizer pays the project by hand, outside the app; nobody reports the hash. */
    payByHand: (xlm: string) => {
      const tx = build(owner, payment(distribution, xlm), project.memo);
      tx.sign(f.host);
      return f.ledger.submit(tx.toEnvelope().toXDR('base64')).record!;
    },
    /**
     * One payment from this account that has nothing to do with the project, put into a ledger of its own by
     * the engine. Unsigned (the engine's apply comes after its signature check): a test makes thousands.
     */
    unrelated: (from: string, xlm: string) => expect(f.ledger.apply(build(from, payment(f.maker, xlm), 'other')).successful).toBe(true),
    /** Another instance of this Horizon, which has stopped at this moment: from now on it answers the paths named. */
    lag: (of: Paths) => {
      const view: Fixture = conversionFixture({ now: () => clock.now });
      open.push(view);
      Object.assign(view.ledger.state, structuredClone(f.ledger.state));
      view.ledger.idle = structuredClone(f.ledger.idle);
      horizon.stale = { of, view };
    },

    // What to look at.
    /** The paths asked for since the last call. */
    reads: () => asked.splice(0, asked.length),
    /** Prices the simulator was asked for, ever. */
    prices: async () => (await f.control('path-requests')).counts['strict-receive'] as number,
    /** How often each transaction was submitted to the ledger. */
    submissions: async () => Object.values((await f.control('submissions')).counts),
    attempts: () => memory.attempts(project.eventId).map((row) => [row.kind, row.state]),
    states: () => memory.conversions(project.eventId).map((row) => row.state),
    /** Deposits recorded, and what the project is credited with. */
    credited: () => [memory.deposits(project.eventId).map((row) => row.amountAtomic), memory.event(project.eventId).fundedAtomic],
    decode: (xdr: string) => TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction,
  };
}

export type UsdcWorld = ReturnType<typeof usdcAcceptance>;

/** A quote that succeeds, and the conversion this window prepares from it. */
export async function preparedConversion(w: UsdcWorld, quoteKey = 'quote-key-0001', key = 'window-A-key', acknowledgeConversionId?: string) {
  const quoted = await w.quote(quoteKey, { acknowledgeConversionId });
  expect([quoted.status, quoted.body.error]).toEqual([201, undefined]);
  const id = quoted.body.attempt.id as string;
  const answer = await w.prepare(id, key);
  expect([answer.status, answer.body.error]).toEqual([200, undefined]);
  return { id, xdr: answer.body.xdr as string, txHash: answer.body.attempt.txHash as string, validUntil: Date.parse(answer.body.attempt.validUntil) };
}

/** A conversion that landed and is known to have. */
export async function landedConversion(w: UsdcWorld) {
  const conversion = await preparedConversion(w);
  expect(w.submit(conversion.xdr).record?.successful).toBe(true);
  const confirmed = await w.confirm(conversion.id, 'window-A-key');
  expect([confirmed.status, confirmed.body.attempt.state]).toEqual([200, 'CONVERTED']);
  return conversion;
}
