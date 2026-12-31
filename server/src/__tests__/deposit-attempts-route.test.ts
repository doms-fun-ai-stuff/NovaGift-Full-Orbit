import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair, TransactionBuilder, type Operation, type Transaction } from '@stellar/stellar-sdk';

// POST /api/qr/projects/:id/deposits/prepare over HTTP: who may ask, what a request must carry, and
// that only a 200 answer ever holds a transaction. The real session check (requireAuth), router and
// library run against an in-memory database and a substituted Horizon reader.

const ADMIN = vi.hoisted(() => {
  process.env.JWT_SECRET = 'deposit-attempts-route-test';
  // An administrator's wallet, as requireAuth reads it when it loads.
  process.env.ADMIN_WALLETS = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';
  return process.env.ADMIN_WALLETS;
});
// The router's default client is never used here: every app below is given the in-memory one.
vi.mock('../db/client.js', () => ({ prisma: {} }));

import { mintSession } from '../lib/jwt.js';
import { HorizonUnavailableError, invalidateFloat } from '../lib/funding.js';
import depositAttemptRoutes, { depositAttemptRouter } from '../routes/deposit-attempts.js';
import { NETWORK, T0, XLM, fakeHorizon, memoryDb } from './helpers/deposit-attempt-sim.js';

const ownerKeys = Keypair.random();
const owner = ownerKeys.publicKey();
const stranger = Keypair.random().publicKey();
const distribution = Keypair.random();
const KEY_A = 'window-A-0001';
const KEY_B = 'window-B-0002';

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

function world() {
  const db = memoryDb();
  const horizon = fakeHorizon(db);
  const project = db.seedProject({ ownerWallet: owner });
  horizon.fund(owner, '100.0000000');
  const app = express().use(express.json()).use('/api/qr', depositAttemptRouter({ db: db.client, horizon: horizon.reader, clock: () => T0, lookIntervalMs: 0 }));
  const path = (projectId = project.projectId) => '/api/qr/projects/' + projectId + '/deposits/prepare';
  /** A prepare request from this wallet (null: no session at all). */
  const ask = (wallet: string | null, options: { key?: string | null; body?: unknown; projectId?: string } = {}) => {
    let call = request(app).post(path(options.projectId));
    if (wallet !== null) call = call.set('Authorization', 'Bearer ' + mintSession(wallet));
    if (options.key !== null) call = call.set('Idempotency-Key', options.key ?? KEY_A);
    return call.send((options.body ?? { expectedDueAtomic: XLM(6).toString() }) as object);
  };
  return { db, horizon, project, app, path, ask };
}

/** Nothing of a reservation: no transaction, no attempt, no pointer to another project. */
const showsNothing = (body: Record<string, unknown>) => {
  for (const field of ['xdr', 'attempt', 'otherProjectId', 'deposit', 'funding']) expect(Object.keys(body)).not.toContain(field);
};

describe('POST /api/qr/projects/:id/deposits/prepare', () => {
  it('gives the owner the reserved payment, the same bytes for the same Idempotency-Key, and no transaction for another key', async () => {
    const w = world();
    const first = await w.ask(owner, { key: KEY_A });
    expect(first.status).toBe(200);
    expect(Object.keys(first.body).sort()).toEqual(['attempt', 'deposit', 'funding', 'horizonUrl', 'networkPassphrase', 'serverTime', 'xdr']);
    expect(first.body.attempt).toEqual({
      id: w.db.attempts()[0].id, kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', txHash: w.db.attempts()[0].txHash,
      amountAtomic: '60000000', validUntil: new Date(T0 + 120_000).toISOString(),
    });
    const tx = TransactionBuilder.fromXDR(first.body.xdr, NETWORK) as Transaction;
    const payment = tx.operations[0] as Operation.Payment;
    expect([tx.source, tx.operations.length, payment.destination, payment.amount, tx.hash().toString('hex')])
      .toEqual([owner, 1, distribution.publicKey(), '6.0000000', first.body.attempt.txHash]);
    expect(first.body.deposit).toEqual({
      destination: distribution.publicKey(), memo: w.project.memo, memoType: 'text', amountAtomic: '60000000', networkFeeAtomic: '100',
    });
    expect([first.body.networkPassphrase, first.body.horizonUrl]).toEqual([NETWORK, 'http://127.0.0.1:9']);

    const again = await w.ask(owner, { key: KEY_A });
    expect([again.status, again.body.xdr]).toEqual([200, first.body.xdr]);

    const second = await w.ask(owner, { key: KEY_B });
    expect([second.status, second.body.error]).toEqual([409, 'funding_in_progress']);
    expect(typeof second.body.message).toBe('string');
    expect(Object.keys(second.body)).not.toContain('xdr');
    expect(second.text).not.toContain(first.body.xdr);
    expect(w.db.attempts().length).toBe(1);
  });

  it('the answer says what the browser checks the transaction against: the fee, the time bounds and the network', async () => {
    const w = world();
    w.horizon.chain.baseFee = '250'; // the network base fee of the last ledger
    const answer = await w.ask(owner, { key: KEY_A });
    expect(answer.status).toBe(200);
    const tx = TransactionBuilder.fromXDR(answer.body.xdr, answer.body.networkPassphrase) as Transaction;
    // The fee is the network base fee, and deposit.networkFeeAtomic is that fee: never more.
    expect([tx.fee, answer.body.deposit.networkFeeAtomic]).toEqual(['250', '250']);
    expect(BigInt(tx.fee) <= BigInt(answer.body.deposit.networkFeeAtomic)).toBe(true);
    // validUntil is the transaction's maxTime; minTime is 0.
    expect(tx.timeBounds?.minTime).toBe('0');
    expect(Number(tx.timeBounds?.maxTime) * 1000).toBe(Date.parse(answer.body.attempt.validUntil));
    expect(new Date(Number(tx.timeBounds?.maxTime) * 1000).toISOString()).toBe(answer.body.attempt.validUntil);
    // The network: the one the transaction was built for, the same as the funding's.
    expect(answer.body.networkPassphrase).toBe(NETWORK);
    expect(answer.body.funding.deposit.networkPassphrase).toBe(answer.body.networkPassphrase);
    expect(tx.hash().toString('hex')).toBe(answer.body.attempt.txHash); // the hash under that passphrase
  });

  it('refuses an owner whose wallet IS the distribution account, before anything is reserved: a payment to itself moves nothing and costs a fee', async () => {
    const w = world();
    vi.stubEnv('DISTRIBUTION_SECRET', ownerKeys.secret());
    for (const key of [KEY_A, KEY_B]) {
      const refused = await w.ask(owner, { key });
      expect([refused.status, refused.body.error, refused.body.reason]).toEqual([409, 'not_eligible', 'distribution_wallet']);
      expect(Object.keys(refused.body).sort()).toEqual(['error', 'message', 'reason', 'serverTime']);
    }
    expect([w.horizon.calls.length, w.db.attempts().length]).toEqual([0, 0]);
    // Recording is unchanged: Check again still looks (and the deposit rules refuse a payment to itself, as they always did).
    const check = await request(w.app).post('/api/qr/projects/' + w.project.projectId + '/deposits/reconcile').set('Authorization', 'Bearer ' + mintSession(owner)).send({});
    expect([check.status, check.body.recorded]).toEqual([200, 0]);
  });

  it('refuses an administrator and another wallet: only the wallet that owns the project is the source of its payment', async () => {
    const w = world();
    for (const wallet of [ADMIN, stranger]) {
      const refused = await w.ask(wallet);
      expect([refused.status, refused.body.error]).toEqual([403, 'forbidden']);
      showsNothing(refused.body);
    }
    // A project without an owner belongs to no wallet.
    const orphan = w.db.seedProject({ ownerWallet: null });
    for (const wallet of [ADMIN, stranger, owner]) {
      expect((await w.ask(wallet, { projectId: orphan.projectId })).status).toBe(403);
    }
    expect(w.db.attempts().length).toBe(0);
    expect(w.horizon.calls.length).toBe(0);

    // An administrator's own project is theirs like anyone's.
    const own = w.db.seedProject({ ownerWallet: ADMIN });
    w.horizon.fund(ADMIN, '100.0000000');
    expect((await w.ask(ADMIN, { projectId: own.projectId })).status).toBe(200);
  });

  it('a guest answer never contains an attempt: without a session, or from another wallet, nothing of a reservation is shown', async () => {
    const w = world();
    const prepared = await w.ask(owner, { key: KEY_A });
    expect(prepared.status).toBe(200);
    w.horizon.forget();

    const noSession = await w.ask(null);
    expect([noSession.status, noSession.body.error]).toEqual([401, 'missing_token']);
    const badSession = await request(w.app).post(w.path()).set('Authorization', 'Bearer not-a-session').set('Idempotency-Key', KEY_A).send({ expectedDueAtomic: '60000000' });
    expect([badSession.status, badSession.body.error]).toEqual([401, 'invalid_token']);
    const otherWallet = await w.ask(stranger, { key: KEY_A }); // even with the preparing window's key
    const administrator = await w.ask(ADMIN, { key: KEY_A });
    expect([otherWallet.status, administrator.status]).toEqual([403, 403]);

    for (const answer of [noSession, badSession, otherWallet, administrator]) {
      showsNothing(answer.body);
      expect(answer.text).not.toContain(prepared.body.xdr);
      expect(answer.text).not.toContain(prepared.body.attempt.txHash);
      expect(answer.text).not.toContain(prepared.body.attempt.id);
    }
    // None of them made the server look anything up for them, or changed the reservation.
    expect(w.horizon.calls.length).toBe(0);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
  });

  it('answers 404, 400 and 503 as the other deposit routes do', async () => {
    const w = world();
    const missing = await w.ask(owner, { projectId: 'cnoprojectwiththisid00000' });
    expect([missing.status, missing.body]).toEqual([404, { error: 'project_not_found', message: 'Project not found', serverTime: new Date(T0).toISOString() }]);
    // The same for an administrator, and for a stranger: a missing project is 404 for everyone.
    expect((await w.ask(stranger, { projectId: 'cnoprojectwiththisid00000' })).status).toBe(404);

    const bare = w.db.seedProject({ ownerWallet: owner });
    w.db.raw().events = w.db.raw().events.filter((event) => event.id !== bare.eventId);
    const noEvent = await w.ask(owner, { projectId: bare.projectId });
    expect([noEvent.status, noEvent.body.error]).toEqual([400, 'not_qr_event']);

    vi.stubEnv('DISTRIBUTION_SECRET', '');
    const closed = await w.ask(owner);
    expect([closed.status, closed.body.error]).toEqual([503, 'distribution_not_configured']);
    for (const answer of [missing, noEvent, closed]) expect(typeof answer.body.message).toBe('string');
    expect(w.db.attempts().length).toBe(0);
    expect(w.horizon.calls.length).toBe(0);
  });

  it('requires an Idempotency-Key header of 8 to 128 safe characters', async () => {
    const w = world();
    for (const key of [null, 'short-7', 'has a space in it', 'semi;colon-key', 'k'.repeat(129), 'clé-française-1']) {
      const refused = await w.ask(owner, { key });
      expect([key, refused.status, refused.body.error]).toEqual([key, 400, 'invalid_idempotency_key']);
      expect(typeof refused.body.message).toBe('string');
      showsNothing(refused.body);
    }
    expect(w.db.attempts().length).toBe(0);
    expect(w.horizon.calls.length).toBe(0);
    for (const key of ['12345678', 'k'.repeat(128), 'A.b_c:d-9']) {
      const fresh = world();
      expect([key, (await fresh.ask(owner, { key })).status]).toEqual([key, 200]);
    }
    // A key in the body is not the header.
    expect((await w.ask(owner, { key: null, body: { expectedDueAtomic: '60000000', idempotencyKey: KEY_A } })).status).toBe(400);
  });

  it('requires expectedDueAtomic as a positive stroop string', async () => {
    const w = world();
    const bodies: unknown[] = [
      {}, { expectedDueAtomic: 60000000 }, { expectedDueAtomic: '0' }, { expectedDueAtomic: '-60000000' }, { expectedDueAtomic: '6.0' },
      { expectedDueAtomic: '6e7' }, { expectedDueAtomic: '' }, { expectedDueAtomic: ' 60000000' }, { expectedDueAtomic: '060000000' },
      { expectedDueAtomic: null }, { expectedDueAtomic: '9'.repeat(20) }, [],
    ];
    for (const body of bodies) {
      const refused = await w.ask(owner, { body });
      expect([JSON.stringify(body), refused.status, refused.body.error]).toEqual([JSON.stringify(body), 400, 'validation_failed']);
      expect(typeof refused.body.message).toBe('string');
      showsNothing(refused.body);
    }
    expect(w.db.attempts().length).toBe(0);
    expect(w.horizon.calls.length).toBe(0);
  });

  it('passes each refusal of the reservation through with its status, a message, and no transaction', async () => {
    // 409 funding_changed and nothing_due, with the funding and what was recorded.
    const changed = world();
    const stale = await changed.ask(owner, { body: { expectedDueAtomic: XLM(5).toString() } });
    expect([stale.status, stale.body.error, stale.body.recorded, stale.body.funding.shortfallAtomic]).toEqual([409, 'funding_changed', 0, '60000000']);
    changed.db.event(changed.project.eventId).fundedAtomic = XLM(6);
    const nothing = await changed.ask(owner);
    expect([nothing.status, nothing.body.error, nothing.body.recorded]).toEqual([409, 'nothing_due', 0]);

    // 422 for the account.
    const noAccount = world();
    noAccount.horizon.chain.accounts.delete(owner);
    const missing = await noAccount.ask(owner);
    expect([missing.status, missing.body.error]).toEqual([422, 'account_not_found']);
    const poor = world();
    poor.horizon.fund(owner, '3.0000000');
    const short = await poor.ask(owner);
    expect([short.status, short.body.error, short.body.neededAtomic]).toEqual([422, 'insufficient_xlm', '60000100']);

    // 409 for a history that is not complete or not reachable.
    const trimmed = world();
    trimmed.horizon.faults.set('accountTransactions', () => 'gone');
    const unreachable = await trimmed.ask(owner);
    expect([unreachable.status, unreachable.body.error]).toEqual([409, 'history_unreachable']);

    // 502 when Horizon gives no answer.
    const down = world();
    down.horizon.faults.set('accountTransactions', () => { throw new HorizonUnavailableError(); });
    const unavailable = await down.ask(owner);
    expect([unavailable.status, unavailable.body.error]).toEqual([502, 'horizon_unavailable']);

    for (const answer of [stale, nothing, missing, short, unreachable, unavailable]) {
      expect(typeof answer.body.message).toBe('string');
      expect(Object.keys(answer.body)).not.toContain('xdr');
      expect(Object.keys(answer.body)).not.toContain('attempt');
    }
    for (const w of [changed, noAccount, poor, trimmed, down]) expect(w.db.attempts().length).toBe(0);
  });

  it('answers 500 without detail, and without a transaction, when something unexpected fails', async () => {
    const w = world();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    w.db.hooks.failAttemptInsert = new Error('connection reset by peer at 10.0.0.7');
    const failed = await w.ask(owner);
    expect([failed.status, failed.body]).toEqual([500, {
      error: 'internal_server_error', message: 'Something went wrong on our side. Please try again.', serverTime: new Date(T0).toISOString(),
    }]);
    expect(failed.text).not.toContain('10.0.0.7');
    expect(w.db.attempts().length).toBe(0);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it('answers only its own path, so the routes mounted after it still get every other request', async () => {
    const w = world();
    const session = 'Bearer ' + mintSession(owner);
    const base = '/api/qr/projects/' + w.project.projectId;
    const elsewhere = [
      request(w.app).get(base + '/deposits/prepare'),
      request(w.app).post(base + '/deposits'),
      request(w.app).post(base + '/deposits/scan'),
      request(w.app).get(base + '/funding'),
      request(w.app).post(base + '/deposits/prepare/again'),
    ];
    for (const call of elsewhere) {
      const answer = await call.set('Authorization', session).set('Idempotency-Key', KEY_A).send({ expectedDueAtomic: '60000000' });
      expect(answer.status).toBe(404); // express's own "no such route": this router passed it on
      expect(answer.body).toEqual({});
    }
    expect(w.db.attempts().length).toBe(0);
    // The module's default export is the same router over the server's own database and Horizon.
    expect(typeof depositAttemptRoutes).toBe('function');
  });
});
