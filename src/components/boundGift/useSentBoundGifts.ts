import { useQuery } from '@tanstack/react-query';
import { fetchSentBoundGifts, type SentBoundGift } from '@/api/boundGift.api';
import type { ProjectDetail } from '@/api/projects.api';
import { isBoundTo } from '@/lib/boundGift';

/** How often the record is read again while something in it can still change by itself (a collection, a payment, a reply). */
const LOOK_AGAIN_MS = 30_000;

/** True while the record can still change without the sender doing anything. */
const unsettled = (gift: SentBoundGift) => gift.status === 'ISSUED' || (gift.status === 'REDEEMED' && !gift.reply);

/**
 * The sender's record of a project's sent gifts to a wallet, read once for everything on the page that shows it
 * (the record itself and the recipients list: one answer, so one status in both). Asks nothing for a project
 * without such a gift.
 */
export function useSentBoundGifts(project: ProjectDetail) {
  const sent = project.recipients.filter((r) => isBoundTo(r) && r.status !== 'draft');
  // Read again whenever the page's own reading of these recipients changes (a collection, an expiry, a payment).
  const stamp = sent.map((r) => `${r.id}:${r.status}:${r.gift?.payout?.status ?? ''}`).join('|');
  const record = useQuery({
    queryKey: ['bound-gifts-sent', project.id, stamp],
    queryFn: () => fetchSentBoundGifts(project.id),
    enabled: sent.length > 0,
    retry: false,
    placeholderData: (previous) => previous,
    refetchOnWindowFocus: true,
    refetchInterval: (query) => (query.state.data?.some(unsettled) ? LOOK_AGAIN_MS : false),
  });
  return { sent, record };
}
