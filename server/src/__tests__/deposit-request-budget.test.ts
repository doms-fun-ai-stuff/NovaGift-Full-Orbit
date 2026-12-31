import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';

// The request budget of prepare and reconcile. Every Horizon read comes out of one shared allowance
// that the payout worker lives on, so a signed-in owner must not be able to cause hundreds of ledger
// reads a minute:
//   (i)   a reservation in the way inside its time limit plus margin (another window's, or this wallet's
//         for another project) costs one lookup of its hash per project and wallet every 15 seconds, and
//         nothing else: see deposit-held-lookup.test.ts for what the lookup does;
//   (ii)  the preparing window asking again costs exactly one read, the lookup of its own hash;
//   (iii) any other prepare, and every reconcile, looks at the ledger at most once per project and
//         wallet every 15 seconds; inside the interval the answer is 429 look_throttled.
// The real session check, router and library with their production interval, on the in-memory
// database; every read of the reader is counted, and so is the one read outside it (the float).

vi.hoisted(() => {
  process.env.JWT_SECRET = 'deposit-request-budget-test';
  return true;
});
vi.mock('../db/client.js', () => ({ prisma: {} }));

import { mintSession } from '../lib/jwt.js';
import { HorizonUnavailableError, invalidateFloat } from '../lib/funding.js';
import { depositAttemptRouter } from '../routes/deposit-attempts.js';
import { NETWORK, T0, XLM, fakeHorizon, memoryDb, payment } from './helpers/deposit-attempt-sim.js';

const distribution = Keypair.random();
const LIMIT = T0 + 120_000; // the time limit of a payment prepared at T0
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
  // No interval is given: the router and the library use their own.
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
  const pay = (xdr: string, outcome: { successful?: boolean } = {}) => {
    const tx = TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction;
    tx.sign(ownerKeys);
    return horizon.land(tx, outcome);
  };
  return { db, horizon, project, owner, ownerKeys, time, prepare, check, reads, pay };
}

const throttled = (answer: request.Response, seconds?: number) => {
  expect([answer.status, answer.body.error]).toEqual([429, 'look_throttled']);
  expect(Object.keys(answer.body).sort()).toEqual(['error', 'message', 'retryAfterSeconds', 'serverTime']);
  expect(typeof answer.body.message).toBe('string');
  expect(Number.isInteger(answer.body.retryAfterSeconds) && answer.body.retryAfterSeconds >= 1).toBe(true);
  expect(answer.headers['retry-after']).toBe(String(answer.body.retryAfterSeconds));
  if (seconds !== undefined) expect(answer.body.retryAfterSeconds).toBe(seconds);
};

describe("(i) a reservation in the way inside its time limit costs one lookup of its hash every 15 seconds, and never a look", () => {
  it("ten prepare requests from a second key spread over the time limit of another window's reservation cause five reads: one lookup each 15 seconds", async () => {
    const w = world();
    const first = await w.prepare('window-A-key');
    expect(first.status).toBe(200);
    w.reads();
    for (let i = 0; i < 10; i++) {
      w.time.now = T0 + 1_000 + i * 12_000; // up to the limit and into its 5-second margin
      const answer = await w.prepare('window-B-key');
      expect([answer.status, answer.body.error]).toEqual([409, 'funding_in_progress']);
      expect(answer.body.attempt).toEqual({ kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: first.body.attempt.validUntil });
      expect(Object.keys(answer.body)).not.toContain('xdr');
    }
    // Every other request is 24 seconds after the last lookup, the ones between are 12 seconds after it.
    expect(w.reads()).toEqual({ made: ['transaction', 'transaction', 'transaction', 'transaction', 'transaction'], float: 0, total: 5 });
    // At the limit plus its margin exactly: still this answer, at the cost of the lookup and no more.
    w.time.now = LIMIT + 5_000;
    expect((await w.prepare('window-C-key')).body.error).toBe('funding_in_progress');
    expect(w.reads()).toEqual({ made: ['transaction'], float: 0, total: 1 });
    expect(w.db.attempts().length).toBe(1);
  });

  it("ten prepare requests in a row for another project of the wallet, while its reservation elsewhere is inside its time limit, cause one read", async () => {
    const w = world();
    const other = w.db.seedProject({ ownerWallet: w.owner });
    expect((await w.prepare('window-A-key')).status).toBe(200);
    w.reads();
    for (let i = 0; i < 10; i++) {
      const answer = await w.prepare(i % 2 ? 'window-A-key' : 'window-B-key', other);
      expect([answer.status, answer.body.error, answer.body.otherProjectId]).toEqual([409, 'funding_in_progress', w.project.projectId]);
      expect(Object.keys(answer.body)).not.toContain('xdr');
    }
    expect(w.reads()).toEqual({ made: ['transaction'], float: 0, total: 1 });
  });

  it('once the limit plus its margin has passed by the server clock the ledger decides, not the database', async () => {
    const w = world();
    await w.prepare('window-A-key');
    w.reads();
    w.time.now = LIMIT + 5_001;
    // The ledger has not moved past the limit: the reservation stays, and the answer now cost reads.
    const answer = await w.prepare('window-B-key');
    expect([answer.status, answer.body.error]).toEqual([409, 'funding_in_progress']);
    // A look: the account first (the one a payment would be built on), then the proof's three reads.
    expect(w.reads().made.slice(0, 4)).toEqual(['account', 'transaction', 'accountWithLedger', 'ledger']);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
  });
});

describe('the order of refusals in prepare: a reservation in the way inside its limit comes before the pace of looks', () => {
  it("another window's reservation inside its limit is answered funding_in_progress, never look_throttled, also while the look interval runs", async () => {
    const w = world();
    const first = await w.prepare('window-A-key'); // a look at T0, then the reservation
    expect(first.status).toBe(200);
    w.reads();
    w.time.now = T0 + 1_000;
    // The interval is running: a request that would read the ledger is told to wait.
    throttled(await w.check(), 14);
    // The second window's answer is not a look: at most the lookup of the reservation's hash, on a pace
    // of its own. The look's pace does not stand in front of it.
    for (const key of ['window-B-key', 'window-C-key']) {
      const second = await w.prepare(key);
      expect([second.status, second.body.error]).toEqual([409, 'funding_in_progress']);
      expect(second.body.attempt).toMatchObject({ state: 'PREPARED', validUntil: first.body.attempt.validUntil });
      expect([second.headers['retry-after'], second.body.retryAfterSeconds]).toEqual([undefined, undefined]);
    }
    expect(w.reads()).toEqual({ made: ['transaction'], float: 0, total: 1 });

    // The same for this wallet's reservation seen from another project whose own interval runs.
    const other = w.db.seedProject({ ownerWallet: w.owner });
    expect((await w.check(other)).status).toBe(200); // the other project's look
    w.reads();
    throttled(await w.check(other));
    const elsewhere = await w.prepare('window-B-key', other);
    expect([elsewhere.status, elsewhere.body.error, elsewhere.body.otherProjectId]).toEqual([409, 'funding_in_progress', w.project.projectId]);
    expect(elsewhere.headers['retry-after']).toBeUndefined();
    expect(w.reads()).toEqual({ made: ['transaction'], float: 0, total: 1 });
    expect(w.db.attempts().length).toBe(1);
  });

  it('look_throttled stands only in front of a request that would otherwise read the ledger', async () => {
    const w = world();
    expect((await w.prepare('window-A-key')).status).toBe(200);
    // Past the limit and its margin the database no longer answers for the ledger: a second window's
    // prepare is a look now, and a look a moment ago makes it wait.
    w.time.now = LIMIT + 5_001;
    const checked = await w.check();
    expect([checked.status, checked.body.attempt.pastLimit]).toEqual([200, true]);
    w.reads();
    w.time.now = LIMIT + 6_000;
    throttled(await w.prepare('window-B-key'), 15);
    // The window that prepared it asks again after its limit: a look as well, so it waits too.
    throttled(await w.prepare('window-A-key'), 15);
    expect(w.reads()).toEqual({ made: [], float: 0, total: 0 });
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
  });
});

describe('(ii) the preparing window asking again costs exactly one read and is never throttled', () => {
  it('ten ask-agains cause ten reads in all: the lookup of its own hash each time, then the stored bytes', async () => {
    const w = world();
    const first = await w.prepare('window-A-key');
    expect(first.status).toBe(200);
    w.reads();
    for (let i = 0; i < 10; i++) {
      w.time.now = T0 + 100 + i; // all within a tenth of a second
      const again = await w.prepare('window-A-key');
      expect([again.status, again.body.xdr, again.body.attempt.id]).toEqual([200, first.body.xdr, first.body.attempt.id]);
    }
    const reads = w.reads();
    expect(reads.made).toEqual(Array.from({ length: 10 }, () => 'transaction'));
    expect(reads.float).toBeLessThanOrEqual(1); // the funding summary's own float read, cached by funding.ts
    expect(w.db.attempts().length).toBe(1);
  });

  it('the one lookup that finds the payment records it: the answer is nothing_due, with no history, account or fee read', async () => {
    const w = world();
    const first = await w.prepare('window-A-key');
    const landed = w.pay(first.body.xdr);
    w.reads();
    w.time.now = T0 + 9_000; // inside the interval of the look that prepared it: still not throttled
    const after = await w.prepare('window-A-key');
    expect([after.status, after.body.error, after.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(Object.keys(after.body)).not.toContain('xdr');
    expect(w.reads().made).toEqual(['transaction']);
    expect(w.db.attempts().map((a) => [a.state, a.ledger])).toEqual([['VERIFIED', landed.ledger]]);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
  });

  it('the database checks still refuse: a changed amount due, or a time limit that is no longer ahead, releases no bytes', async () => {
    const w = world();
    await w.prepare('window-A-key');
    w.db.event(w.project.eventId).poolSize = 3; // 9 XLM is due now; the stored payment is for 6
    w.reads();
    const changed = await w.prepare('window-A-key');
    expect([changed.status, changed.body.error, Object.keys(changed.body).includes('xdr')]).toEqual([409, 'funding_changed', false]);
    expect(w.reads().made).toEqual(['transaction']);

    const late = world();
    await late.prepare('window-A-key');
    late.reads();
    late.time.now = LIMIT; // the limit is reached by the server's clock: no longer the one-read answer
    const expired = await late.prepare('window-A-key');
    expect([expired.status, expired.body.error, Object.keys(expired.body).includes('xdr')]).toEqual([409, 'payment_expired', false]);
    expect(late.reads().made.length).toBeGreaterThan(1); // a look at the ledger, like any other prepare
    expect(late.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
  });
});

describe('(iii) any other prepare, and every reconcile, looks at the ledger at most once per project and wallet every 15 seconds', () => {
  /** A project that is already funded: every prepare for it is a look that ends in nothing_due. */
  function funded() {
    const w = world();
    w.db.event(w.project.eventId).fundedAtomic = XLM(6);
    return w;
  }

  it('a prepare that looks reads the account once, before anything else, also when it is then refused; the fee only when it builds', async () => {
    const refused = funded();
    expect((await refused.prepare('window-A-key')).body.error).toBe('nothing_due');
    const cost = refused.reads().made;
    expect([cost[0], cost.filter((method) => method === 'account').length, cost.includes('feeStats')]).toEqual(['account', 1, false]);
    // Held back by the pace: nothing at all, the account included.
    throttled(await refused.prepare('window-B-key'));
    expect(refused.reads()).toEqual({ made: [], float: 0, total: 0 });

    const built = world();
    expect((await built.prepare('window-A-key')).status).toBe(200);
    const made = built.reads().made;
    expect([made[0], made.filter((method) => method === 'account').length, made.filter((method) => method === 'feeStats').length, made.at(-1)])
      .toEqual(['account', 1, 1, 'feeStats']);
  });

  it('ten new prepare requests inside the interval cause the reads of one', async () => {
    const w = funded();
    const first = await w.prepare('window-A-key');
    expect([first.status, first.body.error]).toEqual([409, 'nothing_due']);
    const one = w.reads();
    expect(one.made.length).toBeGreaterThan(0);
    for (let i = 1; i < 10; i++) {
      w.time.now = T0 + i * 1_600; // up to 14.4 s later
      throttled(await w.prepare('window-' + i + '-key'));
    }
    expect(w.reads()).toEqual({ made: [], float: 0, total: 0 });
    // After the interval the next one looks again, and costs the same (less the first look's reading back).
    w.time.now = T0 + 15_000;
    const next = await w.prepare('window-B-key');
    expect([next.status, next.body.error]).toEqual([409, 'nothing_due']);
    expect(w.reads().made.length).toBeGreaterThan(0);
  });

  it('ten reconcile requests inside the interval cause the reads of one, and prepare and reconcile share the interval', async () => {
    const w = world();
    const first = await w.check();
    expect([first.status, first.body.recorded, first.body.attempt]).toEqual([200, 0, null]);
    expect(w.reads().made.length).toBeGreaterThan(0);
    for (let i = 1; i < 10; i++) {
      w.time.now = T0 + i * 1_600;
      throttled(i % 2 ? await w.check() : await w.check(w.project, 'window-A-key'));
    }
    // A prepare from a new window is a look too: the reconcile a moment ago was this project's look.
    throttled(await w.prepare('window-A-key'));
    expect(w.reads()).toEqual({ made: [], float: 0, total: 0 });
    expect(w.db.attempts().length).toBe(0);
    w.time.now = T0 + 15_000;
    expect((await w.prepare('window-A-key')).status).toBe(200);
    w.reads();
    // And the other way: the look that prepared it counts for a reconcile that follows at once.
    throttled(await w.check(w.project, 'window-B-key'));
    expect(w.reads().total).toBe(0);
  });

  it('answers 429 look_throttled with Retry-After in whole seconds and retryAfterSeconds, and releases nothing', async () => {
    const w = funded();
    await w.prepare('window-A-key');
    w.time.now = T0 + 1;
    throttled(await w.prepare('window-B-key'), 15);
    w.time.now = T0 + 5_000;
    throttled(await w.check(), 10);
    w.time.now = T0 + 14_001;
    throttled(await w.prepare('window-B-key'), 1);
    w.time.now = T0 + 14_999;
    const last = await w.prepare('window-B-key');
    throttled(last, 1);
    expect(last.body.message).toMatch(/try again in 1 second/);
    expect(JSON.stringify(last.body)).not.toMatch(/xdr|attempt|funding/);
    expect(w.db.attempts().length).toBe(0);
  });

  it('a server clock that stepped back does not hold the next look back for longer than the interval', async () => {
    const w = funded();
    expect((await w.prepare('window-A-key')).body.error).toBe('nothing_due');
    // The clock is set back a minute (a time correction): the last look now lies in the future.
    w.time.now = T0 - 60_000;
    const after = await w.prepare('window-B-key');
    expect([after.status, after.body.error]).toEqual([409, 'nothing_due']); // a look, not 75 seconds of 429
    // And the interval counts again from that look.
    w.time.now = T0 - 60_000 + 5_000;
    throttled(await w.prepare('window-C-key'), 10);
  });

  it('is per project and per wallet: a look for one project does not hold back another', async () => {
    const w = funded();
    const second = w.db.seedProject({ ownerWallet: w.owner });
    w.db.event(second.eventId).fundedAtomic = XLM(6);
    expect((await w.prepare('window-A-key')).body.error).toBe('nothing_due');
    expect((await w.prepare('window-A-key', second)).body.error).toBe('nothing_due');
    throttled(await w.prepare('window-A-key'));
    throttled(await w.prepare('window-A-key', second));
  });

  it('a continued backfill is not throttled: a request that ended in history_incomplete does not start the interval', async () => {
    const w = world();
    const friend = Keypair.random().publicKey();
    for (let i = 0; i < 4100; i++) w.horizon.land(payment({ from: w.owner, to: friend, memo: 'lunch', stroops: 1n }), { closedAtMs: T0 - 3_000_000 + i * 500 });
    const first = await w.prepare('window-A-key');
    expect([first.status, first.body.error]).toEqual([409, 'history_incomplete']);
    expect(w.reads().made.filter((method) => method === 'accountTransactions').length).toBe(10);
    // At once, from prepare and from reconcile alike: the reading goes on.
    const second = await w.check();
    expect([second.status, second.body.error]).toEqual([409, 'history_incomplete']);
    expect(w.reads().made.filter((method) => method === 'accountTransactions').length).toBe(10);
    const third = await w.prepare('window-A-key');
    expect(third.status).toBe(200); // the reading reached the present: this look counts
    w.reads();
    throttled(await w.check());
    expect(w.reads().total).toBe(0);
  });

  it('a look that could not read the ledger counts too, as the scan does: the next one waits', async () => {
    const w = world();
    w.horizon.faults.set('accountTransactions', () => { throw new HorizonUnavailableError(); });
    const down = await w.prepare('window-A-key');
    expect([down.status, down.body.error]).toEqual([502, 'horizon_unavailable']);
    w.horizon.faults.delete('accountTransactions');
    w.reads();
    throttled(await w.prepare('window-A-key'));
    expect(w.reads().total).toBe(0);
  });
});
