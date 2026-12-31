import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { RefreshCw, WifiOff } from 'lucide-react';
import { DirectGift } from '@/components/gift/PublicGift';
import { ADDRESS_REFUSALS, claimTicket, saveMySpot, USDC_REFUSALS, USDC_REQUOTES, type ReceiveAsset, type RequestedPayout, type Ticket } from '@/api/guest.api';
import { ApiError, isUnexplained } from '@/lib/api/errors';
import { errorCode, errorText } from '@/api/http';
import { GuestLoading, GuestNotice, HomeButton, ReceiptHomeButton } from '@/components/guest/GuestNotice';
import { PayoutReceipt } from '@/components/guest/PayoutReceipt';
import { TICKET_RECEIPT_POLL } from '@/components/guest/receiptPolling';
import { SaveMySpot } from '@/components/guest/SaveMySpot';
import { WalletAddressStep } from '@/components/guest/WalletAddressStep';
import { beginAttempt, readRecovery, readRetryAt, saveAttempt, saveRetryAt, ticketKey, uncertainClaim } from '@/components/guest/ticketRecovery';
import { needsFreshProof, useRetrySeconds, useTicketStatus } from '@/components/guest/useTicketStatus';
import { useAppSettings } from '@/hooks/useAppSettings';
import { LOCAL_MAIL } from '@/lib/ledgerName';
import { mayHaveArrived } from '@/lib/payoutDelivery';
import { trimDecimal } from '@/lib/stellarAmount';
import { NewWalletNote } from '@/components/guest/NewWalletNote';
import { formatDateTime, withStop } from '@/lib/formatTime';
import { EventThanks } from '@/components/thanks/EventThanks';
import { storeEventReplyKey } from '@/api/eventThanks.api';

const CHECK_LATER = 'Open this ticket link again later to see the receipt, or check your wallet.';
// Answers meaning someone else now holds or used this ticket: reload it to show that state.
const SPOT_UNCLEAR = 'We could not confirm whether your spot was saved. Look at your ticket again, and in your email for a Claim Pass, before you try once more.';
const TICKET_TAKEN = new Set(['code_reserved', 'code_used', 'code_already_used']);

// Every gift is claimed or held: the ticket is read again, and the page stops offering what the server refuses.
const NO_GIFT = new Set(['pool_exhausted', 'budget_exhausted']);

/** More tickets than gifts can be out. Said on opening, before the guest types anything; a held gift can come back. */
function NoGiftFree({ ticket, status, onLook }: { ticket: Ticket; status: ReturnType<typeof useTicketStatus>; onLook: () => void }) {
  const [looked, setLooked] = useState(false);
  const at = new Date(status.ticket?.readAt ?? Date.now()).toLocaleTimeString();
  return (
    <>
      <p className="nv-guest-text">
        Every gift of {ticket.eventName} is claimed or held at the moment. Your ticket has not been used. If a held spot is
        released or runs out while tickets can still be claimed, that gift goes to the first guest who claims it.
      </p>
      <p role="status" className="nv-guest-hint">
        {!status.active
          ? 'You’re offline. Reconnect to look again.'
          : status.checkWait > 0
            ? `Please wait ${status.checkWait} seconds before looking again.`
            : status.error
              ? 'We couldn’t look. Check your connection and try again.'
              : looked && !status.checking
                ? withStop(`Still none free at ${at}`)
                : withStop(`Last looked at ${at}`)}
      </p>
      <button
        type="button"
        onClick={() => {
          setLooked(true);
          onLook();
        }}
        disabled={!status.active || status.checking || status.checkWait > 0}
        className="nv-button"
      >
        <RefreshCw aria-hidden size={17} className={status.checking ? 'motion-safe:animate-spin' : ''} />
        Look again
      </button>
    </>
  );
}

function CheckPayment({ status }: { status: ReturnType<typeof useTicketStatus> }) {
  const { active, checking, checkWait, check, error, stopped } = status;
  return (
    <div className="nv-guest-stack is-tight">
      {(!active || checkWait > 0 || error) && (
        <p role="status" className="nv-guest-hint">
          {!active ? 'Checks resume when you’re back online.'
            : checkWait > 0 && stopped ? `Please wait ${checkWait} seconds before checking again.`
            : checkWait > 0 ? `Too many checks. Keep this page open: it checks again by itself in ${checkWait} seconds.`
            : stopped ? 'Could not update the receipt. Check your connection and try again.'
            : 'We couldn’t update the receipt. We’ll check again automatically.'}
        </p>
      )}
      <button
        type="button"
        onClick={check}
        aria-label="Check payment status"
        disabled={!active || checking || checkWait > 0}
        className="nv-button secondary min-h-12 w-full"
      >
        {active ? <RefreshCw aria-hidden size={17} className={checking ? 'motion-safe:animate-spin' : ''} />
          : <WifiOff aria-hidden size={17} />}
        {checking ? 'Checking…' : 'Check payment status'}
      </button>
    </div>
  );
}

function paymentTitle(ticket: Ticket): string {
  const payout = ticket.payout;
  if (payout?.status === 'confirmed' && payout.txHash) return 'Payment confirmed';
  if (payout?.status === 'failed') return mayHaveArrived(payout) ? 'Payment not confirmed' : 'Payment failed';
  return 'Gift on its way'; // the same words as the page of an emailed gift
}

/** A fresh proof cannot authorize changing the offer the guest reviewed. */
function sameOffer(previous: Ticket, current: Ticket): boolean {
  return current.status === 'ACTIVE' && current.active && !current.reserved &&
    current.eventId === previous.eventId && current.projectId === previous.projectId &&
    current.eventName === previous.eventName && current.eventType === previous.eventType &&
    current.network === previous.network && current.usdcPayouts === previous.usdcPayouts &&
    current.newWalletMinAtomic === previous.newWalletMinAtomic &&
    current.assetCode === previous.assetCode && trimDecimal(current.amount) === trimDecimal(previous.amount);
}

/** Why a ticket cannot be claimed now. The times are the server's; the guest reads them in their own zone. */
function closedWords(ticket: Ticket): { title: string; text: string } {
  const { eventName: name, startsAt, endedAt, windowStatus } = ticket;
  if (ticket.status === 'EXPIRED') return { title: 'Ticket expired', text: 'This ticket has expired.' };
  if (windowStatus === 'upcoming') {
    return { title: 'Not started yet', text: startsAt ? `${name} starts on ${formatDateTime(startsAt)}. Open this ticket again then.` : `${name} has not started yet. Open this ticket again when it does.` };
  }
  if (windowStatus === 'ended' || windowStatus === 'redemption-only') {
    const saved = windowStatus === 'redemption-only' ? ' If you saved a spot, collect your gift with the link in your email.' : '';
    return { title: 'This event has ended', text: `${name} ${endedAt ? `ended on ${formatDateTime(endedAt)}` : 'has ended'}, so this ticket can no longer be claimed.${saved}` };
  }
  return { title: 'Event not open', text: `${name} is not open for claims right now.` };
}

/**
 * The page a guest lands on after scanning a ticket. Opening it only reads the
 * ticket: funds move only when the guest confirms a claim, and a ticket is held
 * only when they save their spot.
 */
/** Only where an email was just promised: the settings, which name the network, are not read for every guest. */
function LocalMailNote() {
  return useAppSettings().network === 'simulated' ? <p data-testid="spot-saved-local" className="nv-guest-small">{LOCAL_MAIL}</p> : null;
}

export function QrClaimPage() {
  const [searchParams] = useSearchParams();
  const code = searchParams.get('code') ?? '';
  // Navigating between tickets must also reset all in-memory claim and form state.
  return <TicketPage key={code} code={code} />;
}

function TicketPage({ code }: { code: string }) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const key = useMemo(() => ticketKey(code), [code]);
  const [attempt, setAttempt] = useState(() => readRecovery(key));
  const [retryAt, setRetryAt] = useState(() => readRetryAt(key));
  const retrySeconds = useRetrySeconds(retryAt);
  // Said only while the server's own answer is at hand: an event and a ticket have limits of their own (routes/claimLimits.ts).
  const [connectionLimit, setConnectionLimit] = useState(false);
  const claimingRef = useRef(false);
  const [claiming, setClaiming] = useState(false);
  const [checkingTicket, setCheckingTicket] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [refusedAddress, setRefusedAddress] = useState<string | null>(null);
  const [claimedTo, setClaimedTo] = useState<string | null>(null);
  const [requested, setRequested] = useState<RequestedPayout | null>(null);
  const [usdcRefusals, setUsdcRefusals] = useState(0);
  const [usdcRequotes, setUsdcRequotes] = useState(0);
  // When a changed quote was refused: nothing is offered again until the ticket has been read after that moment.
  const [refusedAt, setRefusedAt] = useState<number | null>(null);
  const [spotSaved, setSpotSaved] = useState<{ email: string; expiresAt?: string; opensAt?: string | null; at: number } | null>(null);
  const status = useTicketStatus(code, key, attempt, !!claimedTo);
  const { ticket, outcome, stopped: stoppedChecking, check } = status;
  // "Held for you" ends when the gift is collected from the email or the host releases the spot, both away from this
  // page. The ticket is read once when the guest comes back, no more often than for a receipt, and what it says then counts.
  useEffect(() => {
    if (!spotSaved || !ticket) return;
    if (ticket.readAt > spotSaved.at && !ticket.reserved && ticket.status !== 'RESERVED') return setSpotSaved(null);
    const cameBack = () => {
      if (Date.now() - Math.max(ticket.readAt, spotSaved.at) >= TICKET_RECEIPT_POLL.fastMs) check();
    };
    window.addEventListener('focus', cameBack);
    document.addEventListener('visibilitychange', cameBack);
    return () => {
      window.removeEventListener('focus', cameBack);
      document.removeEventListener('visibilitychange', cameBack);
    };
  }, [spotSaved, ticket, check]);
  const checkLater = stoppedChecking ? CHECK_LATER : null;
  const home = <HomeButton onClick={() => navigate('/')} />;

  if (!code) {
    return (
      <GuestNotice tone="error" tag="SORRY" title="No ticket in this link">
        <p data-testid="claim-error" className="nv-guest-text">
          This link has no ticket code. Scan the QR code again.
        </p>
        {home}
      </GuestNotice>
    );
  }
  if (!ticket) {
    if (!status.error && !status.checkWait && !attempt && status.active) return <GuestLoading label="Loading your ticket…" />;
    if (status.pending || !status.active || (attempt && !status.error)) {
      return (
        <GuestNotice tone="info" tag="CHECK" title={attempt ? 'Checking your payment' : 'Checking your ticket'} testId="claim-recovering">
          {attempt && <p>We’ll verify the payment without submitting this claim again.</p>}
          <CheckPayment status={status} />
          {home}
        </GuestNotice>
      );
    }
    return (
      <GuestNotice tone="error" tag="SORRY" title="We could not open this ticket">
        <p data-testid="claim-error" role="alert" className="nv-guest-text">
          {errorText(status.error)}
        </p>
        {errorCode(status.error) === 'code_not_found' ? (
          <>
            {/* Back to where a code is typed, with what was typed there, or with the code of this link. */}
            <button type="button" className="nv-button" onClick={() => navigate('/open', { state: { typed: state?.typed ?? code } })}>
              Try again
            </button>
            <HomeButton secondary onClick={() => navigate('/')} />
          </>
        ) : (
          home
        )}
      </GuestNotice>
    );
  }

  const amount = trimDecimal(ticket.amount);
  // For the browser that collected this ticket, once it is paid; nothing in any other.
  const thanks = <EventThanks credential={code} payout={ticket.payout} eventName={ticket.eventName} gift={ticket} />;

  // The refusal spoke for one attempt. Whether the gift is still there is known only from a read of the ticket that
  // began after it; until one succeeds the page offers "Check again", never another confirmation.
  const unverified = refusedAt !== null && ticket.readAt < refusedAt;
  const claim = async (wallet: string, receiveAsset: ReceiveAsset, shownMinReceiveAtomic?: string, shownUsdcIssuer?: string) => {
    if (claimingRef.current || retrySeconds > 0 || status.checkWait > 0 || unverified) return;
    if (!status.active) {
      setClaimError('You’re offline. Nothing was submitted. Reconnect and confirm again.');
      return;
    }
    claimingRef.current = true;
    setClaimError(null);
    let proof = ticket.ticketProof;
    if (status.checking || needsFreshProof(ticket)) {
      setCheckingTicket(true);
      const refreshed = await status.refreshForClaim();
      setCheckingTicket(false);
      if (!refreshed || !sameOffer(ticket, refreshed)) {
        claimingRef.current = false;
        setClaimError(refreshed
          ? 'The ticket changed. Nothing was submitted. Review the updated details before confirming.'
          : 'We couldn’t verify this ticket. Nothing was submitted. Check your connection and confirm again.');
        return;
      }
      proof = refreshed.ticketProof;
    }
    setClaiming(true);
    // Carry what this tab already knows: an earlier claim here may still commit after this one is refused.
    const previous = attempt;
    const submitted = beginAttempt(key, wallet, previous);
    // Persist the destination fingerprint before the request can leave this page.
    saveAttempt(key, submitted);
    try {
      const result = await claimTicket(code, wallet, receiveAsset, proof, shownMinReceiveAtomic, shownUsdcIssuer);
      if (result?.success !== true) throw new Error('Could not read the claim response.');
      storeEventReplyKey(code, result.eventReplyKey); // stays in this browser: never in an address, never in a log
      setRequested({ asset: result.receiveAsset ?? receiveAsset, minReceiveAtomic: result.minReceiveAtomic });
      setClaimedTo(wallet);
      setAttempt(submitted);
      status.check();
    } catch (err) {
      claimingRef.current = false;
      const reason = errorCode(err) ?? '';
      const refused = !uncertainClaim(err);
      const outcome = { ...submitted, refused };
      if (refused) saveAttempt(key, outcome);
      if (err instanceof ApiError && err.status === 429) {
        const deadline = err.retryAt ?? Date.now() + 60_000;
        saveRetryAt(key, deadline);
        setRetryAt(deadline);
        setConnectionLimit(reason === 'claim_rate_limited' && err.message.startsWith('Too many claim attempts on this network.'));
        setAttempt(previous);
      } else if (TICKET_TAKEN.has(reason) || !refused) {
        setAttempt(outcome);
        status.check(); // Only read the ticket, even when the POST response was lost.
      } else {
        setAttempt(previous);
        setClaimError(errorText(err));
        if (NO_GIFT.has(reason)) status.check();
        if (USDC_REFUSALS.has(reason)) setUsdcRefusals((n) => n + 1);
        if (USDC_REQUOTES.has(reason)) {
          setUsdcRequotes((n) => n + 1);
          // The refusal speaks for this attempt only. Another tab, or an earlier attempt whose answer was lost,
          // may have used the ticket meanwhile: read it again before anything else is offered.
          setRefusedAt(Date.now());
          status.check();
        }
        if (ADDRESS_REFUSALS.has(reason)) setRefusedAddress(wallet);
      }
    } finally {
      setClaiming(false);
    }
  };

  const saveSpot = async (email: string) => {
    try {
      const { expiresAt, opensAt } = await saveMySpot({ projectId: ticket.projectId ?? '', code, email }, ticket.ticketProof);
      setSpotSaved({ email, expiresAt, opensAt, at: Date.now() });
    } catch (err) {
      const reason = errorCode(err) ?? '';
      const unclear = isUnexplained(err);
      if (unclear || TICKET_TAKEN.has(reason) || NO_GIFT.has(reason)) status.check();
      throw unclear ? new Error(SPOT_UNCLEAR) : err;
    }
  };

  if (spotSaved) {
    return (
      <GuestNotice tone="pass" tag="PASS" title="Spot saved!" testId="spot-saved">
        <p className="nv-guest-text">
          This ticket is now held for you. A Claim Pass was sent to{' '}
          <strong className="break-all nv-guest-strong">{spotSaved.email}</strong>.
        </p>
        <LocalMailNote />
        <p className="nv-guest-box is-info">
          Use the link in that email to claim your{' '}
          <strong>
            {amount} {ticket.assetCode}
          </strong>
          {spotSaved.opensAt && ` from ${formatDateTime(spotSaved.opensAt)}${spotSaved.expiresAt ? ', and' : ''}`}
          {spotSaved.expiresAt ? ` before ${formatDateTime(spotSaved.expiresAt)}.` : '.'}
        </p>
        {home}
      </GuestNotice>
    );
  }

  if (outcome === 'checking') {
    return (
      <DirectGift gift={ticket} sender={ticket.eventName} submitted status="Checking your payment">
        <div className="nv-ticket-result nv-guest-stack" data-testid="claim-recovering">
          <p role="status" className="nv-guest-box is-info">
            We haven’t verified this claim yet. Please don’t submit it again.{' '}
            {stoppedChecking ? CHECK_LATER : 'You can check here or reopen this ticket later.'}
          </p>
          <CheckPayment status={status} />
          {home}
        </div>
      </DirectGift>
    );
  }

  if (outcome === 'accepted' || outcome === 'matched') {
    return (
      <DirectGift gift={ticket} sender={ticket.eventName} submitted status={paymentTitle(ticket)}>
        <div data-testid="claim-success" className="nv-ticket-result nv-guest-stack">
          {!claimedTo && (
            <p data-testid="ticket-used" className="nv-guest-hint">
              {ticket.payout?.status === 'confirmed' && ticket.payout.txHash
                ? 'This gift was collected with a wallet entered on this device.'
                : 'This ticket was used with a wallet entered on this device.'}{' '}
              Each ticket works only once.
            </p>
          )}
          <PayoutReceipt
            payout={ticket.payout}
            amount={amount}
            assetCode={ticket.assetCode}
            destination={claimedTo}
            requested={requested}
            network={ticket.network}
            neutral={!claimedTo}
            securedTicket
            checkLater={checkLater}
          />
          {(status.pending || ticket.payout?.status === 'failed') && <CheckPayment status={status} />}
          <ReceiptHomeButton payout={ticket.payout} onClick={() => navigate('/')} />
          {thanks}
        </div>
      </DirectGift>
    );
  }

  if (ticket.status === 'USED') {
    const other = outcome === 'other' || checkingTicket || !!claimError || (outcome !== 'shared' && retrySeconds > 0);
    return (
      <GuestNotice tone="warn" tag="USED" title="This ticket has been used" testId="ticket-used">
        <p className="nv-guest-text">
          {other ? 'This ticket was already claimed. We can’t verify a payment to your wallet.' : 'This ticket was already claimed.'}
        </p>
        {!other && ticket.payout && (
          <PayoutReceipt
            payout={ticket.payout} amount={amount} assetCode={ticket.assetCode}
            checkLater={checkLater} network={ticket.network} neutral
          />
        )}
        {!other && (status.pending || ticket.payout?.status === 'failed') && <CheckPayment status={status} />}
        {home}
        {!other && thanks}
      </GuestNotice>
    );
  }

  if (ticket.reserved || ticket.status === 'RESERVED') {
    return (
      <GuestNotice tone="pass" tag="HELD" title="This ticket is on hold" testId="ticket-reserved">
        <p className="nv-guest-text">
          It is held for a guest who saved their spot, and can be claimed only from the link in their email. If that was you, open
          the link in your email.
        </p>
        {home}
      </GuestNotice>
    );
  }

  if (!ticket.active) {
    const closed = closedWords(ticket);
    return (
      <GuestNotice tone="warn" tag="TIME" title={closed.title}>
        <p className="nv-guest-text">{closed.text}</p>
        {home}
      </GuestNotice>
    );
  }

  if (ticket.giftFree === false && !claiming && !checkingTicket) {
    return (
      <GuestNotice tone="warn" tag="WAIT" title="No gift is free right now" testId="ticket-no-gift">
        <NoGiftFree
          ticket={ticket}
          status={status}
          onLook={() => {
            setClaimError(null);
            status.check();
          }}
        />
      </GuestNotice>
    );
  }

  return (
    <DirectGift gift={ticket} sender={ticket.eventName}>
      <NewWalletNote amount={amount} assetCode={ticket.assetCode} minAtomic={ticket.newWalletMinAtomic} />
      {outcome === 'available' && (
        <p role="status" className="nv-guest-box is-info">
          The latest check shows this ticket is still available. We haven’t verified a payment. Check your wallet before trying again.
        </p>
      )}
      <WalletAddressStep
        amount={amount}
        assetCode={ticket.assetCode}
        gift={{ code, ticketProof: ticket.ticketProof, usdcPayouts: ticket.usdcPayouts }}
        busy={claiming}
        checkingTicket={checkingTicket || unverified}
        checkingLabel={unverified && !status.checking ? 'Check the ticket first' : undefined}
        retrySeconds={Math.max(retrySeconds, status.checkWait)}
        waitReason={retrySeconds > 0 ? (connectionLimit ? 'connection' : 'claim') : 'check'}
        error={status.checkWait ? null : claimError}
        resetAssetSignal={usdcRefusals}
        requoteSignal={usdcRequotes}
        refusedAddress={refusedAddress}
        confirmLabel={`Claim ${amount} ${ticket.assetCode}`}
        onConfirm={claim}
        reservation={!claiming && !checkingTicket && !unverified && ticket.windowStatus === 'active' && ticket.projectId && (
          <SaveMySpot amount={amount} assetCode={ticket.assetCode} onOpen={() => setClaimError(null)} onSave={saveSpot} />
        )}
      >
        {unverified && !status.checking && (
          <div className="nv-guest-stack is-tight">
            <p data-testid="claim-recheck-note" role="status" className="nv-guest-hint">
              We could not read this ticket again after that answer. Check again: that only looks, it claims nothing.
            </p>
            <button type="button" data-testid="claim-check" onClick={status.check} disabled={!status.active || status.checkWait > 0} className="nv-button secondary">
              Check again
            </button>
          </div>
        )}
      </WalletAddressStep>
    </DirectGift>
  );
}
