/**
 * Plain-language handling of what can go wrong between NovaGift and a real
 * wallet app (Freighter, xBull, ...). Wallets report problems inconsistently
 * (Freighter throws bare strings, xBull "Request rejected from the wallet"),
 * so they are classified here into a few kinds the UI can explain, each with
 * a next step.
 */
import { shortAddress } from '../stellarAddress';

export type WalletProblemKind =
  | 'no_wallet' // the chosen wallet extension is missing or locked
  | 'wrong_network' // the wallet is not on the network NovaGift uses
  | 'rejected' // the user declined in the wallet: not a failure of the app
  | 'no_answer' // the wallet never answered (often a blocked popup)
  | 'expired' // the wallet closed its own request, unsigned, when the transaction's time limit passed (the rig's simulated wallet)
  | 'account_changed' // the wallet's active account is not the one required
  | 'unfunded' // the account does not exist on the network yet
  | 'session_expired'; // the wallet's own session went stale (xBull)

export type WalletProblem = { kind: WalletProblemKind; message: string; address?: string };

export class WalletProblemError extends Error {
  constructor(readonly problem: WalletProblem) {
    super(problem.message);
    this.name = 'WalletProblemError';
  }
}

export const NETWORK_NAME = 'Testnet';

export const WALLET_MESSAGES = {
  no_wallet:
    'No wallet extension answered in this browser. Install Varial (formerly Freighter) from varialwallet.com, unlock it, reload this page and connect again.',
  rejected: 'You declined in your wallet, so nothing was signed.',
  no_answer:
    'Your wallet did not answer. If a wallet window was blocked, allow pop-ups for this site, then try again.',
  expired: "Your wallet closed its request without signing: by this device's clock, its time limit passed before you answered.",
  session_expired: "Your wallet's connection expired. Reconnect your wallet, then try again.",
} as const;

/** `signed`: the wallet did sign, for its own network. "Nothing was signed" would be untrue then; NovaGift drops that signature. */
export function wrongNetworkProblem(walletNetwork: string, signed = false): WalletProblem {
  const current = walletNetwork ? `set to ${walletNetwork}` : 'not on Testnet';
  return {
    kind: 'wrong_network',
    message: `Your wallet is ${current}. Switch it to ${NETWORK_NAME} in the wallet's settings, then try again. ${signed ? 'NovaGift did not send this signature.' : 'Nothing was signed.'}`,
  };
}

/** `networkName` is how the UI names the network ("Stellar Testnet", "Local simulation"). */
export function unfundedProblem(address: string, networkName: string = NETWORK_NAME): WalletProblem {
  return {
    kind: 'unfunded',
    address,
    message: `Your wallet account is not funded on ${networkName} yet. Get free test XLM from Friendbot, then check again.`,
  };
}

export function accountChangedProblem(active: string, required: string): WalletProblem {
  return {
    kind: 'account_changed',
    message: `Your wallet is using account ${shortAddress(active)}, but this event belongs to ${shortAddress(required)}. Switch to that account in your wallet, then try again. Nothing was signed.`,
  };
}


const textOf = (error: unknown): string => {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return `${error.name} ${error.message}`;
  const message = (error as { message?: unknown })?.message;
  return typeof message === 'string' ? message : '';
};

/** "Rejected by the user" as Albedo numbers it (intent-errors.js). Its other codes are other faults. */
const DECLINED_CODE = -4;
/** Rabet's word for it. Its others ("not-connected", "invalid-xdr" and so on) are other faults. */
const DECLINED_WORD = 'user-rejected';

/**
 * Whether an answer that is no text and no Error says "no": Albedo's `{ error: { message, code } }` by its code alone,
 * Rabet's `{ error: 'user-rejected' }` by that very word. Whatever else such an answer carries does not count.
 */
export function declinedAnswer(answer: unknown): boolean {
  if (typeof answer !== 'object' || answer === null || answer instanceof Error) return false;
  const { code, error } = answer as { code?: unknown; error?: unknown };
  return code === DECLINED_CODE || error === DECLINED_WORD || (error as { code?: unknown } | null | undefined)?.code === DECLINED_CODE;
}

/** The wallet problem an error describes, or null when it is not a wallet problem. */
export function classifyWalletError(error: unknown): WalletProblem | null {
  if (error instanceof WalletProblemError) return error.problem;
  if (declinedAnswer(error)) return { kind: 'rejected', message: WALLET_MESSAGES.rejected };
  const text = textOf(error);
  if (/Decrypted message is null|decryption failed|EmptyError|no elements in sequence/i.test(text)) {
    return { kind: 'session_expired', message: WALLET_MESSAGES.session_expired };
  }
  if (/declin|reject|denied|cancel/i.test(text)) {
    return { kind: 'rejected', message: WALLET_MESSAGES.rejected };
  }
  if (/not connected|not installed|not available|no wallet/i.test(text)) {
    return { kind: 'no_wallet', message: WALLET_MESSAGES.no_wallet };
  }
  return null;
}
