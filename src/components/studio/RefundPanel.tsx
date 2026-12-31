import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { amountNowRefundable, refundableAtomic, refundUnspent, type Funding, type Payout, type PayoutStatus } from '@/api/funding.api';
import type { ProjectKind, ProjectStatus } from '@/api/projects.api';
import { errorText } from '@/api/http';
import { ApiError, isUnexplained } from '@/lib/api/errors';
import { ledgerName, type NamedLedger } from '@/lib/ledgerName';
import { canTakeBack, pendingRefund } from '@/lib/refundStatus';
import { givenUpText, lookFirst } from '@/lib/payoutDelivery';
import { formatXlm } from '@/lib/stellarAmount';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { contradictsPage } from '@/lib/moneyFreshness';
import { RetryPayoutButton } from './RetryPayoutButton';

interface RefundPanelProps {
  projectId: string;
  kind: ProjectKind;
  status: ProjectStatus;
  funding: Funding | null;
  ownerWallet?: string | null;
  payouts: Payout[] | undefined;
  /** The ledger the refund is on, once the server has named it: until then the panel names none. */
  network?: NamedLedger;
  onRefunded: (funding?: Funding) => void;
  /** Beside the closed tickets, show the amount only while the matching button is on the page. */
  hintTarget?: HTMLElement | null;
}

// A refund leaves the event's budget as soon as it is queued, so it reads "on its way" until confirmed.
// The local simulation is named in each: nothing simulated is presented as real.
const statusText = (network: NamedLedger): Record<PayoutStatus, string> => {
  const where = ledgerName(network);
  return {
    queued: `on its way, queued to be sent${network === 'simulated' ? ` on ${where}` : ''}`,
    submitted: `on its way, waiting ${where ? `for ${where} to confirm` : 'to be confirmed'}`,
    confirmed: `confirmed${where ? ` on ${where}` : ''}`,
    failed: 'did not go through. The XLM is still held for you; Try again sends it',
  };
};
// A refund that was signed may still reach the ledger, or may already have: never say it did not go through, or that it is still held.
const signedFailedText = (network: NamedLedger) => {
  const where = ledgerName(network) ?? 'the ledger';
  return `could not be confirmed yet. It may already have reached your wallet; Try again asks ${where} first and sends it again only if ${where} says that it was not made. ${lookFirst('REFUND')}`;
};

const NOTHING_LEFT = 'There is now nothing to take back, so nothing was taken back.';
const CHANGED = 'The amount you can take back has changed, so nothing was taken back. Check the amount and try again.';
const UNCLEAR = 'We could not confirm whether the funds were taken back. Check for a new refund before trying again.';

/** No answer at all, or a server failure that names no reason: the request may or may not have been carried out. */
const unclear = (error: unknown): boolean => !(error instanceof ApiError) || error.isNetworkError || isUnexplained(error);

/** The amount in the open confirmation: fixed when it opened, and exactly what a press on it sends. */
type Review = { atomic: bigint; /** What the confirmation showed before the server said the amount had changed. */ was: bigint | null };

/**
 * "Take back unspent funds": returns everything not paid and not held for a
 * claim to the owner's wallet. The API allows it for a STANDARD project, or a
 * QR event once it has ended, and only when there is something to return.
 *
 * The sender confirms an amount, and that amount is what is asked for: the confirmation keeps the figure it
 * opened with (the page's figures may refresh underneath), the request carries it, and the server takes back
 * exactly that or nothing. When the server says the amount changed, its new amount is shown for another
 * confirmation; it is never sent without that press.
 */
export function RefundPanel(props: RefundPanelProps) {
  // The pages reuse one panel when the host moves from one project straight to another: an open confirmation, a
  // request on its way and its messages are one project's, so the panel starts afresh for each (review P6).
  return <ProjectRefundPanel key={props.projectId} {...props} />;
}

function ProjectRefundPanel({ projectId, kind, status, funding, ownerWallet, payouts, network, onRefunded, hintTarget }: RefundPanelProps) {
  const takeBack = useRef<HTMLButtonElement>(null);
  const [review, setReview] = useState<Review | null>(null);
  const { busy, run } = useSingleFlight();
  const [error, setError] = useState<string | null>(null);
  const [requested, setRequested] = useState<Payout | null>(null);

  const amount = funding ? refundableAtomic(funding) : 0n;
  // Payouts are newest first. A cached list from before this request cannot tell us its outcome.
  const refunds = payouts?.filter(p => p.kind === 'REFUND') ?? [];
  if (requested && !refunds.some(p => p.id === requested.id)) refunds.unshift(requested);
  const inProgress = pendingRefund(refunds);
  const latest = inProgress ?? refunds[0];
  const givenUp = latest && givenUpText(latest, ledgerName(network));
  const allowed = canTakeBack({ kind, status, funding, payouts: refunds });
  if (!allowed && !latest) return null;

  const refund = (reviewed: bigint) =>
    run(async () => {
      setError(null);
      try {
        const result = await refundUnspent(projectId, reviewed);
        setRequested(result.payout);
        setReview(null);
        onRefunded(result.funding);
      } catch (err) {
        const now = amountNowRefundable(err);
        if (now !== undefined) {
          // The server took nothing back. Its amount is shown for another confirmation; the page reads its figures again.
          if (now !== null && now > 0n) setReview({ atomic: now, was: reviewed });
          else {
            setReview(null);
            setError(now === null ? CHANGED : NOTHING_LEFT);
          }
          onRefunded();
          return;
        }
        if (unclear(err)) {
          // It may have been carried out: no second request from an open confirmation. The payouts are read again,
          // and a refund on its way shows here (and then offers no second Take back).
          setReview(null);
          setError(UNCLEAR);
          onRefunded();
          return;
        }
        setError(errorText(err));
        // Refused for a reason in the data (for example nothing is left to take back: it was taken back on another
        // device): this page's figures were behind, so read them again at once and show the result.
        if (contradictsPage(err)) {
          setReview(null);
          onRefunded();
        }
      }
    });

  return (
    <section className="st-panel st-card space-y-3">
      <div className="st-label">TAKE BACK UNSPENT FUNDS</div>
      {allowed && !review && (
        <>
          <button
            ref={takeBack}
            type="button"
            data-testid="refund-unspent"
            onClick={() => {
              setError(null);
              setReview({ atomic: amount, was: null });
            }}
            className="st-btn"
          >
            Take back {formatXlm(amount)}
          </button>
          {hintTarget && !error && createPortal(
            <>
              You can take back {formatXlm(amount)} now.{' '}
              <button
                type="button"
                className="font-medium underline"
                onClick={() => {
                  takeBack.current?.scrollIntoView?.({ block: 'center' });
                  takeBack.current?.focus({ preventScroll: true });
                }}
              >
                Show me where
              </button>
            </>,
            hintTarget,
          )}
        </>
      )}
      {allowed && review && (
        <div role="alertdialog" aria-label="Take back unspent funds?" className="st-note-box space-y-2 text-sm">
          {review.was !== null && (
            <p data-testid="refund-amount-changed" role="alert" className="font-medium text-amber-800 dark:text-amber-300">
              The amount you can take back changed while you were reviewing it: it is now {formatXlm(review.atomic)}, not {formatXlm(review.was)}. Nothing
              was taken back.
            </p>
          )}
          <p>
            Send <strong>{formatXlm(review.atomic)}</strong> back to your wallet{' '}
            <span className="font-mono break-all">{ownerWallet ?? '(no owner wallet on record)'}</span>? This is everything
            not paid and not held for a guest&apos;s claim.
          </p>
          <div className="flex gap-2">
            <button type="button" data-testid="refund-confirm" onClick={() => refund(review.atomic)} disabled={busy} className="st-btn st-primary">
              {busy ? 'Requesting…' : `Send ${formatXlm(review.atomic)} back`}
            </button>
            <button type="button" onClick={() => setReview(null)} disabled={busy} className="st-btn">
              Cancel
            </button>
          </div>
        </div>
      )}
      {latest && (
        <p data-testid="refund-status" data-status={latest.status} role="status" className="text-sm text-slate-700 dark:text-slate-300">
          Refund of {formatXlm(latest.amountAtomic)}: {givenUp ? `not confirmed. ${givenUp}` : `${latest.status === 'failed' && latest.txHash ? signedFailedText(network) : (statusText(network)[latest.status] ?? latest.status)}.`}
          {latest.txHash && (
            <>
              {' '}
              Transaction{' '}
              {latest.explorerUrl ? (
                <a href={latest.explorerUrl} target="_blank" rel="noreferrer" className="font-mono underline break-all">
                  {latest.txHash}
                </a>
              ) : (
                <span className="font-mono break-all">{latest.txHash}</span>
              )}
            </>
          )}
        </p>
      )}
      {latest?.status === 'failed' && <RetryPayoutButton payout={latest} network={network} onRetried={onRefunded} testId="refund-retry" />}
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
    </section>
  );
}
