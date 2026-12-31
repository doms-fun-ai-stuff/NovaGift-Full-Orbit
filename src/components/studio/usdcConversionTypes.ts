/**
 * What the USDC route of the funding card is made of: what it shows (UsdcView), what it says (a refusal, a notice) and what this
 * tab is doing. Types only; the hook that fills them is useUsdcConversion.ts.
 */
import type { ConversionAttempt, ConversionDeposit } from '@/api/conversion.api';
import type { Funding } from '@/api/funding.api';
import type { useEventDeposit } from './useEventDeposit';

export type FundingSource = 'XLM' | 'USDC';

/** What this tab is doing right now for the conversion; 'idle' when it is only showing what the server says. */
export type ConversionPhase = 'idle' | 'account' | 'quoting' | 'preparing' | 'approving' | 'verifying' | 'submitting' | 'confirming' | 'reading';

/**
 * Why something did not start, in plain words. offerXlm: paying with XLM directly is a way forward.
 * otherProject: an unfinished conversion or payment exists on another event (its id when the server names it).
 */
/** whileDue: said of a press that started nothing, and only of use while something is due. It goes once nothing is. */
export type ConversionRefusal = { code: string; message: string; offerXlm: boolean; otherProject?: { id: string | null }; whileDue?: true };

/** What happened, said once. over: a conversion came to nothing, and what can be done now is said after it (whatNow). */
export type ConversionNotice = { code: string; text: string; over?: true };

/** The quote on screen: its terms, the amount due it was made for, and whether the server said it expired. */
export type ShownQuote = { attempt: ConversionAttempt; dueAtomic: string; expired: boolean };

/**
 * What NovaGift named as in the way of this event: a payment reserved for it (amount, time limit; over: the limit has
 * passed and the ledger has not yet proven that the payment can no longer happen), or something of this wallet for
 * another event. The event's funding answer only says that there is something.
 */
export type InTheWay = { event: 'this'; amountAtomic: string; validUntil: string; over: boolean } | { event: 'other'; projectId: string };

export type UsdcView =
  /** USDC funding is not part of this panel: it is exactly the base's. */
  | { kind: 'none' }
  /** The server sent a conversion status this page cannot read: funding from USDC is paused. */
  | { kind: 'unreadable' }
  /** The wallet, the session and the owner are not the same account: nothing else is shown, on the whole funding card. */
  | { kind: 'account_changed'; message: string }
  /** An attempt exists and the wallet's account is still being read: the attempt is not shown before it is known whose it is. */
  | { kind: 'checking_account' }
  /** A conversion may have been prepared for this event, and what NovaGift holds could not be read yet. */
  | { kind: 'checking_state' }
  /** A conversion whose outcome is unknown. */
  | { kind: 'checking_conversion'; attempt: ConversionAttempt }
  /**
   * Converted; a deposit prepared after it is unresolved (here or in another window). Its hash is never part of this view.
   * passed: its time limit has passed by the server's own time. By this device's clock alone that is not said.
   */
  | { kind: 'checking_deposit'; attempt: ConversionAttempt; deposit: ConversionDeposit; earlier: 'same' | 'over' | 'other'; passed: boolean }
  /** Converted, event not funded. expanded: Fund event and Finish later; otherwise Resume funding. */
  | { kind: 'converted'; attempt: ConversionAttempt; expanded: boolean }
  /** Converted, and the project takes no more funding or nothing is due any more: what was bought and what it cost, and nothing is offered. */
  | { kind: 'receipt'; attempt: ConversionAttempt }
  /** Nothing of this event's to show, and the server says that something of this wallet is unresolved. way: as the last look named it, null before one. */
  | { kind: 'in_the_way'; way: InTheWay | null }
  /** The choice between XLM and USDC. again: the organizer chose to convert again after an earlier conversion. */
  | { kind: 'offer'; again: boolean };

/** What Ask my wallet again would ask for, shown before it is pressed. askBefore: the transaction's time limit. */
export type AskAgainTerms = {
  destAtomic: string;
  sendMaxAtomic: string;
  networkFeeAtomic: string;
  /** An estimate, as on the quote card: the second approval's own preparation reads the fee again. */
  depositNetworkFeeAtomic: string;
  simulated: boolean;
  askBefore: string;
};

/** The deposit hook's return, as far as useUsdcConversion uses it. */
export type DepositHook = Pick<ReturnType<typeof useEventDeposit>, 'stage' | 'pending' | 'payWithWallet' | 'payAgain' | 'hush' | 'checkEarlierPayment' | 'checkInTheWay'>;

/** What the funding card gives to useUsdcConversion. */
export type Options = {
  projectId: string;
  /** What the panel shows: the page's funding, or useUsdcConversion's own later answer. */
  funding: Funding | null;
  ownerWallet: string | null | undefined;
  /** This panel belongs to a Studio QR event's own page. */
  enabled: boolean;
  /** The project takes no more funding (it ended): nothing new may start; an unresolved attempt is still shown. */
  closed: boolean;
  /** The deposit hook's return (useEventDeposit, called before useUsdcConversion): the second approval is its payWithWallet. */
  deposit: DepositHook;
  /** A fresher funding answer than the page holds: show it (no re-read needed). */
  onFunding: (funding: Funding) => void;
  /** The server recorded an earlier payment while answering: the page reads everything again. */
  onRecorded: (funding?: Funding) => void;
  /** The server refused because the event has ended: neither way of paying is offered any more. */
  onEnded: () => void;
  /** An answer about this conversion (its id) says what it spent: the wallet holds something else than before. It can come more than once. */
  onSpent?: (conversionId: string) => void;
};
