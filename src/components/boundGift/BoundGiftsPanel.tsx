import { useState } from 'react';
import { cancelBoundGift, type SentBoundGift } from '@/api/boundGift.api';
import { pendingRefund, refundStatus } from '@/lib/refundStatus';
import { refundableAtomic, type Funding, type Payout } from '@/api/funding.api';
import { errorText } from '@/api/http';
import type { ProjectDetail } from '@/api/projects.api';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useNetworkName } from '@/hooks/useNetworkName';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { boundGiftStatus } from '@/lib/boundGift';
import type { NamedLedger } from '@/lib/ledgerName';
import { formatDateTime, formatExpiry } from '@/lib/formatTime';
import { formatXlm } from '@/lib/stellarAmount';
import { BoundGiftShare } from './BoundGiftShare';
import { useSentBoundGifts } from './useSentBoundGifts';
import './bound-gift.css';

/**
 * Where the amount of a gift that expired or was cancelled is now, as far as the project's funding says (hands-on
 * review, D5): the record must not say it can be taken back once it has been. These are the project's figures, so
 * the sentences speak of the project.
 */
function moneyAfter(funding: Funding | null | undefined, payouts: Payout[] | undefined, ledger: NamedLedger): string {
  const held = 'Its amount is no longer held.';
  if (!funding) return held;
  const refundable = refundableAtomic(funding);
  if (refundable > 0n && pendingRefund(payouts)) return `${held} Wait for the current refund to finish before asking for another.`;
  if (refundable > 0n) return `${held} This project has ${formatXlm(refundable)} that you can take back under Take back unspent funds.`;
  if (BigInt(funding.refundedAtomic) > 0n) return `${held} ${refundStatus(funding.refundedAtomic, payouts, ledger)}`;
  return held;
}

type RecordProps = {
  gift: SentBoundGift;
  username?: string;
  projectId: string;
  passId?: string;
  networkLabel: string;
  /** The ledger the server has named; null until it has. */
  ledger: NamedLedger;
  /** How many recipients the project has: the recipient of a gift is offered a thank-you only when it is the project's only gift. */
  recipients: number;
  funding: Funding | null | undefined;
  payouts?: Payout[];
  onChanged: () => void;
};

function Record({ gift, username, projectId, passId, networkLabel, ledger, recipients, funding, payouts, onChanged }: RecordProps) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useSingleFlight();
  const who = gift.name || 'this recipient';
  const amount = `${gift.amount} ${gift.assetCode}`;

  const cancel = () =>
    run(async () => {
      setError(null);
      try {
        await cancelBoundGift(projectId, passId as string);
      } catch (err) {
        setError(errorText(err));
      }
      // Cancelled, or refused because it was collected a moment ago: either way the page reads how it stands now.
      setAsking(false);
      onChanged();
    });

  return (
    <li data-testid="bound-record" data-status={gift.status} className="nv-bound-record">
      <p className="nv-bound-record-title">
        {gift.name || 'Gift to a wallet'} · {amount}
      </p>
      <p className="nv-bound-text">
        {username && <span data-testid="bound-record-username">Username at confirmation: {username} · </span>}
        Wallet, on {networkLabel}: <span data-testid="bound-record-wallet" className="nv-bound-mono break-all font-mono">{gift.wallet}</span>
      </p>
      <p>
        <span data-testid="bound-record-status" className="nv-bound-status">{boundGiftStatus(gift)}</span>
        {gift.status === 'REDEEMED' && gift.payout?.txHash && (
          <>
            {' · '}
            {gift.payout.explorerUrl ? (
              <a href={gift.payout.explorerUrl} target="_blank" rel="noreferrer" className="nv-bound-mono nv-bound-hash break-all font-mono">
                {gift.payout.txHash}
              </a>
            ) : (
              <span className="nv-bound-mono break-all font-mono">{gift.payout.txHash}</span>
            )}
          </>
        )}
      </p>
      <p data-testid="bound-record-expiry" className="nv-bound-muted">
        {gift.status === 'ISSUED' && `Expires ${formatExpiry(gift.expiresAt)}. Only this wallet can collect it until then.`}
        {gift.status === 'REDEEMED' && gift.redeemedAt && `Collected ${formatDateTime(gift.redeemedAt)}.`}
        {gift.status === 'EXPIRED' && `Expired ${formatExpiry(gift.expiresAt)}. ${moneyAfter(funding, payouts, ledger)}`}
        {gift.status === 'ENDED' && `You cancelled it before its expiry. ${moneyAfter(funding, payouts, ledger)}`}
      </p>
      {gift.link && gift.status === 'ISSUED' && <BoundGiftShare link={gift.link} />}
      {gift.link && gift.status === 'REDEEMED' && (
        <p className="nv-bound-muted">
          The recipient&apos;s link (it shows them their receipt): <span data-testid="bound-record-link" className="nv-bound-mono select-all break-all font-mono">{gift.link}</span>
        </p>
      )}
      {gift.reply ? (
        <div data-testid="bound-record-reply" className="nv-bound-reply">
          <p className="nv-bound-small">
            Thank-you from {who}, <time dateTime={gift.reply.createdAt}>{formatDateTime(gift.reply.createdAt)}</time>
          </p>
          <p dir="auto" className="nv-bound-reply-text whitespace-pre-wrap break-words">{gift.reply.text}</p>
        </div>
      ) : (
        gift.status === 'REDEEMED' &&
        // The server offers the recipient a thank-you only for a project's only gift (the rule of every personal
        // gift, emailed or to a wallet). The record promises nothing that cannot arrive (hands-on review, D2).
        (recipients === 1 ? (
          <p data-testid="bound-record-no-reply" className="nv-bound-muted">
            No thank-you yet. The recipient can write one, once, after the payment is confirmed.
          </p>
        ) : (
          <p data-testid="bound-record-reply-not-offered" className="nv-bound-muted">
            No thank-you can arrive for this gift: the recipient is offered one only when a project holds a single gift, and this project has {recipients}{' '}
            recipients.
          </p>
        ))
      )}
      {gift.status === 'ISSUED' && passId && !asking && (
        <button type="button" data-testid="bound-record-cancel" onClick={() => setAsking(true)} className="st-btn nv-bound-action">
          Cancel this gift
        </button>
      )}
      {gift.status === 'ISSUED' && passId && asking && (
        <div role="alertdialog" aria-label="Cancel this gift?" className="nv-bound-ask">
          <p>
            If you cancel, the {amount} will return to the project. The link stops working for {who}, who is not told. A gift that is already collected cannot be cancelled.
          </p>
          <div className="nv-bound-actions">
            <button type="button" data-testid="bound-record-cancel-confirm" onClick={cancel} disabled={busy} className="st-btn nv-bound-action nv-bound-go">
              {busy ? 'Cancelling…' : 'Cancel the gift'}
            </button>
            <button type="button" onClick={() => setAsking(false)} disabled={busy} className="st-btn nv-bound-action">
              Keep it
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="nv-bound-problem">
          {error}
        </p>
      )}
    </li>
  );
}

/**
 * The sender's record of a project's gifts to a wallet (feature 04): each gift's recipient, wallet, state and
 * expiry, the link with its share actions while it waits, the payment, the thank-you when it arrives, and Cancel
 * for a gift that is not collected (the existing release route). Taking the money back stays where it is on the
 * page: Take back unspent funds.
 *
 * Shown for gifts that exist, read with the sender's session. Of the public settings it takes the network's name and
 * nothing else: switching new gifts to a wallet off does not hide, or lock, the ones already made.
 */
export function BoundGiftsPanel({ project, funding, payouts, onChanged, usernames }: { payouts?: Payout[]; usernames?: ReadonlyMap<string, string>; project: ProjectDetail; funding?: Funding | null; onChanged: () => void }) {
  const network = useNetworkName();
  const { network: ledger } = useAppSettings();
  const { sent, record } = useSentBoundGifts(project);
  if (sent.length === 0) return null;
  const passOf = (recipientId: string | null) => sent.find((r) => r.id === recipientId)?.passId;
  const changed = () => {
    void record.refetch();
    onChanged();
  };

  return (
    <section data-testid="bound-records" className="nv-bound-records">
      <div className="nv-bound-records-head">
        <div className="nv-bound-eyebrow">GIFTS TO A WALLET</div>
        <button type="button" data-testid="bound-records-refresh" onClick={() => void record.refetch()} disabled={record.isFetching} className="nv-bound-refresh">
          {record.isFetching ? 'Reading…' : 'Refresh'}
        </button>
      </div>
      {record.isError && !record.data && (
        <p data-testid="bound-records-unread" role="status" className="nv-bound-text">
          The record of these gifts could not be read just now. Nothing about the gifts has changed; press Refresh to read it again.
        </p>
      )}
      {record.data && (
        <ul className="nv-bound-list">
          {record.data.map((gift) => (
            <Record
              key={gift.recipientId ?? gift.link ?? gift.wallet}
              gift={gift}
              username={sent.some(r => r.id === gift.recipientId && r.wallet === gift.wallet && r.boundNetwork === gift.network)
                ? usernames?.get(gift.recipientId ?? '') : undefined}
              projectId={project.id}
              passId={passOf(gift.recipientId)}
              networkLabel={network.label}
              ledger={ledger}
              recipients={project.recipients.length}
              funding={funding}
              payouts={payouts}
              onChanged={changed}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
