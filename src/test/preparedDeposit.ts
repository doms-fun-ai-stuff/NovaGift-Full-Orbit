import type { Funding } from '@/api/funding.api';
import { PaymentAbandonedError, PaymentWithheldError, type ExpectedDeposit, type PreparedPayment, type PreparedPaymentSteps, type SignedPayment } from '@/services/xlm';
import { DISTRIBUTION, makeFunding } from './apiMocks';

/** The server's reservation request for the test project (contract: POST /api/qr/projects/:id/deposits/prepare). */
export const PREPARE = 'POST /api/qr/projects/proj_1/deposits/prepare';

/**
 * The 200 answer of POST /deposits/prepare: the server reserved the transaction with this hash for what `funding`
 * says is due (6 XLM by default). The transaction itself is a placeholder: tests that decode it build a real one.
 */
export function prepared(hash: string, funding: Funding = makeFunding()) {
  const due = funding.deposit?.amountDueAtomic ?? funding.shortfallAtomic;
  return {
    body: {
      attempt: { id: 'att_' + hash.slice(0, 6), route: 'XLM', state: 'PREPARED', txHash: hash, amountAtomic: due, validUntil: new Date(Date.now() + 120_000).toISOString() },
      xdr: 'unsigned-transaction-' + hash.slice(0, 6),
      networkPassphrase: 'Test SDF Network ; September 2015',
      horizonUrl: 'https://horizon-testnet.stellar.org',
      deposit: { destination: DISTRIBUTION, memo: funding.deposit?.memo ?? 'NG-ABCDEFGHIJ', memoType: 'text', amountAtomic: due, networkFeeAtomic: '100' },
      funding,
    },
  };
}

/** The server's look without a reservation for the test project (POST /api/qr/projects/:id/deposits/reconcile): what Check again asks. */
export const RECONCILE = 'POST /api/qr/projects/proj_1/deposits/reconcile';

/**
 * The 200 answer of POST /deposits/reconcile: the funding after the look, how many earlier payments it recorded, the
 * project's unresolved reservation, if any (`mine`: it is the asking window's own; `pastLimit`: past its time limit
 * and not yet proven expired), and this wallet's reservation on another project, if any. Never a transaction.
 */
export function looked(
  funding: Funding = makeFunding(),
  over: {
    recorded?: number;
    attempt?: { route: string; state: string; amountAtomic: string; validUntil: string; mine: boolean; pastLimit?: boolean } | null;
    otherProjectId?: string | null;
  } = {},
) {
  return { body: { funding, recorded: over.recorded ?? 0, attempt: over.attempt ?? null, otherProjectId: over.otherProjectId ?? null } };
}

/** A refusal of POST /deposits/prepare (or /deposits/reconcile), with the extras the server sends for that code. */
export const refused = (status: number, error: string, extras: Record<string, unknown> = {}) => ({ status, body: { error, message: 'server words', ...extras } });
/** The server found an earlier payment while preparing (it is recorded now): nothing, or less, is due. */
export const earlierFound = (funding: Funding, recorded = 1) =>
  refused(409, BigInt(funding.deposit?.amountDueAtomic ?? funding.shortfallAtomic) > 0n ? 'funding_changed' : 'nothing_due', { funding, recorded });
/**
 * The server looked for this project and wallet less than 15 seconds ago: 429 look_throttled, with the wait in the
 * body and in the Retry-After header. Nothing is released by it.
 */
export const lookThrottled = (seconds: number) => ({ ...refused(429, 'look_throttled', { retryAfterSeconds: seconds }), headers: { 'Retry-After': String(seconds) } });
/** The server has not read the wallet's whole payment history yet. */
export const historyIncomplete = refused(409, 'history_incomplete');

export type PreparedSend = (prepared: PreparedPayment, expected: ExpectedDeposit, steps: PreparedPaymentSteps) => Promise<{ hash: string }>;

/**
 * Stands in for services/xlm sendPreparedXlm in tests of the page, step for step, without a wallet or a network:
 * the page is asked whether the wallet may still be asked, the "wallet" signs the reserved transaction (so the hash
 * is the reservation's), the caller remembers it, the server is asked again, and the "submit" lands. `during`
 * runs a test's own code inside a step: while the wallet's window is open, right after the payment was remembered,
 * and at the submit.
 */
export function walletSigns(
  during: { wallet?: () => unknown; remembered?: (signed: SignedPayment) => unknown; submit?: (signed: SignedPayment) => unknown } = {},
): PreparedSend {
  return async (reservation, _expected, steps) => {
    if (steps.mayAsk && !steps.mayAsk()) throw new PaymentAbandonedError();
    steps.onStage?.('approving');
    await during.wallet?.();
    steps.onAnswered?.();
    const signed: SignedPayment = { hash: reservation.attempt.txHash, validUntil: Date.now() + 120_000 };
    steps.onSigned?.(signed);
    await during.remembered?.(signed);
    try {
      await steps.askServerAgain(signed);
    } catch (reason) {
      throw new PaymentWithheldError(signed.hash, reason);
    }
    steps.onStage?.('submitting');
    await during.submit?.(signed);
    return { hash: signed.hash };
  };
}
