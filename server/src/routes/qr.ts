import { newPresentationSchema, readPresentation } from '../shared/presentation.js';
import { Router, Request, Response } from 'express';
import type { ClaimPass, EventDeposit, Prisma, Project, QrEvent, Recipient } from '@prisma/client';
import { z } from 'zod';
import crypto from 'crypto';
import { StrKey } from '@stellar/stellar-sdk';
import { prisma } from '../db/client.js';
import { withTx } from '../db/tx.js';
import { shortCode, toAtomic, fromAtomic } from '../lib/ids.js';
import {
  canClaimQrCode,
  canIssueSaveMySpot,
  canRedeemClaimPass,
  collectableFrom,
  collectionWindow,
  computeRedemptionEndsAt,
  effectiveRedemptionEndsAt,
  getEventWindowStatus,
} from '../lib/windows.js';
import { zonedLocalToUtc, isValidTimeZone } from '../lib/timezone.js';
import { sendEmail } from '../lib/email.js';
import { env } from '../config/env.js';
import { verifiedNamesEnabled } from '../lib/verified-names-enabled.js';
import { rateLimit } from 'express-rate-limit';
import { privateResponse } from '../middlewares/privateResponse.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { rateLimiters } from '../lib/rate-limiter.js';
import { claimLimits } from './claimLimits.js';
import { giftAskedFor, linkFoundNothing, readTicket } from '../middlewares/venue.js';
import { roomFor } from '../middlewares/room.js';
import { issueTicketProof, matchesTicket, type TicketScope } from '../middlewares/ticketProof.js';
import { now } from '../lib/clock.js';
import { publicTitle, renderInviteEmail, renderSpotSavedEmail } from '../lib/studio-emails.js';
import {
  HorizonUnavailableError,
  RefundAmountChanged,
  decimalToStroops,
  distributionAddress,
  ensureDepositMemo,
  generateDepositMemo,
  giftIsFree,
  holdCapacity,
  horizonGet,
  lockEventForSpend,
  loadFunding,
  networkPassphrase,
  recordDeposit,
  reserveRefund,
  serializeDeposit,
  verifyDeposit,
  type DepositError,
  type HorizonTransactionRecord,
  newWalletMinAtomic,
  MIN_GIFT_ATOMIC,
  payoutNetwork,
  scanDeposits,
} from '../lib/funding.js';
import { serializePayout, type Payout, type PayoutPayload } from '../lib/payout-reconcile.js';
import { endPass, expirePasses } from '../lib/pass-expiry.js';
import { isPersonalGift } from '../lib/personal-gift.js';
import { boundGiftsEnabled, isBoundGift } from '../lib/bound-gift.js';
import { giftWords } from '../lib/gift-design.js';
import { eventReplyKey } from '../lib/event-reply-key.js';
import { TtlCache } from '../lib/ttl-cache.js';
import { AURA_POINTS_PER_GIFT, lockedSkin, skinLockedBody } from '../lib/aura.js';
import {
  USDC_CODE,
  isTrustReason,
  readAccountCached,
  usdcIssuer,
  usdcOffer,
  usdcPayoutsEnabled,
  type DestinationAccount,
  type ReceiveAsset,
  type UsdcOffer,
} from '../lib/payout-assets.js';
import { INTERNAL_ERROR, validationFailed, failureSummary } from '../lib/api-errors.js';
import { CONTACT_NOT_OWN, contactsOf } from '../lib/own-contacts.js';
import { clearReservationsForDelete, settleProjectReservations } from '../lib/deposit-attempt.js';
import { ownerFunding } from '../lib/studio-conversion.js';

// A destination check sits in the claim path, so it waits less than a deposit lookup.
const DESTINATION_TIMEOUT_MS = 5_000;
// SEP-29: config.memo_required set to "1" (base64 "MQ==") means payments need a memo.
const MEMO_REQUIRED_KEY = 'config.memo_required';
const MEMO_REQUIRED_VALUE = 'MQ==';

/**
 * Serialize QrEvent to prevent BigInt JSON serialization errors (every stroop
 * column, including the funding ledger, goes out as a decimal string)
 */
function serializeQrEvent(e: any) {
  if (!e) return e;
  return Object.fromEntries(
    Object.entries(e).map(([key, value]) => [key, typeof value === 'bigint' ? value.toString() : value])
  );
}

/**
 * Serialize Project with nested QrEvent
 */
function serializeProject(p: any) {
  if (!p) return p;
  return { ...p, qrEvent: serializeQrEvent(p.qrEvent) };
}

type DestinationProblem = 'destination_requires_memo' | 'wallet_not_activated';

const DESTINATION_MESSAGES: Record<DestinationProblem, string> = {
  destination_requires_memo:
    'This wallet only accepts payments with a memo (usually an exchange account). Use a personal Stellar wallet.',
  wallet_not_activated: 'This wallet does not exist on Stellar yet and this gift is too small to open it.', // see destinationRefusal()
};

/**
 * The refusal for a gift too small to open a brand-new wallet: it names the
 * minimum and says what the guest can do.
 */
function destinationRefusal(problem: DestinationProblem, amount: string) {
  if (problem !== 'wallet_not_activated') return { error: problem, message: DESTINATION_MESSAGES[problem] };
  const minimum = fromAtomic(newWalletMinAtomic());
  return {
    error: problem,
    message:
      `This wallet does not exist on Stellar yet, and a new wallet needs at least ${minimum} XLM to open. ` +
      `This gift is ${amount} XLM, so it cannot open it. Use a wallet that has already received XLM, ` +
      `or ask the sender for a gift of at least ${minimum} XLM.`,
    newWalletMinAtomic: newWalletMinAtomic().toString(),
  };
}

/**
 * The payout destination's account record, or null when it does not exist.
 * When Horizon cannot say, this throws HorizonUnavailableError (answered 503)
 * rather than guessing.
 */
async function readDestination(wallet: string): Promise<DestinationAccount | null> {
  return horizonGet<DestinationAccount>(`/accounts/${wallet}`, DESTINATION_TIMEOUT_MS);
}

/**
 * Refuses a destination that could never receive this payout. The ticket or pass
 * is used up when the claim is accepted, so a payout that can never land would
 * strand the gift.
 */
function destinationProblem(account: DestinationAccount | null, amount: string): DestinationProblem | null {
  if (account?.data?.[MEMO_REQUIRED_KEY] === MEMO_REQUIRED_VALUE) return 'destination_requires_memo';
  if (!account && toAtomic(amount) < newWalletMinAtomic()) return 'wallet_not_activated';
  return null;
}

type ReceiveTerms =
  | { ok: true; receiveAsset: ReceiveAsset; minReceiveAtomic: string | null; issuer: string | null }
  | {
      ok: false;
      status: number;
      body: { error: string; message: string; reason: string; estimateAtomic?: string; minReceiveAtomic?: string };
    };

/**
 * What the guest will receive. XLM always works. USDC needs a trustline the
 * ledger can credit and a quote now; the promised minimum is fixed here, at
 * claim time, and the worker never signs for less.
 *
 * shownMinAtomic is the minimum the claim page showed the guest, when the page
 * sends it. A quote that now promises less is another offer than the one the
 * guest confirmed: it is refused (409 usdc_quote_changed) before anything is
 * consumed, with the new figures, and never turned into XLM or a lower promise.
 * A quote that promises the same or more is accepted with the server's own minimum.
 */
async function receiveTerms(
  asset: ReceiveAsset,
  account: DestinationAccount | null,
  amountAtomic: bigint,
  shownMinAtomic?: string,
  shownIssuer?: string
): Promise<ReceiveTerms> {
  if (asset === 'XLM') return { ok: true, receiveAsset: 'XLM', minReceiveAtomic: null, issuer: null };
  // The page quoted one issuer's USDC and the guest confirmed that asset. If another issuer is pinned now (a
  // changed setting and a restart since the quote), it is a different asset whatever its code: refused like a
  // changed quote, before any quote is asked and before anything is consumed.
  const pinned = usdcPayoutsEnabled() ? usdcIssuer() : null;
  if (shownIssuer !== undefined && pinned !== null && shownIssuer !== pinned) {
    return {
      ok: false,
      status: 409,
      body: {
        error: 'usdc_quote_changed',
        message: 'The USDC on offer is not the one that was shown; this attempt claimed nothing',
        reason: 'issuer_changed',
      },
    };
  }
  const offer = await usdcOffer(account, amountAtomic);
  if (offer.available && shownMinAtomic !== undefined && BigInt(offer.minReceiveAtomic) < BigInt(shownMinAtomic)) {
    return {
      ok: false,
      status: 409,
      body: {
        error: 'usdc_quote_changed',
        message: 'The USDC quote changed and now promises less than was shown; this attempt claimed nothing',
        reason: 'quote_changed',
        estimateAtomic: offer.estimateAtomic,
        minReceiveAtomic: offer.minReceiveAtomic,
      },
    };
  }
  // The issuer the offer was quoted for goes into the payout with the minimum (PayoutPayload.requestedIssuer).
  if (offer.available) return { ok: true, receiveAsset: 'USDC', minReceiveAtomic: offer.minReceiveAtomic, issuer: usdcIssuer() };
  return isTrustReason(offer.reason)
    ? {
        ok: false,
        status: 400,
        body: { error: 'usdc_trustline_required', message: 'This wallet cannot receive USDC yet; XLM works now', reason: offer.reason },
      }
    : {
        ok: false,
        status: 503,
        body: { error: 'usdc_unavailable', message: 'USDC is not available right now; XLM works now', reason: offer.reason },
      };
}

const router = Router();

/**
 * Ownership check helper
 * - Allows if req.auth.role === 'admin'
 * - Allows if project.ownerWallet === req.auth.wallet
 * - If ownerWallet is null, allow admin only
 */
async function guardProject(projectId: string, req: Request, res: Response): Promise<boolean> {
  // An administrator may manage any project; the routes answer 404 themselves when it does not exist.
  if (req.auth?.role === 'admin') return true;
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { ownerWallet: true },
  });
  // A missing project is 404 for everyone, so a stale link is not mistaken for an expired session.
  if (!project) {
    res.status(404).json({ error: 'project_not_found', message: 'Project not found' });
    return false;
  }
  // Only the owner (a project without an owner is admin-only).
  if (project.ownerWallet === null || project.ownerWallet !== req.auth?.wallet) {
    res.status(403).json({ error: 'forbidden', message: 'You do not have access to this project' });
    return false;
  }
  return true;
}

// Rate limiters for QR operations
const eventCreateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many event creation requests, please try again later',
});

const codeGenerateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many code generation requests, please try again later',
});

/** An ended event takes no new tickets and sends no invites: its guests would only see "Event not open". */
const PROJECT_ENDED = {
  error: 'project_ended',
  message: 'This event has ended, so it can no longer send invites or add tickets',
} as const;

/** Past the end time, before the host presses End: no new guests. Saved spots and the mails about them go on. */
const EVENT_OVER = {
  error: 'event_over',
  message: "The event's end time has passed, so no more tickets can be made or emailed. Saved spots keep their own times.",
} as const;

const EVENT_CHANGED = {
  error: 'event_changed',
  message: 'The event settings changed. Refresh the event and check the ticket assignments before trying again.',
} as const;

// Deleting a draft reads the ledger first, so deletes have their own budget too.
const deleteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many delete requests, please try again later',
});

// One ledger check per project every 15 seconds, whether a scan or a delete asks (each is one Horizon read).
const SCAN_INTERVAL_MS = 15_000;
const lastScanAt = new TtlCache<string, number>(SCAN_INTERVAL_MS, 10_000);

/** Seconds until this project's ledger may be checked again, or 0 when it may be checked now. */
function scanWaitSeconds(projectId: string): number {
  const last = lastScanAt.get(projectId);
  return last === undefined ? 0 : Math.max(1, Math.ceil((SCAN_INTERVAL_MS - (Date.now() - last)) / 1000));
}

/** The 429 for a ledger check inside the window, with Retry-After. */
function scanThrottled(res: Response, retryAfterSeconds: number): void {
  res.set('Retry-After', String(retryAfterSeconds));
  res.status(429).json({
    error: 'scan_throttled',
    message: `This project was checked a moment ago; try again in ${retryAfterSeconds} seconds`,
    retryAfterSeconds,
  });
}

/** A delete that needs a ledger check inside the per-project window. */
class ScanThrottled extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('scan_throttled');
  }
}

// Distinct wallet addresses quoted per ticket or gift link: each new address costs a Horizon read.
const ADDRESS_WINDOW_MS = 5 * 60_000;
const ADDRESSES_PER_GIFT = 5;
const addressesByGift = new TtlCache<string, Map<string, number>>(ADDRESS_WINDOW_MS, 5_000);

/**
 * Records that this gift was quoted for this address. Addresses already seen
 * in the window always pass (the account cache bounds what they read: one read
 * in 15 seconds, or in 2 while the address cannot take USDC yet); a new
 * one past the limit gets the seconds until the oldest one leaves the window.
 */
function admitAddress(giftKey: string, address: string, now = Date.now()): { ok: true } | { ok: false; retryAfterSeconds: number } {
  const seen = new Map([...(addressesByGift.get(giftKey, now) ?? new Map<string, number>())].filter(([, at]) => now - at < ADDRESS_WINDOW_MS));
  if (seen.has(address)) return { ok: true };
  if (seen.size >= ADDRESSES_PER_GIFT) {
    const oldest = Math.min(...seen.values());
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest + ADDRESS_WINDOW_MS - now) / 1000)) };
  }
  seen.set(address, now);
  addressesByGift.set(giftKey, seen, now);
  return { ok: true };
}

// A guest checks payout options as they type an address, so this has its own budget.
const payoutOptionsLimiter = rateLimit({
  skip: (_req, res) => !!res.locals.venueTicket, // already charged to the verified option budgets
  windowMs: 60 * 1000, // 1 minute
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many payout option requests, please try again later',
});

// Saving a spot sends an email to an address the guest types, so three counters stand before it, each request passing
// all that apply. A request without the proof of an opened ticket: ten a minute for its network. Every request for one
// ticket, with the proof or without, from whatever address: five in five minutes, which only a ticket whose email keeps
// failing needs. And roomFor that many for a network in all, so 1,000 guests behind one address can save their spots
// whatever the others press. The narrower ones come first: what they refuse takes nothing from the room.
const spotSaves = {
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many Save My Spot requests, please try again later',
};
const claimPassLimiter = [
  rateLimit({ ...spotSaves, windowMs: 60 * 1000, max: 10, skip: (_req, res) => !!res.locals.venueTicket }),
  rateLimit({
    ...spotSaves,
    windowMs: 5 * 60 * 1000,
    max: 5,
    keyGenerator: (req) => hashToken(req.body.code), // never a raw ticket code in a counter
    // No code is longer than ten characters. Anything else is refused by the route, unread.
    skip: (req) => typeof req.body?.code !== 'string' || req.body.code.length > 10,
  }),
  rateLimit({ ...spotSaves, windowMs: 5 * 60 * 1000, max: roomFor(5) }),
];

// Validation schemas
// XLM-only mode enforced (product decision)
const CreateProjectSchema = z.object({
  name: z.string().min(1).max(100),
  assetCode: z.literal('XLM'),
  budget: z.string().regex(/^\d+(\.\d{1,7})?$/, 'Invalid budget format'),
});

const CreateEventSchema = z.object({
  projectId: z.string().cuid(),
  // Backward compatibility: accept either UTC timestamps OR local date/time + timezone
  startAt: z.string().datetime().optional(),
  endAt: z.string().datetime().optional(),
  startDateLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), // YYYY-MM-DD
  startTimeLocal: z.string().regex(/^\d{2}:\d{2}$/).optional(), // HH:mm
  endDateLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), // YYYY-MM-DD
  endTimeLocal: z.string().regex(/^\d{2}:\d{2}$/).optional(), // HH:mm
  timeZone: z.string().optional(), // IANA timezone
  eventType: z.enum(['POOL', 'ASSIGNED', 'CHECKIN']),
  poolSize: z.number().int().positive().max(5000),
  amount: z.string().regex(/^\d+(\.\d{1,7})?$/, 'Invalid amount format'),
  // Phase 1: Event window fields
  graceMinutes: z.number().int().min(0).max(120).optional(), // Grace period after endAt (0-120 mins)
  redemptionDays: z.number().int().min(1).max(30).optional().default(5), // Days after endAt for ClaimPass redemption
  redemptionMode: z.enum(['AFTER_EVENT', 'DURING_EVENT_AND_AFTER']).optional().default('AFTER_EVENT'),
  // The host's chosen look for the guest's ticket page, stored in the event metadata.
  presentation: newPresentationSchema.optional(),
});

const GenerateCodesSchema = z.object({
  count: z.number().int().positive().max(2000).optional(),
  assignedContactIds: z.array(z.string().cuid()).optional(),
});

// Wallets are checked with StrKey (assertWallet) so a bad checksum is refused before it can burn a ticket.
const WalletSchema = z.string().trim().min(1).max(64);

// The asset the guest receives; the event is always debited the gift's XLM.
const ReceiveAssetSchema = z.enum(['XLM', 'USDC']).optional().default('XLM');

// The least USDC the claim page showed the guest, in stroops, when the page sends it (receiveTerms).
const ShownMinimumSchema = z.string().regex(/^[1-9]\d{0,18}$/).optional();
// The issuer of the USDC the claim page quoted and named, when the page sends it (receiveTerms).
const ShownIssuerSchema = z
  .string()
  .refine((value) => StrKey.isValidEd25519PublicKey(value), 'shownUsdcIssuer must be a Stellar account address (G...)')
  .optional();

const ClaimCodeSchema = z.object({
  code: z.string().min(6).max(10),
  wallet: WalletSchema,
  receiveAsset: ReceiveAssetSchema,
  shownMinReceiveAtomic: ShownMinimumSchema,
  shownUsdcIssuer: ShownIssuerSchema,
});

// ClaimPass schemas (Save My Spot): a pass holds the scanned ticket, so the code is required.
const IssueClaimPassSchema = z.object({
  projectId: z.string().cuid(),
  email: z.string().email(),
  code: z.string().min(6).max(10),
});

const RedeemClaimPassSchema = z.object({
  wallet: WalletSchema,
  receiveAsset: ReceiveAssetSchema,
  shownMinReceiveAtomic: ShownMinimumSchema,
  shownUsdcIssuer: ShownIssuerSchema,
});

const DepositSchema = z.object({
  txHash: z.string().regex(/^[0-9a-fA-F]{64}$/),
});

const InviteSchema = z.object({
  email: z.string().email(),
  codeId: z.string().min(1),
  // The host confirmed that an exported ticket has not been given to anyone.
  allowExported: z.boolean().optional(),
});

// Tickets to hand out as files (PNG, CSV, copied link); omitted means every ticket of the event.
const HandoutSchema = z.object({
  codeIds: z.array(z.string().min(1)).max(2000).optional(),
});

/** Destination must be a valid ed25519 public key; a typo would otherwise strand the payout. */
function assertWallet(wallet: string): void {
  if (!StrKey.isValidEd25519PublicKey(wallet)) throw new Error('invalid_wallet');
}

const DEPOSIT_ERROR_MESSAGES: Record<DepositError, string> = {
  deposit_failed: 'That transaction failed on the network.',
  deposit_wrong_network: 'That transaction was not made on this Stellar network.',
  deposit_bad_shape: 'A deposit must be a single XLM payment.',
  deposit_wrong_source: "The deposit must come from the project owner's wallet.",
  deposit_wrong_destination: 'The deposit was not sent to the NovaGift distribution account.',
  deposit_wrong_asset: 'The deposit must be paid in XLM.',
  deposit_memo_mismatch: "The deposit memo does not match this event's memo.",
};

/** The payout job behind a ticket or pass, if one was queued. */
async function findPayout(claimIds: string[]): Promise<Payout | null> {
  const job = await prisma.outbox.findFirst({
    where: { type: 'QR_PAYOUT', dedupeKey: { in: claimIds.map((id) => `qr_payout:${id}`) } },
  });
  return job ? serializePayout(job, networkPassphrase()) : null;
}

/** A STANDARD project's emailed gift, as opposed to a Save My Spot pass on a QR event. */
const passKind = (event: Pick<QrEvent, 'eventType'> | null) => (event?.eventType === 'DIRECT' ? 'GIFT' : 'PASS');

// QR event names are public, including titles such as Nova@Nine.
const passTitle = (project: Project & { qrEvent: QrEvent | null }) =>
  project.qrEvent?.eventType === 'DIRECT' ? publicTitle(project.name) : project.name;

/** Read-only view of a redeemed pass; a refresh after collecting shows this, not an error. */
async function passReceipt(claimPass: ClaimPass & { project: Project & { qrEvent: QrEvent | null; _count?: { recipients: number } } }) {
  return {
    status: 'REDEEMED' as const,
    kind: passKind(claimPass.project.qrEvent),
    amount: claimPass.reservedAmount.toString(),
    presentation: readPresentation(claimPass.project.qrEvent?.metadata),
    ...giftWords(claimPass.project.qrEvent?.metadata),
    assetCode: claimPass.project.assetCode,
    eventName: passTitle(claimPass.project),
    projectName: passTitle(claimPass.project),
    walletAddress: claimPass.walletAddress,
    redeemedAt: claimPass.redeemedAt?.toISOString() ?? null,
    // Why no reply key was given out: a thank-you is only for a gift to one person alone (lib/personal-gift.ts). Said
    // only where it is so: the answer for every other gift stays as it was, byte for byte (B-16).
    ...(!claimPass.replyKeyHash && (claimPass.project._count?.recipients ?? 0) > 1 ? { sentToSeveral: true } : {}),
    payout: await findPayout([claimPass.id]),
  };
}

type RecipientWithPass = Recipient & {
  claimPass: Pick<ClaimPass, 'id' | 'status' | 'expiresAt' | 'redeemedAt' | 'walletAddress'> | null;
};

/** A sent gift's recipient status follows its pass. */
const RECIPIENT_STATUS_BY_PASS = { ISSUED: 'ISSUED', REDEEMED: 'OPENED', EXPIRED: 'EXPIRED' } as const;

/** Recipient rows with their gift's state and payout; tokens and token hashes never leave the server. */
async function recipientRows(recipients: RecipientWithPass[]) {
  const passIds = recipients.flatMap((r) => (r.claimPass ? [r.claimPass.id] : []));
  const jobs = passIds.length
    ? await prisma.outbox.findMany({
        where: { type: 'QR_PAYOUT', dedupeKey: { in: passIds.map((id) => `qr_payout:${id}`) } },
      })
    : [];
  const payouts = new Map(
    jobs.map((job) => [(job.payload as unknown as PayoutPayload).claimId, serializePayout(job, networkPassphrase())])
  );
  return recipients.map(({ claimPass, ...recipient }) => ({
    ...recipient,
    status: claimPass ? RECIPIENT_STATUS_BY_PASS[claimPass.status] : recipient.status,
    pass: claimPass
      ? {
          status: claimPass.status,
          expiresAt: claimPass.expiresAt.toISOString(),
          redeemedAt: claimPass.redeemedAt?.toISOString() ?? null,
          walletAddress: claimPass.walletAddress,
          payout: payouts.get(claimPass.id) ?? null,
        }
      : null,
  }));
}

/**
 * How many of each STANDARD project's emailed gifts have expired, counted the
 * way the project page shows them (recipientRows after expirePasses): the gift's
 * pass has ended, or it is still ISSUED past its expiry and the next sweep will
 * end it. Read-only, so listing projects changes nothing.
 */
async function expiredGiftCounts(projectIds: string[], at: Date): Promise<Map<string, number>> {
  if (projectIds.length === 0) return new Map();
  const rows = await prisma.recipient.groupBy({
    by: ['projectId'],
    where: {
      projectId: { in: projectIds },
      OR: [
        { claimPassId: null, status: 'EXPIRED' },
        { claimPass: { is: { status: 'EXPIRED' } } },
        { claimPass: { is: { status: 'ISSUED', expiresAt: { lt: at } } } },
      ],
    },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.projectId, row._count._all]));
}

/**
 * How many tickets of each QR event are held by a saved spot that is still valid
 * (an ISSUED pass not past its expiry), as the project page counts them after its
 * sweep. Read-only.
 */
async function savedSpotCounts(projectIds: string[], at: Date): Promise<Map<string, number>> {
  if (projectIds.length === 0) return new Map();
  const rows = await prisma.claimPass.groupBy({
    by: ['projectId'],
    where: { projectId: { in: projectIds }, status: 'ISSUED', expiresAt: { gte: at } },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.projectId, row._count._all]));
}

/**
 * How many of each STANDARD project's gifts have a confirmed payout: the project
 * page's "opened" (a claim alone is not enough). Read-only.
 */
async function paidGiftCounts(projectIds: string[]): Promise<Map<string, number>> {
  if (projectIds.length === 0) return new Map();
  const redeemed = await prisma.recipient.findMany({
    where: { projectId: { in: projectIds }, claimPass: { is: { status: 'REDEEMED' } } },
    select: { projectId: true, claimPassId: true },
  });
  if (redeemed.length === 0) return new Map();
  const confirmed = await prisma.outbox.findMany({
    where: { type: 'QR_PAYOUT', confirmedAt: { not: null }, dedupeKey: { in: redeemed.map((r) => `qr_payout:${r.claimPassId}`) } },
    select: { dedupeKey: true },
  });
  const paid = new Set(confirmed.map((job) => job.dedupeKey));
  const counts = new Map<string, number>();
  for (const r of redeemed) if (paid.has(`qr_payout:${r.claimPassId}`)) counts.set(r.projectId, (counts.get(r.projectId) ?? 0) + 1);
  return counts;
}

type ListedProject = { id: string; kind: string; status: string; qrEvent: Pick<QrEvent, 'poolSize' | 'amountAtomic' | 'fundedAtomic' | 'refundedAtomic'> | null };

/**
 * The projects not sent or activated yet whose verified deposits, less what went back, cover their gifts as they are
 * now (a STANDARD project's recipients can change after its funding was prepared). Read-only.
 */
async function coveredProjects(projects: ListedProject[]): Promise<Set<string>> {
  const covered = projects.filter(({ status, qrEvent: e }) => {
    if (!e || (status !== 'DRAFT' && status !== 'FUNDED')) return false;
    const required = BigInt(e.poolSize) * BigInt(e.amountAtomic);
    return required > 0n && BigInt(e.fundedAtomic) - BigInt(e.refundedAtomic) >= required;
  });
  const standard = covered.filter((p) => p.kind !== 'QR_EVENT');
  if (standard.length === 0) return new Set(covered.map((p) => p.id));
  const sums = await prisma.recipient.groupBy({ by: ['projectId'], where: { projectId: { in: standard.map((p) => p.id) } }, _sum: { amount: true } });
  const wanted = new Map(sums.map((row) => [row.projectId, toAtomic(String(row._sum.amount ?? 0))]));
  return new Set(covered.filter((p) => p.kind === 'QR_EVENT' || wanted.get(p.id) === BigInt(p.qrEvent!.poolSize) * BigInt(p.qrEvent!.amountAtomic)).map((p) => p.id));
}

const IMPOSSIBLE_WINDOW = 'This spot expires before collection opens. Please contact the host.';

function passWindow(
  at: Date,
  event: Pick<QrEvent, 'startAt' | 'endAt' | 'graceMinutes' | 'redemptionEndsAt' | 'redemptionMode'>,
  expiresAt: Date
) {
  const { startAt, endAt, graceMinutes, redemptionEndsAt, redemptionMode } = event;
  const check = canRedeemClaimPass(at, startAt, endAt, graceMinutes, redemptionEndsAt, redemptionMode);
  if (check.allowed || check.window === 'after') return check;
  // Rescheduling the event does not extend a pass that has already been issued.
  if (collectionWindow(event, expiresAt).impossible) return { allowed: false, reason: IMPOSSIBLE_WINDOW };
  if (check.window === 'event' && redemptionMode === 'AFTER_EVENT' && graceMinutes) {
    return { allowed: false, reason: `You can collect after the event and its ${graceMinutes}-minute grace period end.` };
  }
  return check;
}

/** Sends the Save My Spot email for a freshly issued or rotated pass link. */
async function sendSpotSavedEmail(params: {
  to: string;
  rawToken: string;
  passId: string;
  projectName: string;
  amount: string;
  assetCode: string;
  expiresAt: Date;
  event: Pick<QrEvent, 'startAt' | 'endAt' | 'graceMinutes' | 'redemptionMode' | 'redemptionEndsAt' | 'timeZone'>;
}) {
  const { opens, deadline } = collectionWindow(params.event, params.expiresAt);
  const email = renderSpotSavedEmail({
    eventName: params.projectName,
    amount: params.amount,
    assetCode: params.assetCode,
    claimUrl: `${env.QR_BASE_URL}/claim-pass/${params.rawToken}`,
    redemptionOpensAt: opens && (params.event.redemptionMode === 'AFTER_EVENT' || opens > now()) ? opens : null,
    expiresAt: deadline,
    timeZone: params.event.timeZone,
    referenceId: params.passId,
  });
  await sendEmail({ to: params.to, subject: email.subject, html: email.html, text: email.text });
}

// Helper: Normalize email for consistent storage and lookup
function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// Helper: Generate secure random token for ClaimPass
function generateSecureToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

// Helper: Hash token with SHA256 for storage
function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// Helper function to ensure code uniqueness
// `taken` holds the codes already drawn for the batch being created, which the database cannot see yet.
async function generateUniqueCode(taken: Set<string>): Promise<string> {
  let attempts = 0;
  const maxAttempts = 10;

  while (attempts < maxAttempts) {
    const code = shortCode(8);
    const existing = taken.has(code) || (await prisma.qrCode.findUnique({ where: { code } }));
    if (!existing) {
      taken.add(code);
      return code;
    }
    attempts++;
  }

  throw new Error('Failed to generate unique code after maximum attempts');
}

/**
 * Create a new project
 * POST /api/qr/projects
 */
router.post('/projects', requireAuth, eventCreateLimiter as any, async (req: Request, res: Response) => {
  try {
    const { idempotencyKey: bodyKey, ...fields } = (req.body ?? {}) as Record<string, unknown>;
    const body = CreateProjectSchema.parse(fields);
    const create = (createKey?: CreateKeyRow) =>
      prisma.project.create({
        data: {
          name: body.name,
          assetCode: body.assetCode,
          budget: body.budget,
          kind: 'STANDARD',
          status: 'DRAFT',
          ownerWallet: req.auth?.wallet || null, // Set owner from authenticated user
          ...(createKey ? { createKey } : {}),
        },
      });

    const rawKey = req.get('Idempotency-Key') ?? bodyKey;
    if (rawKey === undefined) {
      res.json({ project: await create() });
      return;
    }
    const key = IdempotencyKeySchema.safeParse(rawKey);
    if (!key.success) {
      res.status(400).json({
        error: 'invalid_idempotency_key',
        message: 'Idempotency-Key must be 8 to 128 letters, digits, dots, dashes, colons or underscores',
      });
      return;
    }
    const scope = req.auth?.wallet ?? 'anonymous'; // requireAuth guarantees a wallet
    const outcome = await createOnce(`${scope}:${key.data}`, JSON.stringify([body.name, body.assetCode, body.budget]), create);
    if ('conflict' in outcome) {
      res.status(409).json({
        error: 'idempotency_key_reused',
        message: 'This Idempotency-Key was already used to create a different project',
      });
      return;
    }
    if (outcome.replayed) res.set('Idempotent-Replayed', 'true');
    res.json({ project: outcome.project });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json(validationFailed(error));
      return;
    }
    console.error('Project creation error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

// ---------------------------------------------------------------------------
// Idempotent project creation: a POST retried after a lost response, with the
// same Idempotency-Key (header, or idempotencyKey in the body), returns the
// project the first request created instead of creating a second one. Keys
// are remembered per owner in the ProjectCreateKey table, written with the
// project in one statement, so a retry that reaches another API process, or
// this one after a restart, finds the same project. A key is honoured for as
// long as its project exists, however late the retry: a second project for the
// same gift could be paid again. The maps below only spare the database for
// repeats to the same process. They may forget (after 24 hours, or when they
// are full); the table decides.
// ---------------------------------------------------------------------------
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // of the maps in memory only
const IDEMPOTENCY_MAX_KEYS = 10_000;
const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/);
const createdByKey = new Map<string, { projectId: string; fingerprint: string; at: number }>();
const creatingByKey = new Map<string, Promise<unknown>>();
type CreateKeyRow = { create: { slot: string; fingerprint: string } };
type CreateOutcome = { project: Project; replayed: boolean } | { conflict: true };

function pruneIdempotencyKeys(now: number): void {
  for (const [slot, entry] of createdByKey) {
    if (now - entry.at < IDEMPOTENCY_TTL_MS && createdByKey.size <= IDEMPOTENCY_MAX_KEYS) break;
    createdByKey.delete(slot); // oldest first: entries are kept in insertion order
  }
}

/** Runs create once per key; a repeat (or a request racing the first) gets the same project back. */
async function createOnce(
  slot: string,
  fingerprint: string,
  create: (createKey: CreateKeyRow) => Promise<Project>
): Promise<CreateOutcome> {
  pruneIdempotencyKeys(Date.now());
  const inFlight = creatingByKey.get(slot);
  if (inFlight) await inFlight.catch(() => undefined);
  const remembered = createdByKey.get(slot);
  if (remembered) {
    if (remembered.fingerprint !== fingerprint) return { conflict: true };
    const project = await prisma.project.findUnique({ where: { id: remembered.projectId } });
    if (project) return { project, replayed: true };
    createdByKey.delete(slot); // the draft was deleted since: this request creates afresh
  }
  const attempt = createOrFind(slot, fingerprint, create);
  creatingByKey.set(slot, attempt);
  try {
    const outcome = await attempt;
    if ('project' in outcome) createdByKey.set(slot, { projectId: outcome.project.id, fingerprint, at: Date.now() });
    return outcome;
  } finally {
    creatingByKey.delete(slot);
  }
}

/**
 * Creates the project together with its key row. When the key is already taken
 * (by another process, or before a restart), answers as the first request did:
 * the same project, or a conflict for a different one. Only a key whose project
 * was deleted is free again: its row went with the project.
 */
async function createOrFind(
  slot: string,
  fingerprint: string,
  create: (createKey: CreateKeyRow) => Promise<Project>
): Promise<CreateOutcome> {
  for (let round = 0; round < 2; round++) {
    try {
      return { project: await create({ create: { slot, fingerprint } }), replayed: false };
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== 'P2002') throw error;
    }
    const held = await prisma.projectCreateKey.findUnique({ where: { slot } });
    if (!held) continue; // its project was deleted meanwhile
    if (held.fingerprint !== fingerprint) return { conflict: true };
    const project = await prisma.project.findUnique({ where: { id: held.projectId } });
    if (project) return { project, replayed: true };
  }
  throw new Error('idempotency_key_unsettled');
}

/**
 * Create or update QR event for a project
 * POST /api/qr/events
 */
router.post('/events', requireAuth, eventCreateLimiter as any, async (req: Request, res: Response) => {
  try {
    const body = CreateEventSchema.parse(req.body);
    if (toAtomic(body.amount) < MIN_GIFT_ATOMIC) {
      res.status(400).json({
        error: 'amount_below_minimum',
        message: 'Each gift must be at least 1 XLM, the smallest amount that can open a new Stellar wallet',
      });
      return;
    }

    if (!(await guardProject(body.projectId, req, res))) return;

    // Validate project exists and is QR_EVENT type
    const project = await prisma.project.findUniqueOrThrow({
      where: { id: body.projectId },
      include: { qrEvent: { select: { eventType: true } } },
    });
    // A STANDARD project's ledger must never become a QR event: its amount is the whole project total.
    if (project.qrEvent?.eventType === 'DIRECT') {
      res.status(400).json({ error: 'not_qr_event', message: 'This is a standard project; it cannot host a QR event' });
      return;
    }
    // A chosen skin must be unlocked by the project owner's Aura Points.
    const lock = await lockedSkin(project.ownerWallet, body.presentation);
    if (lock) {
      res.status(403).json(skinLockedBody(lock));
      return;
    }

    const amountAtomic = toAtomic(body.amount);

    // IMPROVEMENT 2: Budget enforcement - poolSize * amount must not exceed budget
    const projectBudget = toAtomic(project.budget.toString());
    const totalReserved = amountAtomic * BigInt(body.poolSize);
    if (totalReserved > projectBudget) {
      res.status(400).json({
        error: 'budget_exceeded',
        message: `Pool size ${body.poolSize} * amount ${body.amount} exceeds project budget ${project.budget.toString()}`,
      });
      return;
    }

    // IMPROVEMENT 1: Compute UTC from local inputs or use provided UTC times
    let startAt: Date;
    let endAt: Date;
    let startDateLocal: string | undefined;
    let startTimeLocal: string | undefined;
    let endDateLocal: string | undefined;
    let endTimeLocal: string | undefined;
    let timeZone: string | undefined;

    // Check if local time inputs are provided
    const hasLocalInputs =
      body.startDateLocal && body.startTimeLocal && body.endDateLocal && body.endTimeLocal && body.timeZone;

    if (hasLocalInputs) {
      // New behavior: compute UTC from local inputs
      if (!isValidTimeZone(body.timeZone!)) {
        res.status(400).json({ error: 'invalid_timezone', message: 'Invalid IANA timezone' });
        return;
      }

      try {
        startAt = zonedLocalToUtc({
          dateLocal: body.startDateLocal!,
          timeLocal: body.startTimeLocal!,
          timeZone: body.timeZone!,
        });
        endAt = zonedLocalToUtc({
          dateLocal: body.endDateLocal!,
          timeLocal: body.endTimeLocal!,
          timeZone: body.timeZone!,
        });
      } catch (error: any) {
        if (error.message === 'invalid_local_time') {
          res.status(400).json({
            error: 'invalid_local_time',
            message: 'The specified time is invalid (DST gap)',
          });
          return;
        }
        throw error;
      }

      // Store local inputs for UI rendering
      startDateLocal = body.startDateLocal!;
      startTimeLocal = body.startTimeLocal!;
      endDateLocal = body.endDateLocal!;
      endTimeLocal = body.endTimeLocal!;
      timeZone = body.timeZone!;
    } else if (body.startAt && body.endAt) {
      // Backward compatibility: use UTC timestamps
      startAt = new Date(body.startAt);
      endAt = new Date(body.endAt);
    } else {
      res.status(400).json({
        error: 'missing_time_fields',
        message: 'Provide either (startAt + endAt) or (startDateLocal + startTimeLocal + endDateLocal + endTimeLocal + timeZone)',
      });
      return;
    }

    // Validate dates
    if (startAt >= endAt) {
      res
        .status(400)
        .json({ error: 'invalid_dates', message: 'Start date must be before end date' });
      return;
    }

    // Compute redemptionEndsAt from endAt and redemptionDays
    const redemptionEndsAt = computeRedemptionEndsAt(endAt, body.redemptionDays);

    const eventData = {
      startAt,
      endAt,
      startDateLocal,
      startTimeLocal,
      endDateLocal,
      endTimeLocal,
      timeZone,
      eventType: body.eventType,
      poolSize: body.poolSize,
      amountAtomic,
      graceMinutes: body.graceMinutes ?? null,
      redemptionEndsAt,
      redemptionMode: body.redemptionMode,
    };
    const event = await withTx(async (tx) => {
      // Serialize conversion with first Standard preparation, and roll it back if a gift ledger won.
      if (project.kind !== 'QR_EVENT') {
        await tx.project.update({ where: { id: body.projectId }, data: { kind: 'QR_EVENT' } });
      }
      // Lock the row so a deposit cannot land between the check and the update.
      const [current] = await tx.$queryRaw<
        Array<{ id: string; eventType: string; poolSize: number; amountAtomic: bigint; fundedAtomic: bigint; metadata: Prisma.JsonValue }>
      >`
        SELECT "id", "eventType", "poolSize", "amountAtomic", "fundedAtomic", "metadata" FROM "QrEvent"
        WHERE "projectId" = ${body.projectId} FOR UPDATE`;
      if (current?.eventType === 'DIRECT') throw new Error('event_changed');
      // assignedContact means a wallet-bound contact on ASSIGNED tickets and an invite address otherwise.
      // Read actual tickets after taking the same lock as generation, including any just committed batch.
      if (current && (current.eventType === 'ASSIGNED') !== (body.eventType === 'ASSIGNED') &&
          await tx.qrCode.findFirst({ where: { eventId: current.id }, select: { id: true } })) {
        throw new Error('assignment_locked');
      }
      // Deposits were verified against poolSize x amount; changing either after
      // money arrived (or after go-live) would silently change what guests get.
      const locked = current && (BigInt(current.fundedAtomic) > 0n || project.status === 'ACTIVE');
      if (locked && (current.poolSize !== body.poolSize || BigInt(current.amountAtomic) !== amountAtomic)) {
        throw new Error('event_funding_locked');
      }
      // The look is kept with the event's other metadata; omitting it keeps the current one.
      const metadata = body.presentation
        ? { ...(current?.metadata as Prisma.JsonObject | null), presentation: body.presentation }
        : undefined;
      // An empty locking read locks no row. Never upsert over an event created and issued meanwhile.
      if (!current) {
        return tx.qrEvent.create({ data: { projectId: body.projectId, depositMemo: generateDepositMemo(), ...eventData, metadata } });
      }
      return tx.qrEvent.update({ where: { id: current.id }, data: { ...eventData, metadata } });
    });

    res.json({ event: serializeQrEvent(event) });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json(validationFailed(error));
      return;
    }
    if (error instanceof Error && error.message === 'assignment_locked') {
      res.status(409).json({
        error: 'assignment_locked',
        message: 'You cannot change who can claim tickets after tickets have been issued.',
      });
      return;
    }
    if ((error instanceof Error && error.message === 'event_changed') || (error as { code?: string })?.code === 'P2002') {
      res.status(409).json(EVENT_CHANGED);
      return;
    }
    if (error instanceof Error && error.message === 'event_funding_locked') {
      res.status(409).json({
        error: 'event_funding_locked',
        message: 'Pool size and amount cannot change once the event has funds or is live',
      });
      return;
    }
    console.error('Event creation error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * Generate QR codes for an event
 * POST /api/qr/events/:id/codes
 */
router.post(
  '/events/:id/codes',
  requireAuth,
  codeGenerateLimiter as any,
  async (req: Request, res: Response) => {
    try {
      const eventId = req.params.id;
      const body = GenerateCodesSchema.parse(req.body);

      const event = await prisma.qrEvent.findUniqueOrThrow({
        where: { id: eventId },
        include: { project: true },
      });

      if (!(await guardProject(event.project.id, req, res))) return;
      if (event.eventType === 'DIRECT') {
        res.status(400).json({ error: 'not_qr_event', message: 'A standard project has no QR tickets' });
        return;
      }
      if (event.project.status === 'ENDED') {
        res.status(409).json(PROJECT_ENDED);
        return;
      }
      if (now() > event.endAt) {
        res.status(409).json(EVENT_OVER);
        return;
      }

      if (event.eventType !== 'ASSIGNED' && body.assignedContactIds?.length) {
        res.status(409).json(EVENT_CHANGED);
        return;
      }
      const codes: Array<{ code: string; assignedContact?: string }> = [];
      const taken = new Set<string>(); // codes drawn for this batch, unique among themselves too

      if (event.eventType === 'ASSIGNED' && body.assignedContactIds?.length) {
        const own = await contactsOf(prisma, event.project.ownerWallet, body.assignedContactIds);
        if (!body.assignedContactIds.every((id) => own.has(id))) {
          res.status(400).json(CONTACT_NOT_OWN);
          return;
        }
        // Generate codes for specific contacts
        for (const contactId of body.assignedContactIds) {
          const code = await generateUniqueCode(taken);
          codes.push({ code, assignedContact: contactId });
        }
      } else {
        // Generate pool codes
        const count = body.count ?? Math.min(event.poolSize, 100);
        for (let i = 0; i < count; i++) {
          const code = await generateUniqueCode(taken);
          codes.push({ code });
        }
      }

      await withTx(async (tx) => {
        // Lock and recheck the rules used to draw this batch before inserting any tickets.
        await tx.qrEvent.update({
          where: { id: eventId, eventType: event.eventType },
          data: { generated: { increment: codes.length } },
        });
        for (const codeData of codes) {
          await tx.qrCode.create({
            data: {
              eventId,
              code: codeData.code,
              assignedContact: codeData.assignedContact || null,
            },
          });
        }
      });

      res.json({ created: codes.length, codes: codes.map((c) => c.code) });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json(validationFailed(error));
        return;
      }
      if ((error as { code?: string })?.code === 'P2025') {
        res.status(409).json(EVENT_CHANGED);
        return;
      }
      console.error('Code generation error:', failureSummary(error));
      res.status(500).json(INTERNAL_ERROR);
    }
  }
);

// A host ends an event by updating Project. Keep that row stable until the
// new booking commits, in the same project-then-event order as draft edits.
// Previously issued passes can still redeem after the host ends the event.
async function lockOpenEvent(
  tx: Prisma.TransactionClient,
  expected: { projectId: string; eventId: string; assetCode: string; eventType: string; amountAtomic: bigint }
) {
  const [project] = await tx.$queryRaw<Pick<Project, 'status' | 'assetCode'>[]>`
    SELECT "status", "assetCode" FROM "Project" WHERE "id" = ${expected.projectId} FOR SHARE`;
  if (project?.status !== 'ACTIVE' || project.assetCode !== expected.assetCode) throw new Error('project_inactive');
  const event = await lockEventForSpend(tx, expected.eventId);
  if (event.projectId !== expected.projectId || event.eventType !== expected.eventType ||
      event.amountAtomic !== expected.amountAtomic) throw new Error('not_qr_event');
  return event;
}

async function lockTicket(tx: Prisma.TransactionClient, id: string, eventId: string, code: string) {
  const [ticket] = await tx.$queryRaw<{ status: string; assignedContact: string | null }[]>`
    SELECT "status", "assignedContact" FROM "QrCode"
    WHERE "id" = ${id} AND "eventId" = ${eventId} AND "code" = ${code} FOR UPDATE`;
  return ticket;
}

/**
 * Claim a QR code
 * POST /api/qr/claim
 * Every five minutes per network: 60 direct or 240 verified, sharing 10 per ticket.
 */
router.post('/claim', ...claimLimits, async (req: Request, res: Response) => {
  try {
    const body = ClaimCodeSchema.parse(req.body);
    assertWallet(body.wallet);
    // The distribution account pays every gift: a payout to itself would use the ticket up and deliver nothing.
    if (body.wallet === distributionAddress()) throw new Error('destination_is_distribution');

    // Phase 1: Validation transaction (no network calls)
    // Returns data needed for XLM guard and mutations
    const validation = await withTx(async (tx) => {
      const qrCode = await tx.qrCode.findUnique({
        where: { code: body.code },
        include: {
          qrEvent: {
            include: { project: true },
          },
        },
      });

      if (!qrCode || !matchesTicket(res.locals.venueTicket, qrCode)) {
        throw new Error('invalid_code');
      }

      const event = qrCode.qrEvent;
      const project = event.project;
      const at = now();

      // A ticket on a STANDARD ledger would pay the whole project total.
      if (event.eventType === 'DIRECT') {
        throw new Error('not_qr_event');
      }

      // Validation checks FIRST
      if (qrCode.status === 'RESERVED') {
        throw new Error('code_reserved');
      }
      if (qrCode.status !== 'ACTIVE') {
        throw new Error('code_already_used');
      }

      // Use window enforcement with grace period support
      const windowCheck = canClaimQrCode(
        at,
        event.startAt,
        event.endAt,
        event.graceMinutes
      );
      if (!windowCheck.allowed) {
        throw new Error(`event_inactive:${windowCheck.reason}`);
      }

      if (project.status !== 'ACTIVE') {
        throw new Error('project_inactive');
      }

      // Expire stale passes to free capacity slots
      await expirePasses(tx, at, project.id);

      // Check if pool is exhausted for POOL type events
      // Consider both redeemed codes and reserved ClaimPasses
      if (event.eventType === 'POOL') {
        const issuedPasses = await tx.claimPass.count({
          where: { projectId: project.id, status: 'ISSUED' },
        });
        const availableSlots = event.poolSize - event.redeemed - issuedPasses;
        if (availableSlots <= 0) {
          throw new Error('pool_exhausted');
        }
      }

      // For ASSIGNED type, verify the wallet matches the assigned contact
      if (event.eventType === 'ASSIGNED' && qrCode.assignedContact) {
        const contact = await tx.contact.findUnique({
          where: { id: qrCode.assignedContact },
        });
        // A bound ticket is claimed only with its contact's wallet: a contact that is gone, or has no wallet
        // on record, fails closed instead of accepting any wallet.
        if (!contact?.wallet) {
          throw new Error('contact_wallet_missing');
        }
        if (contact.wallet !== body.wallet) {
          throw new Error('wallet_mismatch');
        }
      }

      // Return data for XLM guard and mutations (no mutations here)
      return {
        qrCodeId: qrCode.id,
        eventId: event.id,
        projectId: project.id,
        eventType: event.eventType,
        assignedContact: qrCode.assignedContact,
        amount: fromAtomic(event.amountAtomic),
        amountAtomic: event.amountAtomic,
        assetCode: project.assetCode,
      };
    });

    // Phase 2: destination check (OUTSIDE transaction: it asks Horizon)
    // Runs AFTER all DB validation (pool_exhausted, wallet_mismatch, etc.)
    const destination = await readDestination(body.wallet);
    const problem = destinationProblem(destination, validation.amount);
    if (problem) {
      res.status(400).json(destinationRefusal(problem, validation.amount));
      return;
    }
    const terms = await receiveTerms(body.receiveAsset, destination, validation.amountAtomic, body.shownMinReceiveAtomic, body.shownUsdcIssuer);
    if (!terms.ok) {
      res.status(terms.status).json(terms.body);
      return;
    }

    // Phase 3: Mutation transaction (idempotent with conditional updates)
    await withTx(async (tx) => {
      const lockedEvent = await lockOpenEvent(tx, validation);
      const ticket = await lockTicket(tx, validation.qrCodeId, validation.eventId, body.code);
      if (!ticket) throw new Error('invalid_code');
      if (ticket.status === 'RESERVED') throw new Error('code_reserved');
      if (ticket.status !== 'ACTIVE') throw new Error('code_already_used');
      if (lockedEvent.eventType === 'ASSIGNED') {
        if (ticket.assignedContact !== validation.assignedContact) throw new Error('wallet_mismatch');
        if (ticket.assignedContact) {
          const [contact] = await tx.$queryRaw<{ wallet: string | null }[]>`
            SELECT "wallet" FROM "Contact" WHERE "id" = ${ticket.assignedContact} FOR SHARE`;
          if (!contact?.wallet) throw new Error('contact_wallet_missing');
          if (contact.wallet !== body.wallet) throw new Error('wallet_mismatch');
        }
      }
      // Sample business time after any wait for these rows, including the contact.
      const at = now();
      const window = canClaimQrCode(at, lockedEvent.startAt, lockedEvent.endAt, lockedEvent.graceMinutes);
      if (!window.allowed) throw new Error(`event_inactive:${window.reason}`);

      // Idempotent: only update if still ACTIVE (prevents double-claim)
      const codeUpdate = await tx.qrCode.updateMany({
        where: { id: validation.qrCodeId, status: 'ACTIVE' },
        data: {
          status: 'USED',
          claimedAt: at,
        },
      });

      // If no rows updated, a concurrent request claimed or reserved the ticket
      if (codeUpdate.count === 0) {
        const current = await tx.qrCode.findUnique({ where: { id: validation.qrCodeId }, select: { status: true } });
        throw new Error(current?.status === 'RESERVED' ? 'code_reserved' : 'code_already_used');
      }

      // The funded budget must cover this claim, on every event type.
      await holdCapacity(tx, lockedEvent, validation.amountAtomic, { at });

      // For POOL events: re-check capacity and use conditional update
      if (validation.eventType === 'POOL') {
        // Re-check pool capacity inside mutation tx
        const issuedPasses = await tx.claimPass.count({
          where: { projectId: validation.projectId, status: 'ISSUED' },
        });
        const maxRedeemable = lockedEvent.poolSize - issuedPasses;

        if (maxRedeemable <= 0) {
          throw new Error('pool_exhausted');
        }

        // Conditional update: only if redeemed < maxRedeemable
        const eventUpdate = await tx.qrEvent.updateMany({
          where: {
            id: validation.eventId,
            redeemed: { lt: maxRedeemable },
          },
          data: {
            redeemed: { increment: 1 },
            spentAtomic: { increment: validation.amountAtomic },
          },
        });

        if (eventUpdate.count === 0) {
          throw new Error('pool_exhausted');
        }
      } else {
        // Non-POOL events: simple update (no capacity limit)
        await tx.qrEvent.update({
          where: { id: validation.eventId },
          data: {
            redeemed: { increment: 1 },
            spentAtomic: { increment: validation.amountAtomic },
          },
        });
      }

      // Keep the claim usable if the payout cannot be queued.
      await tx.outbox.create({
        data: {
          type: 'QR_PAYOUT',
          payload: {
            recipient: body.wallet,
            amount: validation.amount,
            amountAtomic: validation.amountAtomic.toString(),
            assetCode: validation.assetCode,
            claimId: validation.qrCodeId,
            projectId: validation.projectId,
            eventId: validation.eventId,
            sponsorType: 'QR_EVENT',
            requestedAsset: terms.receiveAsset,
            ...(terms.minReceiveAtomic ? { minReceiveAtomic: terms.minReceiveAtomic } : {}),
            ...(terms.issuer ? { requestedIssuer: terms.issuer } : {}),
          } as any,
          dedupeKey: `qr_payout:${validation.qrCodeId}`,
          runAfter: new Date(),
        },
      });
    });

    // Said once, here, to the browser that collected: with it a guest can thank the host once the payment is confirmed.
    const replyKey = eventReplyKey(validation.qrCodeId);
    res.set('Cache-Control', 'private, no-store');
    res.json({
      success: true,
      ...(replyKey ? { eventReplyKey: replyKey } : {}),
      amount: validation.amount,
      assetCode: validation.assetCode,
      receiveAsset: terms.receiveAsset,
      minReceiveAtomic: terms.minReceiveAtomic,
      message: `${validation.amount} ${validation.assetCode} claimed successfully - payment processing`,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json(validationFailed(error));
      return;
    }

    if (error instanceof HorizonUnavailableError) {
      res.status(503).json({ error: 'horizon_unavailable', message: 'Could not check the wallet on the Stellar network; try again' });
      return;
    }

    const errorMessage = error instanceof Error ? error.message : 'internal_server_error';

    // Handle enhanced event_inactive errors with reason
    if (errorMessage.startsWith('event_inactive:')) {
      const reason = errorMessage.substring('event_inactive:'.length);
      res.status(400).json({ error: 'event_inactive', message: reason });
      return;
    }

    switch (errorMessage) {
      case 'invalid_code':
        res.status(404).json({ error: 'invalid_code', message: 'QR code not found' });
        break;
      case 'not_qr_event':
        res.status(400).json({ error: 'not_qr_event', message: 'This code does not belong to a QR event' });
        break;
      case 'invalid_wallet':
        res.status(400).json({ error: 'invalid_wallet', message: 'That is not a valid Stellar wallet address' });
        break;
      case 'destination_is_distribution':
        res.status(400).json({ error: 'destination_is_distribution', message: "This is NovaGift's own distribution address, which pays the gifts. Enter the address of your own Stellar wallet." });
        break;
      case 'code_already_used':
        res
          .status(400)
          .json({ error: 'code_already_used', message: 'This QR code has already been claimed' });
        break;
      case 'code_reserved':
        res.status(409).json({ error: 'code_reserved', message: 'This ticket is held by a saved spot' });
        break;
      case 'budget_exhausted':
        res.status(400).json({ error: 'budget_exhausted', message: "This event's funded budget is used up" });
        break;
      case 'event_inactive':
        res.status(400).json({ error: 'event_inactive', message: 'Event is not currently active' });
        break;
      case 'project_inactive':
        res.status(400).json({ error: 'project_inactive', message: 'Project is not active' });
        break;
      case 'pool_exhausted':
        res
          .status(400)
          .json({ error: 'pool_exhausted', message: 'No more claims available for this event' });
        break;
      case 'wallet_mismatch':
        res.status(403).json({
          error: 'wallet_mismatch',
          message: 'This QR code is assigned to a different wallet',
        });
        break;
      case 'contact_wallet_missing':
        res.status(403).json({
          error: 'contact_wallet_missing',
          message: 'This QR code is assigned to a guest whose wallet is not on record, so it cannot be claimed',
        });
        break;
      // wallet_not_activated is handled outside the catch block (after validation transaction)
      default:
        console.error('Claim error:', failureSummary(error));
        res.status(500).json(INTERNAL_ERROR);
    }
  }
});

/**
 * Get projects list
 * GET /api/qr/projects
 */
router.get('/projects', requireAuth, async (req: Request, res: Response) => {
  try {
    // Filter by owner if not admin
    const where = req.auth?.role === 'admin'
      ? {} // Admin sees all projects
      : { ownerWallet: req.auth?.wallet }; // Users see only their projects

    const projects = await prisma.project.findMany({
      where,
      include: {
        qrEvent: {
          include: {
            _count: {
              select: { codes: true },
            },
          },
        },
        // Count only (no recipient PII) for the list's Recipients column
        _count: {
          select: { recipients: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // The list carries counts only, so the server adds what the project page knows: expired and
    // confirmed gifts (Standard), and valid saved spots and the window status (QR events, by the
    // server's own clock, which the simulator may have moved).
    const at = now();
    const standardIds = projects.filter((p) => p.kind !== 'QR_EVENT').map((p) => p.id);
    const eventIds = projects.filter((p) => p.kind === 'QR_EVENT' && p.qrEvent).map((p) => p.id);
    const [expired, paid, saved] = await Promise.all([
      expiredGiftCounts(standardIds, at),
      paidGiftCounts(standardIds),
      savedSpotCounts(eventIds, at),
    ]);
    const covered = await coveredProjects(projects);
    const rows = projects.map((p) => {
      const paidFor = p.status === 'DRAFT' || p.status === 'FUNDED' ? covered.has(p.id) : undefined;
      if (p.kind !== 'QR_EVENT') return { ...serializeProject(p), paidFor, expiredGifts: expired.get(p.id) ?? 0, paidGifts: paid.get(p.id) ?? 0 };
      if (!p.qrEvent) return { ...serializeProject(p), paidFor };
      const e = p.qrEvent;
      const windowStatus = getEventWindowStatus(at, e.startAt, e.endAt, e.graceMinutes, e.redemptionEndsAt, p.status).status;
      return { ...serializeProject(p), paidFor, savedSpots: saved.get(p.id) ?? 0, windowStatus };
    });
    res.json({ projects: rows, newWalletMinAtomic: newWalletMinAtomic().toString() });
  } catch (error) {
    console.error('Projects fetch error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * Get project details with QR event data and ClaimPass stats
 * GET /api/qr/projects/:id
 */
router.get('/projects/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.id;

    if (!(await guardProject(projectId, req, res))) return;

    const at = now();

    // Expire stale passes before computing stats for accurate counts
    await expirePasses(prisma, at, projectId);

    // SECURITY: Do NOT include claimPasses with PII (email, tokenHash, walletAddress)
    // Use aggregated stats only
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: {
        recipients: {
          orderBy: { createdAt: 'desc' },
          include: { claimPass: { select: { id: true, status: true, expiresAt: true, redeemedAt: true, walletAddress: true } } },
        },
        qrEvent: {
          include: {
            codes: {
              // Oldest first: a ticket keeps its number (its place here) when more are made. Ids grow with time.
              orderBy: { id: 'asc' },
            },
          },
        },
        // NO claimPasses include - PII protection
      },
    });

    if (!project) {
      res.status(404).json({ error: 'project_not_found', message: 'Project not found' });
      return;
    }

    // Compute ClaimPass stats via aggregate queries (no PII exposed)
    const [issuedStats, redeemedCount, expiredCount, totalCount] = await Promise.all([
      prisma.claimPass.aggregate({
        where: { projectId, status: 'ISSUED' },
        _count: true,
        _sum: { reservedAmount: true },
      }),
      prisma.claimPass.count({ where: { projectId, status: 'REDEEMED' } }),
      prisma.claimPass.count({ where: { projectId, status: 'EXPIRED' } }),
      prisma.claimPass.count({ where: { projectId } }),
    ]);

    const claimPassStats = {
      issued: issuedStats._count,
      redeemed: redeemedCount,
      expired: expiredCount,
      total: totalCount,
      reservedAmount: Number(issuedStats._sum.reservedAmount ?? 0),
    };

    // Compute window status if QR event exists
    let windowStatus = null;
    if (project.qrEvent) {
      windowStatus = getEventWindowStatus(
        at,
        project.qrEvent.startAt,
        project.qrEvent.endAt,
        project.qrEvent.graceMinutes,
        project.qrEvent.redemptionEndsAt,
        project.status
      );
    }
    const funding = project.qrEvent ? await ownerFunding(prisma, project, project.qrEvent, req.auth?.wallet) : null;
    if (funding && ('conversion' in funding || 'usdcHistory' in funding)) res.set('Cache-Control', 'private, no-store');
    const recipients = await recipientRows(project.recipients);

    res.json({
      project: { ...serializeProject(project), recipients },
      claimPassStats,
      windowStatus,
      funding,
      newWalletMinAtomic: newWalletMinAtomic().toString(),
    });
  } catch (error) {
    console.error('Project fetch error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * Activate a QR project
 * POST /api/qr/projects/:id/activate
 */
// ---------------------------------------------------------------------------
// Draft edits and clean-up (the wizard renames a draft, or removes the one it
// left behind when event creation failed). Both lock the project and event
// rows first, so no deposit, claim or send can land while they decide.
// ---------------------------------------------------------------------------
const PROJECT_LOCK_REASONS = {
  not_draft: 'It is no longer a draft: it has been activated, sent or ended.',
  funded: 'A deposit is recorded for it.',
  payouts_recorded: 'It has payouts on record.',
  tickets_used: 'One of its tickets has been claimed or reserved.',
  gifts_sent: 'Gifts or ticket invites from it have already been sent.',
  deposit_found: 'A payment carrying its deposit memo is on the ledger.',
  deposits_unverified: 'Its payment history could not be read far enough back to be sure nothing was paid.',
  payment_in_progress: 'A payment for it may still be on its way; try again in a few minutes.',
  has_money_history: 'A payment for it reached the ledger.',
} as const;
type ProjectLockReason = keyof typeof PROJECT_LOCK_REASONS;

/** Locks a project and its event, then says why it is past editing; null reason: still a bare draft. */
async function lockDraft(tx: Prisma.TransactionClient, projectId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
  if (rows.length === 0) return null;
  await tx.$queryRaw`SELECT id FROM "QrEvent" WHERE "projectId" = ${projectId} FOR UPDATE`;
  const project = await tx.project.findUnique({
    where: { id: projectId },
    include: { qrEvent: { include: { _count: { select: { deposits: true } } } }, _count: { select: { claimPasses: true } } },
  });
  if (!project) return null;
  return { project, event: project.qrEvent, reason: await draftBlocker(tx, project) };
}

async function draftBlocker(
  tx: Prisma.TransactionClient,
  project: Project & {
    qrEvent: (QrEvent & { _count: { deposits: number } }) | null;
    _count: { claimPasses: number };
  }
): Promise<ProjectLockReason | null> {
  if (project.status !== 'DRAFT') return 'not_draft';
  const event = project.qrEvent;
  if (event && (event.fundedAtomic > 0n || event._count.deposits > 0)) return 'funded';
  const payouts = await tx.outbox.count({
    where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: project.id } },
  });
  if (payouts > 0) return 'payouts_recorded';
  if (event && (await tx.qrCode.count({ where: { eventId: event.id, status: { not: 'ACTIVE' } } })) > 0) {
    return 'tickets_used';
  }
  if (project._count.claimPasses > 0) return 'gifts_sent';
  const sentRecipients = await tx.recipient.count({
    where: { projectId: project.id, OR: [{ status: { not: 'DRAFT' } }, { claimPassId: { not: null } }] },
  });
  if (sentRecipients > 0) return 'gifts_sent';
  if (event) {
    // Ticket invites are keyed qr_invite:<ticket id>:<email>.
    const [{ invites }] = await tx.$queryRaw<{ invites: bigint }[]>`
      SELECT count(*)::bigint AS invites FROM "Outbox" o
      JOIN "QrCode" c ON o."dedupeKey" LIKE 'qr_invite:' || c.id || ':%'
      WHERE c."eventId" = ${event.id}`;
    if (BigInt(invites) > 0n) return 'gifts_sent';
  }
  return null;
}

const UpdateProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    budget: z.string().regex(/^\d+(\.\d{1,7})?$/, 'Invalid budget format').optional(),
  })
  .refine((body) => body.name !== undefined || body.budget !== undefined, 'Send a name or a budget to change');

/**
 * Rename a draft or change its budget
 * PATCH /api/qr/projects/:id
 */
router.patch('/projects/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const body = UpdateProjectSchema.parse(req.body);
    const projectId = req.params.id;
    if (!(await guardProject(projectId, req, res))) return;
    const outcome = await withTx(async (tx) => {
      const draft = await lockDraft(tx, projectId);
      if (!draft) return { status: 404 as const };
      if (draft.reason) return { status: 409 as const, reason: draft.reason };
      if (body.budget !== undefined && draft.event) {
        const needed = BigInt(draft.event.poolSize) * draft.event.amountAtomic;
        if (toAtomic(body.budget) < needed) return { status: 400 as const, needed };
      }
      const project = await tx.project.update({
        where: { id: projectId },
        data: { ...(body.name !== undefined ? { name: body.name } : {}), ...(body.budget !== undefined ? { budget: body.budget } : {}) },
      });
      return { status: 200 as const, project };
    });
    if (outcome.status === 404) {
      res.status(404).json({ error: 'project_not_found', message: 'Project not found' });
    } else if (outcome.status === 409) {
      res.status(409).json({
        error: 'project_not_editable',
        reason: outcome.reason,
        message: `This project can no longer be edited. ${PROJECT_LOCK_REASONS[outcome.reason]}`,
      });
    } else if (outcome.status === 400) {
      res.status(400).json({
        error: 'budget_exceeded',
        message: `The event needs ${fromAtomic(outcome.needed)} XLM (pool size times gift amount), so the budget cannot be lower`,
      });
    } else {
      res.json({ project: outcome.project });
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json(validationFailed(error));
      return;
    }
    console.error('Project update error:', error instanceof Error ? error.message : String(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * Delete a draft that was never funded or sent, with its unsent tickets,
 * recipients and unfunded event ledger row
 * DELETE /api/qr/projects/:id
 */
router.delete('/projects/:id', requireAuth, deleteLimiter as any, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.id;
    if (!(await guardProject(projectId, req, res))) return;
    // Never delete a project whose memo might hold money: look on the ledger first (fail closed).
    const { reason: paid, checkedMemo } = await depositCheckBeforeDelete(projectId);
    if (paid) {
      res.status(409).json({
        error: 'project_not_deletable',
        reason: paid,
        message: `This project cannot be deleted. ${PROJECT_LOCK_REASONS[paid]}`,
      });
      return;
    }
    const outcome = await withTx(async (tx) => {
      const draft = await lockDraft(tx, projectId);
      if (!draft) return { status: 404 as const };
      if (draft.reason) return { status: 409 as const, reason: draft.reason };
      if (draft.event?.depositMemo && draft.event.depositMemo !== checkedMemo) {
        if (!distributionAddress()) throw new DistributionNotConfigured();
        return { status: 409 as const, reason: 'deposits_unverified' as const };
      }
      if (draft.event) {
        // A deposit reservation keeps its event row; only ones that expired (nothing moved) go with the draft.
        const held = await clearReservationsForDelete(tx, draft.event.id);
        if (held) return { status: 409 as const, reason: held };
        await tx.qrCode.deleteMany({ where: { eventId: draft.event.id } });
        await tx.qrEvent.delete({ where: { id: draft.event.id } });
      }
      await tx.recipient.deleteMany({ where: { projectId } });
      await tx.project.delete({ where: { id: projectId } });
      return { status: 200 as const };
    });
    if (outcome.status === 404) {
      res.status(404).json({ error: 'project_not_found', message: 'Project not found' });
    } else if (outcome.status === 409) {
      res.status(409).json({
        error: 'project_not_deletable',
        reason: outcome.reason,
        message: `This project cannot be deleted. ${PROJECT_LOCK_REASONS[outcome.reason]}`,
      });
    } else {
      res.json({ deleted: true, projectId });
    }
  } catch (error) {
    if (error instanceof DistributionNotConfigured) {
      res.status(503).json({ error: 'distribution_not_configured', message: 'Deposits are not enabled on this server' });
      return;
    }
    if (error instanceof ScanThrottled) {
      scanThrottled(res, error.retryAfterSeconds);
      return;
    }
    if (error instanceof HorizonUnavailableError) {
      res.status(502).json({
        error: 'horizon_unavailable',
        message: 'Could not check the Stellar network for a payment to this project, so it was not deleted. Try again shortly.',
      });
      return;
    }
    console.error('Project delete error:', error instanceof Error ? error.message : String(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

class DistributionNotConfigured extends Error {}

/**
 * Looks for payments carrying the project's deposit memo before a delete, and
 * records any valid one that was never posted. A project whose ledger memo was
 * never issued needs no look. Otherwise the destination must be known.
 * Throws HorizonUnavailableError when the ledger cannot be read.
 */
async function depositCheckBeforeDelete(projectId: string): Promise<{ reason: ProjectLockReason | null; checkedMemo?: string }> {
  const project = await prisma.project.findUnique({ where: { id: projectId }, include: { qrEvent: true } });
  const event = project?.qrEvent;
  if (!project || !event?.depositMemo) return { reason: null };
  // Not a draft, or already funded: the draft check refuses it without a ledger read.
  if (project.status !== 'DRAFT' || BigInt(event.fundedAtomic) > 0n) return { reason: null };
  const destination = distributionAddress();
  if (!destination) throw new DistributionNotConfigured();
  // The same per-project window as the scan endpoint: a delete never reads the ledger more often.
  const wait = scanWaitSeconds(projectId);
  if (wait > 0) throw new ScanThrottled(wait);
  lastScanAt.set(projectId, Date.now());
  // A payment prepared for it may have been paid, have failed or have run out of time since: the ledger says which.
  await settleProjectReservations(prisma, { eventId: event.id, distributionAddress: destination });
  const scan = await scanDeposits(prisma, {
    eventId: event.id,
    memo: event.depositMemo,
    ownerWallet: project.ownerWallet,
    since: project.createdAt,
    distributionAddress: destination,
  });
  if (scan.found > scan.refused) return { reason: 'funded' }; // valid deposits, recorded now or before
  if (scan.found > 0) return { reason: 'deposit_found' }; // money under the memo the rules refuse: keep the memo alive
  if (!scan.complete) return { reason: 'deposits_unverified' };
  return { reason: null, checkedMemo: event.depositMemo };
}

router.post('/projects/:id/activate', requireAuth, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.id;

    if (!(await guardProject(projectId, req, res))) return;

    // Fetch project with QR event
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: { qrEvent: true },
    });

    if (!project) {
      res.status(404).json({ error: 'project_not_found', message: 'Project not found' });
      return;
    }

    // Verify it's a QR_EVENT project
    if (project.kind !== 'QR_EVENT' || !project.qrEvent) {
      res.status(400).json({ error: 'not_qr_event', message: 'This project is not a QR event' });
      return;
    }

    // Idempotent: if already ACTIVE, return current project
    if (project.status === 'ACTIVE') {
      res.json({ project: serializeProject(project) });
      return;
    }
    // An ended event may have refunded its unspent funds; it never goes live again.
    if (project.status === 'ENDED') {
      res.status(409).json({ error: 'project_ended', message: 'This event has ended' });
      return;
    }

    // Read funding (including the network float) before the conditional write.
    const funding = await loadFunding(prisma, project.qrEvent.id);
    if (!funding.isFullyFunded) {
      res.status(409).json({
        error: 'funding_required',
        message: `Deposit ${fromAtomic(BigInt(funding.shortfallAtomic))} XLM more to activate this event`,
        funding,
      });
      return;
    }

    // Another tab can activate or end the event while funding is loading.
    const updated = await prisma.project.update({
      where: { id: projectId, status: project.status },
      data: { status: 'ACTIVE' },
      include: { qrEvent: true },
    }).catch((error: unknown) => {
      if ((error as { code?: string } | null)?.code !== 'P2025') throw error;
      return prisma.project.findUnique({ where: { id: projectId }, include: { qrEvent: true } });
    });
    if (!updated) {
      res.status(404).json({ error: 'project_not_found', message: 'Project not found' });
      return;
    }
    if (updated.status !== 'ACTIVE') {
      res.status(409).json(updated.status === 'ENDED'
        ? { error: 'project_ended', message: 'This event has ended' }
        : { error: 'project_changed', message: 'The project changed. Refresh before activating it.' });
      return;
    }
    res.json({ project: serializeProject(updated) });
  } catch (error) {
    console.error('Project activation error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * End a QR event: no new claims or saved spots; passes already issued stay
 * redeemable until they expire. Idempotent.
 * POST /api/qr/projects/:id/end
 */
router.post('/projects/:id/end', requireAuth, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.id;
    if (!(await guardProject(projectId, req, res))) return;
    const project = await prisma.project.findUnique({ where: { id: projectId }, include: { qrEvent: true } });
    if (!project) {
      res.status(404).json({ error: 'project_not_found', message: 'Project not found' });
      return;
    }
    if (project.kind !== 'QR_EVENT') {
      res.status(400).json({ error: 'not_qr_event', message: 'Only a QR event can be ended' });
      return;
    }
    const ended =
      project.status === 'ENDED'
        ? project
        : await prisma.project.update({ where: { id: projectId }, data: { status: 'ENDED' }, include: { qrEvent: true } });
    res.json({ project: serializeProject(ended) });
  } catch (error) {
    console.error('Project end error:', error instanceof Error ? error.message : String(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

class RefundRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

/**
 * The host's wallet, checked on the ledger, as the destination of a refund.
 * A refund is a plain payment, which needs an existing account.
 */
async function refundDestination(project: Project): Promise<string> {
  const owner = project.ownerWallet;
  if (!owner) throw new RefundRefused(400, 'owner_wallet_missing', 'This project has no owner wallet to refund to');
  const account = await horizonGet<DestinationAccount>(`/accounts/${owner}`);
  if (!account) throw new RefundRefused(400, 'owner_account_missing', 'The owner wallet does not exist on the network yet');
  // Said before anything is set aside: the payment itself carries no memo, so it would be signed and never arrive.
  if (account.data?.[MEMO_REQUIRED_KEY] === MEMO_REQUIRED_VALUE) {
    throw new RefundRefused(400, 'owner_wallet_requires_memo', 'The owner wallet only accepts payments with a memo, so a refund cannot reach it');
  }
  return owner;
}

/**
 * Send an event's unspent funds (available + excess) back to the host's wallet,
 * through the same payout worker and reconciliation as every gift.
 * POST /api/qr/projects/:id/refund
 */
router.post('/projects/:id/refund', requireAuth, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.id;
    if (!(await guardProject(projectId, req, res))) return;
    const project = await prisma.project.findUnique({ where: { id: projectId }, include: { qrEvent: true } });
    if (!project) {
      res.status(404).json({ error: 'project_not_found', message: 'Project not found' });
      return;
    }
    const event = project.qrEvent;
    if (!event) throw new RefundRefused(409, 'nothing_to_refund', 'Nothing has been deposited for this project');
    // A live QR event may still pay guests at any moment; a STANDARD project's gifts are reserved per pass.
    if (project.kind !== 'STANDARD' && project.status !== 'ENDED') {
      throw new RefundRefused(409, 'project_still_active', 'End the event before taking its unspent funds back');
    }
    const expected = z.string().regex(/^(0|[1-9]\d*)$/).optional().safeParse(req.body?.expectedRefundAtomic);
    if (!expected.success) {
      throw new RefundRefused(400, 'invalid_refund_amount', 'Use a whole number of stroops as a string.');
    }
    const destination = await refundDestination(project);

    const job = await withTx(async (tx) => {
      const amount = await reserveRefund(tx, event.id, now(), expected.data);
      if (amount <= 0n) throw new RefundRefused(409, 'nothing_to_refund', 'There are no unspent funds to refund');
      const payload: PayoutPayload = {
        recipient: destination,
        amount: fromAtomic(amount),
        amountAtomic: amount.toString(),
        assetCode: 'XLM',
        claimId: event.id,
        projectId,
        eventId: event.id,
        sponsorType: 'REFUND',
      };
      return tx.outbox.create({
        data: {
          type: 'QR_PAYOUT',
          payload: payload as unknown as Prisma.InputJsonValue,
          dedupeKey: `refund:${event.id}:${crypto.randomUUID()}`,
          runAfter: new Date(),
        },
      });
    });

    res.json({
      refundAtomic: (job.payload as unknown as PayoutPayload).amountAtomic,
      payout: serializePayout(job, networkPassphrase()),
      funding: await loadFunding(prisma, event.id),
    });
  } catch (error) {
    if (error instanceof RefundAmountChanged) {
      res.status(409).json({
        error: 'refund_amount_changed', currentRefundAtomic: error.currentRefundAtomic,
        message: 'The amount available to take back has changed. Review it and confirm again.',
      });
      return;
    }
    if (error instanceof RefundRefused) {
      res.status(error.status).json({ error: error.code, message: error.message });
      return;
    }
    if (error instanceof HorizonUnavailableError) {
      res.status(503).json({ error: 'horizon_unavailable', message: 'Could not check the owner wallet on the Stellar network; try again' });
      return;
    }
    console.error('Refund error:', error instanceof Error ? error.message : String(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * Funding status and deposit instructions for a QR event
 * GET /api/qr/projects/:id/funding
 */
router.get('/projects/:id/funding', requireAuth, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.id;
    if (!(await guardProject(projectId, req, res))) return;
    const event = await prisma.qrEvent.findUnique({ where: { projectId }, include: { project: true } });
    if (!event) {
      res.status(400).json({ error: 'not_qr_event', message: 'Create the event before funding it' });
      return;
    }
    const funding = await ownerFunding(prisma, event.project, event, req.auth?.wallet);
    if ('conversion' in funding || 'usdcHistory' in funding) res.set('Cache-Control', 'private, no-store');
    res.json({ funding });
  } catch (error) {
    console.error('Funding fetch error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * Record a host deposit after verifying it on Horizon
 * POST /api/qr/projects/:id/deposits  { txHash }
 *
 * Fails closed: when Horizon cannot be asked, nothing is recorded (502).
 */
router.post('/projects/:id/deposits', requireAuth, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.id;
    if (!(await guardProject(projectId, req, res))) return;
    const parsed = DepositSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_tx_hash', message: 'Send the 64-character transaction hash' });
      return;
    }
    const txHash = parsed.data.txHash.toLowerCase();

    const project = await prisma.project.findUnique({ where: { id: projectId }, include: { qrEvent: true } });
    if (!project?.qrEvent) {
      res.status(400).json({ error: 'not_qr_event', message: 'Create the event before funding it' });
      return;
    }
    const eventId = project.qrEvent.id;
    const destination = distributionAddress();
    if (!destination) {
      res.status(503).json({ error: 'distribution_not_configured', message: 'Deposits are not enabled on this server' });
      return;
    }

    const respond = async (deposit: EventDeposit, alreadyRecorded: boolean) =>
      res.json({
        deposit: serializeDeposit(deposit, networkPassphrase()),
        funding: await loadFunding(prisma, eventId),
        alreadyRecorded,
      });
    const refuseReuse = () =>
      res.status(409).json({ error: 'deposit_already_used', message: 'That deposit already funds another event' });

    // A replay needs no network round trip.
    const prior = await prisma.eventDeposit.findUnique({ where: { txHash } });
    if (prior) {
      if (prior.eventId === eventId) await respond(prior, true);
      else refuseReuse();
      return;
    }

    const record = await horizonGet<HorizonTransactionRecord>(`/transactions/${txHash}`);
    if (!record) {
      res.status(404).json({ error: 'deposit_not_found', message: 'That transaction is not on the ledger yet; try again shortly' });
      return;
    }
    const verdict = verifyDeposit(record, {
      networkPassphrase: networkPassphrase(),
      distributionAddress: destination,
      ownerWallet: project.ownerWallet,
      memo: await ensureDepositMemo(prisma, eventId),
    });
    if (!verdict.ok) {
      res.status(422).json({ error: verdict.error, message: DEPOSIT_ERROR_MESSAGES[verdict.error] });
      return;
    }

    try {
      const { deposit, alreadyRecorded } = await recordDeposit(prisma, eventId, verdict.deposit);
      await respond(deposit, alreadyRecorded);
    } catch (error) {
      // Another request recorded the same deposit first (unique txHash).
      const lostRace =
        (error instanceof Error && error.message === 'deposit_already_used') ||
        (error as { code?: unknown } | null)?.code === 'P2002';
      if (!lostRace) throw error;
      const winner = await prisma.eventDeposit.findUnique({ where: { txHash: verdict.deposit.txHash } });
      if (winner?.eventId === eventId) await respond(winner, true);
      else refuseReuse();
    }
  } catch (error) {
    if (error instanceof HorizonUnavailableError) {
      res.status(502).json({ error: 'horizon_unavailable', message: 'Could not reach the Stellar network; nothing was recorded' });
      return;
    }
    console.error('Deposit error:', error instanceof Error ? error.message : String(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * Find and record deposits that reached the ledger but were never posted (the
 * browser lost the hash, or the record call failed after paying).
 * POST /api/qr/projects/:id/deposits/scan -> { recorded, found, refused, complete, funding }
 *
 * One bounded Horizon read per scan, at most one scan per project every 15 seconds.
 */
router.post('/projects/:id/deposits/scan', requireAuth, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.id;
    if (!(await guardProject(projectId, req, res))) return;
    const project = await prisma.project.findUnique({ where: { id: projectId }, include: { qrEvent: true } });
    if (!project?.qrEvent) {
      res.status(400).json({ error: 'not_qr_event', message: 'Prepare the project for funding first' });
      return;
    }
    const destination = distributionAddress();
    if (!destination) {
      res.status(503).json({ error: 'distribution_not_configured', message: 'Deposits are not enabled on this server' });
      return;
    }
    const wait = scanWaitSeconds(projectId);
    if (wait > 0) {
      scanThrottled(res, wait);
      return;
    }
    lastScanAt.set(projectId, Date.now());
    const eventId = project.qrEvent.id;
    const scan = await scanDeposits(prisma, {
      eventId,
      memo: await ensureDepositMemo(prisma, eventId),
      ownerWallet: project.ownerWallet,
      since: project.createdAt,
      distributionAddress: destination,
    });
    res.json({ ...scan, funding: await loadFunding(prisma, eventId) });
  } catch (error) {
    if (error instanceof HorizonUnavailableError) {
      res.status(502).json({ error: 'horizon_unavailable', message: 'Could not read the Stellar network; nothing was recorded' });
      return;
    }
    console.error('Deposit scan error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * Email a guest the link to one ticket
 * POST /api/qr/events/:id/invites  { email, codeId }
 *
 * The link is the same ticket URL the QR encodes, so opening it reserves
 * nothing and moves no funds; the guest still has to confirm on the claim page.
 */
router.post('/events/:id/invites', requireAuth, async (req: Request, res: Response) => {
  try {
    const body = InviteSchema.parse(req.body);
    const email = normalizeEmail(body.email);
    const event = await prisma.qrEvent.findUnique({ where: { id: req.params.id }, include: { project: true } });
    if (!event) {
      res.status(404).json({ error: 'event_not_found', message: 'Event not found' });
      return;
    }
    if (!(await guardProject(event.projectId, req, res))) return;
    if (event.project.status === 'ENDED') {
      res.status(409).json(PROJECT_ENDED);
      return;
    }
    if (now() > event.endAt) {
      res.status(409).json(EVENT_OVER);
      return;
    }
    const code = await prisma.qrCode.findFirst({ where: { id: body.codeId, eventId: event.id } });
    if (!code) {
      res.status(404).json({ error: 'code_not_found', message: 'Ticket not found' });
      return;
    }
    if (code.status === 'RESERVED') {
      res.status(409).json({ error: 'code_reserved', message: 'This ticket is held by a saved spot' });
      return;
    }
    if (code.status !== 'ACTIVE') {
      res.status(409).json({ error: 'code_used', message: 'This ticket has already been used' });
      return;
    }
    // On an ASSIGNED event, assignedContact names the contact whose wallet a claim
    // must match; an invite must never loosen that lock by overwriting it.
    const assigned = event.eventType === 'ASSIGNED';
    if (assigned && code.assignedContact) {
      res.status(409).json({ error: 'code_assigned', message: 'This ticket is assigned to a contact and cannot be sent to another address' });
      return;
    }
    // No ticket of an Assigned event is emailed: there assignedContact holds a contact id, so the invite could
    // not record the address, and one ticket could be sent to several people.
    if (assigned) {
      res.status(409).json({ error: 'assigned_event_no_invites', message: 'Tickets of an Assigned event cannot be emailed' });
      return;
    }

    const invite = renderInviteEmail({
      eventName: event.project.name,
      amount: fromAtomic(event.amountAtomic),
      assetCode: event.project.assetCode,
      ticketUrl: `${env.QR_BASE_URL}/qr-claim?code=${code.code}`,
      startsAt: event.startAt,
      endsAt: event.endAt,
      timeZone: event.timeZone,
      referenceId: code.id,
    });
    const dedupeKey = `qr_invite:${code.id}:${email}`;
    await withTx(async (tx) => {
      // One ticket, one address: a second address would get the same claim link. Conditional, so two sends to
      // different addresses cannot both take the ticket, and a ticket used or held since the read above is not
      // emailed; the same address again changes nothing. A ticket handed out as a file (exportedAt) is emailed
      // only when the host confirms it was not given to anyone: the handout statement and this write decide on
      // the same row, so one ticket is never both a file and an email.
      const addressed = await tx.qrCode.updateMany({
        where: {
          id: code.id,
          status: 'ACTIVE',
          // exportedAt applies only to taking a ticket nobody was sent; the address it went to matches as it is.
          OR: [{ assignedContact: null, ...(body.allowExported ? {} : { exportedAt: null }) }, { assignedContact: email }],
        },
        data: { assignedContact: email },
      });
      if (addressed.count === 0) {
        const current = await tx.qrCode.findUnique({ where: { id: code.id }, select: { status: true, assignedContact: true, exportedAt: true } });
        if (current?.status === 'RESERVED') throw new Error('code_reserved');
        if (current?.status !== 'ACTIVE') throw new Error('code_used');
        if (current.assignedContact !== null && current.assignedContact !== email) throw new Error('ticket_already_invited');
        if (current.exportedAt !== null && !body.allowExported) throw new Error('ticket_already_exported');
        throw new Error('ticket_already_invited');
      }
      // One email per ticket and address, however often the host clicks send.
      await tx.outbox.upsert({
        where: { dedupeKey },
        update: {},
        create: {
          type: 'EMAIL_SEND',
          payload: { template: 'studio_invite', to: email, data: invite },
          dedupeKey,
          runAfter: new Date(),
        },
      });
    });
    res.json({ invited: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json(validationFailed(error));
      return;
    }
    if (error instanceof Error && error.message === 'code_reserved') {
      res.status(409).json({ error: 'code_reserved', message: 'This ticket is held by a saved spot' });
      return;
    }
    if (error instanceof Error && error.message === 'code_used') {
      res.status(409).json({ error: 'code_used', message: 'This ticket has already been used' });
      return;
    }
    if (error instanceof Error && error.message === 'ticket_already_invited') {
      res.status(409).json({
        error: 'ticket_already_invited',
        message: 'This ticket was already emailed to a different address. Choose a ticket that has not been sent yet.',
      });
      return;
    }
    if (error instanceof Error && error.message === 'ticket_already_exported') {
      res.status(409).json({
        error: 'ticket_already_exported',
        message: "This ticket was already exported, so it may be in someone else's hands",
      });
      return;
    }
    console.error('Invite error:', error instanceof Error ? error.message : String(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * Hand tickets out as files: Studio calls this before any PNG, CSV or copied link.
 * POST /api/qr/events/:id/handouts { codeIds? } -> { codes: [{ id, code, exportedAt }] }
 *
 * One statement marks and returns exactly the tickets the host may put in a file: this event's
 * ACTIVE tickets that are not emailed (no assignedContact), within codeIds when given. On an Assigned
 * event every ACTIVE ticket qualifies: assignedContact there binds a contact's wallet, and its tickets
 * are never emailed.
 * The invite route's conditional write then refuses those tickets unless allowExported, and this
 * statement skips a ticket an invite took first, so one ticket is never both a file and an email.
 * Exporting again returns the same tickets with their first exportedAt.
 */
router.post('/events/:id/handouts', requireAuth, async (req: Request, res: Response) => {
  try {
    const body = HandoutSchema.parse(req.body ?? {});
    const event = await prisma.qrEvent.findUnique({ where: { id: req.params.id }, select: { id: true, projectId: true, eventType: true } });
    if (!event) {
      res.status(404).json({ error: 'event_not_found', message: 'Event not found' });
      return;
    }
    if (!(await guardProject(event.projectId, req, res))) return;
    // On an Assigned event assignedContact names the contact whose wallet a claim must match, and such
    // tickets are never emailed: the host hands each guest their QR ticket, so it is handed out as it is.
    const assigned = event.eventType === 'ASSIGNED';
    // An ISO instant with its zone, stored as the UTC wall time Prisma uses for DateTime columns.
    const at = now().toISOString();
    const only = body.codeIds ?? null;
    const codes = await prisma.$queryRaw<Array<{ id: string; code: string; exportedAt: Date }>>`
      UPDATE "QrCode" SET "exportedAt" = COALESCE("exportedAt", ${at}::timestamptz AT TIME ZONE 'UTC')
      WHERE "eventId" = ${event.id} AND "status" = 'ACTIVE' AND (${assigned}::boolean OR "assignedContact" IS NULL)
        AND (${only}::text[] IS NULL OR "id" = ANY(${only}::text[]))
      RETURNING "id", "code", "exportedAt"`;
    codes.sort((a, b) => b.id.localeCompare(a.id)); // the project page's order
    res.json({ codes: codes.map((c) => ({ id: c.id, code: c.code, exportedAt: c.exportedAt.toISOString() })) });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json(validationFailed(error));
      return;
    }
    console.error('Handout error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

// ============================================================================
// ClaimPass Routes (Save My Spot)
// ============================================================================

// Save My Spot answers when the email with the pass's link could not be sent (the spot is undone first).
const SPOT_EMAIL_NOT_SENT = 'We could not send the email, so your spot was not saved. Check the address and try again.';
const SPOT_EMAIL_TIMED_OUT =
  'The email service did not answer in time, so your spot was not saved. If an email arrives anyway, its link will not work. Please try again.';
const SPOT_EMAIL_UNDO_FAILED = 'We could not send the email, and the spot could not be released. Please ask the host for help.';
const SPOT_EMAIL_ENDED = 'We could not send the email, and this spot has since ended. Ask the host if you need help.';
const SPOT_EMAIL_REPLACED =
  'Your spot is saved, but the link in this first email does not work any more: the host has made you a newer one. If no link that you receive opens your spot, ask the host for help.';

/**
 * Undoes a saved spot whose email could not be sent, so the guest is never told to check an inbox for a link
 * they did not get, and nothing stays held until the pass expires. Lock order as in claim and redeem: the event
 * row first (lockEventForSpend), then the pass, then its ticket. Only a pass still ISSUED under the link that was
 * not sent (tokenHash) is deleted: a redemption that committed meanwhile is never touched, a host's revoke has
 * already released the spot, and a spot whose link the host replaced meanwhile stays, with the newer link. The
 * pass's reminder link tokens go with it (cascade), also those of a reminder sent in those seconds; outbox jobs are
 * left alone, since the payout worker may hold one. Returns 'undone', or the pass's current status (null when it is gone) when there was nothing to undo.
 */
async function undoUnsentSpot(spot: { passId: string; qrCodeId: string; eventId: string }, tokenHash: string) {
  return withTx(async (tx) => {
    await lockEventForSpend(tx, spot.eventId);
    const removed = await tx.claimPass.deleteMany({ where: { id: spot.passId, status: 'ISSUED', tokenHash } });
    if (removed.count === 0) {
      const current = await tx.claimPass.findUnique({ where: { id: spot.passId }, select: { status: true } });
      return current?.status ?? null;
    }
    await tx.qrCode.updateMany({ where: { id: spot.qrCodeId, status: 'RESERVED' }, data: { status: 'ACTIVE' } });
    return 'undone' as const;
  });
}

/**
 * Issue a ClaimPass (Save My Spot)
 * POST /api/qr/passes/issue
 *
 * - Only allowed during event window (NOT grace period)
 * - Reserves perClaimAmount from pool immediately
 * - One pass per (projectId + email)
 * - Sends email with claim link
 */
router.post('/passes/issue', claimPassLimiter as any, async (req: Request, res: Response) => {
  try {
    const body = IssueClaimPassSchema.parse(req.body);
    const at = now();
    const email = normalizeEmail(body.email);

    // Generate token and hash upfront (needed in transaction result)
    const rawToken = generateSecureToken();
    const tokenHash = hashToken(rawToken);

    // Perform all checks and create pass atomically
    const result = await withTx(async (tx) => {
      // The pass holds the ticket the guest scanned, so it must belong to this project.
      const qrCode = await tx.qrCode.findUnique({
        where: { code: body.code },
        include: { qrEvent: { include: { project: true } } },
      });
      if (!qrCode || qrCode.qrEvent.projectId !== body.projectId || !matchesTicket(res.locals.venueTicket, qrCode)) {
        throw new Error('code_not_found');
      }

      const event = qrCode.qrEvent;
      const project = event.project;
      if (project.kind !== 'QR_EVENT' || event.eventType === 'DIRECT') {
        throw new Error('not_qr_event');
      }
      // A ticket bound to a contact is claimed with that contact's wallet; a saved spot would let any email hold it.
      if (event.eventType === 'ASSIGNED' && qrCode.assignedContact) {
        throw new Error('code_bound_to_contact');
      }

      // Check if Save My Spot is allowed (event window only, NOT grace)
      const windowCheck = canIssueSaveMySpot(at, event.startAt, event.endAt);
      if (!windowCheck.allowed) {
        throw new Error(`window_closed:${windowCheck.reason}`);
      }

      if (project.status !== 'ACTIVE') {
        throw new Error('project_inactive');
      }

      // Check for existing pass
      const existingPass = await tx.claimPass.findUnique({
        where: { projectId_email: { projectId: body.projectId, email } },
      });

      // A bound gift (lib/bound-gift.ts) is never touched or described here, by its stored type: as for no such ticket.
      if (existingPass && isBoundGift(existingPass)) throw new Error('code_not_found');

      if (existingPass) {
        if (existingPass.status === 'REDEEMED') {
          throw new Error('already_redeemed');
        }
        // Released by the host or expired: that spot is over, so the guest is not told to check an inbox.
        if (existingPass.status === 'EXPIRED') {
          throw new Error('pass_ended');
        }
        throw new Error('pass_exists');
      }

      const lockedEvent = await lockOpenEvent(tx, {
        eventId: event.id, projectId: project.id, eventType: event.eventType,
        assetCode: project.assetCode, amountAtomic: event.amountAtomic,
      });
      await expirePasses(tx, now(), body.projectId);
      const ticket = await lockTicket(tx, qrCode.id, event.id, body.code);
      if (ticket?.status === 'RESERVED') throw new Error('code_reserved');
      if (ticket?.status !== 'ACTIVE') throw new Error('code_used');
      if (lockedEvent.eventType === 'ASSIGNED' && ticket.assignedContact) throw new Error('code_bound_to_contact');
      const bookedAt = now();
      const window = canIssueSaveMySpot(bookedAt, lockedEvent.startAt, lockedEvent.endAt);
      if (!window.allowed) throw new Error(`window_closed:${window.reason}`);

      if (lockedEvent.eventType === 'POOL') {
        const issuedPasses = await tx.claimPass.count({
          where: { projectId: body.projectId, status: 'ISSUED' },
        });
        if (lockedEvent.poolSize - lockedEvent.redeemed - issuedPasses <= 0) {
          throw new Error('pool_exhausted');
        }
      }

      // Take the ticket: ACTIVE -> RESERVED, exactly once.
      const reserved = await tx.qrCode.updateMany({
        where: { id: qrCode.id, status: 'ACTIVE' },
        data: { status: 'RESERVED' },
      });
      if (reserved.count === 0) {
        const current = await tx.qrCode.findUnique({ where: { id: qrCode.id }, select: { status: true } });
        throw new Error(current?.status === 'RESERVED' ? 'code_reserved' : 'code_used');
      }

      // The funded budget must cover what this pass will hold.
      await holdCapacity(tx, lockedEvent, event.amountAtomic, { at: bookedAt });

      const amount = fromAtomic(event.amountAtomic);
      // Use fallback for older events without redemptionEndsAt
      const expiresAt = effectiveRedemptionEndsAt(lockedEvent.endAt, lockedEvent.redemptionEndsAt, 5);

      const claimPass = await tx.claimPass.create({
        data: {
          projectId: body.projectId,
          email,
          tokenHash,
          status: 'ISSUED',
          reservedAmount: amount,
          expiresAt,
          qrCodeId: qrCode.id,
        },
      }).catch((error: unknown) => {
        // Two different tickets can pass the email lookup before either takes the event lock.
        const conflict = error as { code?: string; meta?: { target?: unknown } } | null;
        const target = conflict?.meta?.target;
        if (conflict?.code === 'P2002' && Array.isArray(target) && target.length === 2 &&
            target[0] === 'projectId' && target[1] === 'email') throw new Error('pass_exists');
        throw error;
      });

      return {
        passId: claimPass.id,
        qrCodeId: qrCode.id,
        eventId: event.id,
        projectName: project.name,
        assetCode: project.assetCode,
        amount,
        expiresAt,
        email,
        event: lockedEvent,
      };
    });

    try {
      await sendSpotSavedEmail({
        to: result.email,
        rawToken,
        passId: result.passId,
        projectName: result.projectName,
        amount: result.amount,
        assetCode: result.assetCode,
        expiresAt: result.expiresAt,
        event: result.event,
      });
    } catch (sendError) {
      // The guest has no link, so the spot is not saved: undo it before answering (see undoUnsentSpot).
      const timedOut = sendError instanceof Error && sendError.name === 'EmailTimeoutError';
      console.error('ClaimPass issue: the email was not sent:', failureSummary(sendError));
      let left: Awaited<ReturnType<typeof undoUnsentSpot>>;
      try {
        left = await undoUnsentSpot(result, tokenHash);
      } catch (undoError) {
        console.error('ClaimPass issue: the unsent spot could not be undone:', failureSummary(undoError));
        res.status(502).json({ error: 'email_not_sent', message: SPOT_EMAIL_UNDO_FAILED });
        return;
      }
      // The host released the spot meanwhile: it cannot be saved again, so the guest is not told to try again.
      if (left === 'EXPIRED') {
        res.status(502).json({ error: 'email_not_sent', message: SPOT_EMAIL_ENDED });
        return;
      }
      // The host sent a newer link meanwhile: the spot is held under that one, and trying again would be refused.
      if (left === 'ISSUED') {
        res.status(502).json({ error: 'email_not_sent', message: SPOT_EMAIL_REPLACED });
        return;
      }
      // Only a redemption that committed meanwhile (the guest had the link after all) is answered as saved.
      if (left !== 'REDEEMED') {
        res.status(502).json({ error: 'email_not_sent', message: timedOut ? SPOT_EMAIL_TIMED_OUT : SPOT_EMAIL_NOT_SENT });
        return;
      }
    }

    res.json({
      success: true,
      message: 'Claim Pass sent to your email',
      opensAt: collectableFrom(result.event, result.expiresAt, now())?.toISOString() ?? null,
      expiresAt: result.expiresAt.toISOString(),
      passId: result.passId,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json(validationFailed(error));
      return;
    }

    const errorMessage = error instanceof Error ? error.message : 'internal_server_error';

    // Handle window_closed with reason
    if (errorMessage.startsWith('window_closed:')) {
      const reason = errorMessage.substring('window_closed:'.length);
      res.status(400).json({ error: 'window_closed', message: reason });
      return;
    }

    switch (errorMessage) {
      case 'code_not_found':
        res.status(404).json({ error: 'code_not_found', message: 'Ticket not found for this event' });
        break;
      case 'code_reserved':
        res.status(409).json({ error: 'code_reserved', message: 'This ticket is already held by a saved spot' });
        break;
      case 'code_used':
        res.status(409).json({ error: 'code_used', message: 'This ticket has already been used' });
        break;
      case 'code_bound_to_contact':
        res.status(409).json({
          error: 'code_bound_to_contact',
          message: 'This ticket is set aside for a named guest, so its spot cannot be saved by email.',
        });
        break;
      case 'budget_exhausted':
        res.status(400).json({ error: 'budget_exhausted', message: "This event's funded budget is used up" });
        break;
      case 'not_qr_event':
        res.status(400).json({
          error: 'not_qr_event',
          message: 'Save My Spot is only available for QR Event projects',
        });
        break;
      case 'project_inactive':
        res.status(400).json({ error: 'project_inactive', message: 'Project is not active' });
        break;
      case 'already_redeemed':
        res.status(400).json({
          error: 'already_redeemed',
          message: 'A Claim Pass for this email has already been redeemed',
        });
        break;
      case 'pass_exists':
        res.status(400).json({
          error: 'pass_exists',
          message: 'A Claim Pass for this email already exists. Ask the host for a new link.',
        });
        break;
      case 'pass_ended':
        res.status(409).json({
          error: 'pass_ended',
          message: 'The spot saved for this email has ended and cannot be saved again for this event. Ask the host if you need help.',
        });
        break;
      case 'pool_exhausted':
        res.status(400).json({
          error: 'pool_exhausted',
          message: 'No more spots available for this event',
        });
        break;
      default:
        console.error('ClaimPass issue error:', failureSummary(error));
        res.status(500).json(INTERNAL_ERROR);
    }
  }
});

/**
 * Get ClaimPass status by token
 * GET /api/qr/passes/:token
 * IMPROVEMENT 6: Rate limited (30 req / 5 min per IP)
 * Bundle 3: Supports ClaimPassToken lookup with legacy fallback
 */
router.get('/passes/:token', privateResponse, rateLimiters.claimPassStatus, async (req: Request, res: Response) => {
  try {
    const rawToken = req.params.token;
    const tokenHash = hashToken(rawToken);

    // First, try to find ClaimPassToken (new reminder tokens)
    let claimPass = null;
    const claimPassToken = await prisma.claimPassToken.findUnique({
      where: { tokenHash },
      include: {
        claimPass: {
          include: {
            project: {
              include: { qrEvent: true, _count: { select: { recipients: true } } },
            },
          },
        },
      },
    });

    // A bound gift (lib/bound-gift.ts) is never served here, whatever value selected it: by its stored type, never by a
    // setting. Its answer is the one for a token that matches nothing, before any receipt or expiry sweep.
    if (claimPassToken && !isBoundGift(claimPassToken.claimPass)) {
      // A used link of a redeemed pass shows the receipt, so a refresh is not an error.
      if (claimPassToken.usedAt) {
        if (claimPassToken.claimPass.status === 'REDEEMED') {
          res.json(await passReceipt(claimPassToken.claimPass));
          return;
        }
        res.status(400).json({ error: 'token_used', message: 'This link has already been used' });
        return;
      }
      // The time of a reminder link is about collecting. Of a gift that was collected through another link it still shows the receipt.
      if (claimPassToken.expiresAt && now() > claimPassToken.expiresAt && claimPassToken.claimPass.status !== 'REDEEMED') {
        res.status(400).json({ error: 'token_expired', message: 'This link has expired' });
        return;
      }
      claimPass = claimPassToken.claimPass;
    } else {
      // Fallback to legacy ClaimPass.tokenHash
      claimPass = await prisma.claimPass.findUnique({
        where: { tokenHash },
        include: {
          project: {
            include: { qrEvent: true, _count: { select: { recipients: true } } },
          },
        },
      });
    }

    if (!claimPass || isBoundGift(claimPass)) {
      linkFoundNothing(req);
      res.status(404).json({ error: 'pass_not_found', message: 'Claim Pass not found or expired' });
      return;
    }

    if (claimPass.status === 'REDEEMED') {
      res.json(await passReceipt(claimPass));
      return;
    }

    const project = claimPass.project;
    const event = project.qrEvent;
    const at = now();

    // Check if pass is expired; expiring it also hands its ticket back
    if (claimPass.status === 'ISSUED' && at > claimPass.expiresAt) {
      const projectId = claimPass.projectId;
      await withTx((tx) => expirePasses(tx, at, projectId));
      // Collected between the look above and the sweep: the sweep left it alone, and it is a paid gift, not an expired one.
      const latest = await prisma.claimPass.findUnique({
        where: { id: claimPass.id },
        include: { project: { include: { qrEvent: true, _count: { select: { recipients: true } } } } },
      });
      if (latest?.status === 'REDEEMED') {
        res.json(await passReceipt(latest));
        return;
      }
      claimPass.status = 'EXPIRED';
    }

    // Get window status - pass redemptionMode for correct behavior
    let canRedeem = false;
    let windowMessage = '';
    let expiresAt = claimPass.expiresAt;
    let opensAt: Date | null = null;
    if (event && claimPass.status === 'ISSUED') {
      const redeemCheck = passWindow(at, event, claimPass.expiresAt);
      if (event.eventType !== 'DIRECT') {
        expiresAt = collectionWindow(event, claimPass.expiresAt).deadline;
        opensAt = collectableFrom(event, claimPass.expiresAt, at);
      }
      canRedeem = redeemCheck.allowed;
      windowMessage = redeemCheck.reason || '';
    }

    res.json({
      status: claimPass.status,
      kind: passKind(event),
      amount: claimPass.reservedAmount.toString(),
      presentation: readPresentation(event?.metadata),
      ...giftWords(event?.metadata),
      newWalletMinAtomic: newWalletMinAtomic().toString(),
      assetCode: project.assetCode,
      projectName: passTitle(project),
      expiresAt: expiresAt.toISOString(),
      // Ended before its expiry by the server's clock (a host release), so the page says "ended", not "expired".
      endedEarly: claimPass.status === 'EXPIRED' && claimPass.expiresAt > at,
      issuedAt: claimPass.issuedAt.toISOString(),
      redeemedAt: claimPass.redeemedAt?.toISOString() || null,
      walletAddress: claimPass.walletAddress,
      canRedeem,
      windowMessage,
      // From when a saved spot can be collected, while that is ahead.
      ...(opensAt ? { opensAt: opensAt.toISOString() } : {}),
      // IMPROVEMENT 1: Include event timing for UI rendering
      event: event
        ? {
            startAt: event.startAt.toISOString(),
            endAt: event.endAt.toISOString(),
            redemptionEndsAt: event.redemptionEndsAt?.toISOString() || null,
            graceMinutes: event.graceMinutes,
            redemptionMode: event.redemptionMode,
            // Local time fields for timezone-aware rendering
            startDateLocal: event.startDateLocal,
            startTimeLocal: event.startTimeLocal,
            endDateLocal: event.endDateLocal,
            endTimeLocal: event.endTimeLocal,
            timeZone: event.timeZone,
          }
        : null,
    });
  } catch (error) {
    console.error('ClaimPass status error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

// A reschedule cannot extend an issued hold. After its original expiry the host may already
// have taken the funds back. Rotate only the link and advertise the earlier collection limit.
async function rotateSpotLink(tx: Prisma.TransactionClient, pass: ClaimPass, event: QrEvent, tokenHash: string) {
  const { deadline, impossible } = collectionWindow(event, pass.expiresAt);
  const at = now();
  if (pass.status === 'EXPIRED' || at > deadline) throw new Error('pass_expired');
  if (impossible) throw new Error('window_closed');

  const rotated = await tx.claimPass.updateMany({
    where: { id: pass.id, status: 'ISSUED', expiresAt: { gte: at } },
    data: { tokenHash },
  });
  if (rotated.count === 0) {
    const current = await tx.claimPass.findUnique({ where: { id: pass.id }, select: { status: true } });
    throw new Error(current?.status === 'REDEEMED' ? 'pass_redeemed' : 'pass_expired');
  }
  // Waiting for the pass write can itself cross the deadline. Roll back before sending.
  if (now() > deadline) throw new Error('pass_expired');
  return deadline;
}

/**
 * Redeem ClaimPass with wallet
 * POST /api/qr/passes/:token/redeem
 * IMPROVEMENT 6: Rate limited (10 req / 5 min per IP)
 * Bundle 3: Supports ClaimPassToken lookup with legacy fallback
 *
 * - Requires wallet at redemption (locked product decision)
 * - Allowed during event window, grace window, or redemption window
 */
router.post(
  '/passes/:token/redeem',
  privateResponse,
  rateLimiters.claim,
  // Two arguments only: Express's `next` must never arrive as `bound`.
  async (req: Request, res: Response) => {
    await redeemPass(req, res);
    if (res.statusCode === 404) linkFoundNothing(req);
  }
);

/** What routes/bound-gift.ts passes to the collect core: the hash stored on the gift whose recipient it has verified. */
export interface BoundCollect {
  tokenHash: string;
}

/** Where the collect core writes its answer: Express's response, or the bound-gift route's recorder. */
export interface CollectAnswer {
  status(code: number): CollectAnswer;
  json(body: unknown): unknown;
}

/**
 * The collect core: the handler of the route above, and, with `bound`, of a bound gift's own collect route
 * (routes/bound-gift.ts), which has checked the recipient's session and sends the gift's stored wallet as
 * body.wallet. One path books and pays both kinds: the event lock, the window checks, the hold released into the
 * commitment, and one QR_PAYOUT job per pass. The body keeps the indentation it had as an inline handler.
 */
export async function redeemPass(req: Pick<Request, 'params' | 'body'>, res: CollectAnswer, bound?: BoundCollect): Promise<void> {
    try {
      const rawToken = req.params.token;
      const body = RedeemClaimPassSchema.parse(req.body);
      assertWallet(body.wallet);
      // The distribution account pays every gift: a payout to itself would use the pass up and deliver nothing.
      if (body.wallet === distributionAddress()) throw new Error('destination_is_distribution');
      const tokenHash = bound ? bound.tokenHash : hashToken(rawToken);
      const at = now();

      // Phase 1: Validation transaction (no network calls)
      const validation = await withTx(async (tx) => {
        // First, try to find ClaimPassToken (new reminder tokens)
        let claimPass = null;
        let claimPassTokenId = null;

        const claimPassToken = await tx.claimPassToken.findUnique({
          where: { tokenHash },
          include: {
            claimPass: {
              include: {
                project: {
                  include: { qrEvent: true, _count: { select: { recipients: true } } },
                },
              },
            },
          },
        });

        // A reminder token never opens a bound gift (none is ever made for one): by stored type, as for no such pass.
        if (claimPassToken && !isBoundGift(claimPassToken.claimPass)) {
          // Check if token is valid (not used and not expired)
          if (claimPassToken.usedAt) {
            throw new Error('token_used');
          }
          if (claimPassToken.expiresAt && at > claimPassToken.expiresAt) {
            throw new Error('token_expired');
          }
          claimPass = claimPassToken.claimPass;
          claimPassTokenId = claimPassToken.id;
        } else {
          // Fallback to legacy ClaimPass.tokenHash
          claimPass = await tx.claimPass.findUnique({
            where: { tokenHash },
            include: {
              project: {
                include: { qrEvent: true, _count: { select: { recipients: true } } },
              },
            },
          });
        }

        // By stored type, never by a setting: a bound gift is collected only through its own route, and only to the
        // wallet stored on it; an ordinary pass never through that route. Anything else is as for no such pass.
        if (!claimPass || isBoundGift(claimPass) !== !!bound || (bound && claimPass.boundWallet !== body.wallet)) {
          throw new Error('pass_not_found');
        }

        if (claimPass.status === 'REDEEMED') {
          throw new Error('already_redeemed');
        }

        if (claimPass.status === 'EXPIRED' || at > claimPass.expiresAt) {
          throw new Error('pass_expired');
        }

        const project = claimPass.project;
        const event = project.qrEvent;

        if (!event) {
          throw new Error('not_qr_event');
        }

        const windowCheck = passWindow(at, event, claimPass.expiresAt);

        if (!windowCheck.allowed) {
          throw new Error(`window_closed:${windowCheck.reason}`);
        }

        // A STANDARD gift pays its recipient row; its ledger amount is the whole project total,
        // so only the pass's own reserved amount (below) is ever paid.
        const recipient = event.eventType === 'DIRECT' ? await tx.recipient.findUnique({
          where: { claimPassId: claimPass.id }, select: { id: true, projectId: true, email: true, wallet: true },
        }) : null;

        // Return data for XLM guard and mutations (no mutations here)
        return {
          passId: claimPass.id,
          eventId: event.id,
          projectId: project.id,
          codeId: claimPass.qrCodeId as string | null,
          isGift: event.eventType === 'DIRECT',
          personal: isPersonalGift(claimPass, recipient),
          recipientId: recipient?.id ?? null,
          amount: claimPass.reservedAmount.toString(),
          // The pass's own reserved amount, so the hold it releases is exactly what it commits.
          amountAtomic: decimalToStroops(claimPass.reservedAmount),
          assetCode: project.assetCode,
          expiresAt: claimPass.expiresAt,
          claimPassTokenId,
        };
      });

      // Phase 2: destination check (OUTSIDE transaction: it asks Horizon)
      const destination = await readDestination(body.wallet);
      const problem = destinationProblem(destination, validation.amount);
      if (problem) {
        res.status(400).json(destinationRefusal(problem, validation.amount));
        return;
      }
      const terms = await receiveTerms(body.receiveAsset, destination, validation.amountAtomic, body.shownMinReceiveAtomic, body.shownUsdcIssuer);
      if (!terms.ok) {
        res.status(terms.status).json(terms.body);
        return;
      }

      // Phase 3: Mutation transaction (idempotent with conditional update)
      const replyKey = await withTx(async (tx) => {
        // Spend gate: lock the event row before touching the pass.
        const lockedEvent = await lockEventForSpend(tx, validation.eventId);
        // The host can change the window during wallet lookup. End only stops new bookings.
        const consumedAt = now();
        const window = passWindow(consumedAt, lockedEvent, validation.expiresAt);
        if (!window.allowed) throw new Error(`window_closed:${window.reason}`);

        // Only a committed redemption returns this key. Neither email credential can recover it.
        // A bound gift has none: its reply is made by the recipient's session.
        const key = validation.personal && !bound ? generateSecureToken() : null;

        // Idempotent: only while still ISSUED and unexpired now, and, for a link that is the pass's own token,
        // only while it is still the current one: a resend that rotated it during the destination lookup wins.
        const passUpdate = await tx.claimPass.updateMany({
          where: {
            id: validation.passId,
            projectId: validation.projectId,
            qrCodeId: validation.codeId,
            status: 'ISSUED',
            expiresAt: { gte: consumedAt },
            ...(validation.claimPassTokenId ? {} : { tokenHash }),
            // A bound gift is booked only while the wallet about to be paid is the one stored on it.
            ...(bound ? { boundWallet: body.wallet } : {}),
          },
          data: {
            status: 'REDEEMED',
            redeemedAt: consumedAt,
            ...(key ? { replyKeyHash: hashToken(key) } : {}),
            walletAddress: body.wallet,
          },
        });

        // If no rows updated, pass was already redeemed/expired by concurrent request
        if (passUpdate.count === 0) {
          // Re-fetch to determine the correct error
          const currentPass = await tx.claimPass.findUnique({
            where: { id: validation.passId },
          });

          if (!currentPass) {
            throw new Error('pass_not_found');
          }

          if (currentPass.status === 'REDEEMED') {
            throw new Error('already_redeemed');
          }

          if (currentPass.status === 'EXPIRED' || consumedAt > currentPass.expiresAt) {
            throw new Error('pass_expired');
          }

          // The link was replaced by a newer one (a resend): answer as that old link now would.
          if (!validation.claimPassTokenId && currentPass.tokenHash !== tokenHash) {
            throw new Error('pass_not_found');
          }

          // Fallback: status changed unexpectedly
          throw new Error('already_redeemed');
        }

        // A blocking pass write may have waited through either inclusive deadline.
        const bookedAt = now();
        if (bookedAt > validation.expiresAt) throw new Error('pass_expired');
        const finalWindow = passWindow(bookedAt, lockedEvent, validation.expiresAt);
        if (!finalWindow.allowed) throw new Error(`window_closed:${finalWindow.reason}`);

        // This pass's hold becomes the commitment, so it is not counted twice.
        await holdCapacity(tx, lockedEvent, validation.amountAtomic, {
          at: bookedAt,
          releasingPassId: validation.passId,
        });

        // Mark ClaimPassToken as used if applicable
        // A reminder link is used once and only before its own expiry, checked again here.
        if (validation.claimPassTokenId) {
          const used = await tx.claimPassToken.updateMany({
            where: { id: validation.claimPassTokenId, usedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gte: bookedAt } }] },
            data: { usedAt: bookedAt },
          });
          if (used.count === 0) {
            const token = await tx.claimPassToken.findUnique({ where: { id: validation.claimPassTokenId }, select: { usedAt: true } });
            throw new Error(token?.usedAt ? 'token_used' : 'token_expired');
          }
        }

        if (validation.codeId) {
          const ticket = await tx.qrCode.updateMany({
            where: { id: validation.codeId, eventId: lockedEvent.id, status: 'RESERVED' },
            data: { status: 'USED', claimedAt: bookedAt },
          });
          if (ticket.count !== 1) throw new Error('booking_changed');
        }

        // Update event stats (redeemed count) - only if pass update succeeded
        await tx.qrEvent.update({
          where: { id: validation.eventId },
          data: {
            redeemed: { increment: 1 },
            spentAtomic: { increment: validation.amountAtomic },
          },
        });

        // The gift's recipient has opened it.
        if (validation.recipientId) {
          await tx.recipient.update({ where: { id: validation.recipientId }, data: { status: 'OPENED' } });
        }

        // Keep the claim usable if the payout cannot be queued.
        const payout: PayoutPayload = {
          recipient: body.wallet,
          amount: validation.amount,
          amountAtomic: validation.amountAtomic.toString(),
          assetCode: validation.assetCode,
          claimId: validation.passId,
          projectId: validation.projectId,
          eventId: validation.eventId,
          ...(validation.isGift
            ? { sponsorType: 'GIFT', recipientId: validation.recipientId ?? undefined }
            : { sponsorType: 'CLAIM_PASS', codeId: validation.codeId }),
          requestedAsset: terms.receiveAsset,
          ...(terms.minReceiveAtomic ? { minReceiveAtomic: terms.minReceiveAtomic } : {}),
            ...(terms.issuer ? { requestedIssuer: terms.issuer } : {}),
        };
        await tx.outbox.create({
          data: {
            type: 'QR_PAYOUT',
            payload: payout as unknown as Prisma.InputJsonValue,
            dedupeKey: `qr_payout:${validation.passId}`,
            runAfter: new Date(),
          },
        });
        return key;
      });
      // A saved spot thanks the host of its event, with a key of its own kind (lib/event-reply-key.ts).
      const eventKey = validation.isGift || !validation.codeId ? undefined : eventReplyKey(validation.passId);

      res.json({
        success: true,
        ...(replyKey ? { replyKey } : {}),
        ...(eventKey ? { eventReplyKey: eventKey } : {}),
        amount: validation.amount,
        assetCode: validation.assetCode,
        receiveAsset: terms.receiveAsset,
        minReceiveAtomic: terms.minReceiveAtomic,
        message: `${validation.amount} ${validation.assetCode} claimed successfully - payment processing`,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json(validationFailed(error));
        return;
      }

      if (error instanceof HorizonUnavailableError) {
        res.status(503).json({ error: 'horizon_unavailable', message: 'Could not check the wallet on the Stellar network; try again' });
        return;
      }

      const errorMessage = error instanceof Error ? error.message : 'internal_server_error';

      // Handle window_closed with reason
      if (errorMessage.startsWith('window_closed:')) {
        const reason = errorMessage.substring('window_closed:'.length);
        res.status(400).json({ error: 'window_closed', message: reason });
        return;
      }

      switch (errorMessage) {
        case 'pass_not_found':
          res.status(404).json({ error: 'pass_not_found', message: 'Claim Pass not found' });
          break;
        case 'invalid_wallet':
          res.status(400).json({ error: 'invalid_wallet', message: 'That is not a valid Stellar wallet address' });
          break;
        case 'destination_is_distribution':
          res.status(400).json({ error: 'destination_is_distribution', message: "This is NovaGift's own distribution address, which pays the gifts. Enter the address of your own Stellar wallet." });
          break;
        case 'budget_exhausted':
          res.status(400).json({ error: 'budget_exhausted', message: "This event's funded budget is used up" });
          break;
        case 'booking_changed':
          res.status(409).json({ error: 'booking_changed', message: 'This ticket no longer matches your saved spot. Please contact the host.' });
          break;
        case 'token_used':
          res.status(400).json({ error: 'token_used', message: 'This link has already been used' });
          break;
        case 'token_expired':
          res.status(400).json({ error: 'token_expired', message: 'This link has expired' });
          break;
        case 'already_redeemed':
          res.status(400).json({
            error: 'already_redeemed',
            message: 'This Claim Pass has already been redeemed',
          });
          break;
        case 'pass_expired':
          res.status(400).json({ error: 'pass_expired', message: 'This Claim Pass has expired' });
          break;
        case 'not_qr_event':
          res.status(400).json({ error: 'not_qr_event', message: 'Project is not a QR Event' });
          break;
        // wallet_not_activated is handled outside the catch block (after validation transaction)
        default:
          console.error('ClaimPass redeem error:', failureSummary(error));
          res.status(500).json(INTERNAL_ERROR);
      }
    }
}

// ============================================================================
// IMPROVEMENT 4: Event reminders toggle
// ============================================================================

/**
 * Update QR event settings
 * PATCH /api/qr/events/:id
 */
router.patch('/events/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const eventId = req.params.id;
    const { remindersEnabled } = req.body;

    // Get event to check ownership
    const event = await prisma.qrEvent.findUnique({
      where: { id: eventId },
      select: { projectId: true },
    });

    if (!event) {
      res.status(404).json({ error: 'event_not_found', message: 'Event not found' });
      return;
    }

    if (!(await guardProject(event.projectId, req, res))) return;

    // Validate remindersEnabled is boolean if provided
    if (remindersEnabled !== undefined && typeof remindersEnabled !== 'boolean') {
      res.status(400).json({ error: 'validation_failed', message: 'remindersEnabled must be boolean' });
      return;
    }

    // Update event
    const updatedEvent = await prisma.qrEvent.update({
      where: { id: eventId },
      data: {
        remindersEnabled,
      },
    });

    res.json({ event: serializeQrEvent(updatedEvent) });
  } catch (error) {
    console.error('Event update error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

// ============================================================================
// IMPROVEMENT 3: Auth-only ClaimPass Management
// ============================================================================

/**
 * List all ClaimPasses for a project (auth required)
 * GET /api/qr/projects/:id/claim-passes
 */
router.get('/projects/:id/claim-passes', requireAuth, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.id;

    if (!(await guardProject(projectId, req, res))) return;

    // Verify project exists
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, kind: true },
    });

    if (!project) {
      res.status(404).json({ error: 'project_not_found', message: 'Project not found' });
      return;
    }

    if (project.kind !== 'QR_EVENT') {
      res.status(400).json({ error: 'not_qr_event', message: 'Project is not a QR event' });
      return;
    }

    // Fetch all claim passes for the project
    const claimPasses = await prisma.claimPass.findMany({
      where: { projectId },
      orderBy: { issuedAt: 'desc' },
      select: {
        id: true,
        email: true,
        status: true,
        reservedAmount: true,
        issuedAt: true,
        expiresAt: true,
        redeemedAt: true,
        walletAddress: true,
      },
    });

    // endedEarly: released by the host before its expiry, by the server's clock (Studio labels it "Released").
    const at = now();
    res.json({ claimPasses: claimPasses.map((p) => ({ ...p, endedEarly: p.status === 'EXPIRED' && p.expiresAt > at })) });
  } catch (error) {
    console.error('ClaimPass list error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * Resend a ClaimPass (rotate token, auth required)
 * POST /api/qr/projects/:id/claim-passes/:passId/resend
 */
router.post(
  '/projects/:id/claim-passes/:passId/resend',
  requireAuth,
  async (req: Request, res: Response) => {
    try {
      const { id: projectId, passId } = req.params;
      const at = now();

      if (!(await guardProject(projectId, req, res))) return;

      // Generate new token upfront
      const rawToken = generateSecureToken();
      const tokenHash = hashToken(rawToken);

      // Expire stale passes first (in their own transaction, so the expiry sticks
      // even when this resend is refused): a resend must never revive one.
      await withTx((tx) => expirePasses(tx, at, projectId));

      const result = await withTx(async (tx) => {
        // Find existing pass
        const existingPass = await tx.claimPass.findUnique({
          where: { id: passId },
          include: {
            project: {
              include: { qrEvent: true },
            },
          },
        });

        // A bound gift (lib/bound-gift.ts) has no link to send again, by its stored type: as for no such pass.
        if (!existingPass || existingPass.projectId !== projectId || isBoundGift(existingPass)) {
          throw new Error('pass_not_found');
        }

        if (existingPass.status === 'REDEEMED') {
          throw new Error('pass_redeemed');
        }

        const project = existingPass.project;
        const event = project.qrEvent;

        // A STANDARD gift is not a saved spot: it is never re-sent as one.
        if (!event || event.eventType === 'DIRECT') {
          throw new Error('not_qr_event');
        }

        const deadline = await rotateSpotLink(tx, existingPass, event, tokenHash);
        return {
          passId: existingPass.id,
          projectName: project.name,
          assetCode: project.assetCode,
          amount: existingPass.reservedAmount.toString(),
          expiresAt: deadline,
          email: existingPass.email,
          event,
        };
      });

      await sendSpotSavedEmail({
        to: result.email,
        rawToken,
        passId: result.passId,
        projectName: result.projectName,
        amount: result.amount,
        assetCode: result.assetCode,
        expiresAt: result.expiresAt,
        event: result.event,
      });

      res.json({
        success: true,
        message: 'New Claim Pass sent to email',
        expiresAt: result.expiresAt.toISOString(),
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'internal_server_error';

      switch (errorMessage) {
        case 'pass_not_found':
          res.status(404).json({
            error: 'pass_not_found',
            message: 'Claim Pass not found',
          });
          break;
        case 'window_closed':
          res.status(400).json({ error: 'window_closed', message: IMPOSSIBLE_WINDOW });
          break;
        case 'pass_redeemed':
          res.status(400).json({
            error: 'pass_redeemed',
            message: 'This Claim Pass was already redeemed.',
          });
          break;
        case 'pass_expired':
          res.status(400).json({
            error: 'pass_expired',
            message: 'This Claim Pass has expired.',
          });
          break;
        case 'not_qr_event':
          res.status(400).json({ error: 'not_qr_event', message: 'Project is not a QR Event' });
          break;
        default:
          console.error('ClaimPass resend error:', failureSummary(error));
          res.status(500).json(INTERNAL_ERROR);
      }
    }
  }
);

/**
 * Revoke a ClaimPass (set status to EXPIRED, auth required)
 * POST /api/qr/projects/:id/claim-passes/:passId/revoke
 */
router.post(
  '/projects/:id/claim-passes/:passId/revoke',
  requireAuth,
  async (req: Request, res: Response) => {
    try {
      const { id: projectId, passId } = req.params;

      if (!(await guardProject(projectId, req, res))) return;

      const result = await withTx(async (tx) => {
        // Find existing pass
        const existingPass = await tx.claimPass.findUnique({
          where: { id: passId },
        });

        if (!existingPass || existingPass.projectId !== projectId) {
          throw new Error('pass_not_found');
        }

        if (existingPass.status === 'REDEEMED') {
          throw new Error('pass_redeemed');
        }

        // End the pass, hand its ticket back and expire its gift, in the same transaction. Only a pass
        // still ISSUED ends: if a redeem committed after the read above, the pass stays REDEEMED.
        if (!(await endPass(tx, passId, projectId))) {
          const now = await tx.claimPass.findUnique({ where: { id: passId }, select: { status: true } });
          if (now?.status === 'REDEEMED') throw new Error('pass_redeemed');
        }

        return { success: true };
      });

      res.json({
        success: result.success,
        message: 'Claim Pass revoked successfully',
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'internal_server_error';

      switch (errorMessage) {
        case 'pass_not_found':
          res.status(404).json({
            error: 'pass_not_found',
            message: 'Claim Pass not found',
          });
          break;
        case 'pass_redeemed':
          res.status(400).json({
            error: 'pass_redeemed',
            message: 'Cannot revoke a redeemed pass',
          });
          break;
        default:
          console.error('ClaimPass revoke error:', failureSummary(error));
          res.status(500).json(INTERNAL_ERROR);
      }
    }
  }
);

/**
 * What a guest can choose to receive for a gift, for the address they entered.
 * GET /api/qr/payout-options?address=G...&amountAtomic=30000000
 *
 * XLM is always available. USDC is offered when the switch is on, the wallet
 * trusts the pinned USDC issuer with room for it, and Horizon quotes a path;
 * the estimate and minimum are informative until the guest claims.
 */
/**
 * Public settings the gift builder, the forms and the claim page read before
 * anyone signs in: no secrets, the same sources the routes enforce.
 * GET /api/qr/settings
 */
router.get('/settings', (_req: Request, res: Response) => {
  const issuer = usdcIssuer();
  const usdcOn = usdcPayoutsEnabled() && issuer !== null; // USDC is never offered without a pinned issuer
  res.set('Cache-Control', 'public, max-age=60');
  res.json({
    network: payoutNetwork(),
    newWalletMinAtomic: newWalletMinAtomic().toString(),
    minGiftAtomic: MIN_GIFT_ATOMIC.toString(),
    verifiedNames: verifiedNamesEnabled(),
    usdcPayouts: usdcOn,
    studioUsdcFunding: env.STUDIO_USDC_FUNDING === 'true',
    usdc: usdcOn ? { code: USDC_CODE, issuer } : null,
    pointsPerGift: AURA_POINTS_PER_GIFT,
    boundGifts: boundGiftsEnabled(),
  });
});

router.get('/payout-options', payoutOptionsLimiter as any, async (req: Request, res: Response) => {
  try {
    const address = String(req.query.address ?? '').trim();
    if (!StrKey.isValidEd25519PublicKey(address)) {
      res.status(400).json({ error: 'invalid_wallet', message: 'That is not a valid Stellar wallet address' });
      return;
    }
    // Only a real gift's amount is quoted: a free amount would let anyone spend the shared Horizon budget.
    const gift = giftAskedFor(req.query);
    const amount = await giftAmountFor(gift, res.locals.venueTicket);
    if (amount === 'missing') {
      res.status(400).json({ error: 'gift_required', message: 'Send the ticket code or the gift link token' });
      return;
    }
    if (amount === null) {
      if (!gift.code) linkFoundNothing(req);
      res.status(404).json({ error: 'gift_not_found', message: 'That ticket or gift link was not found' });
      return;
    }
    if (usdcPayoutsEnabled()) {
      const admitted = admitAddress(giftKeyOf(gift), address);
      if (!admitted.ok) {
        res.set('Retry-After', String(admitted.retryAfterSeconds));
        res.status(429).json({
          error: 'too_many_addresses',
          message: `This gift was checked with too many different wallet addresses just now. Use an address you already entered, or try again in ${admitted.retryAfterSeconds} seconds.`,
          retryAfterSeconds: admitted.retryAfterSeconds,
        });
        return;
      }
    }
    res.json({
      amountAtomic: amount.toString(),
      options: [{ asset: 'XLM', available: true }, await usdcOfferFor(address, amount)],
      usdc: { code: 'USDC', issuer: usdcIssuer() ?? '' },
      // Exchange prices are never real here: Stellar Testnet's market, or the local simulator's fixed rate.
      network: payoutNetwork(),
      pricesAreTestnet: payoutNetwork() === 'testnet',
    });
  } catch (error) {
    console.error('Payout options error:', error instanceof Error ? error.message : String(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/** Which gift a payout-options request names, as a key that never holds the raw link token. */
function giftKeyOf({ code, token }: ReturnType<typeof giftAskedFor>): string {
  return code ? 'code:' + code : 'token:' + hashToken(token);
}

/** The amount of the gift a ticket code or a gift link token names; null when neither is real. */
async function giftAmountFor({ code, token }: ReturnType<typeof giftAskedFor>, scope?: TicketScope): Promise<bigint | null | 'missing'> {
  if (code) {
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(code)) return null;
    const ticket = await prisma.qrCode.findUnique({
      where: { code },
      select: { id: true, qrEvent: { select: { projectId: true, amountAtomic: true, eventType: true } } },
    });
    // A DIRECT ledger's amount is a whole project's total, never one gift.
    return ticket && matchesTicket(scope, ticket) && ticket.qrEvent.eventType !== 'DIRECT' ? BigInt(ticket.qrEvent.amountAtomic) : null;
  }
  if (token) {
    if (!/^[0-9a-f]{64}$/i.test(token)) return null;
    const tokenHash = hashToken(token);
    const reminder = await prisma.claimPassToken.findUnique({
      where: { tokenHash },
      select: { claimPass: { select: { reservedAmount: true, boundWallet: true } } },
    });
    const pass = reminder?.claimPass ?? (await prisma.claimPass.findUnique({ where: { tokenHash }, select: { reservedAmount: true, boundWallet: true } }));
    // A bound gift's amount is private (lib/bound-gift.ts): by its stored type it is not found here.
    return pass && !isBoundGift(pass) ? toAtomic(pass.reservedAmount.toString()) : null;
  }
  return 'missing';
}

/** The USDC offer for an address; with the switch off, or Horizon unable to answer, it is simply unavailable. */
async function usdcOfferFor(address: string, amountAtomic: bigint): Promise<UsdcOffer> {
  if (!usdcPayoutsEnabled()) return { asset: 'USDC', available: false, reason: 'unavailable' };
  try {
    return await usdcOffer(await readAccountCached(address), amountAtomic);
  } catch (error) {
    if (error instanceof HorizonUnavailableError) return { asset: 'USDC', available: false, reason: 'unavailable' };
    throw error;
  }
}

// Keep generic /:code route last to avoid shadowing static routes like /projects
/**
 * Get QR code metadata for scanning
 * GET /api/qr/:code
 */
router.get('/:code', async (req: Request, res: Response) => {
  try {
    const code = req.params.code;

    const qrCode = await readTicket(req);

    if (!qrCode || !matchesTicket(res.locals.venueTicket, qrCode)) {
      res.status(404).json({ error: 'code_not_found', message: 'Ticket not found' });
      return;
    }

    const at = now();
    const event = qrCode.qrEvent;
    const project = event.project;

    // Use window check for active status (includes grace period for QR claims)
    const windowCheck = canClaimQrCode(
      at,
      event.startAt,
      event.endAt,
      event.graceMinutes
    );

    const isActive =
      qrCode.status === 'ACTIVE' &&
      windowCheck.allowed &&
      project.status === 'ACTIVE';

    // Get window status for Save My Spot visibility
    const windowStatus = getEventWindowStatus(
      at,
      event.startAt,
      event.endAt,
      event.graceMinutes,
      event.redemptionEndsAt,
      project.status
    );

    const giftFree = isActive && event.eventType !== 'DIRECT' ? await giftIsFree(prisma, event, at) : undefined;

    // Browsers need no separate settings request on this public page.
    // Never store a credential or a stale receipt in a shared cache.
    res.set('Cache-Control', 'private, no-store');
    res.json({
      active: isActive,
      network: payoutNetwork(),
      usdcPayouts: usdcPayoutsEnabled() && usdcIssuer() !== null,
      ticketProof: event.eventType === 'DIRECT' ? undefined : issueTicketProof(code, qrCode, isActive),
      presentation: readPresentation(qrCode.metadata ?? event.metadata),
      newWalletMinAtomic: newWalletMinAtomic().toString(),
      amount: fromAtomic(event.amountAtomic),
      assetCode: project.assetCode,
      eventId: event.id,
      eventName: project.name,
      status: qrCode.status,
      eventType: event.eventType,
      // Phase 1: Additional fields for Save My Spot
      projectId: project.id,
      windowStatus: windowStatus.status,
      // For the guest who comes too early or too late, by the server's clock.
      ...(at < event.startAt ? { startsAt: event.startAt.toISOString() } : {}),
      ...(at > event.endAt ? { endedAt: event.endAt.toISOString() } : {}),
      reserved: qrCode.status === 'RESERVED',
      giftFree,
      // A used ticket shows its receipt; it was paid by a scan or by the pass that held it.
      ...(qrCode.status === 'USED'
        ? { payout: await findPayout([qrCode.id, ...(qrCode.claimPass ? [qrCode.claimPass.id] : [])]) }
        : {}),
    });
  } catch (error) {
    console.error('Code lookup error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

export default router;
