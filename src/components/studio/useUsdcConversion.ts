/**
 * Option C: funding a Studio event from USDC, as the organizer's panel sees it.
 *
 * Two separate approvals. First the organizer converts USDC into exactly the XLM still due, in their own wallet;
 * then, on a separate press, they fund the event with that XLM. The second approval is nothing but the ordinary
 * deposit: Fund event and Resume funding call the deposit hook's payWithWallet (useEventDeposit, which this hook
 * is given) and nothing else, so it is prepared and reserved by POST /deposits/prepare like every payment.
 *
 * The first approval is prepared and reserved by the server too (one released transaction per project and per
 * wallet at a time, a deposit or a conversion). It is asked for with this window's key, the same key the deposit
 * hook uses (reservationKey.ts): the server hands the transaction only to that key, and after the wallet answers
 * the same key asks once more before anything is submitted. The quote has a key of its own (quoteMemory.ts),
 * which is never used as the window's.
 *
 * Rules this hook keeps:
 *  - Nothing is asked of the server about conversions until the organizer chooses USDC and presses for a quote.
 *  - Whether USDC may be offered at all is read from this event's own funding answer and from the build (the
 *    pinned issuer, the ledger it may be made on): never from the public settings, so a settings request that is slow
 *    or fails changes nothing here.
 *  - A quote is never renewed by itself, and an expired one cannot be approved.
 *  - Before each approval the wallet's live account must be the session's and the owner's; after every wallet
 *    answer it is read again, and a change discards the signature.
 *  - A confirmed conversion never starts the deposit: Fund event is a separate press.
 *  - After any wallet answer the server is asked what happened; a decline or a lost answer settles nothing.
 *  - That something did not happen (nothing sent, nothing spent, nothing left the wallet) is said only on the ledger's
 *    word, which is the server's FAILED and EXPIRED, or where no signature was ever given. NovaGift cannot see what a
 *    wallet does with what it signed, so of an approval it did not use it says what it did itself. Horizon's answer to
 *    the submit is no word of the ledger either.
 *  - An attempt is only ever shown as this event's own funding answer names it.
 *
 * Beside this file: its types (usdcConversionTypes.ts), what the server's answers mean (usdcConversionAnswers.ts) and the sentences
 * that need nothing of the hook (usdcConversionWords.ts).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '@/lib/api/errors';
import {
  confirmConversion,
  ConversionAnswerError,
  prepareConversion,
  readConversion,
  refusalAttempt,
  refusalFunding,
  refusalIsElsewhere,
  refusalOtherProject,
  refusalQuoteEnd,
  refusalRecorded,
  requestQuote,
  type ConversionAttempt,
  type ConversionDeposit,
  type FundingConversion,
  type PreparedConversion,
} from '@/api/conversion.api';
import { fetchFunding, lookRetryAfterMs, refusalServerTime, timeLimitOf, type Funding, type ReconcileResult } from '@/api/funding.api';
import { errorCode } from '@/api/http';
import { NETWORK_PASSPHRASE } from '@/config/stellar';
import { STUDIO_USDC_ISSUER } from '@/config/studioUsdc';
import { newIdempotencyKey } from '@/lib/idempotency';
import { steadyNow } from '@/lib/moneyFreshness';
import { sessionGeneration, storedSessionWallet } from '@/lib/session';
import { formatXlm } from '@/lib/stellarAmount';
import { FundingAccountError, useFundingAccountGuard } from '@/lib/wallet/accountGuard';
import { WalletProblemError } from '@/lib/wallet/walletProblems';
import { walletScopeNow } from '@/lib/walletScope';
import { ApprovalNotSentError, approveConversion, localRouteAddress, SUBMIT_MARGIN_MS, type SubmitOutcome } from '@/services/usdcConversion';
import { useWalletStore } from '@/stores/useWalletStore';
import { leaveConversionNote, subscribeConversionNote, takeConversionNote } from './conversionNote';
import { PAYMENT_BUSY, PAYMENT_OPEN_ELSEWHERE, paymentBusyText, paymentLockLost, withPaymentLock } from './paymentLock';
import { forgetQuote, noteQuote, readQuoteNote } from './quoteMemory';
import { forgetReservationKey, keptReservationKey, reservationKeyName } from './reservationKey';
import { longPast, newWindowKey, within, withoutInvitation } from './useEventDeposit';
import {
  dueOf,
  paymentNamed,
  SignInReplacedError,
  saysEnded,
  StoppedError,
  OtherAnswerError,
  PreparationUnknownError,
  saysNothing,
  AlreadyShown,
  routeOf,
  isLocalRoute,
  acknowledgement,
  conversionOf,
  shownOf,
  madeBefore,
  type Stop,
  type Shown,
  type Asked,
  type Held,
} from './usdcConversionAnswers';
import type {
  FundingSource,
  ConversionPhase,
  ConversionRefusal,
  ConversionNotice,
  ShownQuote,
  InTheWay,
  UsdcView,
  AskAgainTerms,
  Options,
} from './usdcConversionTypes';
import {
  LOOK_UNANSWERED,
  EVENT_ENDED,
  lookingAgain,
  FOUND_EARLIER,
  foundAndRest,
  FOUND_IF_SENT,
  NOTE_WORDS,
  CLOSED_MEANWHILE,
  NOT_CONFIRMED,
  PREPARED_UNHEARD,
  STATE_NOT_READ,
  NONE_FOUND,
  quoteElsewhere,
  PAYMENT_IN_THE_WAY,
  paymentInTheWay,
  refusalOf,
  NOT_SENT_REASONS,
  OUTCOME_UNKNOWN,
  lookFailed,
  outcomeNotice,
} from './usdcConversionWords';

// For the card and its tests, which know this file.
export { depositFailureText, formatRate, formatUsdc, rateUpAtomic } from './usdcConversionWords';
export type { AskAgainTerms, ConversionPhase, FundingSource } from './usdcConversionTypes';

// After a submit, the server is asked at once and then this many times, this far apart, before the usual pace.
const QUICK_LOOKS = 10;
const QUICK_LOOK_MS = 2_000;
// While a conversion is unresolved the server is asked again by itself: after 3 s, then every 5 s. Only a tab that
// can be seen asks; a hidden one waits until it is shown.
const RETRY_BASE_MS = 3_000;
const RETRY_MAX_MS = 5_000;
// A server clock reading this close behind the estimate is request delay, not a clock that moved.
const CLOCK_NOISE_MS = 2_000;
// Asking the wallet again for the same transaction is offered only while this much of its time limit is left.
const ASK_AGAIN_MARGIN_MS = 5_000;
/**
 * How much of a quote's time must be left for it to be offered at all. Nothing is asked of a wallet or submitted
 * in the last SUBMIT_MARGIN_MS before a limit, and preparing takes a request of its own: with this much or less
 * left, Convert in my wallet could only leave a prepared conversion that no wallet can be asked for. The quote is
 * shown as expired instead.
 */
const QUOTE_UNUSABLE_MS = SUBMIT_MARGIN_MS + 2_000;
/** How long after the end of a quote's last moments the server is asked for a new one. */
const QUOTE_TAIL_SLACK_MS = 400;
/** The longest wait for the server's look that is spent on screen (its pace and a margin), as the deposit hook's. */
const LOOK_WAIT_MAX_MS = 20_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/**
 * Every request of a press ends, as in the deposit hook: a press that prepares holds the payment lock until it is
 * over. An answer NovaGift never sends is given up; whatever the server did meanwhile, its own answer to the next
 * press says it.
 */
const heardInTime = <T,>(request: Promise<T>): Promise<T> =>
  within(request, undefined, 'NovaGift did not answer in time, so your wallet was not asked. Press again in a moment.');
const tabHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

const KEY_SHAPE = /^[A-Za-z0-9._:-]{8,128}$/;

export function useUsdcConversion({ projectId, funding, ownerWallet, enabled, closed, deposit, onFunding, onRecorded, onEnded, onSpent }: Options) {
  const { conversion, unreadable } = enabled ? conversionOf(funding, ownerWallet) : { conversion: null, unreadable: false };
  // One transaction has one time limit, and its hash fixes it: the shortest one the server has named for it holds, so
  // the limit on screen never grows.
  const limits = useRef(new Map<string, string>());
  const named = conversion?.attempt ?? null;
  const attempt = useMemo(() => {
    if (!named?.txHash || !named.validUntil) return named;
    const known = limits.current.get(named.txHash);
    if (known === undefined || Date.parse(named.validUntil) < Date.parse(known)) limits.current.set(named.txHash, named.validUntil);
    return { ...named, validUntil: limits.current.get(named.txHash) ?? named.validUntil };
  }, [named]);
  const due = dueOf(funding);
  // This computer's own copy only (localRouteAddress): the rig's test wallet, the one address the server verified (which is also
  // where this browser would submit), one network on both sides, and the one USDC this build pins.
  const local = !!conversion && conversion.network.passphrase === NETWORK_PASSPHRASE && isLocalRoute(routeOf(conversion));
  const pinnedIssuer = STUDIO_USDC_ISSUER;
  const issuerPinned = !!conversion?.sourceAsset && pinnedIssuer !== null && conversion.sourceAsset.issuer === pinnedIssuer;
  const canStart =
    enabled &&
    !closed &&
    !!conversion &&
    conversion.enabled &&
    local &&
    issuerPinned &&
    !!funding?.deposit &&
    funding.shortfallAtomic === due &&
    BigInt(due) > 0n;
  // A new conversion may be offered; eligible is false while an attempt is unresolved or awaits its deposit.
  const offerable = canStart && !!conversion && conversion.eligible;
  // Something of this wallet is unresolved that is no conversion of this event: a payment prepared for it, or anything for
  // another event. Until that is over the server offers nothing here, and only its look at Stellar ends it.
  const inTheWay = canStart && conversion?.reason === 'unresolved_attempt' && attempt === null;
  // The same whatever else is on the card. The answer has one word for this event's and for the wallet's other events, so
  // for as long as it stands nobody is told to pay, or how to transfer by hand: that could be this event's second payment.
  const mayLand = enabled && conversion?.reason === 'unresolved_attempt';
  // On an ended project a conversion that was prepared or made is still shown; nobody is invited to fund it.
  const madeHere = attempt?.state === 'PREPARED' || attempt?.state === 'CONVERTED';
  // A status that cannot be read may hide an unresolved attempt, so it is said on an ended project too.
  // What NovaGift holds for this event is not known (set where it was asked for and could not be read): it is asked
  // again until the card gets a funding answer, and nothing new is offered meanwhile.
  const [stateUnknown, setStateUnknown] = useState(false);
  // The conversion whose preparation was asked for without an answer that says what became of it (its id). Until that is
  // known the card says so, whatever else it shows: an earlier conversion is no answer about this one.
  const doubt = useRef<string | null>(null);
  const [doubtId, setDoubtId] = useState<string | null>(null);
  const setDoubt = useCallback((id: string | null) => {
    doubt.current = id;
    setDoubtId(id);
  }, []);
  const inDoubt = doubtId !== null || (stateUnknown && attempt?.state !== 'PREPARED');
  const active = enabled && (unreadable || inDoubt || (closed ? madeHere : !!attempt || offerable || inTheWay));
  // The account is watched for the whole funding card while anything of this route is on it. Without a conversion
  // in the funding answer (the server's flag is off and nothing is unresolved) the guard stays off, as on the base.
  const guarded = active;

  const guard = useFundingAccountGuard(ownerWallet, guarded);

  const [source, setSource] = useState<FundingSource>('XLM');
  const [quote, setQuote] = useState<ShownQuote | null>(null);
  const [phase, setPhase] = useState<ConversionPhase>('idle');
  /** The conversion the wallet was last asked to approve here (its id). */
  const [walletAskedFor, setWalletAskedFor] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<ConversionRefusal | null>(null);
  // Dropped, not hidden: if more is due later, the old sentence is not about that.
  if (refusal?.whileDue && funding && BigInt(due) <= 0n) setRefusal(null);
  const [notice, setNotice] = useState<ConversionNotice | null>(null);
  const [expanded, setExpanded] = useState(false);
  // Convert again: the id of the converted attempt the organizer chose to set aside. It only ever applies to that
  // attempt: once the server shows any other attempt, or any attempt settles, the choice is over.
  const [asideId, setAsideId] = useState<string | null>(null);
  const again = asideId !== null && attempt?.state === 'CONVERTED' && attempt.id === asideId;
  // A further conversion (attempt.previous) for which the organizer has said that they know it spends USDC once more: its
  // id. It is asked for before every asking again, as converting again was a choice of its own the first time.
  const [acknowledgedId, setAcknowledgedId] = useState<string | null>(null);
  // A prepared conversion the server would not hand to this window again (its hash): asking again is not offered for it.
  const [askAgainRefused, setAskAgainRefused] = useState<string | null>(null);
  // What the last look named as in the way; it goes with what it named.
  const [way, setWay] = useState<InTheWay | null>(null);
  useEffect(() => {
    if (!inTheWay && way !== null) setWay(null);
  }, [inTheWay, way]);
  const [, setTick] = useState(0);

  // One action at a time: a second press, or the background check, waits for the one that is running.
  const inFlight = useRef(false);
  // Transactions this tab handed to Stellar: for those the ledger is awaited, and the wallet is not asked again.
  const sentHere = useRef(new Set<string>());
  // The organizer chose a source or pressed something on this panel since it opened.
  const touched = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const depositBusyNow = deposit.stage !== 'idle' || deposit.pending !== null;
  // The latest of everything an action needs, so an action that awaits never works from an old render.
  const live = useRef({ funding, conversion, attempt, due, quote, onFunding, onRecorded, onSpent, again, deposit, depositBusy: depositBusyNow, inTheWay });
  useEffect(() => {
    live.current = { funding, conversion, attempt, due, quote, onFunding, onRecorded, onSpent, again, deposit, depositBusy: depositBusyNow, inTheWay };
  });

  // The wallet scope this panel was opened in (lib/walletScope): once another wallet or session has taken over the
  // tab, nothing more is asked or submitted from here.
  const scope = useRef(walletScopeNow()).current;
  /**
   * The page's own answer, without waiting: the panel is still there, the tab is still this wallet's, and the
   * connected wallet and the Studio session are both the owner's. Asked before the wallet, by the wallet layer
   * right before its prompt, and once more immediately before the submission.
   */
  const stillOwner = useCallback((): boolean => {
    const wallet = useWalletStore.getState();
    return mounted.current && walletScopeNow() === scope && wallet.connected === true && !!ownerWallet && wallet.publicKey === ownerWallet && storedSessionWallet() === ownerWallet;
  }, [ownerWallet, scope]);

  const closedNow = useRef(closed);
  useEffect(() => {
    closedNow.current = closed;
  });
  /**
   * Why a press may not go on, without waiting; null when it may. closed: the event takes no more funding, which the
   * page may have heard while this press was on its way. elsewhere: only where a lease stands in for the browser's own
   * locks, this tab slept and another took the lock over (paymentLock.ts), and perhaps paid.
   */
  const stopNow = (): Stop | null => (!stillOwner() ? 'left' : closedNow.current ? 'closed' : paymentLockLost(projectId, ownerWallet ?? '') ? 'elsewhere' : null);
  /** The same for a press that has waited for something: it ends here, and fail says why. */
  const stopIfOver = (): void => {
    const why = stopNow();
    if (why) throw new StoppedError(why);
  };

  // This window's key for the server's reservation: the one the tab keeps for this project and its paying wallet,
  // shared with the deposit hook. The key this card has already asked with stays its key until the conversion settles,
  // whatever becomes of the tab's storage meanwhile (the deposit hook's rule): another key would read this card's own
  // conversion as another window's. It is written again when storage lost it or did not take it.
  const heldKey = useRef<{ wallet: string; key: string } | null>(null);
  const windowKey = (owner: string): string => {
    const own = heldKey.current?.wallet === owner ? heldKey.current.key : null;
    const kept = keptReservationKey(projectId, owner, () => own ?? newWindowKey());
    const key = own ?? kept ?? newWindowKey();
    heldKey.current = { wallet: owner, key };
    return key;
  };
  /** The key this window already has, if it has one: asking what became of a conversion never makes a key. */
  const keyIfKept = (): string | undefined => {
    if (!ownerWallet) return undefined;
    if (heldKey.current?.wallet === ownerWallet) return heldKey.current.key;
    try {
      const stored = sessionStorage.getItem(reservationKeyName(projectId, ownerWallet));
      if (stored !== null && KEY_SHAPE.test(stored)) return stored;
    } catch {
      // Storage unavailable: nothing was kept.
    }
    return undefined;
  };
  /** The conversion asked about with this key is settled: what follows is prepared under a new one. Any other key stays. */
  const keySettled = (key: string | undefined) => {
    if (!ownerWallet || key === undefined) return;
    if (heldKey.current?.key === key) heldKey.current = null;
    // What the tab has stored by now can belong to a later reservation, whatever this card held.
    if (keyIfKept() === key) forgetReservationKey(projectId, ownerWallet);
  };

  /**
   * The server's business clock, carried forward by this device's steady clock. Quotes expire on the server's
   * clock, so the countdown starts from serverNow and never from the browser's own time of day. at is when the
   * request that brought the reading left, so the estimate is never behind the server.
   */
  const clock = useRef<{ serverMs: number; at: number; within: number } | null>(null);
  const serverNowMs = useCallback((): number | null => (clock.current ? clock.current.serverMs + (steadyNow() - clock.current.at) : null), []);
  const syncClock = useCallback((serverNow: string | undefined, at: number = steadyNow()) => {
    const serverMs = serverNow ? Date.parse(serverNow) : NaN;
    if (!Number.isFinite(serverMs)) return;
    // The same reading heard again (the page hands every answer back to the card) says nothing new: it is as old as it was.
    if (clock.current?.serverMs === serverMs) return;
    const estimateThen = clock.current ? clock.current.serverMs + (at - clock.current.at) : null;
    // A reading slightly behind the estimate is the same clock seen through a slower request: keep the stricter one.
    if (estimateThen !== null && serverMs <= estimateThen && estimateThen - serverMs <= CLOCK_NOISE_MS) return;
    // within: how long the answer was on its way, and so how far ahead of the server the estimate can be.
    clock.current = { serverMs, at, within: Math.max(0, steadyNow() - at) };
  }, []);
  /** The server's real clock (serverTime of its answers), the same way: a transaction's time limit is real time. */
  const realClock = useRef<{ serverMs: number; at: number } | null>(null);
  const realNowMs = (): number | null => (realClock.current ? realClock.current.serverMs + (steadyNow() - realClock.current.at) : null);
  const syncRealClock = (serverTime: number | null, at: number) => {
    // An answer to an earlier request says less than the one already read.
    if (serverTime !== null && !(realClock.current && at < realClock.current.at)) realClock.current = { serverMs: serverTime, at };
  };
  const pageServerNow = conversion?.serverNow;
  useEffect(() => {
    syncClock(pageServerNow);
  }, [pageServerNow, syncClock]);

  const remainingMs = (shown: ShownQuote): number => {
    const now = serverNowMs();
    return now === null ? 0 : Date.parse(shown.attempt.expiresAt) - now;
  };
  /** The quote an attempt was made from has expired on the server's clock (or that clock is not known). */
  const quoteOver = (terms: ConversionAttempt): boolean => {
    const now = serverNowMs();
    return now === null || Date.parse(terms.expiresAt) - now <= 0;
  };
  /**
   * The transaction would be good for longer than the quote it was made from. Both ends are compared as time that is
   * left, each on its own clock of the server's; without either clock it cannot be known and is not accepted.
   */
  const outlivesQuote = (built: ConversionAttempt): boolean => {
    const business = serverNowMs();
    const real = realNowMs();
    if (business === null || real === null || !built.validUntil) return true;
    return Date.parse(built.validUntil) - real > Date.parse(built.expiresAt) - business + (clock.current?.within ?? 0);
  };
  // In its last seconds a quote is shown as expired: nothing could be done with it.
  const quoteExpired = quote !== null && (quote.expired || remainingMs(quote) <= QUOTE_UNUSABLE_MS);
  const secondsLeft = quote && !quoteExpired ? Math.max(1, Math.ceil(remainingMs(quote) / 1000)) : 0;

  // The countdown: re-render a few times a second while a live quote is on screen, and stop when it expires.
  const counting = quote !== null && !quoteExpired;
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, [counting]);

  /** A funding answer is about this event and, where it speaks of a conversion, about this owner. */
  const aboutThis = (fresh: Funding): boolean => {
    const known = live.current.funding?.eventId;
    return (known === undefined || fresh.eventId === known) && !conversionOf(fresh, ownerWallet).unreadable;
  };

  // What the card shows, whoever read it (the page, or an answer to this card), and in which order it all came: each
  // request takes a number when it leaves, and what the page reads by itself takes one when it arrives.
  const counted = useRef(0);
  const card = useRef<Shown>({ order: 0, madeMs: null, attemptId: null, state: null, inTheWay: false });
  /** The card shows this from now on. What was said about a conversion in the state it was in goes with that state. */
  const moveTo = useCallback((next: Shown) => {
    const was = card.current;
    card.current = next;
    setStateUnknown(false);
    // The one that was asked for is on the card, or another is prepared, and there is only ever one.
    if (doubt.current !== null && (next.attemptId === doubt.current || next.state === 'PREPARED')) setDoubt(null);
    if (next.attemptId === was.attemptId && next.state === was.state) return;
    setNotice(null);
    setRefusal(null);
  }, [setDoubt]);
  useEffect(() => {
    const next = shownOf(funding);
    const now = card.current;
    // The page hands every answer of this card back to it: that is nothing new.
    if (next.madeMs === now.madeMs && next.attemptId === now.attemptId && next.state === now.state) return;
    moveTo({ ...next, order: (counted.current += 1) });
  }, [funding, moveTo]);
  // What the organizer has begun on this card: news about what was there before it is not said beside it.
  const presses = useRef(0);
  /** To be taken right before a request leaves: its answer is judged by it (hear). */
  const asking = (): Asked => ({ order: (counted.current += 1), at: steadyNow(), press: presses.current, key: keyIfKept() });
  /** Puts a funding answer on the card and in the page. at: when its request left; null for a reading that is this page's own estimate. */
  const show = useCallback(
    (fresh: Funding, order: number, at: number | null) => {
      moveTo({ ...shownOf(fresh), order });
      if (at !== null) syncClock(readConversion(fresh).conversion?.serverNow, at);
      live.current.onFunding(fresh);
    },
    [syncClock, moveTo],
  );
  /**
   * The one way an answer acts on this card, whatever it brings: the event's funding (shown here and handed to the
   * page), what became of a conversion, or both. An answer can come long after its request. It does nothing
   *  - once the card is gone, or the wallet or the session is not the owner's any more;
   *  - about a conversion that is not the one the card shows, or, where the card shows none, once anything else was begun;
   *  - with funding that is another event's or owner's, or that was made before the funding on the card.
   * askedFor: the conversion is the one this very press asked for, so it is news whatever the card shows (an earlier purchase).
   * What it came to is said in words only where the card shows it, nothing, or the purchase it was to be a further one to:
   * beside another conversion "No USDC was spent" would be read of that one.
   * true: the funding is on the card. Only such funding is handed to the page, whatever else came with it.
   */
  const hear = (asked: Asked, fresh: Funding | null, seen: ConversionAttempt | null = null, askedFor = false): boolean => {
    if (!stillOwner()) return false;
    // True of the wallet whatever the card shows: also of a conversion that was closed at once, which no funding answer names.
    if (seen?.actualSourceAtomic) live.current.onSpent?.(seen.id);
    const shown = card.current;
    const inQuestion = seen !== null && (askedFor || seen.id === doubt.current);
    const taken = !seen || inQuestion || (shown.attemptId === null ? asked.press === presses.current && !live.current.depositBusy : shown.attemptId === seen.id);
    const newer = taken && fresh !== null && aboutThis(fresh) && !madeBefore(asked, fresh, shown);
    // The quote on the card came to something: it is used up, whatever else this answer changes. (Where it changes the
    // amount due as well, the card withdraws the quote and says so.)
    if (seen && seen.state !== 'QUOTED' && seen.state !== 'PREPARED') setQuote((held) => (held?.attempt.id !== seen.id || (newer && dueOf(fresh) !== held.dueAtomic) ? held : null));
    if (!taken) return false;
    if (newer) show(fresh, asked.order, asked.at);
    // News only while the card does not say it yet, and never beside another conversion this answer has put on it.
    const now = card.current.attemptId;
    const itsOwnCard = seen !== null && (now === null || now === seen.id);
    if (seen && (inQuestion || ((shown.attemptId === null || shown.state === 'PREPARED') && itsOwnCard))) announce(seen, asked.key, itsOwnCard || now === seen.previous?.id);
    return newer;
  };

  /**
   * The server said something about this event's conversion status without the funding around it: the page's last funding
   * is shown with that in it, until the next reading. Its serverNow is carried forward to now: taken as a new reading it
   * would set the server's clock back, and the quote would seem to have its whole time left again.
   */
  const showAsSaid = useCallback(
    (said: Partial<Pick<FundingConversion, 'attempt' | 'eligible' | 'reason'>>): FundingConversion | null => {
      const { funding: base, conversion: current } = live.current;
      if (!base || !current) return null;
      const now = serverNowMs();
      const next: FundingConversion = {
        ...current,
        ...said,
        serverNow: now === null ? current.serverNow : new Date(now).toISOString(),
        // That the event has ended is not undone by what was prepared before the server knew.
        reason: current.reason === 'project_closed' ? current.reason : (said.reason ?? current.reason),
      };
      show({ ...base, conversion: next }, (counted.current += 1), null);
      return next;
    },
    [show, serverNowMs],
  );
  /**
   * A preparation this page asked for answered with its attempt: shown so. Only ever for the attempt this page itself
   * named in the request: an attempt that a refusal names is never taken over, this event's own funding answer is read instead.
   */
  const adopt = useCallback(
    (named: ConversionAttempt) => {
      const held = named.state === 'PREPARED' || named.state === 'CONVERTED';
      showAsSaid(held ? { attempt: named, eligible: false, reason: named.state === 'PREPARED' ? 'unresolved_attempt' : 'awaiting_deposit' } : { attempt: null });
    },
    [showAsSaid],
  );

  /**
   * After a reload: the live quote this tab was given is shown again.
   *
   * The funding answer names no quote, so the tab keeps a note of the one it was given (quoteMemory.ts): the
   * quote's own key and what is needed to decide that asking is still right. Once everything is as it was (the
   * same account on the wallet, the session and the event, the same amount due, no attempt, the quote's time
   * still ahead on the server's clock as this page read it), the quote is asked for again with the same key and
   * the same fields; the server repeats its first answer without another price lookup. That answer is the first
   * one word for word: its funding and its clock are from when the quote was made, so neither is shown or
   * believed; only the quote is taken, and only if it is the one the note names. This never asks a wallet for
   * anything but its account.
   */
  const reloadRead = useRef<'waiting' | 'asking' | 'done'>('waiting');
  const guardStatus = guard.status;
  const noAttempt = attempt === null;
  const clockRead = conversion?.serverNow ?? null;
  useEffect(() => {
    if (reloadRead.current !== 'waiting' || !enabled) return;
    const note = readQuoteNote(projectId);
    if (!note) {
      // Nothing to show again. (Decided only once the funding is known: before that the note is simply not read.)
      if (funding) reloadRead.current = 'done';
      return;
    }
    const drop = () => {
      forgetQuote(projectId);
      reloadRead.current = 'done';
    };
    // An account that is not the owner's, here or after it: the quote is not carried across.
    if (guardStatus === 'changed' || note.owner !== ownerWallet) return drop();
    // Not known yet: the funding, or whose account the wallet is using.
    if (!funding) return;
    if (!guarded) return drop();
    if (guardStatus !== 'ok') return;
    const now = serverNowMs();
    if (!offerable || !noAttempt || unreadable || note.dueAtomic !== due || note.issuer !== pinnedIssuer || now === null || Date.parse(note.expiresAt) - now <= QUOTE_UNUSABLE_MS) return drop();
    // The organizer already pressed something, or a payment of theirs is still open: the quote is given up.
    if (inFlight.current || touched.current || live.current.depositBusy) return drop();
    reloadRead.current = 'asking';
    void (async () => {
      let repeated: ConversionAttempt | null = null;
      let lost = false;
      try {
        repeated = (await heardInTime(requestQuote(projectId, { expectedDueAtomic: note.dueAtomic, sourceAsset: { code: 'USDC', issuer: note.issuer } }, note.key))).attempt;
      } catch (error) {
        // No answer at all: the note stays for the next reload. Any refusal ends it.
        lost = error instanceof ApiError && error.isNetworkError === true;
      }
      reloadRead.current = 'done';
      const same =
        repeated !== null &&
        repeated.id === note.attemptId &&
        repeated.state === 'QUOTED' &&
        repeated.destAtomic === note.dueAtomic &&
        repeated.sourceAsset.issuer === note.issuer &&
        repeated.expiresAt === note.expiresAt;
      if (!same) {
        // Unless the organizer has asked for a new quote meanwhile: that note is not this one.
        if (!lost && readQuoteNote(projectId)?.key === note.key) forgetQuote(projectId);
        return;
      }
      // Meanwhile the organizer pressed something, the page learned something newer, or the page was left: the
      // quote does not take the panel over.
      const { due: dueNow, attempt: heldNow, quote: shownNow } = live.current;
      if (!stillOwner() || inFlight.current || shownNow || heldNow || dueNow !== note.dueAtomic || touched.current || live.current.depositBusy) return;
      setSource('USDC');
      setQuote({ attempt: repeated as ConversionAttempt, dueAtomic: note.dueAtomic, expired: false });
    })();
  }, [enabled, projectId, ownerWallet, funding, guarded, guardStatus, offerable, noAttempt, unreadable, due, pinnedIssuer, clockRead, serverNowMs, stillOwner]);
  // The note lasts as long as the quote is on screen and alive: given up, used, withdrawn or expired, it goes.
  const quoteGone = quote === null || quoteExpired;
  useEffect(() => {
    if (enabled && reloadRead.current === 'done' && quoteGone) forgetQuote(projectId);
  }, [enabled, quoteGone, projectId]);
  // It is for a reload only. Leaving the panel any other way (another page of the app, a sign-out) gives the
  // quote up and leaves nothing of it in the tab. A reload runs no code of the page, so the note survives exactly
  // that. (Looked at right after, not at once: React's development mode takes every page down and puts it up again.)
  useEffect(() => {
    if (!enabled) return;
    return () => queueMicrotask(() => void (!mounted.current && forgetQuote(projectId)));
  }, [enabled, projectId]);

  // The account changed: nothing of the quote, the attempt or what an account would need stays on screen, and the
  // choice goes back to XLM, so coming back never lands on an old quote.
  const accountChanged = guard.status === 'changed';
  useEffect(() => {
    if (!accountChanged) return;
    setQuote(null);
    setRefusal(null);
    setNotice(null);
    setExpanded(false);
    setAsideId(null);
    setSource('XLM');
    forgetQuote(projectId);
  }, [accountChanged, projectId]);

  // Whoever has a conversion under way pays from USDC, also on a page that was loaded in the middle of it: when it comes to
  // nothing, the card offers USDC again, and never the button that pays in XLM as if that had been chosen.
  const underWay = attempt?.state === 'PREPARED' ? attempt.id : null;
  useEffect(() => {
    if (underWay !== null && !accountChanged) setSource('USDC');
  }, [underWay, accountChanged]);

  // What the card before this one could not say: read once a conversion is on the card and this is known to be its
  // owner's, and again when a panel that was left ends its press after this one is on screen. It waits for that: with
  // USDC funding off, or before anything of a conversion was read, there is nothing it could be about. It is said only
  // while the conversion it is about is unresolved.
  const noteFor = guarded && guardStatus === 'ok' && attempt ? attempt.id : null;
  const noteStillTrue = attempt?.state === 'PREPARED';
  useEffect(() => {
    if (noteFor === null || !ownerWallet) return;
    const read = () => {
      const note = stillOwner() ? takeConversionNote(projectId, ownerWallet, noteFor) : null;
      if (note && noteStillTrue) setRefusal({ code: note, offerXlm: false, message: NOTE_WORDS[note] });
    };
    read();
    return subscribeConversionNote(projectId, read);
  }, [noteFor, noteStillTrue, projectId, ownerWallet, stillOwner]);

  // The server now holds an attempt (this tab's or another tab's): a quote left on screen from before it is
  // withdrawn, so it cannot reappear, still counting down, if that attempt fails.
  const attemptId = attempt?.id ?? null;
  useEffect(() => {
    if (attemptId !== null) setQuote(null);
  }, [attemptId]);

  // The amount due changed under a quote (a deposit from another window, an edit): the quote no longer fits. Another quote
  // is recommended only where nothing was bought: with a purchase on the card (or a conversion being checked) the card says
  // what comes next, and the quote just goes, unless it was for a further purchase, which the organizer asked for.
  const quoteDue = quote?.dueAtomic ?? null;
  useEffect(() => {
    if (quoteDue === null || quoteDue === due) return;
    setQuote(null);
    const stillDue = BigInt(due) > 0n;
    if (stillDue && attemptId !== null && !again) return;
    const withdrawn = `The amount due is now ${formatXlm(due)}, not the ${formatXlm(quoteDue)} this quote was for, so the quote was withdrawn.`;
    setRefusal({
      code: 'funding_changed',
      offerXlm: false,
      message: !stillDue ? 'This event is now funded in full, so the quote was withdrawn.' : again ? withdrawn : `${withdrawn} Check the amount, then get a new quote.`,
      ...(stillDue ? { whileDue: true } : {}),
    });
  }, [quoteDue, due, attemptId, again]);

  /**
   * This event's own funding, read again and shown; null when it cannot be read right now. named: what a look has just
   * named as in the way. It is said once more with this reading: until now the card may not have known that anything is in
   * the way, and then it let the name go. Only where this very reading came onto the card: what the page has read since
   * can be about something else. And only where this reading says itself that something is in the way: otherwise the name
   * could be drawn beside something newer that the page reads in the same moment.
   */
  const readOwn = async (named: InTheWay | null = null): Promise<Funding | null> => {
    const asked = asking();
    try {
      const own = await heardInTime(fetchFunding(projectId));
      if (hear(asked, own) && named !== null && shownOf(own).inTheWay) setWay(named);
      return aboutThis(own) ? own : null;
    } catch {
      return null;
    }
  };
  /**
   * What NovaGift holds for this event, read again after a preparation without an answer or because something of this
   * event's is said to be in the way. When it cannot be read the card says so and goes on asking; a new quote is not
   * offered meanwhile, whatever the page still shows. false then.
   */
  const readState = async (): Promise<boolean> => {
    setPhase('reading');
    if (await readOwn()) return true;
    if (mounted.current && card.current.state !== 'PREPARED') {
      setQuote(null);
      forgetQuote(projectId);
      setStateUnknown(true);
      return false;
    }
    return true;
  };

  /** What a finished conversion came to, said once (hear) and only if `told`; a conversion still prepared says nothing. */
  const announce = (seen: ConversionAttempt, key: string | undefined, told: boolean) => {
    if (seen.state === 'PREPARED' || seen.state === 'QUOTED') return;
    // Its reservation is settled, whatever it came to: the next reservation is made under a new key.
    keySettled(key);
    quickLooks.current = 0;
    if (!told) return;
    if (seen.state === 'CONVERTED') {
      setExpanded(true);
      return;
    }
    const said = outcomeNotice(seen);
    if (said) setNotice(said);
  };

  /** The hash of this conversion's transaction as far as it is known by now: the page can have read it since it was asked for. */
  const knownHash = (held: Held): string | null => held.txHash ?? (live.current.attempt?.id === held.id ? live.current.attempt.txHash : null);
  /**
   * Asks the server what became of a conversion (it looks at the ledger), shows the funding it answers with and says
   * what the conversion came to (hear). The answer must be about this very transaction: a failure or an expiry of
   * another one, or of one that has no hash although this one has, is no evidence about it, and the conversion is
   * still being checked.
   */
  const look = async (held: Held): Promise<ConversionAttempt> => {
    const asked = asking();
    const answer = await within(confirmConversion(projectId, held.id, asked.key), undefined, LOOK_UNANSWERED);
    const hash = knownHash(held);
    if (answer.attempt.id !== held.id || (hash !== null && answer.attempt.txHash !== hash) || !aboutThis(answer.funding)) throw new OtherAnswerError();
    syncRealClock(answer.serverTime, asked.at);
    hear(asked, answer.funding, answer.attempt);
    return answer.attempt;
  };

  /**
   * The server said that this conversion is on the ledger already (conversion_settled, to the key that prepared it):
   * that is the news, and it is shown. false when it is about anything else than this very transaction.
   */
  const settledAlready = (error: unknown, held: Held, asked: Asked): boolean => {
    const landed = errorCode(error) === 'conversion_settled' ? refusalAttempt(error) : null;
    const hash = knownHash(held);
    if (!landed || landed.id !== held.id || (hash !== null && landed.txHash !== hash)) return false;
    const own = refusalFunding(error);
    hear(asked, own, landed, true);
    // Without the event beside it the conversion itself is shown: it is the one this press named.
    if (landed.state === 'CONVERTED' && !(own && aboutThis(own)) && stillOwner() && card.current.attemptId !== landed.id) adopt(landed);
    return true;
  };

  /** Asks what became of the preparation that had no answer. false while it is only a quote: it can still be reserved until that is over. */
  const settleDoubt = async (id: string): Promise<boolean> => {
    if ((await look({ id, txHash: null })).state === 'QUOTED') return false;
    if (doubt.current === id) setDoubt(null);
    return true;
  };

  /** Looks still to be made at the quick pace after a submission (the background check makes them). */
  const quickLooks = useRef(0);

  /**
   * The wallet approved, and the approval was not used: what was not sent, why, and that NovaGift keeps checking
   * for the transaction the server still holds. The code is the server's own for a refusal.
   */
  const notSentRefusal = (error: ApprovalNotSentError, why: Stop | null): ConversionRefusal => {
    const ended = error.reason === 'refused' && saysEnded(error.cause);
    if (ended) onEnded();
    const elsewhere = error.reason === 'left' && why === 'elsewhere';
    const closedMeanwhile = error.reason === 'left' && why === 'closed';
    const covered = error.reason === 'left' && why === 'covered';
    const signedOut = error.cause instanceof SignInReplacedError;
    const code =
      error.reason === 'refused'
        ? ended
          ? 'event_ended'
          : (errorCode(error.cause) ?? 'approval_unconfirmed')
        : error.reason === 'too_late'
          ? 'too_late'
          : elsewhere
            ? 'payment_busy'
            : closedMeanwhile
              ? 'closed'
              : covered
              ? 'nothing_due'
              : signedOut
              ? 'sign_in_ended'
              : error.reason === 'left'
                ? 'left'
                : 'approval_unconfirmed';
    const reason =
      error.reason === 'too_late'
        ? 'less than 2 seconds were left before its time limit when it was to be sent'
        : elsewhere
          ? 'a payment for this event was started in another tab or window of this browser meanwhile'
          : closedMeanwhile
            ? 'this event was closed for funding while your wallet was open'
            : covered
            ? NOT_SENT_REASONS.nothing_due
            : signedOut
            ? 'your sign-in ended before NovaGift could confirm it'
            : error.reason === 'left'
              ? 'this page was left, or the wallet or the session changed, while your wallet was asked'
              : error.reason === 'refused'
                ? (NOT_SENT_REASONS[code] ?? 'NovaGift no longer hands this transaction out')
                : error.reason === 'another'
                  ? 'NovaGift no longer stands behind this transaction'
                  : 'NovaGift could not confirm that it is still good';
    return {
      code,
      offerXlm: false,
      message: `Your wallet approved, but the conversion was not sent to Stellar by NovaGift: ${reason}. ${FOUND_IF_SENT}`,
    };
  };

  const fail = async (error: unknown) => {
    if (!mounted.current) return;
    if (error instanceof AlreadyShown) return;
    if (error instanceof StoppedError) {
      if (error.why === 'left') setRefusal({ code: 'left', offerXlm: false, message: new ApprovalNotSentError('left', false).message });
      if (error.why === 'closed') setRefusal({ code: 'closed', offerXlm: false, message: CLOSED_MEANWHILE });
      if (error.why === 'covered') setRefusal({ code: 'nothing_due', offerXlm: false, message: 'Nothing is due for this event any more, so your wallet was not asked.' });
      if (error.why === 'elsewhere') setRefusal({ code: 'payment_busy', offerXlm: false, whileDue: true, message: PAYMENT_OPEN_ELSEWHERE });
      return;
    }
    // Stopped before the wallet was asked: the last two seconds before a limit, or the page's own answer.
    if (error instanceof ApprovalNotSentError) {
      setRefusal({ code: error.reason === 'too_late' ? 'too_late' : error.reason === 'left' ? 'left' : 'approval_unconfirmed', offerXlm: false, message: error.message });
      return;
    }
    // Declining in the wallet is the organizer's choice: say so calmly.
    if (error instanceof WalletProblemError && error.problem.kind === 'rejected') {
      setNotice({ code: 'declined', text: 'You declined in your wallet, so nothing was sent from this page.' });
      return;
    }
    if (error instanceof FundingAccountError) return; // the panel now shows the account change and nothing else
    if (error instanceof PreparationUnknownError) {
      const id = error.message;
      // That quote is used up either way.
      setQuote((current) => (current ? { ...current, expired: true } : current));
      if (card.current.attemptId !== id) {
        setDoubt(id);
        setPhase('reading');
        const settled = await settleDoubt(id).catch(() => false); // not reached: the background check goes on asking
        // Not prepared because something else came first (a payment handed to another device, say): the same press finds
        // out what, how much and until when.
        if (settled && mounted.current && card.current.inTheWay) await checkWay();
      }
      if (mounted.current && card.current.attemptId === id && card.current.state === 'PREPARED') setRefusal({ code: 'answer_lost', offerXlm: false, message: PREPARED_UNHEARD });
      return;
    }
    if (error instanceof WalletProblemError) {
      setRefusal({ code: `wallet_${error.problem.kind}`, message: error.problem.message, offerXlm: false });
      return;
    }
    if (!(error instanceof ApiError)) {
      setRefusal(refusalOf(error));
      return;
    }
    const code = error.code;
    const shownDue = live.current.quote?.dueAtomic ?? live.current.due; // what the press was made on, before this answer is shown
    const named = refusalFunding(error);
    const fresh = named && aboutThis(named) ? named : null;
    const recorded = refusalRecorded(error);
    const shown = hear(pressAsked.current ?? asking(), fresh);
    // The server found and recorded an earlier payment while answering: the page reads everything again.
    if (recorded > 0) live.current.onRecorded(shown && fresh ? fresh : undefined);
    if (code === 'quote_expired') {
      if (live.current.quote) setQuote((current) => (current ? { ...current, expired: true } : current));
      else setRefusal(refusalOf(error));
      return;
    }
    if (code === 'nothing_due' || code === 'funding_changed') {
      setQuote(null);
      const now = fresh ? dueOf(fresh) : null;
      const stillDue = now !== null && BigInt(now) > 0n;
      if (recorded > 0) {
        if (stillDue) setRefusal({ code, offerXlm: false, whileDue: true, message: foundAndRest(now as string) });
        else setNotice({ code: 'found_earlier', text: FOUND_EARLIER });
        return;
      }
      // Beside a purchase that was made, no other quote is recommended: the card says what can be done with it.
      const bought = card.current.state === 'CONVERTED';
      if (code === 'funding_changed' && stillDue) {
        // The server refuses on any change of the event (its end time, say), also with the same amount due.
        const [message, next] =
          now === shownDue
            ? [`This event was changed after this page showed it, so nothing was started. The amount due is still ${formatXlm(shownDue)}`, ': get a new quote to go on.']
            : [`The amount due is now ${formatXlm(now as string)}, not the amount this page showed, so nothing was started`, '. Check the amount, then press again.'];
        setRefusal({ code, offerXlm: false, whileDue: true, message: message + (bought ? '.' : next) });
        return;
      }
      if (code === 'funding_changed' && bought) {
        setRefusal({ code, offerXlm: false, message: 'This event was changed after this page showed it, so nothing was started.' });
        return;
      }
      setRefusal(refusalOf(error));
      return;
    }
    if (code === 'conversion_pending' || code === 'conversion_awaiting_deposit' || code === 'funding_in_progress') {
      setQuote(null);
      const other = refusalOtherProject(error);
      const elsewhere = refusalIsElsewhere(error); // and not named: the server could not say which
      // Only a quote of another event: nothing is reserved there, so nothing is being checked and nothing is to be finished.
      const quoteEnd = code === 'conversion_pending' && elsewhere ? refusalQuoteEnd(error) : null;
      if (quoteEnd !== null) {
        const seconds = Math.max(1, Math.ceil((quoteEnd - (serverNowMs() ?? quoteEnd)) / 1000));
        setRefusal({ code, offerXlm: false, whileDue: true, message: quoteElsewhere(seconds), ...(other ? { otherProject: { id: other } } : {}) });
        return;
      }
      if (other) {
        setRefusal({
          code,
          offerXlm: false,
          whileDue: true,
          otherProject: { id: other },
          message:
            code === 'funding_in_progress'
              ? 'A payment from this wallet for another event is already in progress, so nothing was started here. Finish that payment first, or press again in a few minutes.'
              : 'A conversion from this wallet for another event is still being checked, so nothing was started here. Finish it there first, or press again in a few minutes.',
        });
        return;
      }
      if (elsewhere && code === 'conversion_pending') {
        // No attempt and no event named: another request made this event's or this wallet's quote at the same moment.
        setRefusal({ code, offerXlm: false, whileDue: true, message: 'Another quote for this event, or for this wallet, was being made at the same moment, so this one was not started. Press again.' });
        return;
      }
      // This event's own: what stands in the way is shown as its own funding answer names it.
      setPhase('reading');
      const own = code === 'funding_in_progress' ? await readOwn() : null;
      if (code !== 'funding_in_progress' && !(await readState())) return;
      if (!mounted.current) return;
      if (code === 'funding_in_progress') {
        const held = (error.details as { attempt?: Partial<NonNullable<ReconcileResult['attempt']>> } | undefined)?.attempt;
        const paying = paymentNamed(held, refusalServerTime(error));
        // The card says how much and until when, and what to press: the refusal does not say it a second time.
        // An event that cannot be read now is shown as the refusal says it: this payment may still land.
        const said = own ? readConversion(own).conversion : showAsSaid({ eligible: false, reason: 'unresolved_attempt' });
        const onCard = paying !== null && said?.reason === 'unresolved_attempt' && said.attempt === null;
        if (onCard) setWay(paying);
        setRefusal({ code, offerXlm: false, whileDue: true, message: onCard ? PAYMENT_IN_THE_WAY : paymentInTheWay(timeLimitOf(held?.validUntil)) });
        return;
      }
      setRefusal(refusalOf(error));
      return;
    }
    if (saysEnded(error)) {
      setQuote(null);
      setRefusal({ code: 'event_ended', offerXlm: false, message: EVENT_ENDED });
      onEnded();
      return;
    }
    setRefusal(refusalOf(error));
  };

  /** The last request of the press that is running: what a refusal carries is judged by it. */
  const pressAsked = useRef<Asked | null>(null);
  /** Runs one press: nothing else runs beside it, and whatever it throws is said on the panel. */
  const act = (task: () => Promise<void>): Promise<void> => {
    if (inFlight.current) return Promise.resolve();
    inFlight.current = true;
    touched.current = true;
    presses.current += 1;
    setRefusal(null);
    setNotice(null);
    return (async () => {
      try {
        await task();
      } catch (error) {
        await fail(error);
      } finally {
        inFlight.current = false;
        if (mounted.current) setPhase('idle');
        // Handed to Stellar by this press: what became of it is asked now, by the background check, with nothing held.
        if (quickLooks.current > 0) wakeBackground.current();
      }
    })();
  };

  /**
   * The server put its look for earlier payments off (429 look_throttled): the wait it names is spent here, on
   * screen, once, and the same request is made once more. A second put-off, or a longer wait, is the refusal.
   */
  const lookWaited = async <T,>(ask: () => Promise<T>): Promise<T> => {
    try {
      return await ask();
    } catch (putOff) {
      const wait = lookRetryAfterMs(putOff);
      if (wait === null || wait > LOOK_WAIT_MAX_MS) throw putOff;
      if (mounted.current) setNotice({ code: 'look_wait', text: lookingAgain(wait) });
      await sleep(wait);
      if (!mounted.current) throw new AlreadyShown();
      setNotice(null);
      // The wait was long enough for the tab to change hands: then nothing more is asked with this session.
      stopIfOver();
      return ask();
    }
  };

  const networkOf = (current: FundingConversion): string => {
    // The app, the wallet and the server must mean the same network before anything is built or signed.
    if (current.network.passphrase !== NETWORK_PASSPHRASE) {
      throw new Error('This page and NovaGift are set to different Stellar networks, so nothing was started.');
    }
    return current.network.passphrase;
  };

  /** Asks for the terms of converting USDC into exactly what is due. The one press that reads the market. */
  const getQuote = () =>
    act(async () => {
      const { conversion: current, due: dueNow, again: convertAgain, attempt: held } = live.current;
      const issuer = STUDIO_USDC_ISSUER;
      if (!current?.sourceAsset || !issuer || BigInt(dueNow) <= 0n || live.current.depositBusy) return;
      live.current.deposit.hush();
      setQuote(null);
      forgetQuote(projectId);
      reloadRead.current = 'done';
      // Refused before any request and before any wallet is read.
      localRouteAddress(routeOf(current));
      setPhase('account');
      await guard.require();
      stopIfOver();
      networkOf(current);
      setPhase('quoting');
      /** One quote request under its own key, and the answer only if it is for what was asked. */
      const ask = async (key: string) => {
        const asked = (pressAsked.current = asking());
        const got = await heardInTime(requestQuote(projectId, { expectedDueAtomic: dueNow, sourceAsset: { code: 'USDC', issuer }, ...acknowledgement(convertAgain ? held : null) }, key));
        // The quote must be for what was asked: this event and owner, this amount, the pinned USDC, not yet anything
        // signable, and a further conversion exactly when that was the organizer's choice.
        if (!aboutThis(got.funding) || !readConversion(got.funding).conversion || got.attempt.state !== 'QUOTED' || got.attempt.destAtomic !== dueNow || got.attempt.sourceAsset.issuer !== issuer || (got.attempt.previous?.id ?? null) !== (convertAgain ? (held?.id ?? null) : null)) {
          throw new ConversionAnswerError('quote');
        }
        syncRealClock(got.serverTime, asked.at);
        hear(asked, got.funding);
        return got.attempt;
      };
      // The quote's own key: made for this press, never the window's.
      let key = newIdempotencyKey('usdc-quote');
      let quoted = await lookWaited(() => ask(key));
      // The server hands out this event's live quote for as long as it lives, however little of it is left, and
      // one in its last seconds can no longer be used. The organizer pressed for a quote: so those last moments are
      // waited out here, and the server is asked once more, for a new one.
      const clockNow = serverNowMs();
      const tail = clockNow === null ? null : Date.parse(quoted.expiresAt) - clockNow;
      if (tail !== null && tail <= QUOTE_UNUSABLE_MS) {
        await sleep(Math.max(0, tail) + QUOTE_TAIL_SLACK_MS);
        if (!mounted.current) return;
        await guard.require();
        stopIfOver();
        key = newIdempotencyKey('usdc-quote');
        quoted = await lookWaited(() => ask(key));
      }
      if (!mounted.current) return;
      stopIfOver();
      // The page has read of another conversion meanwhile: that one is on the card, and this quote is not offered over it.
      const shownNow = card.current.attemptId;
      if (shownNow !== null && !(convertAgain && shownNow === held?.id)) return;
      setQuote({ attempt: quoted, dueAtomic: dueNow, expired: false });
      // So that a reload of this tab can show this quote again. Not for "convert again": that choice is not kept
      // across a reload, so its quote is not either.
      if (!convertAgain) noteQuote(projectId, { key, owner: ownerWallet ?? '', dueAtomic: dueNow, issuer, attemptId: quoted.id, expiresAt: quoted.expiresAt });
    });

  /**
   * The wallet may have signed, and NovaGift did not send it. Where the card is gone, or is about to go because the
   * sign-in ended, it cannot say so: the next card of this wallet does (conversionNote.ts).
   */
  const leaveNote = (error: unknown, attemptId: string) => {
    const wallet = useWalletStore.getState();
    if (!ownerWallet || wallet.connected !== true || wallet.publicKey !== ownerWallet) return;
    const cause = error instanceof ApprovalNotSentError ? error.cause : null;
    const signedOut =
      storedSessionWallet() === null || cause instanceof SignInReplacedError || (cause as { code?: string } | null | undefined)?.code === 'AUTH_REQUIRED' || (error instanceof FundingAccountError && error.reason === 'no_session');
    if (signedOut) leaveConversionNote(projectId, ownerWallet, 'sign_in_ended', attemptId);
    else if (!mounted.current) leaveConversionNote(projectId, ownerWallet, 'panel_left', attemptId);
  };

  /**
   * Asks the wallet to approve a prepared conversion and hands it to Stellar. What happened is asked after the press
   * is over (the background check), so that a server that takes long to say holds neither the payment lock nor the card.
   * terms are what the organizer was shown: the quote on the first request, the server's attempt on a repeat.
   */
  const approveAndSubmit = async (prepared: PreparedConversion, terms: ConversionAttempt, owner: string, passphrase: string, current: FundingConversion, key: string) => {
    const built = prepared.attempt;
    if (!built.txHash || !built.validUntil) throw new ConversionAnswerError('conversion');
    const validUntil = built.validUntil;
    // Preparing took a while, and the wallet app may have moved to another account without a word to this page: it is
    // read once more, right before the prompt.
    await guard.require();
    // Never after the quote's expiry: the preparation itself can take the last of its time.
    if (quoteOver(terms)) {
      const seen = await look(built).catch(() => null);
      if (seen && seen.state !== 'PREPARED') throw new AlreadyShown();
      throw new Error('This quote expired before your wallet could be asked, so your wallet was not asked.');
    }
    // Time left before the nearer of the two limits: the quote's expiry on the server's business clock, and the
    // transaction's own time limit on the server's real clock (this device's only when the server stated none).
    const msLeft = () => {
      const business = serverNowMs();
      const real = realNowMs() ?? Date.now();
      return Math.min(business === null ? 0 : Date.parse(terms.expiresAt) - business, Date.parse(validUntil) - real);
    };
    /** Also when the page has heard meanwhile that nothing is due any more: nobody buys XLM for that. */
    const stopHere = () => stopNow() ?? (BigInt(live.current.due) <= 0n ? 'covered' : null);
    setWalletAskedFor(terms.id);
    setPhase('approving');
    let answered = false; // the wallet answered, and may have signed
    let outcome: SubmitOutcome;
    try {
      outcome = await approveConversion(
        prepared,
        {
          owner,
          networkPassphrase: passphrase,
          destAtomic: terms.destAtomic,
          sendMaxAtomic: terms.sendMaxAtomic,
          networkFeeAtomic: terms.networkFeeAtomic,
          attemptId: terms.id,
          txHash: built.txHash,
          validUntil,
          ...routeOf(current),
        },
        {
          onStage: (stage) => mounted.current && setPhase(stage),
          mayAsk: () => stopHere() === null,
          afterWalletAnswer: (maySigned) => {
            answered = maySigned;
            return guard.requireAfterAnswer(maySigned);
          },
          // The same key, once more: the server answers with the same bytes, or the signature is discarded.
          // Its own reading of the server's clock counts from when it was asked for, so that an answer that comes too
          // late is seen as that. A sign-in that ended or was replaced meanwhile is not the one it was given to.
          recheck: async () => {
            const signedInAs = sessionGeneration();
            const asked = (pressAsked.current = asking());
            const again = await heardInTime(prepareConversion(projectId, built.id, key));
            syncRealClock(again.serverTime, asked.at);
            if (sessionGeneration() !== signedInAs) throw new SignInReplacedError();
            return again;
          },
          msLeft,
        },
      );
    } catch (error) {
      if (answered) leaveNote(error, built.id);
      // The account changed: the answer was discarded, and an attempt that is not this account's is not asked about.
      if (error instanceof FundingAccountError) throw error;
      if (!mounted.current) throw new AlreadyShown();
      // The tab is no longer the owner's (the wallet or the session changed while the server prepared, or while
      // the wallet was asked, or while the server was asked again): the account is read again so the card shows that,
      // and whether a wallet's answer was thrown away for it, and nothing else is asked.
      if (!stillOwner()) {
        void guard.recheck(answered ? { at: 'signed' } : {});
        throw new AlreadyShown();
      }
      // Asked again by its own key, the server said the conversion is on the ledger: that is the news.
      if (error instanceof ApprovalNotSentError && pressAsked.current && settledAlready(error.cause, built, pressAsked.current)) throw new AlreadyShown();
      const why = stopHere(); // read while this press still holds the lock
      // Not submitted by this page, but only the ledger can say whether the conversion happened (the wallet itself, or
      // another window, may have sent the same transaction). What it says is then the news, and nothing else is said.
      const seen = await look(built).catch(() => null);
      if (seen && seen.state !== 'PREPARED') throw new AlreadyShown();
      // The wallet approved and the approval was thrown away: said in full.
      if (error instanceof ApprovalNotSentError && error.walletAnswered) {
        if (mounted.current) {
          takeConversionNote(projectId, owner, built.id); // this card says it itself
          setRefusal(notSentRefusal(error, why));
        }
        throw new AlreadyShown();
      }
      if (error instanceof ApprovalNotSentError && error.reason === 'left') throw new StoppedError(why ?? 'left');
      throw error;
    }
    sentHere.current.add(built.txHash);
    quickLooks.current = QUICK_LOOKS;
    if (mounted.current && outcome.submitted === 'not_taken') setNotice({ code: 'not_confirmed', text: NOT_CONFIRMED });
  };

  /** One conversion press at a time for this project and wallet in every tab of this browser, a deposit press included. */
  const underLock = async (owner: string, task: () => Promise<void>) => {
    const outcome = await withPaymentLock(projectId, owner, async () => {
      // The browser grants its lock a moment after the press: the panel may be gone, or the tab another wallet's.
      if (!stillOwner()) return void (mounted.current && guard.recheck());
      stopIfOver(); // nothing is prepared for a conversion that would not be asked for
      await task();
    });
    if (outcome === PAYMENT_BUSY && mounted.current) setRefusal({ code: 'payment_busy', offerXlm: false, whileDue: true, message: paymentBusyText(projectId, owner) });
  };

  /** What the server released must be the conversion that was shown: the same attempt, on the same terms. */
  const sameTerms = (built: ConversionAttempt, terms: ConversionAttempt): boolean =>
    built.id === terms.id &&
    built.state === 'PREPARED' &&
    built.destAtomic === terms.destAtomic &&
    built.estimatedSourceAtomic === terms.estimatedSourceAtomic &&
    built.sendMaxAtomic === terms.sendMaxAtomic &&
    built.networkFeeAtomic === terms.networkFeeAtomic &&
    built.expiresAt === terms.expiresAt &&
    (built.previous?.id ?? null) === (terms.previous?.id ?? null) &&
    built.sourceAsset.issuer === STUDIO_USDC_ISSUER;

  /**
   * First approval: the conversion into the organizer's own wallet. Never followed by the deposit by itself.
   * The press takes the quote that its own button shows, this render's: live is written in an effect, a moment after the
   * page shows the render, and a press in that moment would find no quote in it.
   */
  const convert = () =>
    act(async () => {
      const shown = quote;
      const current = conversion;
      if (!shown || !current || depositBusyNow) return;
      // An expired quote is refused here as well as by the disabled button: whatever calls this, nothing is
      // prepared and the wallet is not asked. It is judged again after the account was read, because reading a
      // wallet's account can take as long as the wallet takes to answer.
      const expiredNow = () => shown.expired || remainingMs(shown) <= QUOTE_UNUSABLE_MS;
      const refuseExpired = () => {
        if (mounted.current) setQuote((held) => (held && held.attempt.id === shown.attempt.id ? { ...held, expired: true } : held));
      };
      if (expiredNow()) return refuseExpired();
      localRouteAddress(routeOf(current));
      setPhase('account');
      const owner = await guard.require();
      const passphrase = networkOf(current);
      if (expiredNow()) return refuseExpired();
      await underLock(owner, async () => {
        const key = windowKey(owner);
        setPhase('preparing');
        const prepared = await lookWaited(() => {
          pressAsked.current = asking(); // the request that is answered, not the one that was put off before it
          return heardInTime(prepareConversion(projectId, shown.attempt.id, key));
        }).catch((error: unknown) => {
          // Prepared by an earlier press whose answer was lost, and on Stellar since.
          if (pressAsked.current && settledAlready(error, { id: shown.attempt.id, txHash: null }, pressAsked.current)) throw new AlreadyShown();
          throw saysNothing(error) ? new PreparationUnknownError(shown.attempt.id) : error;
        });
        syncRealClock(prepared.serverTime, pressAsked.current?.at ?? steadyNow());
        if (!sameTerms(prepared.attempt, shown.attempt) || outlivesQuote(prepared.attempt)) throw new PreparationUnknownError(shown.attempt.id);
        if (!mounted.current) return;
        // From here the server holds a transaction: the panel shows the conversion being checked, whatever follows.
        adopt(prepared.attempt);
        forgetQuote(projectId);
        await approveAndSubmit(prepared, shown.attempt, owner, passphrase, current, key);
      });
    });

  /**
   * The server would not hand a held conversion out again. The wallet may have signed it before, so the ledger is asked
   * first, and what it says is the news; otherwise why the wallet was not asked, and that Stellar is still being
   * checked. Past its time limit this is the server's answer whatever became of it (quote_expired): only the look
   * tells. Any other failure is left to fail.
   */
  const refusedAgain = async (error: unknown, held: ConversionAttempt): Promise<void> => {
    if (!(error instanceof ApiError) || !mounted.current || (error.status ?? 500) >= 500) return;
    const code = error.code ?? '';
    const ended = saysEnded(error);
    const why = NOT_SENT_REASONS[ended ? 'event_ended' : code];
    if (!why) return;
    hear(pressAsked.current ?? asking(), refusalFunding(error));
    const seen = await look(held).catch(() => null);
    if (ended) onEnded();
    // Final for this transaction: it is not offered again. (An amount or a balance can still be put right.)
    if (ended || code === 'quote_expired' || code === 'nothing_due' || code === 'conversion_disabled') setAskAgainRefused(held.txHash);
    if (mounted.current && (!seen || seen.state === 'PREPARED')) setRefusal({ code: ended ? 'event_ended' : code, offerXlm: false, message: `Your wallet was not asked for this conversion again: ${why}. NovaGift keeps checking Stellar for it.` });
    throw new AlreadyShown();
  };

  /** A held conversion was asked for again and that was not answered: it was prepared before, so it may have happened (lookFailed). */
  const outcomeUnknown = (error: unknown): AlreadyShown => {
    if (mounted.current) setRefusal(lookFailed(error, OUTCOME_UNKNOWN));
    return new AlreadyShown();
  };
  /**
   * Ask my wallet again: for a conversion the server still holds, in the window whose key prepared it (also after
   * a reload: the key is the tab's). The server checks everything again and hands out the same transaction, so it
   * can still happen only once; to any other window it hands out nothing, and the page says so.
   */
  const askAgain = () =>
    act(async () => {
      const { attempt: held, conversion: current } = live.current;
      if (!held || held.state !== 'PREPARED' || !current || !held.txHash || sentHere.current.has(held.txHash)) return;
      setAcknowledgedId(null); // a second purchase for the same need is acknowledged each time (the button waits for it)
      localRouteAddress(routeOf(current));
      setPhase('account');
      const owner = await guard.require();
      const passphrase = networkOf(current);
      await underLock(owner, async () => {
        const key = windowKey(owner);
        setPhase('preparing');
        const asked = (pressAsked.current = asking());
        let prepared: PreparedConversion;
        try {
          prepared = await within(prepareConversion(projectId, held.id, key), undefined, LOOK_UNANSWERED);
        } catch (error) {
          const code = errorCode(error);
          if (code === 'conversion_pending' && mounted.current) {
            // Not this window's to sign: said once, and not offered again for this transaction.
            setAskAgainRefused(held.txHash);
            setRefusal({
              code,
              offerXlm: false,
              message:
                'This conversion was prepared in another window, or your wallet has made another transaction since it was prepared, so this page did not ask your wallet for it. NovaGift keeps checking Stellar for it.',
            });
            throw new AlreadyShown();
          }
          if (code === 'conversion_settled') throw settledAlready(error, held, asked) ? new AlreadyShown() : new OtherAnswerError();
          await refusedAgain(error, held);
          throw outcomeUnknown(error);
        }
        syncRealClock(prepared.serverTime, asked.at);
        // The terms on screen are the server's own attempt: what it releases now must still be that attempt.
        if (!sameTerms(prepared.attempt, held) || prepared.attempt.txHash !== held.txHash || prepared.attempt.validUntil !== held.validUntil || outlivesQuote(prepared.attempt)) throw outcomeUnknown(new ConversionAnswerError('conversion'));
        if (!mounted.current) return;
        await approveAndSubmit(prepared, held, owner, passphrase, current, key);
      });
    });

  /** A payment to the event begins, from whichever button: what was said here about a conversion goes, and late news about one is not said beside it. */
  const paying = (pay: () => Promise<void>) => {
    presses.current += 1;
    setRefusal(null);
    setNotice(null);
    setWay(null); // the server says afresh what is in the way of this payment, if anything is
    return pay();
  };
  /** Second approval: the ordinary deposit, and nothing else. Also Fund with wallet, the payment in XLM without a conversion. */
  const fundEvent = async () => {
    // The card named one payment and by now another would be asked for: it says so first, and the next press is on that.
    if (heldDeposit && judge(heldDeposit) !== earlierPayment) return setTick((n) => n + 1);
    await paying(deposit.payWithWallet);
  };
  /** The same, from the collapsed card. */
  const resume = fundEvent;
  const payAgain = () => paying(deposit.payAgain);
  const finishLater = () => {
    if (inFlight.current) return;
    presses.current += 1;
    setExpanded(false);
    setRefusal(null);
    setNotice(null);
  };

  /**
   * Check again for what this page has nothing of its own to show for: the deposit hook's look (POST deposits/reconcile),
   * which settles what is over, for this event and for the wallet's others, and then the event's own funding, which alone
   * says whether USDC is offered. What still stands is said by the card, by what the server names and never by a clock of
   * this page: a payment is over when a ledger proves it, seconds after its limit.
   */
  const checkWay = async () => {
    setPhase('reading');
    const found: { way: InTheWay | null } = { way: null };
    await live.current.deposit.checkInTheWay((looked) => {
      const named = paymentNamed(looked.attempt, looked.serverTime) ?? (looked.attempt === null && looked.otherProjectId !== null ? { event: 'other' as const, projectId: looked.otherProjectId } : null);
      // Where the card does not know yet that anything is in the way, the name would be let go at once, and late enough to
      // take the reading's word with it: there only the reading says it.
      if (live.current.inTheWay) setWay(named);
      found.way = named;
      return named !== null || looked.attempt?.kind === 'CONVERSION'; // a conversion of this event is shown by the reading that follows
    });
    if (!mounted.current) return;
    if (!(await readOwn(found.way))) setRefusal({ code: 'state_unknown', offerXlm: false, message: STATE_NOT_READ });
  };

  /**
   * Check again for the payment after a conversion: the same look, and then the event's own funding, which says whether that
   * payment is still open. The card alone says what stands: the deposit hook's sentences name its own button, which is not
   * on the page here, and would say "You can pay now" beside a card that has not been read yet. Said by the hook are only a
   * payment that was found, one for another event, and one that support has to settle.
   */
  const checkDeposit = async () => {
    setPhase('reading');
    let looked: ReconcileResult | null = null;
    await live.current.deposit.checkInTheWay((answer) => {
      looked = answer;
      syncRealClock(answer.serverTime, steadyNow()); // so that the card can say that the time limit has passed
      return answer.attempt ? !longPast(timeLimitOf(answer.attempt.validUntil), answer.serverTime) : answer.otherProjectId === null;
    });
    if (!mounted.current) return;
    const own = await readOwn();
    if (!looked || !mounted.current) return; // the look failed, or it found the payment: the hook has said so
    if (!own) setRefusal({ code: 'state_unknown', offerXlm: false, message: STATE_NOT_READ });
    else if ((looked as ReconcileResult).attempt === null && (looked as ReconcileResult).otherProjectId === null) setNotice({ code: 'none_found', text: NONE_FOUND });
  };
  /** The deposit hook's Check again where its own pay button is not on the page: the same look, said by this card. */
  const checkEarlierPayment = () => act(() => (live.current.attempt?.state === 'CONVERTED' ? checkDeposit() : checkWay()));

  /** Check again: asks the server to look at the ledger now. Never asks the wallet. */
  const checkAgain = () =>
    act(async () => {
      const { attempt: current } = live.current;
      if (doubt.current !== null) {
        setPhase('reading');
        await settleDoubt(doubt.current).catch((error: unknown) => setRefusal(lookFailed(error, 'it is not known yet whether a conversion was prepared for this event')));
        return;
      }
      if (live.current.inTheWay) return checkWay();
      if (!current || stateUnknown) {
        if (!(await readState())) setRefusal({ code: 'state_unknown', offerXlm: false, message: STATE_NOT_READ });
        return;
      }
      if (current.state === 'PREPARED') {
        setPhase('confirming');
        await look(current).catch((error: unknown) => setRefusal(lookFailed(error, OUTCOME_UNKNOWN)));
        return;
      }
      await checkDeposit();
    });

  /** The organizer chose to convert again although an earlier conversion's XLM was never used for the event. */
  const convertAgain = () => {
    if (inFlight.current) return;
    presses.current += 1;
    setRefusal(null);
    setNotice(null);
    setQuote(null);
    // The choice names the converted attempt it sets aside, and holds for that attempt only.
    setAsideId(live.current.attempt?.state === 'CONVERTED' ? live.current.attempt.id : null);
    setSource('USDC');
  };
  const cancelConvertAgain = () => {
    if (inFlight.current) return;
    presses.current += 1;
    setQuote(null);
    setRefusal(null);
    setAsideId(null);
  };

  const choose = (next: FundingSource) => {
    if (inFlight.current || next === source) return;
    presses.current += 1;
    touched.current = true;
    reloadRead.current = 'done'; // a choice made by hand: nothing is shown over it, and leaving USDC gives the quote up
    setSource(next);
    setRefusal(null);
    setNotice(null);
    // Leaving USDC withdraws the quote on screen: coming back needs a new, explicit one.
    setQuote(null);
    forgetQuote(projectId);
  };

  // While a conversion is unresolved, ask the server again by itself. It never asks the wallet. Only once the
  // wallet, the session and the owner are known to be one account: an attempt that is not this account's to see
  // is not asked about either.
  const unresolved = !active || guard.status !== 'ok' ? null : inDoubt ? 'state' : attempt?.state === 'PREPARED' ? `swap:${attempt.id}` : null;
  const background = useRef<() => Promise<boolean>>(async () => true);
  useEffect(() => {
    background.current = async () => {
      if (doubt.current !== null) return settleDoubt(doubt.current);
      const { attempt: current } = live.current;
      if (!current || current.state !== 'PREPARED') return (await readOwn()) !== null; // what is held is not known
      return (await look(current)).state !== 'PREPARED';
    };
  });
  // Wakes the background check before its wait is over: the tab was shown again, or got the focus back.
  const wakeBackground = useRef<() => void>(() => {});
  useEffect(() => {
    if (!unresolved) return;
    const run = { cancelled: false };
    /** Waits ms, or until woken; with ms null, until woken. */
    const rest = (ms: number | null) =>
      new Promise<void>((resolve) => {
        const timer = ms === null ? undefined : setTimeout(resolve, ms);
        wakeBackground.current = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    void (async () => {
      let first = true;
      while (!run.cancelled) {
        // Right after a submission: at once, then at the quick pace for a while.
        const quick = quickLooks.current > 0;
        await rest(first ? (quick ? 0 : RETRY_BASE_MS) : quick ? QUICK_LOOK_MS : RETRY_MAX_MS);
        first = false;
        // A hidden tab asks nothing: whoever looks at it next gets a check at once.
        while (!run.cancelled && tabHidden()) await rest(null);
        if (run.cancelled) return;
        // A press is asking right now. The other way round nothing waits: a check by itself never makes a press be
        // ignored, however long its answer takes.
        if (inFlight.current) continue;
        quickLooks.current = Math.max(0, quickLooks.current - 1);
        try {
          if (await background.current()) return;
        } catch {
          // Unreachable or refused for now: the next look tries again.
        }
      }
    })();
    const onReturn = () => {
      if (!tabHidden()) wakeBackground.current();
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      run.cancelled = true;
      wakeBackground.current();
      wakeBackground.current = () => {};
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [unresolved]);

  // Asking the wallet again is offered for the conversion the server holds, while its time limit and its quote
  // are still ahead on the server's clocks, in a tab that did not itself hand it to Stellar (that tab waits for
  // the ledger instead). Whether this window may sign it is the server's to say: it knows whose key prepared it.
  // Not on an ended event and not with the route switched off: there the server hands nothing out again.
  const heldHash = attempt?.state === 'PREPARED' ? attempt.txHash : null;
  const heldUntil = attempt?.state === 'PREPARED' ? attempt.validUntil : null;
  const businessNow = serverNowMs();
  const quoteMsLeft = attempt?.state === 'PREPARED' ? (businessNow === null ? 0 : Date.parse(attempt.expiresAt) - businessNow) : 0;
  const realNow = realNowMs();
  // Before the server's real clock is known to this page the limit is not judged here: the server refuses a late request.
  const limitMsLeft = heldUntil ? (realNow === null ? Infinity : Date.parse(heldUntil) - realNow) : 0;
  const askAgainMsLeft = heldHash ? Math.min(limitMsLeft, quoteMsLeft) - ASK_AGAIN_MARGIN_MS : 0;
  const canAskAgain = !closed && conversion?.enabled === true && !!heldHash && askAgainMsLeft > 0 && !sentHere.current.has(heldHash) && askAgainRefused !== heldHash && guard.status === 'ok' && local && issuerPinned;
  const askAgainTerms: AskAgainTerms | null =
    canAskAgain && attempt?.state === 'PREPARED' && attempt.validUntil
      ? { destAtomic: attempt.destAtomic, sendMaxAtomic: attempt.sendMaxAtomic, networkFeeAtomic: attempt.networkFeeAtomic, depositNetworkFeeAtomic: attempt.depositNetworkFeeAtomic, simulated: attempt.simulated, askBefore: attempt.validUntil }
      : null;
  useEffect(() => {
    if (!heldHash || askAgainMsLeft <= 0 || !Number.isFinite(askAgainMsLeft)) return;
    // When the time comes, the offer goes away by itself.
    const timer = setTimeout(() => setTick((n) => n + 1), askAgainMsLeft + 50);
    return () => clearTimeout(timer);
    // askAgainMsLeft changes on every render; the deadline itself is what the timer follows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heldHash, heldUntil]);

  /**
   * The payment prepared after the conversion, beside what the wallet would be asked for now. same: that very payment,
   * inside its time limit and for what is due. over: its time is over, so the server settles it and a new payment is made
   * for what is due. other: it can still arrive, and another amount is due: nothing can be asked for before it is over.
   */
  const heldDeposit = attempt?.state === 'CONVERTED' && attempt.deposit?.state === 'PREPARED' ? attempt.deposit : null;
  const depositMsLeft = (held: ConversionDeposit) => Date.parse(held.validUntil) - (realNowMs() ?? Date.now());
  const judge = (held: ConversionDeposit) => (depositMsLeft(held) <= 0 ? 'over' : held.amountAtomic === due ? 'same' : 'other');
  const earlierPayment = heldDeposit && judge(heldDeposit);
  const depositEnds = heldDeposit?.validUntil ?? null;
  useEffect(() => {
    // Its time runs out while the card is on screen: the words change then.
    const left = heldDeposit ? depositMsLeft(heldDeposit) : 0;
    if (left <= 0) return;
    const timer = setTimeout(() => setTick((n) => n + 1), left + 50);
    return () => clearTimeout(timer);
    // The time limit is what the timer follows, not the clock.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depositEnds]);

  /** After a conversion that came to nothing: what can be done now, by the event as the card shows it. */
  const whatNow = (): string => {
    if (closed) return ' This event has ended, so it takes no more funding.';
    if (BigInt(due) <= 0n) return ' This event is funded in full, so nothing more is due.';
    if (offerable) return ' You can get a new quote or pay with XLM.';
    if (inTheWay) return ' Something else that was prepared is not settled yet, as said above.';
    return mayLand || !funding?.deposit ? '' : ' You can pay with XLM.';
  };

  let view: UsdcView;
  // An account that is not the owner's sees only that, whatever else there would be to show.
  if (guarded && guard.status === 'changed') view = { kind: 'account_changed', message: guard.message };
  else if (!active) view = { kind: 'none' };
  else if (unreadable) view = { kind: 'unreadable' };
  else if (guard.status !== 'ok' && (attempt?.state === 'PREPARED' || attempt?.state === 'CONVERTED')) view = { kind: 'checking_account' };
  else if (inDoubt) view = guard.status === 'ok' ? { kind: 'checking_state' } : { kind: 'checking_account' };
  else if (attempt?.state === 'PREPARED') view = { kind: 'checking_conversion', attempt };
  else if (attempt?.state === 'CONVERTED' && attempt.deposit?.state === 'PREPARED') view = { kind: 'checking_deposit', attempt, deposit: attempt.deposit, earlier: earlierPayment ?? 'over', passed: earlierPayment === 'over' && realNowMs() !== null };
  else if (attempt?.state === 'CONVERTED' && (closed || BigInt(due) <= 0n)) view = { kind: 'receipt', attempt };
  else if (attempt?.state === 'CONVERTED' && !(again && canStart)) view = { kind: 'converted', attempt, expanded };
  else if (inTheWay) view = { kind: 'in_the_way', way };
  else if (offerable || (again && canStart)) view = { kind: 'offer', again: again && attempt?.state === 'CONVERTED' };
  else view = { kind: 'none' };

  // Closed for funding: what a refusal said stays, its invitation to convert or to pay does not (as the deposit's own words).
  const refusalText = refusal && withoutInvitation(refusal.message);
  const refusalNow = closed && refusal ? (refusalText === null ? null : { ...refusal, message: refusalText }) : refusal;

  // The card about what is in the way is on screen. While this window makes a payment, or waits for it, the payment's own words are.
  const inTheWayShown = view.kind === 'in_the_way' && (phase !== 'idle' || !depositBusyNow);

  return {
    view,
    /** The account is watched for this card (something of USDC funding is on it) and is still being read: nothing of the card is shown yet. */
    accountPending: guarded && guard.status !== 'ok' && guard.status !== 'changed',
    /** XLM or USDC, as chosen; only meaningful while the choice is offered. */
    source: (view.kind === 'offer' ? (view.again ? 'USDC' : source) : 'XLM') as FundingSource,
    choose,
    conversion,
    /** The project takes no more funding: what is unfinished is shown and can be checked, and nothing is offered. */
    closed,
    due,
    /** The account the wallet is using, once read; null while it is being read. */
    account: guard.status === 'ok' ? guard.account : null,
    phase,
    walletAskedFor,
    busy: phase !== 'idle',
    /**
     * A conversion, or the payment made after one, is on its way or may be: held by the server, not known, not readable,
     * or being asked for by this press. Nobody is told how to transfer from another app meanwhile (FundingPanel).
     */
    unsettled: phase !== 'idle' || unreadable || inDoubt || mayLand || attempt?.state === 'PREPARED' || attempt?.deposit?.state === 'PREPARED',
    inTheWayShown,
    /** The card has a Check again of its own, for whatever is not settled yet: then that is the one of the page (FundingPanel). */
    hasCheckAgain: inTheWayShown || ['checking_state', 'checking_conversion', 'checking_deposit'].includes(view.kind),
    quote: view.kind === 'offer' ? quote : null,
    quoteExpired,
    secondsLeft,
    refusal: view.kind === 'account_changed' || (mayLand && refusal?.offerXlm) ? null : refusalNow,
    notice: view.kind === 'account_changed' ? null : notice?.over ? { ...notice, text: notice.text + whatNow() } : notice,
    getQuote,
    convert,
    fundEvent,
    payAgain,
    finishLater,
    resume,
    checkAgain,
    checkEarlierPayment,
    askAgain,
    /** The server still holds an unexpired conversion this tab did not send: the wallet may be asked for it again. */
    canAskAgain: canAskAgain && askAgainTerms !== null,
    /** What asking again would ask for; on screen before the press. */
    askAgainTerms,
    /** Asking again would spend USDC once more for this event, and the organizer has said that they know. */
    acknowledged: attempt !== null && acknowledgedId === attempt.id,
    acknowledge: (known: boolean) => setAcknowledgedId(known ? (live.current.attempt?.id ?? null) : null),
    convertAgain,
    cancelConvertAgain,
    /** Whether a new conversion could be started at all (the server, the network, the build and the project allow it). */
    canStart,
  };
}

export type UsdcConversionState = ReturnType<typeof useUsdcConversion>;
