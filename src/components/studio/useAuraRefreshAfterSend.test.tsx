import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fetchPayouts, type Payout } from '@/api/funding.api';
import { AURA_QUERY_KEY } from '@/hooks/useAura';
import { confirmedPayout, makePayout } from '@/test/apiMocks';
import { SENT_GIFT_POLL_MS, useAuraRefreshAfterSend } from './useAuraRefreshAfterSend';
import { AURA_SETTLE_MS } from './useAuraRefreshOnPayout';

vi.mock('@/api/funding.api', async (original) => ({ ...(await original<typeof import('@/api/funding.api')>()), fetchPayouts: vi.fn() }));
const answer = (payouts: Payout[]) => vi.mocked(fetchPayouts).mockResolvedValue(payouts);

function setup(projectId: string | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(({ id }) => useAuraRefreshAfterSend(id), { wrapper, initialProps: { id: projectId } });
  const refreshes = () => invalidate.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === AURA_QUERY_KEY[0]).length;
  return { ...hook, refreshes };
}
/** Time passes, and a moment more for an answer to reach the hook. */
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms + 50));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('useAuraRefreshAfterSend (a sender who stays on the front page)', () => {
  it('reads the sent gift\'s payout until it is confirmed, then refreshes the points at once and once more after the server cache, and stops reading', async () => {
    answer([]);
    const { refreshes } = setup('proj_gift');
    await pass(0);
    expect(fetchPayouts).toHaveBeenCalledWith('proj_gift');
    answer([makePayout()]); // collected, on its way
    await pass(SENT_GIFT_POLL_MS);
    expect(refreshes()).toBe(0);
    answer([confirmedPayout()]);
    await pass(SENT_GIFT_POLL_MS);
    expect(refreshes()).toBe(1);
    await pass(AURA_SETTLE_MS);
    expect(refreshes()).toBe(2);
    const reads = vi.mocked(fetchPayouts).mock.calls.length;
    await pass(10 * SENT_GIFT_POLL_MS);
    expect(vi.mocked(fetchPayouts).mock.calls.length).toBe(reads);
    expect(refreshes()).toBe(2);
  });

  it('reads nothing while no gift was sent, and stops when the sender starts another', async () => {
    answer([]);
    const { rerender } = setup(null);
    await pass(3 * SENT_GIFT_POLL_MS);
    expect(fetchPayouts).not.toHaveBeenCalled();
    rerender({ id: 'proj_gift' });
    await pass(0);
    expect(fetchPayouts).toHaveBeenCalledTimes(1);
    rerender({ id: null });
    await pass(3 * SENT_GIFT_POLL_MS);
    expect(fetchPayouts).toHaveBeenCalledTimes(1);
  });

  it('keeps trying after a read that failed, and says nothing', async () => {
    vi.mocked(fetchPayouts).mockRejectedValueOnce(new Error('offline'));
    const { refreshes } = setup('proj_gift');
    await pass(0);
    answer([]);
    await pass(SENT_GIFT_POLL_MS);
    answer([confirmedPayout()]);
    await pass(SENT_GIFT_POLL_MS);
    expect(refreshes()).toBe(1);
  });
});
