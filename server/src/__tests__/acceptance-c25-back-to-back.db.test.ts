import './setup';
import { describe, it, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { Keypair, TransactionBuilder, type Operation, type Transaction } from '@stellar/stellar-sdk';
import type { PrismaClient } from '@prisma/client';
import { NETWORK, T0, fakeHorizon, payment } from './helpers/deposit-attempt-sim.js';
import { fundBackToBack } from './helpers/back-to-back-scenario.js';

// Acceptance check C-25, the funding half, on a real PostgreSQL: the same scenario as
// acceptance-c25-back-to-back.test.ts (helpers/back-to-back-scenario.ts), through the real route and
// session check, with the reservation's indexes, foreign keys and settlement trigger in force.
// Horizon is the substituted reader over one simulated ledger.
// Gate: RUN_DB_TESTS=true with DATABASE_URL on a disposable, migrated database (scripts/rehearsal/db-suites.mjs).
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';

vi.hoisted(() => {
  process.env.NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
  process.env.HORIZON_URL = 'http://127.0.0.1:9';
  process.env.JWT_SECRET ??= 'fixture-only';
  return true;
});

const HOUR = 3_600_000;
const distribution = Keypair.random();

let prisma: PrismaClient;
let invalidateFloat: typeof import('../lib/funding.js').invalidateFloat;
let depositAttemptRouter: typeof import('../routes/deposit-attempts.js').depositAttemptRouter;
let mintSession: typeof import('../lib/jwt.js').mintSession;

beforeAll(async () => {
  if (!RUN_DB_TESTS) return;
  // A throwaway key for this run; the route derives the distribution address from the secret.
  process.env.DISTRIBUTION_SECRET = distribution.secret();
  const { PrismaClient } = await import('@prisma/client');
  prisma = new PrismaClient();
  ({ invalidateFloat } = await import('../lib/funding.js'));
  ({ depositAttemptRouter } = await import('../routes/deposit-attempts.js'));
  ({ mintSession } = await import('../lib/jwt.js'));
});
afterAll(async () => {
  if (RUN_DB_TESTS) await prisma.$disconnect();
});
beforeEach(() => {
  if (!RUN_DB_TESTS) return;
  invalidateFloat();
  // The float on the funding summary is the one Horizon read outside the reader; it has no network here.
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in database tests'); }));
});
afterEach(() => vi.unstubAllGlobals());

describe.skipIf(!RUN_DB_TESTS)('C-25 projects funded back to back on one ledger and one database, on PostgreSQL', () => {
  it("C-25 (PostgreSQL): after 250 payouts, projects fund once each under their own memo with no reset between them; no figure of one appears in another's funding answer; one project's reading position never hides another's payment", async () => {
    const ledger = fakeHorizon();
    ledger.fund(distribution.publicKey(), '10000.0000000');
    const time = { now: T0 };
    const app = express().use(express.json()).use('/api/qr', depositAttemptRouter({ db: prisma, horizon: ledger.reader, clock: () => time.now, lookIntervalMs: 0 }));
    /** A request from the owner's session, at a moment just after the newest ledger. */
    const ask = (owner: Keypair, path: string) => {
      time.now = ledger.chain.closedAtMs + 1_000;
      return request(app).post(path).set('Authorization', 'Bearer ' + mintSession(owner.publicKey()));
    };
    await fundBackToBack({
      wallet: () => {
        const keys = Keypair.random();
        ledger.fund(keys.publicKey(), '100.0000000');
        return keys;
      },
      project: async (owner, fields) => {
        const project = await prisma.project.create({
          data: { kind: 'QR_EVENT', name: 'Back to back ' + randomBytes(4).toString('hex'), assetCode: 'XLM', budget: '9', status: 'DRAFT', ownerWallet: owner.publicKey() },
        });
        const event = await prisma.qrEvent.create({
          data: {
            projectId: project.id, startAt: new Date(Date.now() + HOUR), endAt: new Date(Date.now() + 2 * HOUR), eventType: 'POOL',
            poolSize: fields.poolSize, amountAtomic: fields.amountAtomic, depositMemo: 'NG-' + randomBytes(5).toString('hex').toUpperCase(),
          },
        });
        return { projectId: project.id, eventId: event.id, memo: event.depositMemo as string, owner };
      },
      payouts: (count) => {
        for (let i = 0; i < count; i++) {
          ledger.land(payment({ from: distribution.publicKey(), to: Keypair.random().publicKey(), memo: 'gift', stroops: 30_000_000n }), { closedAtMs: ledger.chain.closedAtMs + 1_000 });
        }
      },
      distributionTransactions: () => ledger.chain.txs.filter((tx) => tx.involved.includes(distribution.publicKey())).length,
      payByHand: (p, stroops) => ledger.land(payment({ from: p.owner.publicKey(), to: distribution.publicKey(), memo: p.memo, stroops, signer: p.owner })),
      pay: (p, xdr) => {
        const tx = TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction;
        tx.sign(p.owner);
        return ledger.land(tx);
      },
      amountOf: (xdr) => ((TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction).operations[0] as Operation.Payment).amount,
      prepare: (p, key, expectedDueAtomic) =>
        ask(p.owner, '/api/qr/projects/' + p.projectId + '/deposits/prepare').set('Idempotency-Key', key).send({ expectedDueAtomic: expectedDueAtomic.toString() }),
      check: (p) => ask(p.owner, '/api/qr/projects/' + p.projectId + '/deposits/reconcile').send({}),
      deposits: async (p) =>
        (await prisma.eventDeposit.findMany({ where: { eventId: p.eventId }, orderBy: { createdAt: 'asc' } })).map((row) => ({ txHash: row.txHash, amountAtomic: row.amountAtomic })),
      reservations: async (p) =>
        (await prisma.eventDepositAttempt.findMany({ where: { eventId: p.eventId }, orderBy: { createdAt: 'asc' } })).map((row) => row.state),
      position: async (p) => (await prisma.eventDepositCursor.findUnique({ where: { eventId: p.eventId } }))?.cursor,
    });
  }, 60_000);
});
