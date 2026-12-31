import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { newPresentationSchema, readPresentation } from '../shared/presentation.js';
import { lockedSkin } from '../lib/aura.js';
import { giftService, GiftMode, AssetCode } from '../services/gift.js';
import { prisma } from '../db/client.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { rateLimitGiftByMethod } from '../middleware/rate-limit.js';

const router = Router();

/**
 * POST /api/gift
 * Unified endpoint for creating gifts (single, multi, pool)
 */
router.post('/', requireAuth, rateLimitGiftByMethod, async (req: Request, res: Response) => {
  try {
    // Extract wallet from authenticated request
    const userWallet = (req as any).wallet;
    if (!userWallet || !userWallet.publicKey) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // Get user's wallet from database
    const wallet = await prisma.wallet.findFirst({
      where: {
        publicKey: userWallet.publicKey,
        type: 'HOT',
      },
      orderBy: {
        createdAt: 'asc',
      },
    });

    if (!wallet) {
      return res.status(400).json({ error: 'No wallet found for user' });
    }

    // Parse and validate input
    // TODO: Future asset support - currently locked to XLM only for MVP
    const inputSchema = z.object({
      presentation: newPresentationSchema.optional(),
      mode: z.enum(['SINGLE', 'MULTI', 'POOL']),
      recipients: z.array(z.string()).min(1).max(100),
      amountAtomic: z.string().regex(/^\d+$/),
      assetCode: z.enum(['XLM']), // XLM-only for MVP; will support USDC, EURC, AQUA later
      expiryTs: z.number().int().positive(),
      poolSize: z.number().int().positive().optional(),
      message: z.string().max(280).optional(),
      attachNft: z.boolean().optional(),
    });

    const parseResult = inputSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: 'Invalid input',
        details: parseResult.error.flatten(),
      });
    }

    const input = parseResult.data;
    const lock = await lockedSkin(userWallet.publicKey, input.presentation);
    if (lock) {
      return res.status(403).json({ error: 'This wallet has not unlocked this finish.', ...lock });
    }


    // Validate mode-specific requirements
    if (input.mode === 'SINGLE' && input.recipients.length !== 1) {
      return res.status(400).json({
        error: 'SINGLE mode requires exactly one recipient',
      });
    }

    if (input.mode === 'MULTI' && input.recipients.length < 2) {
      return res.status(400).json({
        error: 'MULTI mode requires at least 2 recipients',
      });
    }

    if (input.mode === 'POOL') {
      if (!input.poolSize) {
        return res.status(400).json({
          error: 'POOL mode requires poolSize parameter',
        });
      }
      if (input.poolSize < 2) {
        return res.status(400).json({
          error: 'Pool size must be at least 2',
        });
      }
      // For pools, recipients array can contain initial claimants or be empty
      if (input.recipients.length > input.poolSize) {
        return res.status(400).json({
          error: 'Recipients cannot exceed pool size',
        });
      }
    }

    // Create gift using the service
    const result = await giftService.create({
      presentation: input.presentation,
      mode: input.mode as GiftMode,
      recipients: input.recipients,
      amountAtomic: input.amountAtomic,
      assetCode: input.assetCode as AssetCode,
      expiryTs: input.expiryTs,
      poolSize: input.poolSize,
      message: input.message,
      senderWalletId: wallet.id,
      attachNft: input.attachNft || false,
    });

    // Return success response
    return res.status(201).json({
      ok: true,
      data: result,
    });
  } catch (error) {
    console.error('Create gift error:', error);

    if (error instanceof z.ZodError) {
      return res.status(400).json({
        error: 'Invalid input',
        details: error.flatten(),
      });
    }

    if (error instanceof Error) {
      // Check for specific error types
      if (error.message.includes('Wallet not found')) {
        return res.status(404).json({ error: error.message });
      }
      if (error.message.includes('mode requires')) {
        return res.status(400).json({ error: error.message });
      }
    }

    return res.status(500).json({
      error: 'Failed to create gift',
    });
  }
});

/**
 * GET /api/gift/:id
 * Get gift details (works for envelope ID, QR code ID, or pool ID)
 */
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const id = z.string().parse(req.params.id);

    // Try to find as envelope first
    const envelope = await prisma.envelope.findUnique({
      where: { id },
      select: {
        id: true,
        asset: true,
        amount: true,
        decimals: true,
        sender: true,
        recipient: true,
        status: true,
        expiryTs: true,
        message: true,
        attachNft: true,
        metadata: true,
        openedAt: true,
        canceledAt: true,
      },
    });

    if (envelope) {
      const { metadata, ...fields } = envelope;
      return res.json({
        ok: true,
        type: 'envelope',
        data: {
          ...fields,
          presentation: readPresentation(metadata),
          amount: envelope.amount.toString(),
        },
      });
    }

    // Try to find as QR code (pool)
    const qrCode = await prisma.qrCode.findUnique({
      where: { id },
    });

    if (qrCode) {
      const metadata = qrCode.metadata as any;
      // Use metadata for tracking claims if needed
      const claimedCount = metadata?.claimedCount || 0;
      const maxUses = metadata?.maxUses || 1;
      const availableCount = maxUses - claimedCount;

      return res.json({
        ok: true,
        type: 'pool',
        data: {
          id: qrCode.id,
          poolId: metadata?.poolId,
          presentation: readPresentation(metadata),
          assetCode: metadata?.assetCode,
          perClaimAmount: metadata?.perClaimAmount,
          totalAmount: metadata?.totalAmount,
          poolSize: maxUses,
          claimedCount,
          availableCount,
          expiresAt: qrCode.expiresAt,
          isActive: qrCode.status === 'ACTIVE',
          message: metadata?.message,
        },
      });
    }

    // Try to find by poolId in QR metadata
    // Note: JSON path queries might not work in all databases
    // This functionality is disabled for now due to type issues

    return res.status(404).json({
      error: 'Gift not found',
    });
  } catch (error) {
    console.error('Get gift error:', error);
    return res.status(500).json({
      error: 'Failed to retrieve gift',
    });
  }
});

/**
 * GET /api/gift/pool/:qrCodeId/claim
 * Get next available envelope from a pool
 */
router.get('/pool/:qrCodeId/claim', requireAuth, async (req: Request, res: Response) => {
  try {
    const qrCodeId = z.string().parse(req.params.qrCodeId);
    const userWallet = (req as any).wallet;

    // Get the QR code
    const qrCode = await prisma.qrCode.findUnique({
      where: { id: qrCodeId },
    });

    if (!qrCode) {
      return res.status(404).json({ error: 'Pool not found' });
    }

    if (qrCode.status !== 'ACTIVE') {
      return res.status(400).json({ error: 'Pool is no longer active' });
    }

    if (qrCode.expiresAt && new Date() > qrCode.expiresAt) {
      return res.status(400).json({ error: 'Pool has expired' });
    }

    // Check if QR code is still active
    if (qrCode.status !== 'ACTIVE') {
      return res.status(400).json({ error: 'QR code is not active' });
    }

    // For now, we can't find available envelopes without the events relation
    // This functionality would need to be reimplemented based on the actual data model
    const availableEnvelope = null;

    if (!availableEnvelope) {
      return res.status(404).json({ error: 'No envelopes available in pool' });
    }

    // Get claimer's wallet
    const wallet = await prisma.wallet.findFirst({
      where: {
        publicKey: userWallet.publicKey,
      },
    });

    if (!wallet) {
      return res.status(400).json({ error: 'No wallet found for user' });
    }

    // This endpoint is temporarily disabled due to missing data model
    // The code below would need to be reimplemented based on actual data structure
    return res.status(501).json({ error: 'Pool claim functionality not implemented' });

    // The following code is commented out as it needs reimplementation:
    // - Track the claim event
    // - Update QR code metadata to track usage
    // - Return the claimed envelope details
  } catch (error) {
    console.error('Claim from pool error:', error);
    return res.status(500).json({
      error: 'Failed to claim from pool',
    });
  }
});

export default router;
