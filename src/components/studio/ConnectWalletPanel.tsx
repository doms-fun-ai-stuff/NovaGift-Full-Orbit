import { useEffect, useState } from 'react';
import { useWalletStore } from '@/stores/useWalletStore';
import { devWalletSignedOut, usesDevWallet } from '@/lib/wallet/devWalletSession';
import { SIGNED_OUT_ELSEWHERE, useSignedOutElsewhere } from '@/lib/walletScope';
import { isFreighterInstalled, type ConnectResult } from '@/lib/wallet/kit';
import { classifyWalletError, WALLET_MESSAGES } from '@/lib/wallet/walletProblems';
import type { AuthErrorInfo } from '@/hooks/useStudioAuthBootstrap';
import { isWalletAuthError, WALLET_AUTH_CODES } from '@/lib/wallet/walletAuthCodes';

type Feedback = { message: string; neutral?: boolean; installLinks?: boolean };

function fromSignIn(error: AuthErrorInfo | null): Feedback | null {
  if (!isWalletAuthError(error)) return null;
  if (error?.code === WALLET_AUTH_CODES.rejected) {
    return { neutral: true, message: 'You declined the sign-in in your wallet. Nothing was signed; connect again when you are ready.' };
  }
  return { message: error?.message ?? '', installLinks: error?.code === WALLET_AUTH_CODES.no_wallet };
}

// Closing the wallet list is a choice, not a failure, so it shows nothing.
function fromConnect(result: ConnectResult): Feedback | null {
  if (result.connected || result.outcome === 'cancelled') return null;
  if (result.outcome === 'timed_out') return { message: WALLET_MESSAGES.no_answer };
  const problem = classifyWalletError(result.error ?? '');
  if (problem?.kind === 'rejected') return { neutral: true, message: problem.message };
  if (problem?.kind === 'no_wallet') return { message: problem.message, installLinks: true };
  return { message: `Your wallet could not connect: ${result.error || 'it did not share an account'}.` };
}

const InstallLink = () => (
  <span className="block mt-1">
    <a href="https://varialwallet.com" target="_blank" rel="noreferrer" className="underline">
      Get Varial
    </a>
  </span>
);

/**
 * The one way into Studio when signed out: connect a wallet, then approve a
 * sign-in (SEP-10) in it. Connecting starts the sign-in automatically; when the
 * wallet is already connected, the button asks for the sign-in again.
 */
export function ConnectWalletPanel({ authError, retry }: { authError: AuthErrorInfo | null; retry: () => void }) {
  const connected = useWalletStore((s) => s.connected);
  const [connecting, setConnecting] = useState(false);
  const [connectFeedback, setConnectFeedback] = useState<Feedback | null>(null);
  const [freighterFound, setFreighterFound] = useState<boolean | null>(null);
  // With the local dev wallet no browser wallet is involved: after Sign out the page says so, not "Varial was not found".
  const devWallet = usesDevWallet();
  const signedOut = !connected && devWalletSignedOut();
  // Another tab signed out or changed wallet, and this tab followed: say so, whatever the wallet.
  const elsewhere = useSignedOutElsewhere() && !connected;

  useEffect(() => {
    if (devWallet) return;
    let live = true;
    isFreighterInstalled()
      .then((found) => live && setFreighterFound(found))
      .catch(() => live && setFreighterFound(false));
    return () => {
      live = false;
    };
  }, [devWallet]);

  const connect = async () => {
    setConnectFeedback(null);
    if (connected) return retry(); // only the sign-in is missing
    setConnecting(true);
    try {
      setConnectFeedback(fromConnect(await useWalletStore.getState().connect()));
    } finally {
      setConnecting(false);
    }
  };

  const feedback = connectFeedback ?? fromSignIn(authError);

  return (
    <div className="space-y-3 text-center">
      <button
        type="button"
        data-testid="connect-wallet"
        onClick={connect}
        disabled={connecting}
        className="btn-granite-primary rounded-full disabled:opacity-50"
      >
        {connecting ? 'Opening your wallet…' : connected ? 'Sign in with your wallet' : signedOut ? 'Sign in' : 'Connect wallet'}
      </button>
      {signedOut && (
        <p data-testid="signed-out" role="status" className="text-sm text-slate-700 dark:text-slate-300">
          Signed out. Sign in to continue.
        </p>
      )}
      {elsewhere && (
        <p data-testid="signed-out-why" role="status" className="text-sm text-slate-700 dark:text-slate-300">
          {SIGNED_OUT_ELSEWHERE}
        </p>
      )}
      <p className="text-sm text-slate-600 dark:text-slate-400">
        Your wallet will ask you to approve a sign-in to NovaGift Studio. It is not a payment and moves no funds.
      </p>
      {!devWallet && freighterFound === false && (
        <p className="text-xs text-slate-500">
          Varial (formerly Freighter) was not found in this browser. Install it, or choose another wallet from the list.
        </p>
      )}
      {feedback && (
        <p
          data-testid="wallet-feedback"
          role={feedback.neutral ? 'status' : 'alert'}
          className={`text-sm ${feedback.neutral ? 'text-slate-600 dark:text-slate-400' : 'text-red-700 dark:text-red-300'}`}
        >
          {feedback.message}
          {feedback.installLinks && <InstallLink />}
        </p>
      )}
    </div>
  );
}
