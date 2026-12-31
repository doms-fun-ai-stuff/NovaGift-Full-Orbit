import { useEffect, useRef, useState, useCallback } from 'react';
import { useWalletStore } from '@/stores/useWalletStore';
import { getSessionToken, onSessionChanged, setSessionToken } from '@/lib/session';
import { loginWithWallet, AuthError } from '@/lib/auth';
import { classifyWalletError } from '@/lib/wallet/walletProblems';
import { WALLET_AUTH_CODES } from '@/lib/wallet/walletAuthCodes';
import { signsWithoutPopup } from '@/lib/wallet/kit';
import { DEV_WALLET_ID } from '@/lib/wallet/devWallet';

export interface AuthErrorInfo {
  message: string;
  code?: string;
}

interface StudioAuthBootstrapResult {
  /** True while the SEP-10 login is in progress (including first render when needed) */
  bootstrapping: boolean;
  /** True when a valid session token exists */
  hasSession: boolean;
  /** Non-null if auth bootstrap failed */
  authError: AuthErrorInfo | null;
  /** Retry the bootstrap manually (user-driven) */
  retry: () => void;
}

/** Minimum ms between bootstrap attempts to prevent prompt spam. */
const COOLDOWN_MS = 5_000;

/**
 * Lightweight auth bootstrap for Studio pages.
 * If the wallet is connected but there's no valid session token,
 * runs SEP-10 login exactly once (single-flight guard + cooldown).
 *
 * IMPORTANT: `bootstrapping` is synchronously `true` on the very first render
 * when wallet is connected and no session exists, preventing premature query firing.
 */
export function useStudioAuthBootstrap(): StudioAuthBootstrapResult {
  // The connected account, not just "connected": a sign-in is for one wallet, and another wallet starts its own.
  const wallet = useWalletStore((s) => (s.connected ? s.publicKey : ''));
  const connected = !!wallet;
  // On page load the stored wallet is read first (Freighter is asked which account it is on). Until that
  // answers, nobody is signed in and nothing private is asked for: pages show their loading state, not a
  // Connect prompt that would vanish a moment later.
  const restoring = useWalletStore((s) => s.restoring) === true;
  const walletType = useWalletStore((s) => s.walletType);
  // Pop-up wallets (xBull's web wallet, Albedo) are blocked outside a click, so they
  // sign in from the Connect wallet button instead of automatically.
  const autoSignIn = connected && (walletType === DEV_WALLET_ID || signsWithoutPopup(walletType));

  // Compute initial state synchronously so the first render already blocks queries
  const [bootstrapping, setBootstrapping] = useState(
    () => autoSignIn && !getSessionToken()
  );
  const [hasSession, setHasSession] = useState(() => !!getSessionToken());
  const [authError, setAuthError] = useState<AuthErrorInfo | null>(null);
  const inflightRef = useRef<{ wallet: string; promise: Promise<void> } | null>(null);
  const lastAttemptRef = useRef<{ wallet: string; at: number }>({ wallet: '', at: 0 });

  const runBootstrap = useCallback(async () => {
    // Already have a valid token — sync state and bail
    if (getSessionToken()) {
      setHasSession(true);
      setBootstrapping(false);
      return;
    }
    // Wallet not connected — can't auth
    if (!connected) {
      setBootstrapping(false);
      return;
    }
    // Single-flight: if a login for this wallet is already running, await it
    if (inflightRef.current?.wallet === wallet) {
      await inflightRef.current.promise;
      return;
    }
    // Cooldown: prevent rapid re-attempts from background failures (another wallet's attempt does not count)
    const now = Date.now();
    if (lastAttemptRef.current.wallet === wallet && now - lastAttemptRef.current.at < COOLDOWN_MS) {
      setBootstrapping(false);
      return;
    }
    lastAttemptRef.current = { wallet, at: now };

    setBootstrapping(true);
    setAuthError(null);

    const mine = { wallet, promise: Promise.resolve() };
    // A sign-in that ends after another wallet's began (or after this wallet left) reports nothing here:
    // the state on screen belongs to the newer one.
    const current = () => inflightRef.current === mine;
    mine.promise = (async () => {
      try {
        const { token } = await loginWithWallet();
        // Refused unless the token is for the wallet connected right now.
        const installed = setSessionToken(token);
        if (current()) setHasSession(installed && !!getSessionToken());
      } catch (err) {
        if (!current() || (err instanceof AuthError && err.code === 'WALLET_CHANGED')) return;
        const problem = err instanceof AuthError ? null : classifyWalletError(err);
        const msg = problem?.message ?? (err instanceof Error ? err.message : 'Authentication failed');
        const code = err instanceof AuthError ? err.code : problem ? WALLET_AUTH_CODES[problem.kind] : undefined;
        setAuthError({ message: msg, code });
      } finally {
        if (current()) {
          setBootstrapping(false);
          inflightRef.current = null;
        }
      }
    })();

    inflightRef.current = mine;
    await mine.promise;
  }, [connected, wallet]);

  // Auto-run on mount / when wallet connects
  useEffect(() => {
    if (autoSignIn && !getSessionToken()) {
      runBootstrap();
    } else {
      // Sync state if token appeared externally (e.g., another tab)
      setHasSession(!!getSessionToken());
      setBootstrapping(false);
    }
  }, [autoSignIn, runBootstrap]);

  // A session for this wallet that appears later (signed in from another tab, or by another part of the page)
  // is picked up. A session that goes away (expired, refused by the server for any request of this tab, removed
  // in another tab) is followed at once too: the page that needed it stops showing what it loaded with it and
  // offers the way back in. It does not sign in again by itself: that is the person's press (review A5).
  useEffect(
    () =>
      onSessionChanged(() => {
        if (!getSessionToken()) {
          setHasSession(false);
          return;
        }
        setHasSession(true);
        if (!inflightRef.current) setBootstrapping(false);
      }),
    [],
  );

  const retry = useCallback(() => {
    // User-driven retry: reset cooldown so it runs immediately
    lastAttemptRef.current = { wallet: '', at: 0 };
    setAuthError(null);
    runBootstrap();
  }, [runBootstrap]);

  return { bootstrapping: bootstrapping || restoring, hasSession, authError, retry };
}
