/**
 * GET /api/activity/received: the gifts the signed-in wallet received, newest first.
 *
 * A gift is received once the ledger confirmed its payment to exactly this address, as stored on the payout. The
 * wallet comes from the session alone. The answer holds what the recipient's own page showed (routes/qr.ts,
 * lib/bound-gift.ts) without the private note: never an email address, a link, a code, a row id or the sender's wallet.
 *
 * No index is added for the address inside the payload: the read is over the payout jobs alone, one row for each gift
 * ever paid, as the count of Aura Points already is on every page (lib/aura.ts). It happens once when Activity opens,
 * within the budget of the signed-in dashboard reads (middlewares/venue.ts), which the bell does not spend.
 */
import { Router, type Request, type Response } from 'express';
import { prisma } from '../../db/client.js';
import { INTERNAL_ERROR, failureSummary } from '../../lib/api-errors.js';
import { isBoundGift } from '../../lib/bound-gift.js';
import { networkPassphrase } from '../../lib/funding.js';
import { giftWords } from '../../lib/gift-design.js';
import { serializePayout, type PayoutPayload } from '../../lib/payout-reconcile.js';
import { publicTitle } from '../../lib/studio-emails.js';
import { privateResponse } from '../../middlewares/privateResponse.js';
import { requireAuth } from '../../middlewares/requireAuth.js';
import { readPresentation, type Presentation } from '../../shared/presentation.js';

const NEWEST = 50;
/** Payouts that are gifts. A refund returns a host's own money. */
const GIFTS = ['QR_EVENT', 'CLAIM_PASS', 'GIFT'];

export interface ReceivedGift {
  /** What arrived, in 7-decimal units of this asset. */
  amountAtomic: string;
  assetCode: string;
  confirmedAt: string;
  txHash: string;
  explorerUrl: string | null;
  /** The name an emailed gift was signed with; null when there was none, and for a ticket. */
  senderName: string | null;
  /** The event or gift title, where the recipient's page showed one. */
  title: string | null;
  presentation: Presentation;
}

export async function receivedGifts(wallet: string): Promise<ReceivedGift[]> {
  const jobs = await prisma.outbox.findMany({
    where: {
      type: 'QR_PAYOUT',
      confirmedAt: { not: null },
      AND: [
        { payload: { path: ['recipient'], equals: wallet } },
        { OR: GIFTS.map((kind) => ({ payload: { path: ['sponsorType'], equals: kind } })) },
      ],
    },
    orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
    take: NEWEST,
  });
  const rows = jobs.map((job) => ({ payload: job.payload as unknown as PayoutPayload, payout: serializePayout(job, networkPassphrase()) }));
  const claims = rows.map(({ payload }) => payload.claimId);
  const [projects, tickets, passes] = await Promise.all([
    prisma.project.findMany({
      where: { id: { in: [...new Set(rows.map(({ payload }) => payload.projectId))] } },
      select: { id: true, name: true, qrEvent: { select: { eventType: true, metadata: true } } },
    }),
    prisma.qrCode.findMany({ where: { id: { in: claims } }, select: { id: true, metadata: true } }),
    prisma.claimPass.findMany({ where: { id: { in: claims } }, select: { id: true, boundWallet: true } }),
  ]);
  const projectOf = new Map(projects.map((project) => [project.id, project]));
  const lookOf = new Map(tickets.map((ticket) => [ticket.id, ticket.metadata]));
  const bound = new Set(passes.filter(isBoundGift).map(({ id }) => id));

  return rows.map(({ payload, payout }) => {
    const project = projectOf.get(payload.projectId);
    const event = project?.qrEvent;
    // An emailed gift's title may name its recipient's address, and the page of a gift tied to a wallet shows none.
    const title = !project || bound.has(payload.claimId) ? null : event?.eventType === 'DIRECT' ? publicTitle(project.name) : project.name;
    const arrived = payout.deliveredAsset && payout.deliveredAmountAtomic;
    return {
      amountAtomic: arrived ? payout.deliveredAmountAtomic! : payout.amountAtomic,
      assetCode: arrived ? payout.deliveredAsset! : payload.assetCode,
      confirmedAt: payout.confirmedAt!,
      txHash: payout.txHash!,
      explorerUrl: payout.explorerUrl,
      senderName: giftWords(event?.metadata).senderName,
      title,
      presentation: readPresentation(lookOf.get(payload.claimId) ?? event?.metadata),
    };
  });
}

const router = Router();

router.get('/', privateResponse, requireAuth, async (req: Request, res: Response) => {
  try {
    res.json({ gifts: await receivedGifts(req.auth!.wallet) });
  } catch (error) {
    console.error('Received gifts read error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

export default router;
