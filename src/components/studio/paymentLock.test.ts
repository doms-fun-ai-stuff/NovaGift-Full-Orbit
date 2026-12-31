/**
 * The stand-in lease of paymentLock, used only where the browser has no Web Locks API (fourth review, B1).
 *
 * A holder that was suspended long enough to look dead can find that another tab took the lease over. It must
 * not write its heartbeat over that tab's lease, and it must be able to tell that it lost the lease, so that it
 * neither asks the wallet nor submits. jsdom has no navigator.locks, so these run on the lease.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeLocks } from '@/test/fakeLocks';
import { forgetPaymentLocksForTest, paymentLockLost, withPaymentLock } from './paymentLock';

const NAME = 'novagift.pay.proj_1.GWALLET';
const stored = () => JSON.parse(localStorage.getItem(NAME) ?? 'null') as { id: string; at: number } | null;
const successor = () => localStorage.setItem(NAME, JSON.stringify({ id: 'successor-tab', at: Date.now() }));

/** A press that holds the lock until `end()`. */
function holding() {
  let end!: () => void;
  const done = withPaymentLock('proj_1', 'GWALLET', () => new Promise<void>((resolve) => (end = resolve)));
  return { end, done };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  forgetPaymentLocksForTest();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the lease that stands in for the Web Locks API (review R4F B1)', () => {
  it('while the stored lease is this tab\'s own, the heartbeat renews it and the lease is not lost', async () => {
    const press = holding();
    const mine = stored()!;
    await vi.advanceTimersByTimeAsync(2_100);
    expect(stored()!.id).toBe(mine.id);
    expect(stored()!.at, 'renewed').toBeGreaterThan(mine.at);
    expect(paymentLockLost('proj_1', 'GWALLET')).toBe(false);
    press.end();
    await press.done;
    expect(stored(), 'removed when the press ends').toBeNull();
  });

  it("a holder that was suspended does not write its heartbeat over the lease of the tab that took over, and knows it lost the lease", async () => {
    const press = holding();
    const mine = stored()!.id;
    successor(); // this tab looked dead for 90 seconds; another tab took the lease and is paying
    await vi.advanceTimersByTimeAsync(6_500); // this tab wakes up: three heartbeats are due
    expect(stored()!.id, "the successor's lease is left alone").toBe('successor-tab');
    expect(stored()!.id).not.toBe(mine);
    expect(paymentLockLost('proj_1', 'GWALLET')).toBe(true);
    press.end();
    await press.done;
    expect(stored()!.id, "ending the press does not remove the successor's lease either").toBe('successor-tab');
  });

  it('the successor has finished and removed its lease: the resumed holder does not put its own back, and still knows it lost it', async () => {
    const press = holding();
    successor();
    localStorage.removeItem(NAME); // the other tab paid and is done
    await vi.advanceTimersByTimeAsync(6_500);
    expect(stored(), 'no lease is written by a tab that lost it').toBeNull();
    expect(paymentLockLost('proj_1', 'GWALLET')).toBe(true);
    press.end();
    await press.done;
  });

  it('a lease that grew old while its own tab was suspended, and that nobody took, is still its own: renewed, not lost', async () => {
    const press = holding();
    const mine = stored()!.id;
    localStorage.setItem(NAME, JSON.stringify({ id: mine, at: Date.now() - 120_000 }));
    expect(paymentLockLost('proj_1', 'GWALLET')).toBe(false);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(stored()!.id).toBe(mine);
    expect(Date.now() - stored()!.at).toBeLessThan(1_000);
    press.end();
    await press.done;
  });

  it('where storage cannot be written at all, only this tab is guarded, as before: the press is not called lost', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    const press = holding();
    expect(stored()).toBeNull();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(paymentLockLost('proj_1', 'GWALLET')).toBe(false);
    press.end();
    await press.done;
  });

  it('nothing is lost for a project and wallet this tab holds no lock for, or where the browser has its own locks', async () => {
    expect(paymentLockLost('proj_1', 'GWALLET')).toBe(false);
    const locks = installFakeLocks();
    try {
      const press = holding();
      await vi.advanceTimersByTimeAsync(0);
      expect(stored(), 'no lease is used beside the Web Locks API').toBeNull();
      expect(paymentLockLost('proj_1', 'GWALLET')).toBe(false);
      press.end();
      await press.done;
    } finally {
      locks.uninstall();
    }
  });
});
