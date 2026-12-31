import { TransactionBuilder } from '@stellar/stellar-sdk';
import { identityClaims, signInRefusal } from './identitySignIn';
import { useWalletStore } from '../stores/useWalletStore';
import { ENV } from '../config/env';
import { signedBy, signedForPublicNetwork } from './wallet/signature';
import { WalletProblemError, type WalletProblem } from './wallet/walletProblems';

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

/** Shown as it is on the pages that sign in, so it says what a visitor can do. */
const UNREACHABLE = 'Studio cannot reach its server right now. Try again in a moment.';

/**
 * Detect network-level failures that indicate the backend server is unreachable.
 * Covers browser fetch (TypeError / "Failed to fetch"), Node.js (ECONNREFUSED in
 * message or cause.code), and Firefox-style "NetworkError" messages.
 */
function isBackendUnreachable(err: unknown): boolean {
  if (err instanceof TypeError) return true;

  const msg = err instanceof Error ? err.message : String(err);
  if (
    msg.includes('Failed to fetch') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('ERR_CONNECTION_REFUSED') ||
    msg.includes('NetworkError')
  ) {
    return true;
  }

  // Node.js attaches a `cause` with its own `code` on socket-level failures
  const cause = (err as { cause?: { code?: string } })?.cause;
  if (cause?.code === 'ECONNREFUSED' || cause?.code === 'ERR_CONNECTION_REFUSED') {
    return true;
  }

  return false;
}

type Login = { token: string; publicKey: string };
// One sign-in at a time per wallet. A sign-in belongs to the wallet that started it: another wallet never joins it.
let loginInflight: { wallet: string; promise: Promise<Login> } | null = null;

const connectedWallet = (): string => {
  const state = useWalletStore.getState();
  return state.connected ? state.publicKey : '';
};
const WALLET_CHANGED = 'The wallet changed while it was signing in, so that sign-in was not used.';

/**
 * A failed sign-in step as one message: the server's own sentence when it sends
 * one (every sign-in error now has a message), otherwise the step, status and code.
 */
async function failure(res: Response, step: string): Promise<{ code?: string; message: string; retryAfterSeconds?: number }> {
  try {
    const body = (await res.json()) as { error?: unknown; message?: unknown; retryAfterSeconds?: number };
    const header = Number(res.headers?.get('Retry-After'));
    const retryAfterSeconds = header > 0 ? header : body.retryAfterSeconds;
    const code = typeof body.error === 'string' ? body.error : undefined;
    if (typeof body.message === 'string' && body.message.trim()) return { code, retryAfterSeconds, message: body.message };
    return { code, retryAfterSeconds, message: `${step} failed (${res.status}): ${code ?? res.statusText}` };
  } catch {
    return { message: `${step} failed (${res.status}): ${(await res.text().catch(() => '')) || res.statusText}` };
  }
}

/**
 * The wallet's answer to the challenge, when this account signed it for the public network instead of ours: the server
 * would refuse it as another wallet's. Null for every other answer, also one that cannot be read here: those are the
 * server's to judge.
 */
function challengeSignedElsewhere(signedXdr: string, publicKey: string): WalletProblem | null {
  try {
    const tx = TransactionBuilder.fromXDR(signedXdr, ENV.NETWORK_PASSPHRASE);
    return signedBy(tx, publicKey) ? null : signedForPublicNetwork(tx, publicKey);
  } catch {
    return null;
  }
}

// A challenge that expired or was already used is replaced once, rather than failing the sign-in.
const STALE_CHALLENGE = new Set(['challenge_expired', 'challenge_used']);

/** After this pause a challenge whose request got no answer is asked for once more. */
const CHALLENGE_AGAIN_MS = 1000;

async function loginWithWalletOnce(retried = false, started?: (publicKey: string) => void): Promise<Login> {
  const base = ENV.API_URL.replace(/\/$/, '');
  const state = useWalletStore.getState();

  // Reuse existing wallet connection if already connected
  let publicKey = '';
  if (state.connected && state.publicKey) {
    publicKey = state.publicKey;
  } else {
    // Not connected — try restore then connect
    const { restore, connect } = state;
    let result = await restore();
    if (!result.connected) {
      result = await connect();
    }
    if (!result.connected || !result.publicKey) {
      throw new AuthError('Wallet connection required', 'WALLET_DISCONNECTED');
    }
    publicKey = result.publicKey;
  }
  started?.(publicKey);
  // The wallet this sign-in is for. If the tab's wallet is another one (or none) by the time a step ends, the
  // sign-in stops there: nothing is signed for, and no session is handed to, a wallet that did not start it.
  const connectedAtStart = connectedWallet();
  const assertSameWallet = () => {
    if (connectedWallet() !== connectedAtStart) throw new AuthError(WALLET_CHANGED, 'WALLET_CHANGED');
  };

  const { signXdr } = state;

  // 1) Get challenge from server
  let ch: Record<string, unknown>;
  const requestChallenge = async (): Promise<Record<string, unknown>> => {
    const res = await fetch(`${base}/auth/sep10/challenge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: publicKey }),
    });
    if (!res.ok) {
      const { message } = await failure(res, 'Challenge request');
      throw new AuthError(message, 'CHALLENGE_FAILED');
    }
    return res.json();
  };
  try {
    // A request that got no answer (Chrome drops every request in flight when the machine's network changes) is made
    // once more: it signs nobody in, and the wallet has not been asked yet. No later step is ever repeated for this.
    ch = await requestChallenge().catch(async (err) => {
      if (!isBackendUnreachable(err)) throw err;
      await new Promise((resolve) => setTimeout(resolve, CHALLENGE_AGAIN_MS));
      assertSameWallet();
      return requestChallenge();
    });
  } catch (err) {
    if (err instanceof AuthError) throw err;
    if (isBackendUnreachable(err)) {
      throw new AuthError(
        UNREACHABLE,
        'BACKEND_UNREACHABLE',
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new AuthError(`Challenge request failed: ${msg}`, 'CHALLENGE_FAILED');
  }

  assertSameWallet();

  if (ch.networkPassphrase !== undefined && ch.networkPassphrase !== ENV.NETWORK_PASSPHRASE) {
    throw new AuthError('The sign-in network differs from Testnet. Check your connection and try again.', 'WRONG_NETWORK');
  }

  // 2) Sign challenge XDR in wallet
  const challengeXdr = ch.xdr ?? ch.transaction ?? ch.tx ?? ch.challengeXdr;
  if (!challengeXdr) {
    throw new Error('No challenge XDR received');
  }

  let signedXDR: string;
  try {
    signedXDR = await signXdr(challengeXdr as string, publicKey);
  } catch (signErr) {
    // xBull (and some wallets) throw when their internal session is stale
    const msg = signErr instanceof Error ? signErr.message : String(signErr);
    const name = signErr instanceof Error ? signErr.name : '';
    if (
      msg.includes('Decrypted message is null') ||
      msg.includes('EmptyError') ||
      name === 'EmptyError'
    ) {
      throw new AuthError(
        'Wallet session expired. Please reconnect your wallet and try again.',
        'WALLET_SESSION_STALE',
      );
    }
    throw signErr;
  }
  // Said here, before anything is sent: a signature for the public network is dropped, not handed to the server.
  const elsewhere = challengeSignedElsewhere(signedXDR, publicKey);
  if (elsewhere) throw new WalletProblemError(elsewhere);

  // 3) Verify with server → get JWT
  let v: Record<string, unknown>;
  try {
    const res = await fetch(`${base}/auth/sep10/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signedXDR, transaction: signedXDR }),
    });
    if (!res.ok) {
      const { code, message, retryAfterSeconds } = await failure(res, 'Verify request');
      if (!retried && code && STALE_CHALLENGE.has(code)) {
        assertSameWallet();
        return loginWithWalletOnce(true);
      }
      const refusal = signInRefusal({ code, retryAfterSeconds });
      if (code && refusal) throw new AuthError(refusal, code);
      throw new AuthError(message, 'VERIFY_FAILED');
    }
    v = await res.json();
  } catch (err) {
    if (err instanceof AuthError) throw err;
    if (isBackendUnreachable(err)) {
      throw new AuthError(
        UNREACHABLE,
        'BACKEND_UNREACHABLE',
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new AuthError(`Verify request failed: ${msg}`, 'VERIFY_FAILED');
  }

  const token = (v.token ?? v.jwt) as string | undefined;
  if (!token) {
    throw new Error('No token received from verification');
  }

  assertSameWallet();
  if (ch.networkPassphrase !== undefined || v.accountStatus !== undefined) {
    const claims = identityClaims(token);
    if (!claims || claims.wallet !== publicKey || claims.network !== ch.networkPassphrase ||
        (v.sub !== undefined && v.sub !== publicKey) || claims.accountStatus !== v.accountStatus) {
      throw new AuthError('The wallet or network changed. Please sign in again.', 'WRONG_NETWORK');
    }
  }
  // The wallet signed the challenge for this account and the server accepted it: the account is confirmed.
  if (useWalletStore.getState().accountUnconfirmed) useWalletStore.setState({ accountUnconfirmed: false });
  return { token, publicKey };
}

/**
 * Single-flight login guard, per wallet.
 * Prevents duplicate SEP-10 challenge/sign/verify requests from concurrent callers for the same wallet
 * (for example StrictMode remounts in development). A caller for another wallet starts its own sign-in; the
 * earlier one ends with WALLET_CHANGED when it notices. Store the token with setSessionToken, which refuses a
 * token that is not for the wallet connected at that moment.
 */
export async function loginWithWallet(): Promise<Login> {
  const wallet = connectedWallet();
  if (loginInflight && loginInflight.wallet === wallet) {
    return loginInflight.promise;
  }

  const mine = { wallet, promise: Promise.resolve(null as unknown as Login) };
  // A sign-in that first has to connect learns its wallet on the way: later callers for that wallet join it.
  mine.promise = loginWithWalletOnce(false, (publicKey) => {
    mine.wallet = publicKey;
  });
  loginInflight = mine;
  try {
    return await mine.promise;
  } finally {
    if (loginInflight === mine) loginInflight = null;
  }
}
