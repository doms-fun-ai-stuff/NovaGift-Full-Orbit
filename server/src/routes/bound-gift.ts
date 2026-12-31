/**
 * Bound gifts (feature 04): the link's answer, the recipient's private read, collect and reply, and the sender's
 * record. lib/bound-gift.ts says what a bound gift is and who its recipient is.
 *
 * - GET  /api/bound-gifts/:locator          the recipient: the private view. Anyone else: the generic answer.
 * - POST /api/bound-gifts/:locator/collect  the recipient only. Paid to the stored wallet through the collect core.
 * - GET, POST /api/bound-gifts/:locator/reply  the recipient only, through the reply core.
 * - GET  /api/bound-gifts/sent/:projectId   the sender only: each bound gift of the project, with its link.
 *
 * Everyone but the recipient gets one answer, the same bytes whether they are signed out, signed in as anyone else,
 * on another network, or asking about a gift that does not exist: the generic body on the link, 401 on a write.
 * Nothing here reads the setting that allows new bound gifts: it gates creation only, and these routes serve gifts
 * that exist (a test scans the source for any mention of it outside the two creating routes).
 * No GET writes anything, not even the expiry of a hold whose time is up. No answer may be cached.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from '../db/client.js';
import { INTERNAL_ERROR, failureSummary } from '../lib/api-errors.js';
import {
  GENERIC_ANSWER,
  SIGN_IN_REQUIRED,
  isBoundGift,
  isLocator,
  isRecipient,
  recipientView,
  senderView,
  sessionOf,
} from '../lib/bound-gift.js';
import { now } from '../lib/clock.js';
import { networkPassphrase } from '../lib/funding.js';
import { serializePayout } from '../lib/payout-reconcile.js';
import { rateLimiters } from '../lib/rate-limiter.js';
import { privateResponse } from '../middlewares/privateResponse.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { redeemPass, type CollectAnswer } from './qr.js';
import { giftReply } from './thanks.js';

const router = Router();
router.use(privateResponse);

/** What the two views read of a bound pass. Its token marker is read too, for the collect core only. */
const GIFT = {
  id: true, tokenHash: true, status: true, email: true, reservedAmount: true, expiresAt: true, redeemedAt: true,
  boundWallet: true, boundNetwork: true, boundLocator: true,
  project: {
    select: {
      assetCode: true,
      qrEvent: {
        select: { metadata: true, startAt: true, endAt: true, graceMinutes: true, redemptionEndsAt: true, redemptionMode: true },
      },
    },
  },
  recipient: { select: { id: true, name: true } },
  thankYou: { select: { text: true, createdAt: true, notificationId: true } },
} as const;

/**
 * The gift a locator names, for a session of its recipient only: the stored wallet, on the stored network. Null for
 * everyone and everything else, so no caller can tell which of those it was. Without a verified session nothing is
 * read from the database: a link preview, a signed-out visitor and an expired sign-in stop here.
 */
async function giftForRecipient(req: Request) {
  const session = sessionOf(req);
  if (!session || !isLocator(req.params.locator)) return null;
  const gift = await prisma.claimPass.findUnique({ where: { boundLocator: req.params.locator }, select: GIFT });
  return gift && isBoundGift(gift) && isRecipient(session, gift) ? gift : null;
}

/** The gift's payout as the existing payout path recorded it: one job per pass, or none before collection. */
async function payoutOf(passId: string) {
  const job = await prisma.outbox.findUnique({ where: { dedupeKey: `qr_payout:${passId}` } });
  return job ? serializePayout(job, networkPassphrase()) : null;
}

/**
 * ENDED: the sender cancelled the gift before its expiry (the organizer's release route). It is no longer
 * available and cannot be collected. Once its own expiry has passed it reads EXPIRED like any other.
 */
function endedEarly(gift: { status: string; expiresAt: Date }, at: Date): boolean {
  return gift.status === 'EXPIRED' && gift.expiresAt > at;
}

function fail(res: Response, error: unknown, label: string) {
  console.error(`${label} error:`, failureSummary(error));
  return res.status(500).json(INTERNAL_ERROR);
}

/**
 * The sender's record of a project's bound gifts: recipient, amount, state, the link, the payment and the reply
 * received. The sender only, by wallet (not an administrator), and only gifts bound on this server's network. A
 * project that does not exist and one that is someone else's answer alike. Sharing again reads the same link here.
 */
router.get('/sent/:projectId', requireAuth, async (req: Request, res: Response) => {
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.projectId }, select: { ownerWallet: true } });
    if (!req.auth?.wallet || !project || project.ownerWallet !== req.auth.wallet) {
      return res.status(404).json({ error: 'not_found', message: 'No such gift' });
    }
    const gifts = await prisma.claimPass.findMany({
      where: { projectId: req.params.projectId, boundWallet: { not: null }, boundNetwork: networkPassphrase() },
      orderBy: { issuedAt: 'asc' },
      select: GIFT,
    });
    const at = now();
    return res.json({
      gifts: await Promise.all(gifts.map(async (gift) => {
        const view = senderView(gift, await payoutOf(gift.id), at, env.QR_BASE_URL);
        return endedEarly(gift, at) ? { ...view, status: 'ENDED' as const } : view;
      })),
    });
  } catch (error) {
    return fail(res, error, 'Bound gift record');
  }
});

/** The link. The recipient reads the gift; anyone else, and any locator that names nothing, gets the generic body. */
router.get('/:locator', rateLimiters.claimPassStatus, async (req: Request, res: Response) => {
  try {
    const gift = await giftForRecipient(req);
    if (!gift) return res.json(GENERIC_ANSWER);
    const at = now();
    const view = recipientView(gift, await payoutOf(gift.id), at);
    return res.json(endedEarly(gift, at) ? { ...view, status: 'ENDED' as const } : view);
  } catch (error) {
    return fail(res, error, 'Bound gift read');
  }
});

// What is paid comes from the stored row alone: the stored wallet, in XLM, with no memo. A request may be empty, or
// name that same wallet; another wallet (a muxed form included), another asset or a memo is refused.
const CollectBody = z.object({ wallet: z.string().optional() }).strict();

/** Records what the collect core answers, so that a booking made a moment ago by another request reads as the same booking. */
function recorder() {
  const answer = {
    code: 200,
    body: undefined as unknown,
    status(code: number) {
      answer.code = code;
      return answer;
    },
    json(body: unknown) {
      answer.body = body;
      return answer;
    },
  };
  return answer satisfies CollectAnswer;
}

/**
 * Collect: an explicit request by the recipient's session. The existing collect core (redeemPass in routes/qr.ts)
 * books it under the event lock and queues the one payout job of this pass, to the stored wallet. Collecting again,
 * from any tab or device, or losing a race with another collection, answers the same booking: pending until the
 * ledger settles it, then the same receipt.
 */
router.post('/:locator/collect', rateLimiters.claim, async (req: Request, res: Response) => {
  try {
    const gift = await giftForRecipient(req);
    if (!gift) return res.status(401).json(SIGN_IN_REQUIRED);
    const body = CollectBody.safeParse(req.body ?? {});
    if (!body.success) {
      return res.status(400).json({ error: 'invalid_request', message: 'A collection names nothing, or only the wallet the gift was sent to' });
    }
    if (body.data.wallet !== undefined && body.data.wallet !== gift.boundWallet) {
      return res.status(403).json({ error: 'wallet_mismatch', message: 'This gift can only be paid to the wallet it was sent to' });
    }
    if (gift.status !== 'REDEEMED') {
      const answer = recorder();
      await redeemPass({ params: {}, body: { wallet: gift.boundWallet, receiveAsset: 'XLM' } }, answer, { tokenHash: gift.tokenHash });
      const refused = answer.code !== 200 && (answer.body as { error?: unknown } | undefined)?.error !== 'already_redeemed';
      if (refused) return res.status(answer.code).json(answer.body);
    }
    const booked = await prisma.claimPass.findUnique({ where: { id: gift.id }, select: GIFT });
    if (!booked) return res.status(401).json(SIGN_IN_REQUIRED);
    return res.json(recipientView(booked, await payoutOf(booked.id), now()));
  } catch (error) {
    return fail(res, error, 'Bound gift collect');
  }
});

/**
 * The reply: by the recipient's session, on any device, through the existing reply core (giftReply in
 * routes/thanks.ts): only after the payment is confirmed, once, the reply and the sender's alert in one write.
 */
async function reply(req: Request, res: Response) {
  try {
    const gift = await giftForRecipient(req);
    if (!gift) return res.status(401).json(SIGN_IN_REQUIRED);
    return await giftReply(req, res, gift.id);
  } catch (error) {
    return fail(res, error, 'Bound gift reply');
  }
}
router.get('/:locator/reply', rateLimiters.claimPassStatus, (req: Request, res: Response) => reply(req, res));
router.post('/:locator/reply', (req: Request, res: Response) => reply(req, res));

export default router;
