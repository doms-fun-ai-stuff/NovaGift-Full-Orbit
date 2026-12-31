/**
 * Option C on the funding panel: the choice between XLM and USDC on Stellar, and every state of the USDC
 * route (quote, first approval, checking, confirmed, resume, refusals, account changed).
 * Organizer only: nothing here is rendered on a guest page.
 *
 * The second approval is the ordinary deposit: Fund event and Resume funding press the deposit hook's own
 * payWithWallet, and what that payment is doing is shown by the funding card from the deposit hook's stage.
 *
 * There is no control that sells XLM for USDC anywhere in this file, on purpose.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import type { ConversionAttempt, PreviousConversion, readUsdcHistory } from '@/api/conversion.api';
import { CONVERSION_UNREADABLE } from '@/api/conversion.api';
import { formatDateTime } from '@/lib/formatTime';
import { TESTNET_PRICES } from '@/lib/ledgerName';
import { explorerTxUrl } from '@/lib/soroswap';
import { shortAddress } from '@/lib/stellarAddress';
import { formatAsset, formatXlm } from '@/lib/stellarAmount';
import { withStop } from '@/lib/formatTime';
import { walletNeverAsks } from '@/lib/wallet/walletNeverAsks';
import { GetTestUsdc } from './FundingWallet';
import { refusalOffersUsdc, testUsdcToBuy } from './testUsdc';
import type { DepositStage } from './useEventDeposit';
import { depositFailureText, formatRate, formatUsdc, type AskAgainTerms, type ConversionPhase, type FundingSource, type UsdcConversionState } from './useUsdcConversion';

const PRIMARY =
  'w-full sm:w-auto px-4 py-2.5 rounded-full text-sm font-semibold text-white shadow-lg bg-gradient-to-r from-cyan-500/80 to-teal-500/80 hover:from-cyan-400/90 hover:to-teal-400/90 disabled:opacity-50 disabled:cursor-not-allowed transition-all motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-600';
const SECONDARY =
  'w-full sm:w-auto px-4 py-2.5 rounded-full text-sm font-semibold border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-600';
const TEXT_BUTTON = 'underline font-medium text-left disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-600';
const AMBER = 'rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-3 text-sm text-amber-900 dark:text-amber-100 space-y-2';
const BOX = 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/40 p-3 space-y-3';

const PHASE_TEXT: Partial<Record<ConversionPhase, string>> = {
  account: 'Checking which account your wallet is using…',
  quoting: 'Getting a quote…',
  preparing: 'Preparing the conversion…',
  reading: 'Checking what is still due…',
};

const allowance = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const clockTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString() : null);

/** The two ways to pay. Native radio buttons: arrow keys move between them, Tab moves on. */
export function FundingSourceChoice({ source, onChoose, disabled }: { source: FundingSource; onChoose: (next: FundingSource) => void; disabled: boolean }) {
  const option = (value: FundingSource, label: string, hint: string) => (
    <label
      className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer ${
        source === value ? 'border-cyan-500 bg-cyan-50/60 dark:bg-cyan-900/20' : 'border-slate-200 dark:border-slate-700'
      } ${disabled ? 'opacity-60 cursor-not-allowed' : ''}`}
    >
      <input
        type="radio"
        name="funding-source"
        value={value}
        data-testid={`funding-source-${value.toLowerCase()}`}
        checked={source === value}
        disabled={disabled}
        onChange={() => onChoose(value)}
        className="mt-1 h-4 w-4 shrink-0 accent-cyan-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-600"
      />
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">{label}</span>
        <span className="block text-xs text-slate-600 dark:text-slate-400">{hint}</span>
      </span>
    </label>
  );
  return (
    <fieldset data-testid="usdc-source-choice" role="radiogroup" aria-label="Pay from" className="space-y-2">
      <legend className="text-sm font-medium text-slate-700 dark:text-slate-300">Pay from</legend>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {option('XLM', 'XLM', 'Your wallet pays in XLM. One approval.')}
        {option('USDC', 'USDC on Stellar', 'Convert USDC into exactly the XLM still needed, in your own wallet, then fund the event. Two approvals.')}
      </div>
    </fieldset>
  );
}

/** `amount`: a figure with its unit, which is never broken over two lines (the label beside it wraps instead). Not for a hash or a sentence. */
function Row({ label, value, testId, mono = false, amount = false }: { label: string; value: ReactNode; testId: string; mono?: boolean; amount?: boolean }) {
  return (
    <div data-testid={testId} className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-x-4 py-1.5">
      <dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt>
      <dd className={`text-sm font-medium text-slate-900 dark:text-slate-100 sm:text-right ${mono ? 'font-mono text-xs break-all' : amount ? 'whitespace-nowrap' : ''}`}>{value}</dd>
    </div>
  );
}

/** Said next to every price that comes from the simulated exchange. */
const sim = (simulated: boolean) => (simulated ? ' (simulated)' : '');

/**
 * Under every price of this route: which market it comes from, the simulated one or Stellar Testnet's, never both. undefined:
 * not known, and then neither is said. quote: also that the Swap page asks another market, where the build has that page.
 */
function MarketNote({ simulated, quote = false }: { simulated: boolean | undefined; quote?: boolean }) {
  if (simulated === undefined) return null;
  return (
    <p data-testid={simulated ? 'usdc-simulated' : 'usdc-testnet'} className="text-xs font-medium text-purple-800 dark:text-purple-300">
      {simulated ? 'Simulated prices: this is the local simulation, not a real market. These rates are made up for testing.' : TESTNET_PRICES}
      {quote && testUsdcToBuy(simulated) && ' The Swap page uses another test market, so its price may differ.'}
    </p>
  );
}

/** The heading of the current step. It takes the focus when a step replaces the one a press came from. */
function Heading({ children, focusRef }: { children: ReactNode; focusRef: React.RefObject<HTMLHeadingElement | null> }) {
  return (
    <h3 ref={focusRef} tabIndex={-1} data-testid="usdc-heading" className="text-base font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus-visible:underline">
      {children}
    </h3>
  );
}

const AMBER_BUTTON = 'px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 font-medium disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-600';

/**
 * A request the wallet declined or never answered can be made again while the transaction's time limit is
 * ahead, from the window that prepared it: the server checks everything again and hands out the same
 * transaction, so it can still happen only once. What the wallet will be asked for is said here, before the
 * press: what, how much at most, the fee and the time limit.
 */
function AskAgain({ terms, further, onAsk, disabled }: { terms: AskAgainTerms; further: { known: boolean; onKnown: (known: boolean) => void } | null; onAsk: () => void; disabled: boolean }) {
  const before = clockTime(terms.askBefore);
  return (
    <div data-testid="usdc-ask-again-box" className="space-y-2 border-t border-amber-200 dark:border-amber-800 pt-2">
      <p>
        Declined or closed your wallet&apos;s request by mistake? Ask my wallet again asks for the same conversion. It is one transaction, so it can happen only once
        however often you approve it. This is what your wallet will be asked to approve:
      </p>
      <dl data-testid="usdc-ask-again-terms" className="divide-y divide-amber-200 dark:divide-amber-800">
        <Row testId="usdc-again-receive" label="Convert USDC into, exactly" value={`${formatXlm(terms.destAtomic)}, into your own wallet`} />
        <Row amount testId="usdc-again-max" label={`Spend at most${sim(terms.simulated)}`} value={formatUsdc(terms.sendMaxAtomic)} />
        <Row amount testId="usdc-again-fee" label="Network fee, paid separately in XLM" value={`At most ${formatXlm(terms.networkFeeAtomic)}`} />
        <Row
          amount
          testId="usdc-again-deposit-fee"
          label="Estimated network fee of funding the event afterwards, paid separately in XLM. It is read again then and can differ."
          value={`about ${formatXlm(terms.depositNetworkFeeAtomic)}`}
        />
        <Row testId="usdc-again-until" label="Time limit" value={`Approve before ${withStop(before ?? '')} After that it can no longer happen.`} />
      </dl>
      <p>Refunds are paid in XLM.</p>
      {/* A further conversion: the same explicit choice as when it was asked for, before every asking of the wallet. */}
      {further && (
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            data-testid="usdc-again-acknowledge"
            checked={further.known}
            disabled={disabled}
            onChange={(event) => further.onKnown(event.target.checked)}
            className="mt-1 h-4 w-4 shrink-0 accent-cyan-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-600"
          />
          <span>I know that I already converted USDC for this event, and that this spends USDC once more.</span>
        </label>
      )}
      <button type="button" data-testid="usdc-ask-again" onClick={onAsk} disabled={disabled || (further !== null && !further.known)} className={AMBER_BUTTON}>
        Ask my wallet again
      </button>
    </div>
  );
}

/** The purchase already made for this event, wherever a further one can be approved. */
function FurtherConversion({ previous, simulated }: { previous: PreviousConversion; simulated: boolean }) {
  return (
    <p data-testid="usdc-previous" className="font-medium">
      You already converted {previous.actualSourceAtomic ? `${formatUsdc(previous.actualSourceAtomic)}${sim(simulated)}` : 'USDC'} into {formatXlm(previous.destAtomic)} for this event
      {previous.state === 'CONVERTED' ? ', and NovaGift has not recorded a payment to the event from it' : ''}. This is a further conversion: approving it spends USDC once more.
    </p>
  );
}

function Receipt({ attempt }: { attempt: ConversionAttempt }) {
  return (
    <>
      <dl className="divide-y divide-slate-200 dark:divide-slate-700">
        <Row amount testId="usdc-received" label="You received" value={formatXlm(attempt.destAtomic)} />
        {attempt.actualSourceAtomic && <Row amount testId="usdc-spent" label={`You spent${sim(attempt.simulated)}`} value={formatUsdc(attempt.actualSourceAtomic)} />}
        {attempt.feeChargedAtomic && <Row amount testId="usdc-fee-charged" label="Network fee charged, in XLM" value={formatXlm(attempt.feeChargedAtomic)} />}
        {attempt.txHash && <Row testId="usdc-tx" mono label={`Conversion transaction${attempt.ledger !== null ? ` · ledger ${attempt.ledger}` : ''}`} value={attempt.txHash} />}
      </dl>
      {/* The local simulation has no public explorer, so no link there: as for deposits. */}
      {attempt.txHash && !attempt.simulated && (
        <a data-testid="usdc-tx-link" href={explorerTxUrl(attempt.txHash)} target="_blank" rel="noreferrer" className="inline-block text-sm text-sky-600 hover:underline">
          View on Stellar Expert
        </a>
      )}
    </>
  );
}

/**
 * What this event was paid with from USDC. It stays on the card when the attempt has left it, also after a reload and after
 * the event has ended. Every figure is the server's: the XLM bought and the XLM deposited can differ, and neither is worked
 * out from the other here.
 */
export function UsdcHistory({ history }: { history: ReturnType<typeof readUsdcHistory> }) {
  if (history.unreadable) {
    return (
      <p data-testid="usdc-history-unreadable" className="text-sm text-slate-700 dark:text-slate-300">
        NovaGift could not read this event&apos;s record of payments from USDC.
      </p>
    );
  }
  if (history.payments.length === 0) return null;
  const transaction = (hash: string, simulated: boolean) =>
    simulated ? (
      <span className="font-mono text-xs text-slate-500">{shortAddress(hash, 6)}</span>
    ) : (
      <a href={explorerTxUrl(hash)} target="_blank" rel="noreferrer" className="font-mono text-xs text-sky-600 hover:underline">
        {shortAddress(hash, 6)}
      </a>
    );
  return (
    <ul data-testid="usdc-history" aria-label="Paid from USDC" className="space-y-3 text-sm">
      {history.payments.map((payment) => (
        <li key={payment.id} data-testid="usdc-history-item" className="space-y-1">
          <p className="text-slate-900 dark:text-slate-100">
            Paid from USDC: you spent {formatAsset(payment.actualSourceAtomic, 'USDC')}
            {sim(payment.simulated)} for {formatXlm(payment.destAtomic)}, and deposited {formatXlm(payment.deposit.amountAtomic)} for this event.
          </p>
          <p className="text-xs text-slate-500">{formatDateTime(payment.completedAt)}</p>
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
            <span>Conversion {transaction(payment.txHash, payment.simulated)}</span>
            <span>Deposit {transaction(payment.deposit.txHash, payment.simulated)}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}

type Props = {
  usdc: UsdcConversionState;
  /** A payment for this event is being made or confirmed by the deposit hook: no conversion may start beside it. */
  paused: boolean;
  /** What the deposit hook is doing right now: the second approval's stages are its own. */
  depositStage?: DepositStage;
};

/**
 * Everything of the USDC route below the choice. Renders nothing when XLM is selected and nothing is unresolved.
 */
export function UsdcConversionPanel({ usdc, paused, depositStage = 'idle' }: Props) {
  const directPaused = paused;
  const { view, phase, busy, quote, quoteExpired, secondsLeft, refusal, notice, conversion, due } = usdc;
  // No window of this wallet ever opens, and it shows nothing: no sentence below may have a person wait for one or look there.
  const byItself = walletNeverAsks();

  // Keyboard and screen-reader users: when a press replaces the step it was made in, focus goes to the new
  // step's heading instead of falling back to the top of the page. A step that changes by itself never steals focus.
  const heading = useRef<HTMLHeadingElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const step =
    view.kind === 'offer'
      ? `offer:${usdc.source}:${quote ? (quoteExpired ? 'expired' : quote.attempt.id) : 'none'}`
      : view.kind === 'converted'
        ? `converted:${view.expanded}`
        : view.kind;
  const hadFocus = useRef(false);
  useEffect(() => {
    const track = (event: FocusEvent) => {
      // A wallet's own window (on the rig, the simulated wallet prompt: a modal dialog that is not part of this
      // page) borrows the focus while it is open. The person has not moved on to another part of the page.
      const target = event.target instanceof Element ? event.target : null;
      if (target && !panel.current?.contains(target) && target.closest('[aria-modal="true"]')) return;
      hadFocus.current = !!panel.current && panel.current.contains(document.activeElement);
    };
    document.addEventListener('focusin', track);
    return () => document.removeEventListener('focusin', track);
  }, []);
  const focusLost = () => document.activeElement === document.body || document.activeElement === null;
  const lastStep = useRef(step);
  useEffect(() => {
    if (lastStep.current === step) return;
    lastStep.current = step;
    if (hadFocus.current && focusLost()) heading.current?.focus();
  }, [step]);
  // The wallet has answered (approved, declined, closed): if its window had borrowed the focus and gave it back
  // to nothing, the step that was waiting for it takes the focus. A moment later, so the window is gone first.
  const asking = phase === 'approving' || depositStage === 'approving';
  const wasAsking = useRef(asking);
  useEffect(() => {
    const answered = wasAsking.current && !asking;
    wasAsking.current = asking;
    if (!answered) return;
    const timer = setTimeout(() => {
      if (hadFocus.current && focusLost()) heading.current?.focus();
    }, 100);
    return () => clearTimeout(timer);
  }, [asking]);

  // Nothing of the route is on screen: only what a just-finished press left to say is shown (see the end).
  if (view.kind === 'none' && !refusal && !notice && !PHASE_TEXT[phase]) return null;

  const progress = PHASE_TEXT[phase];
  const messages = (
    <>
      {progress && (
        <p data-testid="usdc-progress" role="status" className="text-sm text-slate-600 dark:text-slate-400">
          {progress}
        </p>
      )}
      {refusal && (
        <div data-testid="usdc-refusal" data-code={refusal.code} role="alert" className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-900/20 p-3 text-sm text-red-800 dark:text-red-200 space-y-2">
          <p>{refusal.message}</p>
          {refusal.otherProject?.id && (
            <a data-testid="usdc-other-event" href={`/studio/projects/${encodeURIComponent(refusal.otherProject.id)}#funding`} className={TEXT_BUTTON}>
              Open that event
            </a>
          )}
          {refusalOffersUsdc(usdc) && <GetTestUsdc />}
          {refusal.offerXlm && view.kind === 'offer' && !view.again && (
            <button type="button" data-testid="usdc-use-xlm" onClick={() => usdc.choose('XLM')} disabled={busy} className={TEXT_BUTTON}>
              Pay with XLM instead
            </button>
          )}
        </div>
      )}
      {notice && (
        <p data-testid="usdc-notice" data-code={notice.code} role="status" className="text-sm text-slate-700 dark:text-slate-300">
          {notice.text}
        </p>
      )}
    </>
  );

  if (view.kind === 'unreadable') {
    return (
      <div ref={panel} data-testid="usdc-panel" data-view="unreadable" className="space-y-3">
        <p data-testid="usdc-unreadable" role="alert" className={AMBER}>
          {CONVERSION_UNREADABLE}
        </p>
      </div>
    );
  }

  if (view.kind === 'account_changed') {
    return (
      <div ref={panel} data-testid="usdc-panel" data-view="account_changed" className="space-y-3">
        <div data-testid="usdc-account-changed" role="alert" className={AMBER}>
          <p className="font-semibold">Account changed</p>
          <p>{view.message}</p>
          <p>Until then, nothing about this event&apos;s funding is shown here: no amounts, no payment details and nothing of a conversion.</p>
        </div>
      </div>
    );
  }

  if (view.kind === 'checking_account') {
    return (
      <div ref={panel} data-testid="usdc-panel" data-view="checking_account" className="space-y-3">
        <p data-testid="usdc-checking-account" role="status" className="text-sm text-slate-600 dark:text-slate-400">
          Checking which account your wallet is using…
        </p>
      </div>
    );
  }

  if (view.kind === 'checking_state') {
    return (
      <div ref={panel} data-testid="usdc-panel" data-view="checking_state" className="space-y-3">
        <div data-testid="usdc-state-unknown" role="status" className={AMBER}>
          <Heading focusRef={heading}>Checking conversion</Heading>
          <p>
            NovaGift could not find out yet whether a conversion is prepared for this event, so that is being checked. This page did not ask your wallet for one. Until it is
            known, no new quote is offered here.
          </p>
          <button type="button" data-testid="usdc-check-again" onClick={usdc.checkAgain} disabled={busy} className={AMBER_BUTTON}>
            Check again
          </button>
        </div>
        {messages}
      </div>
    );
  }

  // Something of this wallet that is no conversion of this event: only that it is there, until a look has named it.
  if (view.kind === 'in_the_way' && usdc.inTheWayShown) {
    const { way } = view;
    const until = way?.event === 'this' ? clockTime(way.validUntil) : null;
    return (
      <div ref={panel} data-testid="usdc-panel" data-view="in_the_way" className="space-y-3">
        <div data-testid="usdc-in-the-way" role="status" className={AMBER}>
          <Heading focusRef={heading}>{way?.event === 'this' ? 'An earlier payment is not settled yet' : 'An earlier payment or conversion is not settled yet'}</Heading>
          {way === null && (
            <p>
              A payment or a conversion was prepared for this wallet earlier, here or in another window or device, for this event or for another one, and its outcome is not
              known yet. Until it is, USDC is not offered here, and a transfer by hand could pay for this event twice.
            </p>
          )}
          {way?.event === 'this' && (
            <p>
              A payment of {formatXlm(way.amountAtomic)} for this event was prepared earlier, here or in another window or device, and its outcome is not known yet. Until it
              is, USDC is not offered here, and a transfer by hand could pay for this event twice.{' '}
              {way.over
                ? `Its time limit, ${until}, has passed, and NovaGift is confirming with Stellar that it can no longer happen. Press Check again in about ten seconds.`
                : `It can be completed until ${withStop(until ?? '')} If it is not, press Check again about ten seconds after that.`}
            </p>
          )}
          {way?.event === 'other' && (
            <p>
              A payment or a conversion of this wallet for another event is not settled yet. Until it is, nothing can be prepared for this event, in USDC or in XLM. You can
              finish it there. If you do not, press Check again here in a few minutes: once its time limit has passed, that is enough.
            </p>
          )}
          <p>
            Check again has NovaGift look on Stellar for it; it never asks your wallet. The details for a transfer by hand are shown again once it is settled.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" data-testid="usdc-check-again" onClick={usdc.checkAgain} disabled={busy || paused} className={AMBER_BUTTON}>
              Check again
            </button>
            {way?.event === 'other' && (
              <a data-testid="usdc-other-event" href={`/studio/projects/${encodeURIComponent(way.projectId)}#funding`} className={TEXT_BUTTON}>
                Open that event
              </a>
            )}
          </div>
        </div>
        {messages}
      </div>
    );
  }

  if (view.kind === 'checking_conversion') {
    const { attempt } = view;
    // Only of the conversion this wallet was asked for. Another window's can reach the card while the wallet's window is still
    // open here, and has a limit of its own: nothing is said of that one but that it is being checked.
    const pressed = phase === 'approving' || phase === 'verifying' || phase === 'submitting' ? phase : null;
    const stage = pressed && usdc.walletAskedFor === attempt.id ? pressed : 'checking';
    const until = clockTime(attempt.validUntil);
    return (
      <div ref={panel} data-testid="usdc-panel" data-view="checking_conversion" className="space-y-3">
        <div data-testid="usdc-checking" data-stage={stage} role="status" className={AMBER}>
          <Heading focusRef={heading}>{stage !== 'approving' ? 'Checking conversion' : byItself ? 'Your test wallet is approving the conversion' : 'Waiting for approval in your wallet'}</Heading>
          {attempt.previous && <FurtherConversion previous={attempt.previous} simulated={attempt.simulated} />}
          {stage === 'approving' && (
            <p>
              {byItself ? 'Your test wallet approves the conversion by itself' : 'Open your wallet and approve the conversion'}: at most {formatUsdc(attempt.sendMaxAtomic)}
              {sim(attempt.simulated)} for exactly {formatXlm(attempt.destAtomic)}, plus a network fee of {formatXlm(attempt.networkFeeAtomic)}.
            </p>
          )}
          {stage === 'verifying' && <p>Your wallet has answered. NovaGift is asked once more, and only then is the conversion sent to Stellar.</p>}
          {stage === 'submitting' && <p>Approved. Sending the conversion to Stellar.</p>}
          {stage === 'checking' && (
            <p>
              {pressed
                ? 'This is another conversion of your wallet, not the one it was just asked for. NovaGift checks the ledger for it once that request is over.'
                : 'NovaGift is checking Stellar for this conversion and keeps checking by itself. You do not need to stay on this page.'}
            </p>
          )}
          <p>
            Until its outcome is known, no other conversion or payment for this event can start: not from this tab, another tab or after a restart.
            {!attempt.previous && ' Nothing is converted twice.'}
          </p>
          {attempt.txHash && <p className="font-mono text-xs break-all">Transaction {attempt.txHash}</p>}
          {until && <p>Its time limit is {withStop(until)} After that it can no longer happen.</p>}
          {stage === 'checking' && (
            <button type="button" data-testid="usdc-check-again" onClick={usdc.checkAgain} disabled={busy} className={AMBER_BUTTON}>
              Check again
            </button>
          )}
          {stage === 'checking' && !pressed && usdc.canAskAgain && usdc.askAgainTerms && (
            <AskAgain
              terms={usdc.askAgainTerms}
              further={attempt.previous ? { known: usdc.acknowledged, onKnown: usdc.acknowledge } : null}
              onAsk={usdc.askAgain}
              disabled={busy}
            />
          )}
        </div>
        {messages}
      </div>
    );
  }

  if (view.kind === 'checking_deposit') {
    const { attempt, deposit, earlier } = view;
    const stillDue = BigInt(due) > 0n;
    // The payment's stages are the deposit hook's own (this window's press); otherwise it is only being checked.
    const stage = depositStage === 'approving' ? 'approving' : depositStage === 'submitting' ? 'submitting' : depositStage === 'idle' ? 'checking' : 'working';
    const until = clockTime(deposit.validUntil);
    return (
      <div ref={panel} data-testid="usdc-panel" data-view="checking_deposit" className="space-y-3">
        <div data-testid="usdc-checking-deposit" data-stage={stage} role="status" className={AMBER}>
          <Heading focusRef={heading}>{stage !== 'approving' ? 'Checking event funding' : byItself ? 'Your test wallet is approving the payment' : 'Waiting for approval in your wallet'}</Heading>
          {stage === 'approving' && (
            <p>
              {byItself ? 'Your test wallet approves by itself' : 'Open your wallet and approve'} one payment of {formatXlm(due)} to fund the event.
            </p>
          )}
          {stage === 'submitting' && <p>Approved. Sending the payment to Stellar.</p>}
          {stage === 'checking' && (
            <p>
              A payment to fund this event was prepared after your conversion, here or in another window, and its outcome is not known yet. Until it is, the event cannot be
              paid a second time.
            </p>
          )}
          <dl className="divide-y divide-amber-200 dark:divide-amber-800">
            <Row amount testId="usdc-deposit-amount" label={earlier === 'same' ? 'Amount' : 'Amount of the earlier payment'} value={formatXlm(deposit.amountAtomic)} />
          </dl>
          {earlier === 'same' && deposit.amountAtomic !== attempt.destAtomic && (
            <p>
              This is what is due now, not the {formatXlm(attempt.destAtomic)} you converted.
            </p>
          )}
          {until && view.passed && <p>Its time limit, {until}, has passed. If that payment had not reached Stellar by then, it can no longer happen.</p>}
          {until && !view.passed && <p>Its time limit is {withStop(until)} If it has not reached Stellar by then, it can no longer happen{usdc.closed ? '' : ' and you can resume funding'}.</p>}
          {/* Not while the payment is held in this browser: it has its own Check again below, and nothing else is offered then. */}
          {stage === 'checking' && !paused && (
            <>
              <p>
                Check again asks NovaGift to look on Stellar for it; it never asks your wallet.
                {!usdc.closed &&
                  earlier === 'same' &&
                  " If you prepared it in this window and your wallet's request was closed: as long as it is open, pressing Fund event asks your wallet for this same payment again, not for a second one."}
              </p>
              {/* Not that payment any more: what a press would ask for is said before it. */}
              {!usdc.closed && stillDue && earlier === 'over' && (
                <p>
                  {formatXlm(due)} is due now. Fund event has NovaGift look for the earlier payment first, and then asks your wallet for a new payment of {formatXlm(due)}.
                </p>
              )}
              {!usdc.closed && stillDue && earlier === 'other' && (
                <p>
                  {formatXlm(due)} is due now, not the {formatXlm(deposit.amountAtomic)} of that payment. Press Check again once its time limit has passed.
                </p>
              )}
              <div className="flex flex-col sm:flex-row gap-2">
                <button type="button" data-testid="usdc-check-again" onClick={usdc.checkAgain} disabled={busy} className={AMBER_BUTTON}>
                  Check again
                </button>
                {/* An ended event is offered no payment, also not the one that was prepared before it ended. */}
                {!usdc.closed && stillDue && earlier !== 'other' && (
                  <button type="button" data-testid="usdc-fund-event" onClick={usdc.fundEvent} disabled={busy} className={AMBER_BUTTON}>
                    Fund event
                  </button>
                )}
              </div>
            </>
          )}
        </div>
        {messages}
      </div>
    );
  }

  // The event has ended, or it was funded another way: what the conversion came to stays on the card, and nothing is offered.
  if (view.kind === 'receipt') {
    const { attempt } = view;
    return (
      <div ref={panel} data-testid="usdc-panel" data-view="receipt" className="space-y-3">
        <div data-testid="usdc-receipt" className={BOX}>
          <div role="status">
            <Heading focusRef={heading}>{formatXlm(attempt.destAtomic)} arrived in your wallet.</Heading>
          </div>
          <Receipt attempt={attempt} />
          <MarketNote simulated={attempt.simulated} />
          <p className="text-sm text-slate-700 dark:text-slate-300">
            You converted USDC into {formatXlm(attempt.destAtomic)} for this event.{' '}
            {usdc.closed ? 'The event takes no more funding, and the XLM is yours.' : 'This event is funded in full, so nothing more is due.'}
          </p>
        </div>
        {messages}
      </div>
    );
  }

  if (view.kind === 'converted') {
    const { attempt, expanded } = view;
    const converted = BigInt(attempt.destAtomic);
    const dueNow = BigInt(due);
    // The fee of the payment that follows, as it was when the quote was made. Its own prepare reads it again.
    const nextFee = attempt.depositNetworkFeeAtomic;
    // A payment of this attempt that reached Stellar and failed there stays on record with its fee.
    const failures = (attempt.depositFailures ?? []).length > 0 && (
      <ul data-testid="usdc-deposit-failures" className="space-y-1 text-sm text-amber-900 dark:text-amber-100">
        {(attempt.depositFailures ?? []).map((failure) => (
          <li key={failure.txHash} data-testid="usdc-deposit-failure">
            {depositFailureText(failure)} <span className="font-mono text-xs break-all">Transaction {failure.txHash}</span>
          </li>
        ))}
      </ul>
    );
    // The converted XLM may have been spent on something else since: converting again is the organizer's own,
    // explicit choice, and names the conversion it sets aside.
    const convertAgainLine = usdc.canStart && (
      <p className="text-sm text-slate-700 dark:text-slate-300">
        If that XLM is no longer in your wallet, you can{' '}
        <button type="button" data-testid="usdc-convert-again" onClick={usdc.convertAgain} disabled={busy || paused} className={TEXT_BUTTON}>
          convert USDC again
        </button>
        . That spends more USDC.
      </p>
    );
    if (!expanded) {
      return (
        <div ref={panel} data-testid="usdc-panel" data-view="resume" className="space-y-3">
          <div data-testid="usdc-resume" className={BOX}>
            <Heading focusRef={heading}>Your event still needs funding.</Heading>
            <p className="text-sm text-slate-700 dark:text-slate-300">
              {/* What the ledger showed and what is recorded: a payment made from it may be on its way. */}
              You converted USDC into {formatXlm(attempt.destAtomic)} for this event, and it arrived in your wallet. NovaGift has not recorded a payment to the event from
              it yet.
            </p>
            {failures}
            <button type="button" data-testid="usdc-resume-funding" onClick={usdc.resume} disabled={busy || paused} className={PRIMARY}>
              Resume funding
            </button>
            {convertAgainLine}
          </div>
          {messages}
        </div>
      );
    }
    return (
      <div ref={panel} data-testid="usdc-panel" data-view="converted" className="space-y-3">
        <div data-testid="usdc-converted" className={BOX}>
          <div role="status">
            <Heading focusRef={heading}>{formatXlm(attempt.destAtomic)} arrived in your wallet. Your event still needs funding.</Heading>
          </div>
          <Receipt attempt={attempt} />
          <MarketNote simulated={attempt.simulated} />
          {failures}
          {dueNow < converted && (
            <p className="text-sm text-slate-700 dark:text-slate-300">
              The amount due is now {formatXlm(due)}, not the {formatXlm(attempt.destAtomic)} you converted. Fund event pays {formatXlm(due)}; the rest is not part of it.
            </p>
          )}
          {dueNow > converted && (
            <p className="text-sm text-slate-700 dark:text-slate-300">
              The amount due is now {formatXlm(due)}, more than the {formatXlm(attempt.destAtomic)} you converted. Fund event pays {formatXlm(due)}, so your wallet needs the
              difference in XLM as well.
            </p>
          )}
          <p className="text-sm text-slate-700 dark:text-slate-300">
            The XLM is yours. Fund event asks your wallet to approve one payment of {formatXlm(due)} to NovaGift&apos;s
            funding account with this event&apos;s memo.{' '}
            Its network fee is separate and paid in XLM: <span data-testid="usdc-next-fee" className="font-medium">about {formatXlm(nextFee)}</span>. This is an estimate: the
            fee is read again when the payment is prepared, {byItself ? 'so it can differ' : 'and your wallet shows the one that is paid'}.
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <button type="button" data-testid="usdc-fund-event" onClick={usdc.fundEvent} disabled={busy || paused} className={PRIMARY}>
              Fund event
            </button>
            <button type="button" data-testid="usdc-finish-later" onClick={usdc.finishLater} disabled={busy} className={SECONDARY}>
              Finish later
            </button>
          </div>
          {convertAgainLine}
        </div>
        {messages}
      </div>
    );
  }

  // The choice is on screen, or nothing of the route is. With XLM selected this panel adds nothing but what a
  // just-finished attempt or a refused press left to say.
  if (view.kind === 'none' || view.kind === 'in_the_way' || usdc.source === 'XLM') {
    return notice || refusal || progress ? (
      <div ref={panel} data-testid="usdc-panel" data-view="xlm" className="space-y-3">
        {messages}
      </div>
    ) : null;
  }

  const target = formatXlm(due);
  const again = view.kind === 'offer' && view.again;
  return (
    <div ref={panel} data-testid="usdc-panel" data-view={quote ? (quoteExpired ? 'quote_expired' : 'quote') : 'intro'} className="space-y-3">
      {again && (
        <div data-testid="usdc-again-warning" className={AMBER}>
          <p>
            You already converted USDC into {conversion?.attempt ? formatXlm(conversion.attempt.destAtomic) : 'XLM'} for this event, and NovaGift has not recorded a payment to the event from it.
            Converting again spends more USDC. Do this only if that XLM is no longer in your wallet.
          </p>
          <button type="button" data-testid="usdc-convert-again-cancel" onClick={usdc.cancelConvertAgain} disabled={busy} className={TEXT_BUTTON}>
            Go back without converting again
          </button>
        </div>
      )}
      {/* From the quote itself: whatever the card has read about the earlier conversion since, this one would be a further one. */}
      {!again && quote?.attempt.previous && (
        <div className={AMBER}>
          <FurtherConversion previous={quote.attempt.previous} simulated={quote.attempt.simulated} />
        </div>
      )}
      {!quote && (
        <div data-testid="usdc-intro" className={BOX}>
          <Heading focusRef={heading}>Get {target} in your wallet</Heading>
          <p className="text-sm text-slate-700 dark:text-slate-300">
            A quote says what {target} costs in USDC right now: the estimate, the most you can spend, both rates and both network fees. Nothing is converted until you
            approve it in your wallet, and funding the event is a second approval after that.
          </p>
          <MarketNote simulated={conversion?.simulated} />
          {directPaused && <p className="text-sm text-amber-800 dark:text-amber-200">A payment for this event is being confirmed below, so a conversion cannot start now.</p>}
          <button type="button" data-testid="usdc-get-quote" onClick={usdc.getQuote} disabled={busy || paused} className={PRIMARY}>
            Get a USDC quote
          </button>
        </div>
      )}
      {quote && !quoteExpired && (
        <div data-testid="usdc-quote" className={BOX}>
          <Heading focusRef={heading}>Get {formatXlm(quote.attempt.destAtomic)} in your wallet</Heading>
          <dl className="divide-y divide-slate-200 dark:divide-slate-700">
            <Row amount testId="usdc-receive" label="XLM due: you receive, exactly" value={formatXlm(quote.attempt.destAtomic)} />
            <Row amount testId="usdc-estimate" label={`Estimated${sim(quote.attempt.simulated)}`} value={formatUsdc(quote.attempt.estimatedSourceAtomic)} />
            <Row
              amount
              testId="usdc-max"
              label={`USDC at most${sim(quote.attempt.simulated)}, allowing ${allowance(quote.attempt.toleranceBps)} for a price that moves`}
              value={formatUsdc(quote.attempt.sendMaxAtomic)}
            />
            {/* Both rates come from whole stroops and are rounded up, so neither is shown better than it is. */}
            <Row
              amount
              testId="usdc-rate"
              label={`Estimated rate${sim(quote.attempt.simulated)}, rounded up`}
              value={formatRate(quote.attempt.estimatedSourceAtomic, quote.attempt.destAtomic)}
            />
            <Row
              amount
              testId="usdc-rate-worst"
              label={`Worst rate you can pay${sim(quote.attempt.simulated)}, rounded up`}
              value={formatRate(quote.attempt.sendMaxAtomic, quote.attempt.destAtomic)}
            />
            <Row amount testId="usdc-fee" label="Network fee of the conversion, paid separately in XLM" value={formatXlm(quote.attempt.networkFeeAtomic)} />
            {/* The first fee is in the transaction built from this quote. The second is read again by the deposit's own prepare: an estimate, never added to the first. */}
            <Row
              amount
              testId="usdc-deposit-fee"
              label="Estimated network fee of funding the event afterwards, paid separately in XLM. It is read again then and can differ."
              value={`about ${formatXlm(quote.attempt.depositNetworkFeeAtomic)}`}
            />
          </dl>
          <MarketNote simulated={quote.attempt.simulated} quote />
          <p data-testid="usdc-countdown" role="timer" aria-atomic="true" className="text-sm font-medium text-slate-900 dark:text-slate-100">
            Quote expires in {secondsLeft} {secondsLeft === 1 ? 'second' : 'seconds'}
          </p>
          <p className="text-sm text-slate-700 dark:text-slate-300">
            Convert in my wallet asks your wallet to approve this conversion only. The {formatXlm(quote.attempt.destAtomic)} arrives in your own wallet and is yours. Your event
            is not funded by it: another approval will fund the event.
          </p>
          <p data-testid="usdc-refunds" className="text-sm text-slate-700 dark:text-slate-300">
            Refunds are paid in XLM.
          </p>
          {directPaused && <p className="text-sm text-amber-800 dark:text-amber-200">A payment for this event is being confirmed below, so a conversion cannot start now.</p>}
          <button type="button" data-testid="usdc-convert" onClick={usdc.convert} disabled={busy || paused} className={PRIMARY}>
            {phase !== 'approving' ? 'Convert in my wallet' : byItself ? 'Your test wallet is approving…' : 'Waiting for approval in your wallet…'}
          </button>
        </div>
      )}
      {quote && quoteExpired && (
        <div data-testid="usdc-quote-expired" className={BOX}>
          <Heading focusRef={heading}>Quote expired</Heading>
          <p role="status" className="text-sm text-slate-700 dark:text-slate-300">
            This quote has expired, so it can no longer be approved. Prices move, so NovaGift never renews a quote by itself: get a new one to see the current terms.
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <button type="button" data-testid="usdc-get-quote" onClick={usdc.getQuote} disabled={busy || paused} className={PRIMARY}>
              Get a new quote
            </button>
            <button type="button" data-testid="usdc-convert" disabled aria-disabled="true" className={SECONDARY}>
              Convert in my wallet
            </button>
          </div>
        </div>
      )}
      {messages}
    </div>
  );
}
