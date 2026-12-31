import { describe, expect, it } from 'vitest';
import { confirmedPayout, makePayout } from '@/test/apiMocks';
import { deliveryNote } from './payoutDelivery';

describe('the Studio note beside a payout that asked for USDC', () => {
  it('says converting only while no fallback is recorded; then that XLM is being paid', () => {
    expect(deliveryNote(makePayout({ requestedAsset: 'USDC', minReceiveAtomic: '7425000' }))).toBe('converting to USDC when sent');
    // The worker records the fallback before it sends the XLM payment: nothing is being converted any more.
    expect(deliveryNote(makePayout({ status: 'submitted', txHash: 'a'.repeat(64), requestedAsset: 'USDC', fallbackReason: 'under_minimum' }))).toBe(
      'paying in XLM instead of USDC',
    );
    expect(deliveryNote(confirmedPayout({ requestedAsset: 'USDC', deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000', fallbackReason: 'under_minimum' }))).toBe(
      'paid in XLM instead of USDC',
    );
    expect(deliveryNote(confirmedPayout({ requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '7500000' }))).toBe('delivered 0.75 USDC');
    expect(deliveryNote(makePayout())).toBeNull();
  });

  it('never calls a failed payout under way: signed and unconfirmed, or not sent at all, in the asset it was for', () => {
    const failed = (over: Parameters<typeof makePayout>[0]) => deliveryNote(makePayout({ status: 'failed', requestedAsset: 'USDC', ...over }));
    expect(failed({ fallbackReason: 'under_minimum', txHash: 'a'.repeat(64) })).toBe('XLM instead of USDC: payment not confirmed');
    expect(failed({ fallbackReason: 'under_minimum' })).toBe('XLM instead of USDC: payment did not go through');
    expect(failed({ txHash: 'a'.repeat(64) })).toBe('USDC: payment not confirmed');
    expect(failed({})).toBe('USDC: payment did not go through');
    // Payments were given up: they may have been in USDC or in XLM, and one of them may have arrived.
    const paymentsTried = { failed: 3, neverArrived: 2 };
    expect([failed({ paymentsTried }), failed({ paymentsTried, fallbackReason: 'under_minimum' })])
      .toEqual(['USDC asked for: payment not confirmed', 'USDC asked for: payment not confirmed']);
  });
});
