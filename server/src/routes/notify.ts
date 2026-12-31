import { Router, Request, Response } from 'express';
import { z } from 'zod';
import jwt from '../../lib/jwt.js';
import { withTx } from '../db/tx.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { sendOk, sendError } from '../lib/http-response.js';
import { logger } from '../lib/log.js';
import { EnvelopeStatusValues, EmailInviteStatusValues } from '../types/constants.js';

const router = Router();

const EnvelopeFundedSchema = z.object({
  envelopeId: z.string().min(1),
  amountUsd: z.number().nonnegative(),
  skinId: z.string().optional(),
});

/**
 * POST /api/notify/envelope-funded
 * Queue an email notification after an envelope has been funded.
 * Requires JWT auth; sender ownership is verified server-side.
 * recipientEmail is derived from the EmailInvite record (never accepted from client).
 */
router.post('/envelope-funded', requireAuth as any, async (req: Request, res: Response) => {
  try {
    const input = EnvelopeFundedSchema.parse(req.body);
    const wallet = (req as any).auth?.wallet as string | undefined;

    if (!wallet) {
      return sendError(res, 401, 'AUTH_REQUIRED', 'Authentication required');
    }

    // Look up envelope and verify ownership
    const envelope = await withTx(async (tx) => {
      return tx.envelope.findUnique({ where: { id: input.envelopeId } });
    });

    if (!envelope) {
      return sendError(res, 404, 'ENVELOPE_NOT_FOUND', 'Envelope not found');
    }

    if (envelope.sender !== wallet) {
      return sendError(res, 403, 'NOT_OWNER', 'Only the envelope sender can trigger notifications');
    }

    if (envelope.status !== EnvelopeStatusValues.FUNDED) {
      return sendError(
        res,
        400,
        'ENVELOPE_NOT_FUNDED',
        `Envelope is ${envelope.status}, notification requires FUNDED status`
      );
    }

    // Derive recipientEmail server-side from EmailInvite record
    const emailInvite = await withTx(async (tx) => {
      return tx.emailInvite.findFirst({ where: { envelopeId: input.envelopeId } });
    });

    if (!emailInvite) {
      return sendOk(res, { queued: false, reason: 'no_email_invite' });
    }

    const recipientEmail = emailInvite.email;

    // Mint claim JWT (same helper the invite/claim flow uses)
    const inviteToken = jwt.signClaimToken({
      envelopeId: input.envelopeId,
      email: recipientEmail,
    });

    // Enqueue outbox atomically
    const alreadyQueued = await withTx(async (tx) => {
      // Check idempotency: already queued?
      const existingOutbox = await tx.outbox.findFirst({
        where: {
          type: 'EMAIL_SEND',
          payload: { path: ['data', 'envelopeId'], equals: input.envelopeId },
        },
      });

      if (existingOutbox) {
        return true;
      }

      // Queue email via outbox — payload matches outbox invite contract exactly
      await tx.outbox.create({
        data: {
          type: 'EMAIL_SEND',
          payload: {
            template: 'invite',
            to: recipientEmail,
            data: {
              recipientEmail,
              inviteToken,
              amountDisplay: envelope.amount.toString(),
              assetCode: envelope.asset,
              envelopeId: input.envelopeId,
              senderName: envelope.sender,
            },
          },
          runAfter: new Date(),
        },
      });

      // Update EmailInvite with claim JWT and mark as sent
      await tx.emailInvite.updateMany({
        where: {
          envelopeId: input.envelopeId,
          status: EmailInviteStatusValues.PENDING,
        },
        data: {
          inviteJwt: inviteToken,
          status: EmailInviteStatusValues.SENT,
          sentAt: new Date(),
        },
      });

      return false;
    });

    if (alreadyQueued) {
      return sendOk(res, { queued: false, reason: 'already_queued' });
    }

    logger.info(
      { envelopeId: input.envelopeId },
      'Envelope-funded notification queued'
    );

    return sendOk(res, { queued: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid input', error.issues);
    }
    logger.error({ error }, 'Failed to queue envelope-funded notification');
    return sendError(res, 500, 'INTERNAL_ERROR', 'Failed to queue notification');
  }
});

export default router;
