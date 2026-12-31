/**
 * Test seam for the local dev wallet (rig only).
 *
 * The dev wallet signs at once and without asking, so a browser test could never see what an organizer sees
 * when a real wallet declines, answers late, never answers, or is switched to another account. A test plants
 * one of these in this browser's localStorage:
 *
 *   novagift_dev_wallet_next_signature = "decline"       the next signature is refused, as a wallet refuses
 *                                      = "delay:<ms>"    the next signature arrives after <ms>
 *                                      = "lost:<ms>"     the next signature never arrives; after <ms> the page
 *                                                        hears "no answer" (a real wallet takes 120 s)
 *   novagift_dev_wallet_secret_2       a second account's key, planted by the test (never created here)
 *   novagift_dev_wallet_account = "2"  the wallet now uses that second account; remove it to switch back
 *
 * The first is used once and removed when read. It only ever refuses or delays: nothing here approves,
 * builds, changes or submits a transaction, and no price, balance or receipt is simulated here.
 *
 * VITE_DEV_WALLET_PROMPT=true (a build setting, not a storage key) makes the dev wallet ask a person before it
 * signs: see devWalletPrompt.ts. A planted "decline" or "lost" is obeyed and no prompt is shown (neither signs
 * anything). A planted "delay" only delays: with the prompt on, the person is still asked afterwards, so
 * nothing left in a browser's storage can make the walkthrough's wallet sign unseen (second review, minor).
 *
 * It is reached only from the wallet store's dev-wallet branches, each behind `import.meta.env.DEV`, which a
 * production build replaces with `false`: there this module is unreferenced and left out of the bundle.
 */
import { Keypair } from '@stellar/stellar-sdk';
import { getDevKeypair, signWithDevWallet } from './devWallet';
import { storedSessionWallet } from '@/lib/session';
import { askDevWallet, devWalletPromptOn, isSignInChallenge } from './devWalletPrompt';
import { SignNotWantedError } from './signNotWanted';
import { WALLET_MESSAGES, WalletProblemError } from './walletProblems';

export const DEV_NEXT_SIGNATURE = 'novagift_dev_wallet_next_signature';
export const DEV_SECOND_SECRET = 'novagift_dev_wallet_secret_2';
export const DEV_ACCOUNT = 'novagift_dev_wallet_account';

/** A wait a test may ask for: at most the real wallet timeout, so a typo cannot hang a page for good. */
const MAX_WAIT_MS = 120_000;
type NextSignature = { kind: 'decline' } | { kind: 'delay' | 'lost'; ms: number };

/** Reads the planted instruction and removes it, whatever it says: it applies to one signature only. */
function takeNextSignature(): NextSignature | null {
  const raw = localStorage.getItem(DEV_NEXT_SIGNATURE);
  if (raw === null) return null;
  localStorage.removeItem(DEV_NEXT_SIGNATURE);
  if (raw === 'decline') return { kind: 'decline' };
  const timed = /^(delay|lost):(\d{1,6})$/.exec(raw);
  if (!timed) return null;
  return { kind: timed[1] as 'delay' | 'lost', ms: Math.min(Number(timed[2]), MAX_WAIT_MS) };
}

/** The words a wallet uses, so the page classifies it exactly as it would a real refusal. */
const DECLINED = 'The user rejected this request.';
/** Said when the wallet closed its own request because the account or the session was no longer the same. */
export const CLOSED_BY_WALLET = "The wallet's account or your Studio session changed while the wallet was asking, so the wallet closed the request without signing.";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The account the dev wallet uses now: the second planted one when the test selected it, else the first. */
export function activeDevKeypair(): Keypair {
  if (localStorage.getItem(DEV_ACCOUNT) === '2') {
    const secret = localStorage.getItem(DEV_SECOND_SECRET);
    try {
      if (secret) return Keypair.fromSecret(secret);
    } catch {
      // Not a key: the first account stays in use.
    }
  }
  return getDevKeypair();
}

/**
 * Signs like the dev wallet, after obeying the planted instruction for this one signature.
 *
 * With the simulated wallet prompt on (devWalletPrompt.ts) the person is asked first and nothing is signed
 * until they approve; Decline answers exactly as a planted "decline" does. A planted "decline" or "lost" wins
 * without a prompt (it signs nothing); a planted "delay" waits and then the person is asked all the same.
 * Signing in (the server's sign-in challenge, which can move nothing) is never asked about.
 *
 * The prompt follows the account: when the wallet's account or the Studio
 * session changes while it is open, it closes without signing, and the page hears "account changed". When nobody has
 * answered by the transaction's own time limit it closes without signing too, and the page hears that ("expired").
 *
 * `request` is what the page said when it asked (the wallet store has already asked `mayAsk` once): `mayAsk` is
 * asked again immediately before the prompt opens, since a planted delay or the read of the account may have let
 * the page move on; and `account` is the account the transaction was prepared for: for any other account the
 * prompt does not open at all (third review of the prototype, Serious 6).
 */
export type SigningRequest = { mayAsk?: () => boolean; account?: string };
export async function signWithDevWalletSeam(xdr: string, networkPassphrase: string, request: SigningRequest = {}): Promise<string> {
  const next = takeNextSignature();
  if (next?.kind === 'decline') throw new Error(DECLINED);
  if (next?.kind === 'lost') {
    await wait(next.ms);
    throw new WalletProblemError({ kind: 'no_answer', message: WALLET_MESSAGES.no_answer });
  }
  if (next?.kind === 'delay') await wait(next.ms);
  if (devWalletPromptOn() && !isSignInChallenge(xdr, networkPassphrase)) {
    // The account the prompt names is the account that signs; if another is selected while it is open, or
    // the session it was opened in ends or becomes another account's, it closes and nothing is signed.
    const keypair = activeDevKeypair();
    const account = keypair.publicKey();
    // Asked for another account than the wallet uses now: its details are never shown under this account.
    if (request.account && request.account !== account) throw new WalletProblemError({ kind: 'account_changed', message: CLOSED_BY_WALLET });
    if (request.mayAsk && !request.mayAsk()) throw new SignNotWantedError();
    const session = storedSessionWallet();
    let closed = false;
    let timeOver = false;
    const approved = await askDevWallet(xdr, networkPassphrase, account, {
      stillCurrent: () => activeDevKeypair().publicKey() === account && storedSessionWallet() === session,
      onClosed: () => (closed = true),
      onTimeOver: () => (timeOver = true),
    });
    if (closed) throw new WalletProblemError({ kind: 'account_changed', message: CLOSED_BY_WALLET });
    if (timeOver) throw new WalletProblemError({ kind: 'expired', message: WALLET_MESSAGES.expired });
    if (!approved) throw new Error(DECLINED);
    return signWithDevWallet(xdr, networkPassphrase, keypair);
  }
  return signWithDevWallet(xdr, networkPassphrase, activeDevKeypair());
}
