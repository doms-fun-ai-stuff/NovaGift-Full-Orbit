import type { WalletProblemKind } from './walletProblems';

/** Studio sign-in error codes for wallet-side outcomes; the Connect wallet panel explains each one. */
export const WALLET_AUTH_CODES: Partial<Record<WalletProblemKind, string>> = {
  rejected: 'WALLET_REJECTED',
  wrong_network: 'WRONG_NETWORK',
  no_wallet: 'NO_WALLET',
  no_answer: 'WALLET_NO_ANSWER',
};

const WALLET_CODES = new Set(Object.values(WALLET_AUTH_CODES));

/** True for sign-in outcomes the Connect wallet panel explains (not server or session errors). */
export function isWalletAuthError(error: { code?: string } | null): boolean {
  return !!error?.code && WALLET_CODES.has(error.code);
}
