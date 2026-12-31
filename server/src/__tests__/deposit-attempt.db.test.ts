import './setup';
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { Keypair, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import type { PrismaClient } from '@prisma/client';
import type { HorizonReader } from '../lib/deposit-history.js';
import { NETWORK, T0, fakeHorizon, payment, type ReaderMethod } from './helpers/deposit-attempt-sim.js';

// The deposit reservation on a real PostgreSQL: the settlement trigger, the two partial unique indexes and
// the CHECK of migration 20261224110000_event_deposit_attempt, and prepare itself under real concurrency,
// through the real route and session check. Horizon is the substituted reader over a small simulated ledger.
// Gate: RUN_DB_TESTS=true with DATABASE_URL on a disposable, migrated database (scripts/rehearsal/db-suites.mjs).
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
// Several tests here open database clients of their own and run requests side by side: on a busy machine
// that takes longer than the default five seconds.
vi.setConfig({ testTimeout: 30_000 });

vi.hoisted(() => {
  process.env.NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
  process.env.HORIZON_URL = 'http://127.0.0.1:9';
  process.env.JWT_SECRET ??= 'fixture-only';
  return true;
});

const HOUR = 3_600_000;
const XLM = (n: number) => BigInt(n) * 10_000_000n;
const unique = () => randomBytes(6).toString('hex');
const hash = () => randomBytes(32).toString('hex');

const distribution = Keypair.random();

let prisma: PrismaClient;
let other: PrismaClient;
let newClient: () => PrismaClient;
let recordDeposit: typeof import('../lib/funding.js').recordDeposit;
let invalidateFloat: typeof import('../lib/funding.js').invalidateFloat;
let depositAttemptRouter: typeof import('../routes/deposit-attempts.js').depositAttemptRouter;
let mintSession: typeof import('../lib/jwt.js').mintSession;

beforeAll(async () => {
  if (!RUN_DB_TESTS) return;
  // A throwaway key for this run; the route derives the distribution address from the secret.
  process.env.DISTRIBUTION_SECRET = distribution.secret();
  const { PrismaClient } = await import('@prisma/client');
  newClient = () => new PrismaClient();
  prisma = newClient();
  other = newClient();
  ({ recordDeposit, invalidateFloat } = await import('../lib/funding.js'));
  ({ depositAttemptRouter } = await import('../routes/deposit-attempts.js'));
  ({ mintSession } = await import('../lib/jwt.js'));
});
afterAll(async () => {
  if (!RUN_DB_TESTS) return;
  await prisma.$disconnect();
  await other.$disconnect();
});
beforeEach(() => {
  if (!RUN_DB_TESTS) return;
  invalidateFloat();
  // The float on the funding summary is the one Horizon read outside the reader; it has no network here.
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in database tests'); }));
});
afterEach(() => vi.unstubAllGlobals());

/** A draft project with its ledger row: two 3 XLM gifts, nothing funded. */
async function project(ownerWallet = Keypair.random().publicKey()) {
  const row = await prisma.project.create({
    data: { kind: 'QR_EVENT', name: 'Reservation ' + unique(), assetCode: 'XLM', budget: '6', status: 'DRAFT', ownerWallet },
  });
  const event = await prisma.qrEvent.create({
    data: {
      projectId: row.id,
      startAt: new Date(Date.now() + HOUR),
      endAt: new Date(Date.now() + 2 * HOUR),
      eventType: 'POOL',
      poolSize: 2,
      amountAtomic: XLM(3),
      depositMemo: 'NG-' + unique().toUpperCase().slice(0, 10),
    },
  });
  return { projectId: row.id, eventId: event.id, ownerWallet, memo: event.depositMemo as string };
}

type State = 'PREPARED' | 'VERIFIED' | 'FAILED' | 'EXPIRED';

/** A reservation row as prepare stores it (the transaction text is irrelevant to the database rules). */
function reservation(eventId: string, ownerWallet: string, fields: { txHash?: string; state?: State; amountAtomic?: bigint; feeAtomic?: bigint; sequence?: bigint; resolvedAt?: Date; ledger?: number } = {}) {
  return {
    eventId,
    ownerWallet,
    network: 'Test SDF Network ; September 2015',
    keyHash: hash(),
    txHash: fields.txHash ?? hash(),
    unsignedXdr: 'AAAA' + unique(),
    sequence: fields.sequence ?? 101n,
    amountAtomic: fields.amountAtomic ?? XLM(6),
    feeAtomic: fields.feeAtomic ?? 100n,
    validUntil: new Date(Date.now() + 120_000),
    state: fields.state ?? 'PREPARED',
    resolvedAt: fields.resolvedAt ?? null,
    ledger: fields.ledger ?? null,
  };
}

const deposit = (txHash: string, source: string, ledger = 4242) => ({ txHash, source, amountAtomic: XLM(6), ledger });
const attemptOf = (id: string) => prisma.eventDepositAttempt.findUniqueOrThrow({ where: { id } });

describe.skipIf(!RUN_DB_TESTS)('the settlement trigger of the deposit reservation, on a real database', () => {
  it('inserting the deposit settles the reservation', async () => {
    const p = await project();
    const attempt = await prisma.eventDepositAttempt.create({ data: reservation(p.eventId, p.ownerWallet) });
    const before = Date.now();
    await prisma.$transaction(async (tx) => {
      await tx.eventDeposit.create({ data: { eventId: p.eventId, ...deposit(attempt.txHash, p.ownerWallet, 7001) } });
      // Settled inside the recording transaction: its own connection already sees VERIFIED...
      expect((await tx.eventDepositAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).state).toBe('VERIFIED');
      // ...and nobody else does until it commits.
      expect((await other.eventDepositAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).state).toBe('PREPARED');
    });
    const settled = await attemptOf(attempt.id);
    expect([settled.state, settled.ledger]).toEqual(['VERIFIED', 7001]);
    // resolvedAt is the moment of the insert, in UTC like every timestamp the application writes.
    expect(Math.abs((settled.resolvedAt as Date).getTime() - before)).toBeLessThan(60_000);
  });

  it('inserting the deposit through recordDeposit (the path every route uses) settles the reservation and funds the event once', async () => {
    const p = await project();
    const attempt = await prisma.eventDepositAttempt.create({ data: reservation(p.eventId, p.ownerWallet) });
    const first = await recordDeposit(prisma, p.eventId, deposit(attempt.txHash, p.ownerWallet));
    const again = await recordDeposit(prisma, p.eventId, deposit(attempt.txHash, p.ownerWallet));
    expect([first.alreadyRecorded, again.alreadyRecorded]).toEqual([false, true]);
    expect((await attemptOf(attempt.id)).state).toBe('VERIFIED');
    expect((await prisma.qrEvent.findUniqueOrThrow({ where: { id: p.eventId } })).fundedAtomic).toBe(XLM(6));
  });

  it('a rolled-back insert leaves it PREPARED', async () => {
    const p = await project();
    const attempt = await prisma.eventDepositAttempt.create({ data: reservation(p.eventId, p.ownerWallet) });
    await expect(prisma.$transaction(async (tx) => {
      await tx.eventDeposit.create({ data: { eventId: p.eventId, ...deposit(attempt.txHash, p.ownerWallet) } });
      expect((await tx.eventDepositAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).state).toBe('VERIFIED');
      throw new Error('roll back');
    })).rejects.toThrow('roll back');
    const after = await attemptOf(attempt.id);
    expect([after.state, after.resolvedAt, after.ledger]).toEqual(['PREPARED', null, null]);
    expect(await prisma.eventDeposit.count({ where: { txHash: attempt.txHash } })).toBe(0);
  });

  it('a deposit with no reservation is recorded exactly as today', async () => {
    const p = await project();
    const txHash = hash();
    const { deposit: row, alreadyRecorded } = await recordDeposit(prisma, p.eventId, deposit(txHash, p.ownerWallet, 9001));
    expect(alreadyRecorded).toBe(false);
    expect([row.eventId, row.txHash, row.source, row.amountAtomic, row.ledger]).toEqual([p.eventId, txHash, p.ownerWallet, XLM(6), 9001]);
    expect((await prisma.qrEvent.findUniqueOrThrow({ where: { id: p.eventId } })).fundedAtomic).toBe(XLM(6));
    expect(await prisma.eventDepositAttempt.count({ where: { eventId: p.eventId } })).toBe(0);
    expect((await recordDeposit(prisma, p.eventId, deposit(txHash, p.ownerWallet, 9001))).alreadyRecorded).toBe(true);
  });

  it("a deposit recorded for another project leaves this project's reservation alone", async () => {
    const mine = await project();
    const theirs = await project();
    const attempt = await prisma.eventDepositAttempt.create({ data: reservation(mine.eventId, mine.ownerWallet) });
    // Another project's own deposit.
    await recordDeposit(prisma, theirs.eventId, deposit(hash(), theirs.ownerWallet));
    expect((await attemptOf(attempt.id)).state).toBe('PREPARED');
    // Even a deposit row carrying this reservation's very hash, when it belongs to another project.
    await prisma.eventDeposit.create({ data: { eventId: theirs.eventId, ...deposit(attempt.txHash, theirs.ownerWallet) } });
    const after = await attemptOf(attempt.id);
    expect([after.state, after.resolvedAt, after.ledger]).toEqual(['PREPARED', null, null]);
  });

  it('a reserved payment that is recorded after its reservation was marked EXPIRED ends VERIFIED: no EXPIRED row survives beside its deposit', async () => {
    const p = await project();
    const calledOver = await prisma.eventDepositAttempt.create({
      data: reservation(p.eventId, p.ownerWallet, { state: 'EXPIRED', resolvedAt: new Date('2026-01-02T03:04:05.000Z') }),
    });
    const before = Date.now();
    // Its payment is seen after all (by its hash, the scan or the history): recorded like any deposit.
    await recordDeposit(prisma, p.eventId, deposit(calledOver.txHash, p.ownerWallet, 8080));
    const after = await attemptOf(calledOver.id);
    expect([after.state, after.ledger]).toEqual(['VERIFIED', 8080]);
    expect(Math.abs((after.resolvedAt as Date).getTime() - before)).toBeLessThan(60_000);
    // Nowhere in the table does an EXPIRED reservation stand beside a deposit with its hash.
    const beside = await prisma.$queryRaw<{ id: string }[]>`
      SELECT a."id" FROM "EventDepositAttempt" a JOIN "EventDeposit" d ON d."txHash" = a."txHash" AND d."eventId" = a."eventId"
      WHERE a."state" = 'EXPIRED'`;
    expect(beside).toEqual([]);
    expect((await prisma.qrEvent.findUniqueOrThrow({ where: { id: p.eventId } })).fundedAtomic).toBe(XLM(6));
  });

  it('a reservation that is already VERIFIED or FAILED stays as it is', async () => {
    const resolvedAt = new Date('2026-01-02T03:04:05.000Z');
    for (const state of ['VERIFIED', 'FAILED'] as const) {
      const p = await project();
      const attempt = await prisma.eventDepositAttempt.create({
        data: reservation(p.eventId, p.ownerWallet, { state, resolvedAt, ledger: 11 }),
      });
      await recordDeposit(prisma, p.eventId, deposit(attempt.txHash, p.ownerWallet, 7777));
      const after = await attemptOf(attempt.id);
      expect([after.state, after.resolvedAt?.toISOString(), after.ledger]).toEqual([state, resolvedAt.toISOString(), 11]);
      expect(await prisma.eventDeposit.count({ where: { txHash: attempt.txHash } })).toBe(1);
    }
  });

  it('the trigger cannot make the deposit insert fail: with the reservation row locked elsewhere, the deposit is still recorded', async () => {
    const p = await project();
    const attempt = await prisma.eventDepositAttempt.create({ data: reservation(p.eventId, p.ownerWallet) });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const holder = other.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "EventDepositAttempt" WHERE "id" = ${attempt.id} FOR UPDATE`;
      locked();
      await held;
    }, { timeout: 15_000 });
    await isLocked;
    try {
      await prisma.$transaction(async (tx) => {
        // The settling update cannot get the row and gives up; that must not undo the deposit.
        await tx.$executeRaw`SET LOCAL lock_timeout = '300ms'`;
        await tx.eventDeposit.create({ data: { eventId: p.eventId, ...deposit(attempt.txHash, p.ownerWallet) } });
      });
    } finally {
      release();
      await holder;
    }
    expect(await prisma.eventDeposit.count({ where: { txHash: attempt.txHash, eventId: p.eventId } })).toBe(1);
    expect((await attemptOf(attempt.id)).state).toBe('PREPARED');
  });
});

describe.skipIf(!RUN_DB_TESTS)('the reservation rules the database enforces', () => {
  const refused = async (work: Promise<unknown>) => work.then(() => null, (error: { code?: string }) => error.code ?? 'error');

  it('allows one PREPARED reservation per project and one per wallet, and another once the first is settled', async () => {
    const owner = Keypair.random().publicKey();
    const first = await project(owner);
    const second = await project(owner);
    const stranger = await project();
    const attempt = await prisma.eventDepositAttempt.create({ data: reservation(first.eventId, owner) });
    // Same project (even from another wallet), and same wallet on another project: both refused.
    expect(await refused(prisma.eventDepositAttempt.create({ data: reservation(first.eventId, stranger.ownerWallet) }))).toBe('P2002');
    expect(await refused(prisma.eventDepositAttempt.create({ data: reservation(second.eventId, owner) }))).toBe('P2002');
    // Another wallet's own project is untouched.
    expect(await refused(prisma.eventDepositAttempt.create({ data: reservation(stranger.eventId, stranger.ownerWallet) }))).toBe(null);
    for (const state of ['EXPIRED', 'FAILED', 'VERIFIED'] as const) {
      await prisma.eventDepositAttempt.updateMany({ where: { eventId: first.eventId, state: 'PREPARED' }, data: { state } });
      const next = await prisma.eventDepositAttempt.create({ data: reservation(first.eventId, owner) });
      expect(next.state).toBe('PREPARED');
    }
    expect(await prisma.eventDepositAttempt.count({ where: { eventId: first.eventId } })).toBe(4);
    expect((await attemptOf(attempt.id)).state).toBe('EXPIRED');
  });

  it('refuses a reservation without a positive amount, fee and sequence, and a second one with the same hash', async () => {
    const p = await project();
    for (const bad of [{ amountAtomic: 0n }, { feeAtomic: 0n }, { sequence: 0n }, { amountAtomic: -1n }]) {
      expect(await refused(prisma.eventDepositAttempt.create({ data: reservation(p.eventId, p.ownerWallet, bad) }))).not.toBe(null);
    }
    expect(await prisma.eventDepositAttempt.count({ where: { eventId: p.eventId } })).toBe(0);
    const txHash = hash();
    await prisma.eventDepositAttempt.create({ data: reservation(p.eventId, p.ownerWallet, { txHash, state: 'EXPIRED' }) });
    expect(await refused(prisma.eventDepositAttempt.create({ data: reservation(p.eventId, p.ownerWallet, { txHash }) }))).toBe('P2002');
  });
});

// ---------------------------------------------------------------------------
// prepare, through the route, on PostgreSQL
// ---------------------------------------------------------------------------

type Ledger = ReturnType<typeof fakeHorizon>;

/** One API process: its own database client behind the real route, reading the shared simulated ledger. */
function api(db: PrismaClient, horizon: HorizonReader, clock = () => T0, heldLookupIntervalMs?: number) {
  // The look's pace is switched off; the pace of the lookup of a reservation in the way is production's unless told.
  const app = express().use(express.json()).use('/api/qr', depositAttemptRouter({ db, horizon, clock, lookIntervalMs: 0, heldLookupIntervalMs }));
  return (wallet: string, projectId: string, key: string, expectedDueAtomic = XLM(6)) =>
    request(app)
      .post('/api/qr/projects/' + projectId + '/deposits/prepare')
      .set('Authorization', 'Bearer ' + mintSession(wallet))
      .set('Idempotency-Key', key)
      .send({ expectedDueAtomic: expectedDueAtomic.toString() });
}

/** The same process answering "Check again" (reconcile): no key unless the window has one. */
function apiCheck(db: PrismaClient, horizon: HorizonReader, clock = () => T0) {
  const app = express().use(express.json()).use('/api/qr', depositAttemptRouter({ db, horizon, clock, lookIntervalMs: 0 }));
  return (wallet: string, projectId: string, key?: string) => {
    const call = request(app).post('/api/qr/projects/' + projectId + '/deposits/reconcile').set('Authorization', 'Bearer ' + mintSession(wallet));
    return (key ? call.set('Idempotency-Key', key) : call).send({});
  };
}

/** SELECT ... FOR UPDATE NOWAIT fails at once when the row is locked: it never waits. */
const lockAndRelease = (eventId: string) =>
  other.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "QrEvent" WHERE "id" = ${eventId} FOR UPDATE NOWAIT`;
    expect(rows.map((row) => row.id)).toEqual([eventId]);
  });

/**
 * One request whose every answer from this Horizon read is held back; while each is held, the
 * event row is locked and released on the other connection. Returns the request's answer.
 */
async function heldAt(ledger: Ledger, method: ReaderMethod, send: () => request.Test, eventId: string) {
  const held: Array<() => void> = [];
  let wake: (() => void) | null = null;
  ledger.before.set(method, () => new Promise<void>((answer) => {
    held.push(answer);
    wake?.();
  }));
  let finished = false;
  const pending = send().then((response) => {
    finished = true;
    wake?.();
    return response;
  });
  let delays = 0;
  try {
    while (!finished) {
      const answer = held.shift();
      if (!answer) {
        await new Promise<void>((resolve) => (wake = resolve));
        continue;
      }
      delays += 1;
      try {
        await lockAndRelease(eventId);
        await lockAndRelease(eventId);
      } finally {
        answer();
      }
    }
  } finally {
    ledger.before.delete(method);
    held.forEach((answer) => answer());
  }
  expect([method, delays > 0]).toEqual([method, true]); // the request really did wait at this read
  return pending;
}

/** An owner with 100 XLM on the simulated ledger. */
function wallet(ledger: Ledger) {
  const keys = Keypair.random();
  ledger.fund(keys.publicKey(), '100.0000000');
  return keys;
}

/**
 * Holds every request at one Horizon read until that many of them wait there, then lets them all
 * go at once: each has passed its own "is anything unresolved" check, so only the database decides.
 */
function meetAt(ledger: Ledger, method: ReaderMethod, parties: number) {
  let waiting = 0;
  let open!: () => void;
  const all = new Promise<void>((resolve) => (open = resolve));
  ledger.before.set(method, async () => {
    waiting += 1;
    if (waiting >= parties) open();
    await all;
  });
}

const pendingOf = (where: { eventId?: string; ownerWallet?: string }) =>
  prisma.eventDepositAttempt.findMany({ where: { ...where, state: 'PREPARED' } });

describe.skipIf(!RUN_DB_TESTS)('prepare on a real database', () => {
  it('two prepare requests at once for one project, with different keys: exactly one 200 with a transaction, the other funding_in_progress without one', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    // Two windows whose transactions differ (their time limits are a second apart), so nothing but the
    // one-per-project rule stands between them.
    const windowA = api(prisma, ledger.reader, () => T0);
    const windowB = api(prisma, ledger.reader, () => T0 + 1_000);
    meetAt(ledger, 'feeStats', 2); // the last read before building: each has read its account and finished its look
    const answers = await Promise.all([windowA(owner.publicKey(), p.projectId, 'window-A-key'), windowB(owner.publicKey(), p.projectId, 'window-B-key')]);
    expect(ledger.asked('account')).toBe(2); // both got as far as building
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    const won = answers.find((a) => a.status === 200)!;
    const lost = answers.find((a) => a.status === 409)!;
    expect(typeof won.body.xdr).toBe('string');
    expect(lost.body.error).toBe('funding_in_progress');
    expect(Object.keys(lost.body)).not.toContain('xdr');
    expect(lost.text).not.toContain(won.body.xdr);
    expect(lost.body.attempt).toEqual({ kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: won.body.attempt.validUntil });
    const rows = await prisma.eventDepositAttempt.findMany({ where: { eventId: p.eventId } });
    expect(rows.map((row) => [row.state, row.txHash, row.unsignedXdr])).toEqual([['PREPARED', won.body.attempt.txHash, won.body.xdr]]);
  });

  it('the same with two different database clients (two API processes), also when both build the very same transaction', async () => {
    for (const apart of [1_000, 0]) { // different time limits, then identical transactions
      const ledger = fakeHorizon();
      const owner = wallet(ledger);
      const p = await project(owner.publicKey());
      const first = newClient();
      const second = newClient();
      try {
        const processA = api(first, ledger.reader, () => T0);
        const processB = api(second, ledger.reader, () => T0 + apart);
        meetAt(ledger, 'feeStats', 2); // the last read before building: each has read its account and finished its look
        const answers = await Promise.all([processA(owner.publicKey(), p.projectId, 'window-A-key'), processB(owner.publicKey(), p.projectId, 'window-B-key')]);
        expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
        const won = answers.find((a) => a.status === 200)!;
        const lost = answers.find((a) => a.status === 409)!;
        expect(lost.body.error).toBe('funding_in_progress');
        expect(Object.keys(lost.body)).not.toContain('xdr');
        expect(lost.text).not.toContain(won.body.xdr);
        const rows = await pendingOf({ eventId: p.eventId });
        expect(rows.map((row) => row.unsignedXdr)).toEqual([won.body.xdr]);
      } finally {
        await first.$disconnect();
        await second.$disconnect();
      }
    }
  });

  it('two prepare requests at once from one wallet for two projects: exactly one transaction', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const one = await project(owner.publicKey());
    const two = await project(owner.publicKey());
    const first = newClient();
    try {
      const processA = api(first, ledger.reader);
      const processB = api(prisma, ledger.reader);
      meetAt(ledger, 'feeStats', 2); // the last read before building: each has read its account and finished its look
      const answers = await Promise.all([processA(owner.publicKey(), one.projectId, 'window-A-key'), processB(owner.publicKey(), two.projectId, 'window-B-key')]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
      const won = answers.find((a) => a.status === 200)!;
      const lost = answers.find((a) => a.status === 409)!;
      const winner = won === answers[0] ? one : two;
      expect([lost.body.error, lost.body.otherProjectId]).toEqual(['funding_in_progress', winner.projectId]);
      expect(Object.keys(lost.body)).not.toContain('xdr');
      const rows = await pendingOf({ ownerWallet: owner.publicKey() });
      expect(rows.map((row) => [row.eventId, row.unsignedXdr])).toEqual([[winner.eventId, won.body.xdr]]);
    } finally {
      await first.$disconnect();
    }
  });

  it('while a prepare request is waiting for a delayed Horizon answer, another connection can take and release the event row lock without waiting', async () => {
    const ledger = fakeHorizon();
    const ask = api(prisma, ledger.reader);
    // The first look, the account and the fee: a project nothing has been prepared for.
    for (const method of ['newestLedger', 'accountTransactions', 'root', 'account', 'feeStats'] as const) {
      const owner = wallet(ledger);
      const p = await project(owner.publicKey());
      const answer = await heldAt(ledger, method, () => ask(owner.publicKey(), p.projectId, 'window-A-key'), p.eventId);
      expect([method, answer.status]).toEqual([method, 200]);
    }
    // The preparing window asks again: its one read, the lookup of its own hash.
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const first = await ask(owner.publicKey(), p.projectId, 'window-A-key');
    expect(first.status).toBe(200);
    const again = await heldAt(ledger, 'transaction', () => ask(owner.publicKey(), p.projectId, 'window-A-key'), p.eventId);
    expect([again.status, again.body.xdr]).toEqual([200, first.body.xdr]);
    // A later device, past the time limit by the server's clock: settling the earlier attempt, then the later look.
    const later = api(prisma, ledger.reader, () => T0 + 130_000);
    for (const method of ['transaction', 'accountWithLedger', 'ledger', 'accountTransactions', 'root'] as const) {
      const answer = await heldAt(ledger, method, () => later(owner.publicKey(), p.projectId, 'window-B-key'), p.eventId);
      expect([method, answer.status, answer.body.error]).toEqual([method, 409, 'funding_in_progress']);
    }
  }, 30_000);

  it('a deposit recorded while the request reads the fee, after it had read the amount due, is seen under the event row lock: nothing is reserved', async () => {
    for (const [paid, error, shortfall] of [[XLM(6), 'nothing_due', '0'], [XLM(2), 'funding_changed', '40000000']] as const) {
      const ledger = fakeHorizon();
      const owner = wallet(ledger);
      const p = await project(owner.publicKey());
      // Another API process records a deposit for the project at the last Horizon read before the lock. By
      // then this request has read the amount due (step 4) and found the 6 XLM it expects.
      ledger.before.set('feeStats', async () => {
        ledger.before.delete('feeStats');
        expect((await prisma.qrEvent.findUniqueOrThrow({ where: { id: p.eventId } })).fundedAtomic).toBe(0n);
        await recordDeposit(other, p.eventId, { txHash: hash(), source: owner.publicKey(), amountAtomic: paid, ledger: 4100 });
      });
      const answer = await api(prisma, ledger.reader)(owner.publicKey(), p.projectId, 'window-A-key');
      expect([answer.status, answer.body.error, answer.body.funding.shortfallAtomic]).toEqual([409, error, shortfall]);
      expect(Object.keys(answer.body)).not.toContain('xdr');
      expect(ledger.asked('feeStats')).toBe(1); // it had passed step 4: the refusal is the lock's own check
      expect(await prisma.eventDepositAttempt.count({ where: { eventId: p.eventId } })).toBe(0);
    }
  });

  it('after a simulated restart (new client) the reservation is still there and a second key is still refused', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const before = newClient();
    let prepared: request.Response;
    try {
      prepared = await api(before, ledger.reader)(owner.publicKey(), p.projectId, 'window-A-key');
      expect(prepared.status).toBe(200);
    } finally {
      await before.$disconnect(); // the process is gone, and everything it held in memory with it
    }
    const after = newClient();
    try {
      const restarted = api(after, ledger.reader); // the network was not restarted, only the server
      const second = await restarted(owner.publicKey(), p.projectId, 'window-B-key');
      expect([second.status, second.body.error]).toEqual([409, 'funding_in_progress']);
      expect(Object.keys(second.body)).not.toContain('xdr');
      expect(second.body.attempt).toEqual({ kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: prepared.body.attempt.validUntil });
      // The window that prepared it still gets its own transaction back, byte for byte, from the database.
      const same = await restarted(owner.publicKey(), p.projectId, 'window-A-key');
      expect([same.status, same.body.xdr, same.body.attempt.id]).toEqual([200, prepared.body.xdr, prepared.body.attempt.id]);
      const rows = await after.eventDepositAttempt.findMany({ where: { eventId: p.eventId } });
      expect(rows.map((row) => [row.state, row.unsignedXdr])).toEqual([['PREPARED', prepared.body.xdr]]);
      // What the browser checks before it asks the wallet holds for the answer rebuilt from the stored row
      // too: the fee, minTime 0, maxTime equal to validUntil to the millisecond, and the network.
      const tx = TransactionBuilder.fromXDR(same.body.xdr, same.body.networkPassphrase) as Transaction;
      expect([tx.fee, tx.timeBounds?.minTime]).toEqual([same.body.deposit.networkFeeAtomic, '0']);
      expect(Number(tx.timeBounds?.maxTime) * 1000).toBe(Date.parse(same.body.attempt.validUntil));
      expect(same.body.attempt.validUntil).toBe(prepared.body.attempt.validUntil);
      expect([same.body.networkPassphrase, same.body.funding.deposit.networkPassphrase]).toEqual([NETWORK, NETWORK]);
      expect(tx.hash().toString('hex')).toBe(same.body.attempt.txHash);
      // After the reload "Check again" tells the preparing window the hash of the payment it holds, and
      // another window nothing of it.
      const check = apiCheck(after, ledger.reader);
      const own = await check(owner.publicKey(), p.projectId, 'window-A-key');
      expect([own.status, own.body.attempt.mine, own.body.attempt.txHash, own.body.serverTime])
        .toEqual([200, true, prepared.body.attempt.txHash, new Date(T0).toISOString()]);
      const others = await check(owner.publicKey(), p.projectId, 'window-B-key');
      expect([others.status, others.body.attempt.mine, Object.keys(others.body.attempt).includes('txHash'), others.text.includes(prepared.body.attempt.txHash)])
        .toEqual([200, false, false, false]);
    } finally {
      await after.$disconnect();
    }
  });

  it('a paid attempt is recorded and settled together, once, and the project then needs nothing more', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const ask = api(prisma, ledger.reader);
    const prepared = await ask(owner.publicKey(), p.projectId, 'window-A-key');
    expect(prepared.status).toBe(200);
    const tx = TransactionBuilder.fromXDR(prepared.body.xdr, NETWORK) as Transaction;
    tx.sign(owner);
    const landed = ledger.land(tx); // paid; the window never reports the hash

    // Two other windows ask at the same moment, after the time limit by the server's clock (inside it the
    // database would answer "in progress" without asking the ledger).
    const later = api(prisma, ledger.reader, () => T0 + 130_000);
    const answers = await Promise.all([later(owner.publicKey(), p.projectId, 'window-B-key'), later(owner.publicKey(), p.projectId, 'window-C-key')]);
    for (const answer of answers) {
      expect([answer.status, answer.body.error]).toEqual([409, 'nothing_due']);
      expect(Object.keys(answer.body)).not.toContain('xdr');
    }
    expect(answers.map((a) => a.body.recorded).sort()).toEqual([0, 1]); // recorded by exactly one of them
    const event = await prisma.qrEvent.findUniqueOrThrow({ where: { id: p.eventId }, include: { deposits: true, depositAttempts: true } });
    expect(event.fundedAtomic).toBe(XLM(6));
    expect(event.deposits.map((d) => [d.txHash, d.amountAtomic, d.ledger])).toEqual([[prepared.body.attempt.txHash, XLM(6), landed.ledger]]);
    expect(event.depositAttempts.map((a) => [a.state, a.ledger])).toEqual([['VERIFIED', landed.ledger]]);
    expect((await prisma.eventDepositCursor.findUniqueOrThrow({ where: { eventId: p.eventId } })).cursor).toBe(landed.token.toString());
  });
});

describe.skipIf(!RUN_DB_TESTS)("another window's reservation inside its time limit, on a real database", () => {
  it("a payment that has already landed is found by a second window's first prepare inside the limit; two such windows at once record it exactly once", async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const prepared = await api(prisma, ledger.reader)(owner.publicKey(), p.projectId, 'window-A-key');
    expect(prepared.status).toBe(200);
    const tx = TransactionBuilder.fromXDR(prepared.body.xdr, NETWORK) as Transaction;
    tx.sign(owner);
    const landed = ledger.land(tx); // paid; the tab closed before it reported the hash
    ledger.forget();

    // Three seconds later, two other windows on two API processes (which share no pace) ask at the same moment.
    const first = newClient();
    const second = newClient();
    try {
      meetAt(ledger, 'transaction', 2); // both hold the answer to their lookup before either settles
      const answers = await Promise.all([
        api(first, ledger.reader, () => T0 + 3_000, 0)(owner.publicKey(), p.projectId, 'window-B-key'),
        api(second, ledger.reader, () => T0 + 3_000, 0)(owner.publicKey(), p.projectId, 'window-C-key'),
      ]);
      for (const answer of answers) {
        expect([answer.status, answer.body.error]).toEqual([409, 'nothing_due']);
        expect(Object.keys(answer.body)).not.toContain('xdr');
        expect(answer.text).not.toContain(prepared.body.xdr);
      }
      expect(answers.map((a) => a.body.recorded).sort()).toEqual([0, 1]); // recorded by exactly one of them
      expect(ledger.asked('accountTransactions')).toBe(0); // by the lookup alone: no look was made
    } finally {
      ledger.before.delete('transaction');
      await first.$disconnect();
      await second.$disconnect();
    }
    const funded = async () => {
      const event = await prisma.qrEvent.findUniqueOrThrow({ where: { id: p.eventId }, include: { deposits: true, depositAttempts: true } });
      return [event.fundedAtomic, event.deposits.map((d) => [d.txHash, d.amountAtomic, d.ledger]), event.depositAttempts.map((a) => [a.state, a.ledger])];
    };
    const once = [XLM(6), [[prepared.body.attempt.txHash, XLM(6), landed.ledger]], [['VERIFIED', landed.ledger]]];
    expect(await funded()).toEqual(once);
    // The first window asking again afterwards records nothing a second time.
    const again = await api(prisma, ledger.reader, () => T0 + 4_000)(owner.publicKey(), p.projectId, 'window-A-key');
    expect([again.status, again.body.error, again.body.recorded]).toEqual([409, 'nothing_due', 0]);
    expect(await funded()).toEqual(once);
  });

  it("while the lookup of the reservation's hash is awaited the event row lock stays free; not found leaves the row as it is, and a failed payment is marked FAILED before an ordinary prepare", async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const prepared = await api(prisma, ledger.reader)(owner.publicKey(), p.projectId, 'window-A-key');
    expect(prepared.status).toBe(200);
    const before = await prisma.eventDepositAttempt.findMany({ where: { eventId: p.eventId } });
    // Not found: the second window is told "in progress" after the one read; nothing is settled.
    const second = api(prisma, ledger.reader, () => T0 + 3_000, 0);
    const refused = await heldAt(ledger, 'transaction', () => second(owner.publicKey(), p.projectId, 'window-B-key'), p.eventId);
    expect([refused.status, refused.body.error]).toEqual([409, 'funding_in_progress']);
    expect(Object.keys(refused.body)).not.toContain('xdr');
    expect(await prisma.eventDepositAttempt.findMany({ where: { eventId: p.eventId } })).toEqual(before);
    expect([before[0].state, before[0].resolvedAt]).toEqual(['PREPARED', null]);

    // The payment is applied and fails: the next lookup marks it FAILED, and the request goes on to its own payment.
    const tx = TransactionBuilder.fromXDR(prepared.body.xdr, NETWORK) as Transaction;
    tx.sign(owner);
    const landed = ledger.land(tx, { successful: false });
    const next = await heldAt(ledger, 'transaction', () => second(owner.publicKey(), p.projectId, 'window-B-key'), p.eventId);
    expect(next.status).toBe(200);
    expect(next.body.xdr).not.toBe(prepared.body.xdr);
    const rows = await prisma.eventDepositAttempt.findMany({ where: { eventId: p.eventId }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((row) => [row.state, row.ledger, row.feeChargedAtomic, row.txHash])).toEqual([
      ['FAILED', landed.ledger, 100n, prepared.body.attempt.txHash],
      ['PREPARED', null, null, next.body.attempt.txHash],
    ]);
    expect(await prisma.eventDeposit.count({ where: { eventId: p.eventId } })).toBe(0);
  }, 30_000);
});

describe.skipIf(!RUN_DB_TESTS)('a sequence number another project of the wallet has used meanwhile, on a real database with two API processes', () => {
  /** This client, with something done by another process right before it inserts its next reservation, inside its open transaction. */
  function beforeTheInsert(db: PrismaClient, run: () => Promise<void>): PrismaClient {
    let done = false;
    const bound = (target: object, name: string | symbol) => {
      const value = Reflect.get(target, name) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    };
    const attempts = (table: object) => new Proxy(table, {
      get: (target, name) => name !== 'create' ? bound(target, name) : async (args: unknown) => {
        if (!done) {
          done = true;
          await run();
        }
        return (Reflect.get(target, 'create') as (args: unknown) => Promise<unknown>).call(target, args);
      },
    });
    return new Proxy(db, {
      get: (target, name) => name !== '$transaction' ? bound(target, name) : (work: (tx: unknown) => Promise<unknown>, options?: object) =>
        target.$transaction((tx) => work(new Proxy(tx, { get: (inner, key) => (key === 'eventDepositAttempt' ? attempts(inner.eventDepositAttempt) : bound(inner, key)) })), { timeout: 20_000, ...options }),
    });
  }

  it.each([['while this request reads the fee', 'fee'], ['between the checks of its reserving transaction and its insert', 'insert']])('the other project is reserved, paid and settled %s: this one is built on the next number', async (_when, at) => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const slow = await project(owner.publicKey());
    const quick = await project(owner.publicKey());
    let used = 0n;
    const meanwhile = async () => {
      const answer = await api(other, ledger.reader)(owner.publicKey(), quick.projectId, 'window-B-key');
      expect(answer.status).toBe(200);
      const tx = TransactionBuilder.fromXDR(answer.body.xdr, NETWORK) as Transaction;
      tx.sign(owner);
      ledger.land(tx);
      used = BigInt(tx.sequence);
      expect((await apiCheck(other, ledger.reader)(owner.publicKey(), quick.projectId)).body).toMatchObject({ recorded: 1, attempt: null });
    };
    if (at === 'fee') ledger.before.set('feeStats', async () => { ledger.before.delete('feeStats'); await meanwhile(); });
    const client = at === 'fee' ? prisma : beforeTheInsert(prisma, meanwhile);
    const answer = await api(client, ledger.reader)(owner.publicKey(), slow.projectId, 'window-A-key');
    expect(used).toBeGreaterThan(0n);
    expect(answer.status).toBe(200);
    expect(BigInt((TransactionBuilder.fromXDR(answer.body.xdr, NETWORK) as Transaction).sequence)).toBe(used + 1n);
    const rows = await prisma.eventDepositAttempt.findMany({ where: { ownerWallet: owner.publicKey() }, orderBy: { sequence: 'asc' } });
    expect(rows.map((row) => [row.eventId, row.state, row.sequence])).toEqual([[quick.eventId, 'VERIFIED', used], [slow.eventId, 'PREPARED', used + 1n]]);
  });

  it('after this request\'s look a payment by hand takes the number of an abandoned reservation, and the other process sees that and ends it: this one is built on the next number', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const slow = await project(owner.publicKey());
    const left = await project(owner.publicKey());
    const byHand = (memo: string, sequence: bigint) =>
      ledger.land(payment({ from: owner.publicKey(), to: distribution.publicKey(), memo, sequence: sequence.toString(), signer: owner }));
    const start = BigInt(ledger.chain.accounts.get(owner.publicKey())!.sequence as string);
    byHand('lunch', start + 1n);
    // Its history has been read before, so its next look ends with the root answer, after the history.
    expect((await apiCheck(prisma, ledger.reader)(owner.publicKey(), slow.projectId)).status).toBe(200);
    expect((await api(prisma, ledger.reader)(owner.publicKey(), left.projectId, 'window-B-key')).status).toBe(200);
    const late = () => T0 + 127_000;
    ledger.before.set('root', async () => {
      ledger.before.delete('root');
      byHand(left.memo, start + 2n);
      expect((await apiCheck(other, ledger.reader, late)(owner.publicKey(), left.projectId)).body).toMatchObject({ recorded: 1, attempt: null });
    });
    const answer = await api(prisma, ledger.reader, late)(owner.publicKey(), slow.projectId, 'window-A-key');
    expect(answer.status).toBe(200);
    const rows = await prisma.eventDepositAttempt.findMany({ where: { ownerWallet: owner.publicKey() }, orderBy: { sequence: 'asc' } });
    expect(rows.map((row) => [row.eventId, row.state, row.sequence])).toEqual([[left.eventId, 'EXPIRED', start + 2n], [slow.eventId, 'PREPARED', start + 3n]]);
  });
});

describe.skipIf(!RUN_DB_TESTS)('the walk to a slot that lies deep in a busy wallet\'s history, on a real database', () => {
  it('keeps its place with the reservation: a second API process goes on where the first one stopped, and proves it over', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    expect((await api(prisma, ledger.reader)(owner.publicKey(), p.projectId, 'window-A-key')).status).toBe(200);
    const reserved = await prisma.eventDepositAttempt.findFirstOrThrow({ where: { eventId: p.eventId } });
    const friend = Keypair.random().publicKey();
    for (let i = 0n; i <= 1_001n; i++) { // the first one takes the reserved sequence number
      ledger.land(payment({ from: owner.publicKey(), to: friend, stroops: 1n, sequence: (reserved.sequence + i).toString() }), { successful: i > 0n });
    }
    ledger.closeLedger(T0 + 6_000_000);
    const late = () => T0 + 6_010_000;
    const states = async () => (await prisma.eventDepositAttempt.findMany({ where: { eventId: p.eventId }, orderBy: { createdAt: 'asc' } })).map((row) => row.state);
    const first = await api(prisma, ledger.reader, late)(owner.publicKey(), p.projectId, 'window-B-key');
    expect([first.status, first.body.error, await states()]).toEqual([409, 'funding_in_progress', ['PREPARED']]);
    const second = await api(other, ledger.reader, late)(owner.publicKey(), p.projectId, 'window-B-key');
    expect([second.status, await states()]).toEqual([200, ['EXPIRED', 'PREPARED']]);
  }, 60_000);
});

describe.skipIf(!RUN_DB_TESTS)('an event its organizer has ended, on a real database', () => {
  it('is offered no payment; one prepared before the end still lands, is counted once, and comes back through the refund exactly once', async () => {
    const { reserveRefund } = await import('../lib/funding.js');
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const ask = api(prisma, ledger.reader);
    const prepared = await ask(owner.publicKey(), p.projectId, 'window-A-key');
    expect(prepared.status).toBe(200);
    // The host presses End while the wallet prompt is open.
    await prisma.project.update({ where: { id: p.projectId }, data: { status: 'ENDED' } });
    ledger.forget();
    for (const key of ['window-A-key', 'window-B-key']) {
      const refused = await ask(owner.publicKey(), p.projectId, key);
      expect([key, refused.status, refused.body.error, refused.body.reason]).toEqual([key, 409, 'not_eligible', 'event_ended']);
      expect(Object.keys(refused.body)).not.toContain('xdr');
      expect(refused.text).not.toContain(prepared.body.xdr);
    }
    expect(ledger.calls.length).toBe(0); // from the project row alone
    // Ending the event ended no reservation.
    expect((await prisma.eventDepositAttempt.findMany({ where: { eventId: p.eventId } })).map((row) => [row.state, row.resolvedAt])).toEqual([['PREPARED', null]]);

    // The wallet submits anyway, inside the limit: the payment lands, and "Check again" records it once.
    const tx = TransactionBuilder.fromXDR(prepared.body.xdr, NETWORK) as Transaction;
    tx.sign(owner);
    const landed = ledger.land(tx);
    const check = await apiCheck(prisma, ledger.reader)(owner.publicKey(), p.projectId);
    expect([check.status, check.body.recorded, check.body.attempt]).toEqual([200, 1, null]);
    const event = await prisma.qrEvent.findUniqueOrThrow({ where: { id: p.eventId }, include: { deposits: true, depositAttempts: true } });
    expect([event.fundedAtomic, event.deposits.map((d) => d.txHash), event.depositAttempts.map((a) => a.state)]).toEqual([XLM(6), [landed.hash], ['VERIFIED']]);

    // It is unspent money of an ended event: the refund takes all of it back, once.
    expect(await prisma.$transaction((refunding) => reserveRefund(refunding, p.eventId, new Date()))).toBe(XLM(6));
    expect(await prisma.$transaction((refunding) => reserveRefund(refunding, p.eventId, new Date()))).toBe(0n);
    expect((await prisma.qrEvent.findUniqueOrThrow({ where: { id: p.eventId } })).refundedAtomic).toBe(XLM(6));
  });
});

describe.skipIf(!RUN_DB_TESTS)('a Standard project whose gifts were sent, on a real database', () => {
  /** One gift goes out: the recipient's pass, linked as the send route links it. */
  async function send(projectId: string, recipientId: string, db: PrismaClient = prisma) {
    const pass = await db.claimPass.create({
      data: { projectId, email: unique() + '@example.test', tokenHash: hash(), reservedAmount: '3', expiresAt: new Date(Date.now() + HOUR) },
    });
    await db.recipient.update({ where: { id: recipientId }, data: { status: 'ISSUED', claimPassId: pass.id } });
  }
  /** A Standard project of one 3 XLM gift per recipient; sent says which recipients have their pass. */
  async function standard(ownerWallet: string, sent: readonly boolean[]) {
    const row = await prisma.project.create({
      data: { kind: 'STANDARD', name: 'Gifts ' + unique(), assetCode: 'XLM', budget: String(3 * sent.length), status: 'ACTIVE', ownerWallet },
    });
    const event = await prisma.qrEvent.create({
      data: {
        projectId: row.id, startAt: new Date(), endAt: new Date(), eventType: 'DIRECT', poolSize: 1,
        amountAtomic: XLM(3) * BigInt(sent.length), depositMemo: 'NG-' + unique().toUpperCase().slice(0, 10),
      },
    });
    for (const out of sent) {
      const recipient = await prisma.recipient.create({ data: { projectId: row.id, name: 'Guest', email: unique() + '@example.test', amount: '3', assetCode: 'XLM' } });
      if (out) await send(row.id, recipient.id);
    }
    return { projectId: row.id, eventId: event.id };
  }

  it('all sent is refused from the database alone; none sent, and a hand-made partly sent project, are offered a payment', async () => {
    for (const [sent, status, reason] of [[[true, true], 409, 'gifts_sent'], [[false, false], 200, undefined], [[true, false], 200, undefined]] as const) {
      const ledger = fakeHorizon();
      const owner = wallet(ledger);
      const p = await standard(owner.publicKey(), sent);
      const answer = await api(prisma, ledger.reader)(owner.publicKey(), p.projectId, 'window-A-key');
      expect([sent, answer.status, answer.body.reason]).toEqual([sent, status, reason]);
      expect(ledger.calls.length === 0).toBe(status === 409);
      expect(await prisma.eventDepositAttempt.count({ where: { eventId: p.eventId } })).toBe(status === 200 ? 1 : 0);
    }
  });

  it('the last gift goes out on another connection while the request reads the fee: nothing is reserved', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await standard(owner.publicKey(), [true, false]);
    const waiting = await prisma.recipient.findFirstOrThrow({ where: { projectId: p.projectId, claimPassId: null } });
    ledger.before.set('feeStats', async () => {
      ledger.before.delete('feeStats');
      await send(p.projectId, waiting.id, other);
    });
    const answer = await api(prisma, ledger.reader)(owner.publicKey(), p.projectId, 'window-A-key');
    expect([answer.status, answer.body.error, answer.body.reason]).toEqual([409, 'not_eligible', 'gifts_sent']);
    expect(await prisma.eventDepositAttempt.count({ where: { eventId: p.eventId } })).toBe(0);
  });
});

describe.skipIf(!RUN_DB_TESTS)('a refund while a prepared payment is still on its way, on a real database', () => {
  it('takes back what is recorded then; the payment that lands afterwards is recorded once and taken back by a second refund; the ledger row adds up after each step', async () => {
    const { reserveRefund, recordDeposit: record } = await import('../lib/funding.js');
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    // 4 of the 6 XLM are already recorded; the last 2 are prepared in a wallet prompt.
    await record(prisma, p.eventId, { txHash: hash(), source: owner.publicKey(), amountAtomic: XLM(4), ledger: 4000 });
    const prepared = await api(prisma, ledger.reader)(owner.publicKey(), p.projectId, 'window-A-key', XLM(2));
    expect(prepared.status).toBe(200);
    await prisma.project.update({ where: { id: p.projectId }, data: { status: 'ENDED' } });
    const row = async () => {
      const event = await prisma.qrEvent.findUniqueOrThrow({ where: { id: p.eventId } });
      // Nothing is paid or held here, so everything funded is either refunded or still there to refund.
      expect(event.fundedAtomic - event.refundedAtomic - event.spentAtomic >= 0n).toBe(true);
      return [event.fundedAtomic, event.refundedAtomic, event.spentAtomic, event.paidAtomic];
    };
    const refund = () => prisma.$transaction((refunding) => reserveRefund(refunding, p.eventId, new Date()));

    // The refund does not wait for the reservation: exactly what is recorded now.
    expect(await refund()).toBe(XLM(4));
    expect(await row()).toEqual([XLM(4), XLM(4), 0n, 0n]);
    expect(await refund()).toBe(0n);
    expect((await prisma.eventDepositAttempt.findMany({ where: { eventId: p.eventId } })).map((a) => a.state)).toEqual(['PREPARED']);

    // The payment lands inside its limit, after the refund; the next look records it once.
    const tx = TransactionBuilder.fromXDR(prepared.body.xdr, NETWORK) as Transaction;
    tx.sign(owner);
    const landed = ledger.land(tx);
    const check = apiCheck(prisma, ledger.reader);
    expect((await check(owner.publicKey(), p.projectId)).body).toMatchObject({ recorded: 1, attempt: null });
    expect((await check(owner.publicKey(), p.projectId)).body).toMatchObject({ recorded: 0, attempt: null });
    expect(await prisma.eventDeposit.count({ where: { eventId: p.eventId, txHash: landed.hash } })).toBe(1);
    expect(await row()).toEqual([XLM(6), XLM(4), 0n, 0n]);

    // The second refund: exactly the late payment, once.
    expect(await refund()).toBe(XLM(2));
    expect(await refund()).toBe(0n);
    expect(await row()).toEqual([XLM(6), XLM(6), 0n, 0n]);
  });
});

describe.skipIf(!RUN_DB_TESTS)('reconcile ("Check again") on a real database', () => {
  it('while a reconcile request is waiting for a delayed Horizon answer the event row lock stays free, and it never creates a reservation', async () => {
    const ledger = fakeHorizon();
    const check = apiCheck(prisma, ledger.reader);
    // The first look of a project nothing was prepared for.
    for (const method of ['newestLedger', 'accountTransactions', 'root'] as const) {
      const owner = wallet(ledger);
      const p = await project(owner.publicKey());
      const answer = await heldAt(ledger, method, () => check(owner.publicKey(), p.projectId), p.eventId);
      expect([method, answer.status, answer.body.attempt, answer.body.recorded]).toEqual([method, 200, null, 0]);
      expect(await prisma.eventDepositAttempt.count({ where: { eventId: p.eventId } })).toBe(0);
    }
    // With another window's reservation in place: settling it, and the later look.
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const prepared = await api(prisma, ledger.reader)(owner.publicKey(), p.projectId, 'window-A-key');
    expect(prepared.status).toBe(200);
    for (const method of ['transaction', 'accountWithLedger', 'ledger', 'accountTransactions', 'root'] as const) {
      const answer = await heldAt(ledger, method, () => check(owner.publicKey(), p.projectId, 'window-B-key'), p.eventId);
      expect([method, answer.status]).toEqual([method, 200]);
      expect(answer.body.attempt).toEqual({ kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: prepared.body.attempt.validUntil, mine: false, pastLimit: false });
      expect(answer.text).not.toContain(prepared.body.xdr);
    }
    expect([ledger.asked('account'), ledger.asked('feeStats')]).toEqual([1, 1]); // only the one prepare ever built
    const rows = await prisma.eventDepositAttempt.findMany({ where: { eventId: p.eventId } });
    expect(rows.map((row) => [row.id, row.state, row.unsignedXdr])).toEqual([[prepared.body.attempt.id, 'PREPARED', prepared.body.xdr]]);
  }, 30_000);

  it('two reconcile requests at once record a payment made through another window exactly once', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const prepared = await api(prisma, ledger.reader)(owner.publicKey(), p.projectId, 'window-A-key');
    const tx = TransactionBuilder.fromXDR(prepared.body.xdr, NETWORK) as Transaction;
    tx.sign(owner);
    const landed = ledger.land(tx); // paid in the other browser; the hash was never posted
    const second = newClient();
    try {
      meetAt(ledger, 'transaction', 2); // both have seen the reservation unresolved before either settles it
      const answers = await Promise.all([
        apiCheck(prisma, ledger.reader)(owner.publicKey(), p.projectId, 'window-B-key'),
        apiCheck(second, ledger.reader)(owner.publicKey(), p.projectId),
      ]);
      ledger.before.delete('transaction');
      for (const answer of answers) {
        expect([answer.status, answer.body.attempt, answer.body.otherProjectId]).toEqual([200, null, null]);
        expect(answer.body.funding).toMatchObject({ fundedAtomic: '60000000', shortfallAtomic: '0' });
      }
      expect(answers.map((a) => a.body.recorded).sort()).toEqual([0, 1]);
      const event = await prisma.qrEvent.findUniqueOrThrow({ where: { id: p.eventId }, include: { deposits: true, depositAttempts: true } });
      expect(event.fundedAtomic).toBe(XLM(6));
      expect(event.deposits.map((d) => [d.txHash, d.ledger])).toEqual([[prepared.body.attempt.txHash, landed.ledger]]);
      expect(event.depositAttempts.map((a) => [a.state, a.ledger])).toEqual([['VERIFIED', landed.ledger]]);
    } finally {
      await second.$disconnect();
    }
  });

  it('a first look too long for one request keeps both positions in the database, and the next request finishes it', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const friend = Keypair.random().publicKey();
    // Paid by hand and never posted, then more than ten pages of other payments.
    const paid = ledger.land(payment({ from: owner.publicKey(), to: distribution.publicKey(), memo: p.memo, stroops: XLM(6), signer: owner }));
    const later = [];
    for (let i = 0; i < 2001; i++) later.push(ledger.land(payment({ from: owner.publicKey(), to: friend, memo: 'lunch', stroops: 1n })));
    const check = apiCheck(prisma, ledger.reader);

    const first = await check(owner.publicKey(), p.projectId);
    expect([first.status, first.body.error]).toEqual([409, 'history_incomplete']);
    const open = await prisma.eventDepositCursor.findUniqueOrThrow({ where: { eventId: p.eventId } });
    expect([open.ownerWallet, open.cursor, open.backfillCursor]).toEqual([owner.publicKey(), later[2000].token.toString(), later[1].token.toString()]);
    expect(await prisma.eventDeposit.count({ where: { eventId: p.eventId } })).toBe(0);

    ledger.forget();
    const second = await check(owner.publicKey(), p.projectId);
    expect([second.status, second.body.recorded, second.body.attempt]).toEqual([200, 1, null]);
    expect(second.body.funding).toMatchObject({ fundedAtomic: '60000000', shortfallAtomic: '0' });
    expect(ledger.pages()).toEqual([
      { order: 'desc', limit: 200, cursor: later[1].token.toString() },
      { order: 'asc', cursor: later[2000].token.toString(), limit: 200 },
    ]);
    const done = await prisma.eventDepositCursor.findUniqueOrThrow({ where: { eventId: p.eventId } });
    expect([done.cursor, done.backfillCursor]).toEqual([later[2000].token.toString(), null]);
    expect((await prisma.eventDeposit.findMany({ where: { eventId: p.eventId } })).map((row) => row.txHash)).toEqual([paid.hash]);
  }, 30_000);
});

describe.skipIf(!RUN_DB_TESTS)('a request that races the delete of its draft, on a real database', () => {
  it('prepare and reconcile answer 404 project_not_found, never 500, and leave no row behind', async () => {
    const ledger = fakeHorizon();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const races: Array<['prepare' | 'reconcile', ReaderMethod]> = [
      ['prepare', 'newestLedger'], ['prepare', 'accountTransactions'], ['prepare', 'root'], ['prepare', 'account'], ['prepare', 'feeStats'],
      ['reconcile', 'newestLedger'], ['reconcile', 'accountTransactions'], ['reconcile', 'root'],
    ];
    try {
      for (const [request, method] of races) {
        const owner = wallet(ledger);
        const p = await project(owner.publicKey());
        // The draft is deleted, as the delete route does it, while the request waits for this Horizon answer.
        ledger.before.set(method, async () => {
          ledger.before.delete(method);
          await prisma.$transaction([prisma.qrEvent.delete({ where: { id: p.eventId } }), prisma.project.delete({ where: { id: p.projectId } })]);
        });
        const answer = request === 'prepare'
          ? await api(prisma, ledger.reader)(owner.publicKey(), p.projectId, 'window-A-key')
          : await apiCheck(prisma, ledger.reader)(owner.publicKey(), p.projectId);
        expect([request, method, answer.status, answer.body])
          .toEqual([request, method, 404, { error: 'project_not_found', message: 'Project not found', serverTime: new Date(T0).toISOString() }]);
        expect([
          await prisma.project.count({ where: { id: p.projectId } }),
          await prisma.eventDepositAttempt.count({ where: { eventId: p.eventId } }),
          await prisma.eventDepositCursor.count({ where: { eventId: p.eventId } }),
          await prisma.eventDeposit.count({ where: { eventId: p.eventId } }),
        ]).toEqual([0, 0, 0, 0]);
      }
      expect(logged).not.toHaveBeenCalled(); // none of them was an unexpected failure
    } finally {
      logged.mockRestore();
    }
  }, 30_000);
});

describe.skipIf(!RUN_DB_TESTS)('a payment seen after its reservation was called over, on a real database', () => {
  it('is recorded once by the next look and its reservation ends VERIFIED, not EXPIRED beside its own deposit', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const prepared = await api(prisma, ledger.reader)(owner.publicKey(), p.projectId, 'window-A-key');
    expect(prepared.status).toBe(200);
    // The reservation was called over (wrongly, or by an older build); the payment was in fact applied.
    await prisma.eventDepositAttempt.updateMany({ where: { eventId: p.eventId }, data: { state: 'EXPIRED', resolvedAt: new Date() } });
    const tx = TransactionBuilder.fromXDR(prepared.body.xdr, NETWORK) as Transaction;
    tx.sign(owner);
    const landed = ledger.land(tx);
    const check = await apiCheck(prisma, ledger.reader)(owner.publicKey(), p.projectId);
    expect([check.status, check.body.recorded, check.body.attempt]).toEqual([200, 1, null]);
    expect(check.body.funding).toMatchObject({ fundedAtomic: '60000000', shortfallAtomic: '0' });
    const rows = await prisma.eventDepositAttempt.findMany({ where: { eventId: p.eventId } });
    expect(rows.map((row) => [row.state, row.txHash, row.ledger])).toEqual([['VERIFIED', prepared.body.attempt.txHash, landed.ledger]]);
    expect((await prisma.eventDeposit.findMany({ where: { eventId: p.eventId } })).map((row) => row.txHash)).toEqual([prepared.body.attempt.txHash]);
  });
});
