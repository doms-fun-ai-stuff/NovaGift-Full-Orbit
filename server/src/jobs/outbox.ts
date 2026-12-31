// dotenv first so the network guard below sees values from .env; the guard must
// run before any Horizon or RPC server is constructed.
import 'dotenv/config';
import '../lib/stellar-net.js';
import { prisma } from '../db/client.js';
import { PrismaDecimal } from '../db/prisma-exports.js';
import type { Outbox } from '../types/prisma-shim.js';
import type { Prisma } from '@prisma/client';
import { hostname } from 'os';
import { createServer, type Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { sendInviteEmail } from '../../lib/email.js';
import { Resend } from 'resend';
import {
  TransactionBuilder,
  Operation,
  Address,
  nativeToScVal,
  BASE_FEE,
  Keypair,
  Transaction,
  Asset,
  Horizon,
  Account,
} from '@stellar/stellar-sdk';
import { Server as SorobanServer } from '@stellar/stellar-sdk/rpc';
import crypto from 'crypto';
import { env } from '../config/env.js';
import { HorizonUnavailableError, horizonGet } from '../lib/funding.js';
import { planUsdcPayout, usdcAfterFailure, wantsUsdc, type DestinationAccount } from '../lib/payout-assets.js';
import { failureSummary } from '../lib/api-errors.js';
import { sendEmail } from '../lib/email.js';
import { RECEIPT_KEY_PREFIX, RECEIPT_TEMPLATE } from '../lib/gift-receipt.js';
import {
  PAYOUT_TIMEOUT_SECONDS,
  PayoutWaitError,
  MAX_PAYMENTS,
  clearSignedPayout,
  earlierPaymentMade,
  confirmPayout,
  deliveryOf,
  describeSubmitError,
  failureWait,
  payoutFee,
  payoutInFlight,
  payoutRecord,
  reconcilePayoutForRetry,
  retiredPayout,
  storeSignedPayout,
  withEarlier,
  unknownOutcomeError,
  type PayoutFailureReading,
  type PayoutPayload,
} from '../lib/payout-reconcile.js';

const BATCH_SIZE = 20;
/** Receipts taken at one look. Few, because their results are written over the same database connections as the payments. */
const RECEIPTS_AT_ONCE = 2;
const POLL_INTERVAL = 2000; // 2 seconds
const MAX_ATTEMPTS = 5;
const LOCK_TIMEOUT_MS = 60000; // 1 minute
// The documented rig port; the scheduler's default (24003) sits next to it.
const OUTBOX_WORKER_PORT = Number(process.env.OUTBOX_WORKER_PORT || 24002);
/** What replaces a delivered email's body in its outbox payload. */
export const SENT_EMAIL_MARKER = 'removed after delivery';
// Kept after delivery: a subject for audits, and the ids and dates other jobs look up (notify.ts finds an
// envelope's invite by data.envelopeId). Never the rendered body, the claim link or the token.
const KEPT_AFTER_DELIVERY = ['subject', 'envelopeId', 'expiryTs'] as const;

/**
 * The payload a delivered email keeps: its recipient, template, subject and
 * stable ids, with the body replaced by a marker. Claim tokens are hashed at
 * rest, so a sent email must not keep a working link in the database. Unsent
 * and failed jobs keep their bodies, so a retry can still send them.
 */
export function redactDeliveredEmail(payload: unknown): Prisma.InputJsonValue {
  const { template, to, data } = (payload ?? {}) as { template?: string; to?: string; data?: Record<string, unknown> };
  const kept: Record<string, Prisma.InputJsonValue> = {};
  for (const key of KEPT_AFTER_DELIVERY) {
    const value = data?.[key];
    if (value !== undefined && value !== null) kept[key] = value as Prisma.InputJsonValue;
  }
  return {
    ...(template !== undefined ? { template } : {}),
    ...(to !== undefined ? { to } : {}),
    data: { ...kept, body: SENT_EMAIL_MARKER },
  };
}

/** The receipts of paid gifts (jobs/gift-receipts.ts), and every other job. Their type is named so that no payment can ever be among them, and the empty key because a job may have none. */
const RECEIPTS: Prisma.OutboxWhereInput = { type: 'EMAIL_SEND', dedupeKey: { startsWith: RECEIPT_KEY_PREFIX } };
const OTHER_JOBS: Prisma.OutboxWhereInput = { OR: [{ dedupeKey: null }, { NOT: RECEIPTS }] };

// A USDC quote that cannot meet the promised minimum is retried this much later.
const USDC_RETRY_MS = 5_000;
// A payout not yet signed waits this long while Horizon cannot answer (no attempt is used).
const HORIZON_RETRY_MS = 5_000;
/** The longest that the Stellar library may wait for the receiver's account before it sends a payment. */
const HORIZON_READ_TIMEOUT_MS = 10_000;
// Resend refused a mail only because mails come faster than the account may send, a limit per second. For this long
// after the mail was queued such a refusal uses no attempt.
const TOO_FAST = 'rate_limit_exceeded';
const TOO_FAST_FOR_MS = 60 * 60_000;
// Keep one bound across restarts, including when the evidence changes from expiry to a sequence conflict.
const MAX_DEAD_REBUILDS = 3;
const retryDelay = (attempts: number) => Math.min(Math.pow(2, attempts) * 1000, 60_000);

/** A contested payment must keep or retire its bytes in the same write that charges the attempt. */
function payoutBackoff(job: Outbox, lastError: string, earliest?: Date) {
  const attempts = job.attempts + 1;
  return {
    attempts, lastError, lockedBy: null, lockedAt: null,
    ...(attempts >= MAX_ATTEMPTS
      ? { failedAt: new Date() }
      : { runAfter: new Date(Math.max(earliest?.getTime() ?? 0, Date.now() + retryDelay(attempts))) }),
  };
}

// HTTP readiness server instance (for Playwright/health checks)
let readinessServer: Server | null = null;

const EMAIL_FROM = process.env.EMAIL_FROM || 'NovaGift <noreply@novagift.dev>';
let mailClient: { apiKey: string; client: Resend } | null = null;

/**
 * The Resend client for the configured key. Throws when no key is configured so
 * the job is retried and finally marked failed instead of silently "processed".
 */
function getMailClient(): Resend {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey || apiKey === 're_dummy_key_for_testing') {
    throw new Error('Email provider is not configured');
  }
  if (mailClient?.apiKey !== apiKey) mailClient = { apiKey, client: new Resend(apiKey) };
  return mailClient.client;
}

/** Resend did not take the mail, only because it came too fast: it waits and uses none of its attempts. */
class MailWaitError extends Error {
  constructor(readonly retryAfterMs: number) {
    super('mail_provider_busy');
    this.name = 'MailWaitError';
  }
}

/**
 * What a refusal by Resend means for the job. A mail that came too fast waits one to two seconds at first, then at least
 * half and at most all of the time since it was queued, never more than a minute: jobs are taken in the order they fall
 * due, and a long list that is always due would delay the payouts behind it.
 */
function mailError(error: { name?: string; message: string }, queuedAt: Date): Error {
  const age = Date.now() - queuedAt.getTime();
  if (error.name === TOO_FAST && age < TOO_FAST_FOR_MS) {
    return new MailWaitError(Math.min(Math.max(age / 2, 1_000), 30_000) * (1 + Math.random()));
  }
  return new Error(`Email send failed: ${error.message}`);
}

// Stellar/Soroban configuration
const SOROBAN_RPC_URL = process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org';
const HORIZON_URL = process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org';
const NETWORK_PASSPHRASE = process.env.NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015';
const ESCROW_CONTRACT_ID = env.ESCROW_CONTRACT_ID;
const FUNDING_SECRET_KEY = env.FUNDING_SECRET_KEY;
const DISTRIBUTION_SECRET = process.env.DISTRIBUTION_SECRET || '';

// Initialize Soroban server when needed
let sorobanServerInstance: SorobanServer | null = null;

function getSorobanServer(): SorobanServer {
  if (!sorobanServerInstance) {
    sorobanServerInstance = new SorobanServer(SOROBAN_RPC_URL);
  }
  return sorobanServerInstance;
}

// Initialize Horizon server for payment operations
let horizonServerInstance: Horizon.Server | null = null;

function getHorizonServer(): Horizon.Server {
  if (!horizonServerInstance) {
    horizonServerInstance = new Horizon.Server(HORIZON_URL);
    // Before it sends, the library reads the receiver's account by itself, and would wait for that answer for ever: no other
    // payment could follow. The sending keeps the 60 seconds that the library sets for it.
    horizonServerInstance.httpClient.defaults.timeout = HORIZON_READ_TIMEOUT_MS;
  }
  return horizonServerInstance;
}

interface SignedPayout {
  xdr: string;
  hash: string;
  /** Upper time bound (unix seconds) of the signed bytes. */
  maxTime: number;
}

/** A signed payout, with its hash and time bound derived from the bytes themselves. */
function signedPayout(xdr: string): SignedPayout {
  const tx = new Transaction(xdr, NETWORK_PASSPHRASE);
  return { xdr, hash: tx.hash().toString('hex'), maxTime: Number(tx.timeBounds?.maxTime ?? 0) };
}

/**
 * Outbox pattern worker for durable, idempotent side-effect handling
 * Processes jobs from the Outbox table with retry logic
 */
export class OutboxWorker {
  /** Unique per instance, so two workers in one process never share job locks. */
  readonly id = `${hostname()}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  lastTickAt: Date | null = null;
  private isRunning = false;
  private isTicking = false;
  private isTakingReceipts = false;
  private intervalId: NodeJS.Timeout | null = null;

  /**
   * Start the outbox worker
   */
  async start(): Promise<void> {
    if (this.isRunning) {
      console.log('[Outbox] Worker already running');
      return;
    }

    console.log(`[Outbox] Starting worker (${this.id})`);
    this.isRunning = true;

    // Initial tick
    await this.tick();

    // Schedule periodic ticks
    this.intervalId = setInterval(async () => {
      if (this.isRunning) {
        await this.tick();
      }
    }, POLL_INTERVAL);
  }

  /**
   * Stop the outbox worker
   */
  stop(): void {
    console.log('[Outbox] Stopping worker');
    this.isRunning = false;

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  /**
   * Process a single batch of jobs
   */
  async tick(): Promise<void> {
    // A slow tick (Horizon can take seconds per payout) must not overlap the next one.
    if (this.isTicking) return;
    this.isTicking = true;
    try {
      await this.releaseStaleLocks();
      const jobs = await this.lockJobs(OTHER_JOBS, BATCH_SIZE);
      void this.startReceipts();
      if (jobs.length > 0) {
        console.log(`[Outbox] Processing ${jobs.length} jobs`);
        // Payouts share one source account and its sequence number, so they go
        // one at a time; other job types stay parallel.
        const payouts = jobs.filter((job) => job.type === 'QR_PAYOUT');
        const others = jobs.filter((job) => job.type !== 'QR_PAYOUT');
        await Promise.all([this.processInOrder(payouts), ...others.map((job) => this.processJob(job))]);
      }
      this.lastTickAt = new Date();
    } catch (error) {
      console.error('[Outbox] Tick failed:', error instanceof Error ? error.message : String(error));
    } finally {
      this.isTicking = false;
    }
  }

  /**
   * Receipts have a place of their own. One follows every paid gift, just when the next payments are due, so they are
   * never counted in the batch and are sent beside it. No tick waits for any of this, not for the look and not for the
   * mail server, and trouble stays in here. One look at a time: a second one would find the rows that the first has just
   * locked, by this worker's id, and send them again.
   */
  private async startReceipts(): Promise<void> {
    if (this.isTakingReceipts) return;
    this.isTakingReceipts = true;
    const leftForLater = (error: unknown) =>
      console.error('[Outbox] A receipt was left for later:', (error as { code?: string })?.code ?? 'unknown error');
    try {
      await this.releaseLocks(RECEIPTS);
      for (const job of await this.lockJobs(RECEIPTS, RECEIPTS_AT_ONCE)) void this.processJob(job).catch(leftForLater);
    } catch (error) {
      leftForLater(error);
    } finally {
      this.isTakingReceipts = false;
    }
  }

  private async processInOrder(jobs: Outbox[]): Promise<void> {
    for (const job of jobs) await this.processJob(job);
  }

  /**
   * Release locks that have been held too long
   */
  private async releaseStaleLocks(): Promise<void> {
    const staleTime = new Date(Date.now() - LOCK_TIMEOUT_MS);

    // Older workers committed the payment and receipt before marking the job finished.
    // Preserve failure evidence for investigation if the confirmation has no transaction hash.
    await prisma.outbox.updateMany({
      where: {
        type: 'QR_PAYOUT', confirmedAt: { not: null }, processedAt: null, txHash: { not: null, notIn: [''] },
        OR: [{ lockedAt: null }, { lockedAt: { lt: staleTime } }],
      },
      data: { processedAt: new Date(), lockedBy: null, lockedAt: null, failedAt: null, lastError: null },
    });

    // Receipts are released by their own look, so that no payment waits for that either.
    await this.releaseLocks(OTHER_JOBS);
  }

  private async releaseLocks(which: Prisma.OutboxWhereInput): Promise<void> {
    await prisma.outbox.updateMany({
      where: {
        ...which,
        lockedAt: { lt: new Date(Date.now() - LOCK_TIMEOUT_MS) },
        processedAt: null,
        confirmedAt: null,
        failedAt: null,
      },
      data: {
        lockedBy: null,
        lockedAt: null,
      },
    });
  }

  /**
   * Lock and fetch at most `take` of these jobs that are ready for processing
   */
  private async lockJobs(which: Prisma.OutboxWhereInput, take: number): Promise<Outbox[]> {
    const now = new Date();

    // A signed payout holds the distribution sequence. Once due, reconcile it
    // before taking a full batch of unsigned jobs that can only wait for it.
    // Use the same order after locking so that batch can then proceed in order.
    const orderBy: Prisma.OutboxOrderByWithRelationInput[] = [
      { submittedAt: { sort: 'asc', nulls: 'last' } },
      { runAfter: 'asc' },
      { createdAt: 'asc' },
    ];

    // Find unlocked jobs ready to run
    const jobsToLock = await prisma.outbox.findMany({
      where: {
        ...which,
        runAfter: { lte: now },
        lockedBy: null,
        processedAt: null,
        confirmedAt: null,
        failedAt: null,
        attempts: { lt: MAX_ATTEMPTS },
      },
      orderBy,
      take,
    });

    if (jobsToLock.length === 0) {
      return [];
    }

    // Lock the jobs
    const jobIds = jobsToLock.map((j) => j.id);
    await prisma.outbox.updateMany({
      where: {
        id: { in: jobIds },
        confirmedAt: null, processedAt: null, failedAt: null,
        lockedBy: null, // Double-check to prevent race conditions
      },
      data: {
        lockedBy: this.id,
        lockedAt: now,
      },
    });

    // Fetch only the rows we locked. Payouts run in this order, one at a time.
    return prisma.outbox.findMany({
      where: {
        id: { in: jobIds },
        lockedBy: this.id,
      },
      orderBy,
    });
  }

  /**
   * Process a single job
   */
  private async processJob(job: Outbox): Promise<void> {
    try {
      console.log(
        `[Outbox] Processing job ${job.id} (type: ${job.type}, attempt: ${job.attempts + 1})`
      );

      // Route to appropriate handler
      await this.handleJob(job);
      // QR confirmation finishes and releases the job in the same conditional transaction.
      if (job.type === 'QR_PAYOUT') return;

      // Mark as processed; a delivered email drops its body and link in the same update.
      await prisma.outbox.update({
        where: { id: job.id },
        data: {
          processedAt: new Date(),
          lockedBy: null,
          lockedAt: null,
          ...(job.type === 'EMAIL_SEND' ? { payload: redactDeliveredEmail(job.payload) } : {}),
        },
      });

      console.log(`[Outbox] Job ${job.id} completed successfully`);
    } catch (error) {
      // Only the message: payout errors from Horizon carry the signed envelope.
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof PayoutWaitError || error instanceof MailWaitError) console.log(`[Outbox] Job ${job.id} waiting: ${message}`);
      else console.error(`[Outbox] Job ${job.id} failed: ${message}`);
      await this.handleJobError(job, error);
    }
  }

  /**
   * Route job to appropriate handler based on type
   */
  private async handleJob(job: Outbox): Promise<void> {
    const payload = job.payload as any;

    switch (job.type) {
      case 'EMAIL_SEND':
        await this.handleEmailSend(payload, job.dedupeKey, job.createdAt);
        break;

      case 'PUSH_SEND':
      case 'NFT_MINT':
        // Nothing in Studio queues these; this build does not handle them.
        console.log(`[Outbox] ${job.type} is not supported in this build`);
        break;

      case 'ESCROW_FUND':
        await this.handleEscrowFund(payload);
        break;

      case 'QR_PAYOUT':
        await this.handleQrPayout(job);
        break;

      case 'ENVELOPE_RETURN':
        await this.handleEnvelopeReturn(payload);
        break;

      default:
        throw new Error(`Unknown job type: ${job.type}`);
    }
  }

  /**
   * Handle email send job
   */
  private async handleEmailSend(payload: any, dedupeKey: string | null, queuedAt: Date): Promise<void> {
    const { template, to, data } = payload;

    // The template and the job are enough to follow a mail; who it goes to is private and stays out of the log.
    console.log(`[Outbox] Sending ${template} email`);

    switch (template) {
      case 'invite': {
        // Extract enriched payload for invite emails
        const { recipientEmail, inviteToken, amountDisplay, assetCode, envelopeId, senderName } =
          data;

        // Log which fields are missing, never their values: the payload holds the invite token.
        const missing = Object.entries({ recipientEmail, inviteToken, amountDisplay, assetCode, envelopeId })
          .filter(([, value]) => !value)
          .map(([field]) => field);
        if (missing.length > 0) {
          console.warn('[Outbox] Missing required fields in invite email payload:', missing);
          throw new Error('Missing required fields in invite email payload');
        }

        // Call sendInviteEmail with the correctly structured parameters
        // sendInviteEmail handles the case when resend is not configured
        await sendInviteEmail({
          recipientEmail: recipientEmail || to, // Fallback to 'to' field if needed
          amount: amountDisplay,
          assetCode,
          envelopeId,
          inviteToken,
          senderName,
        });

        console.log('[Outbox] Invite email sent successfully');
        break;
      }

      case 'walletless_claim': {
        // Send simple HTML email for walletless claims
        const { data: emailData, error } = await getMailClient().emails.send({
          from: EMAIL_FROM,
          to,
          subject: data.subject || 'NovaGift Notification',
          html: data.html,
        });

        if (error) {
          throw mailError(error, queuedAt);
        }

        console.log(`[Outbox] Email sent successfully: ${emailData?.id}`);
        break;
      }

      case RECEIPT_TEMPLATE: {
        // At most 15 seconds, and under its own key, so a retry after an unanswered send is not a second mail at Resend.
        const { id } = await sendEmail({ to, subject: data.subject, html: data.html, text: data.text, idempotencyKey: dedupeKey ?? undefined });
        console.log(`[Outbox] Email sent successfully: ${id}`);
        break;
      }

      default: {
        // Generic email send
        const { data: genericData, error: genericError } = await getMailClient().emails.send({
          from: EMAIL_FROM,
          to,
          subject: data.subject || 'NovaGift Notification',
          html: data.html || '<p>You have a notification from NovaGift</p>',
          text: data.text,
        });

        if (genericError) {
          throw mailError(genericError, queuedAt);
        }

        console.log(`[Outbox] Email sent successfully: ${genericData?.id}`);
      }
    }
  }

  /**
   * Handle escrow fund job - creates an escrow on the blockchain
   */
  private async handleEscrowFund(payload: {
    senderWalletId: string;
    recipientHash: string;
    amountAtomic: string;
    assetCode: string;
    expiryTs: number;
    envelopeId: string;
  }): Promise<void> {
    const { senderWalletId, recipientHash, amountAtomic, assetCode, expiryTs, envelopeId } =
      payload;

    console.log(`[Outbox] Creating escrow for envelope ${envelopeId}`);

    try {
      // Check if escrow contract is configured
      if (!ESCROW_CONTRACT_ID) {
        throw new Error('ESCROW_CONTRACT_ID not configured');
      }

      if (!FUNDING_SECRET_KEY) {
        throw new Error('Funding account not configured (FUNDING_SECRET_KEY)');
      }

      // Get the sender wallet to get the sender address
      const wallet = await prisma.wallet.findUnique({
        where: { id: senderWalletId },
      });

      if (!wallet) {
        throw new Error(`Wallet not found: ${senderWalletId}`);
      }

      // Parse the funding keypair
      const fundingKeypair = Keypair.fromSecret(FUNDING_SECRET_KEY);
      const fundingAccount = await getSorobanServer().getAccount(fundingKeypair.publicKey());

      // Generate a unique escrow ID from the envelope ID
      const escrowId = crypto.createHash('sha256').update(envelopeId).digest();

      // Determine the asset contract address based on assetCode
      // For MVP, we'll use a mapping. In production, this should come from configuration
      // Gifts are created in XLM only (routes/gift.ts), so XLM's asset contract is the only one needed.
      const assetContracts: Record<string, string> = {
        XLM: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC', // Native XLM wrapper
      };

      const assetContract = assetContracts[assetCode];
      if (!assetContract) {
        throw new Error(`Unsupported asset: ${assetCode}`);
      }

      // Build the transaction to create escrow
      const tx = new TransactionBuilder(fundingAccount, {
        fee: BASE_FEE,
        networkPassphrase: NETWORK_PASSPHRASE,
      })
        .addOperation(
          Operation.invokeContractFunction({
            contract: ESCROW_CONTRACT_ID,
            function: 'create_escrow',
            args: [
              nativeToScVal(escrowId, { type: 'bytes' }), // escrow_id
              Address.fromString(wallet.publicKey).toScVal(), // sender
              nativeToScVal(Buffer.from(recipientHash, 'hex'), { type: 'bytes' }), // recipient_hash
              Address.fromString(assetContract).toScVal(), // token
              nativeToScVal(BigInt(amountAtomic), { type: 'i128' }), // amount
              nativeToScVal(Math.floor(expiryTs / 1000), { type: 'u32' }), // expiry_ledger (approximate)
            ],
          })
        )
        .setTimeout(180)
        .build();

      // Prepare and submit transaction
      const preparedTx = await getSorobanServer().prepareTransaction(tx);
      preparedTx.sign(fundingKeypair);

      const submitResult = await getSorobanServer().sendTransaction(preparedTx);

      // Wait for confirmation
      let getTransactionResponse = await getSorobanServer().getTransaction(submitResult.hash);
      let retries = 0;
      const maxRetries = 20;

      while (getTransactionResponse.status === 'NOT_FOUND' && retries < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        getTransactionResponse = await getSorobanServer().getTransaction(submitResult.hash);
        retries++;
      }

      if (getTransactionResponse.status === 'SUCCESS') {
        // Update envelope status to FUNDED
        await prisma.envelope.update({
          where: { id: envelopeId },
          data: {
            status: 'FUNDED',
            contractId: ESCROW_CONTRACT_ID,
            fundedAt: new Date(),
          },
        });

        console.log(
          `[Outbox] Escrow created successfully for envelope ${envelopeId}, tx: ${submitResult.hash}`
        );
      } else {
        throw new Error(`Transaction failed with status: ${getTransactionResponse.status}`);
      }
    } catch (error) {
      console.error(`[Outbox] Failed to create escrow for envelope ${envelopeId}:`, failureSummary(error));

      // Update envelope status to CANCELED with reason
      await prisma.envelope.update({
        where: { id: envelopeId },
        data: {
          status: 'CANCELED',
          cancelReason: `Escrow creation failed: ${error instanceof Error ? error.message : String(error)}`,
          canceledAt: new Date(),
        },
      });

      // Re-throw to trigger retry logic
      throw error;
    }
  }

  /**
   * Handle envelope return job - returns funds to sender
   */
  private async handleEnvelopeReturn(payload: {
    envelopeId: string;
    senderWalletId: string;
    unsignedXDR: string;
    amount: string;
    assetCode: string;
    reason: string;
  }): Promise<void> {
    const { envelopeId, senderWalletId, unsignedXDR, amount, assetCode, reason } = payload;

    console.log(`[Outbox] Processing envelope return for ${envelopeId}`);

    try {
      // Get the sender's keypair for signing
      // In production, this would retrieve the actual wallet keypair
      // For now, we'll use the funding keypair as a fallback
      if (!FUNDING_SECRET_KEY) {
        throw new Error('Funding account not configured for returns');
      }

      const fundingKeypair = Keypair.fromSecret(FUNDING_SECRET_KEY);

      // Parse and sign the transaction
      const transaction = new Transaction(unsignedXDR, NETWORK_PASSPHRASE);
      transaction.sign(fundingKeypair);

      // Submit to the network
      const submitResult = await getSorobanServer().sendTransaction(transaction);

      // Wait for confirmation
      let getTransactionResponse = await getSorobanServer().getTransaction(submitResult.hash);
      let retries = 0;
      const maxRetries = 20;

      while (getTransactionResponse.status === 'NOT_FOUND' && retries < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        getTransactionResponse = await getSorobanServer().getTransaction(submitResult.hash);
        retries++;
      }

      if (getTransactionResponse.status === 'SUCCESS') {
        // Update envelope with successful return
        const currentEnvelope = await prisma.envelope.findUnique({ where: { id: envelopeId } });
        await prisma.envelope.update({
          where: { id: envelopeId },
          data: {
            canceledTxId: submitResult.hash,
            metadata: {
              ...((currentEnvelope?.metadata as any) || {}),
              returnCompleted: new Date().toISOString(),
              returnTxId: submitResult.hash,
            },
          },
        });

        // Create success notification
        await prisma.notification.create({
          data: {
            type: 'SYSTEM',
            title: 'Funds Returned Successfully',
            message: `${amount} ${assetCode} has been returned to your wallet`,
            walletAddress: senderWalletId,
            envelopeId,
            amountUsd: new PrismaDecimal(amount),
            asset: assetCode,
            metadata: {
              action: 'return_completed',
              txId: submitResult.hash,
              reason,
            },
          },
        });

        console.log(
          `[Outbox] Envelope return successful for ${envelopeId}, tx: ${submitResult.hash}`
        );
      } else {
        throw new Error(`Return transaction failed with status: ${getTransactionResponse.status}`);
      }
    } catch (error) {
      console.error(`[Outbox] Failed to return funds for envelope ${envelopeId}:`, failureSummary(error));

      // Update envelope with failure reason
      const failedEnvelope = await prisma.envelope.findUnique({ where: { id: envelopeId } });
      await prisma.envelope.update({
        where: { id: envelopeId },
        data: {
          cancelReason: `Return failed: ${error instanceof Error ? error.message : String(error)}`,
          metadata: {
            ...((failedEnvelope?.metadata as any) || {}),
            returnFailed: new Date().toISOString(),
            returnError: error instanceof Error ? error.message : String(error),
          },
        },
      });

      // Create failure notification
      await prisma.notification.create({
        data: {
          type: 'SYSTEM',
          title: 'Fund Return Failed',
          message: `Failed to return funds for envelope. Please contact support.`,
          walletAddress: senderWalletId,
          envelopeId,
          metadata: {
            action: 'return_failed',
            error: error instanceof Error ? error.message : String(error),
            reason,
          },
        },
      });

      // Re-throw to trigger retry logic
      throw error;
    }
  }

  /**
   * Pays one QR or Save My Spot claim from the shared distribution account.
   *
   * The signed transaction is stored before it is sent, and any stored
   * transaction is reconciled by hash (see lib/payout-reconcile.ts) before it is
   * resent and after every send error. A payout is therefore sent as the same
   * bytes until it lands, and rebuilt only once Horizon proves the old bytes can
   * never land, so a timeout can never turn into a second payment. A new payout
   * is not signed while another one's bytes may still land: both would get the
   * account's next sequence number. A USDC payout whose path payment fails on its
   * minimum or liquidity is re-quoted, and is paid in XLM instead when that keeps
   * failing or USDC cannot reach the wallet; either way only after the ledger
   * has settled the USDC bytes.
   */
  private async handleQrPayout(job: Outbox): Promise<void> {
    if (job.confirmedAt) return;

    const { firstFailure, ...terms } = job.payload as PayoutPayload;
    let payload: PayoutPayload = terms;
    if (payload.assetCode !== 'XLM') {
      throw new Error(`Unsupported asset: ${payload.assetCode}. Only XLM is supported.`);
    }
    if (!DISTRIBUTION_SECRET) throw new Error('DISTRIBUTION_SECRET not configured');

    let signed: SignedPayout | null = job.txXdr ? signedPayout(job.txXdr) : null;
    if ((signed?.hash ?? null) !== job.txHash) throw unknownOutcomeError('payout_identity_unresolved', signed?.maxTime ?? 0);
    let sendError: unknown = null;

    for (;;) {
      if (signed) {
        const result = await this.reconcileStored(signed, firstFailure?.txHash === signed.hash ? firstFailure : undefined);
        if (result.outcome === 'checking') {
          const wait = failureWait(payload, result);
          await prisma.outbox.updateMany({
            where: { id: job.id, txHash: result.txHash, lockedBy: this.id, lockedAt: job.lockedAt, confirmedAt: null },
            data: {
              ...wait, lockedBy: null, lockedAt: null,
              ...(result.countAttempt && payoutBackoff(job, 'payout_sequence_unresolved', wait.runAfter)),
            },
          });
          return;
        }
        const { outcome, txHash, failureCode } = result;
        if (outcome === 'confirmed') {
          await this.confirmDelivered(job, payload, signed, txHash, result.resultXdr);
          return;
        }
        if (outcome === 'failed') {
          const next = wantsUsdc(payload) ? usdcAfterFailure(payload, failureCode) : null;
          // Retire the reading with its bytes and any change in USDC terms in one write.
          payload = withEarlier(next ?? payload, { txHash, txXdr: signed.xdr, why: 'failed' });
          await clearSignedPayout(prisma, job.id, txHash, this.id, payload);
          if (!next) throw new Error('payout_failed_on_ledger');
          signed = null;
          sendError = null;
        } else if (outcome === 'dead') {
          const expired = signed.maxTime > 0 && Math.floor(Date.now() / 1000) > signed.maxTime;
          const next = await this.retireDeadPayout(job, withEarlier(payload, { txHash, txXdr: signed.xdr, why: 'dead' }), txHash, expired, sendError);
          if (!next) return;
          payload = next;
          signed = null;
          sendError = null;
        } else if (sendError) {
          // Pending after a failed send: the network may still apply it, so wait
          // and resend the identical bytes later.
          throw unknownOutcomeError(describeSubmitError(sendError), signed.maxTime);
        }
      }

      if (!signed) {
        if (await payoutInFlight(prisma, job.id)) throw new PayoutWaitError('payout_waiting_for_sequence', 0);
        const made = await this.earlierPayment(payload);
        if (made) {
          // It arrived after all. Its bytes come back, and the two looks at them decide as for any other payment.
          await storeSignedPayout(prisma, job.id, made.txXdr, made.txHash, payload, this.id);
          signed = signedPayout(made.txXdr);
          continue;
        }
        if ((payload.earlier?.length ?? 0) >= (payload.mostPayments ?? MAX_PAYMENTS)) {
          // Enough payments for one gift, whatever the service says about them: a person looks at the ledger now.
          await this.recordError(job, { failedAt: new Date(), lockedBy: null, lockedAt: null, lastError: 'payout_payment_limit' });
          return;
        }
        ({ signed, payload } = await this.signPayout(job.id, payload));
      }
      const tx = new Transaction(signed.xdr, NETWORK_PASSPHRASE);
      let response;
      try {
        response = await getHorizonServer().submitTransaction(tx);
      } catch (error) {
        sendError = error;
        continue; // reconcile before deciding anything
      }
      let answer;
      try {
        answer = payoutRecord(response, tx, NETWORK_PASSPHRASE);
        if (!answer.successful) throw new HorizonUnavailableError();
      } catch {
        throw unknownOutcomeError('payout_submission_unresolved', signed.maxTime);
      }
      await this.confirmDelivered(job, payload, signed, signed.hash, answer.result_xdr);
      console.log(`[Outbox] QR payout confirmed: ${payload.amount} XLM, tx ${signed.hash}`);
      return;
    }
  }

  // Each second look can run in a fresh worker. Clear the hash with its count
  // or its backoff, even if we stop before signing the next payment.
  private async retireDeadPayout(
    job: Outbox,
    payload: PayoutPayload,
    txHash: string,
    expired: boolean,
    sendError: unknown
  ): Promise<PayoutPayload | null> {
    const { deadRebuilds = 0, ...terms } = payload;
    const next = deadRebuilds < MAX_DEAD_REBUILDS ? { ...terms, deadRebuilds: deadRebuilds + 1 } : null;
    const cause = sendError ? describeSubmitError(sendError) : job.lastError;
    const cleared = await prisma.outbox.updateMany({
      where: { id: job.id, txHash, lockedBy: this.id, lockedAt: job.lockedAt, confirmedAt: null },
      data: {
        ...retiredPayout(next ?? terms),
        ...(next ? {} : expired ? {
          failedAt: new Date(), lockedBy: null, lockedAt: null,
          lastError: `payout_rebuild_limit: ${cause || 'transaction_not_included'}`.slice(0, 500),
        } : payoutBackoff(job, 'payout_rebuild_limit')),
      },
    });
    if (cleared.count !== 1) throw new Error('payout_xdr_conflict');
    return next;
  }

  /** Asks for every payment this gift had before; while one cannot be read, nothing is signed and the job waits. */
  private async earlierPayment(payload: PayoutPayload) {
    try {
      return await earlierPaymentMade(payload, NETWORK_PASSPHRASE);
    } catch (error) {
      if (error instanceof HorizonUnavailableError) throw new PayoutWaitError('horizon_unavailable', HORIZON_RETRY_MS);
      throw error;
    }
  }

  /** Confirms a landed payout with what the ledger says it delivered; waits while that cannot be read yet. */
  private async confirmDelivered(job: Outbox, payload: PayoutPayload, signed: SignedPayout, txHash: string, readResult?: string) {
    let delivery;
    try {
      delivery = await deliveryOf(signed.xdr, txHash, NETWORK_PASSPHRASE, readResult);
    } catch (error) {
      if (error instanceof HorizonUnavailableError) throw unknownOutcomeError('delivery_unread', signed.maxTime);
      throw error;
    }
    await confirmPayout(prisma, { ...job, payload }, txHash, delivery, this.id);
  }

  /** Stores the payout's changed terms (a counted USDC try, or a fallback to XLM) before acting on them. */
  /**
   * Stores the payout's changed terms, only while no signed bytes are stored: a
   * second worker that already signed (and whose bytes may land) is never
   * contradicted by this one's plan.
   */
  private async savePayload(jobId: string, payload: PayoutPayload): Promise<PayoutPayload> {
    const saved = await prisma.outbox.updateMany({
      where: { id: jobId, txXdr: null, lockedBy: this.id, confirmedAt: null },
      data: { payload: payload as unknown as Prisma.InputJsonValue },
    });
    if (saved.count !== 1) throw new Error('payout_xdr_conflict');
    return payload;
  }

  /** Reconciles stored bytes; while Horizon cannot answer, the bytes are kept and the job waits. */
  private async reconcileStored(signed: SignedPayout, first?: PayoutFailureReading) {
    try {
      return await reconcilePayoutForRetry(signed.xdr, NETWORK_PASSPHRASE, first);
    } catch (error) {
      if (error instanceof HorizonUnavailableError) throw unknownOutcomeError(error.message, signed.maxTime);
      throw error;
    }
  }

  /**
   * Builds and signs a payout at the account's current sequence and stores it
   * before any send: a USDC path payment when the plan allows, else XLM (a
   * payment, or createAccount for a missing account). Returns the payload too,
   * since planning may count a USDC try or record a fallback.
   */
  private async signPayout(
    jobId: string,
    requested: PayoutPayload
  ): Promise<{ signed: SignedPayout; payload: PayoutPayload }> {
    const distribution = Keypair.fromSecret(DISTRIBUTION_SECRET);
    // Paying the source account itself moves nothing but would record the gift as delivered: never sign that.
    if (requested.recipient === distribution.publicKey()) throw new Error('payout_destination_is_source');
    let payload = requested;

    // The reads before signing. Nothing is signed yet, so while Horizon cannot answer (a network error,
    // a timeout, HTTP 5xx or 429: HorizonUnavailableError) the payout waits without using an attempt.
    let source: { sequence: string } | null;
    let fee: string;
    let destination: DestinationAccount | null;
    try {
      [source, fee] = await Promise.all([horizonGet<{ sequence: string }>(`/accounts/${distribution.publicKey()}`), payoutFee()]);
      // A refund goes to the host's existing wallet (checked when it was requested), so it is always a payment.
      destination =
        payload.sponsorType === 'REFUND'
          ? ({ balances: [] } as DestinationAccount)
          : await horizonGet<DestinationAccount>(`/accounts/${payload.recipient}`);
    } catch (error) {
      if (error instanceof HorizonUnavailableError) throw new PayoutWaitError('horizon_unavailable', HORIZON_RETRY_MS);
      throw error;
    }
    if (!source) throw new Error('distribution_account_missing');

    let operation;
    if (wantsUsdc(payload)) {
      const plan = await planUsdcPayout(payload, destination);
      if (plan.kind === 'wait') {
        await this.savePayload(jobId, plan.payload);
        throw new PayoutWaitError(plan.message, USDC_RETRY_MS);
      }
      if (plan.kind === 'pay') operation = plan.operation;
      else payload = plan.payload; // saved below with the signed bytes, in one compare-and-set
    }
    operation ??= destination
      ? Operation.payment({ destination: payload.recipient, asset: Asset.native(), amount: payload.amount })
      : Operation.createAccount({ destination: payload.recipient, startingBalance: payload.amount });
    const tx = new TransactionBuilder(new Account(distribution.publicKey(), source.sequence), { fee, networkPassphrase: NETWORK_PASSPHRASE })
      .addOperation(operation)
      .setTimeout(PAYOUT_TIMEOUT_SECONDS)
      .build();
    tx.sign(distribution);

    const signed = signedPayout(tx.toXDR());
    await storeSignedPayout(prisma, jobId, signed.xdr, signed.hash, payload === requested ? undefined : payload, this.id);
    return { signed, payload };
  }

  private async recordError(job: Outbox, data: Prisma.OutboxUpdateManyMutationInput) {
    if (job.type === 'QR_PAYOUT') {
      // Worker IDs are unique and ticks never overlap on one worker.
      await prisma.outbox.updateMany({
        where: { id: job.id, lockedBy: this.id, lockedAt: job.lockedAt, confirmedAt: null },
        data,
      });
    } else {
      await prisma.outbox.update({ where: { id: job.id }, data });
    }
  }

  /**
   * Handle job processing error
   * IMPROVEMENT 4 & 5: Set lastError field for monitoring
   */
  private async handleJobError(job: Outbox, error: unknown): Promise<void> {
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (error instanceof MailWaitError) {
      // Only while this worker still holds the mail: one whose lock ran out may be on its way from another worker.
      await prisma.outbox.updateMany({
        where: { id: job.id, lockedBy: this.id, lockedAt: job.lockedAt, processedAt: null },
        data: { lockedBy: null, lockedAt: null, lastError: errorMessage, runAfter: new Date(Date.now() + error.retryAfterMs) },
      });
      return;
    }
    if (error instanceof PayoutWaitError) {
      // Not the job's fault, so no attempt is used. A zero delay keeps its runAfter,
      // and with it its place in the queue.
      await this.recordError(job, {
        lockedBy: null,
        lockedAt: null,
        lastError: errorMessage.substring(0, 500),
        ...(error.retryAfterMs > 0 ? { runAfter: new Date(Date.now() + error.retryAfterMs) } : {}),
      });
      return;
    }

    const attempts = job.attempts + 1;

    if (attempts >= MAX_ATTEMPTS) {
      // Mark as permanently failed
      await this.recordError(job, {
        failedAt: new Date(),
        attempts,
        lockedBy: null,
        lockedAt: null,
        lastError: errorMessage.substring(0, 500), // Truncate to 500 chars
      });
      console.error(`[Outbox] Job ${job.id} permanently failed after ${attempts} attempts`);
    } else {
      // Retry with exponential backoff
      const backoffMs = retryDelay(attempts);
      const runAfter = new Date(Date.now() + backoffMs);

      await this.recordError(job, {
        attempts,
        runAfter,
        lockedBy: null,
        lockedAt: null,
        lastError: errorMessage.substring(0, 500), // Truncate to 500 chars
      });
      console.log(
        `[Outbox] Job ${job.id} will retry in ${backoffMs}ms (attempt ${attempts}/${MAX_ATTEMPTS})`
      );
    }
  }
}

// Singleton instance
let workerInstance: OutboxWorker | null = null;

/**
 * Get or create the singleton worker instance
 */
export function getWorker(): OutboxWorker {
  if (!workerInstance) {
    workerInstance = new OutboxWorker();
  }
  return workerInstance;
}

/**
 * Start the outbox worker
 */
export async function startWorker(): Promise<void> {
  const worker = getWorker();
  await worker.start();
}

/**
 * Stop the outbox worker
 */
export function stopWorker(): void {
  const worker = getWorker();
  worker.stop();
}

/** Health endpoint for the rig and Playwright: GET /health answers { ok, role, startedAt, lastTickAt, workerId }. */
function startReadinessServer(worker: OutboxWorker): Server {
  const startedAt = new Date().toISOString();
  const server = createServer((req, res) => {
    const found = req.method === 'GET' && req.url === '/health';
    res.writeHead(found ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify(
        found
          ? {
              ok: true,
              role: 'outbox-worker',
              startedAt,
              lastTickAt: worker.lastTickAt?.toISOString() ?? null,
              workerId: worker.id,
            }
          : { error: 'not_found' }
      )
    );
  });
  // RIG_LOOPBACK_ONLY=1 in a private local simulation forces loopback. Otherwise LISTEN_HOST decides (every interface when unset).
  const host = process.env.RIG_MODE === 'sim' && process.env.RIG_LOOPBACK_ONLY === '1' ? '127.0.0.1' : env.LISTEN_HOST;
  server.listen({ port: OUTBOX_WORKER_PORT, host }, () => {
    console.log(`[Outbox] Health endpoint on http://localhost:${OUTBOX_WORKER_PORT}/health`);
  });
  return server;
}

// Graceful shutdown helper
const gracefulShutdown = (signal: string) => {
  console.log(`[Outbox] Received ${signal}, shutting down gracefully`);
  stopWorker();
  if (readinessServer) {
    readinessServer.close(() => {
      console.log('[Outbox] Readiness server closed');
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
};

// Compare file URLs, which is correct on Linux, macOS and Windows alike.
const isDirectRun = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

// When run directly, start the worker and its health endpoint. Importing this
// module (tests, the API) must not start anything or take over signals.
if (isDirectRun) {
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

  startWorker()
    .then(() => {
      console.log('[Outbox] Worker started successfully');
    })
    .catch((error) => {
      console.error('[Outbox] Failed to start worker:', error instanceof Error ? error.message : String(error));
      process.exit(1);
    });

  readinessServer = startReadinessServer(getWorker());
}
