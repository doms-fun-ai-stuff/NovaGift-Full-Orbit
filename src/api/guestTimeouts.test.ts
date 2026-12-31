import { afterEach, describe, expect, it, vi } from 'vitest';
import { GUEST_A, mockApi } from '@/test/apiMocks';
import { fetchPass, redeemPass } from './guest.api';

type WithTimeout = { timeout?: (ms: number) => AbortSignal };

describe('the pass redemption and the read of a pass have a time limit', () => {
  const original = (AbortSignal as WithTimeout).timeout;
  afterEach(() => {
    (AbortSignal as WithTimeout).timeout = original;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('20 seconds for the redemption and 15 for the read, like the ticket claim and the ticket read; each request carries its own limit', async () => {
    const limits: number[] = [];
    const signals: AbortSignal[] = [];
    (AbortSignal as WithTimeout).timeout = (ms: number) => {
      const signal = new AbortController().signal;
      limits.push(ms);
      signals.push(signal);
      return signal;
    };
    const api = mockApi({
      'POST /api/qr/passes/tok/redeem': { body: { success: true, amount: '3', assetCode: 'XLM' } },
      'GET /api/qr/passes/tok': { body: { status: 'ISSUED', amount: '3', assetCode: 'XLM', walletAddress: null } },
    });
    await redeemPass('tok', GUEST_A);
    await fetchPass('tok');
    expect(limits).toEqual([20_000, 15_000]);
    const sent = api.mock.calls.map(([, init]) => init?.signal);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(signals[0]);
    expect(sent[1]).toBe(signals[1]);
  });

  // A second review: `AbortSignal.timeout?.(ms)` gave a browser without it no limit at all.
  it('a browser without AbortSignal.timeout has the same limits from a timer: each request is ended at its limit, not before', async () => {
    (AbortSignal as WithTimeout).timeout = undefined;
    vi.useFakeTimers();
    const api = mockApi({
      'POST /api/qr/passes/tok/redeem': { body: { success: true, amount: '3', assetCode: 'XLM' } },
      'GET /api/qr/passes/tok': { body: { status: 'ISSUED', amount: '3', assetCode: 'XLM', walletAddress: null } },
    });
    // Each request reaches fetch before its first await, so its signal is there to look at; the mock answers whatever the signal does.
    const redemption = redeemPass('tok', GUEST_A);
    const read = fetchPass('tok');
    const [redeemSignal, readSignal] = api.mock.calls.map(([, init]) => init?.signal);
    expect(api.mock.calls).toHaveLength(2);
    expect(readSignal).not.toBe(redeemSignal);

    vi.advanceTimersByTime(14_999);
    expect(readSignal?.aborted).toBe(false);
    expect(redeemSignal?.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(readSignal?.aborted, 'the read: 15 seconds').toBe(true);
    expect((readSignal?.reason as { name?: string } | undefined)?.name).toBe('TimeoutError');
    expect(redeemSignal?.aborted).toBe(false);
    vi.advanceTimersByTime(4_999);
    expect(redeemSignal?.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(redeemSignal?.aborted, 'the redemption: 20 seconds').toBe(true);
    expect((redeemSignal?.reason as { name?: string } | undefined)?.name).toBe('TimeoutError');

    vi.useRealTimers();
    await Promise.all([redemption, read]);
  });
});
