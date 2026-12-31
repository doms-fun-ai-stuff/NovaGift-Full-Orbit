import { refundableAtomic, type Funding, type Payout } from '@/api/funding.api';
import type { ProjectKind, ProjectStatus } from '@/api/projects.api';
import { ledgerName, type NamedLedger } from './ledgerName';
import { mayHaveArrived } from './payoutDelivery';
import { formatXlm } from './stellarAmount';

export function pendingRefund(payouts?: Payout[]): Payout | undefined {
  return payouts?.find(p => p.kind === 'REFUND' && (p.status === 'queued' || p.status === 'submitted'));
}

type Money = { kind: ProjectKind; status: ProjectStatus; funding: Funding | null; payouts: Payout[] | undefined };

/** Whether the host can take unspent funds back at this moment: the one rule of the panel that offers it and of the words that say so. */
export function canTakeBack({ kind, status, funding, payouts }: Money): boolean {
  return !!funding && refundableAtomic(funding) > 0n && (kind === 'STANDARD' || status === 'ENDED') && !pendingRefund(payouts);
}

/**
 * What the money under Available is, once no claim can use it any more: an event that has ended, an event past its end
 * time (and grace) that the host has not ended yet, a gift project whose gifts are all sent. Undefined while it still
 * waits for claims.
 */
export function availableWords(money: Money, { allSent = false, pastEnd = false } = {}): string | undefined {
  const left = !!money.funding && BigInt(money.funding.availableAtomic) > 0n;
  if (money.kind !== 'STANDARD' && money.status !== 'ENDED') {
    if (!pastEnd) return undefined;
    // The server pays nothing back before the host ends the event; from then on the panel's own rule holds.
    return left && canTakeBack({ ...money, status: 'ENDED' })
      ? 'No new claims after the end; end the event to take it back'
      : 'No new claims after the end';
  }
  if (money.kind === 'STANDARD' && !allSent) return undefined;
  const words = money.kind === 'STANDARD' ? 'Not held for a gift' : 'No longer for new claims';
  return left && canTakeBack(money) ? `${words}; you can take it back` : words;
}

export function allRequestedBack(funding?: Funding | null): boolean {
  return !!funding && BigInt(funding.refundedAtomic) > 0n &&
    BigInt(funding.fundedAtomic) === BigInt(funding.refundedAtomic);
}

/** The funding counter totals requests. Only matching payout records can establish their outcome. `ledger`: which one they are on. */
export function refundStatus(requested: string, payouts: Payout[] | undefined, ledger: NamedLedger): string {
  const jobs = payouts?.filter(p => p.kind === 'REFUND') ?? [];
  if (!jobs.length || jobs.reduce((sum, p) => sum + BigInt(p.amountAtomic), 0n) !== BigInt(requested)) {
    return `A refund of ${formatXlm(requested)} was requested.`;
  }
  const where = ledgerName(ledger);
  return jobs.map(job => {
    const refund = `The refund of ${formatXlm(job.amountAtomic)}`;
    if (job.status === 'confirmed') return `${refund} was confirmed${where ? ` on ${where}` : ''}.`;
    if (job.status === 'failed') return mayHaveArrived(job)
      ? `${refund} could not be confirmed. It may already have arrived. Try again in Studio checks ${where ?? 'the ledger'} first.`
      : `${refund} failed. Use Try again in Studio.`;
    return `${refund} is on its way.`;
  }).join(' ');
}
