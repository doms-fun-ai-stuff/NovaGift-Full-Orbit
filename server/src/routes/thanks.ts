import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { prisma } from '../db/client.js';
import { now } from '../lib/clock.js';
import { parseStroops } from '../lib/funding.js';
import { isPersonalGift } from '../lib/personal-gift.js';
import { isBoundGift } from '../lib/bound-gift.js';
import { giftWords } from '../lib/gift-design.js';
import { claimProvenBy } from '../lib/event-reply-key.js';
import { EVENT_THANKS_REFUSALS, eventThanksFor, paidTicketOf, saveEventThanks } from '../lib/event-thanks.js';
import { fromAtomic } from '../lib/ids.js';
import { privateResponse } from '../middlewares/privateResponse.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { readPresentation } from '../shared/presentation.js';

const router = Router();
router.use(privateResponse);

// Match PostgreSQL's character count, including emoji. Reject invalid Unicode and NUL before storage.
const Note = z
  .object({
    text: z.string().trim().min(1).refine((s) =>
      !s.includes('\0') && !/[\uD800-\uDFFF]/u.test(s) && Array.from(s).length <= 240
    ),
  })
  .strict();
const replyFields = { createdAt: true } as const;

// A single-recipient gift must match the entire paid debit, without rounding a damaged decimal.
function matchesPaidAmount(amount: string, event: { amountAtomic: bigint; paidAtomic: bigint } | null) {
  return event && event.amountAtomic > 0n && event.paidAtomic === event.amountAtomic &&
    amount === fromAtomic(event.paidAtomic);
}

async function passForReply(where: { replyKeyHash: string } | { id: string }) {
  return prisma.claimPass.findUnique({
    where,
    select: {
      id: true, status: true, redeemedAt: true, expiresAt: true, boundWallet: true,
      email: true, walletAddress: true, claimTxHash: true, qrCodeId: true, projectId: true, reservedAmount: true,
      recipient: { select: { id: true, status: true, projectId: true, email: true, wallet: true, amount: true } },
      project: {
        select: {
          ownerWallet: true, kind: true, _count: { select: { recipients: true } },
          qrEvent: {
            select: {
              id: true, eventType: true, metadata: true, amountAtomic: true, paidAtomic: true,
              fundedAtomic: true, refundedAtomic: true,
            },
          },
        },
      },
      thankYou: { select: replyFields },
    },
  });
}

/** A nested write commits both rows or neither. A racing writer loses on the pass primary key. */
async function saveReply(claimPassId: string, walletAddress: string, text: string) {
  try {
    const notice = await prisma.notification.create({
      data: {
        walletAddress, type: 'THANK_YOU', title: 'Thank-you', message: 'You received a thank-you',
        thankYou: { create: { claimPassId, text } },
      },
      select: { thankYou: { select: replyFields } },
    });
    if (!notice.thankYou) throw new Error('missing_reply');
    return { reply: notice.thankYou, created: true };
  } catch (error) {
    if ((error as { code?: string })?.code !== 'P2002') throw error;
    const reply = await prisma.giftThankYou.findUniqueOrThrow({ where: { claimPassId }, select: replyFields });
    return { reply, created: false };
  }
}

/**
 * The reply core: the handler of the two browser-held-key routes below, and, with `boundPassId`, of a bound gift's
 * own reply routes (routes/bound-gift.ts), which have checked the recipient's session. Then the pass is found by
 * its id instead of by a key, and there is no payout id to compare. Every other check, the one write of reply and
 * alert together, and the lost-race read are the same for both.
 */
export async function giftReply(req: Request, res: Response, boundPassId?: string) {
  const credential = /^GiftReply ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '');
  const denied = () => res.status(401).json({ error: 'invalid_credential' });
  const unavailable = () => res.status(409).json({ error: 'gift_unavailable' });
  const where = boundPassId
    ? { id: boundPassId }
    : credential && { replyKeyHash: createHash('sha256').update(credential[1]).digest('hex') };
  if (!where) return denied();

  try {
    const pass = await passForReply(where);
    // By stored type, never by a setting: a bound gift answers only its own routes, an ordinary gift only its key.
    if (!pass || isBoundGift(pass) !== !!boundPassId) return denied();
    const job = await prisma.outbox.findUnique({
      where: { dedupeKey: `qr_payout:${pass.id}` },
      select: { id: true, type: true, confirmedAt: true, failedAt: true, txHash: true, payload: true },
    });
    if (job && !boundPassId && job.id !== req.params.payoutId) return denied();

    const { project, recipient } = pass;
    const event = project.qrEvent;
    if (
      pass.status !== 'REDEEMED' || !pass.redeemedAt || pass.redeemedAt > pass.expiresAt ||
      !pass.walletAddress || !pass.claimTxHash || !project.ownerWallet || !event ||
      recipient?.status !== 'OPENED' || !isPersonalGift(pass, recipient)
    ) {
      return unavailable();
    }

    // With one recipient the whole DIRECT total must be paid. Only excess can have been returned.
    if (!matchesPaidAmount(pass.reservedAmount.toFixed(), event) ||
        !matchesPaidAmount(recipient.amount.toFixed(), event) ||
        event.fundedAtomic - event.refundedAtomic < event.amountAtomic) {
      return unavailable();
    }

    // The pass and recipient are already redeemed/opened while the payout is still queued.
    const payout = job?.payload;
    if (
      job?.type !== 'QR_PAYOUT' || !job.confirmedAt || job.failedAt || job.txHash !== pass.claimTxHash ||
      !payout || typeof payout !== 'object' || Array.isArray(payout) ||
      payout.sponsorType !== 'GIFT' || payout.claimId !== pass.id || payout.projectId !== pass.projectId ||
      payout.eventId !== event.id || payout.recipientId !== recipient.id || payout.recipient !== pass.walletAddress ||
      payout.amountAtomic !== event.amountAtomic.toString() ||
      typeof payout.amount !== 'string' || !/^\d+(\.\d{1,7})?$/.test(payout.amount) ||
      parseStroops(payout.amount) !== event.amountAtomic ||
      (payout.deliveredAsset === 'XLM' && payout.deliveredAmountAtomic !== payout.amountAtomic)
    ) {
      return unavailable();
    }

    let reply = pass.thankYou;
    let created: boolean | undefined;
    // Reply window for both GET and Send. Only a new reply closes at the pass deadline.
    // Not for a bound gift, by its stored type: its deadline governs only collecting it. Once its payment is confirmed
    // (checked above), its one reply stays open after the deadline (check B-23).
    if (!reply && !isBoundGift(pass) && now() > pass.expiresAt) return unavailable();
    if (req.method === 'POST') {
      const note = Note.safeParse(req.body);
      if (!note.success) return res.status(400).json({ error: 'invalid_note' });
      if (reply) created = false;
      else ({ reply, created } = await saveReply(pass.id, project.ownerWallet, note.data.text));
    }
    return res.json({
      senderName: giftWords(event.metadata).senderName,
      reply: reply ? { createdAt: reply.createdAt } : null,
      created,
    });
  } catch {
    return res.status(500).json({ error: 'thanks_unavailable' });
  }
}

// Two arguments only: Express's `next` must never arrive as `boundPassId`.
router.get('/gifts/:payoutId', (req, res) => giftReply(req, res));
router.post('/gifts/:payoutId', (req, res) => giftReply(req, res));

/**
 * A guest at an event thanks its host, from the browser that collected the ticket's gift.
 * POST /api/thanks/event  { text }, with the key from the answer of that collection.
 * There is nothing to read here first: a repeat answers when the one reply was saved, and changes nothing.
 */
router.post('/event', async (req, res) => {
  const claimId = claimProvenBy(req.headers.authorization);
  if (!claimId) return res.status(401).json({ error: 'invalid_credential' });
  try {
    const paid = await paidTicketOf(claimId);
    if (typeof paid === 'string') return res.status(409).json({ error: paid, message: EVENT_THANKS_REFUSALS[paid] });
    const note = Note.safeParse(req.body);
    if (!note.success) return res.status(400).json({ error: 'invalid_note' });
    const { reply, created } = paid.reply ? { reply: paid.reply, created: false } : await saveEventThanks(paid, note.data.text);
    return res.json({ reply: { createdAt: reply.createdAt }, created });
  } catch {
    return res.status(500).json({ error: 'thanks_unavailable' });
  }
});

router.post('/notifications/:notificationId/open', requireAuth, async (req, res) => {
  const walletAddress = req.auth?.wallet;
  if (!walletAddress) return res.status(401).json({ error: 'invalid_token' });
  const { notificationId } = req.params;
  try {
    const reply = await prisma.giftThankYou.findFirst({
      where: {
        notificationId,
        notification: { walletAddress, type: 'THANK_YOU' },
        claimPass: { project: { ownerWallet: walletAddress } },
      },
      select: {
        text: true, createdAt: true,
        claimPass: {
          select: {
            email: true, projectId: true, reservedAmount: true,
            recipient: { select: { name: true } },
            project: { select: { assetCode: true, qrEvent: { select: { metadata: true, amountAtomic: true, paidAtomic: true } } } },
          },
        },
      },
    });
    const fromEvent = reply ? null : await eventThanksFor(notificationId, walletAddress);
    if (!fromEvent && (!reply || !matchesPaidAmount(reply.claimPass.reservedAmount.toFixed(), reply.claimPass.project.qrEvent))) {
      return res.status(404).json({ error: 'not_found' });
    }
    await prisma.notification.updateMany({
      where: { id: notificationId, walletAddress, read: false },
      data: { read: true, readAt: new Date() },
    });
    if (!reply) return res.json(fromEvent);
    const { text, createdAt, claimPass } = reply;
    return res.json({
      text, recipientLabel: claimPass.recipient?.name.trim() || claimPass.email, createdAt, read: true,
      gift: {
        projectId: claimPass.projectId,
        amount: claimPass.reservedAmount.toFixed(),
        assetCode: claimPass.project.assetCode,
        presentation: readPresentation(claimPass.project.qrEvent?.metadata),
      },
    });
  } catch {
    return res.status(500).json({ error: 'thanks_unavailable' });
  }
});

export default router;
