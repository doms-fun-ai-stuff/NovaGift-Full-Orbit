import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { DirectGift } from '@/components/gift/PublicGift';
import { ADDRESS_REFUSALS, fetchPass, redeemPass, USDC_REFUSALS, USDC_REQUOTES, type ClaimPass, type ReceiveAsset, type RequestedPayout } from '@/api/guest.api';
import { isPayoutSettled, type Payout } from '@/api/funding.api';
import { errorCode, errorText } from '@/api/http';
import { readReplyKey, replyRefused, sha256Hex, storeReplyKey } from '@/api/thanks.api';
import { ApiError } from '@/lib/api/errors';
import { shortAddress } from '@/lib/stellarAddress';
import { GuestLoading, GuestNotice, HomeButton, ReceiptHomeButton } from '@/components/guest/GuestNotice';
import { PayoutReceipt } from '@/components/guest/PayoutReceipt';
import { ANSWER_LOST, uncertainClaim } from '@/components/guest/ticketRecovery';
import { WalletAddressStep } from '@/components/guest/WalletAddressStep';
import { holdPass, PASS_RECEIPT_POLL, passHeldUntil, passHoldKey, sincePollStart, useReceiptDeadline, useTabFocused } from '@/components/guest/receiptPolling';
import { mayHaveArrived } from '@/lib/payoutDelivery';
import { trimDecimal } from '@/lib/stellarAmount';
import { formatDateTime, formatExpiry } from '@/lib/formatTime';
import { NewWalletNote } from '@/components/guest/NewWalletNote';
import { GiftThanks } from '@/components/thanks/GiftThanks';
import { EventThanks } from '@/components/thanks/EventThanks';
import { storeEventReplyKey } from '@/api/eventThanks.api';

const CHECK_LATER = 'Open the link from your email again later to see the receipt, or check your wallet.';
// Answers meaning the pass was already redeemed: reload it to show the receipt.
const PASS_REDEEMED = new Set(['token_used', 'already_redeemed']);
// Added to a refusal that claimed nothing (a changed USDC quote) when the pass could not be read after it.
const NOT_CHECKED_AGAIN =
  'This page could not check the gift again just now, so it does not offer the claim yet. Check again: that only looks, it collects nothing.';

// Added when the server said that the gift is collected and the pass, which shows the receipt, could not be read since.
const RECEIPT_NOT_OPENED = 'This page could not open the receipt just now. Check again: that only looks, it collects nothing.';

// After a lost answer a read that still says ISSUED is what that read saw, no more: the claim may be booked after it.
const AT_THE_LAST_LOOK =
  'That was so at the last look that this page got an answer to: the claim that got no answer may still be booked after that look. Check again looks once more and collects nothing.';

function awaitingPayout(pass: ClaimPass | undefined, redeemedHere: boolean): boolean {
  // The server acknowledged this tab's redemption: the pass is read until it shows it, also while the last read that
  // arrived still says ISSUED (the first read after the claim failed, or ran into its time limit).
  if (redeemedHere && pass?.status === 'ISSUED') return true;
  // Also while the server names no payment yet, in any tab: the receipt says that this page checks for it.
  return pass?.status === 'REDEEMED' && !isPayoutSettled(pass.payout);
}

/**
 * Seconds between looks at a pending payment. A payment is normally confirmed a few seconds after
 * the claim, so the first looks are close together and the page catches up at once; then they
 * spread out. (A flat 15 seconds left the page saying "has not reached Stellar yet" for up to 15
 * seconds after the money was in the wallet.) Pass lookups are limited to 30 per 5 minutes per
 * address: a claim made here costs about 24 in its first five minutes, a reopened link fewer, so
 * a reload or two still fits.
 */
const LOOKS_AFTER_CLAIM = [2, 2, 2, 3, 3, 4, 6, 8];
const LOOKS_AFTER_REOPEN = [4, 6, 8];
const STEADY_LOOK_S = 20;
// A window that is open but not the one in use: once a minute. With the focused window's looks (about 22 in its
// first five minutes) one more window stays inside the allowance; more windows are held by the server's refusal.
const UNFOCUSED_LOOK_S = 60;

function nextLookMs(elapsedMs: number, claimedHere: boolean, focused: boolean): number | false {
  if (elapsedMs >= PASS_RECEIPT_POLL.stopAfterMs) return false;
  if (!focused) return UNFOCUSED_LOOK_S * 1000;
  let until = 0;
  for (const seconds of claimedHere ? LOOKS_AFTER_CLAIM : LOOKS_AFTER_REOPEN) {
    until += seconds * 1000;
    if (elapsedMs < until - 500) return seconds * 1000; // half a second of slack for a look that started late
  }
  return STEADY_LOOK_S * 1000;
}

/** From when a saved spot that is still closed can be collected, as the server said; NaN for any other pass. */
const opensAtMs = (pass?: ClaimPass) => (pass?.status === 'ISSUED' && !pass.canRedeem ? Date.parse(pass.opensAt ?? '') : NaN);

/**
 * A closed pass is looked at a second after it opens, not before. Should that look fail, or the server's clock be behind
 * this one, it goes on like a reopened receipt. (A timer of more than 2^31 - 1 ms, 24 days, would end at once.)
 */
function openingLookMs(pass: ClaimPass | undefined, focused: boolean): number | false {
  const since = Date.now() - opensAtMs(pass);
  if (Number.isNaN(since)) return false;
  return since < 0 ? Math.min(1000 - since, 2 ** 31 - 1) : nextLookMs(since, false, focused);
}

/** After the server refused a look for asking too often (429): not before it says, and not within 15 seconds. */
function waitAfterRefusal(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.status !== 429) return null;
  return Math.max(15_000, (error.retryAt ?? 0) - Date.now());
}

/**
 * The heading over a collected gift says what happened to the payment, not that it was "claimed":
 * on its way, received, or did not go through. A payment that was signed may still arrive, so it
 * is "not confirmed yet". A reopened link reads "This gift was collected", unless this browser holds (or held) the
 * reply key that only the collecting browser is given.
 */
function giftHeading(payout: Payout | null | undefined, claimedHere: boolean, token: string, paidTo: string | null | undefined): string {
  if (payout?.status === 'confirmed' && payout.txHash) {
    if (claimedHere) return 'Gift received';
    return collectedInThisBrowser(token, paidTo) ? 'You collected this gift' : 'This gift was collected';
  }
  if (payout?.status === 'failed') return mayHaveArrived(payout) ? 'Payment not confirmed yet' : 'Payment did not go through';
  return 'Gift on its way';
}

/**
 * A tab that tried another address and lost remembers it across a reload: the key beside it belongs to the tab
 * that won, so this one is not told that it collected the gift.
 */
const lostHereName = (token: string) => `novagift.pass.lost.${passDigest(token)}`;
function noteRefusedHere(token: string, wallet: string): void {
  try {
    sessionStorage.setItem(lostHereName(token), wallet);
  } catch {
    // No storage: a reload reads what everyone else reads, as no key was kept either.
  }
}
function collectedInThisBrowser(token: string, paidTo: string | null | undefined): boolean {
  try {
    const tried = sessionStorage.getItem(lostHereName(token));
    if (tried !== null && tried !== paidTo) return false;
  } catch {
    return false;
  }
  return readReplyKey(token) !== null || replyRefused(token);
}

/**
 * What the tab that lost the claim is told about the gift's payment. It follows the same payout states as the
 * receipt under it (review W2): paid only once Stellar confirmed it, "did not go through" for a payment that was
 * never signed, "not confirmed yet" for one that was, and "being paid" otherwise.
 */
function lostClaimPayment(payout: Payout | null | undefined): { verb: string; other: string } {
  if (payout?.status === 'confirmed' && payout.txHash) return { verb: 'It was paid to', other: 'not to' };
  if (payout?.status === 'failed') {
    return mayHaveArrived(payout)
      ? { verb: 'Its payment is not confirmed yet. It goes to', other: 'not to' }
      : { verb: 'Its payment did not go through. It was meant for', other: 'not for' };
  }
  return { verb: 'It is being paid to', other: 'not to' };
}

/**
 * A name for the emailed link that does not hold it: the React key of the page's state and the request cache key
 * (reviews T3 and A12). The credential itself stays in the address bar and in the two pass requests only.
 */
const passDigest = (token: string) => sha256Hex(`novagift pass v1:${token}`);

/**
 * The emailed link for a saved spot (QR event) or a gift (STANDARD project; the
 * API marks it kind GIFT). Reopening a redeemed pass (or refreshing after
 * redeeming) shows its receipt instead of an error.
 *
 * Everything the page remembers (the address it claimed to, a refusal, a thank-you being written) belongs to one
 * link: the part that holds it is keyed by a digest of the credential, so going from one gift link to another in
 * the same tab (the back button, a second email) starts it afresh and nothing is carried over.
 */
export function ClaimPassPage() {
  const { token = '' } = useParams<{ token: string }>();
  const digest = token ? passDigest(token) : 'none';
  return <ClaimPassLink key={digest} token={token} digest={digest} />;
}

function ClaimPassLink({ token, digest }: { token: string; digest: string }) {
  const navigate = useNavigate();
  const redeemingRef = useRef(false);
  const [redeeming, setRedeeming] = useState(false);
  const [redeemError, setRedeemError] = useState<string | null>(null);
  const [refusedAddress, setRefusedAddress] = useState<string | null>(null);
  const [redeemedTo, setRedeemedTo] = useState<string | null>(null);
  const [requested, setRequested] = useState<RequestedPayout | null>(null);
  const [usdcRefusals, setUsdcRefusals] = useState(0);
  const [usdcRequotes, setUsdcRequotes] = useState(0);
  // The address this tab asked for when the server answered that the gift was already collected.
  const [refusedClaim, setRefusedClaim] = useState<string | null>(null);
  // The claim whose answer was lost: it may be booked all the same, so only a read since then offers another.
  const [lostClaim, setLostClaim] = useState<{ wallet: string; at: number } | null>(null);
  // The claim refused because its USDC quote had changed: it claimed nothing, but the gift may have been collected
  // meanwhile (another tab, an earlier lost answer). Only a read of the pass since then offers another claim, and
  // the address it asked for is kept: if that read shows the gift collected, this is the tab that lost.
  const [requoted, setRequoted] = useState<{ wallet: string; at: number } | null>(null);
  const pollClock = useRef<number | null>(null);
  const focused = useTabFocused();
  // The server refused a look at this pass until this time (kept across a reload and shared by this browser's
  // windows): nothing is asked before it.
  const [heldUntil, setHeldUntil] = useState(() => passHeldUntil(digest));
  const held = heldUntil > Date.now();

  const passQuery = useQuery({
    queryKey: ['claim-pass', digest],
    queryFn: () => fetchPass(token),
    enabled: !!token && !held,
    retry: false,
    refetchInterval: (query) => {
      if (!awaitingPayout(query.state.data, !!redeemedTo)) return openingLookMs(query.state.data, focused);
      return waitAfterRefusal(query.state.error) ?? nextLookMs(sincePollStart(pollClock), !!redeemedTo, focused);
    },
    // A page in the background does not look: one that opened meanwhile is read when the guest comes back to it.
    refetchOnWindowFocus: (query) => Date.now() >= opensAtMs(query.state.data),
  });
  const pass = passQuery.data;
  const unsure = lostClaim !== null && passQuery.dataUpdatedAt < lostClaim.at;
  // The answer arrived (nothing was claimed), but the pass has not been read since.
  const unread = requoted !== null && passQuery.dataUpdatedAt < requoted.at;
  // Collected, and not by the claim refused here: remembered across a reload, as after `already_redeemed`.
  const outbidAs = requoted !== null && pass?.status === 'REDEEMED' ? requoted.wallet : null;
  useEffect(() => {
    if (outbidAs) noteRefusedHere(token, outbidAs);
  }, [token, outbidAs]);
  const refusedFor = waitAfterRefusal(passQuery.error);
  const refusedAt = passQuery.errorUpdatedAt;
  useEffect(() => {
    if (refusedFor !== null) setHeldUntil(holdPass(digest, refusedFor));
    // One refusal, one deadline: `refusedAt` is when the server said it; `refusedFor` shrinks as time passes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [digest, refusedAt]);
  useEffect(() => {
    const other = (event: StorageEvent) => {
      if (event.key === passHoldKey(digest) || event.key === null) setHeldUntil(passHeldUntil(digest));
    };
    window.addEventListener('storage', other);
    const wait = heldUntil - Date.now();
    if (wait <= 0) return () => window.removeEventListener('storage', other);
    // When the wait is over the query is enabled again and looks by itself. Another window may have been refused
    // for longer meanwhile: then the wait goes on.
    const timer = setTimeout(() => setHeldUntil(passHeldUntil(digest)), wait + 50);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('storage', other);
    };
  }, [digest, heldUntil]);
  const stoppedChecking = useReceiptDeadline(awaitingPayout(pass, !!redeemedTo), pollClock, PASS_RECEIPT_POLL);
  const home = <HomeButton onClick={() => navigate('/')} />;

  if (!pass) {
    if (token && held) {
      return (
        <GuestNotice tone="info" tag="ONE MOMENT" title="This page is waiting before it asks again">
          <p data-testid="claim-held" role="status" className="nv-guest-text">
            This page was opened too often in a short time, so it is waiting a little. It opens this link by itself at{' '}
            {new Date(heldUntil).toLocaleTimeString()}; you do not need to reload. Nothing has changed for the gift.
          </p>
          {home}
        </GuestNotice>
      );
    }
    if (token && !passQuery.isError) return <GuestLoading label="Loading your gift…" />;
    return (
      <GuestNotice tone="error" tag="SORRY" title="We could not open this link">
        <p data-testid="claim-error" role="alert" className="nv-guest-text">
          {token ? errorText(passQuery.error) : 'This link is incomplete. Open the link from your email again.'}
        </p>
        {home}
      </GuestNotice>
    );
  }

  const eventName = pass.eventName ?? pass.projectName ?? 'NovaGift event';
  // A STANDARD project's gift was sent to this person; a Claim Pass is a spot they saved at an event.
  const isGift = pass.kind === 'GIFT';
  // A gift names its sender as they wrote it; otherwise the project's name stands in.
  const sender = isGift ? pass.senderName || pass.eventName || pass.projectName || 'Someone' : eventName;
  const note = isGift ? pass.note : null;
  const amount = trimDecimal(pass.amount);

  const redeem = async (wallet: string, receiveAsset: ReceiveAsset, shownMinReceiveAtomic?: string, shownUsdcIssuer?: string) => {
    if (redeemingRef.current) return; // one redeem per tap, even on a double tap
    redeemingRef.current = true;
    setRedeeming(true);
    setRedeemError(null);
    setLostClaim(null);
    setRequoted(null);
    try {
      const result = await redeemPass(token, wallet, receiveAsset, shownMinReceiveAtomic, shownUsdcIssuer);
      // A personal gift's answer carries the reply key, once: it stays in this browser (never the URL, never a log).
      storeReplyKey(token, result.replyKey);
      storeEventReplyKey(token, result.eventReplyKey); // a saved spot's, for the thank-you to the host of its event
      setRequested({ asset: result.receiveAsset ?? receiveAsset, minReceiveAtomic: result.minReceiveAtomic });
      setRedeemedTo(wallet);
      passQuery.refetch();
    } catch (err) {
      redeemingRef.current = false;
      const lost = uncertainClaim(err);
      setRedeemError(lost ? `${ANSWER_LOST.waiting} ${AT_THE_LAST_LOOK}` : errorText(err));
      if (lost) {
        setLostClaim({ wallet, at: Date.now() });
        passQuery.refetch();
      }
      const reason = errorCode(err) ?? '';
      if (PASS_REDEEMED.has(reason)) {
        setRefusedClaim(wallet);
        noteRefusedHere(token, wallet);
        passQuery.refetch();
      }
      // A refused USDC redeem consumed nothing: back to the chooser with XLM selected.
      if (USDC_REFUSALS.has(reason)) setUsdcRefusals((n) => n + 1);
      // A changed quote consumed nothing either, and USDC is still on offer: the choice stays, the quote is asked again.
      if (USDC_REQUOTES.has(reason)) {
        setUsdcRequotes((n) => n + 1);
        // This attempt only: the gift may have been collected meanwhile (another tab, an earlier lost answer). The
        // claim is offered again once a read of the pass made after this refusal has arrived.
        setRequoted({ wallet, at: Date.now() });
        passQuery.refetch();
      }
      if (ADDRESS_REFUSALS.has(reason)) setRefusedAddress(wallet);
    } finally {
      setRedeeming(false);
    }
  };

  if (redeemedTo || pass.status === 'REDEEMED') {
    const paidTo = pass.payout?.destination ?? pass.walletAddress;
    // This tab tried to collect to another address after the gift was collected (two tabs, or two people with the
    // link): it must not read as this person's receipt. The same address is the same claim, shown as usual.
    // Only a known address tells the two apart: until the server names one, the claim that was booked may be this one's
    // (its answer was lost), or another tab's to the same address.
    const triedHere = refusedClaim ?? requoted?.wallet ?? lostClaim?.wallet;
    const lost = !redeemedTo && !!paidTo && !!triedHere && triedHere !== paidTo;
    const receipt = (
      <PayoutReceipt
        payout={pass.payout}
        amount={amount}
        assetCode={pass.assetCode}
        destination={redeemedTo ?? pass.walletAddress}
        requested={requested}
        checkLater={stoppedChecking ? CHECK_LATER : null}
        personal={isGift}
        // Without this tab's own claim in memory (a reload, a forwarded link) the page does not know who is looking.
        neutral={lost || !redeemedTo}
      />
    );
    if (lost) {
      const payment = lostClaimPayment(pass.payout);
      return (
        <DirectGift gift={pass} sender={sender} message={note} submitted status="Gift already collected">
          <div className="nv-guest-stack">
            <div data-testid="claim-already-collected" role="status" className="nv-guest-box is-warn">
              <p className="nv-guest-box-title">This gift was already collected.</p>
              <p className="nv-guest-text">
                {payment.verb} <span className="font-mono">{shortAddress(paidTo)}</span>, {payment.other} the address you entered here (
                <span className="font-mono">{shortAddress(triedHere)}</span>). Nothing was sent to the address you entered.
              </p>
            </div>
            {receipt}
            {home}
          </div>
        </DirectGift>
      );
    }
    return (
      <DirectGift gift={pass} sender={sender} message={note} submitted status={giftHeading(pass.payout, !!redeemedTo, token, paidTo)}>
        <div className="nv-guest-stack">
          {/* A confirmed gift adds what was paid around the receipt ("You received …" only in the tab that claimed it), and,
              in the browser that collected it, the thank-you offer. Keyed by the payout: nothing written for one gift
              is carried to another. */}
          <GiftThanks key={pass.payout?.id ?? 'unpaid'} pass={pass} credential={token} claimedHere={!!redeemedTo}>
            {redeemedTo ? <div data-testid="claim-success">{receipt}</div> : receipt}
          </GiftThanks>
          <ReceiptHomeButton payout={pass.payout} onClick={() => navigate('/')} />
          {!isGift && <EventThanks key={token} credential={token} payout={pass.payout} eventName={eventName} gift={pass} />}
        </div>
      </DirectGift>
    );
  }

  if (pass.status === 'EXPIRED') {
    // Ended before its expiry time (the host released the spot), as the server's clock says: never say it expired
    // on a date still ahead. This device's clock is not asked (it can be wrong, and the rig moves the server's).
    if (pass.endedEarly === true) {
      return (
        <GuestNotice tone="warn" tag="TIME" title={isGift ? 'Gift ended' : 'Pass ended'}>
          <p className="nv-guest-text">{isGift ? `This gift from ${sender} has ended.` : 'This Claim Pass has ended.'}</p>
          {!isGift && (
            <p className="nv-guest-text">The host of {eventName} released the spot you saved, so this link cannot be used any more.</p>
          )}
          {home}
        </GuestNotice>
      );
    }
    return (
      <GuestNotice tone="warn" tag="TIME" title={isGift ? 'Gift expired' : 'Pass expired'}>
        {pass.expiresAt && (
          <p className="nv-guest-text">
            {isGift ? `This gift from ${sender} expired on ` : 'This Claim Pass expired on '}
            <strong>{formatExpiry(pass.expiresAt)}</strong>.
          </p>
        )}
        {home}
      </GuestNotice>
    );
  }

  // The server said that this gift is collected: whatever the last read of the pass still shows, it is not offered again.
  const collected = refusedClaim !== null;
  const looking = passQuery.isFetching;
  const checkAgain = (
    <button type="button" data-testid="claim-check" onClick={() => void passQuery.refetch()} disabled={looking || held} className="nv-button secondary">
      Check again
    </button>
  );
  if (collected) {
    // Without the claim form: its summary would still name a payment to the address that was refused.
    return (
      <DirectGift gift={pass} sender={sender} message={note}>
        <div className="nv-guest-stack">
          <div data-testid="claim-error" role="alert" className="nv-guest-box is-bad">
            {looking ? redeemError : `${redeemError} ${RECEIPT_NOT_OPENED}`}
          </div>
          {checkAgain}
        </div>
      </DirectGift>
    );
  }
  // This page has looked since the opening time, or tried to, and still has no answer that says it is open.
  const notOpenYet = Math.max(passQuery.dataUpdatedAt, passQuery.errorUpdatedAt) >= opensAtMs(pass);
  return (
    <DirectGift gift={pass} sender={sender} message={note}>
      <p className="nv-guest-lead">
        {isGift ? `${sender} sent you a gift.` : `You saved a spot at ${eventName}.`}
      </p>
      {pass.expiresAt && (
        <div className="nv-guest-box is-warn">
          <p className="nv-guest-text">
            <strong>Expires:</strong> {formatDateTime(pass.expiresAt)}
          </p>
          {/* When the pass cannot be redeemed yet, the same message is shown in full below instead. */}
          {pass.canRedeem && pass.windowMessage && (
            <p className="nv-guest-small">{pass.windowMessage}</p>
          )}
        </div>
      )}
      {pass.canRedeem && <NewWalletNote amount={amount} assetCode={pass.assetCode} minAtomic={pass.newWalletMinAtomic} />}
      {pass.canRedeem ? (
        <WalletAddressStep
          amount={amount}
          assetCode={pass.assetCode}
          gift={{ token }}
          busy={redeeming}
          checkingTicket={unsure || unread}
          checkingLabel={looking ? 'Checking collection…' : 'Not known yet'}
          // A lost answer has no words of its own while the pass is unread. A refusal keeps its own: the answer did arrive.
          error={
            unsure ? (looking ? null : ANSWER_LOST.unknown)
              : unread && !looking ? `${redeemError ?? ''} ${NOT_CHECKED_AGAIN}`.trim()
                : redeemError
          }
          resetAssetSignal={usdcRefusals}
          requoteSignal={usdcRequotes}
          refusedAddress={refusedAddress}
          confirmLabel={`Claim ${amount} ${pass.assetCode}`}
          onConfirm={redeem}
        >
          {/* After a lost answer the look stays on offer once the pass has been read: that read is one moment's. */}
          {(lostClaim !== null || unread) && checkAgain}
        </WalletAddressStep>
      ) : pass.opensAt ? (
        <>
          <p data-testid="pass-opens" className="nv-guest-box is-plain">
            You can collect it from <strong>{formatDateTime(pass.opensAt)}</strong>. Until then it is held for you.
            {notOpenYet && ' This page does not show it as open yet. Check again: that only looks, it collects nothing.'}
          </p>
          {/* Always: this device's clock may be wrong, and then the page does not look by itself when it opens. */}
          {checkAgain}
        </>
      ) : (
        <p className="nv-guest-box is-plain">
          {pass.windowMessage || 'Redemption is not available at this time.'}
        </p>
      )}
    </DirectGift>
  );
}
