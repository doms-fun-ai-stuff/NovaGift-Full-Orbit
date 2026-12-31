import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair, TransactionBuilder, type Operation, type Transaction } from '@stellar/stellar-sdk';

// A reservation in a prepare request's way inside its time limit: another window's reservation of the
// project, or the wallet's reservation for another project. The database alone would answer
// funding_in_progress for about two minutes, also for a payment that has ALREADY LANDED (made in a
// browser that closed before it reported the hash). So prepare makes one ledger read first, the
// lookup of that reservation's own hash, at most once per project and wallet every 15 seconds:
//   found and valid   recorded once; the asking window gets nothing_due or funding_changed with
//                     recorded 1, and no transaction;
//   found but failed  FAILED with its fee, on a verified record of that very transaction only; the
//                     request then goes on as an ordinary prepare;
//   not found         funding_in_progress as before, nothing settled, nothing released: a "not found"
//                     is never evidence, and only the proof of the expiry ends a reservation.
// The real session check, router and library with their production paces, on the in-memory database;
// every read of the reader is counted, and so is the one read outside it (the float).

vi.hoisted(() => {
  process.env.JWT_SECRET = 'deposit-held-lookup-test';
  return true;
});
vi.mock('../db/client.js', () => ({ prisma: {} }));

import { mintSession } from '../lib/jwt.js';
import { invalidateFloat } from '../lib/funding.js';
import { HISTORY_PAGE_BUDGET, HISTORY_PAGE_LIMIT } from '../lib/deposit-history.js';
import { depositAttemptRouter } from '../routes/deposit-attempts.js';
import { NETWORK, T0, XLM, fakeHorizon, memoryDb, payment, paymentResultXdr, sha256, timeout } from './helpers/deposit-attempt-sim.js';

const distribution = Keypair.random();
const friend = Keypair.random().publicKey();
let floatReads = 0;

beforeEach(() => {
  invalidateFloat();
  floatReads = 0;
  vi.stubEnv('DISTRIBUTION_SECRET', distribution.secret());
  vi.stubEnv('NETWORK_PASSPHRASE', NETWORK);
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:9');
  vi.stubGlobal('fetch', vi.fn(async () => {
    floatReads += 1;
    throw new Error('no network in unit tests');
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  invalidateFloat();
});

function world() {
  const db = memoryDb();
  const horizon = fakeHorizon(db);
  const ownerKeys = Keypair.random();
  const owner = ownerKeys.publicKey();
  const project = db.seedProject({ ownerWallet: owner });
  horizon.fund(owner, '100.0000000');
  const time = { now: T0 };
  // No interval is given: the router and the library use their own (15 seconds each).
  const app = express().use(express.json()).use('/api/qr', depositAttemptRouter({ db: db.client, horizon: horizon.reader, clock: () => time.now }));
  const session = 'Bearer ' + mintSession(owner);
  const prepare = (key: string, target = project, expectedDueAtomic = XLM(6)) =>
    request(app).post('/api/qr/projects/' + target.projectId + '/deposits/prepare').set('Authorization', session).set('Idempotency-Key', key)
      .send({ expectedDueAtomic: expectedDueAtomic.toString() });
  const check = (target = project, key?: string) => {
    const call = request(app).post('/api/qr/projects/' + target.projectId + '/deposits/reconcile').set('Authorization', session);
    return (key ? call.set('Idempotency-Key', key) : call).send({});
  };
  /** The reads made since the last call: through the reader, and the float read outside it. */
  const reads = () => {
    const made = horizon.calls.map((c) => c.method);
    horizon.forget();
    const float = floatReads;
    floatReads = 0;
    return { made, float, total: made.length + float };
  };
  /** The owner signs a prepared payment and the network applies it (or applies it and fails it). */
  const pay = (xdr: string, outcome: { successful?: boolean; resultXdr?: string } = {}) => {
    const tx = TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction;
    tx.sign(ownerKeys);
    return horizon.land(tx, outcome);
  };
  /** The first window (key A) prepares at T0; the reads of that are forgotten. */
  const first = async () => {
    const answer = await prepare('window-A-key');
    expect(answer.status).toBe(200);
    reads();
    return answer;
  };
  return { db, horizon, project, owner, ownerKeys, time, prepare, check, reads, pay, first };
}

const FAILED_RESULT = paymentResultXdr('underfunded', '100');
const inProgress = (answer: request.Response) => {
  expect([answer.status, answer.body.error]).toEqual([409, 'funding_in_progress']);
  for (const field of ['xdr', 'funding', 'recorded']) expect(Object.keys(answer.body)).not.toContain(field);
};
const throttled = (answer: request.Response) => expect([answer.status, answer.body.error]).toEqual([429, 'look_throttled']);

describe("another window's reservation inside its time limit: its payment is looked up once", () => {
  it("a payment that has already landed is found by the second window's FIRST prepare: recorded once, nothing_due with recorded 1, no transaction, exactly one read", async () => {
    const w = world();
    const prepared = await w.first();
    const landed = w.pay(prepared.body.xdr); // paid in the first browser, whose tab closed before it reported the hash
    w.time.now = T0 + 3_000;
    const second = await w.prepare('window-B-key');
    expect([second.status, second.body.error, second.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(second.body.funding).toMatchObject({ fundedAtomic: '60000000', shortfallAtomic: '0', isFullyFunded: true });
    for (const field of ['xdr', 'attempt']) expect(Object.keys(second.body)).not.toContain(field);
    expect(second.text).not.toContain(prepared.body.xdr);
    const cost = w.reads();
    expect(cost.made).toEqual(['transaction']); // the lookup of the reservation's hash, and no look
    expect(cost.float).toBeLessThanOrEqual(1); // the funding summary's own float read, cached by funding.ts
    expect(w.db.deposits().map((d) => [d.eventId, d.txHash, d.amountAtomic, d.ledger])).toEqual([[w.project.eventId, landed.hash, XLM(6), landed.ledger]]);
    expect(w.db.attempts().map((a) => [a.state, a.ledger])).toEqual([['VERIFIED', landed.ledger]]);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));

    // The first window asking again afterwards, and anyone else, records nothing a second time.
    w.time.now = T0 + 15_000;
    const firstAgain = await w.prepare('window-A-key');
    expect([firstAgain.status, firstAgain.body.error, firstAgain.body.recorded]).toEqual([409, 'nothing_due', 0]);
    expect(Object.keys(firstAgain.body)).not.toContain('xdr');
    w.time.now = T0 + 30_000;
    const secondAgain = await w.prepare('window-B-key');
    expect([secondAgain.status, secondAgain.body.error, secondAgain.body.recorded]).toEqual([409, 'nothing_due', 0]);
    w.time.now = T0 + 45_000;
    expect((await w.check()).body).toMatchObject({ recorded: 0, attempt: null });
    expect(w.db.deposits().length).toBe(1);
    expect(w.db.attempts().length).toBe(1);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
  });

  it('when the payment found leaves something due, the second window is told funding_changed with recorded 1, and still gets no transaction', async () => {
    const w = world();
    const prepared = await w.first();
    w.pay(prepared.body.xdr);
    w.db.event(w.project.eventId).poolSize = 3; // the project now needs 9 XLM: 3 XLM stays due after the payment of 6
    w.time.now = T0 + 3_000;
    const second = await w.prepare('window-B-key');
    expect([second.status, second.body.error, second.body.recorded]).toEqual([409, 'funding_changed', 1]);
    expect(second.body.funding).toMatchObject({ fundedAtomic: '60000000', shortfallAtomic: '30000000' });
    expect(Object.keys(second.body)).not.toContain('xdr');
    expect(w.reads().made).toEqual(['transaction']);
    expect(w.db.deposits().length).toBe(1);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['VERIFIED']);
  });

  it("not found: funding_in_progress after one read, nothing settled and nothing released; a 'not found' never ends the reservation", async () => {
    const w = world();
    const prepared = await w.first();
    const row = structuredClone(w.db.attempts()[0]);
    w.time.now = T0 + 3_000;
    const second = await w.prepare('window-B-key');
    inProgress(second);
    expect(second.body.attempt).toEqual({ kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: prepared.body.attempt.validUntil });
    expect(w.reads()).toEqual({ made: ['transaction'], float: 0, total: 1 });
    // Nothing changed: the reservation is as it was stored, PREPARED and unresolved.
    expect(w.db.attempts()).toEqual([row]);
    expect([w.db.attempts()[0].state, w.db.attempts()[0].resolvedAt]).toEqual(['PREPARED', null]);
    expect(w.db.deposits().length).toBe(0);

    // The "not found" was stale: the payment had been applied, and this Horizon did not show it yet.
    const stale = world();
    const paid = await stale.first();
    const landed = stale.pay(paid.body.xdr);
    stale.horizon.chain.unseen.add(landed.hash);
    stale.time.now = T0 + 3_000;
    inProgress(await stale.prepare('window-B-key'));
    expect(stale.db.attempts().map((a) => [a.state, a.resolvedAt])).toEqual([['PREPARED', null]]);
    // The first window still holds its payment, byte for byte.
    const same = await stale.prepare('window-A-key');
    expect([same.status, same.body.xdr]).toEqual([200, paid.body.xdr]);
    // Once Horizon shows it, the next lookup finds it: it was never called over.
    stale.horizon.chain.unseen.delete(landed.hash);
    stale.time.now = T0 + 18_000;
    const found = await stale.prepare('window-B-key');
    expect([found.status, found.body.error, found.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(stale.db.attempts().map((a) => a.state)).toEqual(['VERIFIED']);
    expect(stale.db.deposits().length).toBe(1);
  });

  it('no answer from Horizon is no evidence either: funding_in_progress, nothing settled', async () => {
    const w = world();
    await w.first();
    w.horizon.faults.set('transaction', timeout);
    w.time.now = T0 + 3_000;
    inProgress(await w.prepare('window-B-key'));
    expect(w.reads().made).toEqual(['transaction']);
    expect(w.db.attempts().map((a) => [a.state, a.resolvedAt])).toEqual([['PREPARED', null]]);
    // The lookup counted: the next request inside 15 seconds reads nothing.
    w.horizon.faults.delete('transaction');
    w.time.now = T0 + 4_000;
    inProgress(await w.prepare('window-B-key'));
    expect(w.reads().total).toBe(0);
  });
});

describe("found but failed on the ledger: FAILED with its fee, then an ordinary prepare", () => {
  it('the reservation is marked FAILED with its fee and result code, and the second window gets a new payment of its own', async () => {
    const w = world();
    const prepared = await w.first();
    const landed = w.pay(prepared.body.xdr, { successful: false, resultXdr: FAILED_RESULT });
    w.time.now = T0 + 16_000; // the look that prepared it is more than 15 seconds ago
    const second = await w.prepare('window-B-key');
    expect(second.status).toBe(200);
    expect(second.body.xdr).not.toBe(prepared.body.xdr);
    const tx = TransactionBuilder.fromXDR(second.body.xdr, NETWORK) as Transaction;
    expect([tx.source, (tx.operations[0] as Operation.Payment).amount, tx.hash().toString('hex')]).toEqual([w.owner, '6.0000000', second.body.attempt.txHash]);
    expect(w.db.attempts().map((a) => [a.state, a.keyHash, a.ledger, a.feeChargedAtomic, a.resultCode])).toEqual([
      ['FAILED', sha256('window-A-key'), landed.ledger, 100n, 'paymentUnderfunded'],
      ['PREPARED', sha256('window-B-key'), null, null, null],
    ]);
    expect(w.db.attempts()[0].resolvedAt).toBeInstanceOf(Date);
    expect(w.db.deposits().length).toBe(0);
    // The lookup first, then the look of an ordinary prepare, the account and the fee.
    const made = w.reads().made;
    expect(made[0]).toBe('transaction');
    for (const method of ['accountTransactions', 'account', 'feeStats']) expect(made).toContain(method);
  });

  it('every later check stays in force: the pace of looks, a complete history, and the amount due under the lock', async () => {
    // The look's pace: the request that marked it FAILED is an ordinary prepare now, and waits like one.
    const paced = world();
    const prepared = await paced.first();
    paced.pay(prepared.body.xdr, { successful: false, resultXdr: FAILED_RESULT });
    paced.time.now = T0 + 3_000;
    throttled(await paced.prepare('window-B-key'));
    expect(paced.db.attempts().map((a) => a.state)).toEqual(['FAILED']);
    expect(paced.reads().made).toEqual(['transaction']);
    paced.time.now = T0 + 15_000;
    expect((await paced.prepare('window-B-key')).status).toBe(200);
    expect(paced.db.attempts().map((a) => a.state)).toEqual(['FAILED', 'PREPARED']);

    // A history that is not read to its end releases nothing.
    const slow = world();
    const held = await slow.first();
    slow.pay(held.body.xdr, { successful: false, resultXdr: FAILED_RESULT });
    for (let i = 0; i < HISTORY_PAGE_BUDGET * HISTORY_PAGE_LIMIT + 1; i++) {
      slow.horizon.land(payment({ from: slow.owner, to: friend, memo: 'lunch', stroops: 1n }));
    }
    slow.time.now = T0 + 16_000;
    const incomplete = await slow.prepare('window-B-key');
    expect([incomplete.status, incomplete.body.error, Object.keys(incomplete.body).includes('xdr')]).toEqual([409, 'history_incomplete', false]);
    expect(slow.db.attempts().map((a) => a.state)).toEqual(['FAILED']);

    // An amount due that is not the one the window expects, at the first reading and under the lock.
    const stale = world();
    const one = await stale.first();
    stale.pay(one.body.xdr, { successful: false, resultXdr: FAILED_RESULT });
    stale.time.now = T0 + 16_000;
    const changed = await stale.prepare('window-B-key', stale.project, XLM(5));
    expect([changed.status, changed.body.error, changed.body.recorded, Object.keys(changed.body).includes('xdr')]).toEqual([409, 'funding_changed', 0, false]);
    expect(stale.db.attempts().map((a) => a.state)).toEqual(['FAILED']);

    const moved = world();
    const two = await moved.first();
    moved.pay(two.body.xdr, { successful: false, resultXdr: FAILED_RESULT });
    // While the account is read for the new payment, another route records a deposit: the amount due moves.
    moved.horizon.before.set('account', () => {
      moved.horizon.before.delete('account');
      moved.db.event(moved.project.eventId).fundedAtomic = XLM(1);
    });
    moved.time.now = T0 + 16_000;
    const underLock = await moved.prepare('window-B-key');
    expect([underLock.status, underLock.body.error, Object.keys(underLock.body).includes('xdr')]).toEqual([409, 'funding_changed', false]);
    expect(moved.db.attempts().map((a) => a.state)).toEqual(['FAILED']);
  });

  it("only a record of that very transaction settles it: another transaction's record under the reserved hash marks nothing FAILED", async () => {
    const w = world();
    await w.first();
    // Horizon answers the lookup of the reserved hash with the record of a different, failed transaction.
    const stray = w.horizon.land(payment({ from: w.owner, to: distribution.publicKey(), memo: 'not-it', stroops: 1n }), { successful: false, resultXdr: FAILED_RESULT });
    const wrongRecord = await w.horizon.reader.transaction(stray.hash);
    w.horizon.faults.set('transaction', () => wrongRecord);
    w.reads();
    w.time.now = T0 + 3_000;
    inProgress(await w.prepare('window-B-key'));
    expect(w.reads().made).toEqual(['transaction']);
    expect(w.db.attempts().map((a) => [a.state, a.resolvedAt, a.feeChargedAtomic, a.resultCode])).toEqual([['PREPARED', null, null, null]]);
    expect(w.db.attempts().length).toBe(1); // and nothing new was reserved beside it
  });
});

describe('the pace of the lookup: once per project and wallet every 15 seconds, apart from the pace of looks', () => {
  it('ten second-window requests in 15 seconds cause exactly one read; a different key does not buy a new allowance', async () => {
    const w = world();
    await w.first();
    for (let i = 0; i < 10; i++) {
      w.time.now = T0 + 1_000 + i * 1_500; // the last one 13.5 seconds after the first
      inProgress(await w.prepare('window-' + i + '-key')); // a new key every time
    }
    expect(w.reads()).toEqual({ made: ['transaction'], float: 0, total: 1 });
    // One millisecond short of 15 seconds: still none. At 15 seconds: one more.
    w.time.now = T0 + 1_000 + 14_999;
    inProgress(await w.prepare('window-B-key'));
    expect(w.reads().total).toBe(0);
    w.time.now = T0 + 1_000 + 15_000;
    inProgress(await w.prepare('window-C-key'));
    expect(w.reads()).toEqual({ made: ['transaction'], float: 0, total: 1 });
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
  });

  it('a payment that lands inside the 15 seconds of the last lookup is found by the next lookup, not before', async () => {
    const w = world();
    const prepared = await w.first();
    w.time.now = T0 + 2_000;
    inProgress(await w.prepare('window-B-key')); // looked up: not there yet
    w.pay(prepared.body.xdr);
    w.reads();
    w.time.now = T0 + 9_000;
    inProgress(await w.prepare('window-B-key')); // the database's answer, no read
    expect(w.reads().total).toBe(0);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
    w.time.now = T0 + 17_000;
    const found = await w.prepare('window-B-key');
    expect([found.status, found.body.error, found.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(w.reads().made).toEqual(['transaction']);
    expect(w.db.deposits().length).toBe(1);
  });

  it("is not the look's pace: a look a moment ago does not hold the lookup back, and the lookup does not start the look's interval", async () => {
    const w = world();
    await w.first(); // a look at T0
    w.time.now = T0 + 1_000;
    throttled(await w.check()); // the look's interval is running...
    inProgress(await w.prepare('window-B-key')); // ...and the lookup is made all the same
    expect(w.reads()).toEqual({ made: ['transaction'], float: 0, total: 1 });
    // 15 seconds after the look at T0, and 14 after the lookup: a look is due again. The lookup did not restart its interval.
    w.time.now = T0 + 15_000;
    const checked = await w.check();
    expect([checked.status, checked.body.attempt.state]).toEqual([200, 'PREPARED']);
    w.reads();
    // And that look did not start the lookup's interval: a second later, 15 seconds after the last lookup, one is made.
    w.time.now = T0 + 16_000;
    inProgress(await w.prepare('window-B-key'));
    expect(w.reads()).toEqual({ made: ['transaction'], float: 0, total: 1 });
  });

  it('is per project: another project of the wallet has an allowance of its own; and a clock set back holds nothing back', async () => {
    const w = world();
    const other = w.db.seedProject({ ownerWallet: w.owner });
    await w.first();
    w.time.now = T0 + 1_000;
    inProgress(await w.prepare('window-B-key'));
    inProgress(await w.prepare('window-B-key', other));
    expect(w.reads()).toEqual({ made: ['transaction', 'transaction'], float: 0, total: 2 });
    inProgress(await w.prepare('window-C-key'));
    inProgress(await w.prepare('window-C-key', other));
    expect(w.reads().total).toBe(0);
    // The clock is set back half a minute: the last lookup lies ahead of it, and does not count.
    w.time.now = T0 - 30_000;
    inProgress(await w.prepare('window-B-key'));
    expect(w.reads()).toEqual({ made: ['transaction'], float: 0, total: 1 });
  });
});

describe("the wallet's reservation for another project inside its time limit: the same lookup", () => {
  it('not found: funding_in_progress naming the other project after one read; ten requests in 15 seconds cause one read; nothing is settled', async () => {
    const w = world();
    const other = w.db.seedProject({ ownerWallet: w.owner });
    await w.first(); // the wallet's payment for the first project is in flight
    const row = structuredClone(w.db.attempts()[0]);
    for (let i = 0; i < 10; i++) {
      w.time.now = T0 + 1_000 + i * 1_500;
      const answer = await w.prepare(i % 2 ? 'window-A-key' : 'window-B-key', other);
      inProgress(answer);
      expect(answer.body.otherProjectId).toBe(w.project.projectId);
      expect(Object.keys(answer.body)).not.toContain('attempt');
    }
    expect(w.reads()).toEqual({ made: ['transaction'], float: 0, total: 1 });
    expect(w.db.attempts()).toEqual([row]);
    expect(w.db.deposits().length).toBe(0);
  });

  it("found and valid: the deposit is recorded for THAT project, and this request goes on as an ordinary prepare for its own", async () => {
    const w = world();
    const other = w.db.seedProject({ ownerWallet: w.owner });
    const prepared = await w.first();
    const landed = w.pay(prepared.body.xdr);
    w.time.now = T0 + 3_000;
    const forOther = await w.prepare('window-B-key', other);
    // The payment is the first project's, and only the first project's.
    expect(w.db.deposits().map((d) => [d.eventId, d.txHash, d.amountAtomic])).toEqual([[w.project.eventId, landed.hash, XLM(6)]]);
    expect(w.db.attempts(w.project.eventId).map((a) => [a.state, a.ledger])).toEqual([['VERIFIED', landed.ledger]]);
    expect([w.db.event(w.project.eventId).fundedAtomic, w.db.event(other.eventId).fundedAtomic]).toEqual([XLM(6), 0n]);
    // Nothing stands in this request's way any more: it is given the other project's own payment.
    expect(forOther.status).toBe(200);
    const tx = TransactionBuilder.fromXDR(forOther.body.xdr, NETWORK) as Transaction;
    expect([tx.memo.value?.toString(), (tx.operations[0] as Operation.Payment).amount, forOther.body.deposit.memo]).toEqual([other.memo, '6.0000000', other.memo]);
    expect(w.db.attempts(other.eventId).map((a) => [a.state, a.keyHash])).toEqual([['PREPARED', sha256('window-B-key')]]);
    const made = w.reads().made;
    expect(made[0]).toBe('transaction');
    for (const method of ['accountTransactions', 'account', 'feeStats']) expect(made).toContain(method);

    // What was recorded for the first project is not counted as this project's.
    const counted = world();
    const second = counted.db.seedProject({ ownerWallet: counted.owner });
    const one = await counted.first();
    counted.pay(one.body.xdr);
    counted.time.now = T0 + 3_000;
    const stale = await counted.prepare('window-B-key', second, XLM(5));
    expect([stale.status, stale.body.error, stale.body.recorded, stale.body.funding.fundedAtomic]).toEqual([409, 'funding_changed', 0, '0']);
    expect(counted.db.deposits().map((d) => d.eventId)).toEqual([counted.project.eventId]);
    expect(counted.db.attempts().map((a) => a.state)).toEqual(['VERIFIED']);
  });

  it('found but failed: FAILED there with its fee, and this request goes on as an ordinary prepare', async () => {
    const w = world();
    const other = w.db.seedProject({ ownerWallet: w.owner });
    const prepared = await w.first();
    w.pay(prepared.body.xdr, { successful: false, resultXdr: FAILED_RESULT });
    w.time.now = T0 + 3_000;
    const forOther = await w.prepare('window-A-key', other);
    expect(forOther.status).toBe(200);
    expect(w.db.attempts(w.project.eventId).map((a) => [a.state, a.feeChargedAtomic])).toEqual([['FAILED', 100n]]);
    expect(w.db.attempts(other.eventId).map((a) => a.state)).toEqual(['PREPARED']);
    expect(w.db.deposits().length).toBe(0);
  });
});
