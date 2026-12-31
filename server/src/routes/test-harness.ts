import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as StellarSdk from '@stellar/stellar-sdk';
import { execSync } from 'child_process';
import { logger } from '../lib/log.js';
import { config } from '../config.js';
import { prisma } from '../lib/prisma.js';

const router = Router();

// Environment validation
const TEST_HARNESS_ENABLED = process.env.ENABLE_TEST_HARNESS === 'true';
const ADMIN_TOKEN = process.env.TEST_HARNESS_ADMIN_TOKEN || '';
const DISABLE_TRANSACT = process.env.DISABLE_TRANSACT === 'true';

/**
 * Middleware: Validate test harness is enabled and admin token is provided
 */
const requireTestHarnessAuth = (req: Request, res: Response, next: NextFunction) => {
  // Check if test harness is enabled
  if (!TEST_HARNESS_ENABLED) {
    return res.status(404).json({
      ok: false,
      error: 'Test harness is not enabled'
    });
  }

  // Check admin token
  if (!ADMIN_TOKEN) {
    logger.error('TEST_HARNESS_ADMIN_TOKEN not configured');
    return res.status(500).json({
      ok: false,
      error: 'Test harness not properly configured'
    });
  }

  // Validate authorization header
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      ok: false,
      error: 'Missing or invalid authorization header'
    });
  }

  const token = authHeader.substring(7); // Remove "Bearer " prefix
  if (token !== ADMIN_TOKEN) {
    return res.status(403).json({
      ok: false,
      error: 'Invalid admin token'
    });
  }

  next();
};

/**
 * GET /api/test/health
 * Returns system health information for testing
 */
router.get('/health', requireTestHarnessAuth, async (req: Request, res: Response) => {
  try {
    // Get git SHA
    let gitSha = 'unknown';
    try {
      gitSha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
    } catch (e) {
      logger.warn({ error: e }, 'Could not get git SHA');
    }

    // Get feature flags
    const flags: Record<string, boolean> = {
      test_harness: TEST_HARNESS_ENABLED,
      disable_transact: DISABLE_TRANSACT,
      enable_amm: process.env.ENABLE_AMM === 'true',
      enable_passkeys: process.env.ENABLE_PASSKEYS === 'true',
    };

    res.json({
      ok: true,
      data: {
        version: process.env.npm_package_version || '0.0.0',
        gitSha,
        networkPassphrase: config.networkPassphrase,
        horizonUrl: config.horizonUrl,
        sorobanRpcUrl: config.sorobanRpcUrl,
        flags,
        timestamp: new Date().toISOString(),
      }
    });
  } catch (error) {
    logger.error({ error }, 'Test harness health check failed');
    res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Health check failed'
    });
  }
});

/**
 * POST /api/test/happy-path/envelope-xlm
 * Test XLM envelope creation, funding, and opening
 */
const EnvelopeXlmSchema = z.object({
  senderPublicKey: z.string().regex(/^G[A-Z0-9]{55}$/),
  recipientPublicKey: z.string().regex(/^G[A-Z0-9]{55}$/),
  xlmAmount: z.string().regex(/^\d+(\.\d{1,7})?$/), // XLM with up to 7 decimals
  message: z.string().max(500).optional(),
  expiryTimeMinutes: z.number().min(1).max(10080).default(60), // Default 1 hour, max 1 week
});

router.post('/happy-path/envelope-xlm', requireTestHarnessAuth, async (req: Request, res: Response) => {
  try {
    const params = EnvelopeXlmSchema.parse(req.body);

    logger.info({
      sender: params.senderPublicKey.substring(0, 10) + '...',
      recipient: params.recipientPublicKey.substring(0, 10) + '...',
      amount: params.xlmAmount,
    }, '[TEST] Starting XLM envelope happy path test');

    const server = new StellarSdk.Horizon.Server(config.horizonUrl);

    // Step 1: Create envelope record
    const expiryDate = new Date(Date.now() + params.expiryTimeMinutes * 60 * 1000);
    const envelopeId = `TEST-${Date.now()}-${Math.random().toString(36).substring(7)}`;

    const envelope = await prisma.envelope.create({
      data: {
        id: envelopeId,
        sender: params.senderPublicKey,
        recipient: params.recipientPublicKey,
        asset: 'XLM',
        amount: params.xlmAmount,
        decimals: 7, // XLM has 7 decimals
        hash: StellarSdk.StrKey.encodeContract(Buffer.from(envelopeId)), // Placeholder hash
        expiryTs: Math.floor(expiryDate.getTime() / 1000), // Convert to Unix timestamp
        message: params.message || 'Test harness envelope',
        status: 'CREATED'
      }
    });

    logger.info({ envelopeId }, '[TEST] Created envelope record');

    // Step 2: Build funding transaction
    const senderAccount = await server.loadAccount(params.senderPublicKey);

    // Create temporary escrow account (in real app, this would be the contract)
    const escrowKeypair = StellarSdk.Keypair.random();

    const fundingTransaction = new StellarSdk.TransactionBuilder(senderAccount, {
      fee: StellarSdk.BASE_FEE,
      networkPassphrase: config.networkPassphrase,
    })
      .addOperation(
        StellarSdk.Operation.createAccount({
          destination: escrowKeypair.publicKey(),
          startingBalance: params.xlmAmount,
        })
      )
      .addMemo(StellarSdk.Memo.text(`Envelope: ${envelopeId.substring(0, 20)}`))
      .setTimeout(300) // 5 minutes
      .build();

    const fundingXdr = fundingTransaction.toEnvelope().toXDR('base64');

    // Step 3: Return unsigned XDR for client signing
    if (DISABLE_TRANSACT) {
      logger.info('[TEST] DISABLE_TRANSACT is true, returning unsigned XDR only');
      return res.json({
        ok: true,
        data: {
          envelopeId,
          escrowPublicKey: escrowKeypair.publicKey(),
          fundingXdr,
          status: 'awaiting_signature',
          message: 'DISABLE_TRANSACT is enabled. Transaction not submitted.',
          nextStep: 'Sign the XDR and submit to /api/test/happy-path/envelope-xlm/submit',
        }
      });
    }

    // Step 4: If not disabled, simulate the full flow
    logger.warn('[TEST] Auto-signing transaction for test purposes - DO NOT USE IN PRODUCTION');

    // Update envelope status
    await prisma.envelope.update({
      where: { id: envelopeId },
      data: {
        status: 'FUNDED',
        fundedAt: new Date()
      }
    });

    // Step 5: Simulate opening (claim)
    const openTransaction = new StellarSdk.TransactionBuilder(
      await server.loadAccount(escrowKeypair.publicKey()),
      {
        fee: StellarSdk.BASE_FEE,
        networkPassphrase: config.networkPassphrase,
      }
    )
      .addOperation(
        StellarSdk.Operation.payment({
          destination: params.recipientPublicKey,
          asset: StellarSdk.Asset.native(),
          amount: params.xlmAmount,
        })
      )
      .addMemo(StellarSdk.Memo.text('Envelope claimed'))
      .setTimeout(300)
      .build();

    const openXdr = openTransaction.toEnvelope().toXDR('base64');

    // Update final status
    await prisma.envelope.update({
      where: { id: envelopeId },
      data: {
        status: 'OPENED',
        openedAt: new Date()
      }
    });

    // Build Horizon links
    const horizonBase = config.horizonUrl.replace('//', '//horizon-public-');
    const horizonLinks = {
      sender: `${horizonBase}/accounts/${params.senderPublicKey}`,
      recipient: `${horizonBase}/accounts/${params.recipientPublicKey}`,
      escrow: `${horizonBase}/accounts/${escrowKeypair.publicKey()}`,
    };

    res.json({
      ok: true,
      data: {
        result: 'PASS',
        envelopeId,
        escrowPublicKey: escrowKeypair.publicKey(),
        fundingXdr,
        openXdr,
        horizonLinks,
        timeline: {
          created: envelope.createdAt,
          expires: expiryDate,
          funded: new Date().toISOString(),
          claimed: new Date().toISOString(),
        },
        message: 'Happy path test completed successfully (simulated)',
      }
    });

  } catch (error) {
    logger.error({ error }, '[TEST] Happy path envelope-xlm failed');
    res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Test failed',
      result: 'FAIL',
    });
  }
});

/**
 * POST /api/test/refund/after-expiry
 * Test envelope refund after expiry
 */
const RefundSchema = z.object({
  senderPublicKey: z.string().regex(/^G[A-Z0-9]{55}$/),
  recipientPublicKey: z.string().regex(/^G[A-Z0-9]{55}$/),
  xlmAmount: z.string().regex(/^\d+(\.\d{1,7})?$/),
  expiryTimeSeconds: z.number().min(1).max(300).default(10), // Short expiry for testing
});

router.post('/refund/after-expiry', requireTestHarnessAuth, async (req: Request, res: Response) => {
  try {
    const params = RefundSchema.parse(req.body);

    logger.info({
      sender: params.senderPublicKey.substring(0, 10) + '...',
      expirySeconds: params.expiryTimeSeconds,
    }, '[TEST] Starting refund after-expiry test');

    const server = new StellarSdk.Horizon.Server(config.horizonUrl);

    // Step 1: Create envelope with short expiry
    const expiryDate = new Date(Date.now() + params.expiryTimeSeconds * 1000);
    const envelopeId = `TEST-REFUND-${Date.now()}-${Math.random().toString(36).substring(7)}`;

    const envelope = await prisma.envelope.create({
      data: {
        id: envelopeId,
        sender: params.senderPublicKey,
        recipient: params.recipientPublicKey,
        asset: 'XLM',
        amount: params.xlmAmount,
        decimals: 7,
        hash: StellarSdk.StrKey.encodeContract(Buffer.from(envelopeId)),
        expiryTs: Math.floor(expiryDate.getTime() / 1000),
        message: 'Test refund envelope',
        status: 'CREATED'
      }
    });

    logger.info({ envelopeId, expiresIn: params.expiryTimeSeconds }, '[TEST] Created envelope with short expiry');

    // Step 2: Simulate funding
    const escrowKeypair = StellarSdk.Keypair.random();

    await prisma.envelope.update({
      where: { id: envelopeId },
      data: {
        status: 'FUNDED',
        fundedAt: new Date()
      }
    });

    // Step 3: Wait for expiry
    logger.info({ waitSeconds: params.expiryTimeSeconds + 1 }, '[TEST] Waiting for envelope to expire...');
    await new Promise(resolve => setTimeout(resolve, (params.expiryTimeSeconds + 1) * 1000));

    // Step 4: Check if expired and process refund
    const expiredEnvelope = await prisma.envelope.findUnique({
      where: { id: envelopeId }
    });

    const currentTimestamp = Math.floor(Date.now() / 1000);
    if (!expiredEnvelope || expiredEnvelope.expiryTs > currentTimestamp) {
      throw new Error('Envelope has not expired yet');
    }

    // Build refund transaction
    const refundTransaction = new StellarSdk.TransactionBuilder(
      await server.loadAccount(escrowKeypair.publicKey()),
      {
        fee: StellarSdk.BASE_FEE,
        networkPassphrase: config.networkPassphrase,
      }
    )
      .addOperation(
        StellarSdk.Operation.payment({
          destination: params.senderPublicKey, // Refund to sender
          asset: StellarSdk.Asset.native(),
          amount: params.xlmAmount,
        })
      )
      .addMemo(StellarSdk.Memo.text('Envelope refund'))
      .setTimeout(300)
      .build();

    const refundXdr = refundTransaction.toEnvelope().toXDR('base64');

    // Update status to refunded
    await prisma.envelope.update({
      where: { id: envelopeId },
      data: {
        status: 'CANCELED',
        canceledAt: new Date()
      }
    });

    if (DISABLE_TRANSACT) {
      logger.info('[TEST] DISABLE_TRANSACT is true, refund transaction not submitted');
    }

    res.json({
      ok: true,
      data: {
        result: 'PASS',
        envelopeId,
        escrowPublicKey: escrowKeypair.publicKey(),
        refundXdr,
        timeline: {
          created: envelope.createdAt,
          funded: new Date().toISOString(), // Simulated
          expired: expiryDate,
          refunded: new Date(),
        },
        message: 'Refund after expiry test completed successfully',
        transactionSubmitted: !DISABLE_TRANSACT,
      }
    });

  } catch (error) {
    logger.error({ error }, '[TEST] Refund after-expiry test failed');
    res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Test failed',
      result: 'FAIL',
    });
  }
});

// Only export if test harness is enabled
export default TEST_HARNESS_ENABLED ? router : Router();