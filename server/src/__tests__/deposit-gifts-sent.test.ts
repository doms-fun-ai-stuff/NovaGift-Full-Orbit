import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';

// A Standard project (or a gift from the front page: both have a DIRECT ledger) whose gifts were all
// sent takes no more funding, as Studio itself says. A refund of what was not claimed makes the shortfall
// positive again and the project stays ACTIVE, so without this rule its sender would be offered a second
// payment for gifts that are already out, and the send would then answer success with no gift.
// All sent means: at least one recipient has a pass and none is without one. That is the state in which the
// send route has nothing left to send; while one recipient has no pass, a payment may still be needed and is
// still offered. Only OFFERING changes: a payment that lands anyway is found, counted once and refundable.
// The real session check, router and library with their production paces, on the in-memory database.

vi.hoisted(() => {
  process.env.JWT_SECRET = 'deposit-gifts-sent-test';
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

/** A Standard project of 6 XLM in all, ACTIVE; its recipients are what a test says (true: the gift was sent). */
function world(recipients: boolean[]) {
  const db = memoryDb();
  const horizon = fakeHorizon(db);
  const ownerKeys = Keypair.random();
  const owner = ownerKeys.publicKey();
  const project = db.seedProject({ ownerWallet: owner, kind: 'STANDARD', poolSize: 1, amountAtomic: XLM(6) });
  db.project(project.projectId).status = 'ACTIVE';
  db.event(project.eventId).eventType = 'DIRECT';
  db.raw().recipients.push(...recipients.map((sent, i) => ({ id: 'r' + i, projectId: project.projectId, claimPassId: sent ? 'pass-' + i : null })));
  horizon.fund(owner, '100.0000000');
  const time = { now: T0 };
  const app = express().use(express.json()).use('/api/qr', depositAttemptRouter({ db: db.client, horizon: horizon.reader, clock: () => time.now }));
  const session = 'Bearer ' + mintSession(owner);
  const prepare = (key: string) =>
    request(app).post('/api/qr/projects/' + project.projectId + '/deposits/prepare').set('Authorization', session).set('Idempotency-Key', key)
      .send({ expectedDueAtomic: XLM(6).toString() });
  const check = () => request(app).post('/api/qr/projects/' + project.projectId + '/deposits/reconcile').set('Authorization', session).send({});
  /** Every gift goes out, as the send route does it: each recipient without a pass gets one. */
  const sendAll = () => { db.raw().recipients.forEach((r, i) => { r.claimPassId ??= 'pass-' + i; }); };
  const reads = () => {
    const made = horizon.calls.map((c) => c.method);
    horizon.forget();
    const float = floatReads;
    floatReads = 0;
    return { made, float };
  };
  const sign = (xdr: string) => {
    const tx = TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction;
    tx.sign(ownerKeys);
    return tx;
  };
  return { db, horizon, project, owner, ownerKeys, time, prepare, check, sendAll, reads, sign };
}

/** The refusal: 409 not_eligible, reason gifts_sent, the server's time, and nothing of a transaction. */
const giftsSent = (answer: request.Response) => {
  expect([answer.status, answer.body.error, answer.body.reason]).toEqual([409, 'not_eligible', 'gifts_sent']);
  expect(Object.keys(answer.body).sort()).toEqual(['error', 'message', 'reason', 'serverTime']);
  expect(answer.body.message).toMatch(/^Gifts were sent, so this project takes no more funding\./);
  expect(answer.body.serverTime).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  expect(JSON.stringify(answer.body)).not.toMatch(/AAAA[A-Za-z0-9+/=]{40,}/);
};

describe('a project whose gifts were all sent is offered no more payments', () => {
  it('after a refund made the amount due again: 409 not_eligible (gifts_sent), no transaction, and not one ledger read', async () => {
    const w = world([true, true]);
    // Paid 6 XLM, sent, nobody claimed in time, all of it taken back: 6 XLM are "due" again.
    Object.assign(w.db.event(w.project.eventId), { fundedAtomic: XLM(6), refundedAtomic: XLM(6) });
    giftsSent(await w.prepare('window-A-key'));
    expect(w.reads()).toEqual({ made: [], float: 0 });
    expect([w.db.attempts().length, w.db.cursor(w.project.eventId)]).toEqual([0, undefined]); // nothing reserved, nothing looked at
  });

  it('none sent: a payment is offered', async () => {
    expect((await world([false, false]).prepare('window-A-key')).status).toBe(200);
  });

  it('some sent and one recipient still without a gift (no route makes this state; the row is written by hand): the payment is still needed, and still offered', async () => {
    const w = world([true, false]);
    const answer = await w.prepare('window-A-key');
    expect(answer.status).toBe(200);
    expect((await w.prepare('window-A-key')).body.xdr).toBe(answer.body.xdr); // also when the window asks again
  });

  it('no recipient at all is not "all sent": as before', async () => {
    expect((await world([]).prepare('window-A-key')).status).toBe(200);
  });

  it('a QR event is not affected, whatever its recipients say: it may be funded after its tickets exist', async () => {
    for (const eventType of ['POOL', 'ASSIGNED', 'CHECKIN']) {
      const w = world([true]);
      w.db.event(w.project.eventId).eventType = eventType;
      expect([eventType, (await w.prepare('window-A-key')).status]).toEqual([eventType, 200]);
    }
  });

  it('asking again once the gifts are out, with the wallet prompt still open, and another window: no bytes, no read; the reservation stays as it was', async () => {
    const w = world([false]);
    const first = await w.prepare('window-A-key');
    expect(first.status).toBe(200);
    const row = structuredClone(w.db.attempts()[0]);
    w.sendAll();
    w.reads();
    w.time.now = T0 + 30_000;
    for (const key of ['window-A-key', 'window-B-key']) { // the page's confirmation before it submits; a second window
      const again = await w.prepare(key);
      giftsSent(again);
      expect(again.text).not.toContain(first.body.xdr);
      expect(again.text).not.toContain(first.body.attempt.txHash);
    }
    expect(w.reads()).toEqual({ made: [], float: 0 });
    expect(w.db.attempts()).toEqual([row]);
  });

  it('the gifts go out while the preparing window waits for the lookup of its own hash: the stored bytes are not released', async () => {
    const w = world([false]);
    const first = await w.prepare('window-A-key');
    w.reads();
    w.horizon.before.set('transaction', () => {
      w.horizon.before.delete('transaction');
      w.sendAll();
    });
    const again = await w.prepare('window-A-key');
    giftsSent(again);
    expect(again.text).not.toContain(first.body.xdr);
    expect(w.reads().made).toEqual(['transaction']);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
  });

  it('the gifts go out while the request is reading the ledger: nothing is reserved', async () => {
    const w = world([false]);
    w.horizon.before.set('feeStats', () => {
      w.horizon.before.delete('feeStats');
      w.sendAll();
    });
    giftsSent(await w.prepare('window-A-key'));
    expect(w.db.attempts().length).toBe(0);
  });

  it('recording is unchanged: a payment that lands anyway is found by Check again, counted once and there to be refunded', async () => {
    const w = world([false]);
    const first = await w.prepare('window-A-key');
    w.sendAll();
    const landed = w.horizon.land(w.sign(first.body.xdr), { closedAtMs: T0 + 40_000 });
    w.time.now = T0 + 60_000;
    const checked = await w.check();
    expect([checked.status, checked.body.recorded, checked.body.attempt]).toEqual([200, 1, null]);
    expect(w.db.deposits().map((d) => [d.txHash, d.amountAtomic])).toEqual([[landed.hash, XLM(6)]]);
    expect(checked.body.funding).toMatchObject({ fundedAtomic: '60000000', refundedAtomic: '0', availableAtomic: '60000000' });
    // One made by hand as well, and still nothing is offered.
    const byHand = w.horizon.land(payment({ from: w.owner, to: distribution.publicKey(), memo: w.project.memo, stroops: XLM(1), signer: w.ownerKeys }), { closedAtMs: T0 + 61_000 });
    w.time.now = T0 + 80_000;
    expect((await w.check()).body.recorded).toBe(1);
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([landed.hash, byHand.hash]);
    giftsSent(await w.prepare('window-B-key'));
  });
});
