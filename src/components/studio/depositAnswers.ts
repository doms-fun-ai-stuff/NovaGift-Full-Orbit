/**
 * What the server's answers mean for a payment to a project: what is due, what is over by the server's own time, and which refusal
 * is final. It asks nobody anything and remembers nothing. For useEventDeposit.ts.
 */
import { timeLimitOf, type DepositResult, type Funding } from '@/api/funding.api';
import { ApiError } from '@/lib/api/errors';
import type { PendingDeposit } from './pendingDeposit';

// Ledgers close every ~5 s and Horizon ingests shortly after; wait this long past a time bound.
export const TIME_BOUND_MARGIN_MS = 15_000;
/** The server's own time in the answer is later than the reservation's time limit it names. */
export const pastByServer = (validUntil: unknown, serverTime: number | null): boolean => {
  const until = timeLimitOf(validUntil);
  return until !== null && serverTime !== null && serverTime > until;
};
/**
 * A reservation whose time limit passed this long ago and that the server still has not settled is not "a few
 * seconds" from being settled (review B9): the ledger has not proven that the payment never arrived. The limit is
 * the server's; it is compared with the server's own time when the same answer states one, else with this device's
 * clock. That comparison only chooses the words: the server alone releases a payment.
 */
const LONG_PAST_MS = 10 * 60_000;
export const longPast = (validUntil: number | null, serverTime: number | null): boolean => validUntil !== null && (serverTime ?? Date.now()) - validUntil > LONG_PAST_MS;
/**
 * What the server last named as prepared for this project and not settled. `mine`: by this window, which alone is given its
 * hash. `earlier`: prepared in this tab before the page was loaded again, and no look has named it since.
 */
export type Standing = { mine: boolean; hash: string | null; conversion: boolean; amountAtomic: string; validUntil: string; earlier?: true };
/** What the server asks for now: the deposit instructions' amount, or the shortfall when there are none. */
export const dueOf = (funding: Funding) => BigInt(funding.deposit?.amountDueAtomic ?? funding.shortfallAtomic);

/** One answer of the record call, sorted by what it means for a pending payment. */
export type RecordOutcome =
  | { kind: 'recorded'; result: DepositResult }
  | { kind: 'not_found' }
  | { kind: 'refused'; error: unknown }
  | { kind: 'unavailable'; error: unknown };

/**
 * By this device's clock the payment's time limit has passed. That only has the server asked what it knows
 * (lookForHeld), and, when it cannot say, puts Pay again on the page: it never decides that the payment can no longer
 * arrive, and never ends the automatic checks (the clock can be wrong). Pay again asks the server, which settles the
 * earlier attempt from the ledger before it releases anything new (payNow).
 */
export const isPastTimeBound = (pending: PendingDeposit | null, hash: string) =>
  pending?.hash === hash && pending.validUntil !== null && Date.now() > pending.validUntil + TIME_BOUND_MARGIN_MS;

/**
 * How many recorded deposits `now` lists that `before` did not: payments recorded since this page last read the
 * funding. The server's own count (`recorded`) names only what its reading of the wallet's history recorded; a
 * payment it recorded while settling an earlier attempt shows up here.
 */
export const newlyRecorded = (now: Funding, before: Funding | null): number =>
  before ? now.deposits.filter((deposit) => !before.deposits.some((known) => known.txHash === deposit.txHash)).length : 0;

/**
 * A refusal the server means for good (not this wallet's project, signed out, no such project, or a server that is
 * not set up for funding, which answers 503 until it is configured): asking again cannot help, so its own words are shown.
 */
export const isDefinite = (error: unknown): boolean =>
  (error as { code?: string } | null)?.code === 'AUTH_REQUIRED' ||
  (error instanceof ApiError && error.code === 'distribution_not_configured') ||
  (error instanceof ApiError && !error.isNetworkError && error.status !== undefined && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429);
