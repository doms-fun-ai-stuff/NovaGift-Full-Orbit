import { getSessionToken } from './session';

/**
 * The wallet the current Studio session belongs to (the session token's subject), or null without a session.
 * Only the public account id is returned, never the token. A session this tab may not use (another wallet's, or
 * one whose account the wallet has not confirmed yet) counts as no session.
 */
export function sessionWallet(): string | null {
  const payload = getSessionToken()?.split('.')[1];
  if (!payload) return null;
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const { sub } = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='))) as { sub?: unknown };
    return typeof sub === 'string' && /^G[A-Z2-7]{55}$/.test(sub) ? sub : null;
  } catch {
    return null;
  }
}
