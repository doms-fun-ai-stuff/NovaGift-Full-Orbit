import { useState } from 'react';
import { retryPayout, retryRefusalOutcome, type Payout } from '@/api/funding.api';
import { errorCode, errorText } from '@/api/http';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { ledgerName, type NamedLedger } from '@/lib/ledgerName';

interface RetryPayoutButtonProps {
  payout: Payout;
  /** The ledger the payment is on, once the server has named it: until then the words name none. */
  network?: NamedLedger;
  /** Refetch the payouts (and funding) so the row shows its new status. */
  onRetried: () => void;
  testId?: string;
}

/**
 * "Try again" for a payout whose payment failed for good. The API checks the
 * ledger first, so a payment that had in fact landed is recorded, never resent.
 */
export function RetryPayoutButton({ payout, network, onRetried, testId = 'payout-retry' }: RetryPayoutButtonProps) {
  const ledger = ledgerName(network) ?? 'the ledger';
  const alreadyPaid = `It had already reached ${ledger}, so nothing was sent again; it is now recorded as paid.`;
  const said = {
    already_paid: alreadyPaid,
    checking: `Checking once more whether the earlier payment went through on ${ledger}. It is sent again only if ${ledger} says that it did not.`,
    queued: `Sending it again. The status updates when ${ledger} confirms.`,
  };
  const { busy, run } = useSingleFlight();
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);

  const retry = () =>
    run(async () => {
      setOutcome(null);
      try {
        const result = await retryPayout(payout.id);
        setOutcome({ ok: true, text: said[result] });
        onRetried();
      } catch (err) {
        // Someone (or another tab) already retried it, or it had been paid: show that instead of an error.
        if (errorCode(err) === 'job_not_failed') {
          setOutcome({
            ok: true,
            text: retryRefusalOutcome(err) === 'already_paid' ? alreadyPaid : errorText(err),
          });
          onRetried();
        } else {
          setOutcome({ ok: false, text: errorText(err) });
          // The page still shows the earlier failure: read the newer one.
          if (errorCode(err) === 'payout_changed') onRetried();
        }
      }
    });

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        data-testid={testId}
        onClick={retry}
        disabled={busy}
        className="st-btn st-small st-danger"
      >
        {busy ? 'Trying again…' : 'Try again'}
      </button>
      {outcome && (
        <span
          role={outcome.ok ? 'status' : 'alert'}
          data-testid={`${testId}-result`}
          className={`text-xs ${outcome.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}
        >
          {outcome.text}
        </span>
      )}
    </span>
  );
}
