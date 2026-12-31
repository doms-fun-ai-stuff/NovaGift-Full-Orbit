/**
 * The rules the gift form checks before anything is sent, matching the
 * server's: an exact XLM amount of at least 1 XLM with at most 7 decimals, a
 * recipient email and the sender's name as the recipient will see it.
 */
import { stroopsToXlm, xlmToStroops } from './stellarAmount';
import { isEmail } from './email';

export const MIN_GIFT_STROOPS = 10_000_000n; // 1 XLM, the server's minimum gift
export const SENDER_NAME_MAX = 60;
export const NOTE_MAX = 280;

/** The amount in stroops, or null when it is not an exact amount of at least 1 XLM. */
export function giftStroops(amount: string): bigint | null {
  try {
    const stroops = xlmToStroops(amount);
    return stroops >= MIN_GIFT_STROOPS ? stroops : null;
  } catch {
    return null;
  }
}

export const amountProblem = (amount: string): string | null =>
  giftStroops(amount) === null ? 'Enter an amount of at least 1 XLM, such as 5 or 2.5, with up to 7 decimals.' : null;

const FEE_STROOPS = 100n; // the network's lowest fee for one payment
const LEAST_RESERVE_STROOPS = 10_000_000n; // 1 XLM: what Stellar keeps in an account that holds nothing but XLM

/**
 * A warning (not a refusal: the balance may have changed since it was read) when the wallet cannot pay this amount,
 * or perhaps cannot. The server decides, with all that Stellar keeps in the account. The balance is not named: the
 * header shows it only when it is asked for.
 */
export function balanceWarning(amount: string, xlmHeld: string | null): string | null {
  const stroops = giftStroops(amount);
  if (stroops === null || xlmHeld === null) return null;
  const left = xlmToStroops(xlmHeld) - stroops - FEE_STROOPS;
  if (left < 0n) return 'When it was last read, your wallet held too little for this gift and the network fee.';
  if (left < LEAST_RESERVE_STROOPS) return 'This may be more than your wallet can pay: Stellar keeps part of its XLM in the account, usually 1 XLM or more.';
  return null;
}

export const emailProblem = (email: string): string | null =>
  isEmail(email) ? null : email.trim() ? 'Recipient email: this address cannot be used. Check it for a typo, such as a dot at the end or two dots together.' : "Enter the recipient's email address.";

export const senderNameProblem = (name: string): string | null =>
  name.trim() ? null : 'Enter your name, so the recipient knows who the gift is from.';

/**
 * A warning (not a refusal) when a brand-new wallet could not collect this amount.
 * The minimum comes from the server (useNewWalletMinimum); while it is unknown, no warning.
 */
export function newWalletWarning(amount: string, newWalletMinAtomic: string | bigint | null | undefined): string | null {
  if (newWalletMinAtomic === null || newWalletMinAtomic === undefined || newWalletMinAtomic === '') return null;
  const minimum = BigInt(newWalletMinAtomic);
  const stroops = giftStroops(amount);
  if (stroops === null || stroops >= minimum) return null;
  const min = stroopsToXlm(minimum);
  return `Gifts under ${min} XLM cannot reach a brand-new wallet: opening one on Stellar takes ${min} XLM. A recipient who already has a Stellar wallet can collect it.`;
}
