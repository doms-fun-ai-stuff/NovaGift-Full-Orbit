/**
 * Deposit reconciliation: the owner's own payment history, read for one project.
 *
 * Before a project's deposit is released to sign, the server has to know that no
 * earlier payment for it is already on the ledger: a payment made from another
 * window or device, or one whose hash was never posted. This module reads the
 * owner's account history on Horizon forward to the present, passes every
 * transaction to the same check as POST /projects/:id/deposits (verifyDeposit)
 * and records each valid deposit once (recordDeposit). How far it has read is
 * kept per project in EventDepositCursor, so a later look reads only what is new,
 * and a first look too long for one request is finished by the next ones.
 *
 * It answers "complete" only when the history was read up to the present on a
 * server whose history reaches back far enough. Anything else releases nothing:
 *   incomplete   the page budget ended first; the next request continues
 *   unreachable  the server's history does not reach back to where reading must start
 * and a timeout, a 5xx or a malformed answer throws HorizonUnavailableError.
 *
 * Every Horizon read of the deposit reservation goes through one HorizonReader,
 * so tests can substitute it and hold an answer back. No function here opens a
 * database transaction around a read (recordDeposit locks the event row only
 * while it writes).
 */
import type { PrismaClient } from '@prisma/client';
import { FeeBumpTransaction, MuxedAccount, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import type { HistoryEntry } from './payout-reconcile.js';
import {
  HorizonUnavailableError,
  horizonGet,
  horizonGetWithLedger,
  recordDeposit,
  requireOneOutcome,
  verifyDeposit,
  type DepositContext,
  type HorizonTransactionRecord,
} from './funding.js';

/** Records per history page: the most Horizon returns. */
export const HISTORY_PAGE_LIMIT = 200;
/** History pages one request may read before it answers history_incomplete. */
export const HISTORY_PAGE_BUDGET = 10;
// The first look reads back to the project's creation; a ledger's close time and this server's clock can disagree a little.
const FIRST_LOOK_MARGIN_MS = 10 * 60_000;
const HISTORY_TIMEOUT_MS = 8_000;

// ---------------------------------------------------------------------------
// The reader: every Horizon resource the reservation asks for
// ---------------------------------------------------------------------------

export interface HistoryQuery {
  order: 'asc' | 'desc';
  /** The paging_token of a record: the page continues after it (asc) or before it (desc). */
  cursor?: string;
  limit: number;
  /** Also list transactions that failed (include_failed=true): they use up sequence numbers too. */
  includeFailed?: boolean;
}

/**
 * The Horizon resources the reservation reads, as parsed JSON. A method throws
 * HorizonUnavailableError when Horizon gave no clean answer; the shapes are
 * checked by the callers, so a substituted reader can return anything.
 */
export interface HorizonReader {
  /** GET /transactions/{hash}; null when Horizon answers 404. */
  transaction(hash: string): Promise<unknown | null>;
  /** GET /ledgers?order=desc&limit=1: the newest ledger the server's history holds. */
  newestLedger(): Promise<unknown>;
  /** GET /ledgers?order=asc&limit=1: the oldest ledger the server's history holds. */
  oldestLedger(): Promise<unknown>;
  /** GET /: the root answer, with history_latest_ledger and history_elder_ledger. */
  root(): Promise<unknown>;
  /** GET /accounts/{id}; null when Horizon answers 404. */
  account(address: string): Promise<unknown | null>;
  /**
   * GET /accounts/{id} together with the ledger that answer reflects (Horizon's Latest-Ledger header);
   * null when Horizon answers 404. An answer that does not name its ledger is no answer at all.
   */
  accountWithLedger(address: string): Promise<{ body: unknown; latestLedger: number } | null>;
  /** GET /ledgers/{sequence}: one ledger, for its close time. A ledger the server does not hold is no answer. */
  ledger(sequence: number): Promise<unknown>;
  /**
   * GET /accounts/{id}/transactions (successful only). 'not_found' when Horizon
   * answers 404, 'gone' when it answers 410 (the data requested is before its
   * recorded history).
   */
  accountTransactions(address: string, query: HistoryQuery): Promise<unknown | 'not_found' | 'gone'>;
  /** GET /fee_stats, for last_ledger_base_fee. */
  feeStats(): Promise<unknown>;
  /**
   * GET /transactions/{hash}/operations; null when Horizon answers 404. Only the settling of a successful
   * USDC conversion asks for it (what was actually spent is in the operation, not in the result). A
   * reader without it cannot settle one, and then nothing is settled.
   */
  transactionOperations?(hash: string): Promise<unknown | null>;
}

/** A resource that always exists: no answer for it is no answer at all. */
async function always(path: string): Promise<unknown> {
  const body = await horizonGet<unknown>(path);
  if (body === null) throw new HorizonUnavailableError();
  return body;
}

/**
 * One history page. funding.ts's horizonGet cannot tell a 410 from a failure, and
 * here the difference matters: 410 means the server no longer holds that part of
 * history, which waiting will not change.
 */
async function historyPage(path: string): Promise<unknown | 'not_found' | 'gone'> {
  const base = (process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org').replace(/\/+$/, '');
  let response: Response;
  try {
    response = await fetch(base + path, {
      headers: { Accept: 'application/json' },
      // A redirect is never followed: a page of history comes from the address that was asked, or not at all.
      redirect: 'error',
      signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS),
    });
  } catch {
    throw new HorizonUnavailableError();
  }
  if (response.status === 404) return 'not_found';
  if (response.status === 410) return 'gone';
  if (!response.ok) throw new HorizonUnavailableError();
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new HorizonUnavailableError();
  }
  if (body === null) throw new HorizonUnavailableError();
  return body;
}

/** The reader over the server's own Horizon (HORIZON_URL), through the helpers of funding.ts. */
export const horizonReader: HorizonReader = {
  transaction: (hash) => horizonGet<unknown>('/transactions/' + encodeURIComponent(hash)),
  newestLedger: () => always('/ledgers?order=desc&limit=1'),
  oldestLedger: () => always('/ledgers?order=asc&limit=1'),
  root: () => always('/'),
  account: (address) => horizonGet<unknown>('/accounts/' + encodeURIComponent(address)),
  accountWithLedger: (address) => horizonGetWithLedger<unknown>('/accounts/' + encodeURIComponent(address)),
  ledger: (sequence) => always('/ledgers/' + sequence),
  accountTransactions: (address, query) =>
    historyPage(
      '/accounts/' + encodeURIComponent(address) + '/transactions?order=' + query.order + '&limit=' + query.limit +
        (query.cursor === undefined ? '' : '&cursor=' + encodeURIComponent(query.cursor)) +
        (query.includeFailed ? '&include_failed=true' : '')
    ),
  feeStats: () => always('/fee_stats'),
  transactionOperations: (hash) => horizonGet<unknown>('/transactions/' + encodeURIComponent(hash) + '/operations'),
};

// ---------------------------------------------------------------------------
// Checked answers: a malformed one proves nothing
// ---------------------------------------------------------------------------

const PAGING_TOKEN = /^(0|[1-9]\d{0,18})$/;
const HASH = /^[a-f0-9]{64}$/;
const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HorizonUnavailableError();
  return value as Record<string, unknown>;
}

function positiveInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new HorizonUnavailableError();
  return value;
}

function timestamp(value: unknown): number {
  if (typeof value !== 'string' || !TIMESTAMP.test(value) || !Number.isFinite(Date.parse(value))) throw new HorizonUnavailableError();
  return Date.parse(value);
}

function pagingToken(value: unknown): string {
  if (typeof value !== 'string' || !PAGING_TOKEN.test(value)) throw new HorizonUnavailableError();
  return value;
}

/** The records of a Horizon collection. */
function recordsOf(listing: unknown): unknown[] {
  const embedded = fields(listing)._embedded;
  const records = fields(embedded).records;
  if (!Array.isArray(records)) throw new HorizonUnavailableError();
  return records;
}

export interface LedgerPoint {
  sequence: number;
  closedAtMs: number;
  /** The ledger record's own paging_token: a position every transaction of that ledger comes after or at. */
  pagingToken: string;
}

/** The single ledger of a GET /ledgers?...&limit=1 answer. */
export function ledgerPoint(listing: unknown): LedgerPoint {
  const records = recordsOf(listing);
  if (records.length !== 1) throw new HorizonUnavailableError();
  const ledger = fields(records[0]);
  return {
    sequence: positiveInteger(ledger.sequence),
    closedAtMs: timestamp(ledger.closed_at),
    pagingToken: pagingToken(ledger.paging_token),
  };
}

/** The ledger a paging token lies in: Horizon's tokens carry the ledger sequence in their upper 32 bits. */
const ledgerOfToken = (token: string): bigint => BigInt(token) >> 32n;

export interface LedgerTransaction {
  /** What verifyDeposit reads. */
  record: HorizonTransactionRecord;
  /** The hash of the transaction itself: the inner one when a fee bump wraps it. */
  innerHash: string;
  /** The account whose sequence number the transaction itself used, and that number (of the inner one when a fee bump wraps it). */
  source: string;
  sequence: bigint;
  feeCharged: bigint | null;
  resultXdr: string | null;
}

/**
 * A transaction record whose envelope really is that transaction under our
 * network: an unrelated envelope could otherwise hide a deposit from the check,
 * or pass off another transaction as a reserved one.
 */
export function ledgerTransaction(value: unknown, networkPassphrase: string): LedgerTransaction {
  const row = fields(value);
  if (typeof row.hash !== 'string' || !HASH.test(row.hash) || typeof row.successful !== 'boolean' || typeof row.envelope_xdr !== 'string') {
    throw new HorizonUnavailableError();
  }
  const ledger = positiveInteger(row.ledger);
  let outerHash: string;
  let innerHash: string;
  let source: string;
  let sequence: bigint;
  try {
    const envelope = TransactionBuilder.fromXDR(row.envelope_xdr, networkPassphrase);
    const inner = envelope instanceof FeeBumpTransaction ? envelope.innerTransaction : envelope;
    outerHash = envelope.hash().toString('hex');
    innerHash = inner.hash().toString('hex');
    source = inner.source.startsWith('M') ? MuxedAccount.fromAddress(inner.source, inner.sequence).baseAccount().accountId() : inner.source;
    sequence = BigInt(inner.sequence);
  } catch {
    throw new HorizonUnavailableError();
  }
  if (row.hash !== outerHash && row.hash !== innerHash) throw new HorizonUnavailableError();
  const fee = row.fee_charged;
  if (fee !== undefined && !(typeof fee === 'string' ? /^\d{1,19}$/.test(fee) : typeof fee === 'number' && Number.isSafeInteger(fee) && fee >= 0)) {
    throw new HorizonUnavailableError();
  }
  if (row.result_xdr !== undefined && typeof row.result_xdr !== 'string') throw new HorizonUnavailableError();
  requireOneOutcome({ successful: row.successful, result_xdr: row.result_xdr });
  return {
    record: { hash: row.hash, successful: row.successful, ledger, envelope_xdr: row.envelope_xdr },
    innerHash,
    source,
    sequence,
    feeCharged: fee === undefined ? null : BigInt(fee as string | number),
    resultXdr: (row.result_xdr as string | undefined) ?? null,
  };
}

interface HistoryRecord extends LedgerTransaction {
  token: string;
  createdAtMs: number;
}

/** One page of an account's history, in the order asked for and continuing from the cursor. */
function historyRecords(listing: unknown, query: HistoryQuery, networkPassphrase: string): HistoryRecord[] {
  const rows = recordsOf(listing);
  if (rows.length > query.limit) throw new HorizonUnavailableError();
  const records = rows.map((row) => ({
    ...ledgerTransaction(row, networkPassphrase),
    token: pagingToken(fields(row).paging_token),
    createdAtMs: timestamp(fields(row).created_at),
  }));
  let previous = query.cursor === undefined ? null : BigInt(query.cursor);
  for (const record of records) {
    const token = BigInt(record.token);
    if (previous !== null && (query.order === 'asc' ? token <= previous : token >= previous)) throw new HorizonUnavailableError();
    previous = token;
  }
  return records;
}

// ---------------------------------------------------------------------------
// The slot: what holds one sequence number of the owner's account
// ---------------------------------------------------------------------------

const SLOT_HISTORY_PAGES = 5;

/** The close time (unix seconds) of the ledger with this sequence, from a GET /ledgers/{sequence} answer. */
export function ledgerCloseSeconds(answer: unknown, sequence: number): number {
  const ledger = fields(answer);
  if (ledger.sequence !== sequence) throw new HorizonUnavailableError();
  return Math.floor(timestamp(ledger.closed_at) / 1000);
}

/**
 * Whether an account answer agrees with the ledger it names. An account cannot have changed in a later
 * ledger than the one its answer reflects: an answer that says so is not one ledger's state, and proves
 * nothing. (An answer without last_modified_ledger says nothing against itself.)
 */
export function agreesWithItsLedger(view: { body: unknown; latestLedger: number }): boolean {
  const modified = fields(view.body).last_modified_ledger;
  return modified === undefined || (typeof modified === 'number' && modified <= view.latestLedger);
}

/** An account's sequence number, as Horizon writes it. */
export function accountSequence(answer: unknown, address: string): bigint {
  const account = fields(answer);
  const sequence = account.sequence;
  if (account.account_id !== address || (account.id !== undefined && account.id !== address) ||
      typeof sequence !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(sequence) || BigInt(sequence) > 9223372036854775807n) {
    throw new HorizonUnavailableError();
  }
  return BigInt(sequence);
}

/**
 * One record of an account's history, taken on no trust: its hashes are consistent with each other
 * and its envelope decodes to that very transaction, from that source, with that sequence number.
 * This mirrors checkedRecord in payout-reconcile.ts (which is not exported), for the same reason: a
 * partial or contradictory record must not become proof that a sequence number is taken.
 */
function slotRecord(value: unknown, networkPassphrase: string) {
  const row = fields(value);
  const hashOf = (holder: unknown) => (holder === undefined ? undefined : fields(holder).hash);
  const source = row.source_account;
  const sequence = row.source_account_sequence;
  if (typeof row.hash !== 'string' || !HASH.test(row.hash) || (row.id !== undefined && row.id !== row.hash) ||
      typeof source !== 'string' || !StrKey.isValidEd25519PublicKey(source) || typeof row.successful !== 'boolean' ||
      typeof sequence !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(sequence) || typeof row.envelope_xdr !== 'string') {
    throw new HorizonUnavailableError();
  }
  // A fee bump is listed with the hash of the transaction inside it; that inner transaction is what holds the slot.
  const innerHash = hashOf(row.inner_transaction);
  const outerHash = row.fee_bump_transaction === undefined ? row.hash : hashOf(row.fee_bump_transaction);
  if (row.inner_transaction !== undefined && (typeof innerHash !== 'string' || !HASH.test(innerHash) || innerHash === outerHash)) {
    throw new HorizonUnavailableError();
  }
  if (row.fee_bump_transaction !== undefined &&
      (typeof innerHash !== 'string' || typeof outerHash !== 'string' || !HASH.test(outerHash) || (row.hash !== outerHash && row.hash !== innerHash))) {
    throw new HorizonUnavailableError();
  }
  try {
    const envelope = TransactionBuilder.fromXDR(row.envelope_xdr, networkPassphrase);
    const inner = envelope instanceof FeeBumpTransaction ? envelope.innerTransaction : undefined;
    const tx = inner ?? (envelope as Exclude<typeof envelope, FeeBumpTransaction>);
    const muxed = tx.source.startsWith('M') ? MuxedAccount.fromAddress(tx.source, tx.sequence) : undefined;
    if (envelope.hash().toString('hex') !== outerHash || inner?.hash().toString('hex') !== innerHash ||
        (muxed?.baseAccount().accountId() ?? tx.source) !== source || tx.sequence !== sequence) {
      throw new HorizonUnavailableError();
    }
  } catch {
    throw new HorizonUnavailableError();
  }
  return {
    raw: value,
    hash: row.hash,
    innerHash: (innerHash as string | undefined) ?? null,
    /** The hash of the transaction itself: the inner one of a fee bump. */
    identity: (innerHash as string | undefined) ?? row.hash,
    source,
    sequence: BigInt(sequence),
    successful: row.successful,
    token: pagingToken(row.paging_token),
  };
}

export interface SlotHistory {
  /** The account's own transactions, newest first, down to the slot (as decideReconcile of payout-reconcile.ts reads them). */
  entries: HistoryEntry[];
  /** The record of a different transaction that holds exactly the slot, checked as every record here is. */
  holder: unknown | null;
  /** The record of the transaction asked about, when the history lists it although its hash was "not found". */
  own: unknown | null;
  /**
   * Set when the pages of this walk ran out before it reached the slot: the paging token the next walk
   * goes on below. Null when the walk came to its end; the next one, if any, starts at the top.
   */
  next: string | null;
}

/**
 * Walks an account's own transactions, failed ones included, newest first, until it reaches the
 * transaction asked about, the holder of its sequence number, or an older one. This mirrors
 * readSlotHistory in payout-reconcile.ts (not exported, and bound to its own Horizon access). A
 * listing that ends early, is gone or is not there proves nothing: the entries then simply hold no
 * holder.
 *
 * One walk reads at most SLOT_HISTORY_PAGES pages. from is where an earlier walk to the same slot had
 * to stop (its next): sequence numbers only fall on the way down, and everything it read lay above the
 * slot, so what holds the slot lies below that place.
 */
export async function slotHistory(
  reader: HorizonReader,
  slot: { account: string; txHash: string; txSequence: bigint; networkPassphrase: string; from: string | null }
): Promise<SlotHistory> {
  const history: SlotHistory = { entries: [], holder: null, own: null, next: null };
  let cursor = slot.from ?? undefined;
  for (let page = 0; page < SLOT_HISTORY_PAGES; page++) {
    const query: HistoryQuery = { order: 'desc', limit: HISTORY_PAGE_LIMIT, includeFailed: true, ...(cursor === undefined ? {} : { cursor }) };
    const listing = await reader.accountTransactions(slot.account, query);
    if (listing === 'gone' || listing === 'not_found') return history;
    const rows = recordsOf(listing);
    if (rows.length > query.limit) throw new HorizonUnavailableError();
    // The whole page is checked before anything in it counts, so that an early exit cannot hide the slot behind a gap.
    const own: Array<ReturnType<typeof slotRecord>> = [];
    const seen = new Set<string>();
    let previous: bigint | undefined;
    for (const row of rows) {
      const fieldsOfRow = fields(row);
      const claims = [fieldsOfRow.hash, fieldsOfRow.id, (fieldsOfRow.inner_transaction as { hash?: unknown } | undefined)?.hash,
        (fieldsOfRow.fee_bump_transaction as { hash?: unknown } | undefined)?.hash].includes(slot.txHash);
      // A payment from someone else cannot hold this account's sequence number. Every claim to the hash is still checked.
      if (!claims && fieldsOfRow.source_account !== slot.account && typeof fieldsOfRow.source_account === 'string' &&
          StrKey.isValidEd25519PublicKey(fieldsOfRow.source_account)) continue;
      const record = slotRecord(row, slot.networkPassphrase);
      if (seen.has(record.identity) ||
          (claims && (record.identity !== slot.txHash || record.source !== slot.account || record.sequence !== slot.txSequence))) {
        throw new HorizonUnavailableError();
      }
      seen.add(record.identity);
      if (previous !== undefined && record.sequence >= previous) throw new HorizonUnavailableError();
      previous = record.sequence;
      own.push(record);
    }
    for (const record of own) {
      if (record.source !== slot.account) continue;
      if (record.identity === slot.txHash) history.own = record.raw;
      else if (record.sequence === slot.txSequence) history.holder = record.raw;
      history.entries.push({
        hash: record.hash,
        innerHash: record.innerHash,
        envelopeVerified: true, // slotRecord decoded and matched every envelope above
        sequence: record.sequence,
        successful: record.successful,
      });
      if (record.sequence <= slot.txSequence) return history;
    }
    if (rows.length < HISTORY_PAGE_LIMIT) return history; // pruned history looks exactly like this: it proves nothing
    cursor = pagingToken(fields(rows[rows.length - 1]).paging_token);
  }
  return { ...history, next: cursor ?? null };
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

export interface HistoryOutcome {
  /** complete: read to the present. incomplete: the page budget ended first. unreachable: the server's history does not reach back far enough. */
  state: 'complete' | 'incomplete' | 'unreachable';
  /** Deposits recorded by this look (each one is recorded once, ever). */
  recorded: number;
}

export interface ReconcileInput {
  eventId: string;
  ownerWallet: string;
  projectCreatedAt: Date;
  /** The project's deposit rule: its distribution address, owner and memo. */
  context: DepositContext;
  /** True when this same request has already been answered that the owner's account exists. */
  accountSeen?: boolean;
  /** The history pages this request may still read, when it can look more than once (default: HISTORY_PAGE_BUDGET, all for this look). */
  pages?: PagesLeft;
  /** Where the owner's own transactions this look reads are noted, for a caller that builds on the owner's sequence number. */
  used?: SequencesUsed;
}

/** What one request has seen used on the ledger of one wallet's sequence numbers: the highest, null while it has seen none. */
export interface SequencesUsed {
  wallet: string;
  upTo: bigint | null;
}

/** Notes a sequence number seen used; another account's (what somebody else sent the wallet) is none of the wallet's. */
export function noteUsed(used: SequencesUsed | undefined, account: string, sequence: bigint): void {
  if (used?.wallet === account && (used.upTo === null || sequence > used.upTo)) used.upTo = sequence;
}

/** One request's allowance of history pages, shared by the looks it makes: each page read takes one. */
export interface PagesLeft {
  left: number;
}

/** Records the transaction when it is a valid deposit of this project that is not recorded yet. Returns how many it recorded. */
export async function examine(db: PrismaClient, input: Pick<ReconcileInput, 'eventId' | 'context'>, transaction: LedgerTransaction): Promise<number> {
  const verdict = verifyDeposit(transaction.record, input.context);
  if (!verdict.ok) return 0;
  try {
    return (await recordDeposit(db, input.eventId, verdict.deposit)).alreadyRecorded ? 0 : 1;
  } catch (error) {
    const lostRace =
      (error instanceof Error && error.message === 'deposit_already_used') ||
      (error as { code?: unknown } | null)?.code === 'P2002';
    if (!lostRace) throw error;
    return 0; // another request recorded it at the same moment
  }
}

/**
 * Whether the account exists on the ledger now (an account that does not exist yet has no history).
 * "No" after this same request was told that it does exist is a contradiction, not an empty history:
 * it is no usable answer.
 */
async function accountExists(reader: HorizonReader, input: ReconcileInput): Promise<boolean> {
  const account = await reader.account(input.ownerWallet);
  if (account === null) {
    if (input.accountSeen) throw new HorizonUnavailableError();
    return false;
  }
  fields(account);
  return true;
}

/**
 * Remembers how far this wallet's history has been read for the project: the forward
 * position, and (when given) where an unfinished first look goes on reading back from.
 */
async function storePositions(db: PrismaClient, input: ReconcileInput, cursor: string, backfillCursor?: string | null): Promise<void> {
  const positions = { ownerWallet: input.ownerWallet, cursor, ...(backfillCursor === undefined ? {} : { backfillCursor }) };
  try {
    await db.eventDepositCursor.upsert({
      where: { eventId: input.eventId },
      create: { eventId: input.eventId, ...positions },
      update: positions,
    });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== 'P2002') throw error;
    // Two first looks at the same moment: the other one created the row an instant ago.
    await db.eventDepositCursor.update({ where: { eventId: input.eventId }, data: positions });
  }
}

interface PagesRead {
  recorded: number;
  pages: number;
  /** gone: Horizon answered 410. no_history: it answered 404, the account has no history resource at all. */
  end: 'gone' | 'no_history' | 'budget';
}

interface ForwardRead extends Omit<PagesRead, 'end'> {
  /** The paging token of the last record examined (the cursor itself when there was none). */
  position: string;
  /** present: a page held fewer records than asked for. */
  end: PagesRead['end'] | 'present';
}

/** Reads forward from a cursor, page after page, until a page holds fewer records than asked for (the present) or the budget ends. */
async function readForward(db: PrismaClient, reader: HorizonReader, input: ReconcileInput, cursor: string, budget: number): Promise<ForwardRead> {
  const read: ForwardRead = { recorded: 0, pages: 0, position: cursor, end: 'budget' };
  while (read.pages < budget) {
    const query: HistoryQuery = { order: 'asc', cursor: read.position, limit: HISTORY_PAGE_LIMIT };
    const listing = await reader.accountTransactions(input.ownerWallet, query);
    read.pages += 1;
    if (input.pages) input.pages.left -= 1;
    if (listing === 'gone' || listing === 'not_found') return { ...read, end: listing === 'gone' ? 'gone' : 'no_history' };
    const records = historyRecords(listing, query, input.context.networkPassphrase);
    for (const record of records) {
      noteUsed(input.used, record.source, record.sequence);
      read.recorded += await examine(db, input, record);
    }
    if (records.length > 0) read.position = records[records.length - 1].token;
    if (records.length < HISTORY_PAGE_LIMIT) return { ...read, end: 'present' };
  }
  return read;
}

interface BackwardRead extends Omit<PagesRead, 'end'> {
  /** The newest record seen, when the read started at the top. */
  newest: string | null;
  /** The paging token of the last record examined: where a later read goes on from. */
  below: string | undefined;
  /** reached: a record older than the project. ended: the listing ended first. */
  end: PagesRead['end'] | 'reached' | 'ended';
}

/**
 * Reads newest first, from the top or from below a paging token, until a record
 * older than since (no deposit can be older: the project's memo did not exist), the
 * end of the listing, or the budget.
 */
async function readBackward(
  db: PrismaClient, reader: HorizonReader, input: ReconcileInput, from: string | undefined, since: number, budget: number
): Promise<BackwardRead> {
  const read: BackwardRead = { recorded: 0, pages: 0, newest: null, below: from, end: 'budget' };
  while (read.pages < budget) {
    const query: HistoryQuery = { order: 'desc', limit: HISTORY_PAGE_LIMIT, ...(read.below === undefined ? {} : { cursor: read.below }) };
    const listing = await reader.accountTransactions(input.ownerWallet, query);
    read.pages += 1;
    if (input.pages) input.pages.left -= 1;
    if (listing === 'gone' || listing === 'not_found') return { ...read, end: listing === 'gone' ? 'gone' : 'no_history' };
    const records = historyRecords(listing, query, input.context.networkPassphrase);
    if (read.newest === null && from === undefined && records.length > 0) read.newest = records[0].token;
    for (const record of records) {
      if (record.createdAtMs < since) return { ...read, end: 'reached' };
      noteUsed(input.used, record.source, record.sequence);
      read.recorded += await examine(db, input, record);
      read.below = record.token;
    }
    if (records.length < HISTORY_PAGE_LIMIT) return { ...read, end: 'ended' };
  }
  return read;
}

/**
 * What a backward read means for the first look: closed (it covers everything since
 * the project began), open (the budget ended first), or unreachable. root is the root
 * answer when the caller has already read it after the pages.
 */
async function firstLookAfter(
  reader: HorizonReader, input: ReconcileInput, back: BackwardRead, since: number, root?: Record<string, unknown>
): Promise<'closed' | 'open' | 'unreachable'> {
  if (back.end === 'reached') return 'closed';
  if (back.end === 'budget') return 'open';
  if (back.end === 'gone') return 'unreachable';
  // No history resource at all. For an account that does not exist yet that is simply an empty history:
  // complete, with an empty result. For one that does, the server cannot show its history.
  if (back.end === 'no_history') return (await accountExists(reader, input)) ? 'unreachable' : 'closed';
  // The listing ended before a record older than the project. That is the whole history only when the
  // server's own history starts at the network's first ledger or before the project was created. The
  // answers are read after the pages: a server's history only shrinks from its old end.
  const elder = positiveInteger((root ?? fields(await reader.root())).history_elder_ledger);
  if (elder > 1 && ledgerPoint(await reader.oldestLedger()).closedAtMs > since) return 'unreachable';
  return 'closed';
}

/**
 * Reads the owner's payment history for one project up to the present and
 * records every valid deposit in it that is not recorded yet.
 *
 * The first look reads newest first, back to the project's creation. The forward
 * position is taken when it starts: the newest record it sees. When it sees no
 * record at all it goes on from the newest ledger read before the scan, in this
 * request only, and stores no position: that ledger may come from another Horizon
 * instance than the history, and a payment the empty answer did not show would lie
 * before it for good. The next look then starts again. No empty page ever advances
 * a stored position: it stands on a record this server has read. When the
 * page budget ends before the look is done, both positions are stored and each
 * later request goes on reading back from where the last one stopped (and reads
 * forward as usual), answering "incomplete" until the look has reached the
 * project's creation. A look back that is done is followed, in the same request
 * when a page is left, by a look forward from that position: "complete" always
 * means a page read forward held fewer records than asked for (the present).
 * After that a look only reads forward from the cursor.
 *
 * One request reads at most HISTORY_PAGE_BUDGET pages in all. It is safe to repeat
 * and to run concurrently: recording is idempotent by transaction hash, and a
 * stored position only ever stands where this server has read to.
 */
export async function reconcileDeposits(db: PrismaClient, reader: HorizonReader, input: ReconcileInput): Promise<HistoryOutcome> {
  const since = input.projectCreatedAt.getTime() - FIRST_LOOK_MARGIN_MS;
  const budget = input.pages?.left ?? HISTORY_PAGE_BUDGET;
  const stored = await db.eventDepositCursor.findUnique({ where: { eventId: input.eventId } });
  // The positions say how far ONE wallet's history was read.
  const known = stored && stored.ownerWallet === input.ownerWallet && PAGING_TOKEN.test(stored.cursor) &&
    (stored.backfillCursor === null || PAGING_TOKEN.test(stored.backfillCursor)) ? stored : null;

  if (!known) {
    // The first look. The newest ledger is read before the scan, so nothing that lands during it lies before the cursor unread.
    const start = ledgerPoint(await reader.newestLedger());
    const back = await readBackward(db, reader, input, undefined, since, budget);
    const firstLook = await firstLookAfter(reader, input, back, since);
    if (firstLook === 'unreachable') return { state: 'unreachable', recorded: back.recorded };
    const cursor = back.newest; // null: no record was found, so there is no position to store (see above)
    const left = budget - back.pages;
    // Still reading back, no page left for the look forward, or an account that does not exist (nothing can lie after its cursor yet).
    if (firstLook === 'open' || left <= 0 || back.end === 'no_history') {
      if (cursor !== null) await storePositions(db, input, cursor, firstLook === 'open' ? back.below ?? null : null);
      return { state: firstLook === 'closed' && back.end === 'no_history' ? 'complete' : 'incomplete', recorded: back.recorded };
    }
    // The look back is done, but "the present" it started from is as old as its first page: what landed
    // while it was reading lies after the cursor. Read forward from there before calling the history
    // complete. (The cursor was taken from this history a moment ago, so it needs no check against the
    // history's old end.)
    const forward = await readForward(db, reader, input, cursor ?? start.pagingToken, left);
    const recorded = back.recorded + forward.recorded;
    if (forward.end === 'gone') return { state: 'unreachable', recorded };
    if (forward.end === 'no_history' && (await accountExists(reader, input))) return { state: 'unreachable', recorded };
    if (cursor !== null) await storePositions(db, input, forward.position, null);
    return { state: forward.end === 'budget' ? 'incomplete' : 'complete', recorded };
  }

  // An unfinished first look goes on from where it stopped, leaving at least one page for the forward look.
  const back = known.backfillCursor === null
    ? null
    : await readBackward(db, reader, input, known.backfillCursor, since, budget - 1);
  // The forward look comes last, so "the present" is as late as this request can make it.
  const forward = await readForward(db, reader, input, known.cursor, budget - (back?.pages ?? 0));
  const recorded = (back?.recorded ?? 0) + forward.recorded;
  if (forward.end === 'gone') return { state: 'unreachable', recorded };
  // No history resource at all: an empty history for an account that does not exist; otherwise the
  // server cannot show what lies after the cursor.
  if (forward.end === 'no_history' && (await accountExists(reader, input))) return { state: 'unreachable', recorded };

  // A forward read is not certain to fail when its cursor is older than the server's history: it can
  // simply start at the oldest ledger the server still holds, and the gap would go unseen. So the root
  // answer, read after the pages, decides whether they really continued from the cursor. A server's
  // history only shrinks from its old end, so one that still holds the cursor's ledger now held it
  // while the pages were read.
  const root = fields(await reader.root());
  const elder = positiveInteger(root.history_elder_ledger);
  const latest = positiveInteger(root.history_latest_ledger);
  const cursorLedger = ledgerOfToken(known.cursor);
  // A server that has not reached the ledger we already read to (it lags, or the network was reset) proves nothing.
  if (BigInt(latest) < cursorLedger) throw new HorizonUnavailableError();
  if (BigInt(elder) > cursorLedger) return { state: 'unreachable', recorded };

  const firstLook = back ? await firstLookAfter(reader, input, back, since, root) : 'closed';
  if (firstLook === 'unreachable') return { state: 'unreachable', recorded };
  if (back) await storePositions(db, input, forward.position, firstLook === 'open' ? back.below ?? null : null);
  else if (forward.position !== known.cursor) await storePositions(db, input, forward.position);
  const present = forward.end === 'present' || forward.end === 'no_history';
  return { state: firstLook === 'closed' && present ? 'complete' : 'incomplete', recorded };
}
