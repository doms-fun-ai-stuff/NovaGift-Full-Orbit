/**
 * The deposit reservation: a project's deposit is reserved on the server before
 * its transaction is released to sign, so two windows or two devices can never
 * both be handed a payment for the same project.
 *
 * Reads of the ledger are budgeted (Horizon's allowance is shared with the payout
 * worker):
 * - a reservation in the request's way inside its time limit (another window's, or
 *   the wallet's reservation for another project) costs one read, the lookup of
 *   that reservation's hash, at most once per project and wallet every 15 seconds;
 *   inside those 15 seconds the database answers funding_in_progress with no read.
 *   The lookup is there so that a payment which has already landed (made in a
 *   browser that closed before it reported the hash) is found on the first press
 *   in another browser. Found, it is settled as step 1 settles it; not found, the
 *   answer is funding_in_progress and nothing is settled: a "not found" is never
 *   evidence, and only the proof described below ends a reservation;
 * - the preparing window asking again costs one read, the lookup of its own hash;
 * - anything else is a look at the ledger, at most once per project and wallet
 *   every 15 seconds (429 look_throttled inside that).
 * The lookup's pace and the look's pace are two: neither starts nor holds back the
 * other, and neither is shared with the scan endpoint's pace in qr.ts. So
 * funding_in_progress for a reservation inside its limit is never look_throttled.
 *
 * Stated limit: both paces are kept per project and wallet, so they multiply by the
 * number of projects one wallet owns. One signed-in organizer asking for each of its
 * projects in turn stays inside every interval, and only the general limit of 100
 * requests a minute stands in front: the worst case for ONE wallet is about 100
 * lookups a minute, or up to 100 looks of 2 to 4 reads each (through Check again,
 * which reserves nothing). A ceiling for each wallet across its projects is not
 * built here: it belongs with one shared count of Horizon reads, together with the
 * scan's and the payout worker's.
 *
 * A project its organizer has ended is offered no payment at all (409 not_eligible,
 * reason event_ended, before any read): see fundingEnded. Neither is a Standard
 * project whose gifts were all sent (reason gifts_sent): see giftsSent. Recording
 * is not touched by that. Stated limit: the refund route does not wait for an unresolved
 * reservation; a payment that lands after a refund is recorded once and is
 * refundable by a second refund.
 *
 * prepareDeposit, when it looks, in this order:
 *   0. reads the owner's account, once, before anything else of the ledger;
 *   1. settles every unresolved attempt of the project or the wallet from ledger evidence;
 *   2. reads the owner's payment history to the present and records every valid deposit in it;
 *   3. refuses while an attempt is unresolved (except to the window that prepared it);
 *   4. works out what is due;
 *   5. checks that account answer (it exists and can pay) and reads the network fee;
 *   6. builds the one payment on that account answer's sequence number;
 *   7. stores the reservation and only then returns the transaction. Another project of the
 *      wallet may have been paid and settled since step 0: a sequence number that is not
 *      above every one a settled attempt of the wallet used is not reserved, and the
 *      request starts again from step 0, once (see usedUpTo). So is one that is not above
 *      what this request's own steps 1 and 2 saw used on the ledger after that account
 *      answer (a payment by hand has no attempt). This trusts that sequence
 *      numbers on a network only grow: after a reset of a public test network (the same
 *      name, lower numbers) a database that was kept would refuse that wallet's deposits
 *      for good, so a network that was reset needs a new database.
 * The order of 0 and 2 matters. Every payment of the owner uses up a sequence
 * number. One that was applied before the account was read is in the history the
 * look reads after it; one that is applied later, seen by the look or not, takes
 * the sequence number the released transaction was built with, so that transaction
 * can never be applied beside it. (Read the other way round, a payment by hand
 * landing between the two reads would be missed by the look and would not block
 * the new transaction.) Stated limit: a payment by hand that failed, or that only
 * another request saw, is on no row that says its number is used, unless it took an
 * expired reservation's (see SEQUENCE_TAKEN). This request can then release a
 * transaction with that number: the ledger refuses it, nothing is paid twice, and the
 * proof below ends its reservation. Stated limit: one consistent ledger server; with a lagging
 * one, a payment made by hand moments before can be missed and a second one
 * released; the extra shows as excess and comes back by the refund.
 * Steps 0, 1, 2 and 5 wait for Horizon with no database transaction open; step 7 is
 * one short transaction under the event row lock that claims and Save My Spot
 * take. The database allows one PREPARED attempt per project and one per wallet
 * (two partial unique indexes), and a recorded deposit settles its attempt in the
 * recording transaction (a trigger on "EventDeposit"): see migration
 * 20261224110000_event_deposit_attempt.
 *
 * Two kinds of transaction are released, and each is a row here. A DEPOSIT is the
 * payment to the distribution account described above. A CONVERSION (funding from
 * USDC: the local simulation, or experimentally the public Testnet; studio-conversion.ts) is a path payment from the
 * owner to the owner; it is reserved by studio-conversion.ts under the same event
 * row lock and the same two indexes, so a prepared conversion and a prepared
 * deposit can never coexist for one project or one wallet. Both kinds are found,
 * proven over and expired by the same code below. They differ in what a found
 * transaction means: a deposit is verified and recorded (and only that credits a
 * project); a conversion is handed to conversion-settle.ts and never credits.
 * Every reader of a PREPARED row therefore asks its kind, and treats any row that
 * is not a DEPOSIT of the asking window as a transaction in the way: it is never
 * released again from here, never verified as a deposit, and never counted as
 * recorded.
 *
 * An attempt leaves PREPARED only on ledger evidence: found and successful
 * (VERIFIED), found and failed (FAILED), or proven never to land (EXPIRED). This
 * server's clock expires nothing, and neither does a "not found" for the hash: a
 * lagging Horizon instance or a cached 404 says the same about a payment that was
 * applied. The proof stands on one Horizon answer, as the payout worker's does
 * (payout-reconcile.ts, decideReconcile): the account, read with the ledger that
 * answer reflects, still below the payment's sequence number at a ledger that
 * closed after the time limit plus 5 seconds; or a verified record of the owner's
 * own history showing a different transaction in exactly that sequence number.
 * The account and the ledger its answer names are one ledger's state: Horizon
 * serves /accounts/{id} behind its state middleware, which reads the last ingested
 * ledger and the account in one repeatable-read transaction and names that ledger
 * in Latest-Ledger (stellar/stellar-horizon, main at 3dce4ac,
 * internal/httpx/middleware.go:316-375 and internal/httpx/router.go:183-188). A
 * streaming request is the exception and carries no header; this server never
 * streams.
 * A transaction must carry the account's sequence number plus one, so whatever
 * moved the account past the slot is normally in that history (a bump-sequence
 * transaction too), however deep: a look that runs out of pages before it reaches
 * the slot leaves its place in slotCursor, and the next one goes on from there.
 * Only a minimum-sequence precondition, or an account merged and created again,
 * passes the slot with nothing in it, and that one case stays unresolved for good
 * (as does a slot in a part of the history the ledger server no longer holds).
 */
import { createHash } from 'node:crypto';
import type { EventDepositAttempt, EventDepositAttemptState, PrismaClient } from '@prisma/client';
import { Account, Asset, Memo, Operation, TransactionBuilder, xdr, type Transaction } from '@stellar/stellar-sdk';
import { fromAtomic } from './ids.js';
import { TtlCache } from './ttl-cache.js';
import {
  HorizonUnavailableError,
  computeFloat,
  ensureDepositMemo,
  loadFunding,
  lockEventForSpend,
  networkPassphrase,
  parseStroops,
  recordDeposit,
  summarizeFunding,
  verifyDeposit,
  type Db,
  type DepositContext,
  type Funding,
  type HorizonAccountRecord,
  type LockedEvent,
} from './funding.js';
import { MAX_FEE_STROOPS, decideReconcile } from './payout-reconcile.js';
import {
  ConversionUnverifiable,
  cancelLiveQuotes,
  completeConversion,
  deleteUnissued,
  expireConversion,
  linkDeposit,
  settleConversion,
} from './conversion-settle.js';
import {
  HISTORY_PAGE_BUDGET,
  accountSequence,
  agreesWithItsLedger,
  examine,
  horizonReader,
  ledgerCloseSeconds,
  ledgerTransaction,
  noteUsed,
  reconcileDeposits,
  slotHistory,
  type HorizonReader,
  type LedgerTransaction,
  type PagesLeft,
  type SequencesUsed,
} from './deposit-history.js';

/** The Idempotency-Key a window sends: 8 to 128 characters of [A-Za-z0-9._:-]. */
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/;
/** Seconds a released payment stays valid (its upper time bound). */
export const PAYMENT_VALID_SECONDS = 120;
// A ledger must have closed more than this long after the time limit before an unused slot means "never".
export const EXPIRY_MARGIN_SECONDS = 5;
/**
 * A look at the ledger (the reading part of prepare and of reconcile) runs at most once per project
 * and wallet in this long, in the manner of the scan's throttle in qr.ts: every Horizon read comes
 * out of one allowance that the payout worker shares.
 *
 * This pace is prepare's and reconcile's own. It is not the scan endpoint's pace in qr.ts (per
 * project, for the scan and for the delete's check): the two keep separate times, and neither
 * holds the other back.
 */
export const LOOK_INTERVAL_MS = 15_000;
/**
 * The hash of a reservation that stands in a request's way inside its time limit is looked up at
 * most once per project and wallet in this long. A pace of its own: it is not the look's interval,
 * and neither starts nor is held back by it.
 */
export const HELD_LOOKUP_INTERVAL_MS = 15_000;

// Per process, like the scan's: when each project's ledger was last looked at for its wallet.
const lastLookAt = new TtlCache<string, number>(LOOK_INTERVAL_MS, 10_000);
// Per process: when a reservation in the way of this project's prepare was last looked up for its wallet.
const lastHeldLookupAt = new TtlCache<string, number>(HELD_LOOKUP_INTERVAL_MS, 10_000);

/** Forgets every look and lookup (for tests, as forgetQuotes and invalidateFloat do for their caches). */
export function forgetLooks(): void {
  lastLookAt.clear();
  lastHeldLookupAt.clear();
}

export interface PrepareInput {
  /**
   * The project, already checked to belong to the signed-in wallet. status is the project row's own
   * (DRAFT, ACTIVE, ENDED, ...): a project its organizer has ended is offered no payment, see fundingEnded.
   */
  project: { id: string; ownerWallet: string; createdAt: Date; status?: string | null };
  eventId: string;
  distributionAddress: string;
  /** The preparing window's key; only its SHA-256 is stored. */
  idempotencyKey: string;
  /** What the window believes is due. A different amount due refuses with funding_changed. */
  expectedDueAtomic: bigint;
}

export interface PrepareDeps {
  db: PrismaClient;
  /** Every Horizon read goes through this reader (default: the server's own Horizon). */
  horizon?: HorizonReader;
  /** Real time in milliseconds: Stellar time bounds never follow the test clock. */
  clock?: () => number;
  /** The least time between two looks at the ledger for one project and wallet (default LOOK_INTERVAL_MS; 0: no interval). */
  lookIntervalMs?: number;
  /** The least time between two lookups of a reservation in the way, for one project and wallet (default HELD_LOOKUP_INTERVAL_MS; 0: no interval). */
  heldLookupIntervalMs?: number;
}

/**
 * An HTTP status, its JSON body, and headers when the answer has any (Retry-After
 * on 429). Only a 200 body carries a transaction.
 *
 * Formats, in the 200 answer and in every refusal: a time is an ISO 8601 UTC
 * string (validUntil, serverTime, and createdAt inside funding); an amount is a
 * stroop string (every field ending in Atomic); txHash is 64 lower-case hex
 * characters; recorded is a count: the deposits this request recorded for this
 * project, by settling an earlier attempt (step 1) or from the history (step 2).
 *
 * serverTime is what this server's clock shows at the moment of the answer. Every
 * refusal carries it beside error and message, and so do the 200 answers of
 * reconcile and of prepare at their top level. The page words "how long ago" with
 * it, and uses it to see how much of a released payment's time limit is left
 * before it opens a wallet prompt. This server decides nothing by it: a stored
 * payment is released again to its window until its limit, however little time
 * is left, because that same call is the confirmation before submitting.
 */
export interface PrepareAnswer {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

/** The SHA-256 (hex) of a window's key. */
export const hashKey = (key: string): string => createHash('sha256').update(key).digest('hex');

const refusal = (status: number, error: string, message: string, extra: Record<string, unknown> = {}): PrepareAnswer => ({
  status,
  body: { error, message, ...extra },
});

/**
 * Whether the organizer has ended the project: its status is ENDED, which only the host's End sets
 * (POST /projects/:id/end). This is the base's own notion of an ended event, the one the refund route
 * asks for before a QR event's unspent money may be taken back (routes/qr.ts, POST
 * /projects/:id/refund). It is deliberately not the end time and not the end of the grace period:
 * after those, with End not pressed, the status is still ACTIVE, the refund is still refused, and by
 * this same condition a payment is still offered. No clock is compared here.
 *
 * An ended project is OFFERED no payment (prepare, also when the preparing window asks again after
 * its wallet answered). Nothing else asks this: a payment that reaches the ledger after the end is
 * still found, recorded once and refundable, "Check again" still looks, and a reservation that exists
 * when the event ends is ended by the ledger's proof only. It is the one check for every route that
 * offers a payment for a project.
 */
export function fundingEnded(project: { status?: string | null }): boolean {
  return project.status === 'ENDED';
}

/**
 * Whether every gift of a Standard project (or a gift from the front page: both have a DIRECT ledger)
 * was sent: at least one recipient has a pass and none is without one. That is exactly the state in
 * which the send route has nothing left to send (routes/standard.ts: its drafts are the recipients
 * without a pass), so a payment would buy nothing; the shortfall is positive again only because the
 * money was taken back. While one recipient has no pass a payment may still be needed, and is offered.
 * A QR event is never "sent": it may be funded after its tickets exist.
 *
 * Like fundingEnded it is asked only where a payment is OFFERED, and it reads the database alone.
 */
async function giftsSent(db: Db, projectId: string): Promise<boolean> {
  const event = await db.qrEvent.findUnique({ where: { projectId }, select: { eventType: true } });
  if (event?.eventType !== 'DIRECT') return false;
  if (await db.recipient.findFirst({ where: { projectId, claimPassId: null }, select: { id: true } })) return false;
  return (await db.recipient.findFirst({ where: { projectId }, select: { id: true } })) !== null;
}

/** Why a project is offered no payment. */
type NotOfferedReason = 'event_ended' | 'gifts_sent' | 'distribution_wallet';

const STILL_COUNTED = ' A payment that was already made is still counted, and unspent funds can be taken back.';
const NOT_OFFERED: Record<NotOfferedReason, string> = {
  event_ended: 'This event has ended, so no payment can be prepared for it.' + STILL_COUNTED,
  gifts_sent: 'Gifts were sent, so this project takes no more funding.' + STILL_COUNTED,
  distribution_wallet: 'The wallet that owns this project is the account NovaGift pays gifts from, so it cannot fund the project: a payment to itself moves nothing.',
};

/** The refusal for a project that is offered no payment: no transaction, and no ledger read behind it. */
const notOffered = (reason: NotOfferedReason): PrepareAnswer => refusal(409, 'not_eligible', NOT_OFFERED[reason], { reason });

/** Why this project is offered no payment now, as the database stands; null when nothing stands against one. */
async function notOfferedNow(db: Db, projectId: string): Promise<NotOfferedReason | null> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { status: true } });
  if (project && fundingEnded(project)) return 'event_ended';
  return (await giftsSent(db, projectId)) ? 'gifts_sent' : null;
}

/** A reserved transaction is on the ledger and successful, yet the deposit rules refuse it. */
class AttemptUnverifiable extends Error {
  constructor(readonly attempt: EventDepositAttempt) {
    super('attempt_unverifiable');
  }
}
/** The organizer ended the project, or its gifts went out, between this request's first check and its reserve under the event lock. */
class NotOfferedMeanwhile extends Error {
  constructor(readonly reason: NotOfferedReason) {
    super(reason);
  }
}
/** The amount due moved between reading it and reserving under the event lock. */
class DueChanged extends Error {}
/** The payment was built on a sequence number that is used by now, as the wallet's settled attempts say (up to and including this one). */
export class SequenceUsed extends Error {
  constructor(readonly upTo: bigint) {
    super('sequence_used');
  }
}
/** The network asks more for one operation than MAX_FEE_STROOPS: nothing is built at that price. */
export class NetworkFeeHigh extends Error {
  constructor() {
    super('network_fee_high');
  }
}
/** This project's ledger was looked at for this wallet less than the interval ago (a conversion's prepare refuses with it too). */
export class LookThrottled extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('look_throttled');
  }
}

const isUniqueViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === 'P2002';

// ---------------------------------------------------------------------------
// Step 1: settle what is unresolved
// ---------------------------------------------------------------------------

/** PREPARED attempts of this project and, when a wallet is given, of that wallet, oldest first (the indexes allow one of each). Both kinds. */
export function unresolvedAttempts(db: PrismaClient, eventId: string, ownerWallet?: string): Promise<EventDepositAttempt[]> {
  return db.eventDepositAttempt.findMany({
    where: { state: 'PREPARED', OR: [{ eventId }, ...(ownerWallet === undefined ? [] : [{ ownerWallet }])] },
    orderBy: { createdAt: 'asc' },
  });
}

/** The transaction-level result code, or the first operation's when the transaction failed in its operations. */
function failureCode(resultXdr: string | null): string | null {
  if (!resultXdr) return null;
  try {
    let result: xdr.TransactionResultResult | xdr.InnerTransactionResultResult = xdr.TransactionResult.fromXDR(resultXdr, 'base64').result();
    if (result.switch().name === 'txFeeBumpInnerFailed' || result.switch().name === 'txFeeBumpInnerSuccess') {
      result = (result as xdr.TransactionResultResult).innerResultPair().result().result();
    }
    if (result.switch().name !== 'txFailed') return result.switch().name;
    const first = result.results()[0];
    if (!first) return 'txFailed';
    return first.switch().name === 'opInner' ? first.tr().value().switch().name : first.switch().name;
  } catch {
    return null;
  }
}

/** Looks one reserved hash up; the record must be that very transaction. */
async function lookUp(horizon: HorizonReader, attempt: EventDepositAttempt): Promise<LedgerTransaction | null> {
  const found = await horizon.transaction(attempt.txHash);
  if (found === null) return null;
  const transaction = ledgerTransaction(found, attempt.network);
  if (transaction.innerHash !== attempt.txHash) throw new HorizonUnavailableError();
  return transaction;
}

/**
 * What became of a reserved payment whose hash Horizon does not know. "Not found" is no evidence (a
 * lagging instance, a cached 404), so the answer is built as the payout worker builds its own
 * (decideReconcile in payout-reconcile.ts), on one Horizon answer:
 *   never       (a) the account, read together with the ledger that answer reflects, still has its
 *               sequence number below the payment's, and that very ledger closed more than 5 seconds
 *               after the time limit: the slot is unused and this payment can no longer take it; or
 *               (b) a verified record of the account's own history shows a different transaction
 *               holding exactly the payment's sequence number.
 *               That transaction is handed on as the holder: see recordHolder.
 *   listed      the account's history lists the payment itself: it is settled as found.
 *   unresolved  anything else. The reservation stays PREPARED.
 */
type Unseen =
  | { end: 'never'; holder: LedgerTransaction | null }
  | { end: 'listed'; transaction: LedgerTransaction }
  | { end: 'unresolved' };

async function unseen(db: PrismaClient, horizon: HorizonReader, attempt: EventDepositAttempt): Promise<Unseen> {
  const view = await horizon.accountWithLedger(attempt.ownerWallet);
  if (view === null) return { end: 'unresolved' }; // no such account in this answer: nothing is proven either way
  if (!agreesWithItsLedger(view)) return { end: 'unresolved' };
  let holder: LedgerTransaction | null = null;
  const sequence = accountSequence(view.body, attempt.ownerWallet);
  const facts = {
    record: null,
    txHash: attempt.txHash,
    txSequence: attempt.sequence,
    maxTime: Math.floor(attempt.validUntil.getTime() / 1000) + EXPIRY_MARGIN_SECONDS,
    accountSequence: sequence,
    viewLedger: view.latestLedger,
    viewLedgerCloseTime: null as number | null,
    history: [] as Awaited<ReturnType<typeof slotHistory>>['entries'],
  };
  if (sequence < attempt.sequence) {
    // The slot is unused as of the ledger this answer names; when that ledger closed decides.
    facts.viewLedgerCloseTime = ledgerCloseSeconds(await horizon.ledger(view.latestLedger), view.latestLedger);
  } else {
    const walk = await slotHistory(horizon, {
      account: attempt.ownerWallet, txHash: attempt.txHash, txSequence: attempt.sequence, networkPassphrase: attempt.network,
      from: attempt.slotCursor,
    });
    // More transactions after the slot than one look reads: the next look goes on from here, so that a
    // busy wallet is read down to the slot in a few looks instead of never.
    if (walk.next !== attempt.slotCursor) {
      await db.eventDepositAttempt.updateMany({ where: { id: attempt.id, state: 'PREPARED' }, data: { slotCursor: walk.next } });
    }
    if (walk.own !== null) {
      const transaction = ledgerTransaction(walk.own, attempt.network);
      if (transaction.innerHash !== attempt.txHash) throw new HorizonUnavailableError();
      return { end: 'listed', transaction };
    }
    facts.history = walk.entries;
    if (walk.holder !== null) holder = ledgerTransaction(walk.holder, attempt.network);
  }
  return decideReconcile(facts) === 'dead' ? { end: 'never', holder } : { end: 'unresolved' };
}

/**
 * The transaction that took a reserved payment's sequence number is one of the owner's own, and it may
 * itself be the payment, made by hand: it is judged by the deposit rules and recorded once, like any
 * record of the owner's history a look reads, before anything new is released. The look's own read of
 * the history may be served by an instance that does not show it yet. Judged for the project of the
 * reservation and for the project that asks (the wallet's reservation can be another project's); a
 * third project of the same wallet finds that payment by its own forward read, as long as its stored
 * position is not beyond it, which one consistent server guarantees.
 * Returns how many deposits it recorded for the asking project.
 */
async function recordHolder(
  db: PrismaClient,
  attempt: EventDepositAttempt,
  holder: LedgerTransaction,
  scope: { eventId: string; distributionAddress: string }
): Promise<number> {
  let recorded = 0;
  for (const eventId of new Set([attempt.eventId, scope.eventId])) {
    const event = await db.qrEvent.findUnique({ where: { id: eventId }, select: { depositMemo: true } });
    if (!event?.depositMemo) continue;
    const context = { networkPassphrase: attempt.network, distributionAddress: scope.distributionAddress, ownerWallet: attempt.ownerWallet, memo: event.depositMemo };
    const found = await examine(db, { eventId, context }, holder);
    if (eventId === scope.eventId) recorded += found;
  }
  return recorded;
}

/**
 * Settles each unresolved attempt of the project (and of the wallet, when one is
 * given). Returns how many deposits it recorded for this project. A Horizon answer
 * that proves nothing throws, and nothing is released.
 */
async function settleAttempts(
  db: PrismaClient,
  horizon: HorizonReader,
  scope: { eventId: string; ownerWallet?: string; distributionAddress: string; used?: SequencesUsed }
): Promise<number> {
  let recorded = 0;
  for (const attempt of await unresolvedAttempts(db, scope.eventId, scope.ownerWallet)) {
    recorded += await settleOne(db, horizon, attempt, scope, true);
  }
  return recorded;
}

/**
 * Settles one attempt from ledger evidence: a lookup of its hash and, when the hash is not found and
 * proveExpiry is set, the proof of unseen(). Returns how many deposits this call recorded for the
 * asking project (never one for a conversion's own transaction; see recordHolder for the other case).
 */
async function settleOne(
  db: PrismaClient,
  horizon: HorizonReader,
  attempt: EventDepositAttempt,
  scope: { eventId: string; distributionAddress: string; used?: SequencesUsed },
  proveExpiry: boolean
): Promise<number> {
  let transaction = await lookUp(horizon, attempt);
  if (!transaction) {
    // Its hash is "not found". That alone proves nothing: see unseen().
    if (!proveExpiry) return 0;
    const outcome = await unseen(db, horizon, attempt);
    if (outcome.end === 'unresolved') return 0; // stays PREPARED
    if (outcome.end === 'never') {
      // Before the reservation is over: should this fail, the next look does it again.
      const recorded = outcome.holder ? await recordHolder(db, attempt, outcome.holder, scope) : 0;
      // Its number is used on the ledger, though not by it: nothing more is built on it, by this request or another.
      if (outcome.holder) noteUsed(scope.used, attempt.ownerWallet, attempt.sequence);
      const over = { state: 'EXPIRED' as const, resolvedAt: new Date(), resultCode: outcome.holder ? SEQUENCE_TAKEN : null };
      if (attempt.kind === 'DEPOSIT') {
        await db.eventDepositAttempt.updateMany({ where: { id: attempt.id, state: 'PREPARED' }, data: over });
      } else {
        // The same proof ends a conversion: its row and its conversion together.
        await db.$transaction(async (tx) => {
          const ended = await tx.eventDepositAttempt.updateMany({ where: { id: attempt.id, state: 'PREPARED' }, data: over });
          if (ended.count > 0) await expireConversion(tx, attempt);
        });
      }
      return recorded;
    }
    transaction = outcome.transaction; // the account's own history lists it after all
  }
  return (await settleFound(db, horizon, attempt, transaction, scope.distributionAddress)) && attempt.eventId === scope.eventId ? 1 : 0;
}

/**
 * Settles one given attempt, of either kind, from ledger evidence and returns the state it is in
 * afterwards. One lookup of its hash; with proveExpiry, when the hash is not found, also the proof of
 * unseen() (the account with its ledger and that ledger, or the slot's history). Without it a "not
 * found" changes nothing. Waits for Horizon: call it with no database transaction open.
 */
export async function settleAttempt(
  db: PrismaClient,
  horizon: HorizonReader,
  attempt: EventDepositAttempt,
  distributionAddress: string,
  opts: { proveExpiry: boolean }
): Promise<EventDepositAttemptState> {
  await settleOne(db, horizon, attempt, { eventId: attempt.eventId, distributionAddress }, opts.proveExpiry);
  const now = await db.eventDepositAttempt.findMany({ where: { id: attempt.id } });
  return now[0]?.state ?? attempt.state;
}

/**
 * Settles a reservation whose payment is on the ledger: FAILED with its fee and result code, or
 * recorded as a deposit of its project (the trigger marks it VERIFIED). Returns whether this call
 * recorded the deposit.
 *
 * A CONVERSION is not a deposit and is never checked or recorded as one: it goes to
 * conversion-settle.ts and this returns false. Only a DEPOSIT row reaches verifyDeposit and
 * recordDeposit; a row of any other kind this code does not know settles nothing.
 */
async function settleFound(
  db: PrismaClient,
  horizon: HorizonReader,
  attempt: EventDepositAttempt,
  transaction: LedgerTransaction,
  distributionAddress: string
): Promise<boolean> {
  if (attempt.kind === 'CONVERSION') {
    try {
      await settleConversion(db, horizon, attempt, transaction);
    } catch (error) {
      // On the ledger and not the conversion that was released: answered as a deposit the rules refuse is.
      if (error instanceof ConversionUnverifiable) throw new AttemptUnverifiable(attempt);
      throw error;
    }
    return false;
  }
  if (attempt.kind !== 'DEPOSIT') throw new AttemptUnverifiable(attempt);
  if (!transaction.record.successful) {
    // The network charged its fee and applied nothing; the sequence number is used, so it cannot run again.
    if (transaction.feeCharged === null) throw new HorizonUnavailableError();
    await db.eventDepositAttempt.updateMany({
      where: { id: attempt.id, state: 'PREPARED' },
      data: {
        state: 'FAILED',
        resolvedAt: new Date(),
        ledger: transaction.record.ledger,
        feeChargedAtomic: transaction.feeCharged,
        resultCode: failureCode(transaction.resultXdr),
      },
    });
    return false;
  }

  // Successful: it is a deposit of the project it was reserved for, by the same rules as any other.
  const event = await db.qrEvent.findUnique({ where: { id: attempt.eventId }, select: { depositMemo: true } });
  const verdict = verifyDeposit(transaction.record, {
    networkPassphrase: attempt.network,
    distributionAddress,
    ownerWallet: attempt.ownerWallet,
    memo: event?.depositMemo ?? '',
  });
  if (!event?.depositMemo || !verdict.ok || verdict.deposit.txHash !== attempt.txHash) throw new AttemptUnverifiable(attempt);
  let alreadyRecorded: boolean;
  try {
    ({ alreadyRecorded } = await recordDeposit(db, attempt.eventId, verdict.deposit));
  } catch (error) {
    if (error instanceof Error && error.message === 'deposit_already_used') throw new AttemptUnverifiable(attempt);
    if (!isUniqueViolation(error)) throw error;
    alreadyRecorded = true; // another request recorded it at the same moment
  }
  // The trigger settled it with the deposit. This covers a deposit row that was written before the trigger
  // could see the attempt, which would otherwise hold the project and the wallet forever. Like the trigger
  // it also corrects an attempt called over meanwhile: its payment is on the ledger, so it is VERIFIED.
  await db.eventDepositAttempt.updateMany({
    where: { id: attempt.id, state: { in: ['PREPARED', 'EXPIRED'] } },
    data: { state: 'VERIFIED', resolvedAt: new Date(), ledger: transaction.record.ledger },
  });
  // And, as the trigger does, the conversion this deposit funded from is COMPLETE.
  await completeConversion(db, attempt);
  return !alreadyRecorded;
}

// ---------------------------------------------------------------------------
// Steps 5 and 6: the account and the payment
// ---------------------------------------------------------------------------

type OwnerAccount = Omit<HorizonAccountRecord, 'balances'> & {
  balances: Array<{ asset_type: string; balance: string; selling_liabilities: string }>;
};

/** The owner's account: its sequence number and the XLM it can spend. */
function spendableAccount(value: unknown): { sequence: string; spendable: bigint } {
  try {
    const account = value as OwnerAccount;
    const native = account.balances.find((balance) => balance.asset_type === 'native');
    const counts = [account.subentry_count, account.num_sponsoring ?? 0, account.num_sponsored ?? 0];
    if (typeof account.sequence !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(account.sequence) || !native ||
        counts.some((count) => !Number.isSafeInteger(count) || count < 0)) {
      throw new HorizonUnavailableError();
    }
    // Balance minus the minimum balance for its entries and sponsorships (funding.ts holds the reserve
    // arithmetic), minus what its open offers may still sell.
    const selling = parseStroops(native.selling_liabilities);
    return { sequence: account.sequence, spendable: BigInt(computeFloat(account, selling).feeFloatAtomic) };
  } catch {
    throw new HorizonUnavailableError();
  }
}

/** The network base fee, as the general builder takes it (the last ledger's base fee). The conversion's quote uses this same function for both fees it shows. */
export function baseFee(stats: unknown): bigint {
  const fee = (stats as { last_ledger_base_fee?: unknown } | null)?.last_ledger_base_fee;
  if (typeof fee !== 'string' || !/^[1-9]\d{0,9}$/.test(fee)) throw new HorizonUnavailableError();
  // An answer, but not one to pay: it goes into a transaction the organizer signs.
  if (BigInt(fee) > BigInt(MAX_FEE_STROOPS)) throw new NetworkFeeHigh();
  return BigInt(fee);
}

/** One native payment of exactly the amount due, from the owner to the distribution account, under the project's memo. */
function buildPayment(input: {
  owner: string; sequence: string; destination: string; amountAtomic: bigint; memo: string; feeAtomic: bigint; passphrase: string; maxTime: number;
}): Transaction {
  return new TransactionBuilder(new Account(input.owner, input.sequence), {
    fee: input.feeAtomic.toString(),
    networkPassphrase: input.passphrase,
    timebounds: { minTime: 0, maxTime: input.maxTime },
  })
    .addOperation(Operation.payment({ destination: input.destination, asset: Asset.native(), amount: fromAtomic(input.amountAtomic) }))
    .addMemo(Memo.text(input.memo))
    .build();
}

/** Whether a stored transaction is still the payment this project needs now. */
function stillPays(attempt: EventDepositAttempt, context: DepositContext, dueAtomic: bigint): boolean {
  if (attempt.kind !== 'DEPOSIT') return false; // a conversion pays no project
  try {
    const tx = TransactionBuilder.fromXDR(attempt.unsignedXdr, attempt.network) as Transaction;
    const payment = tx.operations[0] as Operation.Payment;
    return attempt.network === context.networkPassphrase && attempt.ownerWallet === context.ownerWallet &&
      tx.source === context.ownerWallet && tx.operations.length === 1 && payment.type === 'payment' && !payment.source &&
      payment.destination === context.distributionAddress && payment.asset.isNative() &&
      parseStroops(payment.amount) === dueAtomic && attempt.amountAtomic === dueAtomic &&
      tx.memo.type === 'text' && String(tx.memo.value) === context.memo;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

const attemptSummary = (attempt: EventDepositAttempt) => ({
  kind: attempt.kind,
  route: attempt.route,
  state: attempt.state,
  amountAtomic: attempt.amountAtomic.toString(),
  validUntil: attempt.validUntil.toISOString(),
});

/** The 200 answer: the reservation and the exact transaction it holds. */
function released(attempt: EventDepositAttempt, context: DepositContext, funding: Funding): PrepareAnswer {
  return {
    status: 200,
    body: {
      attempt: { id: attempt.id, ...attemptSummary(attempt), txHash: attempt.txHash },
      xdr: attempt.unsignedXdr,
      networkPassphrase: attempt.network,
      horizonUrl: process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org',
      deposit: {
        destination: context.distributionAddress,
        memo: context.memo,
        memoType: 'text',
        amountAtomic: attempt.amountAtomic.toString(),
        networkFeeAtomic: attempt.feeAtomic.toString(),
      },
      funding,
    },
  };
}

const inProgress = (attempt: EventDepositAttempt) =>
  refusal(409, 'funding_in_progress',
    attempt.kind === 'DEPOSIT'
      ? 'A payment for this project is already in progress. A new one can be prepared once it has been paid, has failed, or its time limit has passed.'
      : 'A USDC conversion for this project is still in progress. The payment can be prepared once the conversion has been completed, has failed, or its time limit has passed.',
    { attempt: attemptSummary(attempt) });

/** The project an attempt was prepared for. */
async function projectOf(db: PrismaClient, attempt: EventDepositAttempt): Promise<string | null> {
  const event = await db.qrEvent.findUnique({ where: { id: attempt.eventId }, select: { projectId: true } });
  return event?.projectId ?? null;
}

async function inProgressElsewhere(db: PrismaClient, attempt: EventDepositAttempt): Promise<PrepareAnswer> {
  return refusal(409, 'funding_in_progress',
    attempt.kind === 'DEPOSIT'
      ? 'This wallet has a payment in progress for another project. Finish that one, or wait for its time limit to pass, before paying this one.'
      : 'This wallet has a USDC conversion in progress for another project. Finish that one, or wait for its time limit to pass, before paying this one.',
    { otherProjectId: await projectOf(db, attempt) });
}

/** nothing_due or funding_changed, with the funding as it stands and what this request recorded. */
function dueRefusal(funding: Funding, recorded: number): PrepareAnswer {
  return BigInt(funding.shortfallAtomic) === 0n
    ? refusal(409, 'nothing_due', 'Nothing is due for this project: it is fully funded.', { funding, recorded })
    : refusal(409, 'funding_changed', 'The amount due for this project has changed. Check the new amount before paying.', { funding, recorded });
}

/** What is still due on an event row read under its lock (the funding summary's own arithmetic). */
export function dueOf(event: LockedEvent): bigint {
  const summary = summarizeFunding(
    {
      eventId: event.id,
      poolSize: event.poolSize,
      amountAtomic: BigInt(event.amountAtomic),
      fundedAtomic: BigInt(event.fundedAtomic),
      refundedAtomic: BigInt(event.refundedAtomic),
      committedAtomic: BigInt(event.spentAtomic),
      paidAtomic: 0n,
      passHeldAtomic: 0n,
      depositMemo: null,
      deposits: [],
    },
    { distributionAddress: null, networkPassphrase: '', float: null }
  );
  return BigInt(summary.shortfallAtomic);
}

// ---------------------------------------------------------------------------
// prepare
// ---------------------------------------------------------------------------

/** The project a request is about, already checked to belong to the signed-in wallet. */
export interface ProjectScope {
  project: { id: string; ownerWallet: string; createdAt: Date };
  eventId: string;
  distributionAddress: string;
}

/**
 * Runs a request's work and turns the failures that are answers into answers:
 * - a Horizon answer that proved nothing, or a reserved payment the deposit rules
 *   refuse: 502, in the asking request's words, or naming the other project of the wallet (otherProjectId)
 *   when the payment was reserved for that one;
 * - a network fee above MAX_FEE_STROOPS for the operation: 503 network_fee_high;
 * - a look at the ledger inside the interval since the last one: 429 look_throttled;
 * - the project's ledger row gone: the draft was deleted while this request was at
 *   work on it (the route had found it a moment before). Whatever the work met
 *   first (the amount due, the lock, a foreign key), the answer is the one a
 *   missing project gets, 404 project_not_found. Nothing can have been reserved:
 *   a reservation is inserted under the event row lock and then holds the draft.
 * Any other failure is rethrown.
 */
export async function answering(
  means: Means,
  eventId: string,
  work: () => Promise<PrepareAnswer>,
  words: { unavailable: string; unverifiable: string; feeHigh?: string }
): Promise<PrepareAnswer> {
  const answer = await answered(means.db, eventId, work, words);
  // Every answer says what the server's clock shows as it answers (see PrepareAnswer). Reconcile's 200
  // answer brings its own: the reading its pastLimit was decided by.
  if (typeof answer.body.serverTime === 'string') return answer;
  return { ...answer, body: { ...answer.body, serverTime: new Date(means.clock()).toISOString() } };
}

async function answered(
  db: PrismaClient,
  eventId: string,
  work: () => Promise<PrepareAnswer>,
  words: { unavailable: string; unverifiable: string; feeHigh?: string }
): Promise<PrepareAnswer> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HorizonUnavailableError) return refusal(502, 'horizon_unavailable', words.unavailable);
    if (error instanceof AttemptUnverifiable) {
      if (error.attempt.eventId === eventId) return refusal(502, 'attempt_unverifiable', words.unverifiable);
      // It stops this project too (one reservation for a wallet), but it is not this project's payment.
      return refusal(502, 'attempt_unverifiable',
        'A payment prepared earlier for another project of this wallet is on the ledger but could not be matched to that project, so this wallet can prepare nothing new.',
        { otherProjectId: await projectOf(db, error.attempt) });
    }
    if (error instanceof NetworkFeeHigh) {
      return refusal(503, 'network_fee_high', words.feeHigh ??
        'The Stellar network asks for an unusually high fee right now, so no payment was prepared. Try again later.');
    }
    if (error instanceof LookThrottled) {
      const seconds = error.retryAfterSeconds;
      return {
        status: 429,
        headers: { 'Retry-After': String(seconds) },
        body: {
          error: 'look_throttled',
          message: `This project's payments were checked a moment ago; try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`,
          retryAfterSeconds: seconds,
        },
      };
    }
    const ledgerRow = await db.qrEvent.findUnique({ where: { id: eventId }, select: { id: true } });
    if (ledgerRow === null) return refusal(404, 'project_not_found', 'Project not found');
    throw error;
  }
}

/** The project's deposit rule: its distribution address, owner and memo. */
async function depositContext(scope: ProjectScope, db: PrismaClient): Promise<DepositContext> {
  return {
    networkPassphrase: networkPassphrase(),
    distributionAddress: scope.distributionAddress,
    ownerWallet: scope.project.ownerWallet,
    memo: await ensureDepositMemo(db, scope.eventId),
  };
}

/** What a request needs besides its input: the database, the reader, the clock and the look interval. */
export interface Means {
  db: PrismaClient;
  horizon: HorizonReader;
  clock: () => number;
  lookIntervalMs: number;
  heldLookupIntervalMs: number;
}

export const meansOf = (deps: PrepareDeps): Means => ({
  db: deps.db,
  horizon: deps.horizon ?? horizonReader,
  clock: deps.clock ?? Date.now,
  lookIntervalMs: deps.lookIntervalMs ?? LOOK_INTERVAL_MS,
  heldLookupIntervalMs: deps.heldLookupIntervalMs ?? HELD_LOOKUP_INTERVAL_MS,
});

/**
 * The look at the ledger: steps 1 and 2, with no database transaction open across any Horizon read.
 * It settles what is unresolved, then reads the owner's history to the present. Returns how many
 * deposits were recorded for this project and whether the history is complete.
 *
 * It runs at most once per project and wallet in the look interval; inside it the request is answered
 * 429 look_throttled and reads nothing. The interval starts when the look starts, whatever it finds
 * (as the scan's does), except that a look ending in "incomplete" does not count: the next request
 * must be able to go on reading at once.
 *
 * first, when given, is the caller's own read of the ledger that must come BEFORE the look's reads and
 * after its pace has admitted the request (so a request held back by the pace still reads nothing):
 * prepare reads the owner's account there, see the module header. Its answer is returned as before.
 *
 * round is the request's own count. A request that starts again looks a second time without asking the
 * pace, which admitted it once; both looks read out of its one allowance of history pages, and the
 * interval then starts from the second. own: the caller has an allowance of its own in front of this
 * look (the first prepare of a conversion): this pace neither holds it back nor hears of it.
 *
 * usedUpTo: the highest sequence number of the owner that this look itself saw used on the ledger (the
 * number of an expired reservation that another transaction holds, the owner's own transactions in the
 * history it read); null when it saw none.
 */
async function look<Before = undefined>(
  scope: ProjectScope,
  context: DepositContext,
  means: Means,
  first?: () => Promise<Before>,
  round?: { again: boolean; own?: boolean; pages: PagesLeft }
): Promise<{ recorded: number; history: 'complete' | 'incomplete' | 'unreachable'; before: Before; usedUpTo: bigint | null }> {
  const { db, horizon } = means;
  const { eventId, distributionAddress } = scope;
  const ownerWallet = scope.project.ownerWallet;
  const slot = eventId + ':' + ownerWallet;
  const now = means.clock();
  const last = lastLookAt.get(slot, now);
  // A last look that lies ahead of the clock (the clock was set back) holds nothing back.
  if (!round?.again && !round?.own && last !== undefined && now >= last && now - last < means.lookIntervalMs) {
    throw new LookThrottled(Math.max(1, Math.ceil((means.lookIntervalMs - (now - last)) / 1000)));
  }
  if (!round?.own) lastLookAt.set(slot, now, now);
  const before = (first ? await first() : undefined) as Before;
  const used: SequencesUsed = { wallet: ownerWallet, upTo: null };
  const settled = await settleAttempts(db, horizon, { eventId, ownerWallet, distributionAddress, used });
  const history = await reconcileDeposits(db, horizon, {
    eventId, ownerWallet, projectCreatedAt: scope.project.createdAt, context,
    // first is the read of the owner's account: the history is then not that of an account nobody has seen.
    accountSeen: before !== undefined && before !== null,
    pages: round?.pages,
    used,
  });
  if (history.state === 'incomplete' && !round?.own) lastLookAt.delete(slot);
  return { recorded: settled + history.recorded, history: history.state, before, usedUpTo: used.upTo };
}

/**
 * The look at the ledger for a request outside this file (the quote and the prepare of a USDC
 * conversion): the same look, under the same pace per project and wallet, with the project's own
 * deposit rule. It credits every valid deposit it finds, as any look does. first is the caller's read
 * that must come before the look's reads (the owner's account: see the module header). own: the pages
 * left to a request that comes under a pace of its own instead of this one (see look).
 */
export async function lookAtLedger<Before = undefined>(
  scope: ProjectScope,
  means: Means,
  first?: () => Promise<Before>,
  own?: PagesLeft
): Promise<{ recorded: number; history: 'complete' | 'incomplete' | 'unreachable'; before: Before; usedUpTo: bigint | null }> {
  return look(scope, await depositContext(scope, means.db), means, first, own && { again: false, own: true, pages: own });
}

/**
 * Prepares the one deposit a project may have in flight, or says why not. Only a
 * 200 answer carries a transaction, and it is stored before it is returned.
 */
export function prepareDeposit(input: PrepareInput, deps: PrepareDeps): Promise<PrepareAnswer> {
  const means = meansOf(deps);
  return answering(means, input.eventId, () => prepare(input, means), {
    unavailable: 'Could not read the Stellar network, so no payment was prepared. Try again shortly.',
    unverifiable: 'A payment prepared earlier is on the ledger but could not be matched to its project, so no new payment was prepared.',
  });
}

async function prepare(input: PrepareInput, means: Means): Promise<PrepareAnswer> {
  const { db, clock } = means;
  const { eventId, distributionAddress } = input;
  const ownerWallet = input.project.ownerWallet;
  const keyHash = hashKey(input.idempotencyKey);
  // An event its organizer has ended is offered nothing, not even the bytes its own window was given
  // before the end (this call is also the page's confirmation before it submits). From the project row
  // alone, in front of every ledger read. Its reservation, if it has one, is left exactly as it is.
  if (fundingEnded(input.project)) return notOffered('event_ended');
  // Nor is a project whose gifts were all sent, by the same rule.
  if (await giftsSent(db, input.project.id)) return notOffered('gifts_sent');
  // A payment from the distribution account to itself would land, cost its fee, bring no money, and never
  // pass the deposit rules (verifyDeposit): its reservation could never be settled.
  if (ownerWallet === distributionAddress) return notOffered('distribution_wallet');
  const context = await depositContext(input, db);

  // Before any look at the ledger: what the database already holds.
  //
  // The order of refusals follows from this. funding_in_progress for a reservation inside its limit
  // (another window's, or this wallet's for another project) is answered here, after at most one
  // lookup of that reservation's hash on a pace of its own, so it comes before any look_throttled:
  // look_throttled stands only in front of a request that goes on to the look below, and the
  // preparing window asking again is not one.
  const held = await unresolvedAttempts(db, eventId, ownerWallet);
  const here = held.find((attempt) => attempt.eventId === eventId);
  const other = held.find((attempt) => attempt.eventId !== eventId);
  // This window's own reservation is a DEPOSIT it prepared. A CONVERSION of this project is always a
  // transaction in the way, whatever key prepared it: nothing of it is ever released from here.
  const mine = here && ownDeposit(here, keyHash) ? here : null;
  const now = clock();
  // By this server's clock its payment may still be applied. (The clock only spares reads: it expires nothing.)
  const mayStillLand = (attempt: EventDepositAttempt) => now <= attempt.validUntil.getTime() + EXPIRY_MARGIN_SECONDS * 1000;
  // Another window's reservation, or this wallet's reservation for another project, inside its limit.
  const inTheWay = here ? (mine ? null : here) : (other ?? null);
  let recordedBefore = 0;
  if (inTheWay && mayStillLand(inTheWay)) {
    const lookedUp = await lookUpHeld(input, inTheWay, means);
    if (lookedUp.answer) return lookedUp.answer;
    recordedBefore = lookedUp.recorded; // it is settled, and the request goes on as an ordinary prepare
  }
  // The preparing window asking again while its time limit is ahead: one read, the lookup of its own hash.
  if (mine && mine.validUntil.getTime() > now) {
    const answer = await askAgain(input, mine, context, means);
    if (answer) return answer;
  }
  return lookAndReserve(input, context, means, { recorded: recordedBefore, pages: { left: HISTORY_PAGE_BUDGET }, usedUpTo: null });
}

/**
 * Steps 0 to 7 of prepare. recorded: what this request has recorded so far. pages: the history pages it
 * may still read. usedUpTo: null in the first round; in the one second round, the sequence number up to
 * which the wallet's numbers are used (by its settled attempts, or as the first round's look saw on the
 * ledger), which the first round's account answer was behind.
 */
async function lookAndReserve(
  input: PrepareInput,
  context: DepositContext,
  means: Means,
  round: { recorded: number; pages: PagesLeft; usedUpTo: bigint | null }
): Promise<PrepareAnswer> {
  const { db, horizon, clock } = means;
  const { eventId, distributionAddress } = input;
  const ownerWallet = input.project.ownerWallet;
  const keyHash = hashKey(input.idempotencyKey);

  // 0. The owner's account, then 1. settle what is unresolved, and 2. reconcile the owner's history: the
  // look at the ledger. The account answer comes first and is the one the payment is built on (step 6).
  const looked = await look(input, context, means, async () => {
    const answer = await horizon.account(ownerWallet);
    // The same answer once more, from a server that is behind what this database has settled: no usable answer.
    if (round.usedUpTo !== null && accountSequence(answer, ownerWallet) < round.usedUpTo) throw new HorizonUnavailableError();
    return answer;
  }, { again: round.usedUpTo !== null, pages: round.pages });
  const accountAnswer = looked.before;
  const { history } = looked;
  const recorded = round.recorded + looked.recorded;
  if (history === 'unreachable') {
    return refusal(409, 'history_unreachable',
      "The Stellar server's history does not reach back far enough to rule out an earlier payment, so no payment was prepared. If you already paid, enter its transaction hash.");
  }
  if (history === 'incomplete') {
    return refusal(409, 'history_incomplete',
      "This wallet's payment history is still being read, so no payment was prepared yet. Check again in a moment.");
  }

  // 3. Still unresolved? Only the window that prepared this project's attempt goes on.
  const unresolved = await unresolvedAttempts(db, eventId, ownerWallet);
  const still = unresolved.find((attempt) => attempt.eventId === eventId) ?? null;
  if (still && !ownDeposit(still, keyHash)) return inProgress(still);
  const again = still;
  const elsewhere = unresolved.find((attempt) => attempt.eventId !== eventId);
  if (!again && elsewhere) return inProgressElsewhere(db, elsewhere);

  // 4. What is due.
  const funding = await loadFunding(db, eventId);
  const due = BigInt(funding.shortfallAtomic);
  if (due === 0n || due !== input.expectedDueAtomic) return dueRefusal(funding, recorded);
  if (again) return releaseStored(db, input.project.id, again, context, due, funding, recorded, clock);

  // 5. The account as it was read before the look (never a later answer), and the network fee
  // (Horizon, no transaction open).
  if (accountAnswer === null) {
    return refusal(422, 'account_not_found', 'This wallet has no account on the Stellar network yet. Add XLM to it first.');
  }
  // From the account again, once, while this request may still read a history page. Nothing is reserved.
  const startAgain = async (upTo: bigint): Promise<PrepareAnswer> =>
    round.usedUpTo !== null || round.pages.left <= 0 ? justEnded() : lookAndReserve(input, context, means, { recorded, pages: round.pages, usedUpTo: upTo });
  // The look saw a transaction of the owner's that was applied after that answer: its next number is used.
  if (looked.usedUpTo !== null && accountSequence(accountAnswer, ownerWallet) < looked.usedUpTo) return startAgain(looked.usedUpTo);
  const account = spendableAccount(accountAnswer);
  const feeAtomic = baseFee(await horizon.feeStats());
  const neededAtomic = due + feeAtomic;
  if (account.spendable < neededAtomic) {
    return refusal(422, 'insufficient_xlm', 'This wallet does not hold enough spendable XLM for the payment and its network fee.',
      { neededAtomic: neededAtomic.toString() });
  }

  // 6. Build: that account answer's sequence + 1, valid for 120 seconds of whole-second time.
  const maxTime = Math.floor(clock() / 1000) + PAYMENT_VALID_SECONDS;
  const tx = buildPayment({
    owner: ownerWallet, sequence: account.sequence, destination: distributionAddress, amountAtomic: due,
    memo: context.memo, feeAtomic, passphrase: context.networkPassphrase, maxTime,
  });

  // 7. Reserve, then release: one short transaction under the event row lock.
  let attempt: EventDepositAttempt;
  try {
    attempt = await db.$transaction(async (reserving) => {
      const locked = await lockEventForSpend(reserving, eventId);
      if (dueOf(locked) !== input.expectedDueAtomic) throw new DueChanged();
      // The organizer may have ended the event, or sent the gifts, while this request was reading the ledger.
      const reason = await notOfferedNow(reserving, input.project.id);
      if (reason) throw new NotOfferedMeanwhile(reason);
      // After a USDC conversion this deposit is the one that funds from it; and a released deposit
      // ends the project's unsigned quote, so a conversion cannot be prepared beside it later.
      const link = await linkDeposit(reserving, eventId, ownerWallet);
      await cancelLiveQuotes(reserving, eventId);
      const reserved = await reserving.eventDepositAttempt.create({
        data: {
          eventId,
          ownerWallet,
          network: context.networkPassphrase,
          kind: 'DEPOSIT',
          route: link.route,
          conversionId: link.conversionId,
          keyHash,
          txHash: tx.hash().toString('hex'),
          unsignedXdr: tx.toXDR(),
          sequence: BigInt(tx.sequence),
          amountAtomic: due,
          feeAtomic: BigInt(tx.fee),
          validUntil: new Date(maxTime * 1000),
        },
      });
      await refuseUsedSequence(reserving, reserved);
      return reserved;
    });
  } catch (error) {
    if (error instanceof DueChanged) return dueRefusal(await loadFunding(db, eventId), recorded);
    if (error instanceof NotOfferedMeanwhile) return notOffered(error.reason);
    if (error instanceof SequenceUsed) return startAgain(error.upTo);
    if (!isUniqueViolation(error)) throw error;
    // Another request reserved first. Its transaction is the project's one transaction; ours is discarded.
    const winners = await unresolvedAttempts(db, eventId, ownerWallet);
    const winner = winners.find((other) => other.eventId === eventId);
    if (winner && ownDeposit(winner, keyHash)) return releaseStored(db, input.project.id, winner, context, due, funding, recorded, clock);
    if (winner) return inProgress(winner);
    const other = winners.find((candidate) => candidate.eventId !== eventId);
    if (other) return inProgressElsewhere(db, other);
    return justEnded();
  }
  return released(attempt, context, funding);
}

/** What stood in the way a moment ago is over already: the page asks again. */
const justEnded = (): PrepareAnswer =>
  refusal(409, 'funding_in_progress', 'A payment for this project is already in progress. Check again in a moment.');

/** The resultCode of an EXPIRED attempt whose sequence number another transaction of the wallet holds on the ledger. */
const SEQUENCE_TAKEN = 'sequence_taken';

/**
 * Refuses a reservation whose sequence number is not above the highest one that is known to be used of
 * this wallet's on this network, by its settled attempts: landed (VERIFIED), failed there (FAILED), or
 * proven over because another transaction holds its number (EXPIRED, sequence_taken). The ledger could
 * only refuse its transaction. An EXPIRED attempt whose number nobody took never reached the ledger and
 * used none.
 *
 * Asked inside the reserving transaction and AFTER its insert, not before it: while the other attempt
 * is PREPARED the insert itself is refused (one per wallet), so once the insert has passed, that attempt
 * is settled and committed, and this read sees it. Asked before the insert, one that is settled between
 * the two would be missed. The reservation goes with the transaction.
 */
export async function refuseUsedSequence(tx: Db, reserved: EventDepositAttempt): Promise<void> {
  const { _max: highest } = await tx.eventDepositAttempt.aggregate({
    where: {
      ownerWallet: reserved.ownerWallet,
      network: reserved.network,
      OR: [{ state: { in: ['VERIFIED', 'FAILED'] } }, { state: 'EXPIRED', resultCode: SEQUENCE_TAKEN }],
    },
    _max: { sequence: true },
  });
  if (highest.sequence !== null && highest.sequence >= reserved.sequence) throw new SequenceUsed(highest.sequence);
}

/** Whether a reservation is a deposit this window prepared: the only row prepare ever releases again. (After the look the kind is asked twice: stillPays refuses any other row as well.) */
const ownDeposit = (attempt: EventDepositAttempt, keyHash: string): boolean => attempt.kind === 'DEPOSIT' && attempt.keyHash === keyHash;

/**
 * A reservation in this request's way inside its time limit (another window's reservation of this
 * project, or this wallet's reservation for another project): one read of the ledger, the lookup of
 * that reservation's own hash, at most once per asking project and wallet in the lookup's interval.
 * Without it a payment that has already landed, made in a browser that closed before it reported the
 * hash, would be "in progress" to every other browser until its time limit had passed.
 * - Inside the interval of the last such lookup: funding_in_progress from the database, no read.
 * - Not found, or no usable answer from Horizon: funding_in_progress, no further read, and nothing is
 *   settled. A "not found" is never evidence; a reservation is ended only by the proof in unseen().
 * - Found (the record of that very transaction, see lookUp): settled exactly as step 1 settles it.
 *   Successful and valid, for this project: recorded once, and the answer is nothing_due or
 *   funding_changed with what was recorded, so the page can say an earlier payment was found.
 *   Failed on the ledger: FAILED with its fee. For another project: recorded for that project.
 *   In those two cases, and when the same amount is due again, answer is null: the request goes on as
 *   an ordinary prepare, with every later check (the look and its pace, the amount due under the lock).
 *   A CONVERSION found on the ledger is settled as a conversion (it credits nothing, so there is no
 *   amount to work out again here), and the request goes on likewise: this is how "Fund event" finds a
 *   conversion that landed in a window that closed before it could confirm it.
 * The interval starts when the lookup starts, whatever it finds.
 */
async function lookUpHeld(
  input: PrepareInput,
  held: EventDepositAttempt,
  means: Means
): Promise<{ answer: PrepareAnswer | null; recorded: number }> {
  const { db } = means;
  const here = held.eventId === input.eventId;
  const inFlight = async () => ({ answer: here ? inProgress(held) : await inProgressElsewhere(db, held), recorded: 0 });
  const slot = input.eventId + ':' + input.project.ownerWallet;
  const now = means.clock();
  const last = lastHeldLookupAt.get(slot, now);
  // As for the look: a last lookup that lies ahead of the clock (the clock was set back) holds nothing back.
  if (last !== undefined && now >= last && now - last < means.heldLookupIntervalMs) return inFlight();
  lastHeldLookupAt.set(slot, now, now);
  let found: LedgerTransaction | null;
  let recordedNow = false;
  try {
    found = await lookUp(means.horizon, held);
    if (found) recordedNow = await settleFound(db, means.horizon, held, found, input.distributionAddress);
  } catch (error) {
    // No usable answer (Horizon did not answer, or answered with another transaction's record) is no
    // evidence either: what the database holds stands. A payment the deposit rules refuse is rethrown.
    if (!(error instanceof HorizonUnavailableError)) throw error;
    return inFlight();
  }
  if (!found) return inFlight();
  const recorded = recordedNow && here ? 1 : 0;
  // The amount due is worked out again only after a deposit: a conversion changed nothing that is due.
  if (here && held.kind === 'DEPOSIT' && found.record.successful) {
    const funding = await loadFunding(db, input.eventId);
    const due = BigInt(funding.shortfallAtomic);
    if (due === 0n || due !== input.expectedDueAtomic) return { answer: dueRefusal(funding, recorded), recorded };
  }
  return { answer: null, recorded };
}

/**
 * The preparing window asking again while its reservation is unresolved and its time limit ahead: one
 * read of the ledger, the lookup of its own hash, and no look (so it is never throttled).
 * - Not on the ledger: the database checks (the amount still due, the limit ahead), then the stored
 *   transaction, byte for byte.
 * - On the ledger and successful: recorded; the answer is nothing_due, or funding_changed when
 *   something else is due now.
 * Returns null when a new payment is needed (the payment failed on the ledger, or the same amount is due
 * again): that takes a look, like any other prepare.
 */
async function askAgain(input: PrepareInput, mine: EventDepositAttempt, context: DepositContext, means: Means): Promise<PrepareAnswer | null> {
  const { db } = means;
  // Only a deposit is ever asked for again here (see ownDeposit); anything else is a transaction in the way.
  if (mine.kind !== 'DEPOSIT') return inProgress(mine);
  const found = await lookUp(means.horizon, mine);
  const recorded = found && (await settleFound(db, means.horizon, mine, found, input.distributionAddress)) ? 1 : 0;
  const funding = await loadFunding(db, input.eventId);
  const due = BigInt(funding.shortfallAtomic);
  if (due === 0n || due !== input.expectedDueAtomic) return dueRefusal(funding, recorded);
  return found ? null : releaseStored(db, input.project.id, mine, context, due, funding, recorded, means.clock);
}

/**
 * The preparing window asking again (a retry, or the check after the wallet
 * answered): the stored transaction byte for byte, while it is still the payment
 * due and its time limit is ahead of this server's clock. Otherwise a refusal,
 * and never a transaction.
 */
function releaseAgain(
  attempt: EventDepositAttempt,
  context: DepositContext,
  due: bigint,
  funding: Funding,
  recorded: number,
  clock: () => number
): PrepareAnswer {
  if (attempt.amountAtomic !== due) {
    return refusal(409, 'funding_changed', 'The amount due for this project has changed since its payment was prepared. Check the new amount before paying.',
      { funding, recorded });
  }
  // It was built for another owner, network or distribution account, or it is not a deposit at all (a
  // conversion's bytes are never released by the deposit's prepare, whoever asks: stillPays refuses any row
  // that is not a DEPOSIT): still in flight, and not this window's to send.
  if (!stillPays(attempt, context, due)) return inProgress(attempt);
  if (attempt.validUntil.getTime() <= clock()) {
    return refusal(409, 'payment_expired', 'The time limit of the prepared payment has passed, so it was not released again. Ask for a new payment.');
  }
  return released(attempt, context, funding);
}

/**
 * releaseAgain, as every request reaches it: whether the project is still offered a payment is read
 * once more first, with every ledger read of the request behind it. The organizer may have ended the
 * event, or sent the gifts, while the request waited for Horizon.
 */
async function releaseStored(db: PrismaClient, projectId: string, ...stored: Parameters<typeof releaseAgain>): Promise<PrepareAnswer> {
  const reason = await notOfferedNow(db, projectId);
  return reason ? notOffered(reason) : releaseAgain(...stored);
}

// ---------------------------------------------------------------------------
// reconcile ("Check again")
// ---------------------------------------------------------------------------

export interface ReconcileProjectInput extends ProjectScope {
  /** The asking window's key, when it sent one. It only decides `mine`. */
  idempotencyKey?: string;
}

/**
 * Steps 1 and 2 alone, for the page's "Check again": settles an earlier
 * reservation from ledger evidence, reads the owner's history to the present and
 * records every valid deposit it finds. It never builds, reserves or releases a
 * payment, and its answer never carries a transaction.
 *
 * 200 { funding, recorded, attempt, otherProjectId, serverTime }:
 *   attempt         null, or this project's reservation that is still unresolved after
 *                   step 1: { kind, route, state: 'PREPARED', amountAtomic, validUntil, mine,
 *                   pastLimit }, and txHash when mine is true. kind: DEPOSIT, or CONVERSION
 *                   (a USDC conversion in progress; for it mine is always false and
 *                   amountAtomic is the XLM it buys). mine: the asking window's
 *                   key is the one that prepared it (false without a key). pastLimit: its
 *                   validUntil is at or before this server's clock, so its time limit has
 *                   passed but no ledger has yet proven it over (the clock itself expires
 *                   nothing). txHash: the hash of the payment that window was given, so
 *                   that it can recognise the payment it holds from before a reload;
 *                   another window's reservation never shows its hash.
 *   otherProjectId  the project of this wallet's unresolved reservation for another
 *                   project, or null.
 *   serverTime      this server's clock at the moment of the answer, the same reading
 *                   pastLimit was decided by.
 * Formats as in every answer of the reservation (see PrepareAnswer).
 */
export function reconcileProject(input: ReconcileProjectInput, deps: PrepareDeps): Promise<PrepareAnswer> {
  const means = meansOf(deps);
  const { db, clock } = means;
  return answering(means, input.eventId, async () => {
    const { recorded, history } = await look(input, await depositContext(input, db), means);
    if (history === 'unreachable') {
      return refusal(409, 'history_unreachable',
        "The Stellar server's history does not reach back far enough to rule out an earlier payment. If you already paid, enter its transaction hash.");
    }
    if (history === 'incomplete') {
      return refusal(409, 'history_incomplete', "This wallet's payment history is still being read. Check again in a moment.");
    }
    const unresolved = await unresolvedAttempts(db, input.eventId, input.project.ownerWallet);
    const reservation = unresolved.find((attempt) => attempt.eventId === input.eventId);
    const elsewhere = unresolved.find((attempt) => attempt.eventId !== input.eventId);
    const keyHash = input.idempotencyKey === undefined ? null : hashKey(input.idempotencyKey);
    // "mine" is a deposit this window prepared. A conversion is never this page's payment to send or to
    // recognise by its hash: it is reported with its kind, mine false and no hash.
    const mine = reservation !== undefined && keyHash !== null && ownDeposit(reservation, keyHash);
    const funding = await loadFunding(db, input.eventId);
    const otherProjectId = elsewhere ? await projectOf(db, elsewhere) : null;
    const now = clock(); // one reading for pastLimit and for serverTime
    return {
      status: 200,
      body: {
        funding,
        recorded,
        attempt: reservation
          ? {
              ...attemptSummary(reservation),
              mine,
              pastLimit: reservation.validUntil.getTime() <= now,
              // Its hash goes to the window that prepared it, and to nobody else.
              ...(mine ? { txHash: reservation.txHash } : {}),
            }
          : null,
        otherProjectId,
        serverTime: new Date(now).toISOString(),
      },
    };
  }, {
    unavailable: 'Could not read the Stellar network, so nothing could be checked. Try again shortly.',
    unverifiable: 'A payment prepared earlier is on the ledger but could not be matched to its project.',
  });
}

/**
 * The readers of a PREPARED row that are not exported for use, named for the tests of their branch
 * on kind (conversion-kind-guards.test.ts): each must fail closed for a row that is not a deposit,
 * also where a caller already checks. Nothing else may call these.
 */
export const kindReaders = { settleFound, askAgain, releaseAgain, stillPays };

// ---------------------------------------------------------------------------
// Deleting a draft that has a reservation
// ---------------------------------------------------------------------------

/**
 * Step 1 for one project alone, before its draft is deleted: what the ledger says
 * became of the project's unresolved reservation (paid, failed, or run out of time).
 * Waits for Horizon, so it is called with no database transaction open. A Horizon
 * answer that proves nothing throws HorizonUnavailableError and nothing is deleted.
 */
export async function settleProjectReservations(
  db: PrismaClient,
  scope: { eventId: string; distributionAddress: string },
  horizon: HorizonReader = horizonReader
): Promise<void> {
  try {
    await settleAttempts(db, horizon, scope);
  } catch (error) {
    // On the ledger and successful, yet not a deposit of its project by the rules: it stays
    // unresolved, and an unresolved reservation keeps the draft (clearReservationsForDelete).
    if (!(error instanceof AttemptUnverifiable)) throw error;
  }
}

/** Why a draft's reservations keep it from being deleted. */
export type ReservationHold = 'payment_in_progress' | 'has_money_history';

/**
 * The reservations of a draft that is about to be deleted, inside the deleting
 * transaction and under the event row lock (no reservation can be added meanwhile:
 * prepare takes the same lock). Which states hold the draft and which go with it:
 *   PREPARED            its payment may still be on its way: payment_in_progress
 *   VERIFIED or FAILED  a payment for it reached the ledger: has_money_history
 *   EXPIRED             never landed, nothing moved: removed here, so that the event
 *                       row can be deleted (the reservation's foreign key restricts it)
 * One rule for both kinds: a conversion's row holds or goes exactly as a deposit's does. EXPIRED
 * means proven over by the reservation's single-answer proof and nothing else: a row past its time
 * limit by this server's clock is still PREPARED and still holds the draft. With the expired rows go
 * the draft's quotes that never moved anything (conversion-settle.ts, deleteUnissued).
 * Returns what holds the draft, or null after removing the expired ones.
 */
export async function clearReservationsForDelete(tx: Db, eventId: string): Promise<ReservationHold | null> {
  const reservations = await tx.eventDepositAttempt.findMany({ where: { eventId }, select: { state: true } });
  const states = new Set(reservations.map((reservation) => reservation.state));
  if (states.has('PREPARED')) return 'payment_in_progress';
  if (states.has('VERIFIED') || states.has('FAILED')) return 'has_money_history';
  if (reservations.length > 0) await tx.eventDepositAttempt.deleteMany({ where: { eventId, state: 'EXPIRED' } });
  await deleteUnissued(tx, eventId);
  return null;
}
