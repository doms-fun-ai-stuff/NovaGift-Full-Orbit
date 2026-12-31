/**
 * Local development wallet (testnet only).
 *
 * Lets a developer use wallet-gated pages such as Studio Projects without a
 * browser wallet. The app generates a throwaway Stellar TESTNET keypair, keeps
 * it in this browser's localStorage and signs with it. Sign-in still goes
 * through the normal server SEP-10 challenge/verify flow.
 *
 * Enabled only when ALL of these hold:
 *   - running on the Vite dev server (import.meta.env.DEV)
 *   - VITE_DEV_WALLET=true
 *   - the app is configured for testnet
 * A production build sets import.meta.env.DEV to false, so this never activates there.
 */
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { accountExists } from '../stellarAccount';
import { friendbotUrl } from '../stellarNet';
import { announceBalanceChange } from '../walletBalance';

export const DEV_WALLET_ID = 'dev-wallet';
const LS_SECRET = 'novagift_dev_wallet_secret';
/**
 * The account of the key this browser made itself. A key that a browser test planted has no such mark: many journeys
 * need a wallet without an account, because the gift is what opens it, and the faucet must not do that for them.
 */
const LS_MADE_HERE = 'novagift_dev_wallet_made_here';
/** The accounts this page has asked the faucet for, or found in no need of it: once each while it is open. */
const lookedAfter = new Set<string>();

interface DevWalletEnv {
  DEV?: boolean;
  VITE_DEV_WALLET?: string;
  VITE_NETWORK?: string;
}

/** True only on the dev server, with the flag set, on testnet. */
export function isDevWalletEnabled(env: DevWalletEnv = import.meta.env): boolean {
  return env.DEV === true && env.VITE_DEV_WALLET === 'true' && (env.VITE_NETWORK ?? 'testnet') === 'testnet';
}

function readStoredKeypair(): Keypair | null {
  const secret = localStorage.getItem(LS_SECRET);
  if (!secret) return null;
  try {
    return Keypair.fromSecret(secret);
  } catch {
    localStorage.removeItem(LS_SECRET);
    return null;
  }
}

/**
 * Returns this browser's dev keypair, creating it on first use.
 * A new keypair is funded once with testnet XLM from Friendbot (best effort),
 * so flows that need a balance can work too. On another ledger see fundIfMissing.
 */
export function getDevKeypair(fund: (publicKey: string) => Promise<unknown> = fundWithFriendbot): Keypair {
  const existing = readStoredKeypair();
  if (existing) return existing;

  const keypair = Keypair.random();
  localStorage.setItem(LS_SECRET, keypair.secret());
  localStorage.setItem(LS_MADE_HERE, keypair.publicKey());
  lookedAfter.add(keypair.publicKey());
  void askFaucet(keypair.publicKey(), fund);
  return keypair;
}

/** Best effort: without the faucet the wallet works all the same, and only its account stays missing. */
function askFaucet(publicKey: string, fund: (publicKey: string) => Promise<unknown> = fundWithFriendbot): Promise<void> {
  return fund(publicKey).then(
    () => announceBalanceChange(publicKey),
    (error) => console.warn('[dev-wallet] Friendbot funding failed; the account stays unfunded:', error),
  );
}

/**
 * The simulation and the Testnet demo open on the same address, so this browser has one dev key for both, and a
 * simulation can be reset: its account may not exist on the ledger in use, and nothing on the page could help. Then
 * that ledger's own faucet is asked, as when the key was made. Only when the ledger clearly has no such account (not when
 * it did not answer), only for a key this browser made, and at most once for an account while the page is open.
 *
 * The wallet store calls it behind import.meta.env.DEV alone, so a production build does not contain it.
 */
export async function fundIfMissing(publicKey: string): Promise<void> {
  if (!isDevWalletEnabled() || lookedAfter.has(publicKey) || localStorage.getItem(LS_MADE_HERE) !== publicKey) return;
  lookedAfter.add(publicKey);
  if ((await accountExists(publicKey)) === false) await askFaucet(publicKey);
}

// VITE_FRIENDBOT_URL lets the local rig fund dev wallets on its simulated ledger.
export async function fundWithFriendbot(publicKey: string): Promise<void> {
  const res = await fetch(`${friendbotUrl()}?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) throw new Error(`Friendbot responded ${res.status}`);
}

/** Signs a transaction envelope XDR with the dev keypair. */
export function signWithDevWallet(xdr: string, networkPassphrase: string, keypair: Keypair = getDevKeypair()): string {
  const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
  tx.sign(keypair);
  return tx.toXDR();
}
