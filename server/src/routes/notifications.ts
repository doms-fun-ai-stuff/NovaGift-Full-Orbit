import { isPaid } from '../lib/giftStatus.js';
import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../db/client.js';
import { NotificationType } from '../db/prisma-exports.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { failureSummary } from '../lib/api-errors.js';
import { syncUnlockAlerts } from '../lib/aura-alerts.js';

/**
 * A wallet's notifications. Every route needs a signed-in wallet (401 without
 * one) and only ever reads or changes that wallet's own notifications.
 */
const router = Router();
router.use(requireAuth);
/** The bell by a wallet named in the path: no page calls it and server.ts does not mount it. */
export const olderNotificationRoutes = Router();

const PageQuery = z.object({
  type: z.literal('thank_you').optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

interface NotificationData {
  id: string;
  type: 'envelope_received' | 'envelope_opened' | 'envelope_expired' | 'system' | 'thank_you';
  title: string;
  message: string;
  timestamp: number;
  read: boolean;
  envelopeId?: string;
  amountUsd?: number;
  asset?: string;
  actionUrl?: string;
}

interface NotificationSummary {
  totalUnread: number;
  pendingEnvelopes: number;
  recentNotifications: NotificationData[];
}

const callerOf = (req: Request) => req.auth!.wallet;

/** Adds notifications for the wallet's received and recently opened gifts that have none yet. */
async function syncEnvelopeNotifications(walletAddress: string): Promise<number> {
  const pendingEnvelopes = await prisma.envelope.findMany({ where: { recipient: walletAddress, status: 'FUNDED' } });
  for (const envelope of pendingEnvelopes) {
    const existing = await prisma.notification.findFirst({
      where: { walletAddress, envelopeId: envelope.id, type: NotificationType.ENVELOPE_RECEIVED },
    });
    if (!existing) {
      await prisma.notification.create({
        data: {
          type: NotificationType.ENVELOPE_RECEIVED,
          title: 'New Gift Received! 🎁',
          message: `You received a ${envelope.assetCode || envelope.asset} gift envelope`,
          walletAddress,
          envelopeId: envelope.id,
          asset: envelope.asset.toString(),
          actionUrl: `/open?e=${envelope.id}`,
          read: false,
        },
      });
    }
  }

  const recentlyOpened = await prisma.envelope.findMany({
    where: { sender: walletAddress, status: 'OPENED', openedAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } },
  });
  for (const envelope of recentlyOpened) {
    if (!isPaid(envelope)) continue;
    const existing = await prisma.notification.findFirst({
      where: { walletAddress, envelopeId: envelope.id, type: NotificationType.ENVELOPE_OPENED },
    });
    if (!existing) {
      await prisma.notification.create({
        data: {
          type: NotificationType.ENVELOPE_OPENED,
          title: 'Gift Claimed ✅',
          message: `Your ${envelope.assetCode || envelope.asset} gift was claimed`,
          walletAddress,
          envelopeId: envelope.id,
          asset: envelope.asset.toString(),
          read: false,
        },
      });
    }
  }
  return pendingEnvelopes.length;
}

// A purge of a pass or a ticket cascades to its reply but leaves the parent notification.
function visibleTo(walletAddress: string) {
  return {
    walletAddress,
    OR: [{ type: { not: 'THANK_YOU' as const } }, { thankYou: { isNot: null } }, { eventThankYou: { isNot: null } }],
  };
}

async function summaryFor(req: Request, res: Response) {
  const page = PageQuery.safeParse(req.query);
  if (!page.success) {
    return res.status(400).json({ ok: false, error: 'invalid_query', message: 'Use a limit of 1 to 50, a nonnegative offset and, if filtering, type=thank_you.' });
  }
  const walletAddress = callerOf(req);
  try {
    const pendingEnvelopes = await syncEnvelopeNotifications(walletAddress);
    // An unlock that cannot be announced now is announced at a later read: it never costs anyone their bell.
    await syncUnlockAlerts(walletAddress).catch((error) => console.error('Unlock alert error:', failureSummary(error)));
    const visible = visibleTo(walletAddress);
    const notifications = await prisma.notification.findMany({
      where: { ...visible, ...(page.data.type ? { type: 'THANK_YOU' as const } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: page.data.offset,
      take: page.data.limit,
    });
    const totalUnread = await prisma.notification.count({ where: { ...visible, read: false } });

    const recentNotifications: NotificationData[] = notifications.map((n: any) => ({
      id: n.id,
      type: n.type.toLowerCase(),
      title: n.title,
      message: n.message,
      timestamp: n.createdAt.getTime(),
      read: n.read,
      envelopeId: n.envelopeId || undefined,
      amountUsd: n.amountUsd ? parseFloat(n.amountUsd.toString()) : undefined,
      asset: n.asset || undefined,
      actionUrl: n.actionUrl || undefined,
    }));
    const summary: NotificationSummary = { totalUnread, pendingEnvelopes, recentNotifications };
    return res.json({ ok: true, data: summary });
  } catch (error) {
    console.error('Get notifications error:', error instanceof Error ? error.message : String(error));
    return res.status(500).json({ ok: false, error: 'Failed to fetch notifications' });
  }
}

/** GET /api/notifications: the signed-in wallet's notifications. */
router.get('/', summaryFor);

/**
 * GET /api/notifications/:walletAddress: the same, for clients that name the
 * wallet in the path. Naming any wallet but the signed-in one is refused.
 */
olderNotificationRoutes.get('/:walletAddress', requireAuth, (req: Request, res: Response) => {
  if (req.params.walletAddress !== callerOf(req)) {
    return res.status(403).json({ ok: false, error: 'forbidden', message: 'You can only read your own notifications.' });
  }
  return summaryFor(req, res);
});

/**
 * POST /api/notifications/mark-all-read: marks the signed-in wallet's
 * notifications read. A walletAddress in the body is ignored.
 */
router.post('/mark-all-read', async (req: Request, res: Response) => {
  try {
    const updateResult = await prisma.notification.updateMany({
      where: { ...visibleTo(callerOf(req)), read: false },
      data: { read: true, readAt: new Date() },
    });
    return res.json({ ok: true, message: 'All notifications marked as read', data: { updatedCount: updateResult.count } });
  } catch (error) {
    console.error('Mark all notifications as read error:', error instanceof Error ? error.message : String(error));
    return res.status(500).json({ ok: false, error: 'Failed to mark all notifications as read' });
  }
});

/**
 * POST /api/notifications/:notificationId/read: marks one of the signed-in
 * wallet's notifications read; another wallet's answers 404, as a missing one does.
 */
router.post('/:notificationId/read', async (req: Request, res: Response) => {
  const walletAddress = callerOf(req);
  const { notificationId } = req.params;
  try {
    const result = await prisma.notification.updateMany({
      where: { id: notificationId, ...visibleTo(walletAddress) },
      data: { read: true, readAt: new Date() },
    });
    if (result.count === 0) {
      return res.status(404).json({ ok: false, error: 'Notification not found' });
    }
    const updated = await prisma.notification.findFirst({ where: { id: notificationId, ...visibleTo(walletAddress) } });
    return res.json({
      ok: true,
      message: 'Notification marked as read',
      data: updated ? { id: updated.id, read: updated.read, readAt: updated.readAt } : undefined,
    });
  } catch (error) {
    console.error('Mark notification as read error:', error instanceof Error ? error.message : String(error));
    return res.status(500).json({ ok: false, error: 'Failed to mark notification as read' });
  }
});

export default router;
