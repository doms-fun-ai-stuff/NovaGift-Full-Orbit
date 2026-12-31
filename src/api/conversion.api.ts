/**
 * Option C: funding an XLM Studio event from USDC on Stellar (owner only, Studio QR events only).
 *
 * The organizer converts USDC to exactly the XLM still due, into their own wallet (first approval), then
 * funds the event with the ordinary XLM deposit (second approval). The server holds the attempt; this file is
 * its wire shape, read strictly, and its three requests: quote, prepare and confirm.
 * The second approval has no request here: it is POST /deposits/prepare (funding.api.ts), asked by
 * the deposit hook like any other payment. Amounts ending in Atomic are decimal strings of stroops (XLM and
 * USDC both have 7 decimals); they are compared and computed as BigInt, never as numbers.
 *
 * Nothing here is used by a guest page.
 */
import { StrKey } from '@stellar/stellar-sdk';
import { ApiError } from '@/lib/api/errors';
import { requestJson } from './http';
import { timeLimitOf, type Funding } from './funding.api';

export type UsdcAsset = { type: 'credit_alphanum4'; code: 'USDC'; issuer: string };

export type ConversionState = 'QUOTED' | 'PREPARED' | 'CONVERTED' | 'FAILED' | 'EXPIRED' | 'COMPLETE' | 'CLOSED';

/**
 * The XLM deposit that followed a converted attempt (the second approval), as far as this view says: that one is
 * prepared or was verified, for how much, and its time limit. Never its hash: a deposit's hash goes only to the
 * window that prepared it (deposits/prepare, deposits/reconcile).
 */
export type ConversionDeposit = { validUntil: string; amountAtomic: string; state: 'PREPARED' | 'VERIFIED' };

/** A deposit transaction of this attempt that was included in a ledger and failed there: its fee was charged. resultCode is Horizon's name for the result. */
export type DepositFailure = { txHash: string; feeChargedAtomic: string; resultCode: string };

/** The converted attempt that a further conversion was made in spite of: what it bought and, once known, what it cost. */
export type PreviousConversion = { id: string; state: ConversionState; destAtomic: string; actualSourceAtomic: string | null };

export type ConversionAttempt = {
  id: string;
  state: ConversionState;
  /** True on the local simulation: every price of this attempt is a simulated price and is labelled so. */
  simulated: boolean;
  sourceAsset: UsdcAsset;
  /** XLM bought: the amount due when the quote was made. */
  destAtomic: string;
  /** USDC, from the one path read of the quote. */
  estimatedSourceAtomic: string;
  /** USDC, the most the conversion may spend. */
  sendMaxAtomic: string;
  toleranceBps: number;
  /** XLM fee of the conversion transaction, shown separately. */
  networkFeeAtomic: string;
  /**
   * XLM fee of the deposit that follows (the second approval), from the same fee read as the quote. An estimate: the
   * deposit's own prepare reads the fee again, and what the wallet is asked for is checked against that answer.
   */
  depositNetworkFeeAtomic: string;
  quotedAt: string;
  expiresAt: string;
  txHash: string | null;
  /** The conversion transaction's time limit. */
  validUntil: string | null;
  actualSourceAtomic: string | null;
  feeChargedAtomic: string | null;
  ledger: number | null;
  /** Why a failed conversion failed, in Horizon's own names (op_over_source_max, op_too_few_offers, ...). */
  failureCode: string | null;
  resolvedAt: string | null;
  deposit: ConversionDeposit | null;
  /**
   * Deposits of this attempt that failed on the ledger, each with the fee it was charged (v1.4, ruling 6).
   * null: the server did not say (a server from before v1.4), so nothing is known about fees of failed deposits.
   */
  depositFailures: DepositFailure[] | null;
  /**
   * null: a first conversion. Otherwise the organizer had already converted for this event and chose to convert again:
   * approving this one spends USDC once more, and the card says so wherever it can be approved, also after a reload.
   */
  previous: PreviousConversion | null;
};

export type ConversionIneligible =
  | 'disabled'
  | 'not_owner'
  | 'not_studio_event'
  | 'nothing_due'
  | 'unresolved_attempt'
  | 'awaiting_deposit'
  | 'no_distribution'
  | 'project_closed';

export type FundingConversion = {
  /** The flag is on and the network allows it: a new conversion may start. */
  enabled: boolean;
  /** This project may start one now. */
  eligible: boolean;
  reason: ConversionIneligible | null;
  simulated: boolean;
  /**
   * `horizonUrl` (v1.4, ruling 1): the loopback simulator address the server verified, the only address a
   * conversion or its deposit may be submitted to. null: the answer names none (the v1.4 server sends an empty
   * address when it could not verify a simulator), and then nothing of this route may be offered or signed.
   */
  network: { label: string; passphrase: string; horizonUrl: string | null };
  ownerWallet: string;
  sourceAsset: UsdcAsset | null;
  policy: { quoteSeconds: number; toleranceBps: number };
  /** The server's business clock when it answered; countdowns start from it. */
  serverNow: string;
  /** The unresolved attempt, else the latest converted one, else null. */
  attempt: ConversionAttempt | null;
};

/**
 * A payment this event's owner made from USDC, once it is over: what stays to be said after the attempt has left the card
 * (funding.usdcHistory, the latest few). Its XLM bought and its XLM deposited are each as the server stored them: they can
 * differ, and neither is computed from the other.
 */
export type UsdcPayment = {
  id: string;
  /** True for one made on the local simulation: its amounts are labelled so. */
  simulated: boolean;
  /** USDC spent, as the ledger said. */
  actualSourceAtomic: string;
  /** XLM bought with it. */
  destAtomic: string;
  /** The conversion's transaction. */
  txHash: string;
  /** The deposit that paid the event from it, verified on the ledger. */
  deposit: { amountAtomic: string; txHash: string };
  completedAt: string;
};

const STROOPS = /^(0|[1-9]\d*)$/;
const MAX_STROOPS = 9223372036854775807n;
const HASH = /^[0-9a-f]{64}$/;
const STATES: readonly ConversionState[] = ['QUOTED', 'PREPARED', 'CONVERTED', 'FAILED', 'EXPIRED', 'COMPLETE', 'CLOSED'];
const REASONS: readonly ConversionIneligible[] = [
  'disabled',
  'not_owner',
  'not_studio_event',
  'nothing_due',
  'unresolved_attempt',
  'awaiting_deposit',
  'no_distribution',
  'project_closed',
];

/** A stroop amount as the contract writes it: "0" or digits without a leading zero, at most the ledger's int64. */
export function isStroops(value: unknown): value is string {
  return typeof value === 'string' && STROOPS.test(value) && BigInt(value) <= MAX_STROOPS;
}

const isTime = (value: unknown): value is string => typeof value === 'string' && value.length >= 10 && Number.isFinite(Date.parse(value));
const isAccount = (value: unknown): value is string => typeof value === 'string' && StrKey.isValidEd25519PublicKey(value);
const isHash = (value: unknown): value is string => typeof value === 'string' && HASH.test(value);
const isBps = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10_000;
const nullable = <T>(value: unknown, is: (v: unknown) => v is T): value is T | null => value === null || value === undefined || is(value);

function readAsset(raw: unknown): UsdcAsset | null {
  const asset = raw as Partial<UsdcAsset> | null | undefined;
  if (!asset || asset.type !== 'credit_alphanum4' || asset.code !== 'USDC' || !isAccount(asset.issuer)) return null;
  return { type: 'credit_alphanum4', code: 'USDC', issuer: asset.issuer };
}

/** The failed deposits as sent; null when one of them cannot be read (then the attempt cannot be read either). */
function readDepositFailures(raw: unknown): DepositFailure[] | null {
  if (!Array.isArray(raw)) return null;
  const out: DepositFailure[] = [];
  for (const item of raw as Array<Partial<DepositFailure> | null>) {
    if (!item || !isHash(item.txHash) || !isStroops(item.feeChargedAtomic) || typeof item.resultCode !== 'string') return null;
    out.push({ txHash: item.txHash, feeChargedAtomic: item.feeChargedAtomic, resultCode: item.resultCode });
  }
  return out;
}

function readDeposit(raw: unknown): ConversionDeposit | null {
  const deposit = raw as Partial<ConversionDeposit> | null | undefined;
  if (!deposit || !isTime(deposit.validUntil) || !isStroops(deposit.amountAtomic)) return null;
  if (deposit.state !== 'PREPARED' && deposit.state !== 'VERIFIED') return null;
  return { validUntil: deposit.validUntil, amountAtomic: deposit.amountAtomic, state: deposit.state };
}

/** The earlier conversion as sent; null when it cannot be read (then the attempt cannot be read either). */
function readPrevious(raw: unknown): PreviousConversion | null {
  const p = raw as Partial<PreviousConversion> | null | undefined;
  if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id || !STATES.includes(p.state as ConversionState)) return null;
  if (!isStroops(p.destAtomic) || !nullable(p.actualSourceAtomic, isStroops)) return null;
  return { id: p.id, state: p.state as ConversionState, destAtomic: p.destAtomic, actualSourceAtomic: p.actualSourceAtomic ?? null };
}

/**
 * `sendMax` as the contract defines it: the estimate plus the allowance, rounded up once, in whole stroops.
 * (estimated * (10000 + bps) + 9999) / 10000 with integer division.
 */
export function sendMaxFor(estimatedSourceAtomic: string | bigint, toleranceBps: number): bigint {
  return (BigInt(estimatedSourceAtomic) * BigInt(10_000 + toleranceBps) + 9_999n) / 10_000n;
}

/**
 * One attempt as the server sent it, or null when any part is not what the contract says. A field this page
 * would show or check is never guessed: an attempt that cannot be read is treated as unreadable by the caller.
 */
export function readAttempt(raw: unknown): ConversionAttempt | null {
  const a = raw as Partial<ConversionAttempt> | null | undefined;
  if (!a || typeof a !== 'object') return null;
  if (typeof a.id !== 'string' || !a.id || !STATES.includes(a.state as ConversionState)) return null;
  const sourceAsset = readAsset(a.sourceAsset);
  if (!sourceAsset || typeof a.simulated !== 'boolean' || !isBps(a.toleranceBps)) return null;
  if (!isStroops(a.destAtomic) || !isStroops(a.estimatedSourceAtomic) || !isStroops(a.sendMaxAtomic) || !isStroops(a.networkFeeAtomic)) return null;
  // Both fees are shown before the first approval: an attempt that does not state the second one is not shown at all.
  if (!isStroops(a.depositNetworkFeeAtomic)) return null;
  if (!isTime(a.quotedAt) || !isTime(a.expiresAt)) return null;
  if (!nullable(a.txHash, isHash) || !nullable(a.validUntil, isTime)) return null;
  if (!nullable(a.actualSourceAtomic, isStroops) || !nullable(a.feeChargedAtomic, isStroops)) return null;
  if (!nullable(a.ledger, (v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0)) return null;
  if (!nullable(a.failureCode, (v): v is string => typeof v === 'string')) return null;
  if (!nullable(a.resolvedAt, isTime)) return null;
  const deposit = a.deposit === null || a.deposit === undefined ? null : readDeposit(a.deposit);
  if (a.deposit && !deposit) return null;
  // Optional (v1.4), but never guessed: a list that is sent and cannot be read makes the attempt unreadable.
  const sentFailures = (a as { depositFailures?: unknown }).depositFailures;
  const depositFailures = sentFailures === undefined || sentFailures === null ? null : readDepositFailures(sentFailures);
  if (sentFailures !== undefined && sentFailures !== null && depositFailures === null) return null;

  // The same: a purchase that was made and cannot be read is not passed over in silence.
  const previous = a.previous === null || a.previous === undefined ? null : readPrevious(a.previous);
  if (a.previous && !previous) return null;

  const state = a.state as ConversionState;
  const dest = BigInt(a.destAtomic);
  const estimated = BigInt(a.estimatedSourceAtomic);
  const sendMax = BigInt(a.sendMaxAtomic);
  // The terms themselves: something is bought, something is paid, and the cap is the contract's own arithmetic.
  if (dest <= 0n || estimated <= 0n || sendMax !== sendMaxFor(estimated, a.toleranceBps)) return null;
  // From PREPARED on there is a transaction, so there is a hash; a prepared one also has its time limit.
  const hasTransaction = state === 'PREPARED' || state === 'CONVERTED' || state === 'FAILED' || state === 'COMPLETE' || state === 'CLOSED';
  if (hasTransaction && !a.txHash) return null;
  if (state === 'PREPARED' && !a.validUntil) return null;
  if (state === 'QUOTED' && a.txHash) return null;
  // A conversion that happened says what it spent, and never more than the cap the organizer approved.
  const converted = state === 'CONVERTED' || state === 'COMPLETE' || state === 'CLOSED';
  if (converted && (!a.actualSourceAtomic || BigInt(a.actualSourceAtomic) > sendMax)) return null;
  // Only a converted attempt can carry the deposit that follows it.
  if (deposit && !(state === 'CONVERTED' || state === 'COMPLETE')) return null;

  return {
    id: a.id,
    state,
    simulated: a.simulated,
    sourceAsset,
    destAtomic: a.destAtomic,
    estimatedSourceAtomic: a.estimatedSourceAtomic,
    sendMaxAtomic: a.sendMaxAtomic,
    toleranceBps: a.toleranceBps,
    networkFeeAtomic: a.networkFeeAtomic,
    depositNetworkFeeAtomic: a.depositNetworkFeeAtomic,
    quotedAt: a.quotedAt,
    expiresAt: a.expiresAt,
    txHash: a.txHash ?? null,
    validUntil: a.validUntil ?? null,
    actualSourceAtomic: a.actualSourceAtomic ?? null,
    feeChargedAtomic: a.feeChargedAtomic ?? null,
    ledger: a.ledger ?? null,
    failureCode: a.failureCode ?? null,
    resolvedAt: a.resolvedAt ?? null,
    deposit,
    depositFailures,
    previous,
  };
}

function readFundingConversion(raw: unknown): FundingConversion | null {
  const c = raw as Partial<FundingConversion> | null | undefined;
  if (!c || typeof c !== 'object') return null;
  if (typeof c.enabled !== 'boolean' || typeof c.eligible !== 'boolean' || typeof c.simulated !== 'boolean') return null;
  if (c.reason !== null && c.reason !== undefined && !REASONS.includes(c.reason)) return null;
  if (!c.network || typeof c.network.label !== 'string' || typeof c.network.passphrase !== 'string' || !c.network.passphrase) return null;
  // Never guessed: an address that is sent and is not text is unreadable. An empty one is the server's "no
  // simulator verified" (it comes with enabled false): read as none, so the card stays readable.
  const horizonUrl = (c.network as { horizonUrl?: unknown }).horizonUrl;
  if (horizonUrl !== undefined && horizonUrl !== null && typeof horizonUrl !== 'string') return null;
  if (!isAccount(c.ownerWallet) || !isTime(c.serverNow)) return null;
  const sourceAsset = c.sourceAsset === null || c.sourceAsset === undefined ? null : readAsset(c.sourceAsset);
  if (c.sourceAsset && !sourceAsset) return null;
  const policy = c.policy;
  if (!policy || typeof policy.quoteSeconds !== 'number' || !Number.isFinite(policy.quoteSeconds) || policy.quoteSeconds <= 0 || !isBps(policy.toleranceBps)) return null;
  const attempt = c.attempt === null || c.attempt === undefined ? null : readAttempt(c.attempt);
  if (c.attempt && !attempt) return null;
  // funding.conversion carries only an unresolved attempt or the latest converted one.
  if (attempt && attempt.state !== 'PREPARED' && attempt.state !== 'CONVERTED') return null;
  return {
    enabled: c.enabled,
    eligible: c.eligible,
    reason: c.reason ?? null,
    simulated: c.simulated,
    network: { label: c.network.label, passphrase: c.network.passphrase, horizonUrl: typeof horizonUrl === 'string' && horizonUrl ? horizonUrl : null },
    ownerWallet: c.ownerWallet,
    sourceAsset,
    policy: { quoteSeconds: policy.quoteSeconds, toleranceBps: policy.toleranceBps },
    serverNow: c.serverNow,
    attempt,
  };
}

/**
 * What a funding answer says about USDC funding. `conversion` is null when the server sent none (flag off,
 * not the owner, not a Studio event). `unreadable` is true when it sent one this page cannot read: then
 * nothing may be offered or assumed, because an attempt may be in flight behind it.
 */
export function readConversion(funding: Funding | null | undefined): { conversion: FundingConversion | null; unreadable: boolean } {
  const raw = (funding as { conversion?: unknown } | null | undefined)?.conversion;
  if (raw === null || raw === undefined) return { conversion: null, unreadable: false };
  const conversion = readFundingConversion(raw);
  return { conversion, unreadable: conversion === null };
}

const isPaid = (value: unknown): value is string => isStroops(value) && BigInt(value) > 0n;

function readUsdcPayment(raw: unknown): UsdcPayment | null {
  const p = raw as Partial<UsdcPayment> | null | undefined;
  if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id || typeof p.simulated !== 'boolean') return null;
  if (!isPaid(p.actualSourceAtomic) || !isPaid(p.destAtomic) || !isHash(p.txHash) || !isTime(p.completedAt)) return null;
  const deposit = p.deposit as Partial<UsdcPayment['deposit']> | null | undefined;
  if (!deposit || !isPaid(deposit.amountAtomic) || !isHash(deposit.txHash)) return null;
  return {
    id: p.id,
    simulated: p.simulated,
    actualSourceAtomic: p.actualSourceAtomic,
    destAtomic: p.destAtomic,
    txHash: p.txHash,
    deposit: { amountAtomic: deposit.amountAtomic, txHash: deposit.txHash },
    completedAt: p.completedAt,
  };
}

/**
 * What this event was paid with from USDC, as a funding answer says it. No payments and nothing unreadable: this answer does
 * not speak of any (there was none, or it is an answer that never does: only the project's own two reads carry the record).
 * `unreadable` is true when it carries a record that this page cannot read: that is said, and nothing else. No part of the
 * list is shown as if it were the whole, and it is no evidence that anything was paid.
 */
export function readUsdcHistory(funding: Funding | null | undefined): { payments: UsdcPayment[]; unreadable: boolean } {
  const raw = (funding as { usdcHistory?: unknown } | null | undefined)?.usdcHistory;
  if (raw === null || raw === undefined) return { payments: [], unreadable: false };
  const payments = Array.isArray(raw) ? raw.map(readUsdcPayment) : [null];
  if (payments.includes(null)) return { payments: [], unreadable: true };
  return { payments: payments as UsdcPayment[], unreadable: false };
}

/** Two answers of one page cross by seconds, never by more: a larger step back is the server's clock that was set back. */
const LATE_AT_MOST_MS = 60_000;
/** `fresh` was made shortly before `shown`, by the server's own clock: it came late. false where either states no time. */
export function madeBefore(fresh: Funding | null, shown: Funding | null): boolean {
  const at = (funding: Funding | null) => Date.parse(readConversion(funding).conversion?.serverNow ?? '');
  const late = at(shown) - at(fresh);
  return late > 0 && late <= LATE_AT_MOST_MS;
}

/**
 * What the event page shows when an answer brings new figures and does not speak of a conversion at all. A deposit, a
 * scan or a refund answers with the event's money alone; only the project's own reads and the conversion routes say
 * anything about a conversion. Shown as it is, such an answer would take an unfinished conversion off the page until
 * the next read. So what was last read about it is kept beside the new figures; the read that follows replaces both.
 * One thing is not kept: a converted attempt once nothing is due any more, because the payment it was for is in the
 * event. Unless a payment prepared from it is unresolved: the event may have been covered by another one, and this one
 * can still land.
 */
export function withHeldConversion(fresh: Funding, held: Funding | null | undefined): Funding {
  if (fresh.conversion !== undefined || !held?.conversion) return fresh;
  const { conversion } = readConversion(held);
  const due = BigInt(fresh.deposit?.amountDueAtomic ?? fresh.shortfallAtomic);
  if (conversion?.attempt?.state === 'CONVERTED' && conversion.attempt.deposit?.state !== 'PREPARED' && due <= 0n) return fresh;
  return { ...fresh, conversion: held.conversion };
}

/**
 * Said when a wallet was asked and NovaGift did not use its answer. NovaGift asks every wallet only to sign, and it
 * cannot see what a wallet does with what it signed: so it says what NovaGift did, never that nothing was sent or left
 * the wallet. Only the ledger can say that, and the server keeps asking it.
 */
export const NOT_SENT_BY_NOVAGIFT = 'NovaGift did not send the conversion (if your wallet sent it by itself, NovaGift finds it on Stellar).';

/** Said wherever funding is paused because the conversion status could not be read. */
export const CONVERSION_UNREADABLE =
  'NovaGift could not read the status of a USDC conversion for this event, so funding is paused here. Refresh the page.';

/** What each refusal means to the organizer. Codes with amounts, times or follow-ups are worded by the page. */
export const CONVERSION_MESSAGES: Record<string, string> = {
  conversion_disabled: 'Paying from USDC is switched off right now, so nothing was started. You can pay with XLM.',
  forbidden: 'Only the wallet that owns this event can fund it. Nothing was started.',
  not_eligible: 'This event cannot be funded from USDC right now. You can pay with XLM.',
  funding_changed: 'This event was changed after this page showed it, so nothing was started. Check the amount due, then get a new quote.',
  nothing_due: 'This event is already funded in full, so no conversion was started.',
  conversion_pending: 'Another conversion for this event is already being checked, so a new one was not started.',
  funding_in_progress: 'A payment for this event is already in progress, so nothing was started.',
  conversion_awaiting_deposit:
    'You already converted USDC for this event, so a new conversion was not started. Fund the event with the XLM that arrived in your wallet.',
  conversion_settled: 'This conversion has already reached Stellar, so there is nothing more to approve for it.',
  quote_expired: 'This quote has expired, so your wallet was not asked. Ask for a new quote to continue.',
  history_incomplete: "NovaGift is still reading this wallet's earlier payments on Stellar, so no price was asked for and your wallet was not asked.",
  history_unreachable:
    "NovaGift cannot read far enough back in this wallet's earlier payments on Stellar to check them, so no price was asked for and your wallet was not asked.",
  look_throttled: 'NovaGift looked at Stellar for this event a moment ago, so nothing was started. Press again in a few seconds.',
  // Worded as the deposit hook words its own (useEventDeposit.ts, cannotBeMatched).
  attempt_unverifiable:
    'A payment or conversion prepared earlier for this event is on Stellar, but NovaGift could not match it to this event, so nothing was started and your wallet was not asked. This needs NovaGift support: nothing more can be paid for it from here until that is settled.',
  wrong_issuer: 'That USDC comes from an issuer NovaGift does not accept on this network, so it cannot be used. You can pay with XLM.',
  account_not_found: 'Your wallet account does not exist on this network yet, so it has nothing to convert.',
  no_trustline: 'Your wallet has no USDC line for the USDC NovaGift accepts, so it holds no USDC to convert. You can pay with XLM.',
  not_authorized: "Your wallet's USDC line is not authorized by the issuer right now, so its USDC cannot be spent. You can pay with XLM.",
  insufficient_usdc: 'Your wallet does not have enough USDC available for this conversion. You can pay with XLM.',
  insufficient_fee_balance:
    'Your wallet does not have enough XLM available for the network fees. Both approvals pay a small fee in XLM. Add XLM to your wallet, then ask for a quote again. Your event is unchanged.',
  no_route: 'USDC cannot be converted to XLM right now: no conversion route was found. Your event is unchanged. You can pay with XLM.',
  horizon_unavailable: 'The Stellar network could not be reached, so nothing was started. Try again shortly.',
  // Paying with XLM pays a network fee too, so it is not offered as a way round.
  network_fee_high: 'The Stellar network asks for an unusually high fee right now, so no conversion was prepared and your wallet was not asked. Try again later.',
  idempotency_conflict: 'That request was already used for a different quote, so nothing was started. Press again.',
};

/** attempt_unverifiable about another event of the wallet (refusalIsElsewhere): this one is not blamed for it. */
export const UNVERIFIABLE_ELSEWHERE =
  'A payment or conversion prepared earlier for another event of this wallet is on Stellar, but NovaGift could not match it to that event, so nothing was started and your wallet was not asked. This needs NovaGift support: nothing more can be paid from this wallet through NovaGift until that is settled.';

const CONVERSIONS = (projectId: string) => `/api/qr/projects/${encodeURIComponent(projectId)}/funding/conversions`;
const post = <T>(path: string, body: unknown, headers?: Record<string, string>) =>
  requestJson<T>(path, { method: 'POST', body, headers, auth: true, messages: CONVERSION_MESSAGES });

/** The server answered, but not with what the contract promises: nothing is shown or signed from it. */
export class ConversionAnswerError extends Error {
  constructor(what: string) {
    super(`NovaGift's answer about the ${what} could not be read, so nothing was started. Please try again.`);
    this.name = 'ConversionAnswerError';
  }
}

const needAttempt = (raw: unknown, what: string): ConversionAttempt => {
  const attempt = readAttempt(raw);
  if (!attempt) throw new ConversionAnswerError(what);
  return attempt;
};
const needFunding = (raw: unknown, what: string): Funding => {
  const funding = raw as Funding | null | undefined;
  if (!funding || typeof funding !== 'object' || !isStroops(funding.shortfallAtomic) || readConversion(funding).unreadable) throw new ConversionAnswerError(what);
  return funding;
};
/** The server's real clock as it answered (serverTime), in milliseconds since 1970; null when the answer states none. */
const serverTimeOf = (answer: { serverTime?: unknown } | null | undefined): number | null => timeLimitOf(answer?.serverTime);

/**
 * `acknowledgeConversionId`: the id of the converted attempt the organizer explicitly chose to set aside by
 * converting again; sent only for that explicit choice.
 */
export type QuoteRequest = {
  expectedDueAtomic: string;
  sourceAsset: { code: 'USDC'; issuer: string };
  acknowledgeConversionId?: string;
};

/** An attempt with the funding beside it, and the server's own time when it answered. */
export type AttemptAnswer = { attempt: ConversionAttempt; funding: Funding; serverTime: number | null };

/**
 * Asks for the terms of converting USDC into exactly the XLM still due. The one request that reads the market;
 * the same key (the quote's own, never the window's) repeats the same quote instead of reading it again. Before
 * a price is asked for the server looks at the ledger as before a deposit: an earlier payment is recorded and the
 * answer is then nothing_due or funding_changed with `recorded`.
 */
export async function requestQuote(projectId: string, request: QuoteRequest, quoteKey: string): Promise<AttemptAnswer> {
  const answer = await post<{ attempt?: unknown; funding?: unknown; serverTime?: unknown }>(`${CONVERSIONS(projectId)}/quote`, request, { 'Idempotency-Key': quoteKey });
  return { attempt: needAttempt(answer?.attempt, 'quote'), funding: needFunding(answer?.funding, 'quote'), serverTime: serverTimeOf(answer) };
}

/** An unsigned transaction and where it would be submitted. */
export type Signable = { xdr: string; networkPassphrase: string; horizonUrl: string };

function readSignable(answer: Partial<Signable> | null | undefined, what: string): Signable {
  if (!answer || typeof answer.xdr !== 'string' || !answer.xdr || typeof answer.networkPassphrase !== 'string' || !answer.networkPassphrase || typeof answer.horizonUrl !== 'string') {
    throw new ConversionAnswerError(what);
  }
  return { xdr: answer.xdr, networkPassphrase: answer.networkPassphrase, horizonUrl: answer.horizonUrl };
}

export type PreparedConversion = Signable & { attempt: ConversionAttempt; serverTime: number | null };

/**
 * The unsigned conversion transaction of a quote, reserved by the server before it is released (one transaction
 * per project and per wallet at a time, a deposit or a conversion). `windowKey` is this window's key, the same
 * one the deposit hook sends (reservationKey.ts). The same key again is answered with the same bytes after every
 * fresh check (that is how the page asks again after the wallet answered), or with conversion_settled once the
 * transaction is on the ledger; any other key gets no transaction.
 */
export async function prepareConversion(projectId: string, attemptId: string, windowKey: string): Promise<PreparedConversion> {
  const answer = await post<Partial<Signable> & { attempt?: unknown; serverTime?: unknown }>(`${CONVERSIONS(projectId)}/${encodeURIComponent(attemptId)}/prepare`, {}, { 'Idempotency-Key': windowKey });
  const attempt = needAttempt(answer?.attempt, 'conversion');
  // A transaction is only ever released for a prepared attempt, which names its hash and its time limit.
  if (attempt.state !== 'PREPARED') throw new ConversionAnswerError('conversion');
  return { ...readSignable(answer, 'conversion'), attempt, serverTime: serverTimeOf(answer) };
}

/**
 * Has the server look at the ledger for this attempt. Safe to repeat; it never asks a wallet and never credits
 * the event. With the window's key the server looks every time; without it at most once per its pace.
 */
export async function confirmConversion(projectId: string, attemptId: string, windowKey?: string): Promise<AttemptAnswer> {
  const answer = await post<{ attempt?: unknown; funding?: unknown; serverTime?: unknown }>(
    `${CONVERSIONS(projectId)}/${encodeURIComponent(attemptId)}/confirm`,
    {},
    windowKey ? { 'Idempotency-Key': windowKey } : undefined,
  );
  return { attempt: needAttempt(answer?.attempt, 'conversion'), funding: needFunding(answer?.funding, 'conversion'), serverTime: serverTimeOf(answer) };
}

const details = (error: unknown): Record<string, unknown> | null => {
  const body = error instanceof ApiError ? error.details : null;
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
};

/** The attempt a refusal names (conversion_pending, conversion_awaiting_deposit, conversion_settled), when it can be read. */
export const refusalAttempt = (error: unknown): ConversionAttempt | null => readAttempt(details(error)?.attempt);

/** The fresh funding a refusal carries (funding_changed, nothing_due, conversion_settled), when it can be read. */
export function refusalFunding(error: unknown): Funding | null {
  const funding = details(error)?.funding as Funding | null | undefined;
  return funding && typeof funding === 'object' && isStroops(funding.shortfallAtomic) && !readConversion(funding).unreadable ? funding : null;
}

/** How many earlier payments the server found on Stellar and recorded while answering (nothing_due, funding_changed); 0 when it does not say. */
export function refusalRecorded(error: unknown): number {
  const recorded = details(error)?.recorded;
  return typeof recorded === 'number' && Number.isInteger(recorded) && recorded > 0 ? recorded : 0;
}

/**
 * An attempt of another event is in the way (conversion_pending, funding_in_progress): only that event's project
 * id is sent, never its attempt. null when the refusal names none.
 */
export function refusalOtherProject(error: unknown): string | null {
  const id = details(error)?.otherProjectId;
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

/**
 * What is in the way on the other event is only a live quote: when it is over, on the server's business clock. null: a
 * conversion that was reserved there and is being checked.
 */
export const refusalQuoteEnd = (error: unknown): number | null => timeLimitOf(details(error)?.quoteExpiresAt);

/** The refusal is about another event of this wallet: it says otherProjectId, which is null when that event cannot be named. */
export const refusalIsElsewhere = (error: unknown): boolean => details(error)?.otherProjectId !== undefined;

/** The amount a refusal says is needed (insufficient_usdc, insufficient_fee_balance). */
export function refusalNeeded(error: unknown): string | null {
  const needed = details(error)?.neededAtomic;
  return isStroops(needed) ? needed : null;
}

/**
 * Why a project is not eligible (not_eligible). An ended event is 'event_ended', the same field and word as
 * deposits/prepare sends; the funding answer's own word for it is 'project_closed', which a refusal may carry in
 * `reason` or in `eligibilityReason`. Both mean the same to the page. null: none the page knows.
 */
export function refusalReason(error: unknown): ConversionIneligible | 'event_ended' | null {
  const body = details(error);
  for (const reason of [body?.reason, body?.eligibilityReason]) {
    if (reason === 'event_ended') return 'event_ended';
    if (REASONS.includes(reason as ConversionIneligible)) return reason as ConversionIneligible;
  }
  return null;
}
