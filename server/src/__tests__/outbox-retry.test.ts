import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';

// POST /api/outbox/:id/retry, which the Studio "Try again" control calls: it
// settles a failed payout against the ledger before anything is resent, and
// says what it did in a structured outcome.
const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  outbox: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
  project: { findUnique: vi.fn() },
  qrEvent: { update: vi.fn() },
}));
vi.mock('../db/client.js', () => ({ prisma: db }));
vi.mock('../config/env.js', () => ({ env: {} }));
const signedIn = vi.hoisted(() => ({ role: undefined as string | undefined }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, _res: unknown, next: () => void) => {
    req.auth = { wallet: 'OWNER_WALLET', role: signedIn.role };
    next();
  },
}));
const ledger = vi.hoisted(() => ({
  reconcilePayout: vi.fn(),
  confirmPayout: vi.fn(async (..._: unknown[]) => true),
  clearSignedPayout: vi.fn(),
  deliveryOf: vi.fn(),
}));
vi.mock('../lib/payout-reconcile.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/payout-reconcile.js')>()),
  ...ledger,
  reconcilePayoutForRetry: ledger.reconcilePayout,
}));
vi.mock('../lib/funding.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/funding.js')>()),
  networkPassphrase: () => 'Test SDF Network ; September 2015',
}));

import outboxRoutes from '../routes/outbox.js';
import { HorizonUnavailableError } from '../lib/funding.js';

const app = express().use(express.json()).use('/api/outbox', outboxRoutes);
const retry = () => request(app).post('/api/outbox/job-refund/retry').send({});

/** A REFUND payout of 3 XLM back to the host; refundedAtomic was counted when it was queued. */
function refund(over: Record<string, unknown> = {}) {
  return {
    id: 'job-refund',
    type: 'QR_PAYOUT',
    payload: {
      recipient: 'GHOST',
      amount: '3',
      amountAtomic: '30000000',
      assetCode: 'XLM',
      claimId: 'event-1',
      projectId: 'project-1',
      eventId: 'event-1',
      sponsorType: 'REFUND',
    },
    txXdr: null,
    txHash: null,
    confirmedAt: null,
    processedAt: null,
    failedAt: new Date(),
    attempts: 5,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.project.findUnique.mockResolvedValue({ ownerWallet: 'OWNER_WALLET' });
  db.outbox.updateMany.mockResolvedValue({ count: 1 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('POST /api/outbox/:id/retry', () => {
  it('requeues a failed refund whose bytes were dropped after failing on the ledger, without touching the ledger counters', async () => {
    const failed = refund();
    db.outbox.findUnique.mockResolvedValue(failed);
    const response = await retry();
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, outcome: 'requeued', message: 'Job queued for retry' });
    expect(ledger.reconcilePayout).not.toHaveBeenCalled(); // nothing signed, nothing that could land
    expect(db.outbox.updateMany).toHaveBeenCalledWith({
      where: { id: 'job-refund', failedAt: failed.failedAt },
      data: expect.objectContaining({ failedAt: null, attempts: 0, lastError: null }),
    });
    expect(db.qrEvent.update).not.toHaveBeenCalled(); // refundedAtomic is never counted again
  });

  it('records a refund whose payment landed but was marked failed as paid, and sends nothing', async () => {
    db.outbox.findUnique.mockResolvedValue(refund({ txXdr: 'signed-bytes', txHash: 'a'.repeat(64) }));
    ledger.reconcilePayout.mockResolvedValue({ outcome: 'confirmed', txHash: 'a'.repeat(64), maxTime: 0, failureCode: null });
    ledger.deliveryOf.mockResolvedValue({ deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000' });
    const response = await retry();
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, outcome: 'already_paid', message: 'Payout was already on the ledger; recorded it' });
    expect(ledger.confirmPayout).toHaveBeenCalledTimes(1);
    expect(ledger.confirmPayout.mock.calls[0][2]).toBe('a'.repeat(64));
    expect(db.outbox.updateMany).not.toHaveBeenCalled(); // never requeued, so never paid twice
    expect(db.outbox.update).not.toHaveBeenCalled(); // completion belongs to the confirmation transaction
  });

  it.each([[{ failedAt: null }, 400, 'already_retrying'], [{ failedAt: null, confirmedAt: new Date() }, 400, 'already_paid'], [{ failedAt: new Date(0) }, 409, 'failed_again']])(
    'reports what the row says now when it changed while the ledger was asked: %o', async (now, status, outcome) => {
      const read = refund({ txXdr: 'signed-bytes', txHash: 'a'.repeat(64) });
      db.outbox.findUnique.mockResolvedValueOnce(read).mockResolvedValue({ ...read, ...now });
      ledger.reconcilePayout.mockResolvedValue({ outcome: 'confirmed', txHash: 'a'.repeat(64), maxTime: 0, failureCode: null });
      ledger.confirmPayout.mockResolvedValueOnce(false);
      const response = await retry();
      expect([response.status, response.body.outcome]).toEqual([status, outcome]);
      expect(ledger.confirmPayout.mock.calls[0][5]).toBe(read.failedAt);
      expect(db.outbox.updateMany).not.toHaveBeenCalled();
    });

  it('R2 repairs a previously interrupted retry without another lookup or confirmation', async () => {
    db.outbox.findUnique.mockResolvedValue(refund({ confirmedAt: new Date(), txHash: 'a'.repeat(64) }));
    const response = await retry();
    expect([response.status, response.body.outcome]).toEqual([200, 'already_paid']);
    expect(ledger.reconcilePayout).not.toHaveBeenCalled();
    expect(ledger.confirmPayout).not.toHaveBeenCalled();
    expect(db.outbox.updateMany).not.toHaveBeenCalled();
    expect(db.outbox.update).toHaveBeenCalledWith({
      where: { id: 'job-refund' },
      data: { failedAt: null, processedAt: expect.any(Date), lastError: null, lockedAt: null, lockedBy: null },
    });
  });

  it('drops only the corroborated hash in the same write that requeues the failed job', async () => {
    const job = refund({ txXdr: 'signed-bytes', txHash: 'b'.repeat(64) });
    db.outbox.findUnique.mockResolvedValue(job);
    ledger.reconcilePayout.mockResolvedValue({ outcome: 'failed', txHash: 'b'.repeat(64), maxTime: 0, failureCode: 'paymentUnderfunded' });
    const response = await retry();
    expect(response.body.outcome).toBe('requeued');
    expect(ledger.clearSignedPayout).not.toHaveBeenCalled();
    expect(db.outbox.updateMany).toHaveBeenCalledTimes(1);
    expect(db.outbox.updateMany).toHaveBeenCalledWith({
      where: { id: 'job-refund', failedAt: job.failedAt, txHash: 'b'.repeat(64), confirmedAt: null },
      data: expect.objectContaining({ txXdr: null, txHash: null, submittedAt: null, attempts: 0, failedAt: null }),
    });
    expect(ledger.confirmPayout).not.toHaveBeenCalled();
  });

  it('keeps bytes that may still land and requeues them for an identical resend', async () => {
    db.outbox.findUnique.mockResolvedValue(refund({ txXdr: 'signed-bytes', txHash: 'c'.repeat(64) }));
    ledger.reconcilePayout.mockResolvedValue({ outcome: 'pending', txHash: 'c'.repeat(64), maxTime: 0, failureCode: null });
    expect((await retry()).body.outcome).toBe('requeued');
    expect(ledger.clearSignedPayout).not.toHaveBeenCalled();
  });

  it('answers already_retrying when another retry requeued the job first, or it is still queued', async () => {
    db.outbox.findUnique.mockResolvedValueOnce(refund()).mockResolvedValue(refund({ failedAt: null }));
    db.outbox.updateMany.mockResolvedValue({ count: 0 });
    const raced = await retry();
    expect([raced.status, raced.body.error, raced.body.outcome]).toEqual([400, 'job_not_failed', 'already_retrying']);
    db.outbox.findUnique.mockResolvedValueOnce(refund()).mockResolvedValue(refund({ failedAt: null, confirmedAt: new Date() }));
    const settled = await retry();
    expect([settled.status, settled.body.error, settled.body.outcome]).toEqual([400, 'job_not_failed', 'already_paid']);
    db.outbox.findUnique.mockResolvedValue(refund({ failedAt: null }));
    const queued = await retry();
    expect([queued.status, queued.body.outcome]).toEqual([400, 'already_retrying']);
    expect(typeof queued.body.message).toBe('string');
  });

  it('never says of a job that pays nothing that it is paid', async () => {
    db.outbox.findUnique.mockResolvedValue(refund({ type: 'EMAIL_SEND', failedAt: null, processedAt: new Date() }));
    signedIn.role = 'admin';
    const response = await retry();
    signedIn.role = undefined;
    expect([response.status, response.body.error, response.body.outcome]).toEqual([400, 'job_not_failed', 'already_completed']);
  });

  it('answers already_paid for a payout that already completed', async () => {
    db.outbox.findUnique.mockResolvedValue(refund({ failedAt: null, confirmedAt: new Date(), processedAt: new Date() }));
    const response = await retry();
    expect([response.status, response.body.error, response.body.outcome]).toEqual([400, 'job_not_failed', 'already_paid']);
  });

  it('refuses with horizon_unavailable when the ledger cannot be checked, changing nothing', async () => {
    db.outbox.findUnique.mockResolvedValue(refund({ txXdr: 'signed-bytes', txHash: 'd'.repeat(64) }));
    ledger.reconcilePayout.mockRejectedValue(new HorizonUnavailableError());
    const response = await retry();
    expect(response.status).toBe(502);
    expect(response.body).toEqual({
      error: 'horizon_unavailable',
      outcome: 'horizon_unavailable',
      message: 'Could not check the payout on the network; try again',
    });
    expect(db.outbox.updateMany).not.toHaveBeenCalled();
  });
});

it.each(['outer summary', 'missing middle row'])('R3 two manual retries preserve the original identity on %s', async fault => {
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:9');
  const actual = await vi.importActual<typeof import('../lib/payout-reconcile.js')>('../lib/payout-reconcile.js');
  ledger.reconcilePayout.mockImplementation(actual.reconcilePayoutForRetry);
  const from = Keypair.random(), sponsor = Keypair.random();
  const tx = new TransactionBuilder(new Account(from.publicKey(), '100'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: sponsor.publicKey(), asset: Asset.native(), amount: '3' })).setTimeout(180).build();
  tx.sign(from);
  const bump = TransactionBuilder.buildFeeBumpTransaction(sponsor, '200', tx, tx.networkPassphrase);
  bump.sign(sponsor);
  const hash = tx.hash().toString('hex'), bytes = tx.toXDR();
  const job = { ...refund(), txXdr: bytes, txHash: hash, failedAt: new Date() as Date | null };
  job.payload.recipient = sponsor.publicKey();
  db.outbox.findUnique.mockImplementation(() => ({ ...job }));
  db.outbox.updateMany.mockImplementation(({ data }) => {
    if (!job.failedAt) return { count: 0 };
    Object.assign(job, data);
    return { count: 1 };
  });
  const row = (sequence: string, hash: string) => ({
    source_account: from.publicKey(), source_account_sequence: sequence, hash, id: hash, successful: true,
  });
  const records = fault === 'outer summary' ? [row('101', bump.hash().toString('hex'))]
    : [row('102', 'a'.repeat(64)), row('100', 'b'.repeat(64))];
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(url).pathname;
    if (path === '/transactions/' + hash) return new Response(null, { status: 404 });
    if (path.endsWith('/transactions')) return Response.json({ _embedded: { records } });
    return Response.json({ account_id: from.publicKey(), sequence: '102' }, { headers: { 'Latest-Ledger': '2' } });
  });
  const results = await Promise.all([retry(), retry()]);
  expect(results.map(r => [r.status, r.body.outcome]).sort()).toEqual([[200, 'requeued'], [400, 'already_retrying']]);
  expect(ledger.clearSignedPayout).not.toHaveBeenCalled();
  expect([job.txHash === hash, job.txXdr === bytes, job.failedAt]).toEqual([true, true, null]);
  expect(ledger.confirmPayout).not.toHaveBeenCalled();
});

it('R2 refuses manual retry when the signed transaction and stored hash disagree', async () => {
  db.outbox.findUnique.mockResolvedValue(refund({ txXdr: 'opaque', txHash: 'd'.repeat(64) }));
  ledger.reconcilePayout.mockResolvedValue({ outcome: 'failed', txHash: 'c'.repeat(64) });
  expect((await retry()).status).toBe(502);
  expect(ledger.clearSignedPayout).not.toHaveBeenCalled();
  expect(db.outbox.updateMany).not.toHaveBeenCalled();
});

it('R2 a refresh as retry commits cannot see a paid job still pending or failed', async () => {
  const actual = await vi.importActual<typeof import('../lib/payout-reconcile.js')>('../lib/payout-reconcile.js');
  const job = { ...refund(), txXdr: 'opaque', txHash: 'c'.repeat(64), lastError: 'horizon_unavailable' };
  db.outbox.findUnique.mockImplementation(() => ({ ...job }));
  db.outbox.findMany.mockImplementation(() => [{ ...job }]);
  db.outbox.updateMany.mockImplementationOnce(({ data }) => {
    Object.assign(job, data);
    return { count: 1 };
  });
  let atCommit: unknown;
  db.$transaction.mockImplementationOnce(async work => {
    const flipped = await work(db);
    // Another tab can read this state even if the retry process stops right here.
    const view = await request(app).get('/api/outbox/projects/project-1/payouts').expect(200);
    atCommit = [view.body.payouts[0].status, !!job.confirmedAt, !!job.processedAt, !!job.failedAt, job.lastError];
    return flipped;
  });
  ledger.confirmPayout.mockImplementationOnce(actual.confirmPayout);
  ledger.reconcilePayout.mockResolvedValue({ outcome: 'confirmed', txHash: job.txHash });
  ledger.deliveryOf.mockResolvedValue({ deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000' });
  const first = await retry();
  expect([first.status, first.body.outcome]).toEqual([200, 'already_paid']);
  expect(atCommit).toEqual(['confirmed', true, true, false, null]);
  expect(db.outbox.updateMany).toHaveBeenCalledWith({
    where: expect.objectContaining({ id: job.id, confirmedAt: null }),
    data: expect.objectContaining({
      confirmedAt: expect.any(Date), processedAt: expect.any(Date), failedAt: null, lastError: null, lockedAt: null, lockedBy: null,
    }),
  });
  const again = await retry();
  expect([again.status, again.body.outcome]).toEqual([400, 'already_paid']);
  expect(ledger.confirmPayout).toHaveBeenCalledTimes(1);
  expect(db.qrEvent.update).not.toHaveBeenCalled();
});
