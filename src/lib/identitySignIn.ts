// The server authenticates these claims. Here they only narrow which views may open.
export function identityClaims(value: string) {
  try {
    const payload = value.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { sub, network, accountStatus } = JSON.parse(atob(payload)) as Record<string, unknown>;
    if (typeof sub !== 'string') return null;
    return { wallet: sub, network, accountStatus };
  } catch {
    return null;
  }
}

function verifyWait(error: unknown) {
  // The auth bootstrap retains only the code and the sentence we produced here.
  const { message, retryAfterSeconds: seconds } = error as { message?: string; retryAfterSeconds?: number };
  if (message?.startsWith('Too many sign-in attempts for this wallet. Try again in ')) return message;
  if (seconds && Number.isSafeInteger(seconds) && seconds > 0) {
    return `Too many sign-in attempts for this wallet. Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`;
  }
}

export function signInRefusal(error: unknown): string | undefined {
  switch ((error as { code?: string } | null)?.code) {
    case 'verify_limit':
      return verifyWait(error) ?? 'Too many sign-in attempts for this wallet. Try again in a minute.';
    case 'unsupported_signers':
      return 'This wallet cannot sign in, because its own key alone cannot approve a payment from it.';
    case 'not_checked':
      return 'We couldn’t check this wallet on the ledger, so try signing in again shortly.';
  }
}

export function headerSignInError(error: unknown) {
  return signInRefusal(error) ?? 'Could not sign in. Approve the request in your wallet and try again.';
}
