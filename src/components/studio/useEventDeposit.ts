import { useEffect, useRef, useState } from 'react';
import {
  expiredAttemptLimit,
  fetchFunding,
  lookRetryAfterMs,
  prepareDeposit,
  preparedServerTime,
  prepareRefusal,
  reconcileDeposits,
  reconcileRefusal,
  recordDeposit,
  refusalServerTime,
  scanDeposits,
  scanRetryAfterMs,
  timeLimitOf,
  type DepositRecord,
  type DepositResult,
  type Funding,
  type PreparedDeposit,
  type ReconcileResult,
  type ScanResult,
} from '@/api/funding.api';
import { errorCode, errorText } from '@/api/http';
import { messageForError } from '@/api/errorMessages';
import { isRateLimited, steadyNow } from '@/lib/moneyFreshness';
import { PaymentAbandonedError, PaymentSubmitError, PaymentWithheldError, sendPreparedXlm } from '@/services/xlm';
import { PAYMENT_BUSY, PAYMENT_NOT_SENT_ELSEWHERE, PAYMENT_OPEN_ELSEWHERE, paymentBusyText, paymentInProgress, paymentLockLost, withPaymentLock } from './paymentLock';
import { useWalletStore } from '@/stores/useWalletStore';
import { formatXlm, stroopsToXlm } from '@/lib/stellarAmount';
import { allRequestedBack } from '@/lib/refundStatus';
import { accountExists } from '@/lib/stellarAccount';
import { accountChangedProblem, classifyWalletError, unfundedProblem, WalletProblemError, WALLET_MESSAGES } from '@/lib/wallet/walletProblems';
import type { ConnectResult } from '@/lib/wallet/kit';
import {
  addSupersededDeposit,
  readPendingDeposit,
  readSupersededDeposits,
  removeSupersededDeposits,
  storePendingDeposit,
  subscribePendingDeposit,
  type PendingDeposit,
} from './pendingDeposit';
import { readConversion } from '@/api/conversion.api';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useNetworkName } from '@/hooks/useNetworkName';
import type { NamedLedger } from '@/lib/ledgerName';
import { sessionGeneration } from '@/lib/session';
import { walletScopeNow } from '@/lib/walletScope';
import {
  forgetPreparedPayment,
  forgetReservationKey,
  keepPreparedPayment,
  keptPreparedPayment,
  keptReservationKey,
  leaveDepositNote,
  takeDepositNote,
  type DepositNote,
} from './reservationKey';
import { TIME_BOUND_MARGIN_MS, pastByServer, longPast, dueOf, isPastTimeBound, newlyRecorded, isDefinite, type Standing, type RecordOutcome } from './depositAnswers';
import {
  STILL_NOT_FOUND,
  NEVER_MADE,
  NEVER_TAKEN,
  UNTIL_SETTLED,
  NOT_TAKEN,
  REPLACED_NOT_FOUND,
  CANNOT_CHECK_DUE,
  limitedDue,
  ALREADY_PAID,
  FOUND_EARLIER,
  restDue,
  CANNOT_CHECK_EARLIER,
  inProgress,
  closedReason,
  notEligible,
  nothingEarlierAndClosed,
  lookingAgain,
  LOOK_WAIT_MAX_MS,
  stillReading,
  cannotReadHistory,
  cannotBeMatched,
  expiredBeforeAsking,
  notEnoughXlm,
  NETWORK_FEE_HIGH,
  NOT_SENT,
  notConfirmed,
  signInEnded,
  SIGNED_IN_AGAIN,
  SIGN_IN_FIRST,
  SIGNED_IN,
  SignInEndedError,
  isSignInEnded,
  LEFT_BEFORE_SENDING,
  expiredAfterSigning,
  closedAfterSigning,
  coveredAfterSigning,
  anotherPrepared,
  SIGNED_AND_RECORDED,
  SignedPaymentRecorded,
  notTheSamePayment,
  walletChanged,
  EARLIER_PAST_LIMIT,
  notSettled,
  TOO_CLOSE_MS,
  tooCloseToLimit,
  otherAmountReserved,
  firstStillValid,
  CANNOT_CHECK_FIRST,
  FIRST_RECORDED,
  nothingEarlierButNotLooked,
  NOT_LOOKED_AND_CLOSED,
  ownStillOpen,
  ONLY_RECENT_ELSEWHERE,
  withoutInvitation,
  REFUSED_FOR_ANOTHER,
  NOTHING_ELSE,
  NOTHING_EARLIER,
  HELD_ELSEWHERE,
  STILL_RECORDING,
  NOT_KNOWN_YET,
  WALLET_SILENT,
  CLOSED_MEANWHILE,
  fundingChanged,
  takenBack,
  anotherPayment,
  refusedPayment,
  tooSoon,
  foundText,
  alreadyRecorded,
  type Named,
  verifiedText,
  KEEPS_CHECKING,
  scanNotes,
  type ClosedReason,
} from './depositWords';

// For the pages that show a payment and their tests, which know this file.
export { longPast, pastByServer } from './depositAnswers';
export { CANNOT_CHECK_EARLIER, isNotEnoughXlm, PAY_AGAIN_NOTE, preparedEarlier, UNRESOLVED_PAYMENT, withoutInvitation } from './depositWords';

/**
 * connecting: reading the wallet; checking: the server looks on Stellar for an earlier payment and reserves this
 * one, before the wallet is asked; approving: waiting in the wallet app; confirming: approved, and the server is
 * asked once more before anything is sent; submitting/verifying: on its way.
 */
export type DepositStage = 'idle' | 'checking' | 'connecting' | 'approving' | 'confirming' | 'submitting' | 'verifying';

/** A message for the host; `deposit` is set once the ledger has confirmed it, and `ledger` where the text itself names that ledger. */
export type DepositNotice = { text: string; deposit?: DepositRecord; ledger?: NamedLedger };

const TX_HASH = /^[0-9a-f]{64}$/i;
// A just-submitted payment can take a few ledgers to show up on Horizon.
const AFTER_PAY_ATTEMPTS = 10;
// A typed-in hash was usually paid a while ago, so it needs fewer retries.
const MANUAL_ATTEMPTS = 3;
const NOT_FOUND_DELAY_MS = 2_000;
// While a payment is pending, the record call is retried by itself: 3 s, 6 s, 12 s, 24 s, then every 30 s.
const RETRY_BASE_MS = 3_000;
const RETRY_MAX_MS = 30_000;
/**
 * Every such check reads the ledger (the hash, the scan, the look), and a wallet's reads are limited. A payment is
 * normally settled a minute or two after its time limit; one that still is not five minutes after it is checked ever
 * more rarely, down to once every five minutes, until the page is opened again or Check again is pressed.
 */
const OFTEN_AFTER_LIMIT_MS = 5 * 60_000;
const RARE_MAX_MS = 5 * 60_000;
/** A held payment's limit is never further ahead than this: a payment is valid for two minutes. More is a wrong device clock. */
const LIMIT_AHEAD_MAX_MS = 10 * 60_000;

// The guard against a second wallet request is paymentLock: one press that pays at a time per project and paying
// wallet, in every tab of this browser, held until that press's whole operation has ended (not for a fixed time).
/** What is due was read this long before the wallet could be asked (a wallet list left open, a slow network): read it again first. */
const DUE_READ_STALE_MS = 5_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * A press that pays holds the payment lock until it ends, so every step of it must end: an answer NovaGift or
 * Stellar never sends is given up after this long (and treated like any other failed read: nothing is asked).
 */
const STEP_TIMEOUT_MS = 30_000;
export function within<T>(promise: Promise<T>, ms = STEP_TIMEOUT_MS, words = 'No answer in time.'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(words)), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
// The server scans one project at most every 15 seconds (Look for a missing payment, Check again; never the paying press).
const SCAN_INTERVAL_MS = 15_000;
/** Check again waits out this much of the scan's pace; more is not waited for, and the page says what was not looked at. */
const SCAN_WAIT_MS = 5_000;
/**
 * This window's key for the server's reservation (the Idempotency-Key of POST /deposits/prepare). A page served over
 * plain http from another machine has no crypto.randomUUID; getRandomValues is there too.
 */
export function newWindowKey(): string {
  const source = globalThis.crypto as Crypto | undefined;
  if (typeof source?.randomUUID === 'function') return source.randomUUID();
  if (typeof source?.getRandomValues !== 'function') {
    throw new Error('This browser cannot prepare a payment safely (it offers no secure random numbers), so your wallet was not asked. Use a current browser.');
  }
  return Array.from(source.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function recordOnce(projectId: string, hash: string): Promise<RecordOutcome> {
  try {
    return { kind: 'recorded', result: await within(recordDeposit(projectId, hash)) };
  } catch (error) {
    const code = errorCode(error);
    if (code === 'deposit_not_found') return { kind: 'not_found' };
    // Definitive answers about this transaction: it can never be credited to this event.
    if (code?.startsWith('deposit_') || code === 'invalid_tx_hash') return { kind: 'refused', error };
    // 502 horizon_unavailable, 401, 500, a dropped connection: the payment may well be recorded later.
    return { kind: 'unavailable', error };
  }
}

function connectProblem(result: ConnectResult): Error {
  if (result.outcome === 'cancelled') return new WalletProblemError({ kind: 'rejected', message: WALLET_MESSAGES.rejected });
  if (result.outcome === 'timed_out') return new WalletProblemError({ kind: 'no_answer', message: WALLET_MESSAGES.no_answer });
  const problem = classifyWalletError(result.error ?? '');
  return problem ? new WalletProblemError(problem) : new Error(result.error || 'Connect a wallet to fund this event.');
}

/**
 * The account the wallet app is using right now. It can differ from the one that
 * signed in to Studio (accounts can be switched in the wallet at any time).
 */
async function liveWalletAccount(): Promise<string> {
  const wallet = useWalletStore.getState();
  if (wallet.connected) return wallet.liveAddress();
  const result = await wallet.connect();
  if (!result.connected || !result.publicKey) throw connectProblem(result);
  return result.publicKey;
}

/**
 * The API credits a deposit only when it comes from the event's owner wallet, so
 * paying from any other account would strand XLM in the shared account.
 */
function assertOwnerWallet(source: string, ownerWallet: string | null | undefined): void {
  if (!ownerWallet) {
    throw new Error('This event has no owner wallet on record, so a deposit could not be credited to it. Nothing was signed.');
  }
  if (source !== ownerWallet) throw new WalletProblemError(accountChangedProblem(source, ownerWallet));
}

/**
 * Funding an event: pay the shared distribution account with this event's memo
 * (from the owner's connected wallet or any other app), then have the API verify
 * the transaction on the ledger and credit it to this event only.
 *
 * The server prepares and reserves the one payment before any wallet is asked
 * (POST /deposits/prepare, with this window's key): it looks on Stellar for an
 * earlier payment from any window or device first, and a second window gets no
 * transaction while the first one's reservation stands. After the wallet signs,
 * the server is asked once more and only the same transaction is submitted.
 *
 * The payment is remembered (pendingDeposit, shared by every tab) from the moment
 * the wallet signs, before it is submitted, until NovaGift has recorded it, refused
 * it for good, or it is proven dead. Meanwhile paying again is refused, the record
 * call is retried by itself, and Check again also asks the server to scan for it.
 * `onRecorded` receives the funding from the deposit answer, so nothing has to be
 * fetched again to show the event as funded.
 */
export function useEventDeposit(
  projectId: string,
  funding: Funding | null,
  ownerWallet: string | null | undefined,
  onRecorded: (funding?: Funding) => void,
  /** What the page calls this money, for the sentence when nothing is due any more. */
  subject: keyof typeof ALREADY_PAID = 'project',
  /** The page takes no more funding for this project (it ended, or its gifts were sent): a press still on its way asks no wallet. */
  closed = false,
  /** What the card calls it, in the notices after a payment: a project's page tells an event from a gift project. */
  noun: Named = subject === 'gift' ? 'gift' : 'event',
) {
  const [stage, setStage] = useState<DepositStage>('idle');
  const [error, setError] = useState<string | null>(null);
  // `verified`: the deposit of a headline. It is worded where it is shown, below: the server may name its ledger only after it.
  const [said, setNotice] = useState<DepositNotice | { verified: DepositRecord } | null>(null);
  // The last press ended because the sign-in had ended (before, or after a payment was approved in the wallet).
  const [signInEndedAt, setSignInEndedAt] = useState<'before' | 'approved' | null>(null);
  const [hashInput, setHashInput] = useState('');
  const network = useNetworkName();
  const { network: ledger } = useAppSettings();
  // The server could not finish its look for an earlier payment (it did not answer, or is still reading the wallet's
  // history): the page offers Check again, which asks it once more and never the wallet.
  const [earlierPaymentUnknown, setEarlierPaymentUnknown] = useState(false);
  // A payment prepared earlier may still count, and no Check again is offered for it: it is on Stellar and could not be
  // matched (NovaGift support settles that), or its time limit has just passed (the next press settles it).
  const [unsettled, setUnsettled] = useState(false);
  // The wallet gave a signature in this panel, or in the one before it, and NovaGift did not send the payment.
  const approvedUnsent = useRef(false);
  // What the server last named as prepared for this project and not settled: by a look (Check again), or as the payment
  // this wallet signed here. It can still arrive, whatever else the page reads meanwhile. It goes when a later look
  // names nothing, when the server releases another transaction (it does that only with nothing unresolved), or when
  // this window's own payment is recorded. A page that was loaded again starts with the one this tab kept (reservationKey.ts).
  const [standing, setStanding] = useState<Standing | null>(() => {
    const kept = keptPreparedPayment(projectId, ownerWallet ?? '');
    return kept && { mine: true, conversion: false, ...kept, earlier: true };
  });
  const named = (attempt: ReconcileResult['attempt']) =>
    setStanding(attempt && { mine: attempt.mine, hash: attempt.txHash, conversion: attempt.kind === 'CONVERSION', amountAtomic: attempt.amountAtomic, validUntil: attempt.validUntil });
  // A conversion that the event's own funding shows as well has a card of its own from then on (useUsdcConversion), which
  // says what becomes of it. Its time limit tells it: the look never names a conversion by its hash.
  // A payment is over when the server prepared a conversion after it (it prepares nothing beside something unresolved), and
  // when the funding that showed it as open after a conversion shows it no more. A funding that never showed it can be older.
  const shownAttempt = (funding && readConversion(funding).conversion?.attempt) ?? null;
  const conversionShown = timeLimitOf(shownAttempt?.validUntil);
  const depositShown = shownAttempt?.deposit?.state === 'PREPARED' ? timeLimitOf(shownAttempt.deposit.validUntil) : null;
  const shownOpen = useRef<number | null>(null);
  useEffect(() => {
    const limit = timeLimitOf(standing?.validUntil);
    if (!standing || limit === null || conversionShown === null) return;
    if (depositShown === limit) shownOpen.current = limit;
    const over = standing.conversion ? limit === conversionShown : limit < conversionShown || (depositShown === null && shownOpen.current === limit);
    if (!over) return;
    if (standing.hash) forgetPreparedPayment(projectId, ownerWallet ?? '', standing.hash);
    setStanding(null);
  }, [standing, conversionShown, depositShown, projectId, ownerWallet]);
  /** After such a signature only the ledger can say what became of it: Check again is on offer. */
  const offerCheckAgain = (signed?: PreparedDeposit) => {
    approvedUnsent.current = true;
    setEarlierPaymentUnknown(true);
    if (signed) named({ ...signed.attempt, mine: true, pastLimit: false });
  };
  // This window's key for the server's reservation, sent with every prepare and reconcile request (the first, a
  // retry, the asking after the wallet answered, Check again). It is the one the tab keeps for this project and its
  // paying wallet (reservationKey.ts), so a page that was loaded again or mounted again asks with the key its own
  // reservation was made under. Only the project's owner, connected in this tab, has a kept key; for anyone else,
  // and where storage cannot be used, the key is held here only, per mounted hook, as it was before it was kept.
  const heldKey = useRef<{ projectId: string; wallet: string; key: string } | null>(null);
  const connectedOwner = (): string => {
    const wallet = useWalletStore.getState();
    return wallet.connected && wallet.publicKey && wallet.publicKey === ownerWallet ? wallet.publicKey : '';
  };
  const windowKey = (payer: string = connectedOwner()): string => {
    // The key this panel has already asked with stays its key until the reservation settles, whatever becomes of the
    // tab's storage meanwhile: another key would read this panel's own reservation as another window's. It is written
    // again when storage lost it or did not take it.
    const own = heldKey.current?.projectId === projectId && heldKey.current.wallet === payer ? heldKey.current.key : null;
    const kept = payer && payer === ownerWallet ? keptReservationKey(projectId, payer, () => own ?? newWindowKey()) : null;
    const key = own ?? kept ?? newWindowKey();
    heldKey.current = { projectId, wallet: payer, key };
    return key;
  };
  /** The reservation made under this key is settled: the next one is made under a new key. */
  const reservationSettled = () => {
    if (ownerWallet) forgetReservationKey(projectId, ownerWallet);
    heldKey.current = null;
    setStanding((known) => (known?.mine ? null : known));
  };
  // The last transaction the server released to this window (with this key): what an answer about "the earlier
  // reservation of this window" is about. Kept in the page only, like the key.
  const lastPrepared = useRef<{ hash: string; validUntil: number | null; amountAtomic: string } | null>(null);
  const released = (prepared: PreparedDeposit) => {
    closedByServer.current = null;
    const { txHash: hash, validUntil, amountAtomic } = prepared.attempt;
    lastPrepared.current = { hash, validUntil: timeLimitOf(validUntil), amountAtomic };
    keepPreparedPayment(projectId, ownerWallet ?? '', { hash, amountAtomic, validUntil }); // for a page that is loaded again before it is settled
    return prepared;
  };
  const closedNow = useRef(closed);
  // The page shows that nothing is due any more: it can have heard that while a press was on its way.
  const coveredNow = useRef(false);
  useEffect(() => {
    closedNow.current = closed;
    coveredNow.current = funding !== null && dueOf(funding) <= 0n;
  });
  const stopIfClosed = (): void => {
    if (closedNow.current) throw new Error(CLOSED_MEANWHILE);
  };
  // The same as closedByServer below, for the page: it no longer offers the payment. Read when a press or a check ends.
  const [ended, setEnded] = useState(false);
  // The server's last answer to a pay press was that the event has ended, or that its gifts were sent: Check again then never says "You can pay now".
  const closedByServer = useRef<ClosedReason | null>(null);
  // A sentence left for this panel by the one before it (the sign-in ended after an approval, or that panel was left): shown once.
  useEffect(() => {
    const show = (only?: DepositNote) => {
      const owner = connectedOwner();
      const note = owner && takeDepositNote(projectId, owner, only);
      if (!note) return;
      setError(note === 'panel_left' ? LEFT_BEFORE_SENDING : SIGNED_IN_AGAIN);
      offerCheckAgain(); // the sentence names it
    };
    show();
    // A panel that was left can end its press after this one is on screen (its wallet was still open): the record made at
    // its signing goes then, and what it could not say is said here.
    return subscribePendingDeposit(projectId, () => show('panel_left'));
    // Read once per mounted panel and project: it is a note for "the next panel", not a state to follow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);
  const [pending, setPendingState] = useState<PendingDeposit | null>(() => readPendingDeposit(projectId));
  // Payments set aside by Pay again: shown until a record shows them or the host dismisses them.
  const [superseded, setSuperseded] = useState(() => readSupersededDeposits(projectId));
  // One wallet payment or check at a time: a second click while one runs is ignored.
  const inFlight = useRef(false);
  // Check again was pressed for the held payment: the page's own checks start their pace afresh.
  const [handChecks, setHandChecks] = useState(0);
  const checkedByHand = useRef(false);
  // When the server may be asked to scan again (it answers 429 scan_throttled more often than every 15 s), on the clock
  // that only moves forward: a device clock set back must not hold the next scan back.
  const nextScanAt = useRef(0);
  // The payment whose submit the network accepted while this page was open: that one has reached Stellar.
  const acceptedByNetwork = useRef<string | null>(null);
  const notRecordedYet = (hash: string) => (acceptedByNetwork.current === hash ? STILL_RECORDING : NOT_KNOWN_YET);
  const onRecordedRef = useRef(onRecorded);
  useEffect(() => {
    onRecordedRef.current = onRecorded;
  });
  // A scan started here may answer after the panel or payment step is gone: then it only updates storage.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // The wallet this panel was opened for (lib/walletScope). Once another wallet has taken over the tab, what an
  // earlier request brings back is not this page's any more: the payment record in storage is still settled for
  // its owner, but the page is told nothing and nothing further is requested with the new wallet's session.
  const scope = useRef(walletScopeNow()).current;
  const sameWallet = () => walletScopeNow() === scope;
  /** The sender is still looking at this panel with the same wallet: only then may a wallet request open. */
  const stillHere = () => mounted.current && sameWallet();
  const tell = (fresh?: Funding) => {
    if (sameWallet()) onRecordedRef.current(fresh);
  };

  // Another tab (or another component on this page) may set or clear the lock.
  useEffect(() => {
    setPendingState(readPendingDeposit(projectId));
    setSuperseded(readSupersededDeposits(projectId));
    return subscribePendingDeposit(projectId, () => {
      setPendingState(readPendingDeposit(projectId));
      setSuperseded(readSupersededDeposits(projectId));
    });
  }, [projectId]);

  // A replaced payment that is among the recorded deposits (found by a scan, a hash, another tab) is no longer missing.
  const recordedHashes = funding?.deposits.map((d) => d.txHash).join(',') ?? '';
  useEffect(() => {
    if (recordedHashes) removeSupersededDeposits(projectId, recordedHashes.split(','));
  }, [projectId, recordedHashes]);
  // Nor does the payment prepared in this tab stand any more once it is among them, whoever recorded it and when.
  useEffect(() => {
    const kept = keptPreparedPayment(projectId, ownerWallet ?? '');
    if (kept && recordedHashes.split(',').includes(kept.hash)) reservationSettled();
  });

  const setPending = (next: PendingDeposit | null) => {
    storePendingDeposit(projectId, next);
    setPendingState(next);
  };
  // Only a definitive answer about the pending transaction ends the wait.
  const settlePending = (hash: string) => {
    if (readPendingDeposit(projectId)?.hash === hash) setPending(null);
  };
  /** This payment can never count for the project, by the server's answer about its hash, or the host forgets it: nothing is expected of it any more, also not after a reload. */
  const settleAsOver = (hash: string) => {
    settlePending(hash);
    forgetPreparedPayment(projectId, ownerWallet ?? '', hash);
    setStanding((known) => (known?.hash === hash ? null : known));
  };
  // Past its time limit and not found: kept (nothing pays by itself), marked for the sender to decide. The mark goes
  // again (`past` false) when the server's time says that the limit has not passed after all.
  const markUnresolved = (hash: string, past = true) => {
    const current = readPendingDeposit(projectId);
    if (current?.hash === hash && (current.unresolved === true) !== past) setPending({ ...current, unresolved: past || undefined });
  };

  /**
   * A funding the server just answered with (a read of what is due, a scan, a look) lists the payment held here: it is
   * recorded, so its wait is over at once and its reservation is settled. True when it was. Replaced payments that are
   * listed are no longer missing either.
   */
  const settleListed = (reported: Funding): boolean => {
    const recorded = reported.deposits.map((d) => d.txHash);
    removeSupersededDeposits(projectId, recorded);
    const held = readPendingDeposit(projectId);
    if (!held || !recorded.includes(held.hash)) return false;
    settlePending(held.hash);
    reservationSettled();
    return true;
  };

  /**
   * After Pay again's payment is recorded, one scan by itself (no wallet involved): it finds the payment it
   * replaced if that one left the wallet too. It waits for the server's pace between scans.
   */
  const scanForReplaced = async () => {
    const wait = nextScanAt.current - steadyNow();
    if (wait > 0) await sleep(wait);
    if (!sameWallet()) return;
    let scan: ScanResult;
    try {
      scan = await within(scanDeposits(projectId));
      nextScanAt.current = steadyNow() + SCAN_INTERVAL_MS;
    } catch (error) {
      nextScanAt.current = steadyNow() + (scanRetryAfterMs(error) ?? SCAN_INTERVAL_MS);
      return; // Look for a missing payment stays on the panel
    }
    settleListed(scan.funding);
    if (!mounted.current) return; // e.g. the gift was sent and its payment step closed: nothing more to tell it
    if (scan.refused) setError(refusedPayment(noun));
    if (scan.recorded) {
      setNotice({ text: foundText(scan, noun) });
      tell(scan.funding);
    }
  };

  const accept = (hash: string, result: DepositResult) => {
    // The payment held here since its signing is this tab's reservation, also after a reload (when lastPrepared is gone).
    const heldHere = readPendingDeposit(projectId)?.hash === hash;
    settlePending(hash);
    // The payment this window was given is recorded, or nothing more is due: that reservation is settled.
    if (heldHere || hash === lastPrepared.current?.hash || (result.funding && dueOf(result.funding) <= 0n)) reservationSettled();
    removeSupersededDeposits(projectId, [hash, ...(result.funding?.deposits ?? []).map((d) => d.txHash)]);
    setError(null);
    setNotice(result.alreadyRecorded ? { text: alreadyRecorded(noun), deposit: result.deposit } : { verified: result.deposit });
    setHashInput('');
    tell(result.funding);
    if (readSupersededDeposits(projectId).length) void scanForReplaced();
  };

  /**
   * Looks a hash up until it is recorded, refused or (for deposit_not_found)
   * the attempts run out. Throws a message for the host when it is not recorded.
   */
  const verify = async (hash: string, attempts: number) => {
    setStage('verifying');
    for (let attempt = 1; ; attempt++) {
      // Another wallet took over: the payment stays remembered for its owner, who checks it on return.
      if (!sameWallet()) return;
      const outcome = await recordOnce(projectId, hash);
      if (outcome.kind === 'recorded') return accept(hash, outcome.result);
      if (outcome.kind === 'refused') {
        settleAsOver(hash);
        throw outcome.error;
      }
      const ours = readPendingDeposit(projectId)?.hash === hash;
      if (outcome.kind === 'unavailable') {
        if (ours) throw new Error(notRecordedYet(hash));
        throw outcome.error;
      }
      // Not on the ledger (yet).
      if (attempt < attempts) {
        await sleep(NOT_FOUND_DELAY_MS);
        continue;
      }
      setHashInput(hash);
      const held = readPendingDeposit(projectId);
      if (held && isPastTimeBound(held, hash)) {
        await lookForHeld(held, true, true);
        // Settled by that look, or the page now shows Check again and Pay again; nothing is forgotten.
        const after = readPendingDeposit(projectId);
        if (after?.hash !== hash || after.unresolved) return;
      }
      const next = ours ? 'Press Check again in a moment.' : 'The hash is still in the field above: press Verify again in a moment.';
      throw new Error(`${messageForError('deposit_not_found')} ${next}`);
    }
  };

  const guarded = async (task: () => Promise<void>) => {
    setError(null);
    setNotice(null);
    setSignInEndedAt(null);
    try {
      await task();
    } catch (err) {
      if (isSignInEnded(err)) setSignInEndedAt(err instanceof SignInEndedError && err.approved ? 'approved' : 'before');
      // Declining in the wallet is the host's choice: say so calmly instead of showing a failure.
      if (err instanceof WalletProblemError && err.problem.kind === 'rejected') {
        setNotice({ text: 'You declined the payment in your wallet, so nothing was sent.' });
      } else {
        setError(errorText(err));
      }
    } finally {
      setStage('idle');
      setEnded(closedByServer.current !== null);
    }
  };

  /** The page begins something else for this project (a conversion from USDC): what was said about the last payment goes. */
  const hush = () => {
    setError(null);
    setNotice(null);
  };

  /** guarded, for the host's buttons: ignored while an earlier click is still running. */
  const hostAction = async (task: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await guarded(task);
    } finally {
      inFlight.current = false;
    }
  };

  /** Signed in again on this page: the next press goes on. What became of an approved payment is said once more, as the next panel says it. */
  const signedInAgain = () => {
    if (!signInEndedAt) return;
    setSignInEndedAt(null);
    if (signInEndedAt === 'approved') {
      if (connectedOwner()) takeDepositNote(projectId, connectedOwner()); // said here, so not by the next panel
      setError(SIGNED_IN_AGAIN);
      return;
    }
    setError(null);
    setNotice({ text: SIGNED_IN });
  };

  /** All of the gift's money was requested back: the front page's payment step asks for nothing. Throws that. */
  const stopIfTakenBack = (now: Funding, signed = false): void => {
    if (subject !== 'gift' || !allRequestedBack(now)) return;
    if (!signed) tell(now); // the page shows the refund in place of this step; after an approval the step stays, to say what became of it
    throw new Error(takenBack(signed));
  };
  /** More came in, or more was requested back, than the sender knew when they pressed (`known`): the page shows it first. Throws that. */
  const stopIfChanged = (now: Funding, known: Funding, signed = false): void => {
    if (now.fundedAtomic !== known.fundedAtomic || now.refundedAtomic !== known.refundedAtomic || dueOf(now) !== dueOf(known)) {
      tell(now);
      throw new Error(fundingChanged(subject, now, signed));
    }
    // A matching total alone does not mean this is still the payment the sender started.
    const before = known.deposit;
    const after = now.deposit;
    if (before?.destination !== after?.destination || before?.memo !== after?.memo ||
        before?.memoType !== after?.memoType || before?.networkPassphrase !== after?.networkPassphrase) {
      tell(now); // after a signature too: the page shows what the next press would pay
      const outcome = signed ? NOT_SENT : 'your wallet was not asked';
      throw new Error(`Payment instructions changed, so ${outcome}. Review the funding account, memo and network before you continue.`);
    }
  };

  /** What is due could not be read: nothing is asked. A refusal the server means for good is said as what it is. Always throws. */
  const dueNotRead = (error: unknown): never => {
    if (isSignInEnded(error)) throw new SignInEndedError(SIGN_IN_FIRST, false);
    if (isDefinite(error)) throw error;
    throw new Error(isRateLimited(error) ? limitedDue(error) : CANNOT_CHECK_DUE);
  };

  /**
   * What is due now, read from the server right before any wallet request (a page left open can be behind:
   * the gift may have been paid and sent from Studio or another tab). Nothing due: the wallet is not asked,
   * the page hears the funding and moves on, and null is returned. A failed read asks nothing either. Null as well
   * for a press whose panel or wallet is gone by then.
   */
  const dueNow = async (): Promise<Funding | null> => {
    let fresh: Funding;
    try {
      fresh = await within(fetchFunding(projectId));
    } catch (error) {
      return stillHere() ? dueNotRead(error) : null;
    }
    // The read can be slow. The panel may have been left since, or its wallet disconnected or changed: then the press
    // ends here, silently. (Going on would open a wallet connection for a page nobody sees.)
    if (!stillHere()) return null;
    settleListed(fresh);
    const due = BigInt(fresh.deposit?.amountDueAtomic ?? fresh.shortfallAtomic);
    if (due > 0n) {
      stopIfTakenBack(fresh);
      // The button names an amount: when the server now asks for another one, show that first and let the
      // sender press again, so the page and the wallet never name different amounts.
      const shown = funding ? BigInt(funding.deposit?.amountDueAtomic ?? funding.shortfallAtomic) : null;
      if (shown !== null && shown !== due) {
        tell(fresh);
        throw new Error(`The amount due is now ${formatXlm(due)}, not the amount this page showed, so your wallet was not asked. Check the amount and press again.`);
      }
      if (funding) stopIfChanged(fresh, funding);
      return fresh;
    }
    setNotice({ text: ALREADY_PAID[subject] });
    reservationSettled(); // nothing is due: nothing of this window's is reserved any more
    tell(fresh);
    return null;
  };

  /** What the server now reports as funded: the page hears it, and what this browser held as pending or missing is settled by it. */
  const heard = (reported: Funding) => {
    settleListed(reported);
    if (dueOf(reported) <= 0n) reservationSettled(); // nothing is due: the next reservation, if ever, gets a new key
    tell(reported);
  };

  /**
   * The server put its look off (429 look_throttled, review B6): the wait it names is spent here, on screen and
   * under 'checking', and true is returned: the caller then asks once more, and no further. False, with nothing
   * waited, when `error` is anything else or names a wait longer than LOOK_WAIT_MAX_MS.
   */
  const waitedForLook = async (error: unknown): Promise<boolean> => {
    const wait = lookRetryAfterMs(error);
    if (wait === null || wait > LOOK_WAIT_MAX_MS) return false;
    setStage('checking');
    setNotice({ text: lookingAgain(subject, wait) });
    await sleep(wait);
    setNotice(null);
    return true;
  };

  /**
   * The server's look for earlier payments was not completed, or it refused for good, whichever request asked for
   * it (prepare before paying, reconcile for Check again): nothing may be paid on it. Always throws the sentence.
   */
  const lookNotCompleted = (code: string | undefined, error: unknown): never => {
    if (code === 'history_unreachable') throw new Error(cannotReadHistory(subject));
    if (code === 'attempt_unverifiable') {
      setUnsettled(true);
      throw new Error(cannotBeMatched(subject, false, error));
    }
    if (code === 'history_incomplete') {
      setEarlierPaymentUnknown(true); // the server reads on when it is asked again
      throw new Error(stillReading(subject));
    }
    if (code !== 'horizon_unavailable' && isDefinite(error)) throw error;
    // Stellar could not be read, the server failed or limited requests, the connection dropped, or the answer could
    // not be read: the look was not completed, so nothing may be paid. Check again asks once more.
    setEarlierPaymentUnknown(true);
    throw new Error(CANNOT_CHECK_EARLIER);
  };

  /** A reservation long past its time limit that is still not settled (review B9): said plainly, and Check again stays. Always throws. */
  const stillNotSettled = (): never => {
    setEarlierPaymentUnknown(true);
    throw new Error(notSettled(subject));
  };

  /**
   * The server refused to prepare the payment, or could not be heard, before the wallet was asked: nothing is
   * asked. Says why: throws the sentence, or leaves a notice when the page can simply move on (an earlier payment
   * was found and nothing is due). `known` is the funding this press last read, `sent` the amount it asked for.
   */
  const notPrepared = (error: unknown, known: Funding, sent: bigint): void => {
    const refusal = prepareRefusal(error);
    if (refusal?.code === 'nothing_due' || refusal?.code === 'funding_changed') {
      // The server looked on Stellar while preparing: what it found is recorded, and the page shows it.
      const recorded = Math.max(refusal.recorded, newlyRecorded(refusal.funding, known));
      heard(refusal.funding);
      const due = dueOf(refusal.funding);
      if (refusal.code === 'funding_changed' && due === sent) {
        // The amount due is the one this page asked for: it is this window's own earlier reservation that differs.
        const earlier = lastPrepared.current;
        throw new Error(otherAmountReserved(subject, earlier && BigInt(earlier.amountAtomic) !== sent ? earlier.validUntil : null));
      }
      if (due > 0n) {
        if (recorded > 0) reservationSettled(); // a payment was recorded: no reservation of this window stands any more
        throw new Error(
          recorded > 0
            ? restDue(subject, due)
            : `The amount due is now ${formatXlm(due)}, not the amount this page showed, so your wallet was not asked. Check the amount and press again.`,
        );
      }
      setNotice({ text: recorded > 0 ? FOUND_EARLIER[subject] : ALREADY_PAID[subject] });
      return;
    }
    if (refusal?.code === 'not_eligible') {
      closedByServer.current = closedReason(refusal.reason);
      if (closedByServer.current) setEarlierPaymentUnknown(true); // Check again still finds a payment that was made
      throw new Error(notEligible(subject, refusal.reason, false));
    }
    if (refusal?.code === 'funding_in_progress') {
      // Another window's reservation (or this page's, before it was loaded again).
      if (!refusal.otherProjectId && refusal.attempt?.kind !== 'CONVERSION' && longPast(timeLimitOf(refusal.attempt?.validUntil), refusalServerTime(error))) return stillNotSettled();
      // For this project that payment may have arrived already: Check again asks the server to look for it now.
      if (!refusal.otherProjectId) setEarlierPaymentUnknown(true);
      throw new Error(inProgress(subject, refusal, false, pastByServer(refusal.attempt?.validUntil, refusalServerTime(error))));
    }
    if (refusal?.code === 'payment_expired') {
      // This window's own reservation: its limit as the refusal states it, else as this page was given it.
      if (longPast(expiredAttemptLimit(error) ?? lastPrepared.current?.validUntil ?? null, refusalServerTime(error))) return stillNotSettled();
      setUnsettled(true);
      throw new Error(expiredBeforeAsking(subject));
    }
    if (refusal?.code === 'insufficient_xlm') throw new Error(notEnoughXlm(refusal.neededAtomic));
    if (refusal?.code === 'account_not_found') throw new WalletProblemError(unfundedProblem(ownerWallet ?? '', network.label));
    if (refusal?.code === 'network_fee_high') throw new Error(NETWORK_FEE_HIGH);
    return lookNotCompleted(refusal?.code, error);
  };

  /** The server's funding lists the payment that was just signed: it is recorded. Throws that (payNow says it), and nothing is submitted. */
  const stopIfRecorded = (reported: Funding, hash: string): void => {
    const deposit = reported.deposits.find((d) => d.txHash === hash);
    if (!deposit) return;
    heard(reported);
    reservationSettled();
    throw new SignedPaymentRecorded(deposit);
  };

  /** The same after the wallet signed (the asking before the submit): the payment is not sent. Always throws the sentence. */
  const notConfirmedBecause = (error: unknown, known: Funding, hash: string): never => {
    const refusal = prepareRefusal(error);
    if (refusal?.code === 'nothing_due' || refusal?.code === 'funding_changed') {
      stopIfRecorded(refusal.funding, hash);
      const recorded = Math.max(refusal.recorded, newlyRecorded(refusal.funding, known));
      heard(refusal.funding);
      const due = dueOf(refusal.funding);
      if (due > 0n) throw new Error(`The amount due for this ${subject} is now ${formatXlm(due)}, so ${NOT_SENT}. Check the amount and press again.`);
      throw new Error(
        recorded > 0
          ? `A payment for this ${subject} was already on Stellar and is recorded now, so ${NOT_SENT}.`
          : coveredAfterSigning(subject),
      );
    }
    if (refusal?.code === 'funding_in_progress') throw new Error(inProgress(subject, refusal, true, pastByServer(refusal.attempt?.validUntil, refusalServerTime(error))));
    if (refusal?.code === 'payment_expired') throw new Error(expiredAfterSigning);
    if (refusal?.code === 'attempt_unverifiable') throw new Error(cannotBeMatched(subject, true, error));
    if (refusal?.code === 'not_eligible') {
      closedByServer.current = closedReason(refusal.reason);
      throw new Error(notEligible(subject, refusal.reason, true));
    }
    if (isSignInEnded(error)) return stoppedBySignIn();
    throw new Error(notConfirmed);
  };

  /** The sign-in ended after the approval. The page may be replaced by the connect panel before this can be read: the next panel says it once. */
  const stoppedBySignIn = (): never => {
    if (connectedOwner()) leaveDepositNote(projectId, connectedOwner(), 'sign_in_ended');
    throw new SignInEndedError(signInEnded, true);
  };

  /**
   * The network did not take the submit of this payment: it failed (tx_failed), or it may have arrived before
   * (tx_bad_seq, say). Neither is the ledger's record. It stays held, marked as such, and is looked for at once: by its
   * hash, then by the server's look, which settles it as recorded, as failed or as proven never to arrive. Until then
   * `said` is what the page says, and its own checks go on.
   */
  const notTaken = async (hash: string, said: string) => {
    const signed = readPendingDeposit(projectId);
    if (signed?.hash === hash) setPending({ ...signed, notTaken: true });
    setStage('verifying');
    const outcome = await recordOnce(projectId, hash);
    if (outcome.kind === 'recorded') return accept(hash, outcome.result);
    if (outcome.kind === 'refused') {
      settleAsOver(hash);
      throw outcome.error;
    }
    const held = readPendingDeposit(projectId);
    if (!sameWallet() || held?.hash !== hash) return;
    if ((await lookForHeld(held, outcome.kind === 'not_found')) === 'settled' || !sameWallet()) return;
    throw new Error(said);
  };

  /**
   * Has the server prepare and reserve one payment of the amount due now, then asks the wallet for exactly that
   * transaction; the caller has made sure no earlier payment is held. `replacing` is the unresolved payment that
   * Pay again wants replaced: it alone may still be held, and it is set aside only once the server has released a
   * new transaction, which it does only after settling the earlier attempt from the ledger.
   */
  const payNow = async (fresh: Funding, replacing?: string) => {
    const deposit = fresh.deposit;
    if (!deposit) throw new Error(messageForError('distribution_not_configured'));
    /** May this press go on? Nothing may be held, except the unresolved payment it was asked to replace. */
    const nothingElseHeld = (): boolean => {
      const now = readPendingDeposit(projectId);
      if (!replacing) {
        if (now) throw new Error(HELD_ELSEWHERE);
        return true;
      }
      if (!now) return false; // settled or forgotten from a newer panel since: nothing is replaced, nothing is asked
      if (now.hash !== replacing || !now.unresolved) throw new Error(HELD_ELSEWHERE);
      return true;
    };
    stopIfClosed();
    setStage('connecting');
    const began = Date.now();
    const source = await liveWalletAccount();
    assertOwnerWallet(source, ownerWallet);
    if ((await within(accountExists(source)).catch(() => null)) === false) throw new WalletProblemError(unfundedProblem(source, network.label));
    // Reading the wallet and the account can take a while (a wallet list left open, a slow network), and the
    // sender may have left this panel meanwhile, or paid from a newer one. Nothing opens a wallet for a panel
    // that is gone or for another wallet's tab; a payment held since then is checked first; and a wait long
    // enough for the amount to have changed reads what is due once more.
    if (!stillHere() || !nothingElseHeld()) return;
    if (Date.now() - began > DUE_READ_STALE_MS) {
      const latest = await within(fetchFunding(projectId)).catch(dueNotRead);
      if (!stillHere()) return;
      const firstRecorded = settleListed(latest) && replacing !== undefined;
      stopIfTakenBack(latest);
      if (dueOf(latest) !== BigInt(deposit.amountDueAtomic)) {
        tell(latest);
        if (dueOf(latest) > 0n) {
          throw new Error(`The amount due is now ${formatXlm(dueOf(latest))}, not the amount this page showed, so your wallet was not asked. Check the amount and press again.`);
        }
        setNotice({ text: ALREADY_PAID[subject] });
        return;
      }
      if (firstRecorded) {
        tell(latest);
        setNotice({ text: FIRST_RECORDED });
        return;
      }
      stopIfChanged(latest, fresh);
      if (!nothingElseHeld()) return;
    }
    // Where the lock is only a lease (no Web Locks API), a tab that was suspended can wake up to find that another
    // tab took the lease over, and perhaps paid. Such a press neither asks the wallet nor submits (review R4F B1).
    const lostLock = () => paymentLockLost(projectId, ownerWallet ?? '');
    if (lostLock()) throw new Error(PAYMENT_OPEN_ELSEWHERE);

    // The server prepares and reserves the payment, for every window and device at once: it settles an earlier
    // attempt from the ledger, reads the wallet's payments up to now and records what it finds, and releases one
    // transaction only when nothing is unresolved. A refusal, or no readable answer, asks no wallet.
    stopIfClosed(); // nothing is reserved for a payment that would not be asked for
    const due = BigInt(deposit.amountDueAtomic);
    const key = windowKey(source);
    setStage('checking');
    setEarlierPaymentUnknown(false);
    setUnsettled(false);
    approvedUnsent.current = false;
    let prepared: PreparedDeposit;
    // When the request left, on a clock that only moves forward: the answer's "server time" is at least this old
    // by the time the wallet is asked (review S4).
    let askedAt = steadyNow();
    try {
      prepared = released(await within(prepareDeposit(projectId, due, key)));
    } catch (putOff) {
      // The server looked a moment ago: its pace is waited out once, holding the lock, and it is asked once more.
      if (!(await waitedForLook(putOff))) return notPrepared(putOff, fresh, due);
      // Seconds have passed: the same questions as before any asking, so nothing is reserved for a panel that is
      // gone, for another wallet's tab, or beside a payment signed elsewhere meanwhile.
      if (!stillHere() || !nothingElseHeld()) return;
      if (lostLock()) throw new Error(PAYMENT_OPEN_ELSEWHERE);
      try {
        askedAt = steadyNow();
        prepared = released(await within(prepareDeposit(projectId, due, key)));
      } catch (error) {
        return notPrepared(error, fresh, due); // put off again, or anything else: nothing is asked
      }
    }
    // Preparing can take a while too: the same questions again before anything is set aside or asked.
    if (!stillHere() || !nothingElseHeld()) return;
    if (lostLock()) throw new Error(PAYMENT_OPEN_ELSEWHERE);
    // Another transaction than the one that stood here: the server has settled that one from the ledger.
    if (standing?.hash !== prepared.attempt.txHash) setStanding(null);
    // The server read the funding once more for this answer: the same rule. Its reservation is this window's, for the next press.
    stopIfTakenBack(prepared.funding);
    stopIfChanged(prepared.funding, fresh);
    // The server answered with the first payment's own transaction: it still stands behind it, so it is not over.
    if (replacing && prepared.attempt.txHash === replacing) throw new Error(firstStillValid(timeLimitOf(prepared.attempt.validUntil)));
    // Too little of its time limit is left: the wallet is not asked. Measured from the server's own time in this
    // answer plus what has passed here since the request left (the answer's way back counts, and so does anything
    // this page did since), and measured again at the moment the wallet is about to be asked.
    const limit = timeLimitOf(prepared.attempt.validUntil);
    const serverNow = preparedServerTime(prepared);
    const tooClose = () => limit !== null && serverNow !== null && limit - (serverNow + (steadyNow() - askedAt)) < TOO_CLOSE_MS;
    if (tooClose() && limit !== null) throw new Error(tooCloseToLimit(subject, limit));
    // Preparing took a while, and the wallet app may have moved to another account without a word to this page. Where it
    // can be read without a window it is read once more, right before the prompt; no connection is opened for it.
    const wallet = useWalletStore.getState();
    if (wallet.connected) assertOwnerWallet(await wallet.liveAddress(), ownerWallet);
    if (!stillHere() || !nothingElseHeld()) return;
    stopIfClosed();
    if (replacing) {
      // A new transaction: the server has settled the earlier attempt. The first payment is not forgotten: kept as
      // replaced, so a scan or its hash can still record it if it left the wallet after all.
      const first = readPendingDeposit(projectId);
      addSupersededDeposit(projectId, { hash: replacing, replacedAt: Date.now(), ...(first?.amountAtomic ? { amountAtomic: first.amountAtomic } : {}) });
      setPending(null);
    }

    let lostBeforeAsking = false;
    let tooCloseAtWallet = false;
    // The payment this press remembered at signing (none was held before): cleared again only if it is never sent.
    let rememberedHere: string | null = null;
    let signatureGiven = false;
    let hash: string;
    try {
      ({ hash } = await sendPreparedXlm(
        prepared,
        {
          sourcePublicKey: source,
          destination: deposit.destination,
          amount: stroopsToXlm(deposit.amountDueAtomic),
          memo: deposit.memo,
          // The network the funding answer named: a transaction for any other one is not shown to the wallet.
          networkPassphrase: deposit.networkPassphrase,
        },
        {
          onStage: setStage,
          onAnswered: () => {
            signatureGiven = true; // whatever the answer turns out to be
          },
          // Remembered before it is submitted: from here on nothing may ask the wallet to pay again.
          // Another tab may have signed its own payment while this wallet was open: then this one is
          // never submitted (throwing here stops the payment before it reaches the network).
          onSigned: (signed) => {
            const held = readPendingDeposit(projectId);
            if (held && held.hash !== signed.hash) throw new Error(anotherPayment(noun));
            if (lostLock()) throw new Error(PAYMENT_NOT_SENT_ELSEWHERE); // lost while the wallet was open: not submitted
            if (!held) rememberedHere = signed.hash;
            setPending({ ...signed, amountAtomic: deposit.amountDueAtomic, memo: deposit.memo });
          },
          // Asked again right before the wallet is: the sender may have left this panel or changed wallets since
          // the payment was prepared, or this tab may have lost its lease. Then no wallet opens.
          mayAsk: () => {
            if (!stillHere() || closedNow.current) return false;
            lostBeforeAsking = lostLock();
            if (lostBeforeAsking) return false;
            tooCloseAtWallet = tooClose();
            return !tooCloseAtWallet;
          },
          // The wallet has signed. Before anything is submitted the server is asked once more, with the same key
          // and the same amount: only if it answers with this very transaction does the payment go out. A refusal,
          // another transaction or an answer that cannot be read drops the signature.
          askServerAgain: async (signed) => {
            setStage('confirming');
            if (!sameWallet()) throw new Error(walletChanged); // nothing is asked with another wallet's session
            if (!mounted.current) throw new Error(LEFT_BEFORE_SENDING); // nobody would see what became of it
            const signedInAs = sessionGeneration();
            const confirmedFrom = steadyNow();
            let now: PreparedDeposit;
            try {
              now = await within(prepareDeposit(projectId, due, key));
            } catch (error) {
              return notConfirmedBecause(error, fresh, signed.hash);
            }
            stopIfRecorded(now.funding, signed.hash);
            if (now.attempt.txHash !== signed.hash) throw new Error(anotherPrepared(subject));
            // The server hands out its stored bytes, so a confirmation is the same transaction letter for letter, for the
            // same network and to be submitted at the same address.
            if (now.xdr !== prepared.xdr || now.networkPassphrase !== prepared.networkPassphrase || now.horizonUrl !== prepared.horizonUrl) {
              throw new Error(notTheSamePayment);
            }
            stopIfTakenBack(now.funding, true);
            stopIfChanged(now.funding, fresh, true);
            // Past its time limit by the time the answer is here, measured as the time before the wallet is (tooClose): the
            // server's own time plus what has passed since the request left. The network would refuse it.
            const confirmedAt = preparedServerTime(now);
            const serverHere = confirmedAt !== null ? confirmedAt + (steadyNow() - confirmedFrom) : serverNow !== null ? serverNow + (steadyNow() - askedAt) : null;
            if (limit !== null && serverHere !== null && serverHere >= limit) throw new Error(expiredAfterSigning);
            if (lostLock()) throw new Error(PAYMENT_NOT_SENT_ELSEWHERE);
            // Another wallet took over while the server was being asked: its answer was for a page that is no longer
            // this wallet's, so the payment is not sent on it either (review B7). Nor for a sign-in that ended or was
            // replaced meanwhile, nor for a panel that was left.
            if (!sameWallet()) throw new Error(walletChanged);
            if (sessionGeneration() !== signedInAs) return stoppedBySignIn();
            if (!mounted.current) throw new Error(LEFT_BEFORE_SENDING);
            // What the page heard while the server was asked: nothing is sent to a project that takes, or needs, no more.
            if (closedNow.current) throw new Error(closedAfterSigning);
            if (coveredNow.current) throw new Error(coveredAfterSigning(subject));
          },
        },
      ));
      acceptedByNetwork.current = hash;
    } catch (err) {
      if (err instanceof PaymentAbandonedError) {
        if (lostBeforeAsking) throw new Error(PAYMENT_OPEN_ELSEWHERE);
        if (tooCloseAtWallet && limit !== null) throw new Error(tooCloseToLimit(subject, limit));
        if (stillHere()) stopIfClosed();
        return; // the panel is gone: nothing was asked, nothing to say
      }
      if (err instanceof PaymentWithheldError) {
        // Whatever stopped it, a panel that is gone cannot say so: the next one does (it hears of the record going, below).
        const untold = !mounted.current && !(err.reason instanceof SignInEndedError) && !(err.reason instanceof SignedPaymentRecorded);
        if (untold && connectedOwner()) leaveDepositNote(projectId, connectedOwner(), 'panel_left');
        // Signed, but never submitted: a payment that was not sent is not held as on its way.
        if (rememberedHere === err.hash) settlePending(err.hash);
        if (err.reason instanceof SignedPaymentRecorded) {
          setNotice({ text: SIGNED_AND_RECORDED, deposit: err.reason.deposit });
          return;
        }
        offerCheckAgain(prepared);
        throw err.reason instanceof Error ? err.reason : err;
      }
      // No answer to the request to sign: a signature may exist all the same. The payment is known from its reservation, so
      // it is held like any other whose outcome is unknown, and clears like one. An answer that comes later is not taken
      // (the wallet layer has stopped listening), and by then the payment is past its time limit anyway.
      if (err instanceof WalletProblemError && err.problem.kind === 'no_answer') {
        if (!readPendingDeposit(projectId)) setPending({ hash: prepared.attempt.txHash, validUntil: limit, amountAtomic: deposit.amountDueAtomic, memo: deposit.memo });
        throw new Error(WALLET_SILENT);
      }
      // A timed-out submit may still land: look the hash up instead of paying twice.
      if (!(err instanceof PaymentSubmitError)) {
        // Signed and discarded here as well. A payment held from another tab has a Check again of its own.
        if (signatureGiven && !readPendingDeposit(projectId)) offerCheckAgain(prepared);
        throw err;
      }
      hash = err.hash;
      if (!readPendingDeposit(projectId)) setPending({ hash, validUntil: err.validUntil, amountAtomic: deposit.amountDueAtomic, memo: deposit.memo });
      if (err.outcome === 'rejected') return notTaken(hash, `${err.message} ${UNTIL_SETTLED}`);
      if (err.notTaken) return notTaken(hash, NOT_TAKEN);
    }
    // Normally already remembered at signing; never verify a payment that nothing remembers.
    if (!readPendingDeposit(projectId)) setPending({ hash, validUntil: null, amountAtomic: deposit.amountDueAtomic, memo: deposit.memo });
    await verify(hash, AFTER_PAY_ATTEMPTS);
  };

  /**
   * A press that may ask the wallet. One at a time per project and paying wallet in every tab of this browser
   * (paymentLock), from before what is due is read until the payment is recorded or durably remembered: a
   * second press is refused at once, and its next try reads what is due afresh inside the lock.
   */
  const paying = (task: () => Promise<void>) =>
    hostAction(async () => {
      const wallet = ownerWallet ?? '';
      // A press starts over: a note left for "the next panel" is used up by it (the sentence was on this panel).
      if (connectedOwner()) takeDepositNote(projectId, connectedOwner());
      const outcome = await withPaymentLock(projectId, wallet, async () => {
        // The browser grants its lock a moment after the press: the panel may be gone, or another wallet may have
        // taken over the tab. Then nothing is read with that wallet's session (review R4F B2).
        if (!stillHere()) return;
        await task();
      });
      if (outcome === PAYMENT_BUSY) throw new Error(paymentBusyText(projectId, wallet));
    });

  const payWithWallet = () =>
    paying(async () => {
      const held = readPendingDeposit(projectId);
      if (held?.unresolved) throw new Error('An earlier payment was not found on Stellar. Check again, or choose Pay again if your wallet shows it never left.');
      if (held) throw new Error(HELD_ELSEWHERE);
      const fresh = await dueNow();
      if (fresh) await payNow(fresh);
    });

  /**
   * Check again, after the server could not finish its look before paying (it did not answer, or is still reading
   * the wallet's history): the server is asked to look once more (POST /deposits/reconcile, with this window's
   * key), and never the wallet. It only looks: nothing is built, reserved or released by it. It says what the
   * look found, in the words this button has always used. Then, in this order, what still stands in the way: a
   * reservation another window holds (a payment in progress); this window's own reservation past its time limit
   * and not yet proven expired (Check again stays on offer); a payment of this wallet for another project (the pay
   * button's own sentence, and Check again stays); this window's own reservation still within its limit, which can
   * arrive any moment (ownStillOpen). Only with none of them does it say that it can be paid.
   * What it named is kept (standing) until a later look names nothing: an answer that says nothing about it ends nothing.
   *
   * `namedThere`: the caller's own card says what stands in the way (useUsdcConversion). It is told what the look found;
   * where it answers true nothing is said about that here, and nothing further is looked for before that is over.
   */
  const lookEarlier = (namedThere?: (looked: ReconcileResult) => boolean) =>
    paying(async () => {
      if (readPendingDeposit(projectId)) throw new Error(HELD_ELSEWHERE);
      if (!funding) return;
      setEarlierPaymentUnknown(false);
      setUnsettled(false);
      const key = windowKey();
      setStage('checking');
      let looked: ReconcileResult;
      try {
        looked = await within(reconcileDeposits(projectId, key));
      } catch (putOff) {
        // The server looked a moment ago: its pace is waited out once, and it is asked once more.
        if (!(await waitedForLook(putOff))) return lookNotCompleted(reconcileRefusal(putOff)?.code, putOff);
        if (!stillHere()) return;
        if (readPendingDeposit(projectId)) throw new Error(HELD_ELSEWHERE);
        try {
          looked = await within(reconcileDeposits(projectId, key));
        } catch (error) {
          return lookNotCompleted(reconcileRefusal(error)?.code, error);
        }
      }
      // What the look recorded, by the server's count or as a deposit this page did not list before.
      const recorded = Math.max(looked.recorded, newlyRecorded(looked.funding, funding));
      heard(looked.funding);
      // No reservation of this window stands any more (none at all, or another window's): its key has done its work.
      // A conversion in the way is never said to be this window's (the server answers mine: false for one), and it was
      // prepared with this same key: the key is kept for it, so its own page can still ask about it.
      if (!looked.attempt || (!looked.attempt.mine && looked.attempt.kind !== 'CONVERSION')) reservationSettled();
      named(looked.attempt); // or nothing: that alone ends what an earlier look named
      if (recorded > 0) {
        setNotice({ text: foundText({ recorded }, noun) });
        return;
      }
      if (dueOf(looked.funding) <= 0n) {
        setNotice({ text: (approvedUnsent.current ? NOTHING_ELSE : ALREADY_PAID)[subject] });
        return;
      }
      const { attempt, otherProjectId } = looked;
      if (namedThere?.(looked)) return;
      // A conversion from USDC stands in the way, whoever prepared it: said as a conversion, and Check again stays.
      if (attempt?.kind === 'CONVERSION') {
        setEarlierPaymentUnknown(true);
        throw new Error(inProgress(subject, { code: 'funding_in_progress', attempt, otherProjectId: null }, false, attempt.pastLimit || pastByServer(attempt.validUntil, looked.serverTime)));
      }
      // This window's or another's, long past its limit and still not settled: said plainly, and Check again stays.
      if (attempt && longPast(timeLimitOf(attempt.validUntil), looked.serverTime)) return stillNotSettled();
      // This window's own reservation past its time limit: the server proves it over within seconds.
      if (attempt?.mine && attempt.pastLimit) {
        setEarlierPaymentUnknown(true);
        throw new Error(EARLIER_PAST_LIMIT);
      }
      if (attempt && !attempt.mine) {
        setEarlierPaymentUnknown(true); // it may arrive any moment: Check again, which the sentence names, stays
        throw new Error(inProgress(subject, { code: 'funding_in_progress', attempt, otherProjectId: null }, false, attempt.pastLimit || pastByServer(attempt.validUntil, looked.serverTime)));
      }
      if (attempt?.pastLimit) {
        setEarlierPaymentUnknown(true); // the server proves it from the ledger within a few seconds: asking again helps
        throw new Error(EARLIER_PAST_LIMIT);
      }
      if (otherProjectId) {
        setEarlierPaymentUnknown(true); // it ends when that payment is finished or expires
        throw new Error(inProgress(subject, { code: 'funding_in_progress', attempt: null, otherProjectId }, false));
      }
      const nothingOffered = closedByServer.current !== null || closedNow.current;
      // This window's own reservation, still within its time limit: it can arrive any moment (review 14).
      if (attempt) {
        const limit = timeLimitOf(attempt.validUntil) as number; // an answer without one is not read at all (readReconciled)
        const tooClose = looked.serverTime !== null && limit - looked.serverTime < TOO_CLOSE_MS;
        throw new Error(ownStillOpen(subject, limit, attempt.amountAtomic, dueOf(looked.funding), !nothingOffered, tooClose));
      }
      // The look read this wallet's own history. A payment with the memo from another wallet is seen by the scan only, the
      // one Look for a missing payment asks for, at its own pace: null when it could not be asked now.
      const wait = nextScanAt.current - steadyNow();
      if (wait > 0 && wait <= SCAN_WAIT_MS) await sleep(wait); // this look and that scan were asked one after the other last time too
      if (!stillHere()) return;
      const scan = steadyNow() >= nextScanAt.current ? await scanNow(tooSoon).catch(() => null) : null;
      if (!stillHere()) return;
      if (scan && (scan.recorded || scan.refused)) {
        heard(scan.funding);
        const text = [foundText(scan, noun), scanNotes(scan, noun)].filter(Boolean).join(' ');
        if (scan.refused) throw new Error(text);
        setNotice({ text });
        return;
      }
      // Nothing can be paid now, and a payment that arrives late is still found by it: it stays.
      if (nothingOffered || !scan) setEarlierPaymentUnknown(true);
      const closed = nothingOffered ? nothingEarlierAndClosed(subject, closedByServer.current) : null;
      if (!scan) setNotice({ text: closed ? `${closed} ${NOT_LOOKED_AND_CLOSED}` : nothingEarlierButNotLooked(subject) });
      else setNotice({ text: [closed ?? NOTHING_EARLIER[subject], scan.complete === false ? ONLY_RECENT_ELSEWHERE : ''].filter(Boolean).join(' ') });
    });
  const checkEarlierPayment = () => lookEarlier();

  /**
   * Pay again: only for an unresolved payment, and only on the sender's own click. The first payment is looked for
   * once more by its hash: found, or with nothing due any more, the wallet is not asked. Whether it is over is
   * then the server's to say, from the ledger and never from this device's clock (payNow): only when the server
   * releases a new transaction is the first payment set aside and the wallet asked.
   */
  const payAgain = () =>
    paying(async () => {
      const held = readPendingDeposit(projectId);
      if (!held?.unresolved) throw new Error(HELD_ELSEWHERE);
      const fresh = await dueNow();
      if (!fresh) return; // already paid another way: nothing is set aside, nothing is asked
      // That read can be slow. Another wallet may have taken over the tab since (or the panel is gone): then the
      // first payment is not looked up with that wallet's session, nothing is set aside and nothing is asked (review R4F B2).
      if (!stillHere()) return;
      if (fresh.deposits.some((d) => d.txHash === held.hash)) {
        tell(fresh); // that answer lists the first payment: it is settled, and what is still due is an ordinary payment
        setNotice({ text: FIRST_RECORDED });
        return;
      }
      setStage('verifying');
      const first = await recordOnce(projectId, held.hash);
      if (first.kind === 'recorded') return accept(held.hash, first.result);
      if (first.kind === 'refused') {
        settleAsOver(held.hash); // it can never count for this project: the next press is an ordinary payment
        throw first.error;
      }
      if (first.kind === 'unavailable') throw new Error(CANNOT_CHECK_FIRST);
      if (!stillHere()) return;
      await payNow(fresh, held.hash);
    });

  const verifyManualHash = () =>
    hostAction(async () => {
      const hash = hashInput.trim().toLowerCase();
      if (!TX_HASH.test(hash)) throw new Error(messageForError('invalid_tx_hash'));
      await verify(hash, MANUAL_ATTEMPTS);
    });

  /** One scan, respecting the server's throttle; throws `say`'s plain message when it is too soon. */
  const scanNow = async (say: (ms: number) => string): Promise<ScanResult> => {
    try {
      const scan = await within(scanDeposits(projectId));
      nextScanAt.current = steadyNow() + SCAN_INTERVAL_MS;
      return scan;
    } catch (error) {
      const wait = scanRetryAfterMs(error);
      if (wait === null) throw error;
      nextScanAt.current = steadyNow() + wait;
      throw new Error(say(wait));
    }
  };

  /**
   * Look for a missing payment: the server's scan of this project's memo, in any state (also once the project
   * takes no more funding). Records what it finds; never asks the wallet; waits out the server's pace.
   */
  const lookForPayment = () =>
    hostAction(async () => {
      const wait = nextScanAt.current - steadyNow();
      if (wait > 0) throw new Error(tooSoon(wait));
      setStage('verifying');
      const scan = await scanNow(tooSoon);
      heard(scan.funding); // the payment held here is recorded, or nothing more is due: this window's reservation is settled
      const text = [foundText(scan, noun), scanNotes(scan, noun)].filter(Boolean).join(' ');
      if (scan.refused) throw new Error(text);
      setNotice({ text });
    });

  /** Check this payment: records a replaced payment by its stored hash (the server accepts it in every project state). */
  const checkReplaced = (hash: string) =>
    hostAction(async () => {
      setStage('verifying');
      const outcome = await recordOnce(projectId, hash);
      if (outcome.kind === 'recorded') return accept(hash, outcome.result);
      if (outcome.kind === 'refused') {
        removeSupersededDeposits(projectId, [hash]); // it can never count for this project: no longer missing
        throw outcome.error;
      }
      if (outcome.kind === 'not_found') throw new Error(REPLACED_NOT_FOUND);
      throw outcome.error;
    });

  /** The host dismisses a replaced payment their wallet shows never left. Moves no money. */
  const dismissSuperseded = (hash: string) => removeSupersededDeposits(projectId, [hash]);

  /** The host forgets an unresolved payment their wallet shows never left (closed panel). Moves no money. */
  const forgetUnresolved = () => {
    const held = readPendingDeposit(projectId);
    if (held?.unresolved) settleAsOver(held.hash);
    setError(null);
  };

  /**
   * What the server knows about a payment held here that is not recorded (review B5). A page loaded again between the
   * approval and the sending leaves such a record though nothing was sent, and this device's clock must never decide
   * that. So the server is asked to look (POST /deposits/reconcile; nothing is prepared by it):
   * settled: it lists the payment as recorded; or it reports it neither recorded nor reserved for this project, past
   *   its time limit by the server's time or not taken by the network, and the record is dropped (one that failed on
   *   the ledger is thrown as that).
   * standing: the look was completed, and the payment may still arrive.
   * unknown: the look failed or could not finish, so nothing is known.
   * `notFound`: the ledger did not list its hash just now; only then is it marked as past its limit and not found.
   * `quiet`: asked for by no press, so the server's pace is not waited out on screen.
   */
  const lookForHeld = async (held: PendingDeposit, notFound: boolean, quiet = false): Promise<'settled' | 'standing' | 'unknown'> => {
    if (!sameWallet()) return 'unknown';
    let looked: ReconcileResult;
    try {
      const key = windowKey();
      looked = await within(reconcileDeposits(projectId, key)).catch(async (putOff) => {
        // The server looked a moment ago (this very press may have asked for its scan): its pace is waited out once.
        if (quiet || !(await waitedForLook(putOff)) || !sameWallet()) throw putOff;
        return within(reconcileDeposits(projectId, key));
      });
    } catch {
      // Nothing is known, so nothing is dropped. This device's clock only puts Pay again on the page, which asks the server.
      if (notFound && isPastTimeBound(readPendingDeposit(projectId), held.hash)) markUnresolved(held.hash);
      return 'unknown';
    }
    if (looked.funding.deposits.some((deposit) => deposit.txHash === held.hash)) {
      heard(looked.funding); // recorded after all: the record is settled by it
      setNotice({ text: foundText({ recorded: Math.max(looked.recorded, 1) }, noun) });
      return 'settled';
    }
    if (!sameWallet()) return 'unknown';
    // Settled, forgotten or replaced meanwhile (a press may run beside an automatic check): this answer is about nothing held.
    const stillHeld = () => readPendingDeposit(projectId)?.hash === held.hash;
    if (!stillHeld()) return 'settled';
    // Is the project's unresolved reservation this very payment? By its hash when the server names it, else by its
    // time limit (a reservation prepared later has a later one). While it is, the server may still stand behind it.
    const { attempt, serverTime } = looked;
    const stillReserved = attempt !== null && (attempt.txHash !== null ? attempt.txHash === held.hash : timeLimitOf(attempt.validUntil) === held.validUntil);
    // Past its limit by the server's time; by this device's clock only for a server that states none.
    const past = held.validUntil !== null && (serverTime ?? Date.now()) > held.validUntil + TIME_BOUND_MARGIN_MS;
    // Before its limit only a payment whose submit the network did not take is over with its reservation (notTaken).
    if (stillReserved || !(past || held.notTaken)) {
      if (notFound && (past || serverTime !== null)) markUnresolved(held.hash, past);
      return 'standing';
    }
    // A reservation is also over when its payment failed on the ledger, where the network fee was charged; the look does
    // not say which, its hash does. "Never made" is said only when the ledger still does not list it.
    const last = await recordOnce(projectId, held.hash);
    if (last.kind === 'recorded') {
      accept(held.hash, last.result);
      return 'settled';
    }
    if (last.kind === 'unavailable') return 'unknown';
    if (!stillHeld()) return 'settled';
    settlePending(held.hash);
    if (attempt === null) reservationSettled(); // nothing is reserved for this project any more
    named(attempt); // or it is another payment that can still arrive
    heard(looked.funding);
    if (last.kind === 'refused') throw last.error;
    setError(null); // it is not "still not found" any more
    // Before the limit the server can only have found another transaction in its place; after it, either proof is possible.
    const limitPassed = held.validUntil !== null && (serverTime ?? Date.now()) > held.validUntil;
    // What took its place can be a payment made by hand for this very project: the look has recorded it.
    setNotice({ text: [limitPassed ? NEVER_MADE : NEVER_TAKEN, looked.recorded ? foundText(looked, noun) : ''].filter(Boolean).join(' ') });
    return 'settled';
  };

  /** The scan's own funding lists the payment held here: that settles it, whatever the record call says. True when it did. */
  const settledByScan = (scan: ScanResult): boolean => {
    if (!settleListed(scan.funding)) {
      if (scan.recorded) heard(scan.funding); // another payment than the held one: recorded all the same
      return false;
    }
    heard(scan.funding);
    setError(null);
    setNotice({ text: scan.recorded ? foundText(scan, noun) : alreadyRecorded(noun) });
    return true;
  };

  /**
   * Check again for the payment held here: its record call, the server's scan for payments with this event's memo and
   * the record call once more, and then always the server's look (lookForHeld), whatever this device's clock shows and
   * whatever became of the scan. Never asks the wallet.
   */
  const checkHeld = async (held: PendingDeposit) => {
    /** True when the answer about its hash was the last word: recorded, or refused for good (thrown). */
    const ended = (outcome: RecordOutcome): boolean => {
      if (outcome.kind === 'recorded') accept(held.hash, outcome.result);
      if (outcome.kind === 'refused') {
        settleAsOver(held.hash);
        throw outcome.error;
      }
      return outcome.kind === 'recorded';
    };
    let outcome = await recordOnce(projectId, held.hash);
    if (ended(outcome)) return;
    // Another wallet took over while the answer was on its way: nothing more is asked with its session, and
    // the payment stays remembered for its owner.
    if (!sameWallet()) return;
    let notes = '';
    let notScanned: unknown = null;
    try {
      const scan = await scanNow(() => KEEPS_CHECKING); // while a payment is held, the page does
      if (settledByScan(scan)) return;
      notes = [scan.recorded ? foundText(scan, noun) : '', scanNotes(scan, noun)].filter(Boolean).join(' ');
    } catch (error) {
      notScanned = error; // asked too soon, or it failed: the look below may still know
    }
    if (!sameWallet()) return;
    if (!notScanned) {
      outcome = await recordOnce(projectId, held.hash);
      if (ended(outcome)) return;
    }
    const found = await lookForHeld(held, outcome.kind === 'not_found');
    if (found === 'settled' || !sameWallet()) return;
    if (found === 'unknown' && notScanned) throw notScanned;
    if (!readPendingDeposit(projectId)?.unresolved) throw new Error([notRecordedYet(held.hash), notes].filter(Boolean).join(' '));
    if (outcome.kind === 'unavailable') throw outcome.error;
    throw new Error([STILL_NOT_FOUND, notes].filter(Boolean).join(' '));
  };

  /** Check again: for the payment held here (checkHeld), or, when none is held any more, one scan for what no browser holds a record of. */
  const checkAgain = () =>
    hostAction(async () => {
      setStage('verifying');
      const current = readPendingDeposit(projectId);
      if (current) {
        checkedByHand.current = true;
        setHandChecks((n) => n + 1);
        return checkHeld(current);
      }
      const scan = await scanNow(tooSoon); // nothing is held, so nothing is checked by itself
      const notes = scanNotes(scan, noun);
      tell(scan.funding);
      const found = foundText(scan, noun);
      if (scan.refused) throw new Error([found, notes].join(' '));
      setNotice({ text: [found, notes].filter(Boolean).join(' ') });
    });

  // While a payment is pending, keep retrying its record call by itself, never asking the wallet:
  // 3 s, 6 s, 12 s, 24 s, then every 30 s, and once more just after its time bound. Past that, the server's look is
  // asked as well, and it goes on until the payment is settled one way or the other, ever more rarely once it has been
  // unsettled for long (OFTEN_AFTER_LIMIT_MS): only the server can say that it is over (this device's clock can be
  // wrong, and Horizon can be late).
  const auto = useRef({ settle: (_hash: string, _outcome: RecordOutcome): boolean => false, listed: (_scan: ScanResult): boolean => false, look: async (_held: PendingDeposit, _notFound: boolean): Promise<boolean> => false });
  useEffect(() => {
    auto.current = {
      settle: (hash, outcome) => {
        if (outcome.kind === 'recorded') {
          accept(hash, outcome.result);
          return true;
        }
        if (outcome.kind === 'refused') {
          settleAsOver(hash);
          setError(errorText(outcome.error));
          return true;
        }
        return false;
      },
      listed: settledByScan,
      look: async (held, notFound) => {
        try {
          return (await lookForHeld(held, notFound, true)) === 'settled';
        } catch (error) {
          setError(errorText(error)); // it failed on the ledger: settled as that
          return true;
        }
      },
    };
  });
  const pendingHash = pending?.hash ?? null;
  useEffect(() => {
    if (!pendingHash) return;
    const run = { cancelled: false };
    void (async () => {
      // A press of Check again has just looked: the next check by itself comes 30 seconds later, and the pace starts afresh.
      let delay = checkedByHand.current ? RETRY_MAX_MS : RETRY_BASE_MS;
      checkedByHand.current = false;
      // How long it is still checked often. Counted in the time waited here, not on the device clock, which only says how
      // far the limit lies ahead when this starts.
      const ahead = (readPendingDeposit(projectId)?.validUntil ?? 0) - Date.now();
      let often = Math.min(LIMIT_AHEAD_MAX_MS, Math.max(0, ahead)) + OFTEN_AFTER_LIMIT_MS;
      while (!run.cancelled) {
        const current = readPendingDeposit(projectId);
        const untilDead = current?.validUntil != null ? current.validUntil + TIME_BOUND_MARGIN_MS + 1 - Date.now() : Infinity;
        const wait = Math.max(0, Math.min(delay, untilDead > 0 ? untilDead : delay));
        await sleep(wait);
        often -= wait;
        delay = Math.min(often > 0 ? RETRY_MAX_MS : RARE_MAX_MS, delay * 2);
        if (run.cancelled || readPendingDeposit(projectId)?.hash !== pendingHash) return;
        // The host's own check is running right now. The other way round nothing waits: a check by itself never makes a
        // press be ignored, however long its answers take (each is bounded, and both asking changes nothing).
        if (inFlight.current) continue;
        const outcome = await recordOnce(projectId, pendingHash);
        if (auto.current.settle(pendingHash, outcome)) return;
        if (run.cancelled) return; // the panel is gone (another page, another wallet): the next one carries on
        // Not recorded by its hash: ask the server to scan the memo's payments too, at its own pace.
        if (steadyNow() >= nextScanAt.current) {
          const scan = await within(scanDeposits(projectId)).then(
            (result) => {
              nextScanAt.current = steadyNow() + SCAN_INTERVAL_MS;
              return result;
            },
            (error) => {
              nextScanAt.current = steadyNow() + (scanRetryAfterMs(error) ?? SCAN_INTERVAL_MS);
              return null;
            },
          );
          if (run.cancelled) return;
          if (scan && auto.current.listed(scan)) return;
          if (scan?.refused) setError(refusedPayment(noun));
          if (scan?.recorded && auto.current.settle(pendingHash, await recordOnce(projectId, pendingHash))) return;
        }
        const held = readPendingDeposit(projectId);
        if (run.cancelled || held?.hash !== pendingHash) return;
        if (!held.unresolved && !held.notTaken && !isPastTimeBound(held, pendingHash)) continue;
        // The look has one pace for every tab, and a payment being prepared in any of them needs it: this check waits its turn.
        if (await paymentInProgress(projectId)) continue;
        if (await auto.current.look(held, outcome.kind === 'not_found')) return;
      }
    })();
    return () => {
      run.cancelled = true;
    };
  }, [pendingHash, projectId, handChecks, noun]);

  const notice: DepositNotice | null =
    said && 'verified' in said ? { text: verifiedText(said.verified.amountAtomic, ledger), deposit: said.verified, ledger } : said;
  // Closed for funding: what was said last stays, its invitation to pay does not.
  const noticeText = notice && withoutInvitation(notice.text);
  // Dropped, not hidden: if more is due later, the old sentence is not about that.
  if (error && funding !== null && dueOf(funding) <= 0n && REFUSED_FOR_ANOTHER.test(error)) setError(null);
  return {
    stage,
    error: error && closed ? withoutInvitation(error) : error,
    notice: closed && notice ? (noticeText === null ? null : { ...notice, text: noticeText }) : notice,
    hashInput,
    setHashInput,
    pending,
    /** The pending payment passed its time limit without being found: Check again or Pay again. */
    unresolved: pending?.unresolved === true,
    payWithWallet,
    payAgain,
    hush,
    verifyManualHash,
    checkAgain,
    /**
     * The server could not finish its look for an earlier payment before paying, or something it named is not settled:
     * offer Check again (checkEarlierPayment), and no transfer by hand. A payment held here has a Check again of its own.
     */
    earlierPaymentUnknown: earlierPaymentUnknown || (standing !== null && pending === null),
    /** What the server last named as prepared and not settled, for a page that says it (FundingPanel). */
    standing: pending === null ? standing : null,
    checkEarlierPayment,
    /** The same look for a card that says itself what stands in the way of paying (lookEarlier, namedThere). */
    checkInTheWay: lookEarlier,
    /** A payment prepared earlier may still count, and there is no Check again for it: no transfer from another app is explained. */
    unsettled,
    /** The server refused a payment because the event has ended or its gifts were sent: the page offers none, and keeps Check again. */
    ended,
    /** The last press ended because the sign-in had ended: the page offers its own sign-in, and calls signedInAgain once there is a session. */
    signInEnded: signInEndedAt !== null,
    signedInAgain,
    /** Payments replaced by Pay again that no record shows yet. */
    superseded,
    lookForPayment,
    checkReplaced,
    dismissSuperseded,
    forgetUnresolved,
  };
}
