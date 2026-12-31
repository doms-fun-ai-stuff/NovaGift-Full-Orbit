/**
 * Event funding: the per-event ledger that caps what each Studio event can pay.
 * A STANDARD project uses the same ledger row (eventType DIRECT, poolSize 1,
 * amount = the recipients' total), so everything here applies to it unchanged.
 *
 * Every event pays from one shared distribution account. A host funds an event
 * with a native XLM payment to that account carrying the event's text memo; the
 * server verifies the deposit on Horizon and records it. Spending is capped per
 * event at min(verified deposits, poolSize x amount), so one event can never spend
 * another event's money even though the coins sit in the same account. The
 * operator's own XLM in the account (the "float") pays the base reserve and the
 * network fees and is reported separately from every gift budget.
 *
 * Amounts are stroops (1 XLM = 10,000,000) held as BigInt and sent as decimal
 * strings, so no amount ever passes through a floating-point number.
 */
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { EventDeposit, Prisma, PrismaClient, QrEvent } from '@prisma/client';
import {
  FeeBumpTransaction,
  Keypair,
  Networks,
  TransactionBuilder,
  type Operation,
  type Transaction,
} from '@stellar/stellar-sdk';
import { now } from './clock.js';
import { isLoopbackUrl } from './stellar-net.js';

const BASE_RESERVE_STROOPS = 5_000_000n; // 0.5 XLM per base entry
const HORIZON_TIMEOUT_MS = 8_000;
// The float is decoration on every Studio read: it is cached briefly and never
// holds a response back for long, whatever Horizon does.
const FLOAT_CACHE_MS = 30_000;
const FLOAT_WAIT_MS = 1_500;
const MEMO_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 symbols, no 0/O or 1/I
const MEMO_LENGTH = 10;

// ---------------------------------------------------------------------------
// Wire types: every stroop amount is a decimal string, and for any event
// funded = paid + reserved + available + excess + refunded holds exactly.
// ---------------------------------------------------------------------------

export interface AccountFloat {
  balanceAtomic: string;
  reserveAtomic: string;
  liabilitiesAtomic: string;
  feeFloatAtomic: string;
}

export interface DepositView {
  txHash: string;
  source: string;
  amountAtomic: string;
  ledger: number;
  createdAt: string;
  explorerUrl: string | null;
}

export interface Funding {
  eventId: string;
  assetCode: 'XLM';
  requiredAtomic: string;
  fundedAtomic: string;
  paidAtomic: string;
  reservedAtomic: string;
  availableAtomic: string;
  excessAtomic: string;
  /** Unspent funds sent back to the host (counted when the refund is queued). */
  refundedAtomic: string;
  shortfallAtomic: string;
  isFullyFunded: boolean;
  deposit: {
    destination: string;
    memo: string;
    memoType: 'text';
    amountDueAtomic: string;
    networkPassphrase: string;
  } | null;
  deposits: DepositView[];
  float: AccountFloat | null;
}

// ---------------------------------------------------------------------------
// Small helpers shared by the funding and payout code
// ---------------------------------------------------------------------------

/** Parses a Horizon or user amount such as "6.0000000" into stroops, refusing anything inexact. */
export function parseStroops(amount: string): bigint {
  if (!/^\d+(\.\d{1,7})?$/.test(amount)) throw new Error(`invalid_amount:${amount}`);
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, '0'));
}

/** Prisma Decimal (or a plain string in tests) to stroops; toFixed avoids exponent notation. */
export function decimalToStroops(value: unknown): bigint {
  if (value === null || value === undefined) return 0n;
  const text =
    typeof value === 'object' && value !== null && 'toFixed' in value
      ? (value as { toFixed(digits: number): string }).toFixed(7)
      : String(value);
  return parseStroops(text);
}

const minBig = (a: bigint, b: bigint) => (a < b ? a : b);
const maxBig = (a: bigint, b: bigint) => (a > b ? a : b);

/**
 * Public explorer link, offered only for real Testnet transactions (the only
 * network this build pays on). The local simulator also uses the Testnet
 * passphrase, but its hashes exist nowhere public, so a loopback Horizon gets
 * no link rather than a broken one.
 */
export function explorerTxUrl(
  txHash: string,
  networkPassphrase: string,
  horizonUrl = process.env.HORIZON_URL ?? ''
): string | null {
  if (networkPassphrase !== Networks.TESTNET || isLoopbackUrl(horizonUrl)) return null;
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

/** The shared distribution account's G address, or null when DISTRIBUTION_SECRET is missing or invalid. */
export function distributionAddress(secret = process.env.DISTRIBUTION_SECRET): string | null {
  if (!secret) return null;
  try {
    return Keypair.fromSecret(secret).publicKey();
  } catch {
    return null;
  }
}

export function networkPassphrase(): string {
  return process.env.NETWORK_PASSPHRASE || Networks.TESTNET;
}

export class HorizonUnavailableError extends Error {
  constructor() {
    super('horizon_unavailable');
  }
}

/**
 * GET a Horizon resource with a timeout and parse its JSON. Returns null on 404
 * and throws HorizonUnavailableError for anything else that is not a clean
 * answer (a 429 rate limit included), so callers that move or record money fail
 * closed. Uses fetch so the QA harness can intercept it.
 */
async function horizonRequest<T>(path: string, timeoutMs: number): Promise<{ body: T; headers: Headers } | null> {
  const base = (process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org').replace(/\/+$/, '');
  let response: Response;
  try {
    response = await fetch(base + path, {
      headers: { Accept: 'application/json' },
      // A redirect is never followed: an answer about money comes from the address that was asked, or not at all.
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new HorizonUnavailableError();
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new HorizonUnavailableError();
  try {
    const body = await response.json() as T;
    if (body === null) throw new HorizonUnavailableError(); // Only an HTTP 404 establishes absence.
    return { body, headers: response.headers };
  } catch {
    throw new HorizonUnavailableError();
  }
}

export async function horizonGet<T>(path: string, timeoutMs = HORIZON_TIMEOUT_MS): Promise<T | null> {
  return (await horizonRequest<T>(path, timeoutMs))?.body ?? null;
}

/**
 * Like horizonGet, plus the ledger the answer reflects. Horizon sends
 * Latest-Ledger on account resources, and it is the only read that says which
 * ledger it saw; without it the answer cannot be placed in time, so a missing or
 * malformed header counts as Horizon being unavailable.
 */
export async function horizonGetWithLedger<T>(
  path: string,
  timeoutMs = HORIZON_TIMEOUT_MS
): Promise<{ body: T; latestLedger: number } | null> {
  const answer = await horizonRequest<T>(path, timeoutMs);
  if (!answer) return null;
  const header = answer.headers.get('Latest-Ledger');
  if (!header || !/^[1-9]\d*$/.test(header) || !Number.isSafeInteger(Number(header))) throw new HorizonUnavailableError();
  const latestLedger = Number(header);
  return { body: answer.body, latestLedger };
}

// ---------------------------------------------------------------------------
// Deposit memo
// ---------------------------------------------------------------------------

/** "NG-" plus 10 unbiased base32 symbols (256 is a multiple of 32), 13 bytes of MEMO_TEXT. */
export function generateDepositMemo(): string {
  const bytes = randomBytes(MEMO_LENGTH);
  let memo = 'NG-';
  for (const byte of bytes) memo += MEMO_ALPHABET[byte % MEMO_ALPHABET.length];
  return memo;
}

/** The Prisma client, or the client inside an interactive transaction. */
export type Db = PrismaClient | Prisma.TransactionClient;

/** Gives a legacy event (created before memos existed) its memo exactly once. */
export async function ensureDepositMemo(db: Db, eventId: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const event = await db.qrEvent.findUnique({ where: { id: eventId }, select: { depositMemo: true } });
    if (!event) throw new Error('event_not_found');
    if (event.depositMemo) return event.depositMemo;
    try {
      await db.qrEvent.updateMany({
        where: { id: eventId, depositMemo: null },
        data: { depositMemo: generateDepositMemo() },
      });
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== 'P2002') throw error; // memo collision: draw again
    }
  }
  throw new Error('deposit_memo_unavailable');
}

// ---------------------------------------------------------------------------
// Deposit verification (pure)
// ---------------------------------------------------------------------------

export type DepositError =
  | 'deposit_failed'
  | 'deposit_wrong_network'
  | 'deposit_bad_shape'
  | 'deposit_wrong_source'
  | 'deposit_wrong_destination'
  | 'deposit_wrong_asset'
  | 'deposit_memo_mismatch';

/** The fields of a Horizon transaction record the verification relies on. */
export interface HorizonTransactionRecord {
  hash: string;
  successful: boolean;
  ledger: number;
  envelope_xdr: string;
  result_xdr?: string;
}

/**
 * A record says twice whether the payment went through: in its flag and in its own result. When the two differ, the
 * record is no answer. Only the result's code is read, the four bytes after the fee (0 went through, 1 went through
 * inside a sponsor's transaction): this runs over every row of an account's history, where a newer network's row can
 * hold more than this library knows.
 */
export function requireOneOutcome(record: { successful: boolean; result_xdr?: string | null }): void {
  if (!record.result_xdr) return;
  const result = Buffer.from(record.result_xdr, 'base64');
  const code = result.length < 12 ? null : result.readInt32BE(8);
  if (code === null || (code === 0 || code === 1) !== record.successful) throw new HorizonUnavailableError();
}

export interface DepositContext {
  networkPassphrase: string;
  distributionAddress: string;
  ownerWallet: string | null;
  memo: string;
}

export interface VerifiedDeposit {
  /** Dedupe key: the inner transaction hash when the deposit was fee-bumped. */
  txHash: string;
  source: string;
  amountAtomic: bigint;
  ledger: number;
}

export type DepositVerdict = { ok: true; deposit: VerifiedDeposit } | { ok: false; error: DepositError };

function memoText(tx: Transaction): string | null {
  if (tx.memo.type !== 'text' || tx.memo.value === null) return null;
  const value = tx.memo.value as string | Buffer;
  return typeof value === 'string' ? value : value.toString('utf8');
}

/**
 * Decides whether a Horizon transaction record is a valid deposit for one event.
 * Everything is re-derived from the signed envelope rather than trusted from
 * Horizon's summary fields: the envelope is what the network executed. Throws
 * HorizonUnavailableError when the record contradicts itself.
 */
export function verifyDeposit(record: HorizonTransactionRecord, ctx: DepositContext): DepositVerdict {
  const fail = (error: DepositError): DepositVerdict => ({ ok: false, error });
  requireOneOutcome(record);
  if (record.successful !== true) return fail('deposit_failed');

  let envelope: Transaction | FeeBumpTransaction;
  try {
    envelope = TransactionBuilder.fromXDR(record.envelope_xdr, ctx.networkPassphrase);
  } catch {
    return fail('deposit_bad_shape');
  }
  const inner = envelope instanceof FeeBumpTransaction ? envelope.innerTransaction : envelope;
  const innerHash = inner.hash().toString('hex');
  // A transaction signed for another network still decodes, but its hash under
  // our passphrase differs from the hash the network recorded.
  if (record.hash !== envelope.hash().toString('hex') && record.hash !== innerHash) {
    return fail('deposit_wrong_network');
  }

  if (inner.operations.length !== 1 || inner.operations[0].type !== 'payment') return fail('deposit_bad_shape');
  const payment = inner.operations[0] as Operation.Payment;
  const owner = ctx.ownerWallet;
  if (!owner || inner.source !== owner || (payment.source && payment.source !== owner)) {
    return fail('deposit_wrong_source');
  }
  // The distribution account paying itself moves no money into it.
  if (inner.source === ctx.distributionAddress) return fail('deposit_wrong_source');
  if (payment.destination !== ctx.distributionAddress) return fail('deposit_wrong_destination');
  if (!payment.asset.isNative()) return fail('deposit_wrong_asset');
  if (memoText(inner) !== ctx.memo) return fail('deposit_memo_mismatch');

  return {
    ok: true,
    deposit: { txHash: innerHash, source: inner.source, amountAtomic: parseStroops(payment.amount), ledger: record.ledger },
  };
}

/**
 * Records a verified deposit against one event, once. The event row is locked so
 * the funded total and the deposit row move together; the unique txHash makes a
 * deposit fund at most one event. Throws deposit_already_used for another event's
 * deposit (a concurrent insert surfaces as Prisma P2002, which the caller maps).
 */
export async function recordDeposit(
  db: PrismaClient,
  eventId: string,
  verified: VerifiedDeposit
): Promise<{ deposit: EventDeposit; alreadyRecorded: boolean }> {
  const result = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "QrEvent" WHERE "id" = ${eventId} FOR UPDATE`;
    const existing = await tx.eventDeposit.findUnique({ where: { txHash: verified.txHash } });
    if (existing) {
      if (existing.eventId !== eventId) throw new Error('deposit_already_used');
      return { deposit: existing, alreadyRecorded: true };
    }
    const deposit = await tx.eventDeposit.create({ data: { eventId, ...verified } });
    await tx.qrEvent.update({ where: { id: eventId }, data: { fundedAtomic: { increment: verified.amountAtomic } } });
    return { deposit, alreadyRecorded: false };
  });
  if (!result.alreadyRecorded) invalidateFloat(); // the account balance just changed
  return result;
}

export function serializeDeposit(
  deposit: { txHash: string; source: string; amountAtomic: bigint; ledger: number; createdAt: Date },
  passphrase: string
): DepositView {
  return {
    txHash: deposit.txHash,
    source: deposit.source,
    amountAtomic: deposit.amountAtomic.toString(),
    ledger: deposit.ledger,
    createdAt: deposit.createdAt.toISOString(),
    explorerUrl: explorerTxUrl(deposit.txHash, passphrase),
  };
}

// ---------------------------------------------------------------------------
// Funding summary (pure)
// ---------------------------------------------------------------------------

export interface FundingInputs {
  eventId: string;
  poolSize: number;
  amountAtomic: bigint;
  fundedAtomic: bigint;
  paidAtomic: bigint;
  refundedAtomic: bigint;
  /** QrEvent.spentAtomic: every claim or redemption that queued a payout. */
  committedAtomic: bigint;
  /** Amounts held by live (ISSUED, unexpired) Save My Spot passes. */
  passHeldAtomic: bigint;
  depositMemo: string | null;
  deposits: Array<{ txHash: string; source: string; amountAtomic: bigint; ledger: number; createdAt: Date }>;
}

export interface FundingContext {
  distributionAddress: string | null;
  networkPassphrase: string;
  float: AccountFloat | null;
}

/** What an event may still spend: its verified deposits minus what went back to the host. */
const spendableOf = (funded: bigint, refunded: bigint) => funded - refunded;

/**
 * Splits an event's verified deposits into paid, reserved, available, excess and
 * refunded. While the spend gate holds (committed + passHeld <= min(spendable,
 * required)) the identity funded = paid + reserved + available + excess +
 * refunded is exact.
 */
export function summarizeFunding(input: FundingInputs, ctx: FundingContext): Funding {
  const required = BigInt(input.poolSize) * input.amountAtomic;
  const funded = input.fundedAtomic;
  const spendable = spendableOf(funded, input.refundedAtomic);
  const cap = minBig(spendable, required);
  const reserved = input.committedAtomic - input.paidAtomic + input.passHeldAtomic;
  const available = maxBig(0n, cap - input.committedAtomic - input.passHeldAtomic);
  // What is still due is measured against what the event may spend: a refund before sending makes it due again.
  const shortfall = maxBig(0n, required - spendable);

  return {
    eventId: input.eventId,
    assetCode: 'XLM',
    requiredAtomic: required.toString(),
    fundedAtomic: funded.toString(),
    paidAtomic: input.paidAtomic.toString(),
    reservedAtomic: reserved.toString(),
    availableAtomic: available.toString(),
    excessAtomic: maxBig(0n, spendable - required).toString(),
    refundedAtomic: input.refundedAtomic.toString(),
    shortfallAtomic: shortfall.toString(),
    isFullyFunded: required > 0n && shortfall === 0n,
    deposit:
      ctx.distributionAddress && input.depositMemo
        ? {
            destination: ctx.distributionAddress,
            memo: input.depositMemo,
            memoType: 'text',
            amountDueAtomic: shortfall.toString(),
            networkPassphrase: ctx.networkPassphrase,
          }
        : null,
    deposits: input.deposits.map((d) => serializeDeposit(d, ctx.networkPassphrase)),
    float: ctx.float,
  };
}

// ---------------------------------------------------------------------------
// Account-level float (best effort)
// ---------------------------------------------------------------------------

export interface HorizonAccountRecord {
  sequence: string;
  subentry_count: number;
  num_sponsoring?: number;
  num_sponsored?: number;
  balances: Array<{ asset_type: string; balance: string }>;
}

/**
 * The operator's own money in the shared account: balance minus what is owed to
 * events (funded - paid, summed) minus the base reserve. A missing account holds
 * nothing and reserves nothing.
 */
export function computeFloat(account: HorizonAccountRecord | null, liabilities: bigint): AccountFloat {
  const native = account?.balances.find((b) => b.asset_type === 'native');
  const balance = native ? parseStroops(native.balance) : 0n;
  const entries = account
    ? 2n + BigInt(account.subentry_count) + BigInt(account.num_sponsoring ?? 0) - BigInt(account.num_sponsored ?? 0)
    : 0n;
  const reserve = entries * BASE_RESERVE_STROOPS;
  return {
    balanceAtomic: balance.toString(),
    reserveAtomic: reserve.toString(),
    liabilitiesAtomic: liabilities.toString(),
    feeFloatAtomic: (balance - liabilities - reserve).toString(),
  };
}

/**
 * What the account still owes to events and hosts: deposits not yet paid out or
 * refunded, plus refunds that are queued but have not left the account yet.
 */
async function liabilitiesStroops(db: Db): Promise<bigint> {
  const [sums, pendingRefunds] = await Promise.all([
    db.qrEvent.aggregate({ _sum: { fundedAtomic: true, paidAtomic: true, refundedAtomic: true } }),
    db.outbox.findMany({
      where: { type: 'QR_PAYOUT', confirmedAt: null, payload: { path: ['sponsorType'], equals: 'REFUND' } },
      select: { payload: true },
    }),
  ]);
  const owedToEvents =
    BigInt(sums._sum.fundedAtomic ?? 0n) - BigInt(sums._sum.paidAtomic ?? 0n) - BigInt(sums._sum.refundedAtomic ?? 0n);
  const queuedRefunds = pendingRefunds.reduce(
    (sum, job) => sum + BigInt((job.payload as { amountAtomic?: string } | null)?.amountAtomic ?? 0),
    0n
  );
  return owedToEvents + queuedRefunds;
}

async function fetchFloat(db: Db, address: string): Promise<AccountFloat | null> {
  try {
    const [account, liabilities] = await Promise.all([
      horizonGet<HorizonAccountRecord>(`/accounts/${address}`),
      liabilitiesStroops(db),
    ]);
    return computeFloat(account, liabilities);
  } catch (error) {
    if (error instanceof HorizonUnavailableError) return null;
    throw error;
  }
}

// Per process: the last float read, and the read in progress if any.
let floatCache: { address: string; value: AccountFloat | null; readAt: number } | null = null;
let floatRead: Promise<AccountFloat | null> | null = null;

/** Forgets the cached float after this process moved money in or out of the account. */
export function invalidateFloat(): void {
  floatCache = null;
}

/**
 * The float, at most FLOAT_CACHE_MS old. A refresh that takes longer than
 * FLOAT_WAIT_MS keeps running in the background while the caller gets the last
 * known value (or null), so a slow Horizon never slows a Studio page by more.
 */
async function loadFloat(db: Db, address: string): Promise<AccountFloat | null> {
  const known = floatCache?.address === address ? floatCache : null;
  if (known && Date.now() - known.readAt < FLOAT_CACHE_MS) return known.value;
  floatRead ??= fetchFloat(db, address)
    .then((value) => {
      floatCache = { address, value, readAt: Date.now() };
      return value;
    })
    .finally(() => {
      floatRead = null;
    });
  const giveUp = new AbortController();
  const late = delay(FLOAT_WAIT_MS, undefined, { signal: giveUp.signal, ref: false }).catch(() => undefined);
  const fresh = await Promise.race([floatRead, late]);
  giveUp.abort();
  return fresh === undefined ? known?.value ?? null : fresh;
}

// ---------------------------------------------------------------------------
// Database-backed reads and the spend gate
// ---------------------------------------------------------------------------

/** Sum held by live Save My Spot passes, optionally ignoring the pass being redeemed. */
async function passHeldStroops(db: Db, projectId: string, at: Date, releasingPassId?: string): Promise<bigint> {
  const held = await db.claimPass.aggregate({
    where: {
      projectId,
      status: 'ISSUED',
      expiresAt: { gte: at },
      ...(releasingPassId ? { id: { not: releasingPassId } } : {}),
    },
    _sum: { reservedAmount: true },
  });
  return decimalToStroops(held?._sum?.reservedAmount);
}

// An understated funding target cannot turn an obligation into money available for return.
function refundableBalance(event: Pick<QrEvent, 'fundedAtomic' | 'refundedAtomic' | 'spentAtomic'>, passHeld: bigint) {
  return maxBig(0n, spendableOf(BigInt(event.fundedAtomic), BigInt(event.refundedAtomic)) - BigInt(event.spentAtomic) - passHeld);
}

/** Builds the Funding view for one event, assigning its deposit memo on first read. */
export async function loadFunding(db: Db, eventId: string): Promise<Funding> {
  await ensureDepositMemo(db, eventId);
  const event = await db.qrEvent.findUnique({
    where: { id: eventId },
    include: { deposits: { orderBy: { createdAt: 'asc' } } },
  });
  if (!event) throw new Error('event_not_found');
  const address = distributionAddress();
  const [passHeld, float] = await Promise.all([
    passHeldStroops(db, event.projectId, now()),
    address ? loadFloat(db, address) : Promise.resolve(null),
  ]);
  const funding = summarizeFunding(
    {
      eventId: event.id,
      poolSize: event.poolSize,
      amountAtomic: BigInt(event.amountAtomic),
      fundedAtomic: BigInt(event.fundedAtomic),
      paidAtomic: BigInt(event.paidAtomic),
      refundedAtomic: BigInt(event.refundedAtomic),
      committedAtomic: BigInt(event.spentAtomic),
      passHeldAtomic: passHeld,
      depositMemo: event.depositMemo,
      deposits: event.deposits,
    },
    { distributionAddress: address, networkPassphrase: networkPassphrase(), float }
  );
  // Keep the raw split for the ledger check, which must flag a broken accounting identity.
  funding.excessAtomic = minBig(BigInt(funding.excessAtomic), refundableBalance(event, passHeld)).toString();
  return funding;
}

/** The event row as read under its lock: every column the spend gate needs. */
export interface LockedEvent {
  id: string;
  projectId: string;
  poolSize: number;
  amountAtomic: bigint;
  fundedAtomic: bigint;
  refundedAtomic: bigint;
  spentAtomic: bigint;
}

type BookingEvent = LockedEvent & Pick<QrEvent,
  'startAt' | 'endAt' | 'graceMinutes' | 'eventType' | 'redeemed' | 'redemptionEndsAt' | 'redemptionMode' | 'timeZone'
>;

/**
 * Spend gate, part 1: locks the event row (SELECT ... FOR UPDATE) so claims,
 * pass issues and redemptions on one event run one at a time. Call it before any
 * other write in the transaction, so every path locks the event before a ticket
 * or pass and two paths can never deadlock.
 */
export async function lockEventForSpend(tx: Db, eventId: string): Promise<BookingEvent> {
  const rows: BookingEvent[] = await tx.$queryRaw`
    SELECT "id", "projectId", "poolSize", "amountAtomic", "fundedAtomic", "refundedAtomic", "spentAtomic",
      "startAt", "endAt", "graceMinutes", "eventType", "redeemed", "redemptionEndsAt", "redemptionMode", "timeZone"
    FROM "QrEvent" WHERE "id" = ${eventId} FOR UPDATE`;
  if (!rows[0]) throw new Error('event_not_found');
  return rows[0];
}

export interface HoldOptions {
  /** Business time, used to ignore passes that have already expired. */
  at: Date;
  /** The pass being redeemed: its hold turns into the new commitment, so it is not counted twice. */
  releasingPassId?: string;
}

/** The most a locked event may commit: min(spendable, poolSize x amount). */
function spendCap(event: LockedEvent): bigint {
  const spendable = spendableOf(BigInt(event.fundedAtomic), BigInt(event.refundedAtomic));
  return minBig(spendable, BigInt(event.poolSize) * BigInt(event.amountAtomic));
}

/**
 * Spend gate, part 2: throws budget_exhausted when committing addAtomic more
 * would exceed min(spendable, poolSize x amount), counting what is already
 * committed and what live passes hold. Callers take the ticket or pass between
 * the two parts, so a lost race reports the precise reason (the ticket is gone)
 * rather than a budget error.
 */
export async function holdCapacity(tx: Db, event: LockedEvent, addAtomic: bigint, options: HoldOptions): Promise<void> {
  const passHeld = await passHeldStroops(tx, event.projectId, options.at, options.releasingPassId);
  if (BigInt(event.spentAtomic) + passHeld + addAtomic > spendCap(event)) throw new Error('budget_exhausted');
}

/**
 * Whether one more gift of the event would pass holdCapacity now, for a page that only reads: nothing is locked or
 * kept, so another guest may take it first and only the claim decides.
 */
export async function giftIsFree(db: Db, event: LockedEvent & { projectId: string }, at: Date): Promise<boolean> {
  const passHeld = await passHeldStroops(db, event.projectId, at);
  return BigInt(event.spentAtomic) + passHeld + BigInt(event.amountAtomic) <= spendCap(event);
}

export class RefundAmountChanged extends Error {
  constructor(readonly currentRefundAtomic: string) {
    super('refund_amount_changed');
  }
}

/**
 * Takes an event's unspent funds (available + excess) out of its budget for a
 * refund, under the event lock, and returns the amount (0 when there is none).
 * Counting it as refunded in the same transaction means the money can be
 * neither spent nor refunded twice, whatever runs concurrently.
 */
export async function reserveRefund(tx: Db, eventId: string, at: Date, expectedRefundAtomic?: string): Promise<bigint> {
  const event = await lockEventForSpend(tx, eventId);
  // Checked requests include holds released while waiting. Legacy callers keep their original cutoff.
  const passHeld = await passHeldStroops(tx, event.projectId, expectedRefundAtomic === undefined ? at : now());
  const amount = refundableBalance(event, passHeld);
  if (expectedRefundAtomic !== undefined && expectedRefundAtomic !== amount.toString()) {
    throw new RefundAmountChanged(amount.toString());
  }
  if (amount > 0n) {
    await tx.qrEvent.update({ where: { id: eventId }, data: { refundedAtomic: { increment: amount } } });
  }
  return amount;
}

/**
 * The least XLM a payout can open a brand-new wallet with (MIN_XLM_ACTIVATION,
 * 3 XLM unless configured): a smaller gift to a wallet that does not exist yet
 * is refused at claim time, so forms and the claim page show this amount.
 */
export function newWalletMinAtomic(): bigint {
  return parseStroops(String(Number(process.env.MIN_XLM_ACTIVATION || '3')));
}

/**
 * The smallest gift any Studio route accepts: the network's minimum balance for
 * a new account (2 x 0.5 XLM base reserve). A smaller payment to a new wallet
 * would be a createAccount the network always refuses.
 */
export const MIN_GIFT_ATOMIC = 10_000_000n;

/** Which network payouts land on: the public Testnet, or the local simulator (a loopback Horizon). */
export function payoutNetwork(horizonUrl = process.env.HORIZON_URL ?? ''): 'testnet' | 'simulated' {
  return isLoopbackUrl(horizonUrl) ? 'simulated' : 'testnet';
}

// ---------------------------------------------------------------------------
// Deposit scan: payments that reached the ledger but were never posted
// ---------------------------------------------------------------------------

/** The scan reads one page of the distribution account's history, newest first, and never more. */
export const DEPOSIT_SCAN_PAGE = 200;
// A ledger's close time and this server's clock can disagree a little.
const SCAN_CLOCK_MARGIN_MS = 10 * 60_000;

interface ScannedRecord extends HorizonTransactionRecord {
  created_at: string;
  memo_type?: string;
  memo_bytes?: string;
  memo?: string;
}

export interface DepositScan {
  /** Deposits recorded by this scan (each one is recorded once, ever). */
  recorded: number;
  /** Successful payments in the window carrying the event's memo, recorded before or not. */
  found: number;
  /** Of those, the ones the deposit rules refuse (for example sent from another wallet). */
  refused: number;
  /** False when the page ended before reaching back to the project's creation, so older history went unread. */
  complete: boolean;
}

/** Horizon can scrub text for display. Only the envelope and optional raw bytes preserve the signed text. */
function memoOfRecord(record: ScannedRecord, passphrase: string): string | null {
  try {
    const envelope = TransactionBuilder.fromXDR(record.envelope_xdr, passphrase);
    const tx = envelope instanceof FeeBumpTransaction ? envelope.innerTransaction : envelope;
    // An unrelated envelope could hide a deposit before verifyDeposit sees it.
    if (record.hash !== envelope.hash().toString('hex') && record.hash !== tx.hash().toString('hex')) {
      throw new HorizonUnavailableError();
    }
    const { type, value } = tx.memo;
    const summary = Buffer.isBuffer(value) ? value.toString('base64') : value ?? undefined;
    if ((record.memo_type !== undefined && record.memo_type !== type) ||
        (type !== 'text' && (record.memo_type !== undefined || record.memo !== undefined) && record.memo !== summary) ||
        (record.memo_bytes !== undefined &&
          (type !== 'text' || value === null || record.memo_bytes !== Buffer.from(value).toString('base64')))) {
      throw new HorizonUnavailableError();
    }
    return memoText(tx);
  } catch {
    throw new HorizonUnavailableError();
  }
}

/**
 * Finds an event's deposits in the distribution account's recent history and
 * records each valid one that was never posted, through the same verification
 * and recording as POST /projects/:id/deposits. One bounded request, newest
 * first, read back to `since`; no lookup per transaction. Horizon trouble (a
 * 429 included) throws HorizonUnavailableError before anything is recorded.
 */
export async function scanDeposits(
  db: PrismaClient,
  input: { eventId: string; memo: string; ownerWallet: string | null; since: Date; distributionAddress: string }
): Promise<DepositScan> {
  const passphrase = networkPassphrase();
  const listing = await horizonGet<{ _embedded?: { records?: ScannedRecord[] } }>(
    `/accounts/${input.distributionAddress}/transactions?order=desc&limit=${DEPOSIT_SCAN_PAGE}&include_failed=true`
  );
  const records = listing?._embedded?.records;
  if (!Array.isArray(records) || records.some((record, i) =>
    typeof record?.successful !== 'boolean' || typeof record.created_at !== 'string' || !Number.isFinite(Date.parse(record.created_at)) ||
    (i > 0 && Date.parse(record.created_at) > Date.parse(records[i - 1].created_at))
  )) throw new HorizonUnavailableError();
  const since = input.since.getTime() - SCAN_CLOCK_MARGIN_MS;
  const inWindow = records.filter((record) => Date.parse(record.created_at) >= since);
  const complete = records.length < DEPOSIT_SCAN_PAGE || inWindow.length < records.length;
  const carrying = inWindow.filter((record) => record.successful === true && memoOfRecord(record, passphrase) === input.memo);
  const ctx: DepositContext = {
    networkPassphrase: passphrase,
    distributionAddress: input.distributionAddress,
    ownerWallet: input.ownerWallet,
    memo: input.memo,
  };
  let recorded = 0;
  let refused = 0;
  for (const record of carrying) {
    const verdict = verifyDeposit(record, ctx);
    if (!verdict.ok) {
      refused++;
      continue;
    }
    try {
      if (!(await recordDeposit(db, input.eventId, verdict.deposit)).alreadyRecorded) recorded++;
    } catch (error) {
      const lostRace =
        (error instanceof Error && error.message === 'deposit_already_used') ||
        (error as { code?: unknown } | null)?.code === 'P2002';
      if (!lostRace) throw error;
      // A concurrent post recorded it for this event (fine), or it already funds another event (refused).
      const winner = await db.eventDeposit.findUnique({ where: { txHash: verdict.deposit.txHash } });
      if (winner?.eventId !== input.eventId) refused++;
    }
  }
  return { recorded, found: carrying.length, refused, complete };
}
