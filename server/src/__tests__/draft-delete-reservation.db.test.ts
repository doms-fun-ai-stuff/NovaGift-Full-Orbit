import './setup';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import { randomBytes } from 'node:crypto';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import type { PrismaClient } from '@prisma/client';

// Deleting a draft that has a deposit reservation, on a real PostgreSQL through the real route: the
// reservation's foreign key (ON DELETE RESTRICT) still protects the event row from any raw delete,
// and the route removes only reservations that expired. Horizon is faked at the fetch level.
// Gate: RUN_DB_TESTS=true with DATABASE_URL on a disposable, migrated database (scripts/rehearsal/db-suites.mjs).
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';

vi.hoisted(() => {
  process.env.NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
  process.env.HORIZON_URL = 'http://127.0.0.1:9';
  return true;
});
vi.mock('../config/env.js', () => ({
  env: {
    APP_BASE_URL: 'http://localhost:5173',
    QR_BASE_URL: 'http://localhost:5173',
    HORIZON_URL: 'http://127.0.0.1:9',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    JWT_SECRET: 'draft-delete-db-test',
    USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    PAYOUT_SLIPPAGE_BPS: 100,
  },
}));
vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn().mockResolvedValue(undefined) }));
const who = vi.hoisted(() => ({ wallet: '' }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, _res: unknown, next: () => void) => {
    req.auth = { wallet: who.wallet };
    next();
  },
}));

const HORIZON = 'http://127.0.0.1:9';
const HOUR = 3_600_000;
const XLM = (n: number) => BigInt(n) * 10_000_000n;
const distribution = Keypair.random();
const unique = () => randomBytes(6).toString('hex');
let sequence = 100;

let prisma: PrismaClient;
let app: express.Express;

beforeAll(async () => {
  if (!RUN_DB_TESTS) return;
  // Throwaway keys for this run; the routes derive the distribution address from the secret.
  process.env.DISTRIBUTION_SECRET = distribution.secret();
  ({ prisma } = await import('../db/client.js'));
  const qrRoutes = (await import('../routes/qr.js')).default;
  app = express().use(express.json()).use('/api/qr', qrRoutes);
});
afterAll(async () => {
  if (RUN_DB_TESTS) await prisma.$disconnect();
});
afterEach(() => vi.unstubAllGlobals());

type State = 'PREPARED' | 'VERIFIED' | 'FAILED' | 'EXPIRED';

interface Draft {
  projectId: string;
  eventId: string;
  memo: string;
  owner: Keypair;
}

/** The owner's payment of 6 XLM to the distribution account under the draft's memo, as built and as Horizon records it. */
function payment({ memo, owner }: Draft) {
  const tx = new TransactionBuilder(new Account(owner.publicKey(), String(sequence++)), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '6' }))
    .addMemo(Memo.text(memo))
    .setTimeout(120)
    .build();
  const unsignedXdr = tx.toXDR();
  tx.sign(owner);
  const hash = tx.hash().toString('hex');
  return {
    hash,
    unsignedXdr,
    record: { hash, successful: true, ledger: 4242, envelope_xdr: tx.toXDR(), created_at: new Date().toISOString(), memo_type: 'text', memo, fee_charged: '100' },
  };
}

/** A draft of 2 x 3 XLM with its ledger row, nothing funded, owned by a wallet of its own that is now signed in. */
async function draft(): Promise<Draft> {
  const owner = Keypair.random(); // a wallet holds one unresolved reservation at a time, so each draft has its own
  who.wallet = owner.publicKey();
  const project = await prisma.project.create({
    data: { kind: 'QR_EVENT', name: 'Draft ' + unique(), assetCode: 'XLM', budget: '6', status: 'DRAFT', ownerWallet: owner.publicKey() },
  });
  const memo = 'NG-' + unique().toUpperCase().slice(0, 10);
  const event = await prisma.qrEvent.create({
    data: {
      projectId: project.id, startAt: new Date(Date.now() + HOUR), endAt: new Date(Date.now() + 2 * HOUR),
      eventType: 'POOL', poolSize: 2, amountAtomic: XLM(3), depositMemo: memo,
    },
  });
  return { projectId: project.id, eventId: event.id, memo, owner };
}

/** A reservation row of this draft, as prepare stores it. */
function reserve(d: Draft, state: State, built = payment(d)) {
  return prisma.eventDepositAttempt.create({
    data: {
      eventId: d.eventId, ownerWallet: d.owner.publicKey(), network: Networks.TESTNET, keyHash: randomBytes(32).toString('hex'),
      txHash: built.hash, unsignedXdr: built.unsignedXdr, sequence: 101n, amountAtomic: XLM(6), feeAtomic: 100n,
      validUntil: new Date(Date.now() + 120_000), state, resolvedAt: state === 'PREPARED' ? null : new Date(),
    },
  });
}

/**
 * Horizon knowing these transactions by hash and listing them on the distribution account; it answers
 * accounts as of a ledger that closed just now (before any reservation's time limit). Returns the paths asked.
 */
function horizon(landed: Array<ReturnType<typeof payment>['record']> = []) {
  const asked: string[] = [];
  const account = (id: string) => ({ id, account_id: id, sequence: '1', subentry_count: 0, balances: [{ asset_type: 'native', balance: '10000.0000000' }], data: {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
    const path = String(url).slice(HORIZON.length);
    asked.push(path);
    const found = landed.find((r) => path === '/transactions/' + r.hash);
    if (found) return Response.json(found);
    // Ledger 5000 closed just now: before any reservation's time limit.
    if (path === '/ledgers/5000') return Response.json({ sequence: 5000, closed_at: new Date().toISOString(), paging_token: '21474836480000' });
    if (path.startsWith('/accounts/' + distribution.publicKey() + '/transactions?')) return Response.json({ _embedded: { records: landed } });
    // Every account as of ledger 5000; an organizer's sequence number is still below any reservation's.
    if (/^\/accounts\/G[A-Z2-7]{55}$/.test(path)) return Response.json(account(path.split('/')[2]), { headers: { 'Latest-Ledger': '5000' } });
    return Response.json({ status: 404 }, { status: 404 });
  }));
  return asked;
}

const remove = (projectId: string) => request(app).delete('/api/qr/projects/' + projectId);
const rowsOf = async (d: { projectId: string; eventId: string }) => ({
  project: await prisma.project.count({ where: { id: d.projectId } }),
  event: await prisma.qrEvent.count({ where: { id: d.eventId } }),
  reservations: (await prisma.eventDepositAttempt.findMany({ where: { eventId: d.eventId }, orderBy: { createdAt: 'asc' } })).map((row) => row.state),
  cursor: await prisma.eventDepositCursor.count({ where: { eventId: d.eventId } }),
});

describe.skipIf(!RUN_DB_TESTS)('deleting a draft that has a deposit reservation, on a real database', () => {
  it('the foreign key still refuses a raw delete of an event with any reservation row', async () => {
    for (const state of ['PREPARED', 'VERIFIED', 'FAILED', 'EXPIRED'] as const) {
      const d = await draft();
      await reserve(d, state);
      await expect(prisma.qrEvent.delete({ where: { id: d.eventId } })).rejects.toMatchObject({ code: 'P2003' });
      expect(await prisma.$executeRaw`DELETE FROM "QrEvent" WHERE "id" = ${d.eventId}`.then(() => 'deleted', () => 'refused')).toBe('refused');
      expect((await rowsOf(d)).event).toBe(1);
      // Without its reservation rows the event can go, and the history cursor goes with it.
      await prisma.eventDepositCursor.create({ data: { eventId: d.eventId, ownerWallet: d.owner.publicKey(), cursor: '1' } });
      await prisma.eventDepositAttempt.deleteMany({ where: { eventId: d.eventId } });
      await prisma.qrEvent.delete({ where: { id: d.eventId } });
      expect(await rowsOf(d)).toMatchObject({ event: 0, reservations: [], cursor: 0 });
    }
  });

  it('a draft with an EXPIRED reservation is deleted, and its reservation rows and its history cursor are gone', async () => {
    const d = await draft();
    await reserve(d, 'EXPIRED');
    await reserve(d, 'EXPIRED');
    await prisma.eventDepositCursor.create({ data: { eventId: d.eventId, ownerWallet: d.owner.publicKey(), cursor: '21474836480000', backfillCursor: '4294967296' } });
    horizon();
    const result = await remove(d.projectId);
    expect([result.status, result.body]).toEqual([200, { deleted: true, projectId: d.projectId }]);
    expect(await rowsOf(d)).toEqual({ project: 0, event: 0, reservations: [], cursor: 0 });
  });

  it('with a PREPARED reservation it is refused with payment_in_progress and nothing is deleted', async () => {
    const d = await draft();
    const reservation = await reserve(d, 'PREPARED');
    const asked = horizon(); // the payment is not on the ledger and its time limit has not passed
    const result = await remove(d.projectId);
    expect([result.status, result.body.error, result.body.reason]).toEqual([409, 'project_not_deletable', 'payment_in_progress']);
    expect(result.body.message).toBe('This project cannot be deleted. A payment for it may still be on its way; try again in a few minutes.');
    expect(await rowsOf(d)).toEqual({ project: 1, event: 1, reservations: ['PREPARED'], cursor: 0 });
    expect(asked.slice(0, 3)).toEqual(['/transactions/' + reservation.txHash, '/accounts/' + d.owner.publicKey(), '/ledgers/5000']);
  });

  it('with a FAILED reservation it is refused with has_money_history and nothing is deleted', async () => {
    const d = await draft();
    await reserve(d, 'FAILED');
    await reserve(d, 'EXPIRED');
    horizon();
    const result = await remove(d.projectId);
    expect([result.status, result.body.error, result.body.reason]).toEqual([409, 'project_not_deletable', 'has_money_history']);
    expect(result.body.message).toBe('This project cannot be deleted. A payment for it reached the ledger.');
    expect(await rowsOf(d)).toEqual({ project: 1, event: 1, reservations: ['FAILED', 'EXPIRED'], cursor: 0 });
  });

  it('a PREPARED reservation whose payment has in fact landed is settled by the pre-check, and the delete is refused as funded', async () => {
    const d = await draft();
    const built = payment(d);
    await reserve(d, 'PREPARED', built);
    horizon([built.record]); // paid; the hash was never posted
    const result = await remove(d.projectId);
    expect([result.status, result.body.error, result.body.reason]).toEqual([409, 'project_not_deletable', 'funded']);
    expect(await rowsOf(d)).toEqual({ project: 1, event: 1, reservations: ['VERIFIED'], cursor: 0 });
    const event = await prisma.qrEvent.findUniqueOrThrow({ where: { id: d.eventId }, include: { deposits: true } });
    expect([event.fundedAtomic, event.deposits.map((row) => row.txHash)]).toEqual([XLM(6), [built.hash]]);
  });

  it('a draft with no reservation deletes as before', async () => {
    const d = await draft();
    const asked = horizon();
    const result = await remove(d.projectId);
    expect([result.status, result.body]).toEqual([200, { deleted: true, projectId: d.projectId }]);
    expect(await rowsOf(d)).toEqual({ project: 0, event: 0, reservations: [], cursor: 0 });
    expect(asked.filter((path) => path.startsWith('/transactions/') || path.startsWith('/ledgers')).length).toBe(0);
  });
});
