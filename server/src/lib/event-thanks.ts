import { prisma } from '../db/client.js';
import { readPresentation } from '../shared/presentation.js';
import { decimalToStroops, parseStroops } from './funding.js';
import { fromAtomic } from './ids.js';

/**
 * The private thank-you of a guest at an event: one for each paid ticket, whether it was scanned or collected from a
 * saved spot. Event, ticket, payment and host are found here in the server's own records, from the claim the reply
 * key proves (lib/event-reply-key.ts), never from the request. Nothing here writes to a payment, a ticket, an event
 * or a project. The thank-you of a gift to one person has its own rules (routes/thanks.ts).
 */
export type EventThanksRefusal = 'not_collected' | 'payment_not_confirmed' | 'payment_failed' | 'gift_unavailable';

export const EVENT_THANKS_REFUSALS: Record<EventThanksRefusal, string> = {
  not_collected: 'This gift was not collected, so there is nothing to thank for.',
  payment_not_confirmed: 'The payment of this gift is not confirmed yet. You can send a thank-you as soon as it is.',
  payment_failed: 'The payment of this gift did not go through, so there is nothing to thank for yet.',
  gift_unavailable: 'A thank-you cannot be sent for this gift.',
};

export interface PaidTicket {
  qrCodeId: string;
  payoutId: string;
  hostWallet: string;
  reply: { createdAt: Date } | null;
}

const ticketFields = {
  id: true, status: true, claimTxHash: true,
  thankYou: { select: { createdAt: true } },
  qrEvent: {
    select: {
      id: true, eventType: true, amountAtomic: true,
      project: { select: { id: true, kind: true, ownerWallet: true } },
    },
  },
} as const;

/** The ticket of a claim, as a scan booked it, or as the saved spot that held it did. */
async function ticketOf(claimId: string) {
  const scanned = await prisma.qrCode.findUnique({ where: { id: claimId }, select: ticketFields });
  if (scanned) return { ticket: scanned, pass: null };
  const pass = await prisma.claimPass.findUnique({
    where: { id: claimId },
    select: {
      id: true, status: true, projectId: true, walletAddress: true, claimTxHash: true, reservedAmount: true,
      qrCode: { select: ticketFields },
    },
  });
  return { ticket: pass?.qrCode ?? null, pass };
}

/** The paid ticket behind a claim, or why there is none to thank for. */
export async function paidTicketOf(claimId: string): Promise<PaidTicket | EventThanksRefusal> {
  // The payment first: its confirmation and the ticket's receipt are booked together, so a ticket read after a
  // confirmed payment has its receipt.
  const job = await prisma.outbox.findUnique({
    where: { dedupeKey: 'qr_payout:' + claimId },
    select: { id: true, type: true, txHash: true, confirmedAt: true, failedAt: true, payload: true },
  });
  const { ticket, pass } = await ticketOf(claimId);
  // Without a payment the gift was never collected this way, unless the old record of a paid one was archived.
  const collected = pass ? pass.status === 'REDEEMED' : ticket?.status === 'USED' && ticket.claimTxHash !== null;
  if (!job) return collected ? 'gift_unavailable' : 'not_collected';
  // A payment that was signed may still arrive: only one that never was did not go through (as on the receipt).
  if (!job.confirmedAt) return job.failedAt && !job.txHash ? 'payment_failed' : 'payment_not_confirmed';

  const payout = job.payload;
  if (!ticket || !payout || typeof payout !== 'object' || Array.isArray(payout)) return 'gift_unavailable';
  const event = ticket.qrEvent;
  const { project } = event;
  const amount = event.amountAtomic;
  if (
    job.type !== 'QR_PAYOUT' || job.failedAt || !job.txHash || job.txHash !== ticket.claimTxHash ||
    ticket.status !== 'USED' || project.kind !== 'QR_EVENT' || event.eventType === 'DIRECT' || !project.ownerWallet ||
    payout.claimId !== claimId || payout.eventId !== event.id || payout.projectId !== project.id ||
    amount <= 0n || payout.amountAtomic !== amount.toString() ||
    typeof payout.amount !== 'string' || !/^\d+(\.\d{1,7})?$/.test(payout.amount) || parseStroops(payout.amount) !== amount ||
    (payout.deliveredAsset === 'XLM' && payout.deliveredAmountAtomic !== payout.amountAtomic)
  ) {
    return 'gift_unavailable';
  }
  const agrees = pass
    ? payout.sponsorType === 'CLAIM_PASS' && payout.codeId === ticket.id && pass.status === 'REDEEMED' &&
      pass.projectId === project.id && pass.claimTxHash === job.txHash && pass.walletAddress === payout.recipient &&
      decimalToStroops(pass.reservedAmount) === amount
    : payout.sponsorType === 'QR_EVENT';
  if (!agrees) return 'gift_unavailable';
  return { qrCodeId: ticket.id, payoutId: job.id, hostWallet: project.ownerWallet, reply: ticket.thankYou };
}

/** Reply and alert are one nested write: both rows, or neither. Whoever comes second reads when the first was saved. */
export async function saveEventThanks({ qrCodeId, payoutId, hostWallet }: PaidTicket, text: string) {
  try {
    const notice = await prisma.notification.create({
      data: {
        walletAddress: hostWallet, type: 'THANK_YOU', title: 'Thank-you', message: 'You received a thank-you',
        eventThankYou: { create: { qrCodeId, payoutId, text } },
      },
      select: { eventThankYou: { select: { createdAt: true } } },
    });
    if (!notice.eventThankYou) throw new Error('missing_reply');
    return { reply: notice.eventThankYou, created: true };
  } catch (error) {
    if ((error as { code?: string })?.code !== 'P2002') throw error;
    const reply = await prisma.eventThankYou.findUniqueOrThrow({ where: { qrCodeId }, select: { createdAt: true } });
    return { reply, created: false };
  }
}

/** What the host of the event reads when they open one; null for anybody else's, or for no such alert. */
export async function eventThanksFor(notificationId: string, walletAddress: string) {
  const reply = await prisma.eventThankYou.findFirst({
    where: {
      notificationId,
      notification: { walletAddress, type: 'THANK_YOU' },
      qrCode: { qrEvent: { project: { ownerWallet: walletAddress } } },
    },
    select: {
      text: true, createdAt: true,
      qrCode: {
        select: {
          id: true, assignedContact: true, metadata: true,
          qrEvent: {
            select: {
              id: true, eventType: true, amountAtomic: true, metadata: true,
              project: { select: { id: true, name: true, assetCode: true } },
            },
          },
        },
      },
    },
  });
  if (!reply) return null;
  const { qrCode: ticket, text, createdAt } = reply;
  const { qrEvent: event } = ticket;
  // The number the host sees on the project's page: the ticket's place, oldest first.
  const ticketNumber = await prisma.qrCode.count({ where: { eventId: event.id, id: { lte: ticket.id } } });
  return {
    text, createdAt, read: true,
    event: {
      name: event.project.name,
      ticketNumber,
      // Nobody has proven a name at an event. An invited ticket has the address the host sent it to; on an Assigned
      // event the same column holds a contact's id, which says nothing here.
      emailedTo: event.eventType === 'ASSIGNED' ? null : ticket.assignedContact,
    },
    gift: {
      projectId: event.project.id,
      amount: fromAtomic(event.amountAtomic),
      assetCode: event.project.assetCode,
      presentation: readPresentation(ticket.metadata ?? event.metadata),
    },
  };
}
