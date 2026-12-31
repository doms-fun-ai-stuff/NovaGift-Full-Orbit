/**
 * Funding a Studio event from USDC: the routes of the conversion (the local simulation; experimentally, behind a second switch, the public Testnet).
 *
 * Mounted on /api/qr after the deposit reservation's routes and before the Studio routes. It answers
 * only POST /projects/:id/funding/conversions/quote, /:attemptId/prepare and /:attemptId/confirm. The
 * deposit that follows a conversion is the ordinary POST /projects/:id/deposits/prepare
 * (routes/deposit-attempts.ts): there is no deposit route here.
 *
 * Formats: every time is an ISO 8601 UTC string, every amount a stroop string, every hash 64
 * lower-case hex. Every answer of these routes carries serverTime (this server's real clock as it
 * answers) and Cache-Control: private, no-store; a refusal is { error, message, serverTime, ...extras }.
 * conversion.serverNow inside a funding summary is the business clock, which a quote's countdown
 * starts from.
 *
 * 409 not_eligible says why in two fields. reason is the one a page reads on this route and on
 * deposits/prepare alike; for an event its organizer has ended it is 'event_ended' on both.
 * eligibilityReason is the funding block's own word (conversion.reason: 'project_closed' for that
 * state, else the same word as reason). A failed conversion's failureCode is Horizon's name for the
 * result (op_over_source_max, ...). 502 attempt_unverifiable: a transaction is on the ledger under the
 * conversion's hash and is not what was released; trying again will not change it (502
 * horizon_unavailable: the ledger could not be read; try again).
 */
import { Router, type Request, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { prisma } from '../db/client.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { IDEMPOTENCY_KEY, type PrepareAnswer, type PrepareDeps } from '../lib/deposit-attempt.js';
import type { HorizonReader } from '../lib/deposit-history.js';
import { confirmConversion, prepareConversion, quoteConversion, type ConversionScope } from '../lib/studio-conversion.js';
import { INTERNAL_ERROR, failureSummary } from '../lib/api-errors.js';

const INVALID_KEY = { error: 'invalid_idempotency_key', message: 'Send a valid Idempotency-Key.' } as const;

export interface StudioConversionRouterDeps {
  /** The database client (default: the server's own). */
  db?: PrismaClient;
  /** Every Horizon read the reservation makes for these routes (default: the server's own Horizon). */
  horizon?: HorizonReader;
  /** Real time in milliseconds (default: Date.now). */
  clock?: () => number;
  lookIntervalMs?: number;
  heldLookupIntervalMs?: number;
}

export function studioConversionRouter(deps: StudioConversionRouterDeps = {}): Router {
  const router = Router();
  const db = deps.db ?? prisma;
  const clock = deps.clock ?? Date.now;
  const libDeps: PrepareDeps = { db, horizon: deps.horizon, clock: deps.clock, lookIntervalMs: deps.lookIntervalMs, heldLookupIntervalMs: deps.heldLookupIntervalMs };

  function refuse(res: Response, status: number, body: object): void {
    res.status(status).json({ ...body, serverTime: new Date(clock()).toISOString() });
  }

  /** The project with its ledger row when the signed-in wallet owns it. Otherwise the refusal has been sent and this is null. */
  async function owned(req: Request, res: Response): Promise<ConversionScope | null> {
    const project = await db.project.findUnique({ where: { id: req.params.id }, include: { qrEvent: true } });
    if (!project) {
      refuse(res, 404, { error: 'project_not_found', message: 'Project not found' });
      return null;
    }
    const wallet = req.auth?.wallet;
    // Only the owner's wallet: the conversion is a transaction of that account, into that account.
    if (!wallet || project.ownerWallet !== wallet) {
      refuse(res, 403, { error: 'forbidden', message: 'Only the event owner can manage this conversion.' });
      return null;
    }
    if (!project.qrEvent) {
      refuse(res, 409, { error: 'not_eligible', message: 'This event cannot be funded from USDC right now.', reason: 'not_studio_event' });
      return null;
    }
    const { qrEvent, ...row } = project;
    return { project: row, event: qrEvent, wallet };
  }

  /** The request's key: a string when it is well formed, null when the header is absent, and false after refusing a malformed one (or an absent one that is required). */
  function keyOf(req: Request, res: Response, required: boolean): string | null | false {
    const key = req.get('Idempotency-Key');
    if (key === undefined && !required) return null;
    if (key === undefined || !IDEMPOTENCY_KEY.test(key)) {
      refuse(res, 400, INVALID_KEY);
      return false;
    }
    return key;
  }

  function handle(name: string, work: (req: Request, res: Response, scope: ConversionScope) => Promise<PrepareAnswer | null>) {
    return async (req: Request, res: Response) => {
      res.set('Cache-Control', 'private, no-store');
      try {
        const scope = await owned(req, res);
        if (!scope) return;
        const answer = await work(req, res, scope);
        if (answer) res.status(answer.status).set(answer.headers ?? {}).json(answer.body);
      } catch (error) {
        console.error('Studio conversion ' + name + ' error:', failureSummary(error));
        refuse(res, 500, INTERNAL_ERROR);
      }
    };
  }

  /**
   * A quote: the price in USDC of exactly the XLM still due
   * POST /api/qr/projects/:id/funding/conversions/quote
   *   { expectedDueAtomic, sourceAsset: { code: 'USDC', issuer }, acknowledgeConversionId? }, header Idempotency-Key (the quote's own key)
   * 201 { attempt, funding, serverTime }. The same key is answered again from the stored reply, with no ledger read.
   * Before a price is asked for, the ledger is looked at as before a deposit: an earlier deposit is credited and the
   * answer is then 409 nothing_due or funding_changed with recorded; an incomplete history asks for no price.
   */
  router.post('/projects/:id/funding/conversions/quote', requireAuth, handle('quote', async (req, res, scope) => {
    const key = keyOf(req, res, true);
    if (key === false || key === null) return null;
    return quoteConversion({ ...scope, key, body: req.body }, libDeps);
  }));

  /**
   * The conversion of a live quote, reserved before it is released
   * POST /api/qr/projects/:id/funding/conversions/:attemptId/prepare  {}, header Idempotency-Key (the window's key, kept in memory only)
   * 200 { attempt, xdr, networkPassphrase, horizonUrl, serverTime }. The same key gets the stored bytes again after every
   * fresh check, or 409 conversion_settled { attempt, funding } once its hash is on the ledger. Any other key gets no
   * transaction; once the server knows what became of the conversion, every key is answered conversion_settled.
   */
  router.post('/projects/:id/funding/conversions/:attemptId/prepare', requireAuth, handle('prepare', async (req, res, scope) => {
    const key = keyOf(req, res, true);
    if (key === false || key === null) return null;
    return prepareConversion({ ...scope, attemptId: req.params.attemptId, key, body: req.body }, libDeps);
  }));

  /**
   * What became of a conversion
   * POST /api/qr/projects/:id/funding/conversions/:attemptId/confirm  {}, header Idempotency-Key optional
   * 200 { attempt, funding, serverTime }. Works with the flag off.
   */
  router.post('/projects/:id/funding/conversions/:attemptId/confirm', requireAuth, handle('confirm', async (req, res, scope) => {
    const key = keyOf(req, res, false);
    if (key === false) return null;
    return confirmConversion({ ...scope, attemptId: req.params.attemptId, key: key ?? undefined, body: req.body }, libDeps);
  }));

  return router;
}

export default studioConversionRouter();
