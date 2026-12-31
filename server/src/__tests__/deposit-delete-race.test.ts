import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';

// A prepare or reconcile request that races the delete of the same draft. The request has already
// found the project when the delete commits; whatever it does next (remember how far the history was
// read, work out what is due, reserve) meets a ledger row that is gone. It must answer as a missing
// project does (404 project_not_found), never 500, and leave nothing behind.

vi.hoisted(() => {
  process.env.JWT_SECRET = 'deposit-delete-race-test';
  return true;
});
vi.mock('../db/client.js', () => ({ prisma: {} }));

import { mintSession } from '../lib/jwt.js';
import { invalidateFloat } from '../lib/funding.js';
import type { HorizonReader } from '../lib/deposit-history.js';
import { prepareDeposit, reconcileProject } from '../lib/deposit-attempt.js';
import { depositAttemptRouter } from '../routes/deposit-attempts.js';
import { NETWORK, T0, XLM, fakeHorizon, memoryDb, payment } from './helpers/deposit-attempt-sim.js';

const owner = Keypair.random().publicKey();
const friend = Keypair.random().publicKey();
const distribution = Keypair.random();
// The answer a missing project gets; like every refusal it says the server's time (the clock here stands at T0).
const NOT_FOUND = { error: 'project_not_found', message: 'Project not found', serverTime: new Date(T0).toISOString() };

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
  const session = 'Bearer ' + mintSession(owner);
  const base = '/api/qr/projects/' + project.projectId + '/deposits/';
  const prepare = () => request(app).post(base + 'prepare').set('Authorization', session).set('Idempotency-Key', 'window-A-key').send({ expectedDueAtomic: XLM(6).toString() });
  const check = () => request(app).post(base + 'reconcile').set('Authorization', session).send({});
  /** The draft is deleted while the request waits for this Horizon answer. */
  const deleteDuring = (method: keyof HorizonReader) => {
    horizon.before.set(method, () => {
      horizon.before.delete(method);
      db.deleteDraft(project.projectId);
    });
  };
  const leftBehind = () => [db.attempts(project.eventId).length, db.deposits(project.eventId).length, db.cursor(project.eventId)];
  return { db, horizon, project, prepare, check, deleteDuring, leftBehind };
}

describe('a request that races the delete of its draft', () => {
  it('prepare answers 404 project_not_found, never 500, wherever in its work the delete lands', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // The first look, then the account and the fee: every Horizon wait of a first prepare.
    for (const method of ['newestLedger', 'accountTransactions', 'root', 'account', 'feeStats'] as const) {
      const w = world();
      w.deleteDuring(method);
      const answer = await w.prepare();
      expect([method, answer.status, answer.body]).toEqual([method, 404, NOT_FOUND]);
      expect([method, ...w.leftBehind()]).toEqual([method, 0, 0, undefined]);
    }
    // A later look that finds nothing new stores nothing, so the delete is first met when the amount due is read.
    const later = world();
    expect((await later.check()).status).toBe(200);
    later.deleteDuring('accountTransactions');
    const answer = await later.prepare();
    expect([answer.status, answer.body]).toEqual([404, NOT_FOUND]);
    expect(later.leftBehind()).toEqual([0, 0, undefined]);
    expect(logged).not.toHaveBeenCalled(); // not an unexpected failure
  });

  it('reconcile answers 404 project_not_found, never 500, wherever in its work the delete lands', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const method of ['newestLedger', 'accountTransactions', 'root'] as const) {
      const w = world();
      w.deleteDuring(method);
      const answer = await w.check();
      expect([method, answer.status, answer.body]).toEqual([method, 404, NOT_FOUND]);
      expect([method, ...w.leftBehind()]).toEqual([method, 0, 0, undefined]);
    }
    // With new payments to remember on a later look: the position cannot be stored for a row that is gone.
    const later = world();
    expect((await later.check()).status).toBe(200);
    later.horizon.land(payment({ from: owner, to: friend, memo: 'lunch', stroops: 1n }));
    later.deleteDuring('root');
    const answer = await later.check();
    expect([answer.status, answer.body]).toEqual([404, NOT_FOUND]);
    expect(later.leftBehind()).toEqual([0, 0, undefined]);
    expect(logged).not.toHaveBeenCalled();
  });

  it('answers the same when the ledger row was gone before the library began (the delete won outright)', async () => {
    const w = world();
    const scope = {
      project: { id: w.project.projectId, ownerWallet: owner, createdAt: w.project.createdAt },
      eventId: w.project.eventId,
      distributionAddress: distribution.publicKey(),
    };
    w.db.deleteDraft(w.project.projectId);
    const deps = { db: w.db.client, horizon: w.horizon.reader, clock: () => T0, lookIntervalMs: 0 };
    expect(await prepareDeposit({ ...scope, idempotencyKey: 'window-A-key', expectedDueAtomic: XLM(6) }, deps)).toEqual({ status: 404, body: NOT_FOUND });
    expect(await reconcileProject(scope, deps)).toEqual({ status: 404, body: NOT_FOUND });
    expect(w.horizon.calls.length).toBe(0); // nothing was read for a project that is not there
  });

  it('still answers 500 for a failure that is not a deleted project', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const w = world();
    w.horizon.land(payment({ from: owner, to: Keypair.random().publicKey(), stroops: 1n }), { closedAtMs: T0 - 600_000 }); // a position is stored only on a record
    w.db.hooks.failCursorUpsert = new Error('connection reset');
    const answer = await w.check();
    expect([answer.status, answer.body.error]).toEqual([500, 'internal_server_error']);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(w.db.project(w.project.projectId)).toBeDefined();
  });
});
