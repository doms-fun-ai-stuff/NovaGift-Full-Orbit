import { useQuery } from '@tanstack/react-query';
import { fetchPayouts } from '@/api/funding.api';
import { useAuraRefreshOnPayout } from './useAuraRefreshOnPayout';

/** How often the front page looks whether the gift it just sent has been paid. */
export const SENT_GIFT_POLL_MS = 10_000;

/**
 * The project page's refresh (useAuraRefreshOnPayout) for a page that shows a sent gift but not its payouts: while
 * `projectId` is given and the tab is visible, the gift's payouts are read until one is confirmed. It only reads;
 * under a key of its own, so that it never fills the project page's money figures.
 */
export function useAuraRefreshAfterSend(projectId: string | null | undefined): void {
  const { data } = useQuery({
    queryKey: ['sent-gift-payouts', projectId],
    queryFn: () => fetchPayouts(projectId as string),
    enabled: !!projectId,
    refetchInterval: (query) => (query.state.data?.some((payout) => payout.status === 'confirmed') ? false : SENT_GIFT_POLL_MS),
  });
  useAuraRefreshOnPayout(data);
}
