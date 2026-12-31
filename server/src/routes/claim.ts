import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/client.js';
import { buildInvokeTx, scAddress } from '../../lib/soroban.js';
import jwt from '../../lib/jwt.js';
import { logger } from '../lib/log.js';
import {
  accountExists,
  buildCreateAccountOp,
  getAccountOrMock,
  wrapWithFeeSponsorship,
} from '../lib/accounts.js';
import { TransactionBuilder, Networks } from '@stellar/stellar-sdk';
import { config } from '../config.js';
import { sendOk, sendError } from '../lib/http-response.js';
import { readPresentation } from '../shared/presentation.js';
import { isPaid, isRefunded, displayAmount } from '../lib/giftStatus.js';

const router = Router();

const claimInfoSchema = z.object({
  id: z.union([z.string().cuid(), z.string().regex(/^[0-9a-f]{64}$/i)]),
});

const buildClaimSchema = z.object({
  recipient: z.string().regex(/^G[A-Z0-9]{55}$/),
  token: z.string().optional(),
  t: z.string().optional(), // Accept both 't' and 'token' for backwards compatibility
});

const sendInviteSchema = z.object({
  envelopeId: z.string().cuid(),
  email: z.string().email(),
  senderName: z.string().optional(),
});

router.get('/claim/:id', async (req, res, next) => {
  try {
    const { id } = claimInfoSchema.parse(req.params);
    logger.info({ envelopeId: id }, 'Fetching envelope info');

    const envelope = await prisma.envelope.findUnique({
      where: { id },
      select: {
        id: true,
        contractId: true,
        assetCode: true,
        asset: true,
        assetIssuer: true,
        amount: true,
        status: true,
        message: true,
        metadata: true,
        expiryTs: true,
        recipient: true,
        createdAt: true,
        claimedAt: true,
        openedTxId: true,
        canceledTxId: true,
        cancelReason: true,
      },
    });

    if (!envelope) {
      return sendError(res, 404, 'ENVELOPE_NOT_FOUND', 'Envelope not found');
    }

    // Reading an invitation never consumes it. Non-funded records used to be
    // rejected here. Return only status and artwork for these records.
    const meta = envelope.metadata as { senderName?: string; fundingMode?: string } | null;
    const common = {
      id: envelope.id,
      status: envelope.status,
      expiresAt: envelope.expiryTs ? new Date(envelope.expiryTs * 1000).toISOString() : null,
      presentation: readPresentation(meta),
    };
    res.set('Cache-Control', 'private, no-store');
    if (envelope.status !== 'FUNDED') {
      return sendOk(res, {
        ...common,
        paymentVerified: isPaid(envelope),
        refunded: isRefunded(envelope),
      });
    }

    const senderMessage = envelope.message ?? null;
    const senderName = typeof meta?.senderName === 'string' ? meta.senderName : null;
    return sendOk(res, {
      ...common,
      claimMode: envelope.contractId
        ? 'contract'
        : meta?.fundingMode === 'outbox' ? 'unavailable' : 'preimage',
      contractId: envelope.contractId,
      assetCode: envelope.assetCode || envelope.asset,
      asset: envelope.asset,
      assetIssuer: envelope.assetIssuer,
      amount: displayAmount(envelope),
      senderName,
      senderMessage,
      recipient: envelope.recipient,
      createdAt: envelope.createdAt,
      claimedAt: envelope.claimedAt,
    });
  } catch (error) {
    next(error);
  }
});

router.post('/claim/:id/build', async (req, res, next) => {
  try {
    const { id } = claimInfoSchema.parse(req.params);
    const { recipient, token, t } = buildClaimSchema.parse(req.body);
    // Accept both 't' and 'token' for backwards compatibility
    const inviteToken = token || t;
    logger.info({ envelopeId: id, recipient }, 'Building claim transaction');

    if (inviteToken) {
      try {
        const payload = jwt.verifyClaimToken(inviteToken);
        if (payload.envelopeId !== id) {
          return sendError(res, 403, 'INVALID_TOKEN', 'Invalid token for this envelope');
        }
      } catch {
        return sendError(res, 403, 'TOKEN_EXPIRED', 'Invalid or expired token');
      }
    }

    const envelope = await prisma.envelope.findUnique({
      where: { id },
      select: {
        contractId: true,
        status: true,
        emailInviteId: true,
        expiryTs: true,
      },
    });

    if (!envelope) {
      return sendError(res, 404, 'ENVELOPE_NOT_FOUND', 'Envelope not found');
    }

    if (envelope.status !== 'FUNDED') {
      return sendError(res, 400, 'INVALID_STATUS', `Envelope is ${envelope.status.toLowerCase()}`);
    }

    if (envelope.expiryTs && Date.now() >= envelope.expiryTs * 1000) {
      return sendError(res, 400, 'ENVELOPE_EXPIRED', 'Envelope expired');
    }

    if (envelope.emailInviteId && !inviteToken) {
      return sendError(res, 403, 'TOKEN_REQUIRED', 'This envelope requires an invite token');
    }

    const args = [scAddress(recipient).toScVal()];

    if (!envelope.contractId) {
      return sendError(res, 500, 'CONTRACT_ID_MISSING', 'Envelope missing contract ID');
    }

    // Check if recipient account exists
    const recipientExists = await accountExists(recipient);

    if (!recipientExists && config.enableFeeSponsorship && config.feeSponsorKey) {
      // Build transaction with account creation for unfunded recipient
      logger.info(
        { recipient },
        'Building transaction with account creation for unfunded recipient'
      );

      const { Keypair } = await import('@stellar/stellar-sdk');

      // Get sponsor keypair to derive public key and sign later
      const sponsorKeypair = Keypair.fromSecret(config.feeSponsorKey);
      const sponsorPublicKey = sponsorKeypair.publicKey();

      // Use recipient as the source account for the transaction base
      const account = await getAccountOrMock(recipient);

      // Build the transaction with both CreateAccount and Claim operations
      const builder = new TransactionBuilder(account, {
        fee: '10000',
        networkPassphrase: config.networkPassphrase || Networks.TESTNET,
      });

      // Add CreateAccount operation sourced from sponsor
      const createOp = await buildCreateAccountOp(recipient, sponsorPublicKey);
      if (createOp) {
        builder.addOperation(createOp as any);
      }

      // Build and add the claim operation
      const claimXdr = await buildInvokeTx(recipient, envelope.contractId, 'claim', args);
      const claimTx = TransactionBuilder.fromXDR(
        claimXdr,
        config.networkPassphrase || Networks.TESTNET
      );
      for (const op of claimTx.operations) {
        builder.addOperation(op as any);
      }

      builder.setTimeout(180);
      const transaction = builder.build();

      // Sign with sponsor for the createAccount operation
      transaction.sign(sponsorKeypair);

      // Wrap with fee sponsorship
      const sponsoredTx = await wrapWithFeeSponsorship(transaction);
      const xdrString = sponsoredTx.toEnvelope().toXDR('base64');

      logger.info(
        { envelopeId: id, recipientExists: false },
        'Built claim transaction with account creation and sponsor signature'
      );

      return sendOk(res, {
        xdr: xdrString,
        requiresAccountCreation: true,
      });
    } else {
      // Regular claim transaction for existing account
      const xdrString = await buildInvokeTx(recipient, envelope.contractId, 'claim', args);

      logger.info({ envelopeId: id, recipientExists }, 'Built claim transaction');

      return sendOk(res, {
        xdr: xdrString,
        requiresAccountCreation: false,
      });
    }
  } catch (error) {
    next(error);
  }
});

router.post('/claim/invite', async (req, res, next) => {
  try {
    const { envelopeId, email, senderName } = sendInviteSchema.parse(req.body);
    logger.info({ envelopeId, email }, 'Sending envelope invite');

    const envelope = await prisma.envelope.findUnique({
      where: { id: envelopeId },
      select: {
        id: true,
        amount: true,
        assetCode: true,
        asset: true,
        status: true,
        emailInviteId: true,
      },
    });

    if (!envelope) {
      return sendError(res, 404, 'ENVELOPE_NOT_FOUND', 'Envelope not found');
    }

    if (envelope.status !== 'FUNDED') {
      return sendError(res, 400, 'INVALID_STATUS', `Envelope is ${envelope.status.toLowerCase()}`);
    }

    if (envelope.emailInviteId) {
      return sendError(res, 400, 'INVITE_EXISTS', 'Envelope already has an invite');
    }

    const inviteToken = jwt.signClaimToken({
      envelopeId: envelope.id,
      email,
    });

    // Create email invite record first
    const invite = await prisma.emailInvite.create({
      data: {
        envelopeId: envelope.id,
        email,
        inviteJwt: inviteToken,
        sentAt: new Date(),
      },
    });

    // Update envelope with invite ID
    await prisma.envelope.update({
      where: { id: envelopeId },
      data: { emailInviteId: invite.id },
    });

    // Queue email send to Outbox for durable delivery
    await prisma.outbox.create({
      data: {
        type: 'EMAIL_SEND',
        payload: {
          template: 'invite',
          to: email,
          data: {
            recipientEmail: email,
            amount: envelope.amount.toString(),
            assetCode: envelope.assetCode || envelope.asset,
            envelopeId: envelope.id,
            inviteToken,
            senderName,
          },
        },
      },
    });

    return sendOk(res, {
      inviteId: invite.id,
      message: 'Invite created and email queued for delivery',
    });
  } catch (error) {
    next(error);
  }
});

// Confirm claim completion
router.post('/claim/:id/confirm', async (req, res, next) => {
  try {
    const { id } = claimInfoSchema.parse(req.params);
    const { txHash, recipient } = z
      .object({
        txHash: z.string().regex(/^[0-9a-f]{64}$/i),
        recipient: z.string().regex(/^G[A-Z0-9]{55}$/),
      })
      .parse(req.body);

    logger.info({ envelopeId: id, txHash, recipient }, 'Confirming claim');

    // Get envelope details
    const envelope = await prisma.envelope.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        amount: true,
        assetCode: true,
        asset: true,
        contractId: true,
      },
    });

    if (!envelope) {
      return sendError(res, 404, 'ENVELOPE_NOT_FOUND', 'Envelope not found');
    }

    if (envelope.status === 'OPENED') {
      return sendError(res, 400, 'ALREADY_CLAIMED', 'Envelope already claimed');
    }

    if (envelope.status !== 'FUNDED') {
      return sendError(res, 400, 'INVALID_STATUS', `Envelope cannot be claimed, status: ${envelope.status}`);
    }

    if (!envelope.contractId) {
      return sendError(res, 400, 'CONTRACT_ID_MISSING', 'Use the signed envelope link to claim.');
    }
    // Import verification functions
    const { verifyClaimTransaction } = await import('../lib/verifyTx.js');

    // Verify the transaction on-chain and check it's a valid claim for this envelope
    logger.info({ txHash, envelopeId: id }, 'Verifying claim transaction');

    const rpcUrl = config.sorobanRpcUrl || 'https://soroban-testnet.stellar.org';
    const verifyResult = await verifyClaimTransaction({
      txHash,
      envelopeId: id,
      contractId: envelope.contractId,
      recipient,
      rpcUrl,
    });

    if (!verifyResult.success) {
      logger.warn(
        {
          txHash,
          envelopeId: id,
          error: verifyResult.error,
        },
        'Transaction verification failed'
      );

      const failed = verifyResult.error === 'Transaction status: FAILED';
      return sendError(res, failed ? 400 : 409, failed ? 'TX_FAILED' : 'UNVERIFIED',
        failed ? 'The transaction failed.' : 'Payment is not verified yet.');
    }

    logger.info(
      {
        txHash,
        envelopeId: id,
        details: verifyResult.details,
      },
      'Claim transaction verified successfully'
    );

    // Update envelope status to OPENED
    const updated = await prisma.envelope.update({
      where: { id, status: 'FUNDED' },
      data: {
        status: 'OPENED',
        openedTxId: txHash,
        claimedBy: recipient,
        claimedAt: new Date(),
        openedAt: new Date(),
      },
    });

    logger.info({ envelopeId: id, recipient }, 'Claim confirmed successfully');

    return sendOk(res, {
      id: updated.id,
      status: updated.status,
      recipient: updated.claimedBy,
      txHash: updated.openedTxId,
      claimedAt: updated.openedAt,
      amount: envelope.amount.toString(),
      assetCode: envelope.assetCode || envelope.asset,
      message: 'Claim confirmed successfully',
    });
  } catch (error) {
    next(error);
  }
});

export default router;
