import { useEffect, useRef, useState } from 'react';
import { Wallet } from 'lucide-react';
import type { Funding } from '@/api/funding.api';
import { isNotEnoughXlm, PAY_AGAIN_NOTE, preparedEarlier, UNRESOLVED_PAYMENT, useEventDeposit, type DepositStage } from '@/components/studio/useEventDeposit';
import { readPendingDeposit } from '@/components/studio/pendingDeposit';
import { depositNoteWaiting } from '@/components/studio/reservationKey';
import { useAura } from '@/hooks/useAura';
import { headerSignInError } from '@/lib/identitySignIn';
import { formatXlm } from '@/lib/stellarAmount';
import { useSessionWallet } from '@/lib/walletScope';

const STAGE_TEXT: Record<Exclude<DepositStage, 'idle'>, (due: string) => string> = {
  checking: () => 'Checking Stellar for an earlier payment for this gift…',
  connecting: () => 'Opening your wallet…',
  approving: (due) => `Approve ${due} in your wallet…`,
  confirming: () => 'Checking your payment with NovaGift before it is sent…',
  submitting: () => 'Sending your payment to Stellar…',
  verifying: () => 'Confirming your payment on Stellar…',
};

/**
 * The sign-in ended during a payment, and this step has no page around it that signs in again (a Studio page has).
 * The header's own sign-in, offered here. Once there is a session, from here or from the header, the step is told.
 */
function SignInAgain({ onSignedIn }: { onSignedIn: () => void }) {
  const { signIn } = useAura();
  const signedIn = useSessionWallet() !== null;
  const [signingIn, setSigningIn] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const tell = useRef(onSignedIn);
  useEffect(() => {
    tell.current = onSignedIn;
  });
  useEffect(() => {
    if (signedIn) tell.current();
  }, [signedIn]);
  const press = async () => {
    setSigningIn(true);
    setFailed(null);
    try {
      await signIn();
    } catch (error) {
      setFailed(headerSignInError(error));
    } finally {
      setSigningIn(false);
    }
  };
  return (
    <>
      {failed && (
        <p role="alert" data-testid="gift-pay-sign-in-error">
          {failed}
        </p>
      )}
      <button type="button" className="nv-button" data-testid="gift-pay-sign-in" disabled={signingIn} onClick={press}>
        {signingIn ? 'Signing in…' : 'Sign in again'}
      </button>
    </>
  );
}

type Props = {
  projectId: string;
  funding: Funding;
  ownerWallet: string | null;
  /**
   * Ask the wallet straight away: only as the continuation of the sender's own click, once. It is
   * used up when this step first appears, even when a payment is already pending or unresolved.
   */
  autoStart: boolean;
  /** Called when this step has used up the auto-start, so a later mount never asks the wallet by itself. */
  onAutoStartUsed?: () => void;
  /** The deposit was recorded; receives the funding from the deposit answer. */
  onPaid: (funding?: Funding) => void;
  /** The sender chose Pay again (the earlier payment is set aside, and may still have left the wallet). */
  onPayAgain?: () => void;
  /** Back to the form for another amount. Offered when the wallet holds too little, and with `changeAsked` after a refused try of it. */
  onChangeAmount?: () => void;
  changeAsked?: boolean;
};

/**
 * Step 1 of sending a gift: one wallet payment into the gift's funding, with
 * the same states and the same double-payment lock as funding a Studio project
 * (a payment whose outcome is unknown blocks paying again, also after a reload).
 */
export function GiftPayment({ projectId, funding, ownerWallet, autoStart, onAutoStartUsed, onPaid, onPayAgain, onChangeAmount, changeAsked }: Props) {
  // Read before the hook below takes the note to show it: an approved payment was not sent, and the sender is to read that.
  const [noteWaiting] = useState(() => depositNoteWaiting(projectId, ownerWallet ?? ''));
  const deposit = useEventDeposit(projectId, funding, ownerWallet, onPaid, 'gift');
  const due = formatXlm(funding.deposit?.amountDueAtomic ?? funding.shortfallAtomic);
  const { stage, pending } = deposit;

  const pay = useRef(deposit.payWithWallet);
  useEffect(() => {
    pay.current = deposit.payWithWallet;
  });
  // At most once per mount, and only when this step appears: a payment already held (pending or
  // unresolved) uses the auto-start up for good, so nothing later (a lock released, a deadline
  // passed) can open the wallet without a click.
  const started = useRef(false);
  const used = useRef(onAutoStartUsed);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!autoStart) return;
    used.current?.();
    // Nor over the note that an approved payment was not sent: the sender reads it first, and presses.
    if (!readPendingDeposit(projectId) && !noteWaiting) void pay.current();
  }, [autoStart, projectId, noteWaiting]);

  return (
    <div className="nv-gift-pay" data-testid="gift-pay-step">
      {stage !== 'idle' && (
        <p role="status" data-testid="gift-pay-status">
          {STAGE_TEXT[stage](due)}
        </p>
      )}
      {deposit.error && (
        <p role="alert" data-testid="gift-pay-error">
          {deposit.error}
        </p>
      )}
      {deposit.signInEnded && <SignInAgain onSignedIn={deposit.signedInAgain} />}
      {deposit.notice && (
        <p role="status" data-testid="gift-pay-notice">
          {deposit.notice.text}
        </p>
      )}
      {pending && deposit.unresolved ? (
        <>
          <p data-testid="gift-pay-unresolved">
            {UNRESOLVED_PAYMENT} Transaction <span className="nv-mono">{pending.hash}</span>
          </p>
          <button type="button" className="nv-button" data-testid="gift-pay-check" disabled={stage !== 'idle'} onClick={deposit.checkAgain}>
            Check again
          </button>
          <p className="nv-muted">{PAY_AGAIN_NOTE}</p>
          <button type="button" className="nv-link" data-testid="gift-pay-again"
            disabled={stage !== 'idle'}
            onClick={() => {
              onPayAgain?.();
              void deposit.payAgain();
            }}
          >
            Pay again
          </button>
        </>
      ) : pending ? (
        <>
          <p className="nv-muted" data-testid="gift-pay-pending">
            Your payment is being confirmed on Stellar, so your wallet will not be asked to pay again. NovaGift keeps
            checking by itself. Transaction <span className="nv-mono">{pending.hash}</span>
          </p>
          <button type="button" className="nv-button" data-testid="gift-pay-check" disabled={stage !== 'idle'} onClick={deposit.checkAgain}>
            Check again
          </button>
        </>
      ) : (
        <>
          <button type="button" className="nv-button" data-testid="gift-pay" disabled={stage !== 'idle' || deposit.ended} onClick={deposit.payWithWallet}>
            <Wallet size={16} />
            Approve {due} in your wallet
          </button>
          {onChangeAmount && (changeAsked || (deposit.error && isNotEnoughXlm(deposit.error))) && (
            <button type="button" className="nv-button secondary" data-testid="gift-change-amount" disabled={stage !== 'idle'} onClick={onChangeAmount}>
              Change the amount
            </button>
          )}
          {/* Prepared in this tab before the page was loaded again: why Check again is here. */}
          {deposit.standing?.earlier && stage === 'idle' && !deposit.error && (
            <p className="nv-muted" data-testid="gift-pay-earlier">
              {preparedEarlier('gift', deposit.standing)}
            </p>
          )}
          {/* NovaGift could not finish its look for an earlier payment, or is still reading the wallet's history: Check again asks it once more, never the wallet. */}
          {deposit.earlierPaymentUnknown && (
            <button type="button" className="nv-link" data-testid="gift-pay-recheck" disabled={stage !== 'idle'} onClick={deposit.checkEarlierPayment}>
              Check again
            </button>
          )}
        </>
      )}
    </div>
  );
}
