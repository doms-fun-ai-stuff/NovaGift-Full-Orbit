import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middlewares/requireAuth.js';
import { skinAccess } from '../services/skinAccess.js';
import { lockedSkin } from '../lib/aura.js';
import { newPresentationSchema, readPresentation, selectedSkins } from '../shared/presentation.js';
import { isFreeSkin } from '../config/skins.js';
import * as envelopeRepo from '../db/envelopeRepo.js';
import { withTx } from '../db/tx.js';
import { config } from '../config.js';
import { displayAmount, isPaid, isRefunded } from '../lib/giftStatus.js';
import { env } from '../config/env.js';
import { makeOpenLink, verifyOpenToken, generatePreimage } from '../security/link.js';
import { fundingHash, newId, sha256Hex, buildCreateXDR, buildCancelXDR, createFeeBumpTx } from '../lib/stellar.js';
import { waitForTx } from '../lib/rpc.js';
import { getAssetContract, getAssetDecimals } from '../lib/assets.js';
import { buildEscrowClaimTx, submitEscrowRefund } from '../lib/escrow.js';
import { createLimiter, openLimiter } from '../middlewares/rate.js';
import { EnvelopeStatusValues, EmailInviteStatusValues } from '../types/constants.js';
import { sendOk, sendError } from '../lib/http-response.js';
import { logger } from '../lib/log.js';
import { isOracleEnabled, buildRpcList, priceMode } from '../lib/oracle.js';

const router = Router();
const ENVELOPE_ASSET = 'XLM' as const;

// Validation schemas
const CreateEnvelopeSchema = z.object({
  presentation: newPresentationSchema.optional(),
  amount: z.string().regex(/^\d+(\.\d{1,7})?$/, 'Invalid amount format').refine(value => Number(value)>0 && Number.isFinite(Number(value))),
  message: z.string().max(280).optional(),
  expiresInMinutes: z.number().min(15).max(10080), // 15 min to 7 days
  recipientEmail: z.string().email().optional(),
});

const FundEnvelopeSchema = z.object({
  id: z.string().length(64),
  txId: z.string(),
});

const OpenEnvelopeSchema = z.object({
  id: z.string().length(64),
  recipient: z.string(),
  preimage: z.string().regex(/^[a-f0-9]{64}$/),
  txId: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
});

const CancelEnvelopeSchema = z.object({
  id: z.string().length(64),
  sender: z.string(),
});

/**
 * POST /api/envelope/create
 * Create a new envelope
 * @deprecated Use POST /api/gift instead
 */
router.post('/create', createLimiter as any, (req, res, next) => {
  const choice = newPresentationSchema.safeParse(req.body?.presentation);
  if (choice.success && !selectedSkins(choice.data).every(isFreeSkin)) {
    return requireAuth(req, res, next);
  }
  next();
}, async (req: Request, res: Response) => {
  try {
    // Validate input
    const input = CreateEnvelopeSchema.parse(req.body);
    const sender = req.body.sender as string;

    if (!sender) {
      return sendError(res, 400, 'SENDER_REQUIRED', 'Sender address required');
    }

    if (input.presentation && !selectedSkins(input.presentation).every(isFreeSkin)) {
      // Only the signed-in sender's own Aura Points count; anyone else counts as having none.
      const lock = await lockedSkin(req.auth?.wallet === sender ? sender : null, input.presentation);
      if (lock) {
        return sendError(res, 403, 'SKIN_LOCKED', 'This wallet has not unlocked this finish.', lock);
      }
    }

    // Generate envelope parameters
    const id = newId();
    const preimage = generatePreimage();
    const hash = sha256Hex(preimage);

    // Never log the preimage for security
    const expiryTs = Math.floor(Date.now() / 1000) + input.expiresInMinutes * 60;

    // Get asset info
    const assetContract = getAssetContract(ENVELOPE_ASSET);
    if (!assetContract) {
      return sendError(res, 500, 'ASSET_NOT_CONFIGURED', 'XLM contract not configured');
    }
    const decimals = getAssetDecimals(ENVELOPE_ASSET);

    if (!config.novaGiftContractId) {
      return sendError(res, 503, 'ENVELOPE_UNAVAILABLE',
        'The envelope contract is not configured. You can still preview this gift.');
    }
    // Build unsigned XDR
    const unsignedXDR = await buildCreateXDR({
      sender,
      assetContract,
      amount: input.amount,
      decimals,
      hash,
      expiryTs,
      id,
    });

    // Generate open link
    const { url: openUrl, jti, expiresAt } = makeOpenLink(id);

    const metadata = {
      ...(input.recipientEmail ? { recipientEmail: input.recipientEmail, recipientType: 'email' } : {}),
      ...(input.presentation ? { presentation: input.presentation } : {}),
      amountUnit: 'XLM',
      fundingHash: fundingHash(unsignedXDR),
      claimMode: 'preimage',
    };

    // Store envelope record and JTI atomically
    await withTx(async (tx) => {
      await envelopeRepo.createEnvelope(
        {
          id,
          status: EnvelopeStatusValues.CREATED,
          asset: ENVELOPE_ASSET,
          amount: input.amount,
          decimals,
          sender,
          hash,
          expiryTs,
          message: input.message,
          attachNft: false,
          metadata,
          // Note: preimage is not stored in database for security
        },
        tx
      );

      // Store JTI for one-time use
      await tx.jti.create({
        data: {
          jti,
          envelopeId: id,
        },
      });

      // Create EmailInvite record if email is provided (will send on fund)
      if (input.recipientEmail) {
        await tx.emailInvite.create({
          data: {
            envelopeId: id,
            email: input.recipientEmail,
            inviteJwt: jti,
            sentAt: new Date(), // Will be updated when actually sent
            status: EmailInviteStatusValues.PENDING,
          },
        });
      }
    });

    // Return response
    return sendOk(
      res,
      {
        id,
        unsignedXDR,
        openUrl,
        preimage, // Give preimage to sender
        expiresAt: new Date(expiresAt).toISOString(),
        giftExpiresAt: new Date(expiryTs * 1000).toISOString(),
        presentation: input.presentation,
      },
      201
    );
  } catch (error) {
    // A bad request is the caller's to fix, not a server error: answer it without an error log.
    if (error instanceof z.ZodError) {
      return sendError(res, 400, 'INVALID_INPUT', 'Invalid input', error.issues);
    }
    // Sanitize error logs - never log sensitive data
    logger.error(
      { err: error },
      'Create envelope error'
    );
    return sendError(res, 500, 'INTERNAL_ERROR', 'Failed to create envelope');
  }
});

/**
 * POST /api/envelope/fund
 * Mark envelope as funded after on-chain confirmation with idempotency
 */
router.post('/fund', async (req: Request, res: Response) => {
  try {
    const input = FundEnvelopeSchema.parse(req.body);

    // Get envelope
    const envelope = await envelopeRepo.getEnvelope(input.id);
    if (!envelope) {
      return sendError(res, 404, 'ENVELOPE_NOT_FOUND', 'Envelope not found');
    }

    // Idempotency check: if already funded with same txId, return success
    if (envelope.status === EnvelopeStatusValues.FUNDED && envelope.fundedTxId === input.txId) {
      return sendOk(res, {
        id: input.id,
        status: EnvelopeStatusValues.FUNDED,
        ledger: null, // Already processed
        createdAt: envelope.fundedAt?.toISOString() || null,
        emailQueued: false, // Already sent
      });
    }

    // If funded with different txId, return conflict error
    if (envelope.status === EnvelopeStatusValues.FUNDED && envelope.fundedTxId !== input.txId) {
      return sendError(
        res,
        400,
        'FUNDING_CONFLICT',
        'Envelope already funded with different transaction',
        { existingTxId: envelope.fundedTxId, providedTxId: input.txId }
      );
    }

    if (envelope.status !== EnvelopeStatusValues.CREATED) {
      return sendError(
        res,
        400,
        'ENVELOPE_WRONG_STATUS',
        `Envelope is ${envelope.status}, cannot fund`
      );
    }

    // Bind new funding receipts to the actual prepared envelope, including
    // its amount and sender. Older records predate the prepared hash.
    const expected = (envelope.metadata as { fundingHash?: string } | null)?.fundingHash;
    if (expected && input.txId !== expected) {
      return sendError(res, 400, 'FUNDING_MISMATCH', 'This transaction does not match the prepared gift.');
    }
    // Verify transaction on-chain using RPC (keep outside transaction)
    const rpcUrl = config.sorobanRpcUrl || 'https://soroban-testnet.stellar.org';
    const txResult = await waitForTx(input.txId, {
      rpcUrl,
      timeoutMs: 30000,
      retries: 3,
    });

    if (!txResult.success) {
      if (txResult.status === 'FAILED') {
        return sendError(res, 400, 'TX_FAILED', 'The funding transaction failed.');
      }
      return sendError(
        res,
        400,
        'TX_VERIFICATION_FAILED',
        'Transaction verification failed',
        txResult.error
      );
    }

    // Atomically update status and queue email notification
    let emailQueued = false;
    await withTx(async (tx) => {
      // Mark as funded
      await envelopeRepo.markFunded(input.id, input.txId, tx);

      // Check for EmailInvite and queue notification
      const emailInvite = await tx.emailInvite.findFirst({
        where: { envelopeId: input.id },
      });

      if (emailInvite) {
        // Use the original one-use nonce so email and manual delivery
        // share the same receipt and cannot issue a second claim.
        const { url: claimLink } = makeOpenLink(input.id, emailInvite.inviteJwt);

        // Queue email notification
        await tx.outbox.create({
          data: {
            type: 'EMAIL_SEND',
            payload: {
              template: 'invite',
              to: emailInvite.email,
              data: {
                envelopeId: envelope.id,
                recipientEmail: emailInvite.email,
                inviteToken: new URL(claimLink).searchParams.get('t'),
                amountDisplay: displayAmount(envelope),
                assetCode: envelope.assetCode || envelope.asset,
              },
            },
            runAfter: new Date(),
          },
        });

        // Update EmailInvite status to indicate email was queued
        await tx.emailInvite.update({
          where: { id: emailInvite.id },
          data: {
            sentAt: new Date(),
            status: EmailInviteStatusValues.SENT,
          },
        });

        emailQueued = true;
      }
    });

    return sendOk(res, {
      id: input.id,
      status: EnvelopeStatusValues.FUNDED,
      ledger: txResult.ledger,
      createdAt: txResult.createdAt,
      emailQueued,
    });
  } catch (error) {
    // Sanitize error logs
    logger.error(
      { err: error },
      'Fund envelope error'
    );
    if (error instanceof z.ZodError) {
      return sendError(res, 400, 'INVALID_INPUT', 'Invalid input', error.issues);
    }
    return sendError(res, 500, 'INTERNAL_ERROR', 'Failed to fund envelope');
  }
});

/**
 * POST /api/envelope/open
 * Open an envelope with JWT validation, atomic JTI consumption, and fee sponsorship
 */
router.post('/open', openLimiter as any, async (req: Request, res: Response) => {
  try {
    // Verify JWT token
    const token = req.body?.token ?? req.query.t;
    if (!token) {
      return sendError(res, 401, 'TOKEN_REQUIRED', 'Token required');
    }

    let tokenPayload;
    try {
      tokenPayload = verifyOpenToken(token);
    } catch {
      return sendError(res, 401, 'TOKEN_INVALID', 'Invalid or expired token');
    }

    // Validate input
    const input = OpenEnvelopeSchema.parse(req.body);

    const { txId } = input;

    // Verify token matches envelope ID
    if (tokenPayload.envId !== input.id) {
      return sendError(res, 400, 'TOKEN_ENVELOPE_MISMATCH', 'Token envelope ID mismatch');
    }

    // Get envelope
    const envelope = await envelopeRepo.getEnvelope(input.id);
    if (!envelope) {
      return sendError(res, 404, 'ENVELOPE_NOT_FOUND', 'Envelope not found');
    }

    if (envelope.status !== EnvelopeStatusValues.FUNDED) {
      return sendError(
        res,
        400,
        'ENVELOPE_WRONG_STATUS',
        `Envelope is ${envelope.status}, cannot open`
      );
    }

    // Verify preimage
    const computedHash = sha256Hex(input.preimage);
    if (computedHash !== envelope.hash) {
      return sendError(res, 400, 'INVALID_PREIMAGE', 'Invalid preimage');
    }

    // Check expiry
    const now = Math.floor(Date.now() / 1000);
    if (now >= envelope.expiryTs) {
      return sendError(res, 400, 'ENVELOPE_EXPIRED', 'Envelope expired');
    }

    // The legacy /open name denotes a payment operation. Building XDR is
    // read-only. A declined signature must leave the invite and refund intact.
    if (!txId) {
      const claimTx = await buildEscrowClaimTx({
        envelopeId: input.id,
        recipient: input.recipient,
        preimage: input.preimage,
      });
      const tx = config.enableFeeSponsorship && config.feeSponsorKey
        ? createFeeBumpTx(claimTx, config.feeSponsorKey) : claimTx;
      return sendOk(res, { id: input.id, status: envelope.status, unsignedXDR: tx.toXDR() });
    }

    const { verifyClaimTransaction } = await import('../lib/verifyTx.js');
    const proof = await verifyClaimTransaction({
      txHash: txId, envelopeId: input.id, recipient: input.recipient,
      contractId: env.ESCROW_CONTRACT_ID, rpcUrl: config.sorobanRpcUrl,
      escrowPreimage: input.preimage,
    });
    if (!proof.success) {
      const failed = proof.error === 'Transaction status: FAILED';
      return sendError(res, failed ? 400 : 409, failed ? 'TX_FAILED' : 'UNVERIFIED',
        failed ? 'The transaction failed.' : 'Payment is not verified yet.');
    }

    // New envelopes use XLM. Older imports can carry a more specific
    // currency code than the enum default. Keep it and the original precision.
    const deliveredAsset = envelope.assetCode || envelope.asset;
    const deliveredAmount = envelope.amount;

    // Atomically consume JTI and mark envelope as opened
    await withTx(async (tx) => {
      // Consume JTI with race condition protection
      const updateResult = await tx.jti.updateMany({
        where: {
          jti: tokenPayload.jti,
          envelopeId: input.id,
          usedAt: null, // Only update if not yet used
        },
        data: {
          usedAt: new Date(),
        },
      });

      // If no rows updated, JTI was already consumed
      if (updateResult.count === 0) {
        throw new Error('TOKEN_ALREADY_USED');
      }

      // Mark as opened with verified transaction ID
      await envelopeRepo.markOpened(
        input.id,
        txId,
        deliveredAmount.toString(),
        deliveredAsset === 'XLM' || deliveredAsset === 'USDC' ? deliveredAsset : undefined,
        input.recipient,
        tx
      );
    });

    // Return a receipt only after verification and the atomic state transition.
    return sendOk(res, {
      id: input.id,
      status: EnvelopeStatusValues.OPENED,
      recipient: input.recipient,
      assetDelivered: deliveredAsset,
      amount: displayAmount(envelope),
      txId,
      openedAt: new Date().toISOString(),
      memo: `NOVAGIFT:${input.id.slice(0, 8)}`,
    });
  } catch (error) {
    // Sanitize error logs - never log preimage or sensitive data
    logger.error(
      { err: error },
      'Open envelope error'
    );

    // Handle TOKEN_ALREADY_USED specially
    if (error instanceof Error && error.message === 'TOKEN_ALREADY_USED') {
      return sendError(res, 401, 'TOKEN_ALREADY_USED', 'Token already used');
    }

    if (error instanceof z.ZodError) {
      return sendError(res, 400, 'INVALID_INPUT', 'Invalid input', error.issues);
    }
    return sendError(res, 500, 'INTERNAL_ERROR', 'Failed to open envelope');
  }
});

/**
 * POST /api/envelope/cancel
 * Cancel an expired envelope
 */
router.post('/cancel', async (req: Request, res: Response) => {
  try {
    const input = CancelEnvelopeSchema.parse(req.body);

    // Get envelope
    const envelope = await envelopeRepo.getEnvelope(input.id);
    if (!envelope) {
      return sendError(res, 404, 'ENVELOPE_NOT_FOUND', 'Envelope not found');
    }

    // Verify sender
    if (envelope.sender !== input.sender) {
      return sendError(res, 403, 'NOT_ENVELOPE_SENDER', 'Only sender can cancel');
    }

    // Check expiry
    const now = Math.floor(Date.now() / 1000);
    if (now < envelope.expiryTs) {
      return sendError(res, 400, 'ENVELOPE_NOT_EXPIRED', 'Envelope not expired yet');
    }

    // Build cancel XDR
    const cancelXDR = await buildCancelXDR({
      id: input.id,
      sender: input.sender,
    });

    // Mark as canceled atomically
    await withTx(async (tx) => {
      await envelopeRepo.markCanceled(
        input.id,
        'mock-cancel-tx',
        'Expired envelope canceled by sender',
        tx
      );
    });

    return sendOk(res, {
      id: input.id,
      status: EnvelopeStatusValues.CANCELED,
      unsignedXDR: cancelXDR,
    });
  } catch (error) {
    // Sanitize error logs
    logger.error(
      { err: error },
      'Cancel envelope error'
    );
    if (error instanceof z.ZodError) {
      return sendError(res, 400, 'INVALID_INPUT', 'Invalid input', error.issues);
    }
    return sendError(res, 500, 'INTERNAL_ERROR', 'Failed to cancel envelope');
  }
});

router.get('/skins', requireAuth, async (req, res, next) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    sendOk(res, await skinAccess(req.auth!.wallet));
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/envelope/:id
 * Get envelope details by ID
 */
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    // Validate ID format (64 hex characters)
    if (typeof id !== 'string' || !/^[a-fA-F0-9]{64}$/.test(id)) {
      return sendError(res, 400, 'INVALID_ENVELOPE_ID', 'Invalid envelope ID format');
    }

    // Get envelope from database
    const envelope = await envelopeRepo.getEnvelope(id);

    if (!envelope) {
      return sendError(res, 404, 'ENVELOPE_NOT_FOUND', 'Envelope not found');
    }

    // Format response with metadata
    return sendOk(res, {
      id: envelope.id,
      status: envelope.status,
      asset: envelope.asset,
      amount: displayAmount(envelope),
      assetCode: envelope.assetCode || envelope.asset,
      paymentVerified: isPaid(envelope),
      refunded: isRefunded(envelope),
      prepared: !!(envelope.metadata as {fundingHash?:string} | null)?.fundingHash,
      decimals: envelope.decimals,
      sender: envelope.sender,
      recipient: envelope.recipient || null,
      expiryTs: envelope.expiryTs,
      memo: `NOVAGIFT:${envelope.id.slice(0, 8)}`,
      presentation: readPresentation(envelope.metadata),
      metadata: { presentation: readPresentation(envelope.metadata) },
    });
  } catch (error) {
    // Sanitize error logs
    logger.error(
      { err: error },
      'Get envelope error'
    );
    return sendError(res, 500, 'INTERNAL_ERROR', 'Failed to retrieve envelope');
  }
});

/**
 * POST /api/envelope/:id/refund
 * Manually trigger refund for an envelope (edge cases)
 */
router.post('/:id/refund', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    // Validate ID format (64 hex characters)
    if (typeof id !== 'string' || !/^[a-fA-F0-9]{64}$/.test(id)) {
      return sendError(res, 400, 'INVALID_ENVELOPE_ID', 'Invalid envelope ID format');
    }

    // Get envelope from database
    const envelope = await envelopeRepo.getEnvelope(id);

    if (!envelope) {
      return sendError(res, 404, 'ENVELOPE_NOT_FOUND', 'Envelope not found');
    }

    // Check if envelope can be refunded
    if (envelope.status === EnvelopeStatusValues.OPENED) {
      return sendError(res, 400, 'CANNOT_REFUND_OPENED', 'Cannot refund opened envelope');
    }

    if (envelope.status === EnvelopeStatusValues.CANCELED) {
      return sendError(res, 400, 'ALREADY_CANCELED', 'Envelope already canceled');
    }

    if (envelope.status !== EnvelopeStatusValues.FUNDED) {
      return sendError(res, 400, 'NOT_FUNDED', 'Only funded envelopes can be refunded');
    }

    // Check if expired (optional - can refund even if not expired in emergency)
    const now = Date.now() / 1000;
    const isExpired = now > envelope.expiryTs;

    const fundingSecret = env.FUNDING_SECRET_KEY;

    if (!env.ESCROW_CONTRACT_ID) {
      return sendError(res, 500, 'ESCROW_NOT_CONFIGURED', 'Escrow contract not configured');
    }

    if (!fundingSecret) {
      return sendError(res, 500, 'FUNDING_NOT_CONFIGURED', 'Funding account not configured');
    }

    const refundResult = await submitEscrowRefund({
      envelopeId: id,
      fundingSecret,
      mode: isExpired ? 'refund' : 'admin_refund',
    });

    if (refundResult.status === 'SUCCESS') {
      // Update envelope status atomically
      await withTx(async (tx) => {
        await envelopeRepo.markCanceled(
          id,
          refundResult.txHash || 'manual-refund',
          'Manual refund triggered',
          tx
        );
      });

      return sendOk(res, {
        message: 'Refund successful',
        txHash: refundResult.txHash,
        envelopeId: id,
        status: EnvelopeStatusValues.CANCELED,
      });
    } else {
      throw new Error(`Refund transaction failed with status: ${refundResult.status}`);
    }
  } catch (error) {
    logger.error(
      { err: error },
      'Refund envelope error'
    );
    return sendError(res, 500, 'REFUND_FAILED', 'Failed to refund envelope');
  }
});

/**
 * GET /api/health
 * Health check endpoint with service status
 */
router.get('/health', (req: Request, res: Response) => {
  const oracleEnabled = isOracleEnabled();
  const rpcList = buildRpcList();
  // The simulator serves fixed, labelled prices; elsewhere only the oracle, or nothing.
  const mode = priceMode();
  const mockAllowed = mode === 'simulated'; // kept for older readers of this health answer

  sendOk(res, {
    env: config.nodeEnv === 'production' ? 'mainnet' : 'testnet',
    timestamp: new Date().toISOString(),
    services: {
      prices: {
        enabled: oracleEnabled,
        mockAllowed,
        mode,
        url: rpcList[0] ?? null,
        rpcCount: rpcList.length,
      },
      escrow: {
        configured: !!env.ESCROW_CONTRACT_ID,
      },
    },
  });
});

export default router;
