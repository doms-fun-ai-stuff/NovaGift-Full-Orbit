import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { fetchSentBoundGifts, type SentBoundGift } from '@/api/boundGift.api';
import { boundGiftStatus, recipientLabel } from '@/lib/boundGift';
import { formatExpiry, receiptFreshMs } from '@/lib/formatTime';
import { BoundGiftShare } from './BoundGiftShare';

interface BoundGiftInvitationProps {
  projectId: string | undefined;
  /** The wallet this gift is bound to: the record's gift for it is the one shown. */
  wallet: string;
  /** Whom the gift is for, as the form named it. */
  label: string;
  /** The amount with its asset ("3 XLM"). */
  amount: string;
  designName: string;
  studio: string | null;
  extra?: ReactNode;
  onAnother: () => void;
}

/**
 * Screen 2 of a gift to a wallet (rule G11; check B-3): what the sender sees once it is created. It says
 * "Invitation created", never that anything was sent or delivered: NovaGift cannot know whether the link reached
 * anyone. The link and the expiry are read from the sender's record, so coming back shows the same ones.
 *
 * It is shown for a gift that exists, whatever the public settings say now.
 */
export function BoundGiftInvitation({ projectId, wallet, label, amount, designName, studio, extra, onAnother }: BoundGiftInvitationProps) {
  const ofWallet = (gifts?: SentBoundGift[]) => gifts?.find((g) => g.wallet === wallet);
  const record = useQuery({
    queryKey: ['bound-gifts-sent', projectId],
    queryFn: () => fetchSentBoundGifts(projectId as string),
    enabled: !!projectId,
    retry: false,
    staleTime: ({ state }) => receiptFreshMs(ofWallet(state.data)?.expiresAt, state.dataUpdatedAt),
  });
  const gift = ofWallet(record.data) ?? null;
  const issued = gift?.status === 'ISSUED';
  const unread = record.isError || (record.isSuccess && (!gift || (issued && !gift.link)));
  const waiting = issued && !unread && !record.isStale;
  const recipient = gift ? recipientLabel({ wallet, recipientName: gift.name }) : label;

  return (
    <section className="nv-panel nv-form" aria-live="polite" data-testid="gift-invitation">
      <h2>Invitation created</h2>
      <p>
        <strong>{gift ? `${gift.amount} ${gift.assetCode}` : amount}</strong> in {designName}{' '}
        {waiting ? <>is paid and held for <strong>{recipient}</strong>. Only that wallet can open and collect it.</>
          : <>for <strong>{recipient}</strong>. {gift && !issued && `${boundGiftStatus(gift)}.`}</>}
      </p>
      {extra}
      {issued && !unread && (
        <p className="nv-muted">
          {record.isStale && 'Refresh the invitation to check whether you can still share it. '}
          <button type="button" className="nv-link" disabled={record.isFetching} onClick={() => void record.refetch()}>Refresh</button>
        </p>
      )}
      {waiting && gift?.link && <BoundGiftShare link={gift.link} />}
      {record.isPending && !!projectId && (
        <p className="nv-muted" role="status">
          Reading the link…
        </p>
      )}
      {unread && (
        <p className="nv-muted" data-testid="gift-invitation-unread" role="status">
          We could not check the invitation just now. Try again or open the gift in Studio.{' '}
          <button type="button" className="nv-link" onClick={() => void record.refetch()}>
            Try again
          </button>
        </p>
      )}
      {waiting && gift?.expiresAt && (
        <p className="nv-muted" data-testid="gift-invitation-expiry">
          It expires {formatExpiry(gift.expiresAt)}. If the gift is not collected by then, it does not come back to you by itself: you take it back in Studio.
        </p>
      )}
      {studio && (
        <Link className="nv-button secondary" to={studio} data-testid="gift-studio-link">
          Watch it in Studio <ExternalLink size={15} />
        </Link>
      )}
      <button type="button" className="nv-link" onClick={onAnother}>
        Send another gift
      </button>
    </section>
  );
}
