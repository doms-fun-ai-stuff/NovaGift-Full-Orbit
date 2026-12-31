/**
 * A gift to a wallet (a "bound gift", feature 04): sent to one recipient wallet on this server's network, readable
 * and collectible by that wallet only. The rules are the server's (server/src/lib/bound-gift.ts); this module holds
 * what the sender's screens check and say before anything is sent.
 */
import { belowNewWalletMinimum } from './newWalletMinimum';
import { mayHaveArrived } from './payoutDelivery';
import { isValidStellarAddress, normalizeAddress, shortAddress } from './stellarAddress';
import { formatXlm, xlmToStroops } from './stellarAmount';

/**
 * Why the server refuses to bind a recipient or to send a bound gift, in plain words. The codes are the server's
 * (BINDING_MESSAGES there, and the send route's refusals); the form checks the first two before the sender confirms.
 */
export const BINDING_MESSAGES: Record<string, string> = {
  bound_gifts_disabled: 'Gifts sent to a wallet are switched off on this server.',
  wallet_required: 'A gift sent to a wallet needs that wallet: a Stellar account address. It starts with G and is 56 characters long.',
  network_mismatch: 'That network is not the one this server pays on, so the gift cannot be bound to this wallet from here.',
  recipient_is_sender: 'A gift cannot be sent to your own wallet.',
  recipient_is_distribution: "That is NovaGift's own distribution address, which pays the gifts. Enter the recipient's own wallet.",
  duplicate_wallet: 'Two recipients of this gift share a wallet. Each wallet can receive one gift of a project.',
  too_many_wallet_recipients: 'At most 10 recipients can be added by wallet in one request. Add the others in a further request.',
  too_many_username_recipients: 'Add up to 2 recipients by username at a time.',
  destination_requires_memo: 'This wallet only accepts payments with a memo (usually an exchange account). Ask the recipient for a personal Stellar wallet.',
  horizon_unavailable: 'The Stellar network could not be reached to check this wallet. Nothing was held or sent: try again shortly.',
};

/**
 * How many recipients one request may bind to a wallet: the server's limit (MAX_BOUND_PER_REQUEST in
 * server/src/routes/recipients.ts), where each one costs a read of the ledger. The screens send one.
 */
export const MAX_WALLET_RECIPIENTS_PER_REQUEST = 10;

/** Why this address cannot be the recipient of a gift from `owner`, or null. The server checks again when the recipient is added. */
export function walletProblem(input: string, owner: string | null): string | null {
  const wallet = normalizeAddress(input);
  if (!wallet) return "Enter the recipient's Stellar address.";
  if (!isValidStellarAddress(wallet)) return BINDING_MESSAGES.wallet_required;
  if (owner && wallet === owner) return BINDING_MESSAGES.recipient_is_sender;
  return null;
}

/**
 * What a sender is told before confirming a gift to a wallet whose amount could not open a wallet that is not on
 * Stellar yet (rule G9), or null. The browser cannot know whether the wallet exists and does not ask the ledger:
 * it knows the amount and the server's minimum (the public settings), and the server answers when the recipient is
 * added. `when` says which step refuses: 'confirm' on the gift form and 'add' in Studio, where the recipient is added
 * on the press and nothing has been paid; 'send' at Studio's Send gifts, where the money is already in the project.
 */
export function newWalletCaution(amountsXlm: string[], minAtomic: string | null | undefined, when: 'confirm' | 'add' | 'send'): string | null {
  const small = amountsXlm.filter((amount) => belowNewWalletMinimum(amount, minAtomic));
  if (!minAtomic || small.length === 0) return null;
  const minimum = formatXlm(minAtomic);
  if (when === 'send') {
    return `A gift under ${minimum} cannot open a new wallet on Stellar. If a wallet named here is not on Stellar when you send, its gift is refused and nothing is held for it: what you paid stays in this project.`;
  }
  return `${formatXlm(xlmToStroops(small[0].trim()))} is less than ${minimum}, the least that opens a new wallet on Stellar. If this wallet has never received XLM, the gift is refused when you ${when === 'add' ? 'add it' : 'confirm'}, before anything is paid. A wallet that already holds XLM can receive it.`;
}

/**
 * The one wording of a sent gift's state, for the sender's record and for the recipients list alike (hands-on
 * review, D4). The states are the record route's: ENDED is a gift the sender cancelled before its expiry.
 */
export function boundGiftStatus(gift: { status: string; payout?: { status?: string | null; txHash?: string | null; paymentsTried?: { failed: number; neverArrived: number } } | null }): string {
  switch (gift.status) {
    case 'ISSUED':
      // Not sent to anyone: its invitation exists, and the sender shares the link.
      return 'Invitation created, waiting to be collected';
    case 'REDEEMED':
      if (gift.payout?.status === 'confirmed' && gift.payout.txHash) return 'Collected and paid';
      if (gift.payout?.status === 'failed') return mayHaveArrived(gift.payout) ? 'Collected: payment not confirmed yet' : 'Collected: payment did not go through';
      return 'Collected: payment processing';
    case 'ENDED':
      return 'Cancelled, not collected';
    default:
      return 'Expired, not collected';
  }
}

/**
 * The project page calls a cancelled gift and an expired one the same thing; only the sender's record tells them
 * apart. Until the record is read, the list says what is certain.
 */
export const BOUND_NOT_COLLECTED = 'Not collected: expired or cancelled';

/** What a draft or a recipient row says about its recipient. */
type Addressed = { email?: string | null; wallet?: string | null; network?: string | null; boundNetwork?: string | null; recipientName?: string | null };

/** True for a recipient bound to its wallet: it carries the network it was bound on. A wallet alone is only a note. */
export function isBoundTo(recipient: Addressed): boolean {
  return !!recipient.wallet && !!(recipient.network ?? recipient.boundNetwork);
}

/** Whom a gift is for, for a heading or a sentence: the email, or the name as given with the wallet shortened. Without a name the row is stored under the shortened wallet: that is no name. */
export function recipientLabel(recipient: Addressed): string {
  if (!recipient.wallet || recipient.email) return recipient.email ?? '';
  const wallet = shortAddress(recipient.wallet);
  return recipient.recipientName && recipient.recipientName !== wallet ? `${recipient.recipientName} (${wallet})` : `the wallet ${wallet}`;
}
