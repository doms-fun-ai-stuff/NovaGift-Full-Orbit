import type { Payout, PayoutStatus } from '@/api/funding.api';
import { formatXlm } from '@/lib/stellarAmount';
import { shortAddress } from '@/lib/stellarAddress';
import { ledgerName, type NamedLedger } from '@/lib/ledgerName';
import { deliveryNote, fallbackText, fellBackToXlm, givenUpText, lookFirst } from '@/lib/payoutDelivery';
import type { MoneyFreshness as Freshness } from '@/lib/moneyFreshness';
import { MoneyFreshness } from './MoneyFreshness';
import { RetryPayoutButton } from './RetryPayoutButton';

const STATUS: Record<PayoutStatus, { label: string; style: string }> = {
  queued: { label: 'Queued', style: 'st-tone-info' },
  submitted: { label: 'Signed, being sent', style: 'st-tone-info' },
  confirmed: { label: 'Confirmed', style: 'st-tone-ok' },
  failed: { label: 'Not confirmed', style: 'st-tone-bad' },
};

const KIND_LABEL: Record<string, string> = { QR: 'Ticket', PASS: 'Saved spot', GIFT: 'Gift', REFUND: 'Refund to you' };

// A status this page does not know yet still renders, rather than breaking the list.
const statusOf = (status: string) =>
  STATUS[status as PayoutStatus] ?? { label: status, style: '' };

interface PayoutsListProps {
  payouts: Payout[] | undefined;
  /** The ledger they are on, once the server has named it: until then the list names none. */
  network?: NamedLedger;
  /** Refetch after a failed payout is sent again. */
  onRetried: () => void;
  /** When the list was read, and whether it may be out of date. */
  freshness?: Freshness;
  /** What an empty list says, where the page knows that no guest can claim any more. */
  none?: string;
}

/** Every payout this event has queued, with the ledger proof once confirmed and a way to retry a failed one. */
export function PayoutsList({ payouts, network, onRetried, freshness, none = 'No payouts yet. They appear here as guests claim.' }: PayoutsListProps) {
  const where = ledgerName(network) ?? 'the ledger';
  return (
    <section className="st-panel st-card">
      <div className="st-label mb-3">PAYOUTS</div>
      <div className="mb-3 empty:hidden">
        <MoneyFreshness freshness={freshness} />
      </div>
      {!payouts?.length ? (
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {payouts ? none : 'Loading payouts…'}
        </p>
      ) : (
        <ul className="divide-y divide-slate-200 dark:divide-slate-700">
          {payouts.map((p) => (
            <li
              key={p.id}
              data-testid="payout-row"
              data-status={p.status}
              className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
            >
              <span className="text-slate-900 dark:text-slate-100">
                {formatXlm(p.amountAtomic)} to <span className="font-mono">{shortAddress(p.destination)}</span>
                <span className="text-slate-500"> · {KIND_LABEL[p.kind] ?? p.kind}</span>
                {deliveryNote(p) && (
                  <span
                    data-testid="payout-delivered"
                    title={fellBackToXlm(p) ? fallbackText(p.fallbackReason) : undefined}
                    className="text-slate-700 dark:text-slate-300"
                  >
                    {' '}
                    · {deliveryNote(p)}
                  </span>
                )}
              </span>
              <span className="flex items-center gap-3">
                <span className={`st-status ${statusOf(p.status).style}`}>
                  {statusOf(p.status).label}
                </span>
                {p.txHash &&
                  (p.explorerUrl ? (
                    <a href={p.explorerUrl} target="_blank" rel="noreferrer" className="font-mono text-xs text-sky-600 hover:underline">
                      {shortAddress(p.txHash, 6)}
                    </a>
                  ) : (
                    <span className="font-mono text-xs text-slate-500">{shortAddress(p.txHash, 6)}</span>
                  ))}
              </span>
              {p.status === 'failed' && (
                <span className="basis-full flex flex-wrap items-center justify-end gap-2 text-xs text-red-700 dark:text-red-300">
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {/* A signed payment may already have landed: never "still held" (round 6, O1). Without a hash nothing was sent. */}
                    {p.txHash
                      ? `This payment could not be confirmed yet. It may already have reached ${p.kind === 'REFUND' ? 'your wallet' : "the guest's wallet"}; Try again asks ${where} first and sends it again only if ${where} says that it was not made. ${lookFirst(p.kind)}.`
                      : (givenUpText(p, ledgerName(network)) ?? 'The payment did not go through; the XLM is still held for it.')}
                  </span>
                  <RetryPayoutButton payout={p} network={network} onRetried={onRetried} />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
