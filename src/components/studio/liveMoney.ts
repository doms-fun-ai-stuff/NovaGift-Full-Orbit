import { isPayoutSettled, type Funding, type Payout } from '@/api/funding.api';
import type { ProjectStatus } from '@/api/projects.api';

/**
 * Whether the Studio page should keep polling funding and payouts. Every funding
 * read makes the server ask Horizon, so polling stops once nothing can change
 * without the host acting. A payout or refund still on its way is always
 * watched, even on an ended event (a refund is usually sent after End).
 * Otherwise polling stops once the event has ended, or no funds are reserved
 * or available. Host actions (a deposit, activation, Refresh) fetch fresh
 * numbers, and polling resumes if they show something to watch.
 */
export function needsLiveMoney(
  status: ProjectStatus | undefined,
  funding: Funding | null | undefined,
  payouts: Payout[] | undefined,
): boolean {
  if ((payouts ?? []).some((payout) => !isPayoutSettled(payout))) return true;
  if (status === 'ENDED' || !funding) return false;
  return BigInt(funding.reservedAtomic) > 0n || BigInt(funding.availableAtomic) > 0n;
}

/**
 * Whether the totals and the payout rows beside them tell the same story. They come from two requests, so one can be a
 * moment behind the other. Paid adds up the gifts that were confirmed. Refunds requested adds up every refund there is,
 * whatever became of it: the server counts it in the step that queues it and never takes it off again, also when it
 * failed (reserveRefund in server/src/lib/funding.ts).
 */
export function totalsMatchRows(funding: Funding, payouts: Payout[] | undefined): boolean {
  let paid = 0n;
  let refunds = 0n;
  for (const { kind, status, amountAtomic } of payouts ?? []) {
    if (kind === 'REFUND') refunds += BigInt(amountAtomic);
    else if (status === 'confirmed') paid += BigInt(amountAtomic);
  }
  return paid === BigInt(funding.paidAtomic) && refunds === BigInt(funding.refundedAtomic);
}

/**
 * How often a Studio page should read its money figures (round 6, R1c):
 *  - live: every 10 s, while a payout or refund is on its way, a live event has money reserved or available, or the
 *    totals and the rows do not agree yet (a refund that is in the total and not in the list is on its way too);
 *  - slow: every 30 s, while anything the page shows can still change from elsewhere: an event that can still be
 *    ended (anything not ENDED), unspent funds that can be taken back, money still held for a claim (a saved spot
 *    can still be redeemed, a failed payout retried), or a refund that failed and can be retried;
 *  - final: nothing can change any more (the event has ended, nothing is held or left, every payout and refund the
 *    totals count is in the list and settled, and none failed): the page stops reading and says its figures are final.
 */
export type MoneyPace = 'live' | 'slow' | 'final';

export function moneyPace(status: ProjectStatus | undefined, funding: Funding | null | undefined, payouts: Payout[] | undefined): MoneyPace {
  if (needsLiveMoney(status, funding, payouts)) return 'live';
  if (funding && !totalsMatchRows(funding, payouts)) return 'live';
  if (status !== 'ENDED') return 'slow';
  if (!funding) return 'slow';
  const left = BigInt(funding.reservedAtomic) + BigInt(funding.availableAtomic) + BigInt(funding.excessAtomic);
  if (left > 0n || (payouts ?? []).some((payout) => payout.status === 'failed')) return 'slow';
  return 'final';
}
