import { prisma } from '../db/client.js';
import { PrismaDecimal } from '../db/prisma-exports.js';
import type {
  Envelope,
  OutboxCreateManyInput,
  EmailInviteCreateManyInput,
  EnvelopeCreateManyInput,
} from '../types/prisma-shim.js';
import crypto from 'crypto';
import { z } from 'zod';
import { newPresentationSchema } from '../shared/presentation.js';
import {
  EnvelopeStatusValues,
  EmailInviteStatusValues,
  QrEventTypeValues,
  QrCodeStatusValues,
  ProjectKindValues,
  ProjectStatusValues,
} from '../types/constants.js';
import { fromAtomic } from '../lib/ids.js';
import { formatSenderName } from '../lib/format.js';

// Gift modes
export enum GiftMode {
  SINGLE = 'SINGLE', // One-off envelope to single recipient
  MULTI = 'MULTI', // Multiple envelopes to multiple recipients
  POOL = 'POOL', // Single pool that multiple recipients can claim from
}

// Supported assets
// TODO: Future asset support - currently locked to XLM only for MVP
// Will re-enable USDC, EURC, AQUA when multi-asset support is ready
export enum AssetCode {
  XLM = 'XLM',
  // USDC = 'USDC', // Future support
  // EURC = 'EURC', // Future support
  // AQUA = 'AQUA',  // Future support
}

// Gift creation input schema
export const CreateGiftInputSchema = z.object({
  presentation: newPresentationSchema.optional(),
  mode: z.nativeEnum(GiftMode),
  recipients: z.array(z.string()).min(0).max(100), // wallet addresses or emails
  amountAtomic: z.string().regex(/^\d+$/), // BigInt as string
  assetCode: z.nativeEnum(AssetCode),
  expiryTs: z.number().int().positive(),
  poolSize: z.number().int().positive().optional(), // Required for POOL mode
  message: z.string().max(280).optional(),
  senderWalletId: z.string(),
  attachNft: z.boolean().optional().default(false),
});

export type CreateGiftInput = z.infer<typeof CreateGiftInputSchema>;

function giftMetadata(input: CreateGiftInput) {
  return {
    // These describe the payment source, regardless of whether this caller
    // supplied artwork. The direct envelope API uses decimal XLM and a signed link.
    amountUnit: 'stroops',
    fundingMode: 'outbox',
    ...(input.attachNft ? { attachNft: true } : {}),
    ...(input.presentation ? { presentation: input.presentation } : {}),
  };
}


// Gift creation result
export interface CreateGiftResult {
  mode: GiftMode;
  envelopeIds?: string[];
  qrCodeId?: string;
  poolId?: string;
  totalAmount: string;
  recipientCount: number;
  expiryTs: number;
}

/**
 * Unified gift service for all envelope creation modes
 */
export class GiftService {
  /**
   * Create gifts based on mode (SINGLE, MULTI, or POOL)
   */
  async create(input: CreateGiftInput): Promise<CreateGiftResult> {
    // Validate input
    const validated = CreateGiftInputSchema.parse(input);

    // Route to appropriate handler based on mode
    switch (validated.mode) {
      case GiftMode.SINGLE:
        return this.createSingle(validated);

      case GiftMode.MULTI:
        return this.createMulti(validated);

      case GiftMode.POOL:
        return this.createPool(validated);

      default:
        throw new Error(`Unsupported gift mode: ${validated.mode}`);
    }
  }

  /**
   * Create a single envelope for one recipient
   */
  private async createSingle(input: CreateGiftInput): Promise<CreateGiftResult> {
    if (input.recipients.length !== 1) {
      throw new Error('SINGLE mode requires exactly one recipient');
    }

    const recipient = input.recipients[0];
    const envelopeId = this.generateId();
    const preimage = this.generatePreimage();
    // Calculate hash as sha256(recipient || preimage) to match escrow contract
    const hash = this.calculateRecipientHash(recipient, preimage);

    // Check if recipient is email or wallet address
    const isEmail = recipient.includes('@');

    // Create envelope in transaction
    const result = await prisma.$transaction(async (tx: any) => {
      // Create envelope
      const envelope = await tx.envelope.create({
        data: {
          id: envelopeId,
          asset: input.assetCode,
          amount: input.amountAtomic, // Decimal expects string
          decimals: 7, // XLM uses 7 decimals (stroops)
          sender: await this.getSenderAddress(input.senderWalletId),
          recipient: isEmail ? null : recipient,
          hash,
          expiryTs: input.expiryTs,
          status: EnvelopeStatusValues.CREATED,
          message: input.message,
          attachNft: input.attachNft || false,
          metadata: giftMetadata(input),
        },
      });

      // If email recipient, create email invite
      if (isEmail) {
        const inviteToken = crypto.randomUUID();

        await tx.emailInvite.create({
          data: {
            id: crypto.randomUUID(),
            email: recipient,
            envelopeId: envelope.id,
            status: EmailInviteStatusValues.PENDING,
            inviteJwt: inviteToken,
            sentAt: new Date(),
          } as any, // Type assertion to work around Prisma type generation issue
        });

        // Get sender wallet to resolve friendly display name
        const senderWallet = await tx.wallet.findUnique({
          where: { id: input.senderWalletId },
        });

        // The sender's own contact entry for their wallet: contacts are private to
        // their owner, so another host's label for this wallet must never be used.
        const senderContact = senderWallet?.publicKey
          ? await tx.contact.findUnique({
              where: { ownerWallet_wallet: { ownerWallet: senderWallet.publicKey, wallet: senderWallet.publicKey } },
              select: { displayName: true },
            })
          : null;

        // Use contact displayName if available, otherwise format the public key
        const senderName = formatSenderName(senderContact?.displayName ?? senderWallet?.publicKey);

        // Queue email send with enriched payload
        await tx.outbox.create({
          data: {
            type: 'EMAIL_SEND',
            payload: {
              template: 'invite',
              to: recipient,
              data: {
                recipientEmail: recipient,
                inviteToken,
                amountDisplay: fromAtomic(BigInt(input.amountAtomic)),
                assetCode: input.assetCode,
                envelopeId: envelope.id,
                senderName,
                message: input.message,
                expiryTs: input.expiryTs,
                preimage, // Keep for backward compatibility if needed
              },
            },
            runAfter: new Date(),
          },
        });
      }

      // Queue escrow funding
      await tx.outbox.create({
        data: {
          type: 'ESCROW_FUND',
          payload: {
            senderWalletId: input.senderWalletId,
            recipientHash: hash,
            amountAtomic: input.amountAtomic,
            assetCode: input.assetCode,
            expiryTs: input.expiryTs,
            envelopeId: envelope.id,
          },
          runAfter: new Date(),
        },
      });

      return envelope;
    });

    return {
      mode: GiftMode.SINGLE,
      envelopeIds: [result.id],
      totalAmount: input.amountAtomic,
      recipientCount: 1,
      expiryTs: input.expiryTs,
    };
  }

  /**
   * Create multiple envelopes for multiple recipients
   */
  private async createMulti(input: CreateGiftInput): Promise<CreateGiftResult> {
    if (input.recipients.length < 2) {
      throw new Error('MULTI mode requires at least 2 recipients');
    }

    const envelopes: Envelope[] = [];
    const outboxJobs: OutboxCreateManyInput[] = [];
    const emailInvites: EmailInviteCreateManyInput[] = [];

    // Calculate amount per recipient
    const totalAmountBigInt = BigInt(input.amountAtomic);
    const perRecipientAmount = totalAmountBigInt / BigInt(input.recipients.length);
    const senderAddress = await this.getSenderAddress(input.senderWalletId);

    // Resolve friendly sender name (same for all recipients) from the sender's own contacts
    const senderContact = await prisma.contact.findUnique({
      where: { ownerWallet_wallet: { ownerWallet: senderAddress, wallet: senderAddress } },
      select: { displayName: true },
    });
    const senderName = formatSenderName(senderContact?.displayName ?? senderAddress);

    // Prepare data for all envelopes
    for (const recipient of input.recipients) {
      const envelopeId = this.generateId();
      const preimage = this.generatePreimage();
      // Calculate hash as sha256(recipient || preimage) to match escrow contract
      const hash = this.calculateRecipientHash(recipient, preimage);
      const isEmail = recipient.includes('@');

      // Prepare envelope data
      envelopes.push({
        id: envelopeId,
        asset: input.assetCode as any,
        amount: new PrismaDecimal(perRecipientAmount.toString()),
        decimals: 7,
        sender: senderAddress,
        recipient: isEmail ? null : recipient,
        hash,
        // preimage is not stored in DB for security - only returned to sender
        expiryTs: input.expiryTs,
        status: EnvelopeStatusValues.PENDING as any,
        message: input.message || null,
        attachNft: input.attachNft || false,
        contractId: null,
        fundedTxId: null,
        openedTxId: null,
        canceledTxId: null,
        fundedAt: null,
        openedAt: null,
        canceledAt: null,
        claimedAt: null,
        cancelReason: null,
        claimedBy: null,
        assetCode: null,
        assetIssuer: null,
        assetDelivered: null,
        amountDelivered: null,
        emailInviteId: null,
        projectId: null,
        metadata: giftMetadata(input),
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Prepare email invite if needed
      if (isEmail) {
        const inviteToken = crypto.randomUUID();

        emailInvites.push({
          id: crypto.randomUUID(),
          email: recipient,
          envelopeId,
          status: EmailInviteStatusValues.PENDING as any,
          inviteJwt: inviteToken,
          sentAt: new Date(),
          acceptedAt: null,
        });

        // Queue email send with enriched payload
        outboxJobs.push({
          id: crypto.randomUUID(),
          type: 'EMAIL_SEND',
          payload: {
            template: 'invite',
            to: recipient,
            data: {
              recipientEmail: recipient,
              inviteToken,
              amountDisplay: fromAtomic(perRecipientAmount),
              assetCode: input.assetCode,
              envelopeId,
              senderName,
              message: input.message,
              expiryTs: input.expiryTs,
              preimage, // Keep for backward compatibility if needed
            },
          } as any,
          runAfter: new Date(),
          attempts: 0,
          lockedBy: null,
          lockedAt: null,
          processedAt: null,
          failedAt: null,
          createdAt: new Date(),
        });
      }

      // Queue escrow funding
      outboxJobs.push({
        id: crypto.randomUUID(),
        type: 'ESCROW_FUND',
        payload: {
          senderWalletId: input.senderWalletId,
          recipientHash: hash,
          amountAtomic: perRecipientAmount.toString(),
          assetCode: input.assetCode,
          expiryTs: input.expiryTs,
          envelopeId,
        } as any,
        runAfter: new Date(),
        attempts: 0,
        lockedBy: null,
        lockedAt: null,
        processedAt: null,
        failedAt: null,
        createdAt: new Date(),
      });
    }

    // Create all envelopes in a transaction
    await prisma.$transaction(async (tx: any) => {
      // Create all envelopes
      await tx.envelope.createMany({
        data: envelopes as any,
      });

      // Create email invites if any
      if (emailInvites.length > 0) {
        await tx.emailInvite.createMany({
          data: emailInvites,
        });
      }

      // Create all outbox jobs
      await tx.outbox.createMany({
        data: outboxJobs,
      });
    });

    return {
      mode: GiftMode.MULTI,
      envelopeIds: envelopes.map((e) => e.id),
      totalAmount: input.amountAtomic,
      recipientCount: input.recipients.length,
      expiryTs: input.expiryTs,
    };
  }

  /**
   * Create a pool that multiple recipients can claim from
   */
  private async createPool(input: CreateGiftInput): Promise<CreateGiftResult> {
    if (!input.poolSize) {
      throw new Error('POOL mode requires poolSize parameter');
    }

    if (input.poolSize < 2) {
      throw new Error('Pool size must be at least 2');
    }

    // For pools, we create a QR code that can be scanned multiple times
    const qrCodeId = crypto.randomUUID();
    const poolId = this.generateId();
    const senderAddress = await this.getSenderAddress(input.senderWalletId);

    // Phase 3: Ensure ownerWallet is set for pool projects
    if (!senderAddress) {
      throw new Error('Sender address is required for pool creation');
    }

    // Calculate amount per claim
    const totalAmountBigInt = BigInt(input.amountAtomic);
    const perClaimAmount = totalAmountBigInt / BigInt(input.poolSize);

    // Create pool structure in transaction
    await prisma.$transaction(async (tx: any) => {
      // First create a project for this pool
      const project = await tx.project.create({
        data: {
          id: crypto.randomUUID(),
          kind: ProjectKindValues.QR_EVENT,
          name: `Pool Gift - ${input.poolSize} claims`,
          assetCode: input.assetCode,
          budget: new PrismaDecimal(input.amountAtomic),
          status: ProjectStatusValues.FUNDED,
          ownerWallet: senderAddress, // Phase 3: Set owner for ownership checks
        },
      });

      // Then create a QrEvent for this pool
      const qrEvent = await tx.qrEvent.create({
        data: {
          id: poolId,
          projectId: project.id,
          startAt: new Date(),
          endAt: new Date(input.expiryTs * 1000),
          eventType: QrEventTypeValues.POOL,
          poolSize: input.poolSize!, // We've already validated this exists
          amountAtomic: BigInt(input.amountAtomic),
          generated: 0,
          redeemed: 0,
          spentAtomic: BigInt(0),
          metadata: {
            poolId,
            ...giftMetadata(input),
            assetCode: input.assetCode,
            perClaimAmount: perClaimAmount.toString(),
            totalAmount: input.amountAtomic,
            message: input.message,
            attachNft: input.attachNft,
          } as any,
        },
      });

      // Create QR code for the pool
      await tx.qrCode.create({
        data: {
          id: qrCodeId,
          eventId: qrEvent.id,
          code: crypto.randomUUID(),
          status: QrCodeStatusValues.ACTIVE,
          expiresAt: new Date(input.expiryTs * 1000),
          metadata: {
            poolId,
            ...giftMetadata(input),
            assetCode: input.assetCode,
            perClaimAmount: perClaimAmount.toString(),
            totalAmount: input.amountAtomic,
            message: input.message,
            attachNft: input.attachNft,
            maxUses: input.poolSize!, // We've already validated this exists
            currentUses: 0,
          } as any,
        },
      });

      // Pre-create envelopes for each potential claim
      const envelopes: EnvelopeCreateManyInput[] = [];
      const escrowJobs: OutboxCreateManyInput[] = [];

      for (let i = 0; i < input.poolSize!; i++) {
        // We've already validated this exists
        const envelopeId = this.generateId();
        const preimage = this.generatePreimage();
        // For pools, recipient is unknown, use a placeholder
        // The actual recipient will be set when claiming
        const hash = this.calculateRecipientHash('POOL_PLACEHOLDER', preimage);

        envelopes.push({
          id: envelopeId,
          asset: input.assetCode as any,
          amount: new PrismaDecimal(perClaimAmount.toString()),
          decimals: 7,
          sender: senderAddress,
          recipient: null, // Will be set when claimed
          hash,
          // preimage is not stored in DB for security - only returned to sender
          expiryTs: input.expiryTs,
          status: EnvelopeStatusValues.PENDING as any,
          message: input.message || null,
          attachNft: input.attachNft || false,
          contractId: null,
          fundedTxId: null,
          openedTxId: null,
          canceledTxId: null,
          fundedAt: null,
          openedAt: null,
          canceledAt: null,
          claimedAt: null,
          cancelReason: null,
          claimedBy: null,
          assetCode: null,
          assetIssuer: null,
          assetDelivered: null,
          amountDelivered: null,
          emailInviteId: null,
          projectId: null,
          metadata: giftMetadata(input),
          createdAt: new Date(),
          updatedAt: new Date(),
        } as any);

        // Queue escrow funding for each envelope
        escrowJobs.push({
          id: crypto.randomUUID(),
          type: 'ESCROW_FUND',
          payload: {
            senderWalletId: input.senderWalletId,
            recipientHash: hash,
            amountAtomic: perClaimAmount.toString(),
            assetCode: input.assetCode,
            expiryTs: input.expiryTs,
            envelopeId,
          } as any,
          runAfter: new Date(Date.now() + i * 100), // Stagger funding jobs
          attempts: 0,
          lockedBy: null,
          lockedAt: null,
          processedAt: null,
          failedAt: null,
          createdAt: new Date(),
        });
      }

      // Create all envelopes
      await tx.envelope.createMany({
        data: envelopes,
      });

      // Create all escrow funding jobs
      await tx.outbox.createMany({
        data: escrowJobs,
      });
    });

    return {
      mode: GiftMode.POOL,
      qrCodeId,
      poolId,
      totalAmount: input.amountAtomic,
      recipientCount: input.poolSize!, // We've already validated this exists
      expiryTs: input.expiryTs,
    };
  }

  /**
   * Get sender address from wallet ID
   */
  private async getSenderAddress(walletId: string): Promise<string> {
    const wallet = await prisma.wallet.findUnique({
      where: { id: walletId },
    });

    if (!wallet) {
      throw new Error(`Wallet not found: ${walletId}`);
    }

    return wallet.publicKey;
  }

  /**
   * Generate a random 32-byte ID
   */
  private generateId(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  /**
   * Generate a random preimage
   */
  private generatePreimage(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  /**
   * Calculate SHA256 hash
   */
  private sha256(data: string): string {
    return crypto.createHash('sha256').update(data, 'hex').digest('hex');
  }

  /**
   * Calculate recipient hash for escrow contract
   * The escrow contract expects: sha256(recipient || preimage)
   */
  private calculateRecipientHash(recipient: string, preimage: string): string {
    // For email recipients or pool placeholders, use the string as-is
    // For wallet addresses, ensure it's properly formatted
    const recipientData = recipient.startsWith('G') ? recipient : recipient;

    // Concatenate recipient and preimage, then hash
    const combined = recipientData + preimage;
    return crypto.createHash('sha256').update(combined).digest('hex');
  }
}

// Export singleton instance
export const giftService = new GiftService();
