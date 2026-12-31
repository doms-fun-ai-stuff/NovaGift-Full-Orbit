import { describe, it, expect } from 'vitest';
import type { PayoutStatus } from '@/api/funding.api';
import { confirmedPayout, makeFunding, makePayout } from '@/test/apiMocks';
import { moneyPace, needsLiveMoney, totalsMatchRows } from './liveMoney';

const refund = (status: PayoutStatus) => makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, status });

describe('needsLiveMoney', () => {
  it('polls while funds are available or reserved', () => {
    expect(needsLiveMoney('ACTIVE', makeFunding({ funded: 6 }), [])).toBe(true);
    expect(needsLiveMoney('ACTIVE', makeFunding({ funded: 6, paid: 3, reserved: 3 }), [confirmedPayout()])).toBe(true);
  });

  it('polls while any payout is still queued or submitted', () => {
    const allClaimed = makeFunding({ funded: 6, paid: 6 });
    expect(needsLiveMoney('ACTIVE', allClaimed, [confirmedPayout(), makePayout({ status: 'submitted' })])).toBe(true);
  });

  it('stops once nothing is reserved or available and every payout is settled', () => {
    const allPaid = makeFunding({ funded: 6, paid: 6 });
    expect(needsLiveMoney('ACTIVE', allPaid, [confirmedPayout(), confirmedPayout({ id: 'job_2', status: 'failed' })])).toBe(false);
    expect(needsLiveMoney('DRAFT', makeFunding({ funded: 0 }), [])).toBe(false);
  });

  it('keeps polling an ended event while a payout or refund is on its way, and stops once it settles', () => {
    // The refund is sent after End, so its confirmation arrives after the event has ended.
    expect(needsLiveMoney('ENDED', makeFunding({ funded: 6, refunded: 6 }), [refund('queued')])).toBe(true);
    expect(needsLiveMoney('ENDED', makeFunding({ funded: 6, refunded: 6 }), [refund('confirmed')])).toBe(false);
    expect(needsLiveMoney('ENDED', makeFunding({ funded: 6 }), [])).toBe(false);
  });

  it('stops when funding is unknown and nothing is on its way', () => {
    expect(needsLiveMoney('ACTIVE', null, [])).toBe(false);
  });
});

describe('totalsMatchRows', () => {
  const tookBack = makeFunding({ funded: 6, paid: 3, refunded: 3 });

  // The server adds a refund to "Refunds requested" in the step that queues it, and never takes it off again.
  it.each(['queued', 'submitted', 'confirmed', 'failed'] as const)('a refund that is %s belongs to Refunds requested', (status) => {
    expect(totalsMatchRows(tookBack, [refund(status), confirmedPayout()])).toBe(true);
    expect(totalsMatchRows(makeFunding({ funded: 6, paid: 3 }), [refund(status), confirmedPayout()]), 'in the list, not in the total yet').toBe(false);
  });

  it('a refund in the total that the list does not have yet is a disagreement, also before any list was read', () => {
    expect(totalsMatchRows(tookBack, [confirmedPayout()])).toBe(false);
    expect(totalsMatchRows(tookBack, undefined)).toBe(false);
  });

  it('a gift belongs to Paid once it is confirmed, and a refund never does', () => {
    expect(totalsMatchRows(makeFunding({ funded: 6, paid: 3 }), [confirmedPayout(), makePayout({ id: 'job_2' })])).toBe(true);
    expect(totalsMatchRows(makeFunding({ funded: 6, paid: 6 }), [confirmedPayout(), makePayout({ id: 'job_2' })])).toBe(false);
    expect(totalsMatchRows(makeFunding({ funded: 6, paid: 6 }), [confirmedPayout(), refund('confirmed')])).toBe(false);
  });
});

describe('moneyPace', () => {
  const ended = (...rows: ReturnType<typeof makePayout>[]) => moneyPace('ENDED', makeFunding({ funded: 6, paid: 3, refunded: 3 }), [...rows, confirmedPayout()]);

  it('an ended event is final only once its refund is in the list and confirmed', () => {
    expect(ended(), 'in the total, not in the list yet').toBe('live');
    expect(ended(refund('queued'))).toBe('live');
    expect(ended(refund('submitted'))).toBe('live');
    expect(ended(refund('failed')), 'it can be sent again').toBe('slow');
    expect(ended(refund('confirmed'))).toBe('final');
  });

  it('an ended event whose list was never read is not final', () => {
    expect(moneyPace('ENDED', makeFunding({ funded: 6, paid: 3, refunded: 3 }), undefined)).toBe('live');
  });
});
