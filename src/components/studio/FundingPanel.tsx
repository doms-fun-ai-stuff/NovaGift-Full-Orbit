import { Fragment, useRef, useState, type ReactNode } from 'react';
import { madeBefore, readConversion, readUsdcHistory } from '@/api/conversion.api';
import { fundingStatus, type Funding, type FundingStatus } from '@/api/funding.api';
import { messageForError } from '@/api/errorMessages';
import { formatXlm, stroopsToXlm } from '@/lib/stellarAmount';
import { withStop } from '@/lib/formatTime';
import { shortAddress } from '@/lib/stellarAddress';
import { announceBalanceChange } from '@/lib/walletBalance';
import { friendbotUrl } from '@/lib/stellarNet';
import { walletNeverAsks } from '@/lib/wallet/walletNeverAsks';
import { unfundedProblem } from '@/lib/wallet/walletProblems';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useNetworkName } from '@/hooks/useNetworkName';
import { CopyButton } from './CopyButton';
import { FundingWallet } from './FundingWallet';
import { refusalOffersUsdc, testUsdcToBuy } from './testUsdc';
import { useAccountExists } from './useAccountExists';
import { PAY_AGAIN_NOTE, preparedEarlier, UNRESOLVED_PAYMENT, useEventDeposit, type DepositNotice, type DepositStage } from './useEventDeposit';
import { FundingSourceChoice, UsdcConversionPanel, UsdcHistory } from './UsdcConversionPanel';
import { useUsdcConversion } from './useUsdcConversion';
import type { PendingDeposit, SupersededDeposit } from './pendingDeposit';

interface FundingPanelProps {
  projectId: string;
  /** null while loading, or when the API returned no funding data. */
  funding: Funding | null;
  ownerWallet?: string | null;
  /** A deposit was recorded; receives the funding from the deposit answer when there is one. */
  onRecorded: (funding?: Funding) => void;
  /**
   * Why the project takes no more funding (it ended, or its gifts were sent); null while it does.
   * When set, the panel shows the settled amounts and offers no payment.
   */
  closed?: string | null;
  /** The panel's heading; a STANDARD project shows it inside its own numbered step, so without a step number. */
  heading?: string;
  /** What the card's sentences call what is funded: a STANDARD project has no event. */
  what?: Funded;
  /**
   * Option C: this panel belongs to a Studio QR event's own page, so its owner may be offered USDC on Stellar
   * beside XLM when the server's funding answer allows it. Only that page passes it; Standard gifts and the
   * front-door gift share this panel and its hook and never get the choice.
   */
  usdcOption?: boolean;
  /** A fresher funding answer than the page holds (from a conversion step): show it; nothing needs reading again. */
  onFundingRead?: (funding: Funding) => void;
  /** An answer to this card says that this conversion (its id) has spent USDC, also where no funding answer names it any more. */
  onConversionSpent?: (conversionId: string) => void;
  /** How often the page's Refresh was pressed: what the wallet holds is then read again too. */
  refreshes?: number;
}

const STATUS_STYLE: Record<FundingStatus, string> = {
  'Not funded': 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100',
  'Partially funded': 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
  Funded: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300',
};

const CLOSED_STYLE = 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100';

const STAGE_LABEL: Record<DepositStage, string> = {
  idle: 'Fund with wallet',
  checking: 'Checking for an earlier payment…',
  connecting: 'Checking your wallet…',
  approving: 'Waiting for approval in your wallet…',
  confirming: 'Approved. Checking with NovaGift…',
  submitting: 'Submitting to Stellar…',
  verifying: 'Checking on Stellar…',
};

/** What this card funds, in its own sentences: an event, or a project whose gifts go to named people. */
type Funded = 'event' | 'project';

const stageDetail = (what: Funded): Record<Exclude<DepositStage, 'idle'>, string> => ({
  checking: 'Before your wallet is asked, NovaGift looks on Stellar for a payment already made for this ' + what + '.',
  connecting: 'Checking which account your wallet is using.',
  approving: 'Open your wallet and approve the payment. Nothing moves until you approve it.',
  confirming: 'Approved. Before the payment is sent, NovaGift checks once more that it is still the one payment for this ' + what + '.',
  submitting: 'Approved. Sending the payment to Stellar.',
  verifying: 'NovaGift is looking for the payment on the Stellar ledger.',
});

/** The owner account is not on the network yet: it cannot pay until Friendbot (or anyone) funds it. */
function UnfundedAccount({ address, networkName, onRecheck }: { address: string; networkName: string; onRecheck: () => void }) {
  return (
    <div data-testid="account-unfunded" role="status" className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-3 text-sm text-amber-900 dark:text-amber-100 space-y-2">
      <p>{unfundedProblem(address, networkName).message}</p>
      <div className="flex flex-wrap gap-3">
        <a
          data-testid="friendbot-link"
          href={`${friendbotUrl()}?addr=${encodeURIComponent(address)}`}
          target="_blank"
          rel="noreferrer"
          className="underline font-medium"
        >
          Get test XLM for {shortAddress(address)}
        </a>
        <button type="button" data-testid="account-check-again" onClick={onRecheck} className="underline font-medium">
          Check again
        </button>
      </div>
    </div>
  );
}

function NoticeLine({ notice, simulated }: { notice: DepositNotice; simulated: boolean }) {
  if (!notice.deposit) {
    return (
      <p role="status" className="text-sm text-slate-600 dark:text-slate-400">
        {notice.text}
      </p>
    );
  }
  return (
    <p data-testid="funding-verified" role="status" className="text-sm text-emerald-700 dark:text-emerald-300">
      {notice.text} Transaction{' '}
      {notice.deposit.explorerUrl ? (
        <a href={notice.deposit.explorerUrl} target="_blank" rel="noreferrer" className="font-mono underline break-all">
          {notice.deposit.txHash}
        </a>
      ) : (
        <span className="font-mono break-all">{notice.deposit.txHash}</span>
      )}
      {/* The headline of a verified deposit has just named the simulation itself. */}
      {simulated && (notice.ledger === 'simulated' ? ' (no public explorer page)' : ' (on the local simulation, so there is no public explorer page)')}
    </p>
  );
}

function InstructionRow({ label, value, copyValue, testId }: { label: string; value: string; copyValue?: string; testId: string }) {
  return (
    <div className="flex items-start justify-between gap-3 py-2">
      <div className="min-w-0">
        <div className="text-xs text-slate-500">{label}</div>
        <div data-testid={testId} className="font-mono text-sm text-slate-900 dark:text-slate-100 break-all">
          {value}
        </div>
      </div>
      {copyValue !== undefined && <CopyButton value={copyValue} label={label.toLowerCase()} />}
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/70 dark:bg-slate-900/60 p-4 space-y-4">
      {children}
    </section>
  );
}

/**
 * How the host funds this event, and proof of what has arrived. The pages reuse one panel when the host moves
 * from one project straight to another (sidebar search): its state, and any work in flight, is one project's, so
 * the panel starts afresh for each project (review P6).
 */
export function FundingPanel(props: FundingPanelProps) {
  return <ProjectFundingPanel key={props.projectId} {...props} />;
}

function ProjectFundingPanel({
  projectId,
  funding,
  ownerWallet,
  onRecorded,
  closed = null,
  heading = 'STEP 1 OF 2 · FUND THIS EVENT',
  what = 'event',
  usdcOption = false,
  onFundingRead,
  onConversionSpent,
  refreshes = 0,
}: FundingPanelProps) {
  // A conversion step can answer with fresher funding than the page gave this panel. It is shown at once and
  // handed to the page; as soon as the page gives the panel anything new, the page's is shown again.
  const [own, setOwn] = useState<{ value: Funding; basis: Funding | null } | null>(null);
  // A reading of the page that was made before what the card shows came late: it takes nothing off the card.
  const newest = useRef<Funding | null>(null);
  const pageFunding = funding;
  if (own && own.basis === pageFunding) funding = own.value;
  else if (madeBefore(pageFunding, newest.current)) funding = newest.current;
  newest.current = funding;
  // Every payment to the event is the deposit hook's, whatever it is paid from: the second approval of the USDC
  // route is this hook's payWithWallet and nothing else.
  // Closed is closed, for both ways of paying: the page says so, the event's own funding answer does (its conversion
  // block), or the server refused something here because the event has ended.
  const [endedHere, setEndedHere] = useState(false);
  const over = closed !== null || endedHere || (usdcOption && readConversion(funding).conversion?.reason === 'project_closed');
  const deposit = useEventDeposit(projectId, funding, ownerWallet, onRecorded, 'project', over, what);
  // Option C. It asks the server nothing by itself, and nothing at all while the funding answer carries no
  // conversion (the server's flag is off): then this panel is exactly the one before it.
  const usdc = useUsdcConversion({
    projectId,
    funding,
    ownerWallet,
    enabled: usdcOption,
    closed: over || deposit.ended,
    onEnded: () => setEndedHere(true),
    deposit,
    onFunding: (fresh) => {
      newest.current = fresh; // judged when it came: the page hands it back as it is
      setOwn({ value: fresh, basis: pageFunding });
      onFundingRead?.(fresh);
    },
    onRecorded,
    onSpent: onConversionSpent,
  });
  const ownerAccount = useAccountExists(ownerWallet);
  const network = useNetworkName();
  const { network: namedNetwork } = useAppSettings();
  // Whether this card's contents have been on screen since it was mounted (see the account check below).
  const shown = useRef(false);
  // Only the project's own reads speak of these two, and the answers of a deposit or a conversion come in between: what was
  // read last stays. A payment made from USDC does not come undone, and only an answer that says so switches the feature off.
  const paidFromUsdc = useRef(readUsdcHistory(null));
  const usdcOn = useRef(false);
  // The ledger this copy's USDC is on, by the last block that had it switched on. Switched off, the block has no market to
  // speak of, and its `simulated` is then no answer about this wallet.
  const marketSimulated = useRef<boolean | null>(null);
  if (usdcOption) {
    const read = readUsdcHistory(funding);
    if (read.unreadable || read.payments.length > 0) paidFromUsdc.current = read;
    if (usdc.conversion) usdcOn.current = usdc.conversion.enabled;
    if (usdc.conversion?.enabled) marketSimulated.current = usdc.conversion.simulated;
  }
  const history = paidFromUsdc.current;

  // With something of USDC funding on this card only: the wallet was switched to another account, disconnected
  // or signed out (here or in another tab). The whole card is hidden, amounts, destination, memo, deposits and
  // any attempt alike, until the owner's account is back.
  if (usdc.view.kind === 'account_changed') {
    return (
      <Card>
        <div className="text-sm text-slate-500">{closed ? 'FUNDING' : heading}</div>
        <div data-testid="funding-hidden">
          <UsdcConversionPanel usdc={usdc} paused />
        </div>
      </Card>
    );
  }
  // The same card before it is known whose account the wallet is using: nothing of it is shown yet. Only when the
  // card opens that way: a card already on screen is not blanked for the moment the account takes to read; if that
  // account is not the owner's, the branch above hides it.
  if (usdc.accountPending && !shown.current) {
    return (
      <Card>
        <div className="text-sm text-slate-500">{closed ? 'FUNDING' : heading}</div>
        <p data-testid="funding-checking-account" role="status" className="text-sm text-slate-600 dark:text-slate-400">
          Checking which account your wallet is using…
        </p>
      </Card>
    );
  }

  if (!funding) {
    return (
      <Card>
        <div className="text-sm text-slate-500">{heading}</div>
        <p className="text-sm text-slate-600 dark:text-slate-400">Loading funding details…</p>
      </Card>
    );
  }

  shown.current = true;
  const busy = deposit.stage !== 'idle';
  // The deposit hook is paying, or a payment of its own is still being confirmed: no conversion may start beside it.
  const directBusy = busy || deposit.pending !== null;
  // A press on the USDC route can end with nothing of the route left on screen (the event was funded another
  // way, an unfinished conversion is on another event): what it has to say is still shown.
  const usdcSays = usdc.refusal !== null || usdc.notice !== null;
  const usdcShown = usdc.view.kind !== 'none';
  // Option C. With USDC funding out of the picture none of this renders and the panel is exactly the one before
  // it. Otherwise: the choice while a new conversion may start, or the state of the attempt the server holds,
  // during which the plain Fund with wallet button gives way to the route's own buttons.
  const choiceShown = usdc.view.kind === 'offer' && !usdc.view.again;
  // Something else of this wallet in the way: USDC is not offered, and paying in XLM is the server's to refuse or allow.
  const xlmFlow = !usdcShown || usdc.view.kind === 'in_the_way' || (choiceShown && usdc.source === 'XLM');

  // What the owner's wallet holds, for as long as this event has to do with USDC: before, during and after the payment. Kept
  // as one element for the open and the closed card (its key), so that ending the event does not read the balance once more.
  const walletShown = usdcOption && (usdcOn.current || history.unreadable || history.payments.length > 0);
  // With a wallet that opens no window, nobody is told to wait for one. Without USDC on this event the words stay as they were.
  const approvesByItself = deposit.stage === 'approving' && walletShown && walletNeverAsks();
  const walletLine = walletShown && ownerWallet && (
    <FundingWallet
      key="wallet"
      account={ownerWallet}
      // The server's own word for this event's money, which is here before the public settings are read; only then the network
      // they name, and never the build's guess at it: that is Testnet, also on the simulation.
      simulated={marketSimulated.current ?? usdc.conversion?.attempt?.simulated ?? history.payments[0]?.simulated ?? (namedNetwork && namedNetwork === 'simulated')}
      offerTestUsdc={choiceShown && testUsdcToBuy(usdc.conversion?.simulated) && !refusalOffersUsdc(usdc)}
      refreshes={refreshes}
      onAccountFound={() => {
        if (ownerAccount.exists === false) ownerAccount.recheck();
      }}
    />
  );

  // NovaGift could not finish its look for an earlier payment, is still reading the wallet's history, or discarded an
  // approval: Check again asks it once more, never the wallet. On a closed panel too, where a payment is still found.
  // (Not beside a card of the USDC route with a Check again: that is the one of the page, whatever it finds. Where the plain
  // Fund with wallet button is not on the page, this one is that card's look as well, which names no button of XLM.)
  const recheck = deposit.earlierPaymentUnknown && !usdc.hasCheckAgain && (
    <button
      type="button"
      data-testid="deposit-recheck"
      onClick={closed || xlmFlow ? deposit.checkEarlierPayment : usdc.checkEarlierPayment}
      disabled={busy || usdc.busy}
      className="block px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-sm font-medium text-amber-900 dark:text-amber-100 disabled:opacity-50"
    >
      Check again
    </button>
  );

  // What that look found stays on the card until a later one finds nothing: the event's funding, read after it, may say
  // nothing about it (an ended event has no conversion block). Not beside the sentence of the press that found it. A page
  // that was loaded again since the payment was prepared here says that instead, until somebody looks.
  const lastLook = recheck && deposit.standing && !busy && !deposit.error && (
    <p data-testid="funding-last-look" className="text-sm text-slate-700 dark:text-slate-300">
      {deposit.standing.earlier
        ? preparedEarlier(what, deposit.standing)
        : `When NovaGift last looked, ${deposit.standing.conversion ? 'a conversion from USDC to' : 'a payment of'} ${formatXlm(deposit.standing.amountAtomic)} for this ${what} was not settled yet: it could be completed until ${withStop(new Date(deposit.standing.validUntil).toLocaleTimeString())} Check again looks once more.`}
    </p>
  );

  // The hash of a payment that was made by hand. On a closed card too: the look by the memo reaches only the recent
  // payments of the funding account, and the server records a payment by its hash at any time, so that it can be taken back.
  const hashForm = (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        deposit.verifyManualHash();
      }}
    >
      <label htmlFor="deposit-hash" className="block text-xs text-slate-500">
        Paid from another app? Paste the transaction hash.
        {ownerWallet && ` It must come from this ${what}'s wallet (${shortAddress(ownerWallet)}).`}
      </label>
      <div className="flex gap-2">
        <input
          id="deposit-hash"
          data-testid="deposit-hash-input"
          value={deposit.hashInput}
          onChange={(e) => deposit.setHashInput(e.target.value)}
          placeholder="64-character transaction hash"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 font-mono text-xs text-slate-900 dark:text-slate-100"
        />
        <button
          type="submit"
          data-testid="deposit-hash-submit"
          disabled={!deposit.hashInput.trim() || busy}
          className="shrink-0 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
        >
          Verify
        </button>
      </div>
    </form>
  );

  // An ended event, or a STANDARD project whose gifts were sent, takes no more funding: a refund
  // brings an amount "due" back on the ledger, and the host who just took money back must not be
  // invited to pay it again. Show what the money did instead.
  if (closed) {
    return (
      <Card>
        <div className="flex items-center justify-between gap-3">
          <div className="text-sm text-slate-500">FUNDING</div>
          <span data-testid="funding-status" className={`px-3 py-1 rounded-full text-sm font-medium ${CLOSED_STYLE}`}>
            Funding closed
          </span>
        </div>
        <p data-testid="funding-closed" className="text-sm text-slate-700 dark:text-slate-300">
          {closed}
        </p>
        <dl data-testid="funding-settled" className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
          {settledRows(funding).map(([label, value]) => (
            <Fragment key={label}>
              <dt className="text-slate-600 dark:text-slate-400">{label}</dt>
              <dd className="text-right font-medium text-slate-900 dark:text-slate-100">{value}</dd>
            </Fragment>
          ))}
        </dl>
        {walletLine}
        {/* No more funding is taken here, so an unresolved payment can be checked or forgotten, never paid again. */}
        {deposit.pending && (
          <PendingPayment pending={deposit.pending} unresolved={deposit.unresolved} busy={busy} what={what} onCheck={deposit.checkAgain} onForget={deposit.forgetUnresolved} />
        )}
        <SupersededPayments list={deposit.superseded} busy={busy} onCheck={deposit.checkReplaced} onDismiss={deposit.dismissSuperseded} />
        {/* Something from a USDC conversion is still unresolved: it is never hidden, also on an ended event. */}
        {(usdcShown || usdcSays) && <UsdcConversionPanel usdc={usdc} paused={directBusy} depositStage={deposit.stage} />}
        {lastLook}
        {recheck}
        <ScanButton busy={busy} onClick={deposit.lookForPayment} />
        {hashForm}
        {deposit.error && (
          <p data-testid="funding-error" role="alert" className="text-sm text-red-700 dark:text-red-300">
            {deposit.error}
          </p>
        )}
        {deposit.notice && <NoticeLine notice={deposit.notice} simulated={network.kind === 'simulated'} />}
        <UsdcHistory history={history} />
        <DepositList deposits={funding.deposits} />
      </Card>
    );
  }

  const status = fundingStatus(funding);
  const instructions = funding.deposit;
  const amountDue = instructions ? BigInt(instructions.amountDueAtomic) : 0n;
  // Nobody is told how to transfer from another app while a payment may already be on its way (review 9, B5): held here,
  // looked for, or prepared earlier and not settled; nor while a conversion from USDC, or the payment after it, is
  // unresolved (the route's own card says so, and offers Check again). The amount due and the network stay on screen, with nothing to copy.
  const mayBeOnTheWay = deposit.pending !== null || deposit.earlierPaymentUnknown;
  const transfer = amountDue > 0n && !busy && !mayBeOnTheWay && !deposit.unsettled && !deposit.ended && !over && !usdc.unsettled;

  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <div className="text-sm text-slate-500">{heading}</div>
        <span data-testid="funding-status" className={`px-3 py-1 rounded-full text-sm font-medium ${STATUS_STYLE[status]}`}>
          {status}
        </span>
      </div>
      <p className="text-sm text-slate-600 dark:text-slate-400">
        Budget {formatXlm(funding.requiredAtomic)} · verified deposits {formatXlm(funding.fundedAtomic)}
        {BigInt(funding.refundedAtomic) > 0n &&
          ` · refunds requested ${formatXlm(funding.refundedAtomic)} · credited now ${formatXlm(BigInt(funding.fundedAtomic) - BigInt(funding.refundedAtomic))}`}
      </p>
      {usdcShown && amountDue > 0n && (
        <p data-testid="funding-needed" className="text-xl font-semibold text-slate-900 dark:text-slate-100">
          {formatXlm(instructions?.amountDueAtomic)} still needed
        </p>
      )}
      {walletLine}

      {!instructions && <p className="text-sm text-amber-700 dark:text-amber-300">{messageForError('distribution_not_configured')}</p>}
      {instructions && mayBeOnTheWay && !busy && !deposit.ended && amountDue > 0n && (
        <p className="text-sm text-slate-700 dark:text-slate-300">A payment may already be on the way. Choose Check again before making any transfer.</p>
      )}

      <div className="space-y-3">
        {ownerWallet && ownerAccount.exists === false && (
          <UnfundedAccount
            address={ownerWallet}
            networkName={network.label}
            onRecheck={() => {
              ownerAccount.recheck();
              // Whoever shows what this wallet holds has said that there is no such account: they read it again too.
              announceBalanceChange(ownerWallet);
            }}
          />
        )}
        {choiceShown && <FundingSourceChoice source={usdc.source} onChoose={usdc.choose} disabled={usdc.busy || directBusy} />}
        {xlmFlow && usdc.view.kind !== 'in_the_way' && instructions && amountDue > 0n && (
          <p className="text-sm text-slate-700 dark:text-slate-300">
            Fund with wallet asks your wallet to approve one payment of {formatXlm(instructions.amountDueAtomic)} with
            this {what}&apos;s memo.
          </p>
        )}
        {xlmFlow && (
          <button
            type="button"
            data-testid="fund-with-wallet"
            onClick={usdc.fundEvent}
            disabled={!instructions || amountDue === 0n || busy || deposit.pending !== null || usdc.busy || deposit.ended || over}
            className="w-full sm:w-auto px-4 py-2 rounded-full text-sm font-semibold text-white shadow-lg bg-gradient-to-r from-cyan-500/80 to-teal-500/80 hover:from-cyan-400/90 hover:to-teal-400/90 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
          >
            {approvesByItself ? 'Your test wallet is approving…' : STAGE_LABEL[deposit.stage]}
          </button>
        )}
        {(usdcShown || usdcSays) && <UsdcConversionPanel usdc={usdc} paused={directBusy} depositStage={deposit.stage} />}
        {/* The stages of a payment are the deposit hook's, whichever button asked for it (Fund with wallet, Fund event, Resume funding). */}
        {deposit.stage !== 'idle' && (
          <p data-testid="funding-progress" role="status" className="text-sm text-slate-600 dark:text-slate-400">
            {approvesByItself ? 'Your test wallet approves the payment by itself: no wallet window opens.' : stageDetail(what)[deposit.stage]}
          </p>
        )}

        {lastLook}
        {recheck}

        {/* For paying by hand: after the one button most hosts need. The warnings stay above everything that can be copied. */}
        {instructions && (
          <div>
            {transfer && (
              <>
                <p className="text-sm text-slate-700 dark:text-slate-300">
                  Send XLM to NovaGift&apos;s funding account with this {what}&apos;s memo. The memo is how the deposit is
                  credited to this {what} and no other.
                </p>
                <p data-testid="funding-source" className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100 break-words">
                  Only pay from this {what}&apos;s own wallet
                  {ownerWallet && (
                    <>
                      {' '}
                      (<span className="font-mono break-all">{ownerWallet}</span>)
                    </>
                  )}
                  . Payments from other wallets cannot be credited or returned here.
                </p>
                <p data-testid="funding-second-way" className="mt-1 text-sm text-slate-700 dark:text-slate-300">
                  These details are a second way to pay: if you have just approved a payment in your wallet, do not use them as
                  well, because both payments can arrive.
                </p>
                <p data-testid="funding-keep-project" className="mt-1 text-sm text-slate-700 dark:text-slate-300">
                  Do not change or delete this project while such a payment is on its way: without the project it can no longer be
                  credited or refunded here.
                </p>
              </>
            )}
            <p data-testid="funding-network" className="mt-1 text-xs text-slate-500">
              Network: {network.label}
            </p>
            {usdcShown && (
              <p data-testid="funding-account" className="mt-1 text-xs text-slate-500 break-all">
                Active account: {usdc.account ? <span className="font-mono">{usdc.account}</span> : 'checking your wallet…'}
              </p>
            )}
            <div className="mt-2 divide-y divide-slate-200 dark:divide-slate-700">
              {transfer && (
                <>
                  <InstructionRow label="Destination" testId="funding-destination" value={instructions.destination} copyValue={instructions.destination} />
                  <InstructionRow label="Memo" testId="funding-memo" value={instructions.memo} copyValue={instructions.memo} />
                </>
              )}
              <InstructionRow
                label="Amount due"
                testId="funding-amount-due"
                value={formatXlm(instructions.amountDueAtomic)}
                copyValue={transfer ? stroopsToXlm(instructions.amountDueAtomic) : undefined}
              />
            </div>
          </div>
        )}

        <ScanButton busy={busy} onClick={deposit.lookForPayment} />

        {hashForm}

        {deposit.pending && (
          <PendingPayment
            pending={deposit.pending}
            unresolved={deposit.unresolved}
            busy={busy}
            what={what}
            hasError={!!deposit.error}
            onCheck={deposit.checkAgain}
            onPayAgain={usdc.payAgain}
          />
        )}
        <SupersededPayments list={deposit.superseded} busy={busy} onCheck={deposit.checkReplaced} onDismiss={deposit.dismissSuperseded} />
        {deposit.error && (
          <p data-testid="funding-error" role="alert" className="text-sm text-red-700 dark:text-red-300">
            {deposit.error}
          </p>
        )}
        {deposit.notice && <NoticeLine notice={deposit.notice} simulated={network.kind === 'simulated'} />}
      </div>

      <UsdcHistory history={history} />
      <DepositList deposits={funding.deposits} />
    </Card>
  );
}

/** The server's scan of this project's memo, offered in every state: it finds a payment no browser holds a record of. */
function ScanButton({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      data-testid="deposit-scan"
      onClick={onClick}
      disabled={busy}
      className="block text-sm underline text-slate-700 dark:text-slate-300 disabled:opacity-50"
    >
      Look for a missing payment
    </button>
  );
}

/** Payments replaced by Pay again: one may still have left the wallet, so each stays until it is recorded or dismissed. */
function SupersededPayments({
  list,
  busy,
  onCheck,
  onDismiss,
}: {
  list: SupersededDeposit[];
  busy: boolean;
  onCheck: (hash: string) => void;
  onDismiss: (hash: string) => void;
}) {
  if (list.length === 0) return null;
  return (
    <div className="space-y-2">
      {list.map((s) => (
        <div
          key={s.hash}
          data-testid="funding-superseded"
          role="status"
          className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-3 text-sm text-amber-900 dark:text-amber-100 space-y-2"
        >
          {/* The memo scan reads only the funding account's recent history, so the hash is the sure way. */}
          <p>
            Payment <span className="font-mono text-xs break-all">{s.hash}</span> was replaced by Pay again. If your wallet shows it left your
            account too, Check this payment records it by its hash. Look for a missing payment finds it only while it is among the funding
            account&apos;s recent payments.
          </p>
          <button
            type="button"
            data-testid="deposit-superseded-check"
            onClick={() => onCheck(s.hash)}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 font-medium disabled:opacity-50"
          >
            Check this payment
          </button>
          <p>Dismiss this only if your wallet shows that payment never left your account. Dismissing it moves no money.</p>
          <button type="button" data-testid="deposit-superseded-dismiss" onClick={() => onDismiss(s.hash)} className="underline font-medium">
            Dismiss
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * The payment waiting to be recorded, with its hash and Check again (never asks the wallet). Once it is
 * unresolved (past its time limit, not found), it says so and offers Pay again, which only the host's click runs;
 * a closed panel offers Forget this payment instead. Each sentence offers only what the panel shows.
 */
function PendingPayment({
  pending,
  unresolved,
  busy,
  what,
  hasError,
  onCheck,
  onPayAgain,
  onForget,
}: {
  pending: PendingDeposit;
  unresolved: boolean;
  busy: boolean;
  what: Funded;
  hasError?: boolean;
  onCheck: () => void;
  onPayAgain?: () => void;
  onForget?: () => void;
}) {
  if (unresolved) {
    return (
      <div data-testid="funding-unresolved" role="status" className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-3 text-sm text-amber-900 dark:text-amber-100 space-y-2">
        <p>{UNRESOLVED_PAYMENT}</p>
        <p className="font-mono text-xs break-all">Transaction {pending.hash}</p>
        <button
          type="button"
          data-testid="deposit-check-again"
          onClick={onCheck}
          disabled={busy}
          className="px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 font-medium disabled:opacity-50"
        >
          Check again
        </button>
        {onPayAgain && (
          <>
            <p>{PAY_AGAIN_NOTE}</p>
            <button type="button" data-testid="deposit-pay-again" onClick={onPayAgain} disabled={busy} className="underline font-medium disabled:opacity-50">
              Pay again
            </button>
          </>
        )}
        {onForget && (
          <>
            <p>
              Forget this payment only if your wallet shows it never left your account. Forgetting it moves no money; if it did leave after
              all, Look for a missing payment can find it only while it is among the funding account&apos;s recent payments.
            </p>
            <button type="button" data-testid="deposit-forget" onClick={onForget} disabled={busy} className="underline font-medium disabled:opacity-50">
              Forget this payment
            </button>
          </>
        )}
      </div>
    );
  }
  return (
    <div data-testid="funding-pending" role="status" className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-3 text-sm text-amber-900 dark:text-amber-100 space-y-2">
      {onPayAgain ? (
        <p>{hasError || pending.notTaken ? 'This payment is not confirmed yet. Please do not pay again now. This page keeps checking by itself.' : 'Your payment is being confirmed. Please do not pay again now. This page keeps checking by itself.'}</p>
      ) : (
        <p>
          A payment for this {what} is being confirmed. NovaGift keeps checking by itself
          {pending.validUntil !== null && `; if it is still not found after ${new Date(pending.validUntil).toLocaleTimeString()}, you can check again`}.
        </p>
      )}
      <p className="font-mono text-xs break-all">Transaction {pending.hash}</p>
      <button
        type="button"
        data-testid="deposit-check-again"
        onClick={onCheck}
        disabled={busy}
        className="px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 font-medium disabled:opacity-50"
      >
        Check again
      </button>
    </div>
  );
}

function DepositList({ deposits }: { deposits: Funding['deposits'] }) {
  if (deposits.length === 0) return null;
  return (
    <div>
      <div className="text-xs text-slate-500 mb-1">Verified deposits</div>
      <ul className="space-y-1 text-sm">
        {deposits.map((d) => (
          <li key={d.txHash} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-slate-900 dark:text-slate-100">
              {formatXlm(d.amountAtomic)} · ledger {d.ledger}
            </span>
            {d.explorerUrl ? (
              <a href={d.explorerUrl} target="_blank" rel="noreferrer" className="font-mono text-xs text-sky-600 hover:underline">
                {shortAddress(d.txHash, 6)}
              </a>
            ) : (
              <span className="font-mono text-xs text-slate-500">{shortAddress(d.txHash, 6)}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What a closed project's money did: funded, paid, refunded, and anything still held or unspent. */
function settledRows(funding: Funding): Array<[string, string]> {
  const rows: Array<[string, string]> = [
    ['Funded', formatXlm(funding.fundedAtomic)],
    ['Paid to guests', formatXlm(funding.paidAtomic)],
    // Counted from the moment a refund is queued: part of it may still be on its way, or a refund may have
    // failed for good (the refund status says which), so it is never called "returned" here.
    ['Refunds requested', formatXlm(funding.refundedAtomic)],
  ];
  // Reserved includes payments signed and sent but not confirmed, which may already have landed (round 6, O2).
  if (BigInt(funding.reservedAtomic) > 0n) rows.push(['Held for claims or awaiting confirmation', formatXlm(funding.reservedAtomic)]);
  const unspent = BigInt(funding.availableAtomic) + BigInt(funding.excessAtomic);
  if (unspent > 0n) rows.push(['Unspent, not yet taken back', formatXlm(unspent)]);
  return rows;
}
