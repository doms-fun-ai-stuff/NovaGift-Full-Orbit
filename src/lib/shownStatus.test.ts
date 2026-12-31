import { describe, expect, it } from 'vitest';
import { shownStatus } from './shownStatus';

const stats = (opened: number, pending: number, expired: number) => ({ opened, pending, expired });

// Walk 3.8 and 1.9: "Active" for ever although every gift was collected, "Draft" although it was paid.
describe('the one word a host reads for a project', () => {
  it('a gift project is Active while a gift waits, and Ended once none does', () => {
    const gifts = (s: ReturnType<typeof stats>) => shownStatus({ kind: 'STANDARD', status: 'ACTIVE', stats: s });
    expect(gifts(stats(1, 1, 0))).toBe('ACTIVE');
    expect(gifts(stats(2, 0, 0))).toBe('ENDED');
    expect(gifts(stats(1, 0, 1))).toBe('ENDED');
    expect(gifts(stats(0, 0, 0))).toBe('ACTIVE'); // nothing is known about its gifts
  });

  it('an event is Closed once it takes no new claims, and Ended only when the host ended it', () => {
    const event = (windowStatus: string | null, status: 'ACTIVE' | 'ENDED' = 'ACTIVE') => shownStatus({ kind: 'QR_EVENT', status, stats: stats(1, 0, 1), windowStatus });
    for (const open of ['upcoming', 'active', 'grace', null]) expect(event(open)).toBe('ACTIVE');
    for (const over of ['redemption-only', 'ended']) expect(event(over)).toBe('CLOSED');
    expect(event('ended', 'ENDED')).toBe('ENDED');
  });

  it('before it is sent or activated its money decides, when the server told about it', () => {
    const draft = (status: 'DRAFT' | 'FUNDED', paidFor?: boolean) => shownStatus({ kind: 'STANDARD', status, paidFor, stats: stats(0, 2, 0) });
    expect([draft('DRAFT', true), draft('DRAFT', false), draft('FUNDED', false), draft('FUNDED')]).toEqual(['FUNDED', 'DRAFT', 'DRAFT', 'FUNDED']);
  });
});
