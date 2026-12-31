import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import { Keypair, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';

// An event its organizer has ended is offered no more payments. "Ended" is the state from which the
// refund route lets the unspent money be taken back: the project's status ENDED, set when the host
// presses End (not the end time, and not the end of the grace period: there the status is still ACTIVE,
// the refund is still refused, and a payment is still offered).
// Only OFFERING changes: deposits/prepare, also when the preparing window asks again after its wallet
// answered, refuses 409 not_eligible with no transaction and no ledger read. RECORDING does not change:
// a payment that lands after the end is found, counted once and is there to be refunded; "Check again"
// works as before; and a reservation that exists when the event ends is ended by the ledger's proof
// only. The real session check, router and library with their production paces, on the in-memory
// database; every read is counted.

vi.hoisted(() => {
  process.env.JWT_SECRET = 'deposit-ended-event-test';
  return true;
});
vi.mock('../db/client.js', () => ({ prisma: {} }));

import { mintSession } from '../lib/jwt.js';
import { invalidateFloat } from '../lib/funding.js';
import { depositAttemptRouter } from '../routes/deposit-attempts.js';
import { NETWORK, T0, XLM, fakeHorizon, memoryDb, payment } from './helpers/deposit-attempt-sim.js';

const distribution = Keypair.random();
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
  db.project(project.projectId).status = 'ACTIVE';
  horizon.fund(owner, '100.0000000');
  const time = { now: T0 };
  const app = express().use(express.json()).use('/api/qr', depositAttemptRouter({ db: db.client, horizon: horizon.reader, clock: () => time.now }));
  const session = 'Bearer ' + mintSession(owner);
  const prepare = (key: string, target = project) =>
    request(app).post('/api/qr/projects/' + target.projectId + '/deposits/prepare').set('Authorization', session).set('Idempotency-Key', key)
      .send({ expectedDueAtomic: XLM(6).toString() });
  const check = (key?: string, target = project) => {
    const call = request(app).post('/api/qr/projects/' + target.projectId + '/deposits/reconcile').set('Authorization', session);
    return (key ? call.set('Idempotency-Key', key) : call).send({});
  };
  /** The host presses End: the project's status becomes ENDED, as POST /projects/:id/end sets it. */
  const end = (target = project) => { db.project(target.projectId).status = 'ENDED'; };
  const reads = () => {
    const made = horizon.calls.map((c) => c.method);
    horizon.forget();
    const float = floatReads;
    floatReads = 0;
    return { made, float, total: made.length + float };
  };
  const sign = (xdr: string) => {
    const tx = TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction;
    tx.sign(ownerKeys);
    return tx;
  };
  return { db, horizon, project, owner, ownerKeys, time, prepare, check, end, reads, sign };
}

/** The refusal: 409 not_eligible, a reason the page can word, the server's time, and nothing of a transaction. */
const notOffered = (answer: request.Response) => {
  expect([answer.status, answer.body.error, answer.body.reason]).toEqual([409, 'not_eligible', 'event_ended']);
  expect(Object.keys(answer.body).sort()).toEqual(['error', 'message', 'reason', 'serverTime']);
  expect(typeof answer.body.message).toBe('string');
  expect(answer.body.serverTime).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  expect(JSON.stringify(answer.body)).not.toMatch(/AAAA[A-Za-z0-9+/=]{40,}/);
};

describe('an event its organizer has ended is offered no more payments', () => {
  it('prepare after the end: 409 not_eligible, no transaction, and not one ledger read', async () => {
    const w = world();
    w.end();
    notOffered(await w.prepare('window-A-key'));
    expect(w.reads()).toEqual({ made: [], float: 0, total: 0 });
    expect([w.db.attempts().length, w.db.cursor(w.project.eventId)]).toEqual([0, undefined]); // nothing reserved, nothing looked at
  });

  it('the refusal comes in front of the look, its pace, and the lookup of a reservation in the way', async () => {
    const w = world();
    const first = await w.prepare('window-A-key');
    expect(first.status).toBe(200);
    w.end();
    w.reads();
    w.time.now = T0 + 1_000;
    // Another window: without the end it would cost the lookup of the first window's hash and answer funding_in_progress.
    notOffered(await w.prepare('window-B-key'));
    // After the reservation's limit it would be a look, and the pace of looks would answer 429.
    w.time.now = T0 + 126_000;
    expect((await w.check()).status).toBe(200);
    w.reads();
    notOffered(await w.prepare('window-B-key'));
    expect(w.reads()).toEqual({ made: [], float: 0, total: 0 });
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
  });

  it('asking again after the end, with the wallet prompt still open: no bytes, no read; the reservation stays, for only the ledger ends it', async () => {
    const w = world();
    const first = await w.prepare('window-A-key');
    expect(first.status).toBe(200);
    const row = structuredClone(w.db.attempts()[0]);
    w.end(); // the host ends the event while the wallet is still asking
    w.reads();
    w.time.now = T0 + 30_000;
    const again = await w.prepare('window-A-key'); // the page's confirmation before it submits
    notOffered(again);
    expect(again.text).not.toContain(first.body.xdr);
    expect(again.text).not.toContain(first.body.attempt.txHash);
    expect(w.reads()).toEqual({ made: [], float: 0, total: 0 });
    // Ending the event ended no reservation: it is as it was stored.
    expect(w.db.attempts()).toEqual([row]);
    w.time.now = T0 + 600_000; // nor does the server's clock
    notOffered(await w.prepare('window-A-key'));
    expect(w.db.attempts().map((a) => [a.state, a.resolvedAt])).toEqual([['PREPARED', null]]);
  });

  it('the transaction submitted anyway inside its limit lands, is counted once, and is there to be refunded; Check again works after the end', async () => {
    const w = world();
    const first = await w.prepare('window-A-key');
    w.end();
    // The wallet submits by itself: the prompt was open, and the transaction was valid.
    const landed = w.horizon.land(w.sign(first.body.xdr), { closedAtMs: T0 + 40_000 });
    w.time.now = T0 + 60_000;
    const checked = await w.check('window-A-key');
    expect([checked.status, checked.body.recorded, checked.body.attempt]).toEqual([200, 1, null]);
    expect(w.db.deposits().map((d) => [d.eventId, d.txHash, d.amountAtomic])).toEqual([[w.project.eventId, landed.hash, XLM(6)]]);
    expect(w.db.attempts().map((a) => [a.state, a.ledger])).toEqual([['VERIFIED', landed.ledger]]);
    // Counted once: the whole 6 XLM is funded, unspent, and what the refund of an ended event takes back.
    expect(checked.body.funding).toMatchObject({ fundedAtomic: '60000000', paidAtomic: '0', refundedAtomic: '0', availableAtomic: '60000000', shortfallAtomic: '0' });
    w.time.now = T0 + 80_000;
    const again = await w.check();
    expect([again.status, again.body.recorded, again.body.funding.fundedAtomic]).toEqual([200, 0, '60000000']);
    expect(w.db.deposits().length).toBe(1);
    // And still nothing more is offered.
    notOffered(await w.prepare('window-B-key'));
  });

  it('a payment made by hand after the end is found by Check again and counted once: recording does not ask whether the event has ended', async () => {
    const w = world();
    w.end();
    const byHand = w.horizon.land(
      payment({ from: w.owner, to: distribution.publicKey(), memo: w.project.memo, stroops: XLM(2), signer: w.ownerKeys }), { closedAtMs: T0 - 60_000 });
    const checked = await w.check();
    expect([checked.status, checked.body.recorded, checked.body.funding.fundedAtomic]).toEqual([200, 1, '20000000']);
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([byHand.hash]);
    notOffered(await w.prepare('window-A-key'));
  });

  it('a reservation that exists when the event ends is still settled by the proof: over once a ledger closed after its limit', async () => {
    const w = world();
    await w.prepare('window-A-key');
    w.end();
    w.horizon.closeLedger(T0 + 126_000);
    w.time.now = T0 + 127_000;
    const checked = await w.check();
    expect([checked.status, checked.body.attempt, checked.body.recorded]).toEqual([200, null, 0]);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['EXPIRED']);
  });

  it('the event ends while the preparing window waits for the lookup of its own hash: the stored bytes are not released', async () => {
    const w = world();
    const first = await w.prepare('window-A-key');
    expect(first.status).toBe(200);
    const row = structuredClone(w.db.attempts()[0]);
    w.reads();
    w.time.now = T0 + 30_000;
    // The status was read and was ACTIVE; the End is committed while Horizon holds the one lookup back.
    w.horizon.before.set('transaction', () => {
      w.horizon.before.delete('transaction');
      w.end();
    });
    const again = await w.prepare('window-A-key');
    notOffered(again);
    expect(again.text).not.toContain(first.body.xdr);
    expect(again.text).not.toContain(first.body.attempt.txHash);
    expect(w.reads().made).toEqual(['transaction']); // no read more than before
    expect(w.db.attempts()).toEqual([row]);
  });

  it('the same after a whole look, when another request with the same key reserved meanwhile: the stored bytes are not released', async () => {
    const w = world();
    const app = express().use(express.json()).use('/api/qr', depositAttemptRouter({ db: w.db.client, horizon: w.horizon.reader, clock: () => w.time.now, lookIntervalMs: 0 }));
    const ask = () => request(app).post('/api/qr/projects/' + w.project.projectId + '/deposits/prepare')
      .set('Authorization', 'Bearer ' + mintSession(w.owner)).set('Idempotency-Key', 'window-A-key').send({ expectedDueAtomic: XLM(6).toString() });
    let first: request.Response | undefined;
    w.horizon.before.set('newestLedger', async () => {
      w.horizon.before.delete('newestLedger');
      first = await ask(); // the same window through another server process
      w.end();
    });
    const second = await ask();
    expect(first?.status).toBe(200);
    notOffered(second);
    expect(second.text).not.toContain(first?.body.xdr);
  });

  it('the event ends while the request is reading the ledger: nothing is reserved for it', async () => {
    const w = world();
    w.horizon.before.set('feeStats', () => {
      w.horizon.before.delete('feeStats');
      w.end();
    });
    notOffered(await w.prepare('window-A-key'));
    expect(w.db.attempts().length).toBe(0);
  });
});

describe('"ended" is the refund route\'s condition and nothing else', () => {
  it('past its end time and its grace period, with End not pressed, a payment is still offered (as the refund is still refused)', async () => {
    const w = world();
    Object.assign(w.db.event(w.project.eventId), { startAt: new Date(T0 - 7_200_000), endAt: new Date(T0 - 3_600_000), graceMinutes: 5 });
    expect(w.db.project(w.project.projectId).status).toBe('ACTIVE');
    expect((await w.prepare('window-A-key')).status).toBe(200);
  });

  it('a draft, an active event, and a STANDARD project are offered a payment as before', async () => {
    for (const fields of [{ status: 'DRAFT' }, { status: 'ACTIVE' }, { status: 'ACTIVE', kind: 'STANDARD' }, { status: 'FUNDED', kind: 'STANDARD' }]) {
      const w = world();
      Object.assign(w.db.project(w.project.projectId), fields);
      expect([fields, (await w.prepare('window-A-key')).status]).toEqual([fields, 200]);
    }
  });

  it('the refund route still asks for exactly that state (if it ever asks for another, this rule must follow it)', () => {
    const qr = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'routes', 'qr.ts'), 'utf8');
    const refund = qr.slice(qr.indexOf("router.post('/projects/:id/refund'"), qr.indexOf("router.get('/projects/:id/funding'"));
    expect(refund).toContain("if (project.kind !== 'STANDARD' && project.status !== 'ENDED') {");
    expect(refund).toContain("'project_still_active'");
    expect(refund).not.toMatch(/endAt|graceMinutes|getEventWindowStatus/); // no clock in it
  });
});
