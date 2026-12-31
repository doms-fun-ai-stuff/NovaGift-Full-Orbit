import type { ConversionAttempt, ConversionState, FundingConversion, UsdcPayment } from '@/api/conversion.api';
import type { Funding } from '@/api/funding.api';
import { HOST, makeFunding, TEST_SETTINGS } from './apiMocks';

/** The USDC the test server accepts (the issuer its settings publish). */
export const USDC_ISSUER = TEST_SETTINGS.usdc.issuer;
export const USDC = { type: 'credit_alphanum4', code: 'USDC', issuer: USDC_ISSUER } as const;
/** The server's business clock in these fixtures; quotes last 30 seconds from it. */
export const SERVER_NOW = '2026-12-23T12:00:00.000Z';
export const EXPIRES_AT = '2026-12-23T12:00:30.000Z';
export const SWAP_HASH = 'c'.repeat(64);
export const DEPOSIT_HASH = 'd'.repeat(64);
/** The window's key, as reservationKey.ts would make it. */
export const WINDOW_KEY = '0b6f1c1e-7f0a-4c58-9d55-0d2f6f0f6a11';
/** The server's real clock in an answer (serverTime); the business clock is SERVER_NOW. */
export const SERVER_TIME = '2026-12-23T12:00:01.000Z';
export const PASSPHRASE = 'Test SDF Network ; September 2015';
export const SIM_HORIZON = 'http://127.0.0.1:8000';

/** The owner's example: 6 XLM for an estimated 1.2 USDC, at most 1.206 USDC (0.50% allowance), fee 0.00001 XLM for each of the two approvals. */
export function makeAttempt(state: ConversionState = 'QUOTED', over: Partial<ConversionAttempt> = {}): ConversionAttempt {
  const prepared = state !== 'QUOTED';
  const converted = state === 'CONVERTED' || state === 'COMPLETE' || state === 'CLOSED';
  return {
    id: 'att_1',
    state,
    simulated: true,
    sourceAsset: { ...USDC },
    destAtomic: '60000000',
    estimatedSourceAtomic: '12000000',
    sendMaxAtomic: '12060000',
    toleranceBps: 50,
    networkFeeAtomic: '100',
    depositNetworkFeeAtomic: '100',
    quotedAt: SERVER_NOW,
    expiresAt: EXPIRES_AT,
    txHash: prepared ? SWAP_HASH : null,
    validUntil: prepared ? EXPIRES_AT : null,
    actualSourceAtomic: converted ? '12000000' : null,
    feeChargedAtomic: converted || state === 'FAILED' ? '100' : null,
    ledger: converted || state === 'FAILED' ? 77 : null,
    // Horizon's own name for the result, as the server stores it (not the XDR name).
    failureCode: state === 'FAILED' ? 'op_over_source_max' : null,
    resolvedAt: prepared && state !== 'PREPARED' ? '2026-12-23T12:00:05.000Z' : null,
    deposit: null,
    depositFailures: [],
    previous: null,
    ...over,
  };
}

export function makeConversion(over: Partial<FundingConversion> = {}): FundingConversion {
  const attempt = over.attempt ?? null;
  return {
    enabled: true,
    eligible: attempt === null,
    reason: attempt === null ? null : attempt.state === 'PREPARED' ? 'unresolved_attempt' : 'awaiting_deposit',
    simulated: true,
    network: { label: 'Local simulation', passphrase: PASSPHRASE, horizonUrl: SIM_HORIZON },
    ownerWallet: HOST,
    sourceAsset: { ...USDC },
    policy: { quoteSeconds: 30, toleranceBps: 50 },
    serverNow: SERVER_NOW,
    attempt,
    ...over,
  };
}

/** Funding for the 2 x 3 XLM event as its owner gets it with USDC funding on. */
export function fundingWithConversion(over: Partial<FundingConversion> = {}, funding: Funding = makeFunding()): Funding {
  return { ...funding, conversion: makeConversion(over) };
}

/** The same purchase once the event has been paid with it: one entry of funding.usdcHistory. */
export function makeUsdcPayment(over: Partial<UsdcPayment> = {}): UsdcPayment {
  return {
    id: 'att_1',
    simulated: true,
    actualSourceAtomic: '12000000',
    destAtomic: '60000000',
    txHash: SWAP_HASH,
    deposit: { amountAtomic: '60000000', txHash: DEPOSIT_HASH },
    completedAt: '2026-12-23T12:01:00.000Z',
    ...over,
  };
}

/** GET /api/qr/settings with the Option C flag on. */
export const SETTINGS_USDC_ON = { ...TEST_SETTINGS, network: 'simulated', studioUsdcFunding: true };
