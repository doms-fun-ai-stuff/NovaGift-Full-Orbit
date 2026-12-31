import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { collectBoundGift, fetchBoundGift, isLocator, isSignInRequired, type RecipientGift } from '@/api/boundGift.api';
import { isPayoutSettled, type Payout } from '@/api/funding.api';
import { errorCode, errorText } from '@/api/http';
import { BoundGiftThanks } from '@/components/boundGift/BoundGiftThanks';
import { CopyLink } from '@/components/boundGift/BoundGiftShare';
import { DirectGift } from '@/components/gift/PublicGift';
import { GuestLoading, GuestNotice, HomeButton, ReceiptHomeButton } from '@/components/guest/GuestNotice';
import { PayoutReceipt } from '@/components/guest/PayoutReceipt';
import { ANSWER_LOST, uncertainClaim } from '@/components/guest/ticketRecovery';
import { holdPass, PASS_RECEIPT_POLL, passHeldUntil, passHoldKey, sincePollStart, useReceiptDeadline, useTabFocused } from '@/components/guest/receiptPolling';
import { ConnectWalletPanel } from '@/components/studio/ConnectWalletPanel';
import { useStudioAuthBootstrap, type AuthErrorInfo } from '@/hooks/useStudioAuthBootstrap';
import { ApiError } from '@/lib/api/errors';
import { nextLookMs } from '@/lib/boundGiftPacing';
import { formatDateTime, formatExpiry } from '@/lib/formatTime';
import { mayHaveArrived } from '@/lib/payoutDelivery';
import type { Presentation } from '@/lib/presentation';
import { sessionGeneration } from '@/lib/session';
import { trimDecimal } from '@/lib/stellarAmount';
import { useSessionGeneration, useSessionWallet, useWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';

const CHECK_LATER = 'Open this link again later to see the receipt, or check your wallet.';
// Refusals after which the gift itself has changed (expired, cancelled, collected elsewhere): the page reads it again.
const GIFT_CHANGED = new Set(['pass_expired', 'window_closed', 'pass_not_found', 'already_redeemed']);

// After a lost answer a read that still finds the gift waiting is what that read saw, no more: the collection may be booked after it.
const AT_THE_LAST_LOOK =
  'That was so at the last look that this page got an answer to: the collection that got no answer may still go through after that look. Check again looks once more and collects nothing.';

/** After the server refused a look for asking too often (429): not before it says, and not within 15 seconds. */
function waitAfterRefusal(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.status !== 429) return null;
  return Math.max(15_000, (error.retryAt ?? 0) - Date.now());
}

const awaitingPayout = (gift: RecipientGift) => gift.status === 'REDEEMED' && !isPayoutSettled(gift.payout);

/** The heading over a collected gift says what happened to the payment: processing, received, or not gone through. */
function paymentHeading(payout: Payout | null): string {
  if (payout?.status === 'confirmed' && payout.txHash) return 'Gift received';
  if (payout?.status === 'failed') return mayHaveArrived(payout) ? 'Payment not confirmed yet' : 'Payment did not go through';
  return 'Payment processing';
}

/**
 * The page of a gift to a wallet (feature 04), at /gift/:locator.
 *
 * The link holds a locator, not a credential. Signed out, or signed in as any wallet but the one the gift was sent
 * to, the page shows one generic sentence and a sign-in control (rule G4), and nothing about the gift is requested:
 * without a session the server is not asked at all, and with another wallet's session its answer is the same
 * generic one. Only a session of the stored wallet reads the gift, collects it (paid to that wallet: there is no
 * address field) and writes the one thank-you.
 *
 * Everything private on it belongs to one wallet session. The part that holds it is keyed by the wallet scope and
 * the locator, and what it reads is kept under the session's wallet and generation (lib/walletScope, lib/session):
 * when the wallet changes or the session ends, in this tab or another, nothing read before is drawn again, and a
 * late answer has nowhere to land. The page title stays the app's own.
 *
 * It never reads the public settings: a gift that exists is opened, collected and thanked whatever they say.
 */
export function BoundGiftPage() {
  const { locator = '' } = useParams<{ locator: string }>();
  const scope = useWalletScope();
  // This page stands outside the app's layout, which is where a wallet this browser already connected is restored
  // on every other page. The same step runs here, so a returning recipient is asked to sign in, not to connect again.
  const restoreWallet = useWalletStore((s) => s.init);
  useEffect(() => {
    void restoreWallet();
  }, [restoreWallet]);
  return <BoundGift key={`${scope}:${locator}`} locator={locator} />;
}

/**
 * What everyone but the recipient sees: where they are, the sentence, a way to sign in, where to get a wallet, and on a
 * small screen how to get to one. The same for every link, so it tells nothing about this one.
 */
function Waiting({ locator, signedIn, ended, authError, retry }: { locator: string; signedIn: boolean; ended: boolean; authError: AuthErrorInfo | null; retry: () => void }) {
  // The page's own address without anything after the path: the locator, and never a sign-in of any kind.
  const link = `${window.location.origin}/gift/${locator}`;
  return (
    <GuestNotice tone="info" tag="GIFT" title="A gift is waiting." testId="bound-gift-generic" brand>
      <p data-testid="bound-gift-what" className="nv-guest-text">
        On NovaGift people send each other gifts of money, paid to a Stellar wallet.
      </p>
      <p data-testid="bound-gift-waiting" className="nv-guest-text">
        Sign in with the wallet it was sent to.
      </p>
      {ended && (
        <p data-testid="bound-gift-signin-again" role="status" className="nv-guest-box is-info">
          Your sign-in has ended. Sign in again to come back to this gift.
        </p>
      )}
      {signedIn ? (
        <button
          type="button"
          data-testid="bound-gift-other-wallet"
          onClick={() => void useWalletStore.getState().disconnect()}
          className="nv-button"
        >
          Sign in with another wallet
        </button>
      ) : (
        <ConnectWalletPanel authError={authError} retry={retry} />
      )}
      <p className="nv-guest-hint">
        No Stellar wallet yet?{' '}
        <a href="https://stellar.org/ecosystem/projects?tag=wallet" target="_blank" rel="noreferrer" className="nv-guest-link">
          Get a wallet
        </a>{' '}
        for your next gift. This one opens only with the wallet it was sent to.
      </p>
      <div data-testid="bound-gift-phone" className="nv-guest-box is-plain nv-bound-phone sm:hidden">
        <p>
          On a phone? Open this link in the browser where your wallet is, or on a computer, and sign in there. Signing in inside Telegram&apos;s own
          browser is not supported in this version.
        </p>
        <CopyLink link={link} />
      </div>
    </GuestNotice>
  );
}

function BoundGift({ locator }: { locator: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // The same sign-in step the Studio pages run: a connected wallet that can be asked outside a click signs in by itself.
  const { bootstrapping, authError, retry } = useStudioAuthBootstrap();
  // The wallet whose session this tab may use now, and a number that goes up whenever that session is lost.
  const wallet = useSessionWallet();
  const generation = useSessionGeneration();
  const firstGeneration = useRef(generation);
  const focused = useTabFocused();
  const pollClock = useRef<number | null>(null);
  const collecting = useRef(false);
  const [collectedHere, setCollectedHere] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // When the answer to a collection was lost: it may be booked all the same, so only a read since then offers another.
  const [lostAt, setLostAt] = useState<number | null>(null);
  const known = isLocator(locator);
  // The server refused a look until this time (kept across a reload and shared by this browser's windows).
  const holdName = `bound-${locator}`;
  const [heldUntil, setHeldUntil] = useState(() => passHeldUntil(holdName));
  const held = heldUntil > Date.now();

  // What is read belongs to this wallet's session, as it is now: under another wallet, or after the session was
  // lost (even when the same wallet signed in again), the key is another one and nothing read before is shown.
  const key = ['bound-gift', locator, wallet, generation] as const;
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => fetchBoundGift(locator, signal),
    enabled: known && !!wallet && !bootstrapping && !held,
    retry: false,
    refetchInterval: (current) => {
      const read = current.state.data;
      if (!read || read.access !== 'recipient' || !awaitingPayout(read)) return false;
      return waitAfterRefusal(current.state.error) ?? nextLookMs(sincePollStart(pollClock), collectedHere, focused);
    },
  });
  const gift = wallet && query.data?.access === 'recipient' ? query.data : null;
  const unsure = lostAt !== null && query.dataUpdatedAt < lostAt;

  const refusedFor = waitAfterRefusal(query.error);
  const refusedAt = query.errorUpdatedAt;
  useEffect(() => {
    if (refusedFor !== null) setHeldUntil(holdPass(holdName, refusedFor));
    // One refusal, one deadline: `refusedAt` is when the server said it; `refusedFor` shrinks as time passes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdName, refusedAt]);
  useEffect(() => {
    const other = (event: StorageEvent) => {
      if (event.key === passHoldKey(holdName) || event.key === null) setHeldUntil(passHeldUntil(holdName));
    };
    window.addEventListener('storage', other);
    const wait = heldUntil - Date.now();
    if (wait <= 0) return () => window.removeEventListener('storage', other);
    // When the wait is over the query is enabled again and looks by itself.
    const timer = setTimeout(() => setHeldUntil(passHeldUntil(holdName)), wait + 50);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('storage', other);
    };
  }, [holdName, heldUntil]);
  const stoppedChecking = useReceiptDeadline(!!gift && awaitingPayout(gift), pollClock, PASS_RECEIPT_POLL);
  const home = <HomeButton onClick={() => navigate('/')} />;

  /** Collect: one request per press. The server pays the wallet stored on the gift; nothing is named here. */
  const collect = async () => {
    if (collecting.current) return;
    collecting.current = true;
    setBusy(true);
    setProblem(null);
    setLostAt(null);
    // The session this press belongs to: an answer that arrives under another one changes nothing on screen.
    const pressedUnder = sessionGeneration();
    const pressedKey = key;
    try {
      const booked = await collectBoundGift(locator);
      // A read that began before this answer would put the gift back as it was: it is dropped, not waited for.
      await queryClient.cancelQueries({ queryKey: pressedKey });
      if (sessionGeneration() !== pressedUnder) return;
      setCollectedHere(true);
      queryClient.setQueryData(pressedKey, booked);
    } catch (error) {
      collecting.current = false;
      // Signed out by the server: that session has been ended, the page asks for sign-in, and nothing was booked.
      if (isSignInRequired(error) || sessionGeneration() !== pressedUnder) return;
      const lost = uncertainClaim(error);
      if (lost) setLostAt(Date.now());
      setProblem(lost ? `${ANSWER_LOST.waiting} ${AT_THE_LAST_LOOK}` : errorText(error));
      if (lost || GIFT_CHANGED.has(errorCode(error) ?? '')) void query.refetch();
    } finally {
      setBusy(false);
    }
  };

  if (bootstrapping) return <GuestLoading label="One moment…" />;
  if (!known) return <Waiting locator={locator} signedIn={!!wallet} ended={false} authError={authError} retry={retry} />;
  if (!wallet) {
    return <Waiting locator={locator} signedIn={false} ended={generation !== firstGeneration.current} authError={authError} retry={retry} />;
  }

  if (!gift) {
    // Signed in, and the server's answer is the generic one: another wallet, or no such gift. The page cannot tell which.
    if (query.data) return <Waiting locator={locator} signedIn ended={false} authError={authError} retry={retry} />;
    if (held) {
      return (
        <GuestNotice tone="info" tag="ONE MOMENT" title="This page is waiting before it asks again">
          <p data-testid="bound-gift-held" role="status" className="nv-guest-text">
            This page was opened too often in a short time, so it is waiting a little. It opens this link by itself at{' '}
            {new Date(heldUntil).toLocaleTimeString()}; you do not need to reload. Nothing has changed for the gift.
          </p>
          {home}
        </GuestNotice>
      );
    }
    if (query.isError) {
      return (
        <GuestNotice tone="error" tag="SORRY" title="We could not open this link">
          <p data-testid="bound-gift-error" role="alert" className="nv-guest-text">
            {errorText(query.error)}
          </p>
          <button type="button" onClick={() => void query.refetch()} className="nv-button">
            Try again
          </button>
        </GuestNotice>
      );
    }
    return <GuestLoading label="One moment…" />;
  }

  // The sender's name as the sender gave it, or none: a gift made in Studio carries no name, and none is invented.
  const sender = gift.senderName?.trim() || '';
  const amount = trimDecimal(gift.amount);
  const design = { amount: gift.amount, assetCode: gift.assetCode, presentation: gift.presentation as Presentation | null };

  if (gift.status === 'REDEEMED') {
    return (
      <DirectGift gift={design} sender={sender} message={gift.note} submitted status={paymentHeading(gift.payout)}>
        <div className="nv-guest-stack">
          {/* Keyed by the payout: nothing written for one gift is carried to another. */}
          <BoundGiftThanks key={gift.payout?.id ?? 'unpaid'} locator={locator} gift={gift}>
            <div data-testid={collectedHere ? 'claim-success' : undefined}>
              <PayoutReceipt
                payout={gift.payout}
                amount={amount}
                assetCode={gift.assetCode}
                destination={gift.wallet}
                checkLater={stoppedChecking ? CHECK_LATER : null}
                personal
              />
            </div>
          </BoundGiftThanks>
          <ReceiptHomeButton payout={gift.payout} onClick={() => navigate('/')} />
        </div>
      </DirectGift>
    );
  }

  if (gift.status !== 'ISSUED') {
    // Cancelled by the sender (ENDED) or past its expiry (EXPIRED) without being collected.
    return (
      <GuestNotice tone="warn" tag="GIFT" title="This gift is no longer available" testId="bound-gift-unavailable">
        <p className="nv-guest-text">
          {gift.status === 'ENDED' ? 'It was cancelled before it was collected.' : `It expired ${formatExpiry(gift.expiresAt)} without being collected.`}
        </p>
        {home}
      </GuestNotice>
    );
  }

  return (
    <DirectGift gift={design} sender={sender} message={gift.note}>
      {sender ? (
        <p className="nv-guest-lead">{sender} sent you a gift.</p>
      ) : (
        <p data-testid="bound-gift-unsigned" className="nv-guest-lead">
          This gift was sent to your wallet. Its sender did not add a name.
        </p>
      )}
      <div className="nv-guest-box is-warn">
        <p data-testid="bound-gift-expiry" className="nv-guest-text">
          <strong>Expires:</strong> {formatDateTime(gift.expiresAt)}
        </p>
      </div>
      {gift.canCollect ? (
        <div className="nv-guest-stack is-tight">
          <p className="nv-guest-hint">It is paid to the wallet you are signed in with, and to no other:</p>
          <p data-testid="bound-gift-wallet" className="nv-bound-wallet break-all font-mono">
            {gift.wallet}
          </p>
          {!unsure && (
            <button
              type="button"
              data-testid="bound-gift-collect"
              onClick={collect}
              disabled={busy}
              className="nv-button"
            >
              {busy ? 'Collecting…' : `Collect ${amount} ${gift.assetCode}`}
            </button>
          )}
          {/* After a lost answer the look stays on offer once the gift has been read: that read is one moment's. */}
          {lostAt !== null && (
            <button type="button" data-testid="bound-gift-check" onClick={() => void query.refetch()} disabled={query.isFetching || held} className={unsure ? 'nv-button' : 'nv-button secondary'}>
              {query.isFetching ? 'Checking collection…' : 'Check again'}
            </button>
          )}
          {problem && !(unsure && query.isFetching) && (
            <p data-testid="bound-gift-problem" role="alert" className="nv-guest-note is-bad">
              {unsure ? ANSWER_LOST.unknown : problem}
            </p>
          )}
        </div>
      ) : (
        <p className="nv-guest-box is-plain">This gift cannot be collected at this time.</p>
      )}
    </DirectGift>
  );
}
