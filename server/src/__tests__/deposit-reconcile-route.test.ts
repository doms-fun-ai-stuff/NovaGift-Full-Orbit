import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';

// POST /api/qr/projects/:id/deposits/reconcile: the page's "Check again". It settles an earlier
// reservation from the ledger and reads the owner's history, records what it finds, and says what
// stands now. It never builds, reserves or releases a payment. The real session check, router and
// library run against an in-memory database and a substituted Horizon reader.

const ADMIN = vi.hoisted(() => {
  process.env.JWT_SECRET = 'deposit-reconcile-route-test';
  process.env.ADMIN_WALLETS = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';
  return process.env.ADMIN_WALLETS;
});
vi.mock('../db/client.js', () => ({ prisma: {} }));

import { mintSession } from '../lib/jwt.js';
import { invalidateFloat } from '../lib/funding.js';
import { HISTORY_PAGE_BUDGET, HISTORY_PAGE_LIMIT } from '../lib/deposit-history.js';
import { depositAttemptRouter } from '../routes/deposit-attempts.js';
import { NETWORK, T0, XLM, fakeHorizon, memoryDb, payment, timeout } from './helpers/deposit-attempt-sim.js';

const ownerKeys = Keypair.random();
const owner = ownerKeys.publicKey();
const stranger = Keypair.random().publicKey();
const friend = Keypair.random().publicKey();
const distribution = Keypair.random();
const KEY_A = 'window-A-0001';
const KEY_B = 'window-B-0002';
const VALID_UNTIL = new Date(T0 + 120_000).toISOString();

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
  const time = { now: T0 };
  const app = express().use(express.json()).use('/api/qr', depositAttemptRouter({ db: db.client, horizon: horizon.reader, clock: () => time.now, lookIntervalMs: 0 }));
  const base = (projectId = project.projectId) => '/api/qr/projects/' + projectId + '/deposits/';
  const send = (path: string, wallet: string | null, key: string | null, body: unknown) => {
    let call = request(app).post(path);
    if (wallet !== null) call = call.set('Authorization', 'Bearer ' + mintSession(wallet));
    if (key !== null) call = call.set('Idempotency-Key', key);
    return body === undefined ? call : call.send(body as object);
  };
  /** "Check again" from this wallet; a window sends its key when it has one. */
  const check = (wallet: string | null = owner, options: { key?: string | null; projectId?: string; body?: unknown } = {}) =>
    send(base(options.projectId) + 'reconcile', wallet, options.key ?? null, 'body' in options ? options.body : {});
  const prepare = (key: string, projectId?: string) => send(base(projectId) + 'prepare', owner, key, { expectedDueAtomic: XLM(6).toString() });
  /** The owner signs a prepared payment and the network applies it. */
  const pay = (xdr: string, outcome: { successful?: boolean } = {}) => {
    const tx = TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction;
    tx.sign(ownerKeys);
    return horizon.land(tx, outcome);
  };
  /** The owner pays the project by hand, outside the reservation. */
  const payByHand = (stroops: bigint) =>
    horizon.land(payment({ from: owner, to: distribution.publicKey(), memo: project.memo, stroops, signer: ownerKeys }), { closedAtMs: T0 - 600_000 });
  return { db, horizon, project, time, app, base, check, prepare, pay, payByHand };
}

/**
 * Nothing a reservation holds: no transaction and no row id anywhere, and no hash of an unpaid
 * payment (once it is paid and recorded, its hash is the deposit's, in the funding summary), with one
 * exception: the window that prepared the reservation (mine: true) is told its hash.
 */
const neverATransaction = (answer: request.Response, prepared?: request.Response, paid = false) => {
  for (const field of ['xdr', 'id', 'unsignedXdr', 'keyHash']) expect(answer.text).not.toContain('"' + field + '"');
  const own = answer.body.attempt?.mine === true;
  for (const field of own ? ['id', 'xdr'] : ['txHash', 'id', 'xdr']) expect(Object.keys(answer.body.attempt ?? {})).not.toContain(field);
  if (prepared) {
    expect(answer.text).not.toContain(prepared.body.xdr);
    expect(answer.text).not.toContain(prepared.body.attempt.id);
    if (own) expect(answer.body.attempt.txHash).toBe(prepared.body.attempt.txHash);
    else if (!paid) expect(answer.text).not.toContain(prepared.body.attempt.txHash);
  }
};

describe('POST /api/qr/projects/:id/deposits/reconcile', () => {
  it('records an unrecorded valid deposit from the history once and reports it', async () => {
    const w = world();
    const paid = w.payByHand(XLM(6));
    const first = await w.check();
    expect(first.status).toBe(200);
    expect(Object.keys(first.body).sort()).toEqual(['attempt', 'funding', 'otherProjectId', 'recorded', 'serverTime']);
    expect([first.body.recorded, first.body.attempt, first.body.otherProjectId]).toEqual([1, null, null]);
    expect(first.body.funding).toMatchObject({ eventId: w.project.eventId, fundedAtomic: '60000000', shortfallAtomic: '0', isFullyFunded: true });
    expect(first.body.funding.deposits.map((d: { txHash: string }) => d.txHash)).toEqual([paid.hash]);
    expect(w.db.deposits().map((d) => [d.txHash, d.amountAtomic])).toEqual([[paid.hash, XLM(6)]]);

    const again = await w.check();
    expect([again.status, again.body.recorded, again.body.attempt]).toEqual([200, 0, null]);
    expect(w.db.deposits().length).toBe(1);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
    expect(w.db.attempts().length).toBe(0);
  });

  it('records a payment made through another window (its reservation is settled from the ledger) once and reports it', async () => {
    const w = world();
    const prepared = await w.prepare(KEY_A);
    expect(prepared.status).toBe(200);
    const landed = w.pay(prepared.body.xdr); // paid in the other browser; the hash was never posted
    const found = await w.check(owner, { key: KEY_B });
    expect([found.status, found.body.recorded, found.body.attempt]).toEqual([200, 1, null]);
    expect(found.body.funding).toMatchObject({ fundedAtomic: '60000000', shortfallAtomic: '0' });
    expect(w.db.attempts().map((a) => [a.state, a.ledger])).toEqual([['VERIFIED', landed.ledger]]);
    expect(found.body.funding.deposits.map((d: { txHash: string }) => d.txHash)).toEqual([prepared.body.attempt.txHash]);
    neverATransaction(found, prepared, true);

    for (const key of [KEY_A, KEY_B, null]) {
      const again = await w.check(owner, { key });
      expect([again.status, again.body.recorded, again.body.attempt]).toEqual([200, 0, null]);
    }
    expect(w.db.deposits().length).toBe(1);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
  });

  it("reports another window's reservation with mine false and its own with mine true", async () => {
    const w = world();
    const prepared = await w.prepare(KEY_A);
    expect(prepared.status).toBe(200);
    const reservation = { kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: VALID_UNTIL, pastLimit: false };

    const other = await w.check(owner, { key: KEY_B });
    expect([other.status, other.body.recorded]).toEqual([200, 0]);
    expect(other.body.attempt).toEqual({ ...reservation, mine: false });
    const own = await w.check(owner, { key: KEY_A });
    expect(own.body.attempt).toEqual({ ...reservation, mine: true, txHash: prepared.body.attempt.txHash });
    const anonymous = await w.check(owner); // no Idempotency-Key header: nobody's
    expect(anonymous.body.attempt).toEqual({ ...reservation, mine: false });

    for (const answer of [other, own, anonymous]) {
      expect(answer.body.funding).toMatchObject({ fundedAtomic: '0', shortfallAtomic: '60000000' });
      expect(answer.body.otherProjectId).toBeNull();
      neverATransaction(answer, prepared);
    }
  });

  it("gives the reservation's txHash to the window that prepared it (mine: true) and to no other: another window and a request without a key never see it", async () => {
    const w = world();
    const prepared = await w.prepare(KEY_A);
    expect(prepared.status).toBe(200);
    const txHash = prepared.body.attempt.txHash as string;
    expect(txHash).toBe((TransactionBuilder.fromXDR(prepared.body.xdr, NETWORK) as Transaction).hash().toString('hex'));

    // The preparing window, after a reload, recognises the payment it holds by this hash.
    const own = await w.check(owner, { key: KEY_A });
    expect([own.status, own.body.attempt.mine, own.body.attempt.txHash]).toEqual([200, true, txHash]);
    expect(own.body.attempt.txHash).toMatch(/^[0-9a-f]{64}$/);
    // Also once its time limit has passed and the ledger has not yet proven it over.
    w.time.now = T0 + 121_000;
    const late = await w.check(owner, { key: KEY_A });
    expect([late.body.attempt.mine, late.body.attempt.pastLimit, late.body.attempt.txHash]).toEqual([true, true, txHash]);

    // Another window, and a request without a key: the field is absent, and the hash is nowhere in the answer.
    w.time.now = T0 + 1_000;
    for (const key of [KEY_B, null]) {
      const answer = await w.check(owner, { key });
      expect([key, answer.status, answer.body.attempt.mine]).toEqual([key, 200, false]);
      expect(Object.keys(answer.body.attempt).sort()).toEqual(['amountAtomic', 'kind', 'mine', 'pastLimit', 'route', 'state', 'validUntil']);
      expect(answer.text).not.toContain(txHash);
    }
    // Nor does it show from another project of the wallet, whoever asks: there it is only "another project".
    const second = w.db.seedProject({ ownerWallet: owner });
    for (const key of [KEY_A, KEY_B, null]) {
      const elsewhere = await w.check(owner, { key, projectId: second.projectId });
      expect([elsewhere.status, elsewhere.body.attempt, elsewhere.body.otherProjectId]).toEqual([200, null, w.project.projectId]);
      expect(elsewhere.text).not.toContain(txHash);
    }
    // Only the hash: never the transaction, the row id or the key's hash.
    expect(Object.keys(own.body.attempt).sort()).toEqual(['amountAtomic', 'kind', 'mine', 'pastLimit', 'route', 'state', 'txHash', 'validUntil']);
    neverATransaction(own, prepared);
  });

  it('says pastLimit false before the time limit and true from it on, while the ledger has not yet proven the reservation over', async () => {
    const w = world();
    const prepared = await w.prepare(KEY_A);
    w.time.now = T0 + 119_999;
    expect((await w.check(owner, { key: KEY_A })).body.attempt).toMatchObject({ state: 'PREPARED', validUntil: VALID_UNTIL, mine: true, pastLimit: false });
    w.time.now = T0 + 120_000; // the server's clock has reached the limit; the newest ledger has not passed it
    for (const key of [KEY_A, KEY_B, null]) {
      const answer = await w.check(owner, { key });
      expect(answer.body.attempt).toEqual({
        kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: VALID_UNTIL, mine: key === KEY_A, pastLimit: true,
        ...(key === KEY_A ? { txHash: prepared.body.attempt.txHash } : {}), // its own hash, to the preparing window only
      });
    }
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']); // the clock expired nothing
    // Once a ledger has closed after the limit there is no reservation to report.
    w.horizon.closeLedger(T0 + 126_000);
    expect((await w.check(owner, { key: KEY_A })).body.attempt).toBeNull();
  });

  it("names the other project when the wallet's unresolved reservation is for another project, and null otherwise", async () => {
    const w = world();
    const second = w.db.seedProject({ ownerWallet: owner });
    expect((await w.check(owner, { projectId: second.projectId })).body.otherProjectId).toBeNull();
    const prepared = await w.prepare(KEY_A); // for the first project
    expect(prepared.status).toBe(200);
    for (const key of [KEY_A, KEY_B, null]) {
      const elsewhere = await w.check(owner, { key, projectId: second.projectId });
      expect([elsewhere.status, elsewhere.body.attempt, elsewhere.body.otherProjectId, elsewhere.body.recorded])
        .toEqual([200, null, w.project.projectId, 0]);
      neverATransaction(elsewhere, prepared);
    }
    // Asked for the project that holds it, it is this project's own: nothing "other".
    expect((await w.check(owner, { key: KEY_B })).body).toMatchObject({ attempt: { mine: false }, otherProjectId: null });
    // Paid: settled from the ledger for its own project, and no longer in anyone's way.
    w.pay(prepared.body.xdr);
    const after = await w.check(owner, { projectId: second.projectId });
    expect([after.body.attempt, after.body.otherProjectId, after.body.recorded]).toEqual([null, null, 0]);
    expect(w.db.deposits().map((d) => d.eventId)).toEqual([w.project.eventId]);
  });

  it('never creates a reservation and never builds a payment', async () => {
    const w = world();
    // Something is due and the wallet could pay it: prepare would reserve here.
    for (const key of [null, KEY_A, KEY_A, KEY_B]) {
      const before = w.db.attempts().length;
      const answer = await w.check(owner, { key });
      expect([answer.status, answer.body.attempt, answer.body.otherProjectId, answer.body.funding.shortfallAtomic]).toEqual([200, null, null, '60000000']);
      expect(w.db.attempts().length).toBe(before);
    }
    expect(w.db.attempts().length).toBe(0);
    expect([w.horizon.asked('account'), w.horizon.asked('feeStats')]).toEqual([0, 0]);
    expect(w.horizon.readsInsideTransaction).toEqual([]);

    // With a reservation in place it is neither replaced, released nor touched.
    const prepared = await w.prepare(KEY_A);
    const row = { ...w.db.attempts()[0] };
    for (const key of [null, KEY_A, KEY_B]) {
      const answer = await w.check(owner, { key });
      expect(answer.status).toBe(200);
      neverATransaction(answer, prepared);
    }
    expect(w.db.attempts()).toEqual([row]);
  });

  it('settles a reservation only from ledger evidence, as prepare does', async () => {
    const w = world();
    await w.prepare(KEY_A);
    w.horizon.closeLedger(T0 + 125_000); // exactly the time limit + 5 s
    w.time.now = T0 + 600_000; // the server's own clock is no evidence
    const still = await w.check(owner, { key: KEY_B });
    expect(still.body.attempt).toMatchObject({ state: 'PREPARED', mine: false, pastLimit: true });
    w.horizon.closeLedger(T0 + 126_000);
    const over = await w.check(owner, { key: KEY_B });
    expect([over.status, over.body.attempt, over.body.recorded]).toEqual([200, null, 0]);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['EXPIRED']);

    // A payment the network applied but failed: FAILED, nothing recorded, nothing in progress.
    const failed = world();
    const prepared = await failed.prepare(KEY_A);
    failed.pay(prepared.body.xdr, { successful: false });
    const answer = await failed.check();
    expect([answer.status, answer.body.attempt, answer.body.recorded, answer.body.funding.fundedAtomic]).toEqual([200, null, 0, '0']);
    expect(failed.db.attempts().map((a) => [a.state, a.feeChargedAtomic])).toEqual([['FAILED', 100n]]);
  });

  it('writes the time as an ISO 8601 UTC string and every amount as a stroop string', async () => {
    const w = world();
    await w.prepare(KEY_A);
    const answer = await w.check(owner, { key: KEY_A });
    expect(answer.body.attempt.validUntil).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(new Date(answer.body.attempt.validUntil).toISOString()).toBe(answer.body.attempt.validUntil);
    expect([typeof answer.body.attempt.amountAtomic, typeof answer.body.attempt.mine, typeof answer.body.attempt.pastLimit, typeof answer.body.recorded])
      .toEqual(['string', 'boolean', 'boolean', 'number']);
    for (const [field, value] of Object.entries(answer.body.funding)) {
      if (field.endsWith('Atomic')) expect([field, typeof value, /^\d+$/.test(String(value))]).toEqual([field, 'string', true]);
    }
  });

  it('answers 409 history_incomplete and history_unreachable and 502 horizon_unavailable, with no funding and no reservation in the answer', async () => {
    const slow = world();
    for (let i = 0; i < HISTORY_PAGE_BUDGET * HISTORY_PAGE_LIMIT + 1; i++) {
      slow.horizon.land(payment({ from: owner, to: friend, memo: 'lunch', stroops: 1n }), { closedAtMs: T0 - 3_000_000 + i * 1_000 });
    }
    const incomplete = await slow.check();
    expect([incomplete.status, incomplete.body.error]).toEqual([409, 'history_incomplete']);

    const trimmed = world();
    trimmed.horizon.faults.set('accountTransactions', () => 'gone');
    const unreachable = await trimmed.check();
    expect([unreachable.status, unreachable.body.error]).toEqual([409, 'history_unreachable']);

    const down = world();
    down.horizon.faults.set('accountTransactions', timeout);
    const unavailable = await down.check();
    expect([unavailable.status, unavailable.body.error]).toEqual([502, 'horizon_unavailable']);

    // Also while settling an earlier reservation.
    const held = world();
    const prepared = await held.prepare(KEY_A);
    held.horizon.faults.set('transaction', timeout);
    const unsettled = await held.check(owner, { key: KEY_A });
    expect([unsettled.status, unsettled.body.error]).toEqual([502, 'horizon_unavailable']);
    neverATransaction(unsettled, prepared);
    expect(held.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);

    for (const answer of [incomplete, unreachable, unavailable, unsettled]) {
      expect(Object.keys(answer.body).sort()).toEqual(['error', 'message', 'serverTime']);
      expect(typeof answer.body.message).toBe('string');
    }
    for (const w of [slow, trimmed, down]) expect(w.db.attempts().length).toBe(0);
  });

  it('takes an Idempotency-Key only when it is well formed, and no body at all', async () => {
    const w = world();
    for (const key of ['short-7', 'has a space in it', 'semi;colon-key', 'k'.repeat(129)]) {
      const refused = await w.check(owner, { key });
      expect([key, refused.status, refused.body.error]).toEqual([key, 400, 'invalid_idempotency_key']);
      expect(typeof refused.body.message).toBe('string');
    }
    expect(w.horizon.calls.length).toBe(0);
    for (const key of [null, '12345678', 'k'.repeat(128), 'A.b_c:d-9']) {
      expect([key, (await w.check(owner, { key })).status]).toEqual([key, 200]);
    }
    for (const body of [undefined, {}, { expectedDueAtomic: 'whatever', anything: [1, 2] }]) {
      expect((await w.check(owner, { body })).status).toBe(200);
    }
    expect(w.db.attempts().length).toBe(0);
  });

  it('refuses an administrator and another wallet, and tells nobody without the owner\'s session anything', async () => {
    const w = world();
    const prepared = await w.prepare(KEY_A);
    w.horizon.forget();
    const noSession = await w.check(null, { key: KEY_A });
    expect([noSession.status, noSession.body.error]).toEqual([401, 'missing_token']);
    const administrator = await w.check(ADMIN, { key: KEY_A });
    const otherWallet = await w.check(stranger, { key: KEY_A });
    for (const refused of [administrator, otherWallet]) {
      expect([refused.status, refused.body.error]).toEqual([403, 'forbidden']);
    }
    for (const answer of [noSession, administrator, otherWallet]) {
      for (const field of ['attempt', 'funding', 'recorded', 'otherProjectId']) expect(Object.keys(answer.body)).not.toContain(field);
      for (const word of ['pastLimit', 'mine', 'otherProjectId', w.project.projectId]) expect(answer.text).not.toContain(word);
      neverATransaction(answer, prepared);
    }
    // Nor for another project of the owner's that they ask about: a stranger and an administrator learn nothing of it.
    const second = w.db.seedProject({ ownerWallet: owner });
    for (const wallet of [ADMIN, stranger]) {
      const refused = await w.check(wallet, { projectId: second.projectId });
      expect([refused.status, Object.keys(refused.body).sort()]).toEqual([403, ['error', 'message', 'serverTime']]);
    }
    expect(w.horizon.calls.length).toBe(0);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
    // A project without an owner belongs to no wallet; an administrator's own project is theirs.
    const orphan = w.db.seedProject({ ownerWallet: null });
    expect((await w.check(ADMIN, { projectId: orphan.projectId })).status).toBe(403);
    const own = w.db.seedProject({ ownerWallet: ADMIN });
    expect((await w.check(ADMIN, { projectId: own.projectId })).status).toBe(200);
  });

  it('answers 404, 400 and 503 as prepare does', async () => {
    const w = world();
    const missing = await w.check(owner, { projectId: 'cnoprojectwiththisid00000' });
    expect([missing.status, missing.body]).toEqual([404, { error: 'project_not_found', message: 'Project not found', serverTime: new Date(T0).toISOString() }]);
    expect((await w.check(stranger, { projectId: 'cnoprojectwiththisid00000' })).status).toBe(404);

    const bare = w.db.seedProject({ ownerWallet: owner });
    w.db.raw().events = w.db.raw().events.filter((event) => event.id !== bare.eventId);
    const noEvent = await w.check(owner, { projectId: bare.projectId });
    expect([noEvent.status, noEvent.body.error]).toEqual([400, 'not_qr_event']);

    vi.stubEnv('DISTRIBUTION_SECRET', '');
    const closed = await w.check();
    expect([closed.status, closed.body.error]).toEqual([503, 'distribution_not_configured']);
    expect(w.horizon.calls.length).toBe(0);

    // Only POST, and only this path.
    const get = await request(w.app).get(w.base() + 'reconcile').set('Authorization', 'Bearer ' + mintSession(owner));
    expect(get.status).toBe(404);
  });

  it('answers 500 without detail when something unexpected fails', async () => {
    const w = world();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    w.horizon.land(payment({ from: owner, to: friend, stroops: 1n }), { closedAtMs: T0 - 600_000 }); // a position is stored only on a record
    w.db.hooks.failCursorUpsert = new Error('connection reset by peer at 10.0.0.7');
    const failed = await w.check();
    expect([failed.status, failed.body]).toEqual([500, {
      error: 'internal_server_error', message: 'Something went wrong on our side. Please try again.', serverTime: new Date(T0).toISOString(),
    }]);
    expect(failed.text).not.toContain('10.0.0.7');
    expect(logged).toHaveBeenCalledTimes(1);
  });
});
