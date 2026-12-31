/**
 * What the pages say of a payment to a project: before the wallet is asked, after it has signed, and when NovaGift looks for an
 * earlier one. It asks nobody anything and remembers nothing. For useEventDeposit.ts, which decides when each sentence is said.
 */
import { prepareRefusal, timeLimitOf, type DepositRecord, type Funding, type PrepareRefusal, type ScanResult } from '@/api/funding.api';
import { nextAttemptAt, wallTime } from '@/lib/moneyFreshness';
import { formatXlm } from '@/lib/stellarAmount';
import { withStop } from '@/lib/formatTime';
import { ledgerName, type NamedLedger } from '@/lib/ledgerName';
import { dueOf, type Standing } from './depositAnswers';

/**
 * A payment past its time limit by this device's clock that was not found. That clock is no proof that the limit has
 * passed, and not found is no proof that nothing left the wallet (Horizon can lag): neither is said, and the payment is
 * kept until a check finds it or the sender chooses Pay again.
 */
export const UNRESOLVED_PAYMENT =
  "This payment was not found on Stellar, and it may still arrive. Check your wallet's history first. If it shows the payment left your account, press Check again: it can take a minute to appear.";
/** What Pay again does, said next to it: NovaGift's server decides from the ledger whether the first payment is over. */
export const PAY_AGAIN_NOTE =
  'Pay again has NovaGift check Stellar for the first payment once more; only if it can no longer arrive is your wallet asked for a new payment. Use it only if your wallet shows that the first payment did not leave your account.';
export const STILL_NOT_FOUND = 'The payment is still not found on Stellar.';
/**
 * Check again, for a payment held here past its time limit (review B5): the server looked, and it neither recorded
 * that payment nor holds its place for this project any more. It was never sent (the page was loaded again between
 * the approval and the sending, say), and it is no longer held.
 */
export const NEVER_MADE =
  'NovaGift checked Stellar: the payment that was held here was never made, and its time limit has passed, so it can no longer arrive. It is no longer held, and nothing left your wallet for it.';
/**
 * The same before its time limit, for a payment whose submit the network did not take: the server has proven it from the
 * owner's own history, where a different transaction holds its sequence number (server/src/lib/deposit-attempt.ts).
 */
export const NEVER_TAKEN =
  'NovaGift checked Stellar: the payment that was held here was never made, and another transaction of your account took its place, so it can no longer arrive. It is no longer held, and nothing left your wallet for it.';
/** What follows for a payment whose submit the network did not take: it is held, looked for by the page itself, and settled by the server. */
export const UNTIL_SETTLED = 'NovaGift keeps checking; Check again looks now. Your wallet will not be asked again until this is settled.';
/** The network did not take the submit, for a reason it would also give for a payment that has already arrived. */
export const NOT_TAKEN = `Not confirmed yet. This also happens when your wallet or another tab has already paid. ${UNTIL_SETTLED}`;
export const REPLACED_NOT_FOUND = 'This payment is still not found on Stellar.';
/** Before any wallet request, what is due is read again; when that read fails, nothing is asked. */
export const CANNOT_CHECK_DUE = 'NovaGift could not check what is still due, so your wallet was not asked. Please try again.';
/** The same refusal when the read was turned away by a temporary request limit (HTTP 429): say so, and when to try again. */
export const limitedDue = (error: unknown) =>
  `NovaGift could not check what is still due just now, so your wallet was not asked. This is a temporary limit on requests: try again at ${withStop(new Date(wallTime(nextAttemptAt(error, 1))).toLocaleTimeString())}`;
export const ALREADY_PAID = {
  gift: 'This gift is already paid in full, so your wallet was not asked.',
  project: 'This project is already funded in full, so your wallet was not asked.',
} as const;
/**
 * Before any wallet request the server prepares and reserves the payment (POST /deposits/prepare). While it does,
 * it looks on Stellar for a payment already made for this project: one approved in another browser or on another
 * device leaves no record in this one, and the recorded funding alone would call the project unpaid. These are the
 * answers when that look stops the payment.
 */
export const FOUND_EARLIER = {
  gift: 'A payment for this gift was already on Stellar. It is recorded now, and your wallet was not asked to pay again.',
  project: 'A payment for this project was already on Stellar. It is recorded now, and your wallet was not asked to pay again.',
} as const;
export const restDue = (subject: keyof typeof FOUND_EARLIER, due: bigint) =>
  `An earlier payment for this ${subject} was already on Stellar and is recorded now. ${formatXlm(due)} is still due, so your wallet was not asked. Check the amount and press again.`;
/** The look could not be completed (Stellar or NovaGift did not answer): nothing is asked, and Check again is offered. */
export const CANNOT_CHECK_EARLIER =
  'NovaGift could not check Stellar for an earlier payment, so your wallet was not asked. A payment you already approved may still be on its way. Press Check again in a moment.';

type Subject = keyof typeof FOUND_EARLIER;
/**
 * What a refusal did, by when it came: before the wallet was asked, or after it had signed. Then NovaGift discards the
 * signature and submits nothing. It asks every wallet only to sign, but it cannot see what a wallet does with what it
 * signed (some can submit by themselves), so it says what NovaGift did, never that nothing left the wallet: only the
 * ledger can say that, and Check again, which is then on offer, asks it.
 */
const outcomeOf = (signed: boolean) =>
  signed ? 'the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it)' : 'your wallet was not asked';
/**
 * Another window or device (or this page before it was loaded again) holds the project's one reservation, or this
 * wallet is paying another project: nothing is asked here. The time limit is the server's, shown when it sent one.
 * For this project the server may say so from its own records, without a look on Stellar, also when that payment
 * has already arrived: so before the wallet was asked the page offers Check again (which looks) and names it. And
 * the server goes on answering "in progress" until five seconds after that time, then needs a ledger closed after
 * it: "about ten seconds after that", never "shortly after".
 */
export function inProgress(subject: Subject, refusal: Extract<PrepareRefusal, { code: 'funding_in_progress' }>, signed: boolean, pastLimit = false): string {
  // The attempt in the way is a conversion from USDC (the first approval of the USDC route), not a deposit: until
  // its outcome is known the server prepares no payment for this project, whoever asks.
  if (!refusal.otherProjectId && refusal.attempt?.kind === 'CONVERSION') {
    const limit = timeLimitOf(refusal.attempt.validUntil);
    const check = signed ? '' : ', or press Check again now';
    if (pastLimit) {
      return `A conversion from USDC for this ${subject} is past its time limit, and NovaGift is confirming with Stellar that it can no longer happen, so ${outcomeOf(signed)}. Press again in about ten seconds${check}.`;
    }
    return limit === null
      ? `A conversion from USDC for this ${subject} is already in progress, so ${outcomeOf(signed)}. Until its outcome is known no payment for this ${subject} can be prepared. Press again in a few minutes${check}.`
      : `A conversion from USDC for this ${subject} is already in progress, so ${outcomeOf(signed)}. It can be completed until ${new Date(limit).toLocaleTimeString()}, and until its outcome is known no payment for this ${subject} can be prepared. Press again about ten seconds after that${check}.`;
  }
  if (refusal.otherProjectId) {
    return `A payment from this wallet for another project is already in progress, so ${outcomeOf(signed)}. Finish that payment first, or press again in a few minutes.`;
  }
  const until = timeLimitOf(refusal.attempt?.validUntil);
  const where = 'It was prepared in another window, on another device or before this page was loaded';
  const orCheck = signed ? '' : ', or press Check again now';
  // By the server's own word its time limit has passed and the ledger has not yet proven it over: no time that is
  // already past is named as one until which it "can be completed" (review N5).
  if (pastLimit) {
    return `A payment for this ${subject} was prepared in another window, on another device or before this page was loaded, and its time limit has passed. NovaGift is confirming with Stellar that it can no longer be completed, so ${outcomeOf(signed)}. Press again in about ten seconds${orCheck}.`;
  }
  return until === null
    ? `A payment for this ${subject} is already in progress, so ${outcomeOf(signed)}. ${where}. If it is not completed, press again in a few minutes${orCheck}.`
    : `A payment for this ${subject} is already in progress, so ${outcomeOf(signed)}. ${where}, and can be completed until ${withStop(new Date(until).toLocaleTimeString())} If it is not completed, press again about ten seconds after that${orCheck}.`;
}
/**
 * The server offers no payment for this project now (409 not_eligible). Reason event_ended: the host ended it;
 * reason gifts_sent: every gift was sent (Studio's own sentence for that, StandardProject.tsx). A payment made before
 * is still recorded, and Check again still finds one. Reason distribution_wallet: the owner's wallet is the account
 * gifts are paid from, which can fund nothing, so there is no earlier payment to look for; it is refused before any
 * wallet is asked. Any other reason, or none, is said in general words.
 * `signed`: the wallet had already answered, and its signature is discarded.
 */
export type ClosedReason = 'event_ended' | 'gifts_sent';
export const closedReason = (reason: string | null): ClosedReason | null => (reason === 'event_ended' || reason === 'gifts_sent' ? reason : null);
const endedWord = (subject: Subject) => (subject === 'gift' ? 'gift' : 'event');
const GIFTS_SENT = {
  gift: 'This gift was sent, so it takes no more funding',
  project: 'Gifts were sent, so this project takes no more funding',
} as const;
export const notEligible = (subject: Subject, reason: string | null, signed: boolean): string => {
  if (reason === 'event_ended') {
    return signed
      ? `This ${endedWord(subject)} has ended, so ${outcomeOf(true)}.`
      : `This ${endedWord(subject)} has ended, so no payment was prepared and your wallet was not asked. A payment you already made is still found by Check again.`;
  }
  if (reason === 'gifts_sent') {
    return signed
      ? `${GIFTS_SENT[subject]}: ${outcomeOf(true)}.`
      : `${GIFTS_SENT[subject]}. No payment was prepared and your wallet was not asked. A payment you already made is still found by Check again.`;
  }
  if (reason === 'distribution_wallet' && !signed) {
    return `The wallet that owns this ${subject} is the account NovaGift pays gifts from, so it cannot fund this ${subject}: no payment was prepared and your wallet was not asked.`;
  }
  return signed ? `This ${subject} cannot be funded now, so ${outcomeOf(true)}.` : `This ${subject} cannot be funded now, so no payment was prepared and your wallet was not asked.`;
};
/**
 * Check again found nothing where nothing can be paid now: the server said that the event has ended or that the gifts
 * were sent, or the page itself is closed for funding (null). It must not say that the project can be paid now.
 */
export const nothingEarlierAndClosed = (subject: Subject, reason: ClosedReason | null) =>
  reason === 'event_ended'
    ? `No earlier payment for this ${endedWord(subject)} was found on Stellar. This ${endedWord(subject)} has ended, so no new payment can be prepared for it.`
    : `No earlier payment for this ${subject} was found on Stellar. ${reason === 'gifts_sent' ? GIFTS_SENT[subject] : 'Funding is closed, so no new payment can be prepared for it'}.`;
/**
 * The server paces its look (one for a project and wallet every 15 seconds, 429 look_throttled otherwise). The wait
 * is spent on screen, never skipped. A payment the wallet has signed, held here or not, may arrive meanwhile, so only the
 * wallet is spoken for.
 */
export const lookingAgain = (subject: Subject, ms: number) =>
  `NovaGift looked for payments for this ${subject} a moment ago and is looking once more. This takes about ${Math.ceil(ms / 1000)} seconds, and your wallet is not asked meanwhile.`;
/**
 * The longest such a wait is spent: the server's pace and a margin. A press that pays holds the payment lock while
 * it waits, so anything longer is not waited out: the page says it could not check and offers Check again.
 */
export const LOOK_WAIT_MAX_MS = 20_000;
/**
 * The server has not read this wallet's payment history up to now yet. An incomplete history authorizes nothing,
 * by any control: the page offers Check again (the server reads on), never a way to pay past it.
 */
export const stillReading = (subject: Subject) =>
  `NovaGift is still reading this wallet's earlier payments on Stellar, to be sure this ${subject} is not paid twice, so your wallet was not asked. Press Check again in a moment.`;
/** The server's view of Stellar does not reach back far enough: asking again cannot help; a payment already made is recorded by its hash. */
export const cannotReadHistory = (subject: Subject) =>
  `NovaGift cannot read far enough back in this wallet's earlier payments on Stellar to be sure this ${subject} is not paid twice, so this cannot be checked here and your wallet was not asked. ${
    subject === 'gift'
      ? "If you have already paid, open this gift under Studio projects and paste that payment's transaction hash there."
      : "If you have already paid, paste that payment's transaction hash above to record it."
  }`;
/**
 * A payment the server reserved earlier is on the ledger, and the deposit rules refuse it (502 attempt_unverifiable).
 * No later look changes that, so Check again is not offered for it: it takes NovaGift support (review B4).
 */
export const cannotBeMatched = (subject: Subject, signed: boolean, error: unknown) => {
  const refusal = prepareRefusal(error);
  // Another project of the same wallet, when the server says so: this project is not blamed for it.
  if (refusal?.code === 'attempt_unverifiable' && refusal.otherProjectId !== undefined) {
    return `A payment prepared earlier for another project of this wallet is on Stellar, but NovaGift could not match it to that project, so ${
      signed
        ? `${outcomeOf(true)}. This needs NovaGift support.`
        : 'no payment was prepared and your wallet was not asked. This needs NovaGift support: nothing more can be paid from this wallet through NovaGift until that is settled.'
    }`;
  }
  return signed
    ? `A payment prepared earlier for this ${subject} is on Stellar, but NovaGift could not match it to this ${subject}, so ${outcomeOf(true)}. This needs NovaGift support.`
    : `A payment prepared earlier for this ${subject} is on Stellar, but NovaGift could not match it to this ${subject}, so no payment was prepared and your wallet was not asked. This needs NovaGift support: nothing more can be paid for it from here until that is settled.`;
};
/** This window's own reservation is past its time limit, and the ledger has not yet proven that it never arrived. */
export const expiredBeforeAsking = (subject: Subject) =>
  `The payment NovaGift prepared for this ${subject} has passed its time limit, and NovaGift is checking on Stellar whether it arrived, so your wallet was not asked. Press again in a few seconds.`;
const NOT_ENOUGH_XLM = "Your wallet's account does not hold enough XLM for this payment, so your wallet was not asked.";
export const notEnoughXlm = (neededAtomic: string | null) =>
  `${NOT_ENOUGH_XLM} ${
    neededAtomic ? `It needs ${formatXlm(neededAtomic)} to spend (the amount and the network fee)` : 'It needs the amount and the network fee'
  }, beyond the minimum that Stellar makes every account keep. Add XLM to it and press again.`;
/** The payment was refused for too little XLM: a smaller amount is the other way on (GiftPayment). */
export const isNotEnoughXlm = (error: string) => error.startsWith(NOT_ENOUGH_XLM);
/** 503 network_fee_high: the server looked, found nothing earlier and prepared nothing, so there is nothing to check again. */
export const NETWORK_FEE_HIGH = 'The Stellar network asks for an unusually high fee right now, so no payment was prepared and your wallet was not asked. Try again later.';
/** After the wallet signed, the server is asked once more; these are the answers that keep the payment from being sent. */
export const NOT_SENT = outcomeOf(true);
export const notConfirmed = `NovaGift could not confirm this payment with its server just now, so ${NOT_SENT}. Press again to pay.`;
/** The same asking was refused because the sign-in ended meanwhile (sign-ins last fifteen minutes): pressing again alone would not help. */
export const signInEnded = `Your sign-in ended before this payment could be confirmed with NovaGift, so ${NOT_SENT}. Sign in again and press once more: your wallet will be asked again.`;
/**
 * The same, said by the next panel: on the Studio project page the sign-in's end replaces the whole page with the
 * connect panel, so the sentence above is gone before it can be read. It is left as a note (reservationKey.ts) and
 * shown once, after signing in again (review D2).
 */
export const SIGNED_IN_AGAIN =
  'Your sign-in ended before the payment you approved could be confirmed with NovaGift, so it was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). You are signed in again: press once more and your wallet will be asked again.';
/** The first question of a press, what is still due, was refused because the sign-in had ended. */
export const SIGN_IN_FIRST = 'Your sign-in has ended, so NovaGift could not check what is still due and your wallet was not asked. Sign in again and press once more.';
export const SIGNED_IN = 'You are signed in again. Press once more to go on.';
/** The sign-in ended: `approved` when a payment had been approved in the wallet by then. The payment step offers to sign in again. */
export class SignInEndedError extends Error {
  constructor(
    message: string,
    readonly approved: boolean,
  ) {
    super(message);
    this.name = 'SignInEndedError';
  }
}
export const isSignInEnded = (error: unknown): boolean => error instanceof SignInEndedError || (error as { code?: string } | null)?.code === 'AUTH_REQUIRED';
/** The panel was left before the approved payment could be sent: said by the next panel, once, as the ended sign-in is. */
export const LEFT_BEFORE_SENDING =
  'You left this page before the payment you approved could be confirmed with NovaGift, so it was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). Press once more and your wallet will be asked again.';
export const expiredAfterSigning = `The payment's time limit passed before it could be sent, so ${NOT_SENT}. Press again in a few seconds for a new one.`;
export const closedAfterSigning = `Funding was closed while your wallet was open, so ${NOT_SENT}.`;
export const coveredAfterSigning = (subject: Subject) => `This ${subject} is already ${subject === 'gift' ? 'paid' : 'funded'} in full, so ${NOT_SENT}.`;
export const anotherPrepared = (subject: Subject) =>
  `NovaGift now holds a different payment for this ${subject} than the one your wallet was shown, so ${NOT_SENT}. Press again to pay.`;
/** The asking after the wallet signed found that very payment recorded: it reached Stellar (whoever sent it), so it is never said not to have left the wallet. */
export const SIGNED_AND_RECORDED = 'The payment you just approved is already on Stellar, and NovaGift has recorded it.';
export class SignedPaymentRecorded extends Error {
  constructor(readonly deposit: DepositRecord) {
    super(SIGNED_AND_RECORDED);
    this.name = 'SignedPaymentRecorded';
  }
}
/** The second answer names the payment by its hash and yet carries another transaction, or another network: it confirms nothing. */
export const notTheSamePayment = `NovaGift's confirmation did not describe the same payment that your wallet was shown, so ${NOT_SENT}. Press again to pay.`;
export const walletChanged = `Another wallet took over this page while your wallet was open, so ${NOT_SENT}.`;
/**
 * Check again, and this window's own reservation is past its time limit by the server's clock while the ledger has
 * not yet proven that it expired: the server settles that within a few seconds, so Check again stays on offer.
 */
export const EARLIER_PAST_LIMIT =
  "The earlier payment's time limit has passed, and NovaGift is checking on Stellar whether it was made. This takes a few seconds: press Check again in a moment.";
export const notSettled = (subject: Subject) =>
  `NovaGift could not confirm on Stellar that the earlier payment for this ${subject} was never made, more than ten minutes after its time limit. Until that is settled, nothing more can be prepared for this ${subject} from this wallet. ${
    subject === 'gift'
      ? "If you did pay, open this gift under Studio projects and paste that payment's transaction hash there to verify it."
      : "If you did pay, paste that payment's transaction hash above to verify it."
  } If you did not, contact NovaGift support. Check again looks on Stellar once more.`;
/**
 * The server hands its stored transaction out until its time limit, also with seconds left (after a declined wallet,
 * say). A wallet request takes a person a while, so with less than this left by the server's own time the wallet is
 * not asked: the approval would come too late and be thrown away (review N2). Only before the wallet is asked; a
 * payment that is already signed is sent whatever is left, unless its limit has passed when the confirmation is here.
 */
export const TOO_CLOSE_MS = 30_000;
export const tooCloseToLimit = (subject: Subject, until: number) =>
  `The payment NovaGift prepared for this ${subject} is too close to its time limit (${new Date(until).toLocaleTimeString()}) to be approved in time, so your wallet was not asked. Press again about ten seconds after that time: a new payment is prepared then.`;
/**
 * The server refused with funding_changed, yet the amount it says is due is the one this page sent (review B3): what
 * differs is this window's own earlier reservation, prepared for another amount and still within its time limit.
 * `until` is that limit when this page was given the earlier transaction.
 */
export const otherAmountReserved = (subject: Subject, until: number | null) =>
  until === null
    ? `A payment NovaGift prepared earlier for this ${subject}, for another amount, is still within its time limit, so a new one cannot be prepared yet and your wallet was not asked. Press again in a couple of minutes.`
    : `A payment NovaGift prepared earlier for this ${subject}, for another amount, is still within its time limit (until ${new Date(until).toLocaleTimeString()}), so a new one cannot be prepared yet and your wallet was not asked. Press again shortly after that.`;
/** Pay again, and the server still stands behind the first payment itself: it is not over, so nothing replaces it. */
export const firstStillValid = (until: number | null) =>
  until === null
    ? 'Your first payment can still arrive, so nothing was replaced and your wallet was not asked. Press Check again in a moment.'
    : `Your first payment can still arrive: NovaGift holds its place until ${new Date(until).toLocaleTimeString()}, so nothing was replaced and your wallet was not asked. Press Check again after that.`;
/** Pay again looks for the first payment by its hash before the server is asked; when that look gets no answer, nothing is asked. */
export const CANNOT_CHECK_FIRST =
  'NovaGift could not check for your first payment just now, so your wallet was not asked. Press Check again in a moment.';
/** Pay again, and the funding read first lists the first payment. */
export const FIRST_RECORDED = 'Your first payment is recorded, so it was not replaced and your wallet was not asked.';
/**
 * What is said of such an `earlier` one until a look: whether it was approved, arrived or can still arrive is not known here.
 * After its time limit by this device's clock other words, with the day when it was not today. That clock is no proof, and a
 * wallet that said "declined" can have sent it all the same: so neither that it is over is said, nor that it never arrived.
 */
export const preparedEarlier = (what: 'event' | 'project' | 'gift', payment: Standing): string => {
  const [now, limit, amount] = [new Date(), new Date(payment.validUntil), formatXlm(payment.amountAtomic)];
  if (now <= limit) return `A payment of ${amount} that NovaGift prepared here earlier for this ${what} may still arrive: it could be completed until ${withStop(limit.toLocaleTimeString())} Check again looks for it on Stellar.`;
  const until = now.toDateString() === limit.toDateString() ? limit.toLocaleTimeString() : limit.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
  return `NovaGift prepared a payment of ${amount} here earlier for this ${what}. It could be completed until ${withStop(until)} If your wallet sent it, Check again finds it.`;
};
/** The same when the scan for payments from other wallets could not be asked: what was not looked at is said, never "You can pay now" alone. */
export const nothingEarlierButNotLooked = (subject: Subject) =>
  `No earlier payment for this ${subject} was found on Stellar, but NovaGift could not look for one from another wallet just now. Press Check again in a moment, or pay now.`;
export const NOT_LOOKED_AND_CLOSED = 'NovaGift could not look for one from another wallet just now: press Check again in a moment.';
/**
 * Check again, and the payment this window prepared is still within its time limit: it can arrive any moment, also when
 * NovaGift did not send it (the wallet can have). So nobody is told to pay beside it. The pay button may stay: with the
 * amount unchanged the server hands this window the very same transaction, which the ledger takes once at most. Only while
 * the reservation is open, though: settled elsewhere meanwhile, the next press is handed another one, and the sentence says so.
 * `offered`: the pay button is on the page. `tooClose`: a press now would not ask the wallet any more (TOO_CLOSE_MS).
 */
export const ownStillOpen = (subject: Subject, limit: number, amountAtomic: string, due: bigint, offered: boolean, tooClose: boolean): string => {
  const stands = `The payment NovaGift prepared here for this ${subject} can still arrive until ${new Date(limit).toLocaleTimeString()}, so do not make another payment for it.`;
  const lookLater = 'Press Check again after that time.';
  if (!offered || !/^\d+$/.test(amountAtomic)) return `${stands} ${lookLater}`;
  if (BigInt(amountAtomic) !== due) return `${stands} It is for ${formatXlm(amountAtomic)}, not for the ${formatXlm(due)} due now, so no other payment can be prepared before that time. ${lookLater}`;
  if (tooClose) return `${stands} That time is too close for your wallet to be asked again. Press Check again about ten seconds after it.`;
  const button = subject === 'gift' ? `Approve ${formatXlm(due)} in your wallet` : 'Fund with wallet';
  return `${stands} ${lookLater} As long as it is open, pressing ${button} asks your wallet for this same payment again, not for a second one.`;
};
/** The scan did not read back to the project's start. (The look at this wallet's own payments did.) */
export const ONLY_RECENT_ELSEWHERE = 'Of payments from other wallets, only recent ones were checked.';
/**
 * The sentences that invite to pay, to convert, or to press again for either. ("Press Check again" is none: it only looks.
 * Nor is when to look for a missing payment again.)
 */
const INVITES =
  /\bpress (?:again|once more)\b|\bpay now\b|\byou can pay\b|\bpressing .+ asks your wallet\b|\bchoose Pay again\b|\b(?:get|ask for) a (?:new )?quote\b|^Fund the event with\b|\bwallet\b.* try again\.$|^(?:Please try again|Try again (?:later|shortly))\.$|: try again at /i;
/**
 * What was said before funding was closed, without the sentences that invite to pay; null when nothing else was said. All
 * the others stay as they are: what became of money, what may still arrive, and that Check again finds it.
 */
export const withoutInvitation = (text: string): string | null =>
  text
    .replace(/([.!?]) (?=[A-Z])/g, '$1\n')
    .split('\n')
    .filter((sentence) => !INVITES.test(sentence))
    .join(' ') || null;
/**
 * A press that was refused before the wallet was asked, because another payment or conversion was under way: in another
 * tab (paymentLock.ts), or by the server's records (inProgress). Once nothing is due that one has arrived or is not needed,
 * and there is nothing left to finish, cancel or press again. What became of an approved payment is no such sentence.
 */
export const REFUSED_FOR_ANOTHER = /^A (?:payment|conversion)\b.*\bso your wallet was not asked\b/;
/** Check again after an approval that NovaGift did not send, on a project another payment has paid by then. (The wallet was asked.) */
export const NOTHING_ELSE = {
  gift: 'No other payment for this gift was found on Stellar. It is already paid in full.',
  project: 'No other payment for this project was found on Stellar. It is already funded in full.',
} as const;
export const NOTHING_EARLIER = {
  gift: 'No earlier payment for this gift was found on Stellar. You can pay now.',
  project: 'No earlier payment for this project was found on Stellar. You can pay now.',
} as const;
export const HELD_ELSEWHERE = 'An earlier payment is still being confirmed. Check it first; it will not be paid twice.';
/** Only for a payment whose submit the network accepted while this page was open. */
export const STILL_RECORDING =
  'Your payment reached Stellar, but NovaGift has not recorded it yet. It keeps checking by itself, and your wallet will not be asked to pay again.';
/** For every other payment held here: a submit without an answer, or a page loaded again since the approval, proves neither that it arrived nor that it did not. */
export const NOT_KNOWN_YET =
  'It is not known yet whether your payment reached Stellar, and NovaGift has not recorded it yet. It keeps checking by itself, and your wallet will not be asked to pay again.';
/**
 * The wallet did not answer the request to sign within the two minutes the wallet layer waits (lib/wallet/kit). Its
 * window may still be open, and it may have sent the payment without answering: the outcome is unknown.
 */
export const WALLET_SILENT = `Your wallet did not answer. If a wallet window was blocked, allow pop-ups for this site. ${NOT_KNOWN_YET}`;

/** The page was closed for funding (the event ended, or the gifts were sent) while a press was on its way. */
export const CLOSED_MEANWHILE = 'Funding was closed while this payment was being prepared, so your wallet was not asked.';
/**
 * The amount due alone does not say that nothing has happened since the page showed it: 5 paid and requested back leave the
 * same 5 due (review 9, B3). A press goes on only when what came in and what was requested back are the same as well.
 */
export const fundingChanged = (subject: Subject, now: Funding, signed: boolean) =>
  `The funding of this ${subject} has changed since this page showed it (now ${formatXlm(now.fundedAtomic)} paid in, ${formatXlm(now.refundedAtomic)} requested back, ${formatXlm(dueOf(now))} due), so ${outcomeOf(signed)}. Check the amounts and press again.`;
/** The front page asks for one gift once: when all of its money was requested back, the sender goes on in Studio. */
export const takenBack = (signed: boolean) =>
  `The money paid into this gift was requested back, so ${outcomeOf(signed)}. Open this gift under Studio projects to see the refund or to fund it again.`;
/** What the card calls the money's owner, in the notices after a payment: an event, a gift project or one gift. */
export type Named = 'event' | 'project' | 'gift';
export const anotherPayment = (named: Named) =>
  `A payment for this ${named} was approved in another tab while your wallet was open, so this one was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). The other payment is shown below while it is confirmed.`;
export const refusedPayment = (named: Named) =>
  `A payment with this ${named}'s memo arrived from a different wallet, so it cannot be counted. Only payments from the ${named}'s own wallet are credited.`;

/** The host's own scan was asked for too soon after the last one: the server's wait is respected here. */
export const tooSoon = (ms: number) => `NovaGift looked for payments a moment ago. Try again in ${Math.ceil(ms / 1000)} seconds.`;
/** What a look found (the scan, or the server's look while it prepares a payment), in the words the panel has always used. */
export const foundText = (scan: Pick<ScanResult, 'recorded'>, named: Named) =>
  scan.recorded
    ? `Found and recorded ${scan.recorded === 1 ? 'a payment' : `${scan.recorded} payments`} for this ${named}.`
    : `No unrecorded payment for this ${named} was found.`;

export const alreadyRecorded = (named: Named) => `That deposit was already recorded for this ${named}.`;
/** The headline of a deposit that was verified now. It names the ledger that the server has named, and none until then. */
export const verifiedText = (amountAtomic: string, ledger: NamedLedger): string => {
  const where = ledgerName(ledger);
  return `Deposit of ${formatXlm(amountAtomic)} verified${where ? ` on ${where}` : ''}.`;
};
/** Check again for a held payment, asked too soon after the last scan. Said only while that payment is held: then the page does keep checking. */
export const KEEPS_CHECKING = 'NovaGift looked for this payment a moment ago. It keeps checking by itself.';

/** What a scan adds to the host's message: refused payments, and a history that was not read to the start. */
export function scanNotes(scan: ScanResult, named: Named): string {
  const notes = [];
  if (scan.refused) notes.push(refusedPayment(named));
  if (scan.complete === false) notes.push('Only recent payments could be checked.');
  return notes.join(' ');
}
