/**
 * Payout reconciliation.
 *
 * Studio payouts leave one shared distribution account. A send can time out
 * after the network applied it, or be dropped before it arrived, and the two
 * look identical to the sender. Resending is safe only while the very same
 * signed bytes are still valid; rebuilding blindly can pay twice. So before any
 * resend and after any send error the worker asks Horizon what happened to the
 * exact transaction it signed, and acts on one of four outcomes:
 *
 *   confirmed  found on the ledger and successful: record it, never send again (after a reported failure: once a second reading agrees)
 *   failed     reported failed: require a second reading before replacing the bytes
 *   dead       reported unable to land: require a second reading before replacing the bytes
 *   pending    anything else: keep the bytes, never resend while checking a failure
 *
 * Each observation of "dead" needs its own evidence. Horizon promises consistency
 * only within one response, and a load balancer may serve each request from a
 * different server, so combining "sequence used" from one read with "hash not
 * found" from another is no proof. The proofs used are:
 *   - the account read (with the ledger it reflects) shows our sequence number
 *     unused and that ledger closed after our time bound, or
 *   - history shows a different transaction signed by our account using our
 *     sequence. For a fee bump the inner transaction counts. A signature by
 *     itself does not say the payment was included.
 *
 * What stays open: this trusts Horizon's per-response guarantee. If history is
 * pruned, or more than HISTORY_PAGES x HISTORY_PAGE_SIZE newer transactions
 * hide our slot, nothing is proven: the payout stays pending and finally fails
 * for manual handling. A gap can be an omitted row, and a bare hash can
 * identify the wrapper of our own sponsored payment. Keep the bytes in both cases.
 *
 * Horizon being unreachable is not an outcome: the caller keeps the signed bytes
 * and tries again later.
 */
import { createHash } from 'node:crypto';
import { FeeBumpTransaction, Keypair, MuxedAccount, StrKey, TransactionBuilder, xdr, type Operation, type Transaction } from '@stellar/stellar-sdk';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  HorizonUnavailableError,
  explorerTxUrl,
  horizonGet,
  horizonGetWithLedger,
  invalidateFloat,
  parseStroops,
  type Db,
} from './funding.js';

/** Seconds a signed payout stays valid (its upper time bound). */
export const PAYOUT_TIMEOUT_SECONDS = 180;
/** Extra seconds after the time bound before an unknown outcome stops waiting. */
const SETTLE_GRACE_SECONDS = 60;
const UNKNOWN_RETRY_MS = 5_000;
const HISTORY_PAGE_SIZE = 200;
const HISTORY_PAGES = 5;
const MIN_FEE_STROOPS = 100;
/** The most the server pays the network for one operation: a payout's here, and the payments it builds for an organizer (deposit-attempt.ts). */
export const MAX_FEE_STROOPS = 10_000;

export type ReconcileOutcome = 'confirmed' | 'failed' | 'dead' | 'pending';

/** One transaction sent from the payout's source account, as Horizon lists it. */
export interface HistoryEntry {
  hash: string;
  /** Set when the listed transaction is a fee bump: the hash of the transaction inside it. */
  innerHash: string | null;
  /** The envelope matched its listing and, for a competing transaction, the distribution signature checked out. */
  envelopeVerified: boolean;
  sequence: bigint;
  successful: boolean;
  /** The transaction's result XDR, which names why a failed one failed. */
  resultXdr?: string;
  ledger?: number;
}

export interface ReconcileFacts {
  /** Horizon's record for our hash, or null when Horizon has not seen it. */
  record: { successful: boolean; result_xdr?: string; ledger?: number; paging_token?: string } | null;
  txHash: string;
  txSequence: bigint;
  /** Upper time bound (unix seconds); 0 means none. */
  maxTime: number;
  /** Source account sequence, from the same answer as viewLedger. */
  accountSequence: bigint;
  /** The ledger the account read reflects (Horizon's Latest-Ledger header). */
  viewLedger: number;
  /** Close time (unix seconds) of viewLedger, when it was needed and known. */
  viewLedgerCloseTime: number | null;
  /** Newest-first transactions from the source account, read in one walk. */
  history: HistoryEntry[];
}

/**
 * The decision table, kept pure so it can be tested exhaustively. The two
 * history proofs come before the account rule: they stand on their own, while
 * an account read can be a ledger older than the history read.
 */
export function decideReconcile(facts: ReconcileFacts): ReconcileOutcome {
  if (facts.record && typeof facts.record.successful !== 'boolean') return 'pending';
  if (facts.record) return facts.record.successful ? 'confirmed' : 'failed';
  const own = facts.history.find((e) => e.hash === facts.txHash || e.innerHash === facts.txHash);
  if (own && (own.sequence !== facts.txSequence || typeof own.successful !== 'boolean')) return 'pending';
  if (own) return own.successful ? 'confirmed' : 'failed';
  const holder = facts.history.find((e) => e.sequence === facts.txSequence);
  if (holder) return holder.envelopeVerified ? 'dead' : 'pending';
  if (facts.accountSequence < facts.txSequence) {
    const closedAfterBound =
      facts.maxTime > 0 && facts.viewLedgerCloseTime !== null && facts.viewLedgerCloseTime > facts.maxTime;
    return closedAfterBound ? 'dead' : 'pending';
  }
  return 'pending';
}

interface HorizonHistoryRecord {
  id?: string;
  envelope_xdr?: string;
  hash: string;
  successful: boolean;
  result_xdr?: string;
  ledger?: number;
  source_account: string;
  source_account_muxed?: string;
  source_account_muxed_id?: string;
  source_account_sequence: string;
  paging_token: string;
  inner_transaction?: { hash: string };
  fee_bump_transaction?: { hash: string };
}

interface HistoryListing {
  _embedded?: { records?: HorizonHistoryRecord[] };
}

function sequenceOf(value: unknown): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(value) || BigInt(value) > 9223372036854775807n) {
    throw new HorizonUnavailableError();
  }
  return BigInt(value);
}

const validHash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** A fee bump carries its own outcome and the result of the transaction it sponsored. */
function payoutResult(resultXdr: string) {
  const result = xdr.TransactionResult.fromXDR(resultXdr, 'base64').result();
  const code = result.switch().name;
  if (code !== 'txFeeBumpInnerSuccess' && code !== 'txFeeBumpInnerFailed') return { result, innerHash: undefined };
  const pair = result.innerResultPair();
  const inner = pair.result().result();
  if ((code === 'txFeeBumpInnerSuccess') !== (inner.switch().name === 'txSuccess')) throw new HorizonUnavailableError();
  return { result: inner, innerHash: pair.transactionHash().toString('hex') };
}

// Reject a partial or contradictory response before it can become a failure or a competing sequence holder.
function checkedRecord(value: unknown, passphrase: string, competing = false): HorizonHistoryRecord {
  const row = value as HorizonHistoryRecord;
  if (!row || !validHash(row.hash) || (row.id !== undefined && row.id !== row.hash) ||
      !StrKey.isValidEd25519PublicKey(row.source_account) || typeof row.successful !== 'boolean') {
    throw new HorizonUnavailableError();
  }
  // A lookup by inner hash can use that hash as the record id while returning the outer envelope.
  const innerHash = row.inner_transaction?.hash;
  const outerHash = row.fee_bump_transaction === undefined ? row.hash : row.fee_bump_transaction?.hash;
  if (row.inner_transaction !== undefined && (!validHash(innerHash) || innerHash === outerHash)) {
    throw new HorizonUnavailableError();
  }
  if (row.fee_bump_transaction !== undefined &&
      (!innerHash || !validHash(outerHash) || (row.hash !== outerHash && row.hash !== innerHash))) {
    throw new HorizonUnavailableError();
  }
  sequenceOf(row.source_account_sequence);
  try {
    if (row.envelope_xdr !== undefined) {
      const envelope = TransactionBuilder.fromXDR(row.envelope_xdr, passphrase);
      const inner = envelope instanceof FeeBumpTransaction ? envelope.innerTransaction : undefined;
      const tx = envelope instanceof FeeBumpTransaction ? envelope.innerTransaction : envelope;
      const muxed = tx.source.startsWith('M') ? MuxedAccount.fromAddress(tx.source, tx.sequence) : undefined;
      if (envelope.hash().toString('hex') !== outerHash || inner?.hash().toString('hex') !== innerHash ||
          (muxed?.baseAccount().accountId() ?? tx.source) !== row.source_account || tx.sequence !== row.source_account_sequence ||
          (row.source_account_muxed !== undefined && row.source_account_muxed !== muxed?.accountId()) ||
          (row.source_account_muxed_id !== undefined && row.source_account_muxed_id !== muxed?.id())) throw new HorizonUnavailableError();
      if (competing) {
        // This worker signs with the distribution account itself. A sponsor's
        // signature on the wrapper cannot vouch for the inner payment.
        const signer = Keypair.fromPublicKey(row.source_account);
        const hint = signer.signatureHint();
        const hash = tx.hash();
        if (!tx.signatures.some(sig => Buffer.compare(sig.hint(), hint) === 0 && signer.verify(hash, sig.signature()))) {
          throw new HorizonUnavailableError();
        }
      }
    }
    if (row.result_xdr !== undefined) {
      const outcome = payoutResult(row.result_xdr);
      if (outcome.innerHash !== innerHash || (outcome.result.switch().name === 'txSuccess') !== row.successful) {
        throw new HorizonUnavailableError();
      }
    }
  } catch {
    throw new HorizonUnavailableError();
  }
  return row;
}

/** A direct lookup or submission must identify the exact transaction we signed. */
export function payoutRecord(value: unknown, tx: Transaction, passphrase: string): HorizonHistoryRecord {
  const row = checkedRecord(value, passphrase);
  const hash = tx.hash().toString('hex');
  if ((row.inner_transaction?.hash ?? row.hash) !== hash || row.source_account !== tx.source ||
      row.source_account_sequence !== tx.sequence) throw new HorizonUnavailableError();
  return row;
}

/**
 * Walks the source account's transactions newest first until it finds ours, the
 * holder of our sequence number, or an older transaction from the account.
 * Failed transactions also consume sequence numbers. Build the next page
 * URL here using the cursor from the response.
 */
async function readSlotHistory(
  source: string,
  txHash: string,
  txSequence: bigint,
  passphrase: string,
  lookup?: { paging_token?: string },
  /** No further page is begun after this moment; what was read until then is the answer. */
  until = Infinity
): Promise<HistoryEntry[]> {
  const history: HistoryEntry[] = [];
  // A recovery by hash already has a position. Descending history excludes
  // the cursor, so start one integer above the token. Use the token only to
  // locate a candidate, never as proof: one request for one entry. Without a
  // usable token, or with a wrong one, the caller searches as after a 404.
  const token = lookup?.paging_token;
  const position = typeof token === 'string' && /^[1-9]\d{0,18}$/.test(token) ? BigInt(token) : null;
  let cursor: string | null = position && position < 9223372036854775807n ? String(position + 1n) : null;
  if (lookup && !cursor) return [];
  const limit = cursor ? 1 : HISTORY_PAGE_SIZE;
  const pages = cursor ? 1 : HISTORY_PAGES;
  for (let page = 0; page < pages && (page === 0 || Date.now() < until); page++) {
    const query: string =
      `order=desc&limit=${limit}&include_failed=true` +
      (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
    const asked = horizonGet<HistoryListing>(`/accounts/${source}/transactions?${query}`);
    // A named place that the service refuses (400, 404, or 410 for one before its history) is a wrong place, not an
    // answer. Only the request: an entry that contradicts itself about our payment still throws below.
    const listing: HistoryListing | null = lookup ? (await asked.catch(() => null)) ?? { _embedded: { records: [] } } : await asked;
    const records = listing?._embedded?.records;
    if (!Array.isArray(records)) throw new HorizonUnavailableError();
    // Validate the whole page before an early exit can hide our slot behind a spurious gap.
    let previous: bigint | undefined;
    const seen = new Set<string>();
    for (const record of records) {
      // Incoming payments cannot occupy our sequence. Still check every claim to our hash.
      const claimsPayout = [record?.hash, record?.id, record?.inner_transaction?.hash, record?.fee_bump_transaction?.hash]
        .includes(txHash);
      if (!claimsPayout && record?.source_account !== source && StrKey.isValidEd25519PublicKey(record?.source_account)) {
        continue;
      }
      const competing = !claimsPayout && record?.source_account === source && record.source_account_sequence === String(txSequence);
      checkedRecord(record, passphrase, competing);
      const sequence = BigInt(record.source_account_sequence);
      const identity = record.inner_transaction?.hash ?? record.hash;
      if (seen.has(identity) ||
          (claimsPayout && (identity !== txHash || record.source_account !== source || sequence !== txSequence))) {
        throw new HorizonUnavailableError();
      }
      seen.add(identity);
      if (previous !== undefined && sequence >= previous) throw new HorizonUnavailableError();
      previous = sequence;
    }
    for (const record of records) {
      if (record.source_account !== source) continue;
      const entry: HistoryEntry = {
        hash: record.hash,
        innerHash: record.inner_transaction?.hash ?? null,
        envelopeVerified: record.envelope_xdr !== undefined, // checkedRecord validated every supplied envelope above.
        sequence: BigInt(record.source_account_sequence),
        successful: record.successful,
        resultXdr: record.result_xdr,
        ledger: record.ledger,
      };
      history.push(entry);
      if (entry.sequence <= txSequence) return history;
    }
    // The listing ended without an older transaction: pruned history looks exactly like this, so it proves nothing.
    if (records.length < limit) break;
    cursor = records[records.length - 1].paging_token;
  }
  return history;
}

async function ledgerCloseTime(sequence: number): Promise<number> {
  const ledger = await horizonGet<{ sequence: number; closed_at: string }>(`/ledgers/${sequence}`);
  if (ledger?.sequence !== sequence || typeof ledger.closed_at !== 'string') throw new HorizonUnavailableError();
  const closedAt = Date.parse(ledger.closed_at);
  if (!Number.isFinite(closedAt) || new Date(closedAt).toISOString() !== ledger.closed_at.replace(/(T\d\d:\d\d:\d\d)Z$/, '$1.000Z')) {
    throw new HorizonUnavailableError();
  }
  return Math.floor(closedAt / 1000);
}

/**
 * The result code of the first operation of a failed transaction (for example
 * pathPaymentStrictSendUnderDestmin), or null when the XDR does not say.
 */
export function failedOperationCode(resultXdr: string | undefined): string | null {
  if (!resultXdr) return null;
  try {
    const { result } = payoutResult(resultXdr);
    if (result.switch().name !== 'txFailed') return null;
    const first = result.results()[0];
    return first.switch().name === 'opInner' ? first.tr().value().switch().name : first.switch().name;
  } catch {
    return null;
  }
}

async function sourceView(tx: Transaction) {
  const account = await horizonGetWithLedger<{ sequence: string; account_id: string; id?: string }>(`/accounts/${tx.source}`);
  if (!account || account.body.account_id !== tx.source || (account.body.id !== undefined && account.body.id !== tx.source)) {
    throw new HorizonUnavailableError();
  }
  return { accountSequence: sequenceOf(account.body.sequence), viewLedger: account.latestLedger };
}

async function readPayout(signedXdr: string, networkPassphrase: string) {
  const tx = TransactionBuilder.fromXDR(signedXdr, networkPassphrase) as Transaction;
  const facts: ReconcileFacts = {
    record: null,
    txHash: tx.hash().toString('hex'),
    txSequence: BigInt(tx.sequence),
    maxTime: Number(tx.timeBounds?.maxTime ?? 0),
    accountSequence: 0n,
    viewLedger: 0,
    viewLedgerCloseTime: null,
    history: [],
  };
  const record = await horizonGet<unknown>(`/transactions/${facts.txHash}`);
  if (record !== null) facts.record = payoutRecord(record, tx, networkPassphrase);
  if (!facts.record) {
    Object.assign(facts, await sourceView(tx));
    if (facts.accountSequence < facts.txSequence) {
      if (facts.maxTime > 0) facts.viewLedgerCloseTime = await ledgerCloseTime(facts.viewLedger);
    } else {
      facts.history = await readSlotHistory(tx.source, facts.txHash, facts.txSequence, networkPassphrase);
    }
  }
  const outcome = decideReconcile(facts);
  const own = facts.history.find((e) => e.hash === facts.txHash || e.innerHash === facts.txHash);
  const failureCode = outcome === 'failed' ? failedOperationCode(facts.record?.result_xdr ?? own?.resultXdr) : null;
  // Of a payment that went through: what it delivered is read from the very result that was looked at.
  const resultXdr = outcome === 'confirmed' ? (facts.record?.result_xdr ?? own?.resultXdr) : undefined;
  const decision = { outcome, txHash: facts.txHash, maxTime: facts.maxTime, failureCode, ...(resultXdr && { resultXdr }) };
  return { decision, tx, facts, own };
}

/** A single observation. Callers that may replace the payment must use reconcilePayoutForRetry. */
export async function reconcilePayout(signedXdr: string, networkPassphrase: string) {
  return (await readPayout(signedXdr, networkPassphrase)).decision;
}

const FAILURE_RECHECK_MS = 10_000;
/** A search that confirms a lookup begins no further page later than this; the worker holds a job for 60 seconds. */
const HISTORY_SEARCH_MS = 25_000;

export type PayoutFailureReading = {
  txHash: string;
  resultHash: string;
  /** Last competing inner hash seen for these bytes. Keep through contradictory reports to bound the wait. */
  lastCompetitor?: string;
  ledger: number;
  viewLedger: number;
  readAt: number;
};

function ledgerNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 0xffff_ffff;
}

/**
 * The second reading is an extra precaution against one wrong report from Horizon.
 * For an included transaction, compare the result of our own payment or the identity
 * of the competing payment, and the fixed inclusion ledger. Both account views must
 * show the sequence consumed. Only the source account's Latest-Ledger should advance.
 * A repeated direct lookup must also agree with the source account's history.
 * These are two views of the same service. If both are wrong in the same way,
 * an incorrect result can still pass. Missing history cannot corroborate a lookup.
 */
export async function reconcilePayoutForRetry(signedXdr: string, passphrase: string, first?: PayoutFailureReading) {
  const startedAt = Date.now();
  const { decision, tx, facts, own } = await readPayout(signedXdr, passphrase);
  const { outcome, txHash } = decision;
  const kept = first?.txHash === txHash ? first : undefined;
  // A missing receipt or a history gap cannot settle a previous failure.
  if (outcome === 'pending' && kept) throw new HorizonUnavailableError();
  if (outcome === 'pending') return decision;

  // Every final answer needs a second one that agrees, a first success too: a single wrong success would book a gift
  // that nobody got, and a failure read before it may never have been saved. An answer that contradicts the kept one
  // replaces it. Only the network's answer to our own sending settles a payout at once.
  let evidence = { resultHash: 'dead', ledger: 0 }; // Zero means an unused sequence after expiry.
  let lastCompetitor = kept?.lastCompetitor;
  let { viewLedger } = facts;
  if (outcome === 'dead' && facts.accountSequence >= facts.txSequence) {
    const holder = facts.history.find(entry => entry.sequence === facts.txSequence);
    if (!holder?.envelopeVerified || !ledgerNumber(holder.ledger)) throw new HorizonUnavailableError();
    lastCompetitor = holder.innerHash ?? holder.hash;
    evidence.ledger = holder.ledger;
  } else if (outcome !== 'dead') {
    const result = facts.record?.result_xdr ?? own?.resultXdr;
    const ledger = facts.record?.ledger ?? own?.ledger;
    if (!result || !ledgerNumber(ledger)) throw new HorizonUnavailableError();
    const view = facts.record ? await sourceView(tx) : facts;
    if (view.accountSequence < facts.txSequence) throw new HorizonUnavailableError();
    ({ viewLedger } = view);
    evidence = { resultHash: createHash('sha256').update(result, 'base64').digest('hex'), ledger };
  }
  const { resultHash, ledger } = evidence;
  if (!ledgerNumber(viewLedger) || viewLedger < ledger) throw new HorizonUnavailableError();
  // A different holder or inclusion ledger starts over. An unused sequence
  // can legitimately be taken by the next guest after the first post-bound view.
  const takenLater = kept && resultHash === 'dead' && kept.ledger === 0 && ledger > kept.viewLedger;
  const matches = kept && kept.resultHash === resultHash &&
    (takenLater || (kept.ledger === ledger && kept.lastCompetitor === lastCompetitor)) &&
    ledgerNumber(kept.viewLedger) && kept.viewLedger >= kept.ledger &&
    Number.isSafeInteger(kept.readAt) && kept.readAt > 0 && kept.readAt <= startedAt;
  if (matches && startedAt >= kept.readAt + FAILURE_RECHECK_MS && viewLedger > kept.viewLedger) {
    // A stale transaction lookup can repeat across newer account views. Check the
    // actual result in the source account's history before booking or replacing
    // a recovered payment. The worker and manual retry both preserve the original
    // signed transaction on HorizonUnavailableError. A 404 already took the history
    // path above. This adds no request to a normal, acknowledged submission.
    if (facts.record) {
      // First the place that the lookup names, then the newest pages, but no further page once the worker's hold runs short.
      const search = async (place?: { paging_token?: string }) =>
        (await readSlotHistory(tx.source, txHash, facts.txSequence, passphrase, place, startedAt + HISTORY_SEARCH_MS))
          .find(entry => (entry.innerHash ?? entry.hash) === txHash);
      const match = (await search(facts.record)) ?? (await search());
      if (!match || match.sequence !== facts.txSequence || match.ledger !== ledger ||
          match.successful !== facts.record.successful || match.resultXdr !== facts.record.result_xdr) {
        throw new HorizonUnavailableError();
      }
    }
    return decision;
  }

  // A different answer starts over. So does the same one at a lower ledger: the kept number may be far ahead of the real
  // ones, and nothing would ever be newer. Any other early or stale repeat must not slide the deadline.
  const firstFailure = matches && viewLedger >= kept.viewLedger ? kept : {
    txHash, resultHash, ledger, viewLedger, readAt: Date.now(), ...(lastCompetitor && { lastCompetitor }),
  };
  // A frozen view, or a succession of different holders, must still reach
  // manual handling. Preserve the latest evidence with each counted attempt.
  // Allow the first actual receipt to be corroborated even on the last attempt.
  const firstReceipt = kept?.resultHash === 'dead' && outcome !== 'dead';
  const countAttempt = !!kept?.lastCompetitor && !firstReceipt && !withinSettlementWindow(decision.maxTime, startedAt);
  return { outcome: 'checking' as const, txHash, reported: outcome, firstFailure, countAttempt };
}

/** Save the observation and release the lease together, keeping the original signed bytes. */
export function failureWait(payload: PayoutPayload, { firstFailure, reported }: { firstFailure: PayoutFailureReading; reported: ReconcileOutcome }) {
  return {
    payload: { ...payload, firstFailure } as unknown as Prisma.InputJsonValue,
    // One that ran out of time, or went through, was not reported as failed: its row keeps saying what went wrong before.
    ...(reported === 'failed' && { lastError: 'payout_checking_failure' }),
    runAfter: new Date(Math.max(firstFailure.readAt + FAILURE_RECHECK_MS, Date.now() + UNKNOWN_RETRY_MS)),
  };
}

// ---------------------------------------------------------------------------
// Waiting without using up attempts
// ---------------------------------------------------------------------------

/**
 * Thrown when a payout cannot move yet for a reason that is not its fault: its
 * outcome is still unknown, or another payout holds the account's next
 * sequence number. The worker retries it after retryAfterMs without counting an
 * attempt (0 keeps its place in the queue).
 */
export class PayoutWaitError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs: number
  ) {
    super(message);
    this.name = 'PayoutWaitError';
  }
}

function withinSettlementWindow(maxTime: number, nowMs: number) {
  return maxTime > 0 && nowMs <= (maxTime + SETTLE_GRACE_SECONDS) * 1000;
}

/**
 * The error for an unknown outcome. While the stored bytes could still land
 * (until their time bound plus a grace minute) it is an uncounted wait;
 * afterwards it counts, so a payout Horizon never settles ends up failed for
 * manual handling instead of waiting forever.
 */
export function unknownOutcomeError(message: string, maxTime: number, nowMs = Date.now()): Error {
  return withinSettlementWindow(maxTime, nowMs) ? new PayoutWaitError(message, UNKNOWN_RETRY_MS) : new Error(message);
}

/**
 * True while another payout's signed bytes may still land. One account can
 * have one transaction per sequence number, so signing the next payout then
 * would give it the same number: one of the two would be refused, or held by
 * the network and answered with a timeout.
 */
export async function payoutInFlight(db: Db, jobId: string, now = new Date()): Promise<boolean> {
  const windowMs = (PAYOUT_TIMEOUT_SECONDS + SETTLE_GRACE_SECONDS) * 1000;
  const other = await db.outbox.findFirst({
    where: {
      type: 'QR_PAYOUT',
      id: { not: jobId },
      txXdr: { not: null },
      confirmedAt: null,
      submittedAt: { gt: new Date(now.getTime() - windowMs) },
    },
    select: { id: true },
  });
  return other !== null;
}

/** The p90 of recent fees, clamped to 100..10,000 stroops; 100 when Horizon gave no usable figure. */
export function feeFromStats(stats: { fee_charged?: { p90?: string } } | null): string {
  const p90 = Number(stats?.fee_charged?.p90);
  if (!Number.isFinite(p90)) return String(MIN_FEE_STROOPS);
  return String(Math.min(MAX_FEE_STROOPS, Math.max(MIN_FEE_STROOPS, Math.ceil(p90))));
}

/** The fee to bid for a payout now (a bid too low is held until its time bound runs out). */
export async function payoutFee(): Promise<string> {
  try {
    return feeFromStats(await horizonGet<{ fee_charged?: { p90?: string } }>('/fee_stats'));
  } catch (error) {
    if (error instanceof HorizonUnavailableError) return String(MIN_FEE_STROOPS);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Outbox row transitions for a QR_PAYOUT job
// ---------------------------------------------------------------------------

/**
 * What a payout pays for: a QR scan, a Save My Spot redemption, a STANDARD
 * project's emailed gift, or a refund of unspent funds to the host.
 */
export type PayoutSponsor = 'QR_EVENT' | 'CLAIM_PASS' | 'GIFT' | 'REFUND';

/** Payments the app signs for one gift by itself, whatever it is told about the ones before. */
export const MAX_PAYMENTS = 5;

/** A payment that was given up, and why: the service reported it as failed, or as one that never arrived and no longer can. */
export interface EarlierPayment {
  txHash: string;
  txXdr: string;
  why: 'failed' | 'dead';
}

export interface PayoutPayload {
  /** The latest answer about these signed bytes still to be confirmed by a second one. */
  firstFailure?: PayoutFailureReading;
  /** Proven dead transactions replaced since the last backoff, across worker restarts. */
  deadRebuilds?: number;
  /** Every payment signed for this gift before and replaced since, oldest first. Each is asked for again before another is signed. */
  earlier?: EarlierPayment[];
  /** How many payments this gift may ever have, once a person has allowed more than MAX_PAYMENTS (Try again: one more). */
  mostPayments?: number;
  recipient: string;
  amount: string;
  amountAtomic?: string;
  assetCode: string;
  /** QrCode id for a scan, ClaimPass id for a redemption or gift, event id for a refund. */
  claimId: string;
  projectId: string;
  eventId?: string;
  /** Ticket held by the pass, for Save My Spot redemptions. */
  codeId?: string | null;
  /** Recipient row, for a STANDARD project's gift. */
  recipientId?: string;
  sponsorType: PayoutSponsor;
  /** What the guest asked to receive; absent on payouts queued before USDC existed (XLM). */
  requestedAsset?: 'XLM' | 'USDC';
  /** For USDC: the least the guest was promised at claim time, signed as the path payment's destMin. */
  minReceiveAtomic?: string;
  /**
   * For USDC: the issuer that minimum was quoted for. Hundreds of assets are called USDC; the worker pays the one
   * that was quoted or XLM, never another. Absent on payouts queued before this field existed.
   */
  requestedIssuer?: string;
  /** USDC attempts that could not meet the minimum (quotes below it, or path payments failing on it). */
  usdcTries?: number;
  /** Set when a USDC request was paid in XLM instead, and why. */
  fallbackReason?: string;
  /** Recorded on confirmation from the ledger's record of the transaction. */
  deliveredAsset?: 'XLM' | 'USDC';
  deliveredAmountAtomic?: string;
}

/** What a confirmed payout delivered, as the ledger recorded it. */
export interface Delivery {
  /** XLM, or the code of the asset a path payment delivered (USDC today). */
  deliveredAsset: string;
  deliveredAmountAtomic: string;
}

interface HorizonOperationRecord {
  type: string;
  amount?: string;
}

/**
 * What a landed payout delivered. A plain payment or account creation delivers
 * exactly its signed XLM amount; a path payment's delivered amount is only known
 * from the ledger: Horizon's operation record and the transaction's own result
 * have to name the same one, no less than the payment allows. A result that was
 * read already is not asked for again. Throws HorizonUnavailableError when the
 * two differ, or cannot be read yet.
 */
export async function deliveryOf(signedXdr: string, txHash: string, networkPassphrase: string, readResult?: string): Promise<Delivery> {
  const op = (TransactionBuilder.fromXDR(signedXdr, networkPassphrase) as Transaction).operations[0];
  if (op.type === 'payment') return { deliveredAsset: 'XLM', deliveredAmountAtomic: parseStroops(op.amount).toString() };
  if (op.type === 'createAccount') {
    return { deliveredAsset: 'XLM', deliveredAmountAtomic: parseStroops((op as Operation.CreateAccount).startingBalance).toString() };
  }
  // The asset is the one the signed path payment names (USDC today), and the amount is what the ledger delivered.
  const { destAsset, destMin } = op as Operation.PathPaymentStrictSend;
  const page = await horizonGet<{ _embedded?: { records?: HorizonOperationRecord[] } }>(`/transactions/${txHash}/operations`);
  const record = page?._embedded?.records?.find((r) => r.type === 'path_payment_strict_send');
  const listed = record?.amount ? parseStroops(record.amount) : null;
  const resultXdr = readResult ?? (await horizonGet<{ result_xdr?: string }>(`/transactions/${txHash}`))?.result_xdr;
  // One of the two is enough when the other names no amount, so that a payout that landed is not left looking failed.
  const delivered = deliveredFromResult(resultXdr, txHash) ?? listed;
  if (delivered === null || (listed !== null && listed !== delivered) || delivered < parseStroops(destMin)) {
    throw new HorizonUnavailableError();
  }
  return { deliveredAsset: destAsset.code, deliveredAmountAtomic: delivered.toString() };
}

/** What a successful strict-send path payment delivered, from the transaction result XDR; null when it does not say. */
export function deliveredFromResult(resultXdr: string | undefined, txHash?: string): bigint | null {
  if (!resultXdr) return null;
  try {
    const { result, innerHash } = payoutResult(resultXdr);
    if (innerHash && txHash && innerHash !== txHash) return null;
    if (result.switch().name !== 'txSuccess') return null;
    const first = result.results()[0];
    if (first.switch().name !== 'opInner') return null;
    const tr = first.tr();
    if (tr.switch().name !== 'pathPaymentStrictSend') return null;
    const payment = tr.pathPaymentStrictSendResult();
    if (payment.switch().name !== 'pathPaymentStrictSendSuccess') return null;
    return BigInt(payment.success().last().amount().toString());
  } catch {
    return null;
  }
}

export interface PayoutJob {
  id: string;
  payload: unknown;
  txXdr: string | null;
  txHash: string | null;
  confirmedAt: Date | null;
  failedAt: Date | null;
}

export function payoutAmountStroops(payload: PayoutPayload): bigint {
  return payload.amountAtomic ? BigInt(payload.amountAtomic) : parseStroops(payload.amount);
}

/**
 * Stores freshly signed bytes only if none are stored (compare-and-set), so two
 * workers that both picked up a job after a stale lock can never sign two
 * different transactions for it.
 */
export async function storeSignedPayout(
  db: Db,
  jobId: string,
  txXdr: string,
  txHash: string,
  payload?: PayoutPayload,
  lockedBy?: string
): Promise<void> {
  // Changed terms (a USDC request paid in XLM) are stored with the bytes that carry them, never apart.
  try {
    const stored = await db.outbox.updateMany({
      where: { id: jobId, txXdr: null, confirmedAt: null, lockedBy },
      data: {
        txXdr,
        txHash,
        submittedAt: new Date(),
        ...(payload ? { payload: payload as unknown as Prisma.InputJsonValue } : {}),
      },
    });
    if (stored.count !== 1) throw new Error('payout_xdr_conflict');
  } catch (error) {
    // Only txHash is unique among these fields. Another job owns those bytes, even if
    // it already confirmed. Leave this job unsigned to read a fresh sequence next tick.
    if ((error as { code?: string })?.code === 'P2002') throw new PayoutWaitError('payout_waiting_for_sequence', 0);
    throw error;
  }
}

/** The payout's terms with the payment that is about to be replaced among the earlier ones. */
export function withEarlier(payload: PayoutPayload, given: EarlierPayment): PayoutPayload {
  return { ...payload, earlier: [...(payload.earlier ?? []).filter((old) => old.txHash !== given.txHash), given] };
}

/**
 * An earlier payment of this gift that the ledger does show as made, although it was given up; null when it shows none.
 * Throws HorizonUnavailableError while any of them cannot be read and none is shown before it or beside it: until then nothing new may be signed.
 */
export async function earlierPaymentMade(payload: PayoutPayload, passphrase: string): Promise<EarlierPayment | null> {
  const earlier = payload.earlier ?? [];
  // Five at the same time: one after the other, slow answers would outlast the worker's hold on the job.
  for (let from = 0; from < earlier.length; from += 5) {
    const answers = await Promise.allSettled(earlier.slice(from, from + 5).map(async (old) => {
      const record = await horizonGet<unknown>(`/transactions/${old.txHash}`);
      const tx = TransactionBuilder.fromXDR(old.txXdr, passphrase) as Transaction;
      return record !== null && payoutRecord(record, tx, passphrase).successful ? old : null;
    }));
    let unread: PromiseRejectedResult | undefined;
    for (const answer of answers) {
      if (answer.status === 'rejected') unread ??= answer;
      else if (answer.value) return answer.value;
    }
    if (unread) throw unread.reason;
  }
  return null;
}

/** Worker and host both retire a reading with its bytes and any changed USDC terms. */
export function retiredPayout(payload: PayoutPayload) {
  return { txXdr: null, txHash: null, submittedAt: null, payload: payload as unknown as Prisma.InputJsonValue };
}

/** Drops signed bytes that can never land, but only the exact bytes we judged. */
export async function clearSignedPayout(
  db: Db, jobId: string, txHash: string, lockedBy: string, payload: PayoutPayload
): Promise<void> {
  const cleared = await db.outbox.updateMany({
    where: { id: jobId, txHash, confirmedAt: null, lockedBy },
    data: retiredPayout(payload),
  });
  if (cleared.count !== 1) throw new Error('payout_xdr_conflict');
}

const confirmListeners = new Set<() => void>();

/** Runs after this process confirms a payout (caches of derived totals subscribe here). */
export function onPayoutConfirmed(listener: () => void): void {
  confirmListeners.add(listener);
}

/**
 * Records a landed payout. Only the call that flips the outbox row to confirmed
 * adds the amount to the event's paid total and stamps the hash on the ticket or
 * pass, so repeated confirmations (a retry, a second worker) change nothing.
 * A refund was already counted as refunded when it was queued, so it adds to
 * nothing here. A worker writes only under its own lock. The host's retry holds
 * none, so it passes the failure it read (failedAt): once that is gone, what it
 * learned is out of date and is not written. Lock order (outbox, event, ticket)
 * matches the claim path's (event, ticket) so the two cannot deadlock.
 */
export async function confirmPayout(db: PrismaClient, job: PayoutJob, txHash: string, delivery?: Delivery, lockedBy?: string, failedAt?: Date | null): Promise<boolean> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- taken out of the saved payload
  const { firstFailure: _reading, ...payload } = job.payload as PayoutPayload;
  const confirmed = await db.$transaction(async (tx) => {
    const confirmedAt = new Date();
    const flipped = await tx.outbox.updateMany({
      where: { id: job.id, confirmedAt: null, ...(lockedBy ? { lockedBy, txHash } : {}), ...(failedAt ? { failedAt, txHash } : {}) },
      data: {
        confirmedAt,
        processedAt: confirmedAt,
        lockedBy: null, lockedAt: null,
        failedAt: null, lastError: null,
        txHash,
        ...(delivery ? { payload: { ...payload, ...delivery } as unknown as Prisma.InputJsonValue } : {}),
      },
    });
    if (flipped.count !== 1) return false;
    if (payload.sponsorType === 'REFUND') return true;

    const eventId =
      payload.eventId ??
      (await tx.qrEvent.findUnique({ where: { projectId: payload.projectId }, select: { id: true } }))?.id;
    if (!eventId) throw new Error('payout_event_missing');
    await tx.qrEvent.update({
      where: { id: eventId },
      data: { paidAtomic: { increment: payoutAmountStroops(payload) } },
    });

    if (payload.sponsorType === 'QR_EVENT') {
      await tx.qrCode.update({ where: { id: payload.claimId }, data: { claimTxHash: txHash } });
    } else {
      await tx.claimPass.update({ where: { id: payload.claimId }, data: { claimTxHash: txHash } });
      if (payload.codeId) await tx.qrCode.update({ where: { id: payload.codeId }, data: { claimTxHash: txHash } });
    }
    return true;
  });
  if (confirmed) {
    invalidateFloat(); // the account balance just changed
    for (const listener of confirmListeners) listener();
  }
  return confirmed;
}

// ---------------------------------------------------------------------------
// Wire view
// ---------------------------------------------------------------------------

export interface Payout {
  id: string;
  kind: 'QR' | 'PASS' | 'GIFT' | 'REFUND';
  codeId: string | null;
  /** Set for a GIFT: the recipient it pays. */
  recipientId: string | null;
  destination: string;
  amountAtomic: string;
  status: 'queued' | 'submitted' | 'confirmed' | 'failed';
  txHash: string | null;
  explorerUrl: string | null;
  confirmedAt: string | null;
  requestedAsset: 'XLM' | 'USDC' | null;
  deliveredAsset: 'XLM' | 'USDC' | null;
  deliveredAmountAtomic: string | null;
  minReceiveAtomic: string | null;
  fallbackReason: string | null;
  /** On a failed payout with no payment under way: how many were given up, and how. The host looks at the ledger before one more. */
  paymentsTried?: { failed: number; neverArrived: number };
}

const PAYOUT_KIND: Record<PayoutSponsor, Payout['kind']> = {
  QR_EVENT: 'QR',
  CLAIM_PASS: 'PASS',
  GIFT: 'GIFT',
  REFUND: 'REFUND',
};

export function serializePayout(job: PayoutJob, networkPassphrase: string): Payout {
  const payload = job.payload as PayoutPayload;
  const status = job.confirmedAt ? 'confirmed' : job.failedAt ? 'failed' : job.txHash ? 'submitted' : 'queued';
  const isScan = payload.sponsorType === 'QR_EVENT';
  const earlier = status === 'failed' && !job.txHash ? (payload.earlier ?? []) : [];
  const failed = earlier.filter((old) => old.why === 'failed').length;
  return {
    id: job.id,
    kind: PAYOUT_KIND[payload.sponsorType] ?? 'PASS',
    codeId: isScan ? payload.claimId : payload.codeId ?? null,
    recipientId: payload.recipientId ?? null,
    destination: payload.recipient,
    amountAtomic: payoutAmountStroops(payload).toString(),
    status,
    txHash: job.txHash,
    explorerUrl: job.txHash ? explorerTxUrl(job.txHash, networkPassphrase) : null,
    confirmedAt: job.confirmedAt ? job.confirmedAt.toISOString() : null,
    requestedAsset: payload.requestedAsset ?? null,
    deliveredAsset: payload.deliveredAsset ?? null,
    deliveredAmountAtomic: payload.deliveredAmountAtomic ?? null,
    minReceiveAtomic: payload.minReceiveAtomic ?? null,
    fallbackReason: payload.fallbackReason ?? null,
    ...(earlier.length > 0 && { paymentsTried: { failed, neverArrived: earlier.length - failed } }),
  };
}

interface SubmitErrorShape {
  response?: { data?: { extras?: { result_codes?: { transaction?: string; operations?: string[] } } } };
}

/**
 * A short, log-safe description of a submission error: Horizon's result codes
 * when present, else the message. Horizon error bodies carry the signed
 * envelope, so the error object itself must never be logged or stored.
 */
export function describeSubmitError(error: unknown): string {
  const codes = (error as SubmitErrorShape | null)?.response?.data?.extras?.result_codes;
  if (codes?.transaction) {
    const ops = Array.isArray(codes.operations) && codes.operations.length ? ` [${codes.operations.join(',')}]` : '';
    return `${codes.transaction}${ops}`;
  }
  return error instanceof Error ? error.message : String(error);
}
