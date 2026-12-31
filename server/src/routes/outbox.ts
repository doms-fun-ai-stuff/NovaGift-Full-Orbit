/**
 * Outbox Management Routes
 * IMPROVEMENT 5: Payout monitoring and retry functionality
 */

import { Router, Request, Response } from 'express';
import type { Outbox, Prisma } from '@prisma/client';
import { prisma } from '../db/client.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { HorizonUnavailableError, networkPassphrase } from '../lib/funding.js';
import {
  confirmPayout,
  deliveryOf,
  failureWait,
  reconcilePayoutForRetry,
  MAX_PAYMENTS,
  retiredPayout,
  withEarlier,
  serializePayout,
  type PayoutPayload,
} from '../lib/payout-reconcile.js';
import { usdcAfterFailure, wantsUsdc } from '../lib/payout-assets.js';
import { INTERNAL_ERROR, failureSummary } from '../lib/api-errors.js';
import { forgetAuraBefore } from '../lib/aura.js';

const router = Router();

/**
 * Ownership check helper
 * - Allows if req.auth.role === 'admin'
 * - Allows if project.ownerWallet === req.auth.wallet
 * - If ownerWallet is null, allow admin only
 */
async function checkProjectOwnership(projectId: string, req: Request): Promise<boolean> {
  if (!req.auth) return false;

  // Admin always has access
  if (req.auth.role === 'admin') return true;

  // Check project ownership
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { ownerWallet: true },
  });

  if (!project) return false;

  // If ownerWallet is null, only admin can access
  if (!project.ownerWallet) return false;

  // Check if requester is the owner
  return project.ownerWallet === req.auth.wallet;
}

/**
 * Payouts for one project, newest first (auth required)
 * GET /api/outbox/projects/:id/payouts -> { payouts: Payout[] }
 */
router.get('/projects/:id/payouts', requireAuth, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.id;

    // Check ownership
    const hasAccess = await checkProjectOwnership(projectId, req);
    if (!hasAccess) {
      res.status(403).json({ error: 'forbidden', message: 'You do not have access to this project' });
      return;
    }

    const jobs = await prisma.outbox.findMany({
      where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: projectId } },
      orderBy: { createdAt: 'desc' },
    });
    forgetAuraBefore(req.auth!.wallet, jobs.map((job) => job.confirmedAt));
    const passphrase = networkPassphrase();
    res.json({ payouts: jobs.map((job) => serializePayout(job, passphrase)) });
  } catch (error) {
    console.error('Payouts list error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * Returns true for a confirmed payment. Otherwise any observation or retirement
 * must commit with the requeue, only against the failure and hash just inspected.
 * 'changed': the row moved on while the ledger was asked, so nothing was written.
 */
async function reconcileBeforeRetry(job: Outbox): Promise<boolean | 'changed' | Prisma.OutboxUpdateManyMutationInput> {
  if (job.confirmedAt) {
    // Repair rows left both confirmed and failed by an interrupted retry on an older server.
    await prisma.outbox.update({
      where: { id: job.id },
      data: { processedAt: new Date(), failedAt: null, lockedBy: null, lockedAt: null, lastError: null },
    });
    return true;
  }
  if (!job.txXdr && job.txHash) throw new HorizonUnavailableError();
  if (!job.txXdr) return false;
  const { firstFailure, ...payload } = job.payload as unknown as PayoutPayload;
  const result = await reconcilePayoutForRetry(job.txXdr, networkPassphrase(), firstFailure);
  const { outcome, txHash } = result;
  if (txHash !== job.txHash) throw new HorizonUnavailableError();
  if (result.outcome === 'checking') return failureWait(payload, result);
  if (outcome === 'confirmed') {
    const delivery = await deliveryOf(job.txXdr, txHash, networkPassphrase(), result.resultXdr);
    // Another retry may have kept a reported failure since this one read the row: then one success is not enough.
    return (await confirmPayout(prisma, job, txHash, delivery, undefined, job.failedAt)) || 'changed';
  }
  if (result.outcome === 'pending') return false;
  const next = result.outcome === 'failed' && wantsUsdc(payload) ? usdcAfterFailure(payload, result.failureCode) : null;
  return retiredPayout(withEarlier(next ?? payload, { txHash, txXdr: job.txXdr, why: result.outcome === 'failed' ? 'failed' : 'dead' }));
}

/** One press allows one more payment, not a whole new round, once the gift has had all that the app signs by itself. */
function allowOneMore(job: Outbox, change: Prisma.OutboxUpdateManyMutationInput): Prisma.OutboxUpdateManyMutationInput {
  if (job.type !== 'QR_PAYOUT') return change;
  const payload = (change.payload ?? job.payload) as unknown as PayoutPayload;
  const earlier = payload.earlier ?? [];
  // An earlier payment that came back into the row is among them already.
  const held = job.txXdr && change.txXdr !== null && !earlier.some((old) => old.txHash === job.txHash) ? 1 : 0;
  const mostPayments = earlier.length + held + 1;
  return mostPayments <= MAX_PAYMENTS ? change : { ...change, payload: { ...payload, mostPayments } as unknown as Prisma.InputJsonValue };
}

/** A retry asked for a job that is not failed: it already completed, or it is queued or running. Only a payout is ever "paid". */
function notFailed(res: Response, job: Outbox | null): void {
  const completed = Boolean(job?.confirmedAt || job?.processedAt);
  res.status(400).json({
    error: 'job_not_failed',
    outcome: !completed ? 'already_retrying' : job?.type === 'QR_PAYOUT' && job.confirmedAt ? 'already_paid' : 'already_completed',
    message: completed ? 'This job has already completed' : 'This job is already queued or running',
  });
}

/**
 * Retry a failed outbox job (auth required)
 * POST /api/outbox/:id/retry
 */
router.post('/:id/retry', requireAuth, async (req: Request, res: Response) => {
  try {
    const jobId = req.params.id;

    // Fetch the job
    const job = await prisma.outbox.findUnique({
      where: { id: jobId },
    });

    if (!job) {
      res.status(404).json({ error: 'job_not_found', message: 'Outbox job not found' });
      return;
    }

    const projectId = (job.payload as { projectId?: string } | null)?.projectId;

    // Enforce access control based on job type and payload
    if (job.type === 'QR_PAYOUT' && projectId) {
      // QR_PAYOUT with projectId: require project ownership
      const hasAccess = await checkProjectOwnership(projectId, req);
      if (!hasAccess) {
        res.status(404).json({ error: 'job_not_found', message: 'Outbox job not found' });
        return;
      }
    } else {
      // Non-QR job or missing projectId: admin-only
      if (req.auth?.role !== 'admin') {
        res.status(404).json({ error: 'job_not_found', message: 'Outbox job not found' });
        return;
      }
    }

    // Only failed jobs can be retried; anything else says what it is doing instead.
    // outcome: requeued | checking | already_paid | already_completed | already_retrying | failed_again | horizon_unavailable
    if (!job.failedAt) {
      notFailed(res, job);
      return;
    }

    const retry = job.type === 'QR_PAYOUT' && await reconcileBeforeRetry(job);
    if (retry === true) {
      res.json({ success: true, outcome: 'already_paid', message: 'Payout was already on the ledger; recorded it' });
      return;
    }

    // Reset the job for retry, only from the very failure read above: of two retries sent at once one requeues it,
    // and a late one leaves a newer failure, whose bytes it has not looked at, as it is.
    const requeued = retry === 'changed' ? { count: 0 } : await prisma.outbox.updateMany({
      where: {
        id: jobId, failedAt: job.failedAt,
        ...(job.type === 'QR_PAYOUT' && job.txHash && { txHash: job.txHash, confirmedAt: null }),
      },
      data: {
        failedAt: null,
        lockedBy: null,
        lockedAt: null,
        runAfter: new Date(),
        attempts: 0, // Reset attempts
        lastError: null,
        ...allowOneMore(job, retry || {}),
      },
    });
    if (requeued.count === 0) {
      const now = await prisma.outbox.findUnique({ where: { id: jobId } });
      if (now?.failedAt) {
        res.status(409).json({
          error: 'payout_changed',
          outcome: 'failed_again',
          message: 'This job was retried in the meantime and is marked failed again. This request did not requeue it; retry it once more',
        });
        return;
      }
      notFailed(res, now);
      return;
    }

    // Bytes that stay may still be paid already: the worker looks once more and sends nothing before that.
    const checking = typeof retry === 'object' && !('txXdr' in retry);
    res.json(checking
      ? { success: true, outcome: 'checking', message: 'The earlier payment is being checked once more' }
      : { success: true, outcome: 'requeued', message: 'Job queued for retry' });
  } catch (error) {
    if (error instanceof HorizonUnavailableError) {
      // Without Horizon's answer a retry could pay twice, so refuse it.
      res.status(502).json({
        error: 'horizon_unavailable',
        outcome: 'horizon_unavailable',
        message: 'Could not check the payout on the network; try again',
      });
      return;
    }
    console.error('Outbox retry error:', error instanceof Error ? error.message : String(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

export default router;
