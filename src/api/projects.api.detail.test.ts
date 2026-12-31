import { describe, it, expect } from 'vitest';
import { makeFunding } from '@/test/apiMocks';
import { qrEventStats } from './projects.api';

// Two tickets of 3 XLM. Nothing here depends on the browser's clock: the event's end time is far in the future.
const event = { amountAtomic: '30000000', generated: 2, redeemed: 2, endAt: '2099-12-31T00:00:00Z' };

describe('qrEventStats (project page)', () => {
  it('counts a gift as delivered only once its payout is confirmed', () => {
    // Both guests claimed; one payout (3 XLM) has confirmed on the ledger.
    expect(qrEventStats(event, makeFunding({ funded: 6, paid: 3, reserved: 3 }), 0, 'active')).toEqual({ opened: 1, pending: 1, expired: 0 });
  });

  it('once the server says the event takes no claims, unclaimed tickets expire but unconfirmed payouts stay pending', () => {
    expect(qrEventStats({ ...event, redeemed: 1 }, makeFunding({ funded: 6, paid: 0, reserved: 3 }), 0, 'redemption-only')).toEqual({
      opened: 0,
      pending: 1,
      expired: 1,
    });
  });

  it('a ticket held by a valid saved spot stays pending after the end, and the browser clock is not consulted', () => {
    // endAt is in the future here, yet the server (whose clock the simulator moved) says the event is closed.
    expect(qrEventStats({ ...event, redeemed: 0 }, makeFunding({ funded: 6, reserved: 3 }), 1, 'redemption-only')).toEqual({
      opened: 0,
      pending: 1,
      expired: 1,
    });
    expect(qrEventStats({ ...event, redeemed: 0 }, makeFunding({ funded: 6, reserved: 3 }), 1, 'grace')).toEqual({ opened: 0, pending: 2, expired: 0 });
  });
});
