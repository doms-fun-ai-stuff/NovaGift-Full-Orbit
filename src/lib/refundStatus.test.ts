import { describe, expect, it } from 'vitest';
import { confirmedPayout, makePayout } from '@/test/apiMocks';
import { refundStatus } from './refundStatus';

// Nothing simulated is presented as real: a refund on the local simulation "was confirmed on Stellar".
describe('refundStatus names the ledger the refund is on, and none before it is known', () => {
  const said = (ledger: 'simulated' | 'testnet' | null, over: Parameters<typeof makePayout>[0]) =>
    refundStatus('30000000', [makePayout({ kind: 'REFUND', ...over })], ledger);
  const signedAndFailed = { status: 'failed', txHash: 'a'.repeat(64) } as const;

  it('on the local simulation', () => {
    expect(said('simulated', confirmedPayout({ kind: 'REFUND' }))).toBe('The refund of 3 XLM was confirmed on the local simulation.');
    expect(said('simulated', signedAndFailed)).toBe(
      'The refund of 3 XLM could not be confirmed. It may already have arrived. Try again in Studio checks the local simulation first.',
    );
  });

  it('on Stellar Testnet, as before', () => {
    expect(said('testnet', confirmedPayout({ kind: 'REFUND' }))).toBe('The refund of 3 XLM was confirmed on Stellar.');
    expect(said('testnet', signedAndFailed)).toBe(
      'The refund of 3 XLM could not be confirmed. It may already have arrived. Try again in Studio checks Stellar first.',
    );
  });

  it('while the ledger is not known', () => {
    expect(said(null, confirmedPayout({ kind: 'REFUND' }))).toBe('The refund of 3 XLM was confirmed.');
    expect(said(null, signedAndFailed)).toBe(
      'The refund of 3 XLM could not be confirmed. It may already have arrived. Try again in Studio checks the ledger first.',
    );
  });

  it.each(['simulated', 'testnet', null] as const)('a refund that is on its way, failed unsigned or only requested names no ledger (%s)', (ledger) => {
    expect(said(ledger, { status: 'queued' })).toBe('The refund of 3 XLM is on its way.');
    expect(said(ledger, { status: 'submitted' })).toBe('The refund of 3 XLM is on its way.');
    expect(said(ledger, { status: 'failed' })).toBe('The refund of 3 XLM failed. Use Try again in Studio.');
    // After refunds that were given up, one of them may have arrived: not "failed".
    expect(said(ledger, { status: 'failed', paymentsTried: { failed: 5, neverArrived: 0 } })).toMatch(/could not be confirmed. It may already have arrived/);
    expect(refundStatus('30000000', undefined, ledger)).toBe('A refund of 3 XLM was requested.');
  });
});
