import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AURA_QUERY_KEY } from '@/hooks/useAura';
import type { Payout, PayoutStatus } from '@/api/funding.api';

/** The server caches each wallet's Aura view for up to 15 seconds, so the second look comes just after that. */
export const AURA_SETTLE_MS = 16_000;

/**
 * Keeps the header's Aura Points in step with this page: when one of its gift
 * payouts turns confirmed, the Aura query is refreshed at once and once more
 * after the server's cache has expired, instead of waiting for the next poll.
 * Payouts already confirmed when the page loads were counted before.
 */
export function useAuraRefreshOnPayout(payouts: Payout[] | undefined): void {
  const queryClient = useQueryClient();
  const seen = useRef<Map<string, PayoutStatus> | null>(null);
  const later = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!payouts) return;
    const before = seen.current;
    seen.current = new Map(payouts.map((p) => [p.id, p.status]));
    if (!before) return;
    // Refunds return the host's own XLM; they earn no points.
    const newlyConfirmed = payouts.some((p) => p.kind !== 'REFUND' && p.status === 'confirmed' && before.get(p.id) !== 'confirmed');
    if (!newlyConfirmed) return;
    void queryClient.invalidateQueries({ queryKey: AURA_QUERY_KEY });
    if (later.current) clearTimeout(later.current);
    later.current = setTimeout(() => {
      later.current = null;
      void queryClient.invalidateQueries({ queryKey: AURA_QUERY_KEY });
    }, AURA_SETTLE_MS);
  }, [payouts, queryClient]);

  useEffect(
    () => () => {
      if (later.current) clearTimeout(later.current);
    },
    [],
  );
}
