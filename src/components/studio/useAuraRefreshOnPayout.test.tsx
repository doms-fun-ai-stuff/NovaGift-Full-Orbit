import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Payout } from '@/api/funding.api';
import { AURA_QUERY_KEY } from '@/hooks/useAura';
import { confirmedPayout, HOST, makePayout } from '@/test/apiMocks';
import { AURA_SETTLE_MS, useAuraRefreshOnPayout } from './useAuraRefreshOnPayout';

function setup(initial: Payout[] | undefined) {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(({ payouts }) => useAuraRefreshOnPayout(payouts), { wrapper, initialProps: { payouts: initial } });
  const auraCalls = () => invalidate.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === AURA_QUERY_KEY[0]).length;
  return { ...hook, auraCalls };
}

describe('useAuraRefreshOnPayout', () => {
  afterEach(() => vi.useRealTimers());

  it('refreshes the Aura Points when a gift payout turns confirmed, then once more after the server cache', () => {
    vi.useFakeTimers();
    const { rerender, auraCalls } = setup([makePayout()]);
    expect(auraCalls()).toBe(0);

    rerender({ payouts: [confirmedPayout()] });
    expect(auraCalls()).toBe(1);
    vi.advanceTimersByTime(AURA_SETTLE_MS - 1);
    expect(auraCalls()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(auraCalls()).toBe(2);
    expect(AURA_SETTLE_MS).toBeGreaterThan(15_000);
  });

  it('does nothing for payouts that were already confirmed when the page loaded, or for refunds', () => {
    vi.useFakeTimers();
    const refund = (status: Payout['status']) => makePayout({ id: 'job_r', kind: 'REFUND', destination: HOST, status });
    const { rerender, auraCalls } = setup(undefined);
    rerender({ payouts: [confirmedPayout(), refund('queued')] });
    rerender({ payouts: [confirmedPayout(), refund('confirmed')] });
    vi.advanceTimersByTime(AURA_SETTLE_MS);
    expect(auraCalls()).toBe(0);
  });

  it('counts a payout that appears already confirmed between two polls', () => {
    const { rerender, auraCalls } = setup([]);
    rerender({ payouts: [confirmedPayout({ id: 'job_new' })] });
    expect(auraCalls()).toBe(1);
  });

  it('cancels the later refresh when the page closes', () => {
    vi.useFakeTimers();
    const { rerender, unmount, auraCalls } = setup([makePayout()]);
    rerender({ payouts: [confirmedPayout()] });
    unmount();
    vi.advanceTimersByTime(AURA_SETTLE_MS * 2);
    expect(auraCalls()).toBe(1);
  });
});
