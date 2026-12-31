import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { format } from 'fast-csv';
import { requireAuth } from '../../middlewares/requireAuth.js';
import { makeOpenLink } from '../../security/link.js';
import { buildCancelXDR } from '../../lib/stellar.js';
import { readPresentation } from '../../shared/presentation.js';
import { spreadsheetText } from '../../shared/csv.js';
import { isPaid, isRefunded, displayAmount } from '../../lib/giftStatus.js';

/** GET /api/activity, the feed: the only one that server.ts mounts. */
const router = Router();
/** Older ones for gift envelopes (export, resend, return): no page calls them and server.ts does not mount them. */
export const olderActivityRoutes = Router();

const ActivityQuerySchema = z.object({
  type: z
    .enum(['all', 'sent', 'received', 'created', 'opened', 'canceled', 'returned', 'expired'])
    .optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  projectId: z.string().optional(),
  limit: z.coerce.number().min(1).max(100).optional().default(50),
  offset: z.coerce.number().min(0).optional().default(0),
});

const ExportQuerySchema = z.object({
  type: z.enum(['all', 'sent', 'received', 'created', 'opened', 'canceled']).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  projectId: z.string().optional(),
});

/**
 * Get activity feed (JSON)
 * GET /api/activity?type=all&from=...&to=...&projectId=...&limit=50&offset=0
 */
router.get('/', requireAuth, async (req, res) => {
  try {
    // Validate query parameters
    const queryResult = ActivityQuerySchema.safeParse(req.query);
    if (!queryResult.success) {
      return res.status(400).json({
        ok: false,
        error: 'Invalid query parameters',
        details: queryResult.error.issues,
      });
    }

    const { type, from, to, projectId, limit, offset } = queryResult.data;

    // Get wallet address directly from SEP-10 auth (req.wallet.publicKey or req.auth.wallet)
    const walletPublicKey = (req as any).wallet?.publicKey || (req as any).auth?.wallet;

    if (!walletPublicKey) {
      return res.status(403).json({ ok: false, error: 'No wallet found for user' });
    }

    // Build Prisma query
    const where: any = {
      OR: [{ sender: walletPublicKey }, { recipient: walletPublicKey }],
    };

    // Apply type filter
    if (type && type !== 'all') {
      switch (type) {
        case 'sent':
        case 'created':
          where.sender = walletPublicKey;
          delete where.OR;
          break;
        case 'received':
          where.recipient = walletPublicKey;
          where.status = 'OPENED';
          delete where.OR;
          break;
        case 'opened':
          where.status = 'OPENED';
          break;
        case 'canceled':
        case 'returned':
          where.status = 'CANCELED';
          break;
        case 'expired':
          where.status = 'EXPIRED';
          break;
      }
    }

    // Apply date filters
    if (from || to) {
      where.createdAt = {};
      if (from) {
        where.createdAt.gte = new Date(from);
      }
      if (to) {
        const endDate = new Date(to);
        endDate.setHours(23, 59, 59, 999);
        where.createdAt.lte = endDate;
      }
    }

    // Apply project filter
    if (projectId) {
      where.projectId = projectId;
    }

    // Get total count for pagination
    const total = await prisma.envelope.count({ where });

    // Fetch activity data
    const activities = await prisma.envelope.findMany({
      where,
      orderBy: {
        createdAt: 'desc',
      },
      take: limit,
      skip: offset,
    });

    // Transform to activity items
    const items = activities.map((activity: any) => {
      // Determine type based on sender/recipient and status
      let itemType: 'sent' | 'received' | 'created' | 'returned' | 'expired' = 'created';
      if (isPaid(activity) && activity.recipient === walletPublicKey) {
        itemType = 'received';
      } else if (isPaid(activity) && activity.sender === walletPublicKey) {
        itemType = 'sent';
      } else if (isRefunded(activity)) {
        itemType = 'returned';
      } else if (activity.status === 'EXPIRED') {
        itemType = 'expired';
      } else if (activity.sender === walletPublicKey) {
        itemType = 'created';
      }

      // Get funding info from metadata if available
      const metadata = (activity.metadata as any) || {};

      const uiStatus = isPaid(activity) ? 'completed'
        : activity.status === 'OPENED' ? 'unverified'
        : activity.status === 'CANCELED' ? (isRefunded(activity) ? 'refunded' : 'canceled')
        : activity.status === 'EXPIRED' || (activity.expiryTs && activity.expiryTs*1000<=Date.now()) ? 'expired'
        : 'pending';

      return {
        id: activity.id,
        type: itemType,
        presentation: readPresentation(metadata),
        amount: displayAmount(activity),
        currency: activity.assetCode || activity.asset,
        fundingAsset: metadata.fundingAsset,
        fundingAmount: metadata.fundingAmount,
        status: uiStatus,
        date: activity.createdAt.toISOString(),
        from: activity.sender || 'Unknown',
        to: activity.recipient || 'Unknown',
        message: activity.message,
        projectId: activity.projectId,
      };
    });

    return res.json({
      ok: true,
      data: {
        items,
        pagination: {
          total,
          limit,
          offset,
          hasMore: offset + limit < total,
        },
      },
    });
  } catch (error) {
    console.error('Activity feed error:', error);
    return res.status(500).json({
      ok: false,
      error: 'Failed to fetch activity data',
    });
  }
});

olderActivityRoutes.get('/export', requireAuth, async (req, res) => {
  try {
    // Validate query parameters
    const queryResult = ExportQuerySchema.safeParse(req.query);
    if (!queryResult.success) {
      return res.status(400).json({
        error: 'Invalid query parameters',
        details: queryResult.error.issues,
      });
    }

    const { type, from, to, projectId } = queryResult.data;

    // Get wallet address directly from SEP-10 auth
    const walletPublicKey = (req as any).wallet?.publicKey || (req as any).auth?.wallet;

    if (!walletPublicKey) {
      return res.status(403).json({ error: 'No wallet found for user' });
    }

    // Build Prisma query
    const where: any = {
      OR: [{ sender: walletPublicKey }, { recipient: walletPublicKey }],
    };

    // Apply type filter
    if (type && type !== 'all') {
      switch (type) {
        case 'sent':
          where.sender = walletPublicKey;
          delete where.OR;
          break;
        case 'received':
          where.recipient = walletPublicKey;
          delete where.OR;
          break;
        case 'created':
          where.status = 'FUNDED';
          break;
        case 'opened':
          where.status = 'OPENED';
          break;
        case 'canceled':
          where.status = 'CANCELED';
          break;
      }
    }

    // Apply date filters
    if (from || to) {
      where.createdAt = {};
      if (from) {
        where.createdAt.gte = new Date(from);
      }
      if (to) {
        const endDate = new Date(to);
        endDate.setHours(23, 59, 59, 999);
        where.createdAt.lte = endDate;
      }
    }

    // Apply project filter
    if (projectId) {
      where.projectId = projectId;
    }

    // Fetch activity data
    const activities = await prisma.envelope.findMany({
      where,
      // Note: sender and recipient are strings, not relations
      orderBy: {
        createdAt: 'desc',
      },
    });

    // Set response headers for CSV download
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="activity-export-${new Date().toISOString().split('T')[0]}.csv"`
    );

    // Create CSV stream
    const csvStream = format({ headers: true });

    // Pipe to response
    csvStream.pipe(res);

    // Write data
    for (const activity of activities) {
      csvStream.write({
        id: activity.id,
        type: activity.sender === walletPublicKey ? 'sent' : 'received',
        status: activity.status,
        amount: activity.amount,
        asset: activity.asset,
        sender: spreadsheetText(activity.sender || 'Unknown'),
        recipient: spreadsheetText(activity.recipient || 'Unknown'),
        project: spreadsheetText(activity.projectId || ''),
        message: spreadsheetText(activity.message || ''),
        created: activity.createdAt.toISOString(),
        opened: activity.openedAt?.toISOString() || '',
        expires: activity.expiryTs ? new Date(activity.expiryTs * 1000).toISOString() : '',
      });
    }

    // End stream
    csvStream.end();
  } catch (error) {
    console.error('Export error:', error);
    return res.status(500).json({
      error: 'Failed to export activity data',
    });
  }
});

// Resend envelope link
olderActivityRoutes.post('/:id/resend', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;

    // Get wallet address directly from SEP-10 auth
    const walletPublicKey = (req as any).wallet?.publicKey || (req as any).auth?.wallet;

    if (!walletPublicKey) {
      return res.status(403).json({ error: 'No wallet found for user' });
    }

    // Create a virtual userWallet object for compatibility
    const userWallet = { publicKey: walletPublicKey };

    // Check if user owns the envelope and get associated data
    const envelope = await prisma.envelope.findFirst({
      where: {
        id,
        sender: userWallet.publicKey,
      },
    });

    if (!envelope) {
      return res.status(404).json({ error: 'Envelope not found' });
    }

    // Check if envelope is in a valid state for resending
    if (envelope.status !== 'FUNDED' && envelope.status !== 'CREATED') {
      return res.status(400).json({
        error: 'Envelope cannot be resent in its current state',
      });
    }

    // Parse metadata to check resend count
    const metadata = (envelope.metadata as any) || {};
    const resendCount = metadata.resendCount || 0;

    // Rate limiting: max 3 resends per envelope
    if (resendCount >= 3) {
      return res.status(429).json({
        error: 'Maximum resend limit reached (3 resends allowed)',
      });
    }

    // Check for recent resend (prevent spam - wait at least 5 minutes between resends)
    const lastResentAt = metadata.lastResentAt ? new Date(metadata.lastResentAt) : null;
    if (lastResentAt) {
      const timeSinceLastResend = Date.now() - lastResentAt.getTime();
      const fiveMinutes = 5 * 60 * 1000;
      if (timeSinceLastResend < fiveMinutes) {
        const waitTime = Math.ceil((fiveMinutes - timeSinceLastResend) / 1000);
        return res.status(429).json({
          error: `Please wait ${waitTime} seconds before resending again`,
        });
      }
    }

    // Generate new claim link
    const { url: claimLink, jti } = makeOpenLink(envelope.id);

    // Check if there's an email invite associated with this envelope
    const emailInvite = await prisma.emailInvite.findFirst({
      where: { envelopeId: envelope.id },
    });

    // Begin transaction to update envelope and queue notification
    await prisma.$transaction(async (tx: any) => {
      // Update envelope metadata with resend info
      await tx.envelope.update({
        where: { id },
        data: {
          metadata: {
            ...metadata,
            resendCount: resendCount + 1,
            lastResentAt: new Date().toISOString(),
            lastJti: jti,
          },
        },
      });

      // Store the new JTI for link validation
      await tx.jti.create({
        data: {
          jti,
          envelopeId: envelope.id,
          createdAt: new Date(),
        },
      });

      // Queue notification based on recipient type
      if (emailInvite) {
        // Email recipient - queue email send
        await tx.outbox.create({
          data: {
            type: 'EMAIL_SEND',
            payload: {
              template: 'resend',
              to: emailInvite.email,
              data: {
                envelopeId: envelope.id,
                claimLink,
                amount: envelope.amount.toString(),
                assetCode: envelope.asset,
                message: envelope.message,
                expiryTs: envelope.expiryTs,
                subject: 'Your NovaGift envelope link (resent)',
                html: `
                  <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                    <h2>Your NovaGift Envelope Link</h2>
                    <p>This is a resent link for your gift envelope.</p>
                    ${envelope.message ? `<p><strong>Message:</strong> ${envelope.message}</p>` : ''}
                    <p><strong>Amount:</strong> ${envelope.amount} ${envelope.asset}</p>
                    <p style="margin: 30px 0;">
                      <a href="${claimLink}" style="background: #4F46E5; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px;">
                        Open Your Envelope
                      </a>
                    </p>
                    <p style="color: #666; font-size: 14px;">
                      This link expires in 30 minutes. If you have any issues, please contact support.
                    </p>
                  </div>
                `,
              },
            },
            runAfter: new Date(),
          },
        });

        // Update email invite with new JWT
        await tx.emailInvite.update({
          where: { id: emailInvite.id },
          data: {
            inviteJwt: jti,
            sentAt: new Date(),
          },
        });
      } else if (envelope.recipient) {
        // Direct wallet recipient - could queue SMS or push notification
        // For now, we'll create a notification record
        await tx.notification.create({
          data: {
            type: 'ENVELOPE_RECEIVED',
            title: 'Envelope Link Resent',
            message: `A new claim link has been generated for your ${envelope.amount} ${envelope.asset} envelope`,
            walletAddress: envelope.recipient,
            envelopeId: envelope.id,
            asset: envelope.asset,
            actionUrl: claimLink,
            metadata: {
              resent: true,
              resendCount: resendCount + 1,
            },
          },
        });
      }
    });

    return res.json({
      success: true,
      message: 'Link resent successfully',
      claimLink,
      resendCount: resendCount + 1,
      remainingResends: Math.max(0, 3 - (resendCount + 1)),
    });
  } catch (error) {
    console.error('Resend error:', error);
    return res.status(500).json({
      error: 'Failed to resend link',
    });
  }
});

// Return funds from envelope
olderActivityRoutes.post('/:id/return', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;

    // Get wallet address directly from SEP-10 auth
    const walletPublicKey = (req as any).wallet?.publicKey || (req as any).auth?.wallet;

    if (!walletPublicKey) {
      return res.status(403).json({ error: 'No wallet found for user' });
    }

    // Create a virtual userWallet object for compatibility
    const userWallet = { publicKey: walletPublicKey };

    // Check if user owns the envelope and it can be returned
    const envelope = await prisma.envelope.findFirst({
      where: {
        id,
        sender: userWallet.publicKey,
      },
    });

    if (!envelope) {
      return res.status(404).json({
        error: 'Envelope not found',
      });
    }

    // Check if envelope is in a returnable state
    if (envelope.status !== 'FUNDED' && envelope.status !== 'CREATED') {
      return res.status(400).json({
        error: `Envelope cannot be returned in ${envelope.status} state`,
      });
    }

    // Check if envelope has already expired
    const now = Math.floor(Date.now() / 1000);
    if (envelope.expiryTs && envelope.expiryTs <= now) {
      return res.status(400).json({
        error: 'Envelope has already expired and should be returned through the retention process',
      });
    }

    // Build the cancel/return transaction
    try {
      // Generate unsigned XDR for canceling the envelope
      const unsignedXDR = await buildCancelXDR({
        id: envelope.id,
        sender: userWallet.publicKey,
      });

      // Queue the return transaction in Outbox for processing
      await prisma.$transaction(async (tx: any) => {
        // Create outbox entry for the return transaction
        await tx.outbox.create({
          data: {
            type: 'ENVELOPE_RETURN',
            payload: {
              envelopeId: envelope.id,
              senderWalletId: userWallet.publicKey,
              unsignedXDR,
              amount: envelope.amount.toString(),
              assetCode: envelope.asset,
              reason: 'manual_return',
            },
            runAfter: new Date(),
          },
        });

        // Update envelope status to indicate return is in progress
        await tx.envelope.update({
          where: { id },
          data: {
            status: 'CANCELED',
            canceledAt: new Date(),
            cancelReason: 'Returned to sender by user request',
            metadata: {
              ...((envelope.metadata as any) || {}),
              returnInitiated: new Date().toISOString(),
              returnMethod: 'manual',
            },
          },
        });

        // Create a notification for the sender
        await tx.notification.create({
          data: {
            type: 'SYSTEM',
            title: 'Funds Return Initiated',
            message: `Return of ${envelope.amount} ${envelope.asset} has been initiated. Funds will be returned to your wallet shortly.`,
            walletAddress: userWallet.publicKey,
            envelopeId: envelope.id,
            amountUsd: envelope.amount,
            asset: envelope.asset,
            metadata: {
              action: 'return_initiated',
              txStatus: 'pending',
            },
          },
        });
      });

      return res.json({
        success: true,
        message: 'Fund return initiated successfully',
        status: 'PENDING',
        envelopeId: envelope.id,
        amount: envelope.amount.toString(),
        asset: envelope.asset,
        details: {
          reason: 'Manual return requested by sender',
          initiatedAt: new Date().toISOString(),
          estimatedCompletionTime: '2-5 minutes',
        },
      });
    } catch (txError) {
      console.error('Failed to build return transaction:', txError);

      // If transaction building fails, still update status but indicate the failure
      await prisma.envelope.update({
        where: { id },
        data: {
          status: 'CANCELED',
          canceledAt: new Date(),
          cancelReason: `Return failed: ${txError instanceof Error ? txError.message : String(txError)}`,
        },
      });

      return res.status(500).json({
        error: 'Failed to initiate fund return. Please contact support.',
        details: txError instanceof Error ? txError.message : String(txError),
      });
    }
  } catch (error) {
    console.error('Return error:', error);
    return res.status(500).json({
      error: 'Failed to return funds',
    });
  }
});

export default router;
