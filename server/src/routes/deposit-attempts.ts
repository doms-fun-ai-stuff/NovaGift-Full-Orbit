/**
 * The deposit reservation's routes: a project's payment is prepared and reserved
 * on the server before the browser may ask a wallet to sign it.
 *
 * Mounted on /api/qr before the Studio routes. It answers only
 * POST /projects/:id/deposits/prepare and POST /projects/:id/deposits/reconcile;
 * verifying a deposit by its hash (POST /projects/:id/deposits) and the scan stay
 * in qr.ts.
 */
import { Router, type Request, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db/client.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { distributionAddress } from '../lib/funding.js';
import { IDEMPOTENCY_KEY, prepareDeposit, reconcileProject } from '../lib/deposit-attempt.js';
import type { HorizonReader } from '../lib/deposit-history.js';
import { INTERNAL_ERROR, failureSummary, validationFailed } from '../lib/api-errors.js';

const PrepareSchema = z.object({
  expectedDueAtomic: z.string().regex(/^[1-9]\d{0,18}$/, 'Send the amount due in stroops, as a positive whole number'),
});

const INVALID_KEY = {
  error: 'invalid_idempotency_key',
  message: 'Idempotency-Key must be 8 to 128 letters, digits, dots, dashes, colons or underscores',
} as const;

export interface DepositAttemptRouterDeps {
  /** The database client (default: the server's own). */
  db?: PrismaClient;
  /** Every Horizon read of the reservation (default: the server's own Horizon). */
  horizon?: HorizonReader;
  /** Real time in milliseconds (default: Date.now). */
  clock?: () => number;
  /** The least time between two looks at the ledger for one project and wallet (default: the library's 15 seconds). */
  lookIntervalMs?: number;
  /** The least time between two lookups of a reservation in a request's way (default: the library's 15 seconds). */
  heldLookupIntervalMs?: number;
}

export function depositAttemptRouter(deps: DepositAttemptRouterDeps = {}): Router {
  const router = Router();
  const db = deps.db ?? prisma;
  const clock = deps.clock ?? Date.now;

  /**
   * A refusal one of these routes makes itself. Like every refusal of the reservation it says what the
   * server's clock shows as it answers (serverTime, see lib/deposit-attempt.ts).
   */
  function refuse(res: Response, status: number, body: object): void {
    res.status(status).json({ ...body, serverTime: new Date(clock()).toISOString() });
  }

  /** The project when the signed-in wallet owns it. Otherwise the refusal has been sent and this is null. */
  async function ownedProject(req: Request, res: Response) {
    const project = await db.project.findUnique({ where: { id: req.params.id }, include: { qrEvent: true } });
    // A missing project is 404 for everyone, so a stale link is not mistaken for an expired session.
    if (!project) {
      refuse(res, 404, { error: 'project_not_found', message: 'Project not found' });
      return null;
    }
    // The payment's source is the owner's wallet, so only that wallet may ask: an administrator
    // manages a project but cannot pay from its owner's account.
    const ownerWallet = project.ownerWallet;
    if (ownerWallet === null || ownerWallet !== req.auth?.wallet) {
      refuse(res, 403, { error: 'forbidden', message: 'Only the wallet that owns this project can prepare its payment' });
      return null;
    }
    return { ...project, ownerWallet };
  }

  /** The project's ledger row and the distribution account, or null after answering 400 or 503 as the other deposit routes do. */
  function fundable(project: NonNullable<Awaited<ReturnType<typeof ownedProject>>>, res: Response) {
    if (!project.qrEvent) {
      refuse(res, 400, { error: 'not_qr_event', message: 'Create the event before funding it' });
      return null;
    }
    const destination = distributionAddress();
    if (!destination) {
      refuse(res, 503, { error: 'distribution_not_configured', message: 'Deposits are not enabled on this server' });
      return null;
    }
    return {
      // The status is the row's own, read a moment ago: prepare offers nothing for a project its organizer has ended.
      project: { id: project.id, ownerWallet: project.ownerWallet, createdAt: project.createdAt, status: project.status },
      eventId: project.qrEvent.id,
      distributionAddress: destination,
    };
  }

  /**
   * Prepare the one payment a project may have in flight
   * POST /api/qr/projects/:id/deposits/prepare  { expectedDueAtomic }, header Idempotency-Key
   *
   * 200 { attempt, xdr, networkPassphrase, horizonUrl, deposit, funding, serverTime }: the reservation
   * is stored before this is sent. Every other answer carries no transaction (see lib/deposit-attempt.ts).
   * Every time is an ISO 8601 UTC string, every amount a stroop string, txHash 64 lower-case hex.
   * Every answer carries serverTime, this server's clock as it answers: beside error and message in a
   * refusal, for the page's wording; in the 200 so that the page can see how much of attempt.validUntil
   * is left before it opens a wallet prompt. The server itself releases the stored payment to its window
   * until the limit, however little is left: the same call is the confirmation before submitting.
   *
   * What the browser checks the transaction against before it asks the wallet:
   * - its fee is the network base fee (one operation), and deposit.networkFeeAtomic is that fee: the
   *   transaction's fee is at most deposit.networkFeeAtomic;
   * - its time bounds are minTime 0 and maxTime = attempt.validUntil (validUntil IS the transaction's
   *   maxTime, in whole seconds, written as an ISO 8601 UTC string);
   * - networkPassphrase is the one the transaction was built for, the same as funding.deposit.networkPassphrase.
   * 429 look_throttled (Retry-After, retryAfterSeconds) when this project's ledger was looked at for this
   * wallet less than 15 seconds ago; the preparing window asking again is never throttled.
   * 503 network_fee_high when the network asks more than 10,000 stroops for the operation (the payout worker's own
   * cap): nothing is built and nothing reserved.
   * 409 not_eligible { reason: 'event_ended' } for a project its organizer has ended (status ENDED, the state
   * from which the refund is allowed; not its end time): no payment is offered, also not to the window that
   * prepared one before the end and asks again. It reads nothing and comes before every other refusal of the
   * reservation. Recording is not affected: reconcile below, the hash post and the scan work after the end.
   * The same with reason 'gifts_sent' for a Standard project (or a front-page gift) whose gifts were all sent:
   * at least one recipient has a pass and none is without one. A QR event is never refused for it.
   * And with reason 'distribution_wallet' when the owner's wallet is the distribution account itself.
   * Order of refusals: 409 funding_in_progress for a reservation inside its time limit (another window's,
   * or this wallet's for another project) comes before any look_throttled, which stands only in front of
   * a request that goes on to look at the ledger. Before that answer the reservation's own hash is looked
   * up, at most once per project and wallet every 15 seconds (a pace separate from the look's): a payment
   * that has already landed is recorded, and the answer is then 409 nothing_due or funding_changed with
   * recorded 1 instead; one that failed on the ledger is marked FAILED and the request goes on as an
   * ordinary prepare. The look's pace is prepare's and reconcile's own, per project and wallet, and is not
   * shared with the scan endpoint's pace in qr.ts.
   */
  router.post('/projects/:id/deposits/prepare', requireAuth, async (req: Request, res: Response) => {
    try {
      const project = await ownedProject(req, res);
      if (!project) return;
      const key = req.get('Idempotency-Key');
      if (key === undefined || !IDEMPOTENCY_KEY.test(key)) {
        refuse(res, 400, INVALID_KEY);
        return;
      }
      const parsed = PrepareSchema.safeParse(req.body);
      if (!parsed.success) {
        refuse(res, 400, validationFailed(parsed.error));
        return;
      }
      const scope = fundable(project, res);
      if (!scope) return;
      const answer = await prepareDeposit(
        { ...scope, idempotencyKey: key, expectedDueAtomic: BigInt(parsed.data.expectedDueAtomic) },
        { db, horizon: deps.horizon, clock: deps.clock, lookIntervalMs: deps.lookIntervalMs, heldLookupIntervalMs: deps.heldLookupIntervalMs }
      );
      res.status(answer.status).set(answer.headers ?? {}).json(answer.body);
    } catch (error) {
      console.error('Deposit prepare error:', failureSummary(error));
      refuse(res, 500, INTERNAL_ERROR);
    }
  });

  /**
   * Look for payments already made, without preparing one ("Check again")
   * POST /api/qr/projects/:id/deposits/reconcile  {}, header Idempotency-Key optional
   *
   * Settles an earlier reservation from the ledger and reads the owner's history, records what it
   * finds, and never builds, reserves or releases a payment.
   * 200 { funding, recorded, attempt, otherProjectId, serverTime }: attempt is null or this project's
   * unresolved reservation { route, state: 'PREPARED', amountAtomic, validUntil, mine, pastLimit }
   * (mine: the header's key prepared it; pastLimit: its time limit has passed by this server's clock),
   * with txHash only when mine is true: another window's reservation never shows its hash.
   * otherProjectId is the project of this wallet's unresolved reservation elsewhere, or null.
   * serverTime is this server's clock as it answers; every refusal carries it too.
   * 409 history_incomplete, 409 history_unreachable, 502 horizon_unavailable, 502 attempt_unverifiable (as
   * prepare: a reserved payment is on the ledger and the deposit rules refuse it; with otherProjectId when it
   * was reserved for another project of this wallet, whose payments it stops as well); 400, 403, 404 and 503 as
   * prepare; 429 look_throttled (Retry-After, retryAfterSeconds) when this project's ledger was looked at
   * for this wallet less than 15 seconds ago. Formats as in prepare's answers.
   */
  router.post('/projects/:id/deposits/reconcile', requireAuth, async (req: Request, res: Response) => {
    try {
      const project = await ownedProject(req, res);
      if (!project) return;
      const key = req.get('Idempotency-Key');
      if (key !== undefined && !IDEMPOTENCY_KEY.test(key)) {
        refuse(res, 400, INVALID_KEY);
        return;
      }
      const scope = fundable(project, res);
      if (!scope) return;
      const answer = await reconcileProject(
        { ...scope, idempotencyKey: key },
        { db, horizon: deps.horizon, clock: deps.clock, lookIntervalMs: deps.lookIntervalMs, heldLookupIntervalMs: deps.heldLookupIntervalMs }
      );
      res.status(answer.status).set(answer.headers ?? {}).json(answer.body);
    } catch (error) {
      console.error('Deposit reconcile error:', failureSummary(error));
      refuse(res, 500, INTERNAL_ERROR);
    }
  });

  return router;
}

export default depositAttemptRouter();
