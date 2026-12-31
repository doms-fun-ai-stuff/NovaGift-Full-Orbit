/**
 * What the USDC route of the funding card says of a refusal, a look and a finished conversion, and how it writes amounts and rates
 * in USDC. It asks nobody anything and remembers nothing. useUsdcConversion.ts says these sentences, and has the rules for them at
 * its top; the few that need what the hook knows are there.
 */
import { ApiError } from '@/lib/api/errors';
import {
  CONVERSION_MESSAGES,
  refusalIsElsewhere,
  refusalNeeded,
  refusalReason,
  UNVERIFIABLE_ELSEWHERE,
  type ConversionAttempt,
  type DepositFailure,
} from '@/api/conversion.api';
import { lookRetryAfterMs } from '@/api/funding.api';
import { errorCode, errorText } from '@/api/http';
import { formatXlm } from '@/lib/stellarAmount';
import { withStop } from '@/lib/formatTime';
import { RigWalletOnlyError } from '@/lib/wallet/rigWallet';
import { ConversionIsolationError } from '@/services/usdcConversion';
import { OtherAnswerError } from './usdcConversionAnswers';
import type { ConversionRefusal, ConversionNotice } from './usdcConversionTypes';

/** The timeout message of a look at what became of a conversion (lookFailed words it): that one may have happened. */
export const LOOK_UNANSWERED = 'NovaGift did not answer in time';

const fixed7 = (atomic: string | bigint) => `${(BigInt(atomic) / 10_000_000n).toString()}.${(BigInt(atomic) % 10_000_000n).toString().padStart(7, '0')}`;
/** USDC as the owner writes it: always seven decimals, "1.2060000 USDC". */
export const formatUsdc = (atomic: string | bigint) => `${fixed7(atomic)} USDC`;

/**
 * A rate in USDC for one XLM, from whole stroops and rounded up: ceil(sourceAtomic x 10^7 / destAtomic), in USDC
 * stroops. Rounded up so that the rate shown is never better than the one the amounts give.
 */
export function rateUpAtomic(sourceAtomic: string | bigint, destAtomic: string | bigint): bigint {
  const dest = BigInt(destAtomic);
  if (dest <= 0n) throw new RangeError('A rate needs an amount of XLM above zero.');
  return (BigInt(sourceAtomic) * 10_000_000n + dest - 1n) / dest;
}
/** "0.2010000 USDC for 1 XLM". */
export const formatRate = (sourceAtomic: string | bigint, destAtomic: string | bigint) => `${fixed7(rateUpAtomic(sourceAtomic, destAtomic))} USDC for 1 XLM`;

const XLM_INSTEAD = new Set(['no_route', 'no_trustline', 'not_authorized', 'insufficient_usdc', 'wrong_issuer', 'conversion_disabled', 'not_eligible']);

/** An ended event, before the wallet was asked. Worded as the deposit hook words its own refusal. */
export const EVENT_ENDED =
  'This event has ended, so no conversion was prepared and your wallet was not asked. A payment you already made is still found by Look for a missing payment.';
/** The server's look was put off twice in a row. */
const lookPutOff = (ms: number) =>
  `NovaGift looked at Stellar for this event a moment ago and has to wait before it looks again, so nothing was started. Press again in about ${Math.ceil(ms / 1000)} seconds.`;
/** Said on screen while the server's pace is waited out, once. */
export const lookingAgain = (ms: number) =>
  `NovaGift looked at Stellar for this event a moment ago and is looking once more. This takes about ${Math.ceil(ms / 1000)} seconds, and your wallet is not asked meanwhile.`;
const STILL_READING =
  "NovaGift is still reading this wallet's earlier payments on Stellar, to be sure this event is not paid twice, so no price was asked for and your wallet was not asked. Press again in a moment.";
const CANNOT_READ_HISTORY =
  "NovaGift cannot read far enough back in this wallet's earlier payments on Stellar to be sure this event is not paid twice, so this cannot be checked here: no price was asked for and your wallet was not asked. If you already paid for this event, paste the payment's transaction hash below.";
export const FOUND_EARLIER = 'A payment for this event was already on Stellar. It is recorded now, and no conversion was started.';
export const foundAndRest = (due: string) =>
  `An earlier payment for this event was already on Stellar and is recorded now. ${formatXlm(due)} is still due, so no conversion was started and your wallet was not asked. Check the amount, then get a new quote.`;
/** What became of an approval that NovaGift did not use: what NovaGift did, and that Stellar says the rest. */
export const FOUND_IF_SENT = 'If your wallet sent it by itself, NovaGift finds it: it keeps checking Stellar for this conversion.';
/** Said by the next card, once, for the one that was gone (conversionNote.ts). */
export const NOTE_WORDS = {
  sign_in_ended: `Your sign-in ended before the conversion in your wallet could be confirmed with NovaGift, so it was not sent to Stellar by NovaGift. ${FOUND_IF_SENT} You are signed in again.`,
  panel_left: `You left this page while your wallet was open for a conversion, or before NovaGift could confirm it, so it was not sent to Stellar by NovaGift. ${FOUND_IF_SENT}`,
} as const;
/** The page was closed for funding (the event ended) while a press was on its way. Worded as the deposit hook's own. */
export const CLOSED_MEANWHILE = 'Funding was closed while this conversion was being prepared, so your wallet was not asked.';
/** The network did not take the submit, which it also does not when the same conversion has already arrived. Worded as the deposit hook's own. */
export const NOT_CONFIRMED =
  'Not confirmed yet. This also happens when your wallet or another tab has already sent the conversion. NovaGift keeps checking; Check again looks now.';
/** The first preparation was asked for, its answer never came, and NovaGift holds a conversion for this event. */
export const PREPARED_UNHEARD = "NovaGift's answer did not arrive or could not be used, so your wallet was not asked. What NovaGift has prepared for this event is shown here.";
export const STATE_NOT_READ = 'NovaGift could not be reached, so this is still being checked. Press Check again in a moment.';
/** The look for a payment after a conversion named nothing. What can be done now is on the card. */
export const NONE_FOUND = 'No earlier payment from your wallet for this event was found on Stellar.';
/** A live quote of another event of this wallet: a wallet has one at a time. */
export const quoteElsewhere = (seconds: number) =>
  `A quote for another event of this wallet is still open, so no quote was made here. It is only a price: nothing was converted with it. You can ask for a quote here in about ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;
const clockTime = (ms: number) => new Date(ms).toLocaleTimeString();
/** A deposit is in the way (409 funding_in_progress from a conversion route). */
export const PAYMENT_IN_THE_WAY = 'A payment for this event is already in progress, so no conversion was started and your wallet was not asked.';
export const paymentInTheWay = (until: number | null) =>
  until === null
    ? `${PAYMENT_IN_THE_WAY} If it is not completed, press again in a few minutes.`
    : `${PAYMENT_IN_THE_WAY} It can be completed until ${withStop(clockTime(until))} If it is not completed, press again about ten seconds after that.`;

/**
 * Refusals of a press that started nothing: what to do instead, or when to press again. Once nothing is due there is nothing
 * left to press for, and "Funded" beside them would contradict them. What is not listed here stays (support, the sign-in).
 */
const ONLY_WHILE_DUE = new Set([...XLM_INSTEAD, 'insufficient_fee_balance', 'network_fee_high', 'history_incomplete', 'history_unreachable', 'look_throttled', 'quote_expired']);
export const refusalOf = (error: unknown): ConversionRefusal => {
  const said = refusalWords(error);
  return ONLY_WHILE_DUE.has(said.code) ? { ...said, whileDue: true } : said;
};
/** A refusal from the server, worded for the organizer, with the amount it names when it names one. */
function refusalWords(error: unknown): ConversionRefusal {
  const code = errorCode(error);
  const needed = refusalNeeded(error);
  // The server refuses a wallet with nothing spendable before it reads a price, and then names no amount.
  if (code === 'insufficient_usdc' && !needed) {
    return { code, offerXlm: true, message: 'Your wallet has no USDC available to spend, so no price was looked up. Your event is unchanged. You can pay with XLM.' };
  }
  if (code === 'insufficient_usdc' && needed) {
    return {
      code,
      offerXlm: true,
      message: `Your wallet does not have enough USDC available: this conversion can spend up to ${formatUsdc(needed)}. Your event is unchanged. You can pay with XLM.`,
    };
  }
  // XLM for the fees is what is missing, so paying the whole amount in XLM cannot work either: it is not offered.
  if (code === 'insufficient_fee_balance') {
    // An estimate: the fee of the second approval is read again when that one is prepared.
    const need = needed ? `: the two approvals need about ${formatXlm(needed)} between them` : '';
    return {
      code,
      offerXlm: false,
      message: `Your wallet does not have enough XLM available for the network fees${need}. Add XLM to your wallet, then ask for a quote again. Your event is unchanged.`,
    };
  }
  if (code === 'history_incomplete') return { code, offerXlm: false, message: STILL_READING };
  if (code === 'history_unreachable') return { code, offerXlm: false, message: CANNOT_READ_HISTORY };
  if (code === 'look_throttled') return { code, offerXlm: false, message: lookPutOff(lookRetryAfterMs(error) ?? 15_000) };
  if (error instanceof ConversionIsolationError || error instanceof RigWalletOnlyError) return { code: 'not_local_simulation', message: error.message, offerXlm: true };
  if (code === 'attempt_unverifiable' && refusalIsElsewhere(error)) return { code, offerXlm: false, message: UNVERIFIABLE_ELSEWHERE };
  if (code === 'not_eligible' && refusalReason(error) === 'unresolved_attempt') {
    return { code, offerXlm: false, message: 'Something that was prepared for this event earlier is not settled yet, so nothing was started. Press again in a few minutes.' };
  }
  if (code && CONVERSION_MESSAGES[code]) return { code, message: errorText(error), offerXlm: XLM_INSTEAD.has(code) };
  if ((error as { code?: string } | null)?.code === 'AUTH_REQUIRED') {
    return { code: 'session_ended', offerXlm: false, message: 'Your Studio session has ended, so nothing was started. Sign in again to continue.' };
  }
  return { code: code ?? 'failed', message: errorText(error), offerXlm: false };
}

/**
 * Why an approval the wallet gave was not sent, as the reason clause of one sentence. Each is what the server
 * answered when it was asked again with the same key.
 */
export const NOT_SENT_REASONS: Readonly<Record<string, string>> = {
  quote_expired: 'the quote it was made from has expired',
  funding_changed: 'this event, or the amount due for it, was changed after it was prepared',
  nothing_due: 'nothing is due for this event any more',
  conversion_disabled: 'paying from USDC has been switched off',
  not_eligible: 'this event can no longer be funded this way',
  event_ended: 'this event has ended',
  forbidden: 'only the wallet that owns this event can fund it',
  insufficient_usdc: 'your wallet no longer has enough USDC available for it',
  insufficient_fee_balance: 'your wallet no longer has enough XLM available for the network fees',
  not_authorized: "your wallet's USDC line is no longer authorized",
  no_trustline: 'your wallet no longer has a USDC line',
  account_not_found: 'your wallet account could not be found on this network',
  history_incomplete: "NovaGift is still reading this wallet's earlier payments on Stellar",
  history_unreachable: "NovaGift cannot read far enough back in this wallet's earlier payments on Stellar",
  // To the preparing key this means: the server holds the transaction and will not hand it out again, because the
  // account has made another transaction since. To any other key: it was prepared in another window.
  conversion_pending: 'it can no longer be used: your wallet has made another transaction since it was prepared, or it was prepared in another window',
  funding_in_progress: 'a payment for this event is in progress',
  attempt_unverifiable: 'a transaction prepared earlier is on Stellar and NovaGift could not match it to this event',
  idempotency_conflict: 'NovaGift no longer hands this transaction out',
};

/** Why a look at what became of a conversion failed, by the server's code. */
const LOOK_FAILED: Record<string, string> = {
  horizon_unavailable: 'NovaGift could not read Stellar',
  rate_limited: 'NovaGift was asked too often in a short time',
  look_throttled: 'NovaGift was asked too often in a short time',
  forbidden: 'NovaGift checks this only for the wallet that owns this event',
};
/** Of a conversion that was prepared (lookFailed). */
export const OUTCOME_UNKNOWN = 'the outcome of this conversion is not known yet: it may have happened';
/**
 * Check again, or Ask my wallet again, was not answered with what became of the conversion. These sentences are its own: the refusals of a press
 * that starts something say that nothing was started or asked, and this conversion may have happened. unknown: what is
 * not known, as the clause after "so".
 */
export function lookFailed(error: unknown, unknown: string): ConversionRefusal {
  const code = (error as { code?: string } | null)?.code;
  const seconds = error instanceof ApiError && error.status === 429 && error.retryAt !== undefined ? Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000)) : null;
  let why = LOOK_FAILED[code ?? ''] ?? 'NovaGift could not check it just now';
  let next = `Press Check again ${seconds === null ? 'in a moment' : `in about ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`} to look once more.`;
  if (code === 'AUTH_REQUIRED') {
    why = 'Your Studio session has ended';
    next = 'Sign in again, then press Check again to look once more.';
  } else if (code === 'forbidden') next = 'Sign in with that wallet, then press Check again to look once more.';
  else if (code === 'attempt_unverifiable') {
    why = `A transaction prepared for ${refusalIsElsewhere(error) ? 'another event of this wallet' : 'this event'} is on Stellar, but NovaGift could not match it`;
    next = 'This needs NovaGift support. Check again looks once more.';
  } else if (error instanceof ApiError) {
    if (error.isNetworkError) why = 'NovaGift could not be reached';
  } else if (error instanceof OtherAnswerError) why = 'NovaGift answered about something else';
  else if (error instanceof Error && error.message === LOOK_UNANSWERED) why = LOOK_UNANSWERED;
  else why = "NovaGift's answer could not be read";
  return { code: code === 'AUTH_REQUIRED' ? 'session_ended' : (code ?? 'outcome_unknown'), offerXlm: false, message: `${why}, so ${unknown}. ${next}` };
}

/** A deposit that was included in a ledger and failed there: what is known is said, the fee included. */
export function depositFailureText(failure: DepositFailure): string {
  const fee = BigInt(failure.feeChargedAtomic) > 0n ? ` Its network fee of ${formatXlm(failure.feeChargedAtomic)} was charged to your wallet.` : '';
  return `A payment to fund this event reached Stellar and failed there${failure.resultCode ? ` (${failure.resultCode})` : ''}. The event was not funded by it.${fee}`;
}

/** Why Stellar failed a conversion, by Horizon's own name for the result. */
const FAILURE_WORDS: Record<string, string> = {
  op_over_source_max: 'the price moved above your maximum, so Stellar cancelled it',
  op_too_few_offers: 'there was no longer enough XLM on offer at any price',
  op_underfunded: 'your wallet did not have enough USDC available',
  op_src_no_trust: 'your wallet has no USDC line',
  op_src_not_authorized: "your wallet's USDC line is not authorized",
};

/**
 * What a finished conversion means, in the panel's words. "No USDC was spent" and "No USDC left your wallet" stand on
 * the ledger alone: the server says FAILED only for a transaction it found on the ledger as failed, and EXPIRED (of a
 * prepared conversion) only on its proof that the transaction never arrived and no longer can
 * (server/src/lib/conversion-settle.ts, deposit-attempt.ts). Nothing is said here about the event: it can have been funded
 * another way, changed or ended since, and what can be done now is read from it when the notice is shown (whatNow).
 */
export function outcomeNotice(attempt: ConversionAttempt): ConversionNotice | null {
  if (attempt.state === 'FAILED') {
    const why = FAILURE_WORDS[attempt.failureCode ?? ''] ?? `Stellar refused it${attempt.failureCode ? ` (${attempt.failureCode})` : ''}`;
    const fee = attempt.feeChargedAtomic ? ` The network fee of ${formatXlm(attempt.feeChargedAtomic)} was charged.` : '';
    return {
      code: attempt.failureCode ?? 'failed',
      text: `The conversion did not go through: ${why}. No USDC was spent.${fee}`,
      over: true,
    };
  }
  if (attempt.state === 'EXPIRED' && attempt.txHash === null) {
    return { code: 'not_prepared', text: 'No conversion was prepared, and your wallet was not asked for one.', over: true };
  }
  if (attempt.state === 'EXPIRED') {
    return {
      code: 'expired',
      text: 'The conversion did not happen, and it no longer can: it did not reach Stellar before its time limit, or another transaction from your wallet took its place. No USDC left your wallet for it.',
      over: true,
    };
  }
  if (attempt.state === 'CLOSED') {
    return {
      code: 'closed',
      text: `Nothing more is being paid for this event from this conversion. The ${formatXlm(attempt.destAtomic)} you converted arrived in your wallet and is yours.`,
    };
  }
  return null;
}
