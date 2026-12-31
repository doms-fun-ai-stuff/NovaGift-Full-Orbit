import type { Funding } from '@/api/funding.api';
import { ledgerName, type NamedLedger } from '@/lib/ledgerName';
import { formatXlm } from '@/lib/stellarAmount';
import type { MoneyFreshness as Freshness } from '@/lib/moneyFreshness';
import { MoneyFreshness } from './MoneyFreshness';

const COUNTERS = [
  { key: 'fundedAtomic', label: 'Funded', testId: 'studio-funded', hint: 'Verified deposits' },
  { key: 'paidAtomic', label: 'Paid', testId: 'studio-paid', hint: 'Payouts confirmed' },
  { key: 'reservedAtomic', label: 'Reserved', testId: 'studio-reserved', hint: 'Claimed or held, payment not yet confirmed' },
  { key: 'availableAtomic', label: 'Available', testId: 'studio-available', hint: 'Left for new claims' },
  // Counted from the moment a refund is queued, whether it then arrives, is on its way or failed for good.
  { key: 'refundedAtomic', label: 'Refunds requested', testId: 'studio-refunded', hint: 'Asked back to your wallet; the refund status shows whether it arrived' },
] as const;

/** Where this event's money is. Funded = paid + reserved + available + refunded + any excess. */
export function FundingCounters({ funding, freshness, available, network }: {
  funding: Funding | null;
  freshness?: Freshness;
  /** What the available money is, when it is not left for new claims (availableWords). */
  available?: string;
  /** The ledger this money is on, once the server has named it: until then the card names none. */
  network?: NamedLedger;
}) {
  const where = ledgerName(network);
  const excess = funding ? BigInt(funding.excessAtomic) : 0n;
  return (
    <section className="st-panel st-card space-y-4">
      <div className="st-label">GIFT BUDGET</div>
      {/* Its line has its place before the first reading: put in later, it would move the panel below, under a press. */}
      <div className="min-h-4">
        <MoneyFreshness freshness={freshness} />
      </div>
      <div className="st-tiles">
        {COUNTERS.map((c) => (
          <div key={c.key} className="st-tile">
            <div className="text-xs text-slate-500">{c.label}</div>
            <div data-testid={c.testId} className="st-figure">
              {formatXlm(funding?.[c.key])}
            </div>
            <div className="text-xs text-slate-500">
              {(c.key === 'availableAtomic' && available) || c.hint}
              {c.key === 'paidAtomic' && where && ` on ${where}`}
            </div>
          </div>
        ))}
      </div>
      {excess > 0n && (
        <p className="text-xs text-slate-600 dark:text-slate-400">
          {formatXlm(funding?.excessAtomic)} deposited beyond the budget is not spendable by this event.
        </p>
      )}

      <p data-testid="studio-xlm-note" className="text-xs text-slate-600 dark:text-slate-400">
        Events are funded and accounted in XLM, even when a guest chooses to receive USDC.
      </p>
      <details data-testid="studio-workings" className="st-more">
        <summary>Details</summary>
        {/* Shown once the server reports it: before funding (or while Horizon is unreachable) there is nothing to say. */}
        {funding?.float && (
          <div>
            <div className="text-xs text-slate-500">
              Operator float: network fees are paid from the same account as gifts, out of the operator&apos;s own XLM (updated about every 30 seconds)
            </div>
            <div data-testid="studio-fee-float" className="font-semibold text-slate-900 dark:text-slate-100">
              {formatXlm(funding.float.feeFloatAtomic)}
            </div>
            <div className="text-xs text-slate-500">Account reserve {formatXlm(funding.float.reserveAtomic)}</div>
          </div>
        )}

        <p data-testid="studio-trust-note" className="text-xs text-slate-600 dark:text-slate-400">
          {network === 'simulated' ? 'The local simulation' : (where ?? 'The ledger')} confirms deposits and payouts, each with a
          transaction hash. NovaGift&apos;s database enforces reservations and this event&apos;s spending cap.
        </p>
      </details>
    </section>
  );
}
