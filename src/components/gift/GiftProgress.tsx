import { useQuery } from '@tanstack/react-query';
import { fetchPayouts } from '@/api/funding.api';
import { useAppSettings } from '@/hooks/useAppSettings';
import { allRequestedBack, refundStatus } from '@/lib/refundStatus';
import { useEffect, useState, type ReactNode } from 'react';
import { Check, ExternalLink, Mail, Wallet } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { GiftDraft } from '@/lib/giftDraft';
import { receiptFreshMs } from '@/lib/formatTime';
import { LOCAL_MAIL } from '@/lib/ledgerName';
import { formatXlm, xlmToStroops } from '@/lib/stellarAmount';
import { label } from './editions';
import { GiftPayment } from './GiftPayment';
import './send.css';
import { preparedFor, recipientsText, type useSendGift } from '@/hooks/useSendGift';
import { isBoundTo, recipientLabel } from '@/lib/boundGift';
import { BoundGiftInvitation } from '@/components/boundGift/BoundGiftInvitation';

type Sender = ReturnType<typeof useSendGift>;

function expiryText(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' });
}

function StepRow({ n, icon, title, state }: { n: number; icon: ReactNode; title: string; state: 'todo' | 'active' | 'done' }) {
  return (
    <li className="nv-gift-step" data-state={state} data-testid={`gift-step-${n}`}>
      <span aria-hidden="true">{state === 'done' ? <Check size={15} /> : icon}</span>
      <span>
        {n}. {title}
        {state === 'done' && <span className="sr-only"> (done)</span>}
      </span>
    </li>
  );
}

function GiftRefund({ draft, requested }: { draft: GiftDraft; requested: string }) {
  const { network } = useAppSettings();
  const { data } = useQuery({
    queryKey: ['gift-refund', draft.owner, draft.projectId, requested],
    queryFn: () => fetchPayouts(draft.projectId!),
    enabled: !!draft.projectId,
    retry: false,
    refetchInterval: query => query.state.data?.some(p => p.kind === 'REFUND' && (p.status === 'queued' || p.status === 'submitted')) ? 5000 : false,
  });
  return (
    <p data-testid="gift-taken-back" role="status">
      {refundStatus(requested, data, network)} Nothing was sent. Start a new gift or open this one in Studio.
    </p>
  );
}

/**
 * A started gift: its two steps (pay, then email), the running step, a
 * recoverable error, and once emailed what was sent, to whom and until when.
 */
export function GiftProgress({ sender, draft, onContinue, continueDisabled, continueLabel, continueWhy, localMail = false }: {
  sender: Sender; draft: GiftDraft; onContinue: () => void; continueDisabled?: boolean; continueLabel?: string;
  /** Why the gift cannot go on as it is, for above its disabled button. */
  continueWhy?: ReactNode;
  /** The server says that this is the local simulation, whose emails reach nobody. */
  localMail?: boolean;
}) {
  const { phase, funding, error } = sender;
  const amount = formatXlm(xlmToStroops(draft.amount));
  const funded = !!funding?.isFullyFunded || phase === 'sent';
  const remainingDeposit = funding ? BigInt(funding.fundedAtomic) - BigInt(funding.refundedAtomic) : 0n;
  // Step 1 reads as done only when what was paid covers the gift as it reads now, whatever amount the ledger was
  // last prepared for (a smaller one can still say "fully funded", a larger one that something is due).
  const paidInFull = phase === 'sent' || remainingDeposit >= xlmToStroops(draft.amount);
  const studio = draft.projectId ? `/studio/projects/${draft.projectId}` : null;
  // Part of the gift is already paid (its amount was raised in Studio after funding): step 1 names the rest
  // still due, the same amount the payment button and the wallet will show, never the whole gift again.
  // The server's amount due once funding is prepared for the new amount; before that, the gift minus what was paid.
  const serverDue = funding && preparedFor(funding, draft) ? BigInt(funding.deposit?.amountDueAtomic ?? funding.shortfallAtomic ?? '0') : 0n;
  const rest = serverDue > 0n ? serverDue : xlmToStroops(draft.amount) - remainingDeposit;
  const partPaid = !!funding && !paidInFull && remainingDeposit > 0n && rest > 0n;
  // Approval is asked only for a rest that is known. Until the money of a saved gift is read (after a reload, or while a
  // retry reads it again), and while a payment for it is being checked, the gift may already be paid.
  const checking = sender.paymentPending || (phase === 'working' && !sender.moneyKnown);
  const payTitle = paidInFull ? `Pay for the gift: ${amount} is covered`
    : checking ? `Pay for the gift: checking whether ${amount} is already paid`
    : !sender.moneyKnown ? `Pay for the gift: ${amount}, unless it is already paid`
    : partPaid ? `Pay for the gift: approve the remaining ${formatXlm(rest)} in your wallet` : `Pay for the gift: approve ${amount} in your wallet`;
  // A gift to a wallet (feature 04) is not emailed: it is named by its wallet, and its last step is the invitation.
  const bound = isBoundTo(draft);
  const to = recipientLabel(draft);
  // A gift to a wallet can be refused when it is sent although it is paid for (the wallet left the ledger, or cannot
  // take the payment). It must never be a dead end (hands-on review, D1): the sender is told where the money is and
  // given the two ways on. And money taken back in Studio is not a part payment: the ledger still counts the deposit
  // as received and the whole amount as due again, which the pay step would read as "approve the remaining".
  const takenBack = allRequestedBack(funding);
  const kept = sender.startOverRefused && phase !== 'working';
  // What was paid is named whole, and what it is more than the gift costs by itself.
  const over = remainingDeposit - xlmToStroops(draft.amount);
  const paidUnsent = bound && phase === 'resume' && !!funding && funding.isFullyFunded && BigInt(funding.availableAtomic) > 0n;

  // A send receipt isn't a live claim tracker. Retire the instructions without polling the project, at the expiry at the latest.
  const [aged, setAged] = useState(false);
  const expiresAt = draft.sent?.expiresAt;
  useEffect(() => {
    if (phase !== 'sent' || bound) return;
    const timer = setTimeout(() => setAged(true), receiptFreshMs(expiresAt, Date.now()));
    return () => clearTimeout(timer);
  }, [phase, bound, expiresAt]);
  const current = !draft.sent?.status && !aged;
  const extra = phase === 'sent' && !draft.sentTo && funding && BigInt(funding.excessAtomic) > 0n && (
    <p className="nv-muted" data-testid="gift-sent-extra">
      You paid {formatXlm(funding.excessAtomic)} more than this gift&apos;s amount. The extra stays with this gift in Studio, where you can take it back.
    </p>
  );

  if (draft.sendPending) {
    return (
      <section className="nv-panel nv-form" aria-live="polite" data-testid="gift-send-unknown">
        {sender.step ? <p role="status" data-testid="gift-status">{sender.step}</p> : (
          <>
            <p>We don’t know yet whether this gift was sent. Find out here before you start another one.</p>
            {error && <p role="alert" data-testid="gift-error">{error}</p>}
            <button type="button" className="nv-button" data-testid="gift-check-send" onClick={sender.checkAgain}>
              Check again
            </button>
            <p className="nv-muted">It can go out only once: if the first try went through, sending it again sends nothing new.</p>
            <button type="button" className="nv-button secondary" data-testid="gift-send-again" onClick={sender.sendAgain}>
              Send this gift again
            </button>
            {studio && <Link className="nv-button secondary" to={studio} data-testid="gift-paid-studio">Open this gift in Studio</Link>}
          </>
        )}
      </section>
    );
  }

  if (phase === 'sent' && bound && !draft.sentTo) {
    // Decided by the gift itself, never by the settings: a gift that exists keeps its invitation step.
    return (
      <BoundGiftInvitation
        projectId={draft.projectId}
        wallet={draft.wallet as string}
        label={to}
        amount={amount}
        designName={label(draft.presentation).name}
        studio={studio}
        extra={extra}
        onAnother={sender.reset}
      />
    );
  }

  if (phase === 'sent') {
    return (
      <section className="nv-panel nv-form" aria-live="polite" data-testid="gift-sent">
        <h2>{draft.sentTo ? 'Gift sent' : 'Gift emailed'}</h2>
        {!draft.sentTo ? (
          <p>
            <strong>{amount}</strong> in {label(draft.presentation).name} {current ? 'is on its way to' : 'was emailed to'} <strong>{draft.email}</strong>.
            {draft.sent?.status === 'expired' && ' The link expired without a claim.'}
            {draft.sent?.status === 'opened' && ' The gift was claimed.'}
            {!current && ' Check the latest status in Studio.'}
          </p>
        ) : draft.sentTo.length ? (
          // Changed and sent from Studio: what the server emailed, never this page's draft.
          <p data-testid="gift-sent-to">
            This gift was sent from Studio to {draft.sentTo.length} {draft.sentTo.length === 1 ? 'recipient' : 'recipients'}:{' '}
            {recipientsText(draft.sentTo)}. Design: {label(draft.presentation).name}.
          </p>
        ) : (
          <p data-testid="gift-sent-to">This gift was sent. Its details are in Studio.</p>
        )}
        {/* Some languages end the time with a full stop ("11:35 p.m." in Canadian English): the sentence does not add a second one. */}
        {!draft.sentTo && current && draft.sent?.expiresAt && <p className="nv-muted">The link expires {expiryText(draft.sent.expiresAt).replace(/\.$/, '')}. If the gift is not collected by then, it does not come back to you by itself: you take it back in Studio.</p>}
        {!draft.sentTo && current && <p className="nv-muted">They open the link in the email and enter a Stellar wallet address to collect it.</p>}
        {!draft.sentTo && localMail && <p className="nv-muted" data-testid="gift-sent-local">{LOCAL_MAIL}</p>}
        {extra}
        {!draft.sentTo && draft.paidAgain && (
          <p className="nv-muted" data-testid="gift-sent-paid-again">
            If your wallet shows that the earlier payment also left your account, you can find it from this gift&apos;s page in Studio and take
            it back.
          </p>
        )}
        {studio && (
          <Link className="nv-button secondary" to={studio} data-testid="gift-studio-link">
            Watch it in Studio <ExternalLink size={15} />
          </Link>
        )}
        <button type="button" className="nv-link" onClick={sender.reset}>
          Send another gift
        </button>
      </section>
    );
  }

  // Changed in Studio since this page showed it: say how it reads now, and wait for the sender's choice.
  if (phase === 'changed' && sender.changed) {
    const one = sender.changed.length === 1;
    // A wallet is confirmed where it is entered, so a gift bound to one (here or in Studio) is finished in Studio.
    const single = one && !takenBack && !bound && !sender.changed[0].wallet;
    // True about money: funds already recorded, or a payment still being checked, change what may be said and offered.
    const held = sender.paymentPending;
    const paid = sender.changedPaidAtomic;
    const notice = [
      sender.changed.length === 0
        ? 'The recipient was removed from this gift in Studio.'
        : one
          ? `It now reads ${recipientsText(sender.changed)}.`
          : `It now has ${sender.changed.length} recipients: ${recipientsText(sender.changed)}.`,
      // A wallet can submit a signed payment independently. Only the project's record is known here.
      takenBack ? '' : held ? 'Nothing was sent.' : paid
        ? 'No further payment is recorded for this gift, and nothing was sent.'
        : 'No payment is recorded for this gift, and nothing was sent.',
      paid ? `The ${formatXlm(paid)} already paid stays with this gift in Studio, where you can finish it or take it back.` : '',
      held ? 'A payment for this gift is still being checked, so a new gift cannot be started until it is settled.' : '',
      single || takenBack ? '' : held ? 'Finish it in Studio.' : 'Finish it in Studio, or start a new gift.',
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <section className="nv-panel nv-form" aria-live="polite" data-testid="gift-changed">
        <h2>This gift was changed in Studio</h2>
        <p role="alert" data-testid="gift-changed-notice">
          {notice}
        </p>
        {takenBack && funding && <GiftRefund draft={draft} requested={funding.refundedAtomic} />}
        {studio && (
          <p className="nv-muted" data-testid="gift-changed-studio">
            {held ? 'Check the payment and finish this gift under ' : 'The changed gift stays under '}
            <Link to={studio}>Studio projects</Link>.
          </p>
        )}
        <div className="nv-actions">
          {single && (
            <button type="button" className="nv-button" data-testid="gift-use-studio-version" onClick={sender.takeStudioVersion}>
              Continue with the Studio version
            </button>
          )}
          {!held && (
            <button type="button" className="nv-link" data-testid="gift-start-new" onClick={sender.startNewGift}>
              Start a new gift
            </button>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="nv-panel nv-form" aria-live="polite" data-testid="gift-progress">
      <h2>{takenBack ? `Gift of ${amount} for ${to}` : `Sending ${amount} to ${to}`}</h2>
      <ol className="nv-gift-steps">
        <StepRow
          n={1}
          icon={<Wallet size={15} />}
          title={takenBack ? 'Refund requested' : payTitle}
          state={paidInFull ? 'done' : phase === 'paying' && !takenBack ? 'active' : 'todo'}
        />
        {/* Named as what is still to do. Money that goes back is not sent to anyone. */}
        {!takenBack && <StepRow n={2} icon={<Mail size={15} />} title={bound ? `Create the invitation for ${to}` : `Email the gift to ${draft.email}`} state={paidInFull && phase === 'working' ? 'active' : 'todo'} />}
      </ol>
      {sender.step && (
        <p role="status" data-testid="gift-status">
          {sender.step}
        </p>
      )}
      {phase === 'paying' && funding && draft.projectId && !takenBack && (
        <GiftPayment
          key={draft.projectId}
          projectId={draft.projectId}
          funding={funding}
          ownerWallet={sender.ownerWallet}
          autoStart={sender.autoPay}
          onAutoStartUsed={sender.autoPayUsed}
          onPayAgain={sender.markPaidAgain}
          onPaid={sender.paid}
          onChangeAmount={!sender.paymentPending && BigInt(funding.fundedAtomic) === 0n ? () => void sender.changeAmount() : undefined}
          changeAsked={kept}
        />
      )}
      {error && (
        <p role="alert" data-testid="gift-error">
          {error}
        </p>
      )}
      {phase === 'resume' && funded && (
        <p data-testid="gift-review-words">
          Message: {draft.note || 'None'} · Signed: {draft.senderName || 'None'} · Design: {label(draft.presentation).name}
        </p>
      )}
      {paidUnsent && funding && (
        <p data-testid="gift-paid-unsent">
          The {formatXlm(remainingDeposit)} you paid is with this gift in Studio{over > 0n && `, ${formatXlm(over)} more than its amount`}. It was not sent and is not held for anyone. Finish this gift in
          Studio, where you can change it or take the money back, or start a new gift: this one stays in Studio.
        </p>
      )}
      {phase === 'resume' && !takenBack && continueWhy && <div className="nv-lock" data-testid="gift-continue-why">{continueWhy}</div>}
      {phase === 'resume' && !takenBack && (
        <div className="nv-actions">
          <button type="button" className="nv-button" data-testid="gift-continue" disabled={continueDisabled} onClick={onContinue}>
            {continueLabel ?? (error ? 'Try again' : 'Continue sending')}
          </button>
          {!funded && !sender.paymentPending && (
            <button type="button" className="nv-link" data-testid="gift-start-over" onClick={() => void sender.startOver()}>
              Start over
            </button>
          )}
        </div>
      )}
      {takenBack && funding && phase !== 'working' && (
        <GiftRefund draft={draft} requested={funding.refundedAtomic} />
      )}
      {(kept || paidUnsent || (takenBack && phase !== 'working')) && (
        <div className="nv-actions">
          {studio && (
            <Link className="nv-button secondary" to={studio} data-testid="gift-paid-studio">
              {takenBack || kept ? 'Open this gift in Studio' : 'Finish this gift in Studio'} <ExternalLink size={15} />
            </Link>
          )}
          {/* Never while a payment for this gift is still being checked: the same rule as Start over. */}
          {!sender.paymentPending && (
            <button type="button" className="nv-link" data-testid="gift-start-new" onClick={sender.startNewGift}>
              Start a new gift
            </button>
          )}
        </div>
      )}
      {studio && phase !== 'working' && !kept && !paidUnsent && !takenBack && (
        <p className="nv-muted">
          Nothing is lost if you stop here: this gift is saved under <Link to={studio}>Studio projects</Link>, where you can also finish it.
        </p>
      )}
    </section>
  );
}
