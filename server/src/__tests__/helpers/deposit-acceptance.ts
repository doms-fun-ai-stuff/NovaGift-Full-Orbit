/**
 * The server half of the deposit acceptance checks (C-22 to C-25) as one small world: the real routes
 * (prepare and reconcile, and the Studio deposit routes of qr.ts) on the
 * in-memory database, with a simulated ledger behind them. Nothing of the server's Horizon access is
 * substituted: every read is the fetch the server makes in production, answered from the simulated
 * ledger. No network, no wallet, no persisted fixture.
 */
import { afterEach, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { PrismaClient } from '@prisma/client';
import { Keypair, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';

const { db, caller } = vi.hoisted(() => ({
  db: {} as Record<string, unknown>,
  caller: { wallet: '' },
}));
vi.mock('../../db/client.js', () => ({ prisma: db }));
vi.mock('../../lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../../config/env.js', () => ({ env: { QR_BASE_URL: 'http://127.0.0.1:5173' } }));
vi.mock('../../middlewares/requireAuth.js', () => ({
  requireAuth: (req: { auth: { wallet: string } }, _res: unknown, next: () => void) => {
    req.auth = { wallet: caller.wallet };
    next();
  },
}));

import { HorizonUnavailableError, invalidateFloat, scanDeposits } from '../../lib/funding.js';
import type { HistoryQuery } from '../../lib/deposit-history.js';
import { depositAttemptRouter } from '../../routes/deposit-attempts.js';
import qrRoutes from '../../routes/qr.js';
import { NETWORK, T0, XLM, fakeHorizon, memoryDb, payment, type FakeHorizon } from './deposit-attempt-sim.js';

export { NETWORK, T0, XLM } from './deposit-attempt-sim.js';
export const MINUTE = 60_000;
export const distribution = Keypair.random();

beforeEach(() => {
  invalidateFloat();
  vi.stubEnv('DISTRIBUTION_SECRET', distribution.secret());
  vi.stubEnv('NETWORK_PASSPHRASE', NETWORK);
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:9');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  invalidateFloat();
});

/** Answers the server's Horizon requests (plain fetch) from the simulated ledger, with Horizon's status codes. */
function serveOverFetch(ledger: FakeHorizon) {
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  const missing = () => json({ type: 'https://stellar.org/horizon-errors/not_found', status: 404 }, 404);
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    const parts = url.pathname.split('/').filter(Boolean);
    const query = url.searchParams;
    try {
      if (parts.length === 0) return json(await ledger.reader.root());
      if (url.pathname === '/fee_stats') return json(await ledger.reader.feeStats());
      if (url.pathname === '/ledgers') return json(query.get('order') === 'desc' ? await ledger.reader.newestLedger() : await ledger.reader.oldestLedger());
      if (parts[0] === 'ledgers' && parts.length === 2) {
        const closedAtMs = ledger.chain.closes.get(Number(parts[1]));
        // Through the reader, so that a test can fail or damage this answer too.
        return closedAtMs === undefined || !ledger.chain.holdsLedgers ? missing() : json(await ledger.reader.ledger(Number(parts[1])));
      }
      if (parts[0] === 'transactions' && parts.length === 2) {
        const found = await ledger.reader.transaction(parts[1]);
        return found === null ? missing() : json(found);
      }
      if (parts[0] === 'accounts' && parts.length === 2) {
        const account = await ledger.reader.account(parts[1]);
        if (account === null) return missing();
        // Horizon names the ledger an account answer reflects in a header.
        const named = ledger.accountView(parts[1])?.latestLedger ?? ledger.chain.ledger;
        return json(account, 200, ledger.chain.namesItsLedger ? { 'Latest-Ledger': String(named) } : {});
      }
      if (parts[0] === 'accounts' && parts[2] === 'transactions' && parts.length === 3) {
        const cursor = query.get('cursor');
        const page = await ledger.reader.accountTransactions(parts[1], {
          order: query.get('order') === 'desc' ? 'desc' : 'asc',
          limit: Number(query.get('limit') ?? 10),
          ...(cursor === null ? {} : { cursor }),
          ...(query.get('include_failed') === 'true' ? { includeFailed: true } : {}),
        });
        if (page === 'not_found') return missing();
        if (page === 'gone') return json({ type: 'https://stellar.org/horizon-errors/before_history', status: 410 }, 410);
        return json(page);
      }
      return missing();
    } catch (error) {
      if (error instanceof HorizonUnavailableError) return json({ status: 503 }, 503);
      throw error;
    }
  }));
}

export interface AcceptanceProject {
  projectId: string;
  eventId: string;
  memo: string;
  createdAt: Date;
  owner: Keypair;
}

export function acceptance(options: { paced?: boolean } = {}) {
  const memory = memoryDb();
  for (const key of Object.keys(db)) delete db[key];
  Object.assign(db, memory.client);
  const ledger = fakeHorizon(memory);
  ledger.fund(distribution.publicKey(), '10000.0000000');
  serveOverFetch(ledger);
  /** The server's clock (real time): "now" unless a test moves it. */
  const time = { now: T0 };
  // Mounted as server.ts mounts them: the reservation's routes before the Studio routes.
  const app = express()
    .use(express.json())
    // The 15-second look interval is switched off in this world (deposit-request-budget.test.ts is about it)
    // unless a test asks for the pace of production.
    .use('/api/qr', depositAttemptRouter({ clock: () => time.now, ...(options.paced ? {} : { lookIntervalMs: 0 }) }))
    .use('/api/qr', qrRoutes);

  /** A wallet holding 100 XLM. */
  const wallet = () => {
    const keys = Keypair.random();
    ledger.fund(keys.publicKey(), '100.0000000');
    return keys;
  };
  /** A draft of poolSize gifts of amountAtomic each (2 x 3 XLM unless told), owned by this wallet. */
  const project = (owner: Keypair, fields: { amountAtomic?: bigint; poolSize?: number; createdAt?: Date } = {}): AcceptanceProject => ({
    ...memory.seedProject({ ownerWallet: owner.publicKey(), ...fields }),
    owner,
  });
  const as = (owner: Keypair, call: request.Test) => {
    caller.wallet = owner.publicKey();
    return call;
  };
  const base = (p: AcceptanceProject) => '/api/qr/projects/' + p.projectId + '/deposits';

  /** POST .../deposits/prepare from one of the owner's devices (its key). */
  const prepare = (p: AcceptanceProject, key: string, expectedDueAtomic: bigint) =>
    as(p.owner, request(app).post(base(p) + '/prepare').set('Idempotency-Key', key).send({ expectedDueAtomic: expectedDueAtomic.toString() }));
  /** POST .../deposits/reconcile ("Check again"). */
  const check = (p: AcceptanceProject, key?: string) => {
    const call = request(app).post(base(p) + '/reconcile');
    return as(p.owner, (key ? call.set('Idempotency-Key', key) : call).send({}));
  };
  /** POST /projects/:id/end: the host ends the event. */
  const end = (p: AcceptanceProject) => as(p.owner, request(app).post('/api/qr/projects/' + p.projectId + '/end').send({}));
  /** POST /projects/:id/refund: the host takes the unspent money of an ended event back. */
  const refund = (p: AcceptanceProject) => as(p.owner, request(app).post('/api/qr/projects/' + p.projectId + '/refund').send({}));
  /** POST .../deposits { txHash }: the organizer types a transaction hash by hand. */
  const postHash = (p: AcceptanceProject, txHash: string) => as(p.owner, request(app).post(base(p)).send({ txHash }));
  /** POST /api/wallet/build-xlm-payment: the retired path, asked for the project's own payment. */
  const general = (p: AcceptanceProject, amount: string) =>
    request(app).post('/api/wallet/build-xlm-payment').send({ sourcePublicKey: p.owner.publicKey(), destination: distribution.publicKey(), amount, memo: p.memo });
  /** POST .../deposits/scan: the scan endpoint of qr.ts, with its own pace per project. */
  const scanRoute = (p: AcceptanceProject) => as(p.owner, request(app).post(base(p) + '/scan').send({}));
  /** What the base's scan (funding.ts scanDeposits, one page of the distribution account) reports for this project. */
  const scan = (p: AcceptanceProject) =>
    scanDeposits(db as unknown as PrismaClient, {
      eventId: p.eventId, memo: p.memo, ownerWallet: p.owner.publicKey(), since: p.createdAt, distributionAddress: distribution.publicKey(),
    });

  /** The payout worker pays this many gifts from the distribution account, spaced everyMs apart. */
  const payouts = (count: number, fromMs?: number, everyMs = 1_000) => {
    const first = fromMs ?? ledger.chain.closedAtMs + everyMs;
    for (let i = 0; i < count; i++) {
      ledger.land(payment({ from: distribution.publicKey(), to: Keypair.random().publicKey(), memo: 'gift', stroops: XLM(3) }), { closedAtMs: first + i * everyMs });
    }
  };
  /** The owner makes this many unrelated payments of their own, spaced everyMs apart. Returns their records. */
  const ownPayments = (owner: Keypair, count: number, fromMs?: number, everyMs = 1_000) => {
    const friend = Keypair.random().publicKey();
    const first = fromMs ?? ledger.chain.closedAtMs + everyMs;
    return Array.from({ length: count }, (_unused, i) =>
      ledger.land(payment({ from: owner.publicKey(), to: friend, memo: 'lunch', stroops: 1n }), { closedAtMs: first + i * everyMs }));
  };
  /** The owner signs a prepared payment and the network applies it. */
  const pay = (p: AcceptanceProject, xdr: string, closedAtMs?: number) => {
    const tx = TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction;
    tx.sign(p.owner);
    return ledger.land(tx, { closedAtMs });
  };
  /** The owner pays the project outside the reservation (an old tab, another app) and nobody reports the hash. */
  const payByHand = (p: AcceptanceProject, stroops: bigint, closedAtMs?: number) =>
    ledger.land(payment({ from: p.owner.publicKey(), to: distribution.publicKey(), memo: p.memo, stroops, signer: p.owner }), { closedAtMs });

  /** The history pages asked for this account since the last forget(). */
  const historyPages = (address: string) =>
    ledger.calls.filter((c) => c.method === 'accountTransactions' && c.args[0] === address).map((c) => c.args[1] as HistoryQuery);

  return {
    memory, ledger, time, app, wallet, project, prepare, check, postHash, end, refund, general, scan, scanRoute, payouts, ownPayments, pay, payByHand, historyPages,
    /** The one payment a 200 answer of prepare carries, decoded. */
    decode: (xdr: string) => TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction,
  };
}

export type AcceptanceWorld = ReturnType<typeof acceptance>;
