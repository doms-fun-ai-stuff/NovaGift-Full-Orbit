import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';

// serverTime: what this server's clock shows at the moment it answers, as an ISO 8601 UTC string. It is
// at the top level of reconcile's 200 answer and in the body of every refusal of prepare and of
// reconcile, beside error and message. The page words "how long ago" with it (a reservation whose time
// limit passed more than ten minutes ago) and decides nothing by it. The real session check, router
// and library on the in-memory database, with a clock the test moves.
//
// The 401 of the session check is not one of these refusals: requireAuth answers it before either
// route is reached, for every route alike, and it is left as it is.

vi.hoisted(() => {
  process.env.JWT_SECRET = 'deposit-server-time-test';
  return true;
});
vi.mock('../db/client.js', () => ({ prisma: {} }));

import { mintSession } from '../lib/jwt.js';
import { invalidateFloat } from '../lib/funding.js';
import { HISTORY_PAGE_BUDGET, HISTORY_PAGE_LIMIT } from '../lib/deposit-history.js';
import { depositAttemptRouter } from '../routes/deposit-attempts.js';
import { NETWORK, T0, XLM, fakeHorizon, memoryDb, payment, timeout } from './helpers/deposit-attempt-sim.js';

const distribution = Keypair.random();
const friend = Keypair.random().publicKey();
const iso = (ms: number) => new Date(ms).toISOString();

beforeEach(() => {
  invalidateFloat();
  vi.stubEnv('DISTRIBUTION_SECRET', distribution.secret());
  vi.stubEnv('NETWORK_PASSPHRASE', NETWORK);
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:9');
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in unit tests'); }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  invalidateFloat();
});

/** A draft owing 6 XLM and its owner's wallet (100 XLM unless told; null: no account at all). */
function world(options: { xlm?: string | null; paced?: boolean } = {}) {
  const db = memoryDb();
  const horizon = fakeHorizon(db);
  const ownerKeys = Keypair.random();
  const owner = ownerKeys.publicKey();
  const project = db.seedProject({ ownerWallet: owner });
  if (options.xlm !== null) horizon.fund(owner, options.xlm ?? '100.0000000');
  const time = { now: T0 };
  // paced: the look interval of production (15 seconds); otherwise it is switched off.
  const app = express().use(express.json()).use('/api/qr', depositAttemptRouter({
    db: db.client, horizon: horizon.reader, clock: () => time.now, ...(options.paced ? {} : { lookIntervalMs: 0 }),
  }));
  const send = (kind: 'prepare' | 'reconcile', ask: { wallet?: string | null; key?: string | null; projectId?: string; body?: unknown }) => {
    let call = request(app).post('/api/qr/projects/' + (ask.projectId ?? project.projectId) + '/deposits/' + kind);
    if (ask.wallet !== null) call = call.set('Authorization', 'Bearer ' + mintSession(ask.wallet ?? owner));
    if (ask.key !== null && ask.key !== undefined) call = call.set('Idempotency-Key', ask.key);
    return call.send(ask.body as object);
  };
  const prepare = (key: string | null = 'window-A-key', ask: { wallet?: string; projectId?: string; expectedDueAtomic?: bigint; body?: unknown } = {}) =>
    send('prepare', { ...ask, key, body: 'body' in ask ? ask.body : { expectedDueAtomic: (ask.expectedDueAtomic ?? XLM(6)).toString() } });
  const check = (ask: { wallet?: string; key?: string; projectId?: string } = {}) => send('reconcile', { ...ask, body: {} });
  /** The owner signs a prepared payment and the network applies it. */
  const pay = (xdr: string) => {
    const tx = TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction;
    tx.sign(ownerKeys);
    return horizon.land(tx);
  };
  /** More unrelated payments by the owner than one request reads. */
  const longHistory = () => {
    for (let i = 0; i < HISTORY_PAGE_BUDGET * HISTORY_PAGE_LIMIT + 1; i++) {
      horizon.land(payment({ from: owner, to: friend, memo: 'lunch', stroops: 1n }), { closedAtMs: T0 - 3_000_000 + i * 1_000 });
    }
  };
  /** A payment prepared by window A, paid, that no longer matches its project: the ledger has it, the rules refuse it. */
  const unmatched = async () => {
    const prepared = await prepare('window-A-key');
    pay(prepared.body.xdr);
    db.event(project.eventId).depositMemo = 'NG-CHANGED000';
    time.now = T0 + 126_000; // past the limit and its margin: the next request asks the ledger
  };
  return { db, horizon, project, owner, time, prepare, check, pay, longHistory, unmatched };
}

/** A refusal: its status and code, a message, the server's time at this moment, and never a transaction. */
const refused = (answer: request.Response, status: number, error: string, at: number) => {
  expect([answer.status, answer.body.error]).toEqual([status, error]);
  expect(typeof answer.body.message).toBe('string');
  expect([error, answer.body.serverTime]).toEqual([error, iso(at)]);
  expect(Object.keys(answer.body)).not.toContain('xdr');
};

describe('serverTime: the clock of the server at the moment of its answer', () => {
  it("is at the top level of reconcile's 200 answer, with or without a reservation to report", async () => {
    const w = world();
    w.time.now = T0 + 1_234;
    const nothing = await w.check();
    expect([nothing.status, nothing.body.attempt]).toEqual([200, null]);
    expect(Object.keys(nothing.body).sort()).toEqual(['attempt', 'funding', 'otherProjectId', 'recorded', 'serverTime']);
    expect(nothing.body.serverTime).toBe('2036-12-24T12:00:01.234Z');
    expect(nothing.body.serverTime).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);

    w.time.now = T0;
    const prepared = await w.prepare('window-A-key');
    expect([prepared.status, prepared.body.attempt.validUntil]).toEqual([200, iso(T0 + 120_000)]);
    // The clock read is the one of the answer, not of the request's arrival: it moves while the ledger is read.
    w.time.now = T0 + 119_000;
    w.horizon.before.set('accountTransactions', () => { w.time.now = T0 + 720_500; });
    const late = await w.check({ key: 'window-B-key' });
    expect([late.status, late.body.serverTime]).toEqual([200, iso(T0 + 720_500)]);
    // What the page words with it: this reservation's limit passed ten minutes ago, by the same clock as pastLimit.
    expect(late.body.attempt).toMatchObject({ state: 'PREPARED', validUntil: iso(T0 + 120_000), pastLimit: true });
    expect(Date.parse(late.body.serverTime) - Date.parse(late.body.attempt.validUntil)).toBe(600_500);
  });

  it('is in every refusal of prepare, beside error and message', async () => {
    // 409 funding_in_progress: another window's reservation, and this wallet's reservation for another project.
    const held = world();
    expect((await held.prepare('window-A-key')).status).toBe(200);
    held.time.now = T0 + 1_234;
    const second = await held.prepare('window-B-key');
    refused(second, 409, 'funding_in_progress', T0 + 1_234);
    expect(Object.keys(second.body).sort()).toEqual(['attempt', 'error', 'message', 'serverTime']);
    const elsewhere = held.db.seedProject({ ownerWallet: held.owner });
    held.time.now = T0 + 2_345;
    const other = await held.prepare('window-A-key', { projectId: elsewhere.projectId });
    refused(other, 409, 'funding_in_progress', T0 + 2_345);
    expect(other.body.otherProjectId).toBe(held.project.projectId);
    // 409 payment_expired: the preparing window after its limit, while no ledger has yet proven it over.
    held.time.now = T0 + 121_000;
    refused(await held.prepare('window-A-key'), 409, 'payment_expired', T0 + 121_000);

    // 409 funding_changed and nothing_due.
    const due = world();
    due.time.now = T0 + 3_456;
    refused(await due.prepare('window-A-key', { expectedDueAtomic: XLM(5) }), 409, 'funding_changed', T0 + 3_456);
    due.db.event(due.project.eventId).fundedAtomic = XLM(6);
    due.time.now = T0 + 4_567;
    refused(await due.prepare('window-A-key'), 409, 'nothing_due', T0 + 4_567);

    // 422 account_not_found and insufficient_xlm.
    refused(await world({ xlm: null }).prepare(), 422, 'account_not_found', T0);
    refused(await world({ xlm: '3.0000000' }).prepare(), 422, 'insufficient_xlm', T0);

    // 409 history_incomplete and history_unreachable; the time is the answer's, not the arrival's.
    const slow = world();
    slow.longHistory();
    refused(await slow.prepare(), 409, 'history_incomplete', T0);
    const trimmed = world();
    trimmed.horizon.faults.set('accountTransactions', () => {
      trimmed.time.now = T0 + 7_000;
      return 'gone';
    });
    refused(await trimmed.prepare(), 409, 'history_unreachable', T0 + 7_000);

    // 502 horizon_unavailable and attempt_unverifiable.
    const down = world();
    down.horizon.faults.set('accountTransactions', timeout);
    refused(await down.prepare(), 502, 'horizon_unavailable', T0);
    const odd = world();
    await odd.unmatched();
    refused(await odd.prepare('window-B-key'), 502, 'attempt_unverifiable', T0 + 126_000);

    // 429 look_throttled.
    const paced = world({ paced: true });
    refused(await paced.prepare('window-A-key', { expectedDueAtomic: XLM(5) }), 409, 'funding_changed', T0);
    paced.time.now = T0 + 4_000;
    const soon = await paced.prepare('window-A-key', { expectedDueAtomic: XLM(5) });
    refused(soon, 429, 'look_throttled', T0 + 4_000);
    expect(Object.keys(soon.body).sort()).toEqual(['error', 'message', 'retryAfterSeconds', 'serverTime']);

    // 404 project_not_found: the draft is deleted while the request is at work.
    const racing = world();
    racing.horizon.before.set('feeStats', () => {
      racing.horizon.before.delete('feeStats');
      racing.db.deleteDraft(racing.project.projectId);
    });
    refused(await racing.prepare(), 404, 'project_not_found', T0);
  });

  it('is in every refusal of reconcile, beside error and message', async () => {
    const slow = world();
    slow.longHistory();
    slow.time.now = T0 + 1_111;
    const incomplete = await slow.check();
    refused(incomplete, 409, 'history_incomplete', T0 + 1_111);
    expect(Object.keys(incomplete.body).sort()).toEqual(['error', 'message', 'serverTime']);

    const trimmed = world();
    trimmed.horizon.faults.set('accountTransactions', () => 'gone');
    refused(await trimmed.check(), 409, 'history_unreachable', T0);

    const down = world();
    down.horizon.faults.set('accountTransactions', () => {
      down.time.now = T0 + 9_000;
      return timeout();
    });
    refused(await down.check(), 502, 'horizon_unavailable', T0 + 9_000);

    const odd = world();
    await odd.unmatched();
    refused(await odd.check(), 502, 'attempt_unverifiable', T0 + 126_000);

    const paced = world({ paced: true });
    expect((await paced.check()).status).toBe(200);
    paced.time.now = T0 + 14_000;
    refused(await paced.check(), 429, 'look_throttled', T0 + 14_000);

    const racing = world();
    racing.horizon.before.set('root', () => {
      racing.horizon.before.delete('root');
      racing.db.deleteDraft(racing.project.projectId);
    });
    refused(await racing.check(), 404, 'project_not_found', T0);
  });

  it('is in the refusals the two routes make before the reservation is asked, and in their 500', async () => {
    const stranger = Keypair.random().publicKey();
    for (const kind of ['prepare', 'check'] as const) {
      const w = world();
      w.time.now = T0 + 5_555;
      const ask = (options: { wallet?: string; projectId?: string; key?: string | null; body?: unknown } = {}) =>
        kind === 'prepare'
          ? w.prepare(options.key === undefined ? 'window-A-key' : options.key, options)
          : w.check({ ...options, key: options.key ?? undefined });
      refused(await ask({ projectId: 'cnoprojectwiththisid00000' }), 404, 'project_not_found', T0 + 5_555);
      refused(await ask({ wallet: stranger }), 403, 'forbidden', T0 + 5_555);
      refused(await ask({ key: 'short-7' }), 400, 'invalid_idempotency_key', T0 + 5_555);
      if (kind === 'prepare') {
        refused(await ask({ key: null }), 400, 'invalid_idempotency_key', T0 + 5_555);
        const badBody = await ask({ body: { expectedDueAtomic: '0' } });
        expect([badBody.status, typeof badBody.body.error, typeof badBody.body.message, badBody.body.serverTime])
          .toEqual([400, 'string', 'string', iso(T0 + 5_555)]);
      }
      const bare = w.db.seedProject({ ownerWallet: w.owner });
      w.db.raw().events = w.db.raw().events.filter((event) => event.id !== bare.eventId);
      refused(await ask({ projectId: bare.projectId }), 400, 'not_qr_event', T0 + 5_555);

      // 500: something unexpected fails; no detail, and the time all the same.
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      w.horizon.land(payment({ from: w.owner, to: friend, stroops: 1n }), { closedAtMs: T0 - 600_000 }); // a position is stored only on a record
      if (kind === 'prepare') w.db.hooks.failAttemptInsert = new Error('connection reset by peer at 10.0.0.7');
      else w.db.hooks.failCursorUpsert = new Error('connection reset by peer at 10.0.0.7');
      const failed = await ask();
      expect([failed.status, failed.body]).toEqual([500, {
        error: 'internal_server_error', message: 'Something went wrong on our side. Please try again.', serverTime: iso(T0 + 5_555),
      }]);
      expect(logged).toHaveBeenCalledTimes(1);
      logged.mockRestore();

      vi.stubEnv('DISTRIBUTION_SECRET', '');
      refused(await ask(), 503, 'distribution_not_configured', T0 + 5_555);
      vi.stubEnv('DISTRIBUTION_SECRET', distribution.secret());
      expect(w.db.attempts().length).toBe(0);
    }
  });

  it("is at the top level of prepare's 200 answer too, at the first release and when the same bytes are released again", async () => {
    const w = world();
    w.time.now = T0 + 250;
    const prepared = await w.prepare('window-A-key');
    expect(prepared.status).toBe(200);
    expect(Object.keys(prepared.body).sort()).toEqual(['attempt', 'deposit', 'funding', 'horizonUrl', 'networkPassphrase', 'serverTime', 'xdr']);
    expect(prepared.body.serverTime).toBe(iso(T0 + 250));
    expect(prepared.body.serverTime).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    // The page can tell how much of the time limit is left before it opens a wallet prompt.
    expect(Date.parse(prepared.body.attempt.validUntil) - Date.parse(prepared.body.serverTime)).toBe(119_750);

    // The same window asks again with one second left. The transaction is still released: this same call is
    // the confirmation before submitting, and a late approval must still be confirmable. Only the time moved.
    w.time.now = T0 + 119_000;
    const again = await w.prepare('window-A-key');
    expect([again.status, again.body.xdr, again.body.attempt.txHash]).toEqual([200, prepared.body.xdr, prepared.body.attempt.txHash]);
    expect(again.body.serverTime).toBe(iso(T0 + 119_000));
    expect(Date.parse(again.body.attempt.validUntil) - Date.parse(again.body.serverTime)).toBe(1_000);
    expect({ ...again.body, serverTime: null }).toEqual({ ...prepared.body, serverTime: null });
  });
});

describe('N6 · a fast device requests a second approval', () => {
  it('replays only the same payment, even after reload, until the ledger proves expiry', async () => {
    const w = world({ paced: true });
    const first = await w.prepare();
    expect(first.status).toBe(200);
    w.time.now = T0 + 20_000;
    w.horizon.faults.set('accountTransactions', timeout);
    refused(await w.check({ key: 'window-A-key' }), 502, 'horizon_unavailable', w.time.now);
    w.horizon.faults.clear();
    w.time.now += 16_000;
    // Reload normally retains the tab key. Even if it wasn't retained, no second payment is released.
    for (const key of ['window-A-key', 'window-A-key', 'fresh-after-reload']) {
      const again = await w.prepare(key);
      if (key === 'fresh-after-reload') refused(again, 409, 'funding_in_progress', w.time.now);
      else {
        expect(again.status).toBe(200);
        expect(again.body.xdr === first.body.xdr).toBe(true);
      }
      w.time.now += 16_000;
    }
    expect(w.db.attempts()).toHaveLength(1);
    w.time.now = T0 + 150_000;
    w.horizon.closeLedger(T0 + 125_000);
    refused(await w.prepare(), 409, 'payment_expired', w.time.now);
    w.time.now += 16_000;
    refused(await w.prepare('fresh-after-reload'), 409, 'funding_in_progress', w.time.now);
    w.time.now += 16_000;
    w.horizon.closeLedger(T0 + 126_000);
    const replacement = await w.prepare();
    expect(replacement.status).toBe(200);
    expect(replacement.body.attempt.txHash).not.toBe(first.body.attempt.txHash);
    expect(w.db.attempts().map(a => a.state)).toEqual(['EXPIRED', 'PREPARED']);
  });

  it.each(['window-A-key', 'fresh-after-reload'])('finds the approved deposit without its receipt and refuses another for %s', async key => {
    const w = world({ paced: true });
    const first = await w.prepare();
    w.pay(first.body.xdr);
    w.time.now += 20_000;
    refused(await w.prepare(key), 409, 'nothing_due', w.time.now);
    expect(w.db.deposits().map(d => d.amountAtomic)).toEqual([XLM(6)]);
  });
});
