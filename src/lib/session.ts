const LS_KEY = 'auth_token';

// Stands in for storage only when storage is unavailable (private-mode quirks). While storage works it is the
// truth for every tab: a session another tab removed or replaced is never used from this tab's memory.
let memory: string | null = null;

/**
 * Who may use the session in this tab: the wallet connected here that has confirmed its account, or '' when
 * there is none. Bound by lib/walletScope (watchWalletScope, called from main.tsx before the app renders).
 */
let walletInThisTab: (() => string) | null = null;
export function bindSessionWallet(read: () => string): void {
  walletInThisTab = read;
}
/**
 * Where no wallet is bound (a part used on its own, as in a unit test), the weaker rule that needs no wallet
 * still holds: the wallet whose session this tab has used so far. A session that turns up in storage for
 * another wallet was put there by another tab and is not adopted here.
 */
let ownerSoFar: string | null = null;

/** Where a session change came from: this tab (sign-in, sign-out, expiry) or another tab of the same browser. */
export type SessionChangeOrigin = 'here' | 'another-tab';
const listeners = new Set<(origin: SessionChangeOrigin) => void>();

/**
 * Calls back whenever the stored session is set, removed or replaced, in this tab or in another one.
 * Read the new state with getSessionToken() or sessionWallet(); the callback carries no token.
 */
export function onSessionChanged(listener: (origin: SessionChangeOrigin) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const lostListeners = new Set<() => void>();
/**
 * Calls back when this tab loses the session it could use: it was removed, expired or refused, or replaced by
 * another wallet's. Not on a first sign-in, and not when the same wallet signs in again. Whatever was loaded
 * with the lost session must go at once (the request cache, private views).
 */
export function onSessionLost(listener: () => void): () => void {
  observe(); // from here on a loss is noticed, whenever the session itself was stored
  lostListeners.add(listener);
  return () => {
    lostListeners.delete(listener);
  };
}

// The wallet whose session this tab could use when it was last looked at ('' = one that names no wallet).
let seenOwner: string | null = null;
let generation = 0;
/** Looks at the session now; true when the one this tab could use is gone since the last look. */
function observe(): boolean {
  const token = peek();
  const owner = token && usableHere(token) ? (ownerOf(token) ?? '') : null;
  const lost = seenOwner !== null && owner !== seenOwner;
  if (lost) generation += 1;
  seenOwner = owner;
  return lost;
}
/**
 * A number that goes up every time this tab loses the session it could use (see onSessionLost). Something private
 * that was read under one value must not be shown under another, even when the same wallet has signed in again
 * in between.
 */
export function sessionGeneration(): number {
  observe();
  return generation;
}

function changed(origin: SessionChangeOrigin): void {
  if (observe()) [...lostListeners].forEach((listener) => listener());
  [...listeners].forEach((listener) => listener(origin));
}

/**
 * Decode a base64url string (JWT uses `-` for `+`, `_` for `/`, and omits `=` padding).
 */
function base64UrlDecode(str: string): string {
  // Convert base64url chars to standard base64
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  // Add required `=` padding
  const pad = base64.length % 4;
  if (pad === 2) base64 += '==';
  else if (pad === 3) base64 += '=';
  return atob(base64);
}

/** Returns true if token is expired or un-parseable. */
function isExpired(token: string): boolean {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const payload = JSON.parse(base64UrlDecode(parts[1]));
    if (!payload.exp) return false; // No expiry claim — treat as valid
    // 30-second buffer so we don't use a token that expires mid-request
    return Date.now() / 1000 > payload.exp - 30;
  } catch {
    return true;
  }
}

/** The wallet a session token was issued to (its subject), or null when it cannot be read. */
function ownerOf(token: string): string | null {
  try {
    const { sub } = JSON.parse(base64UrlDecode(token.split('.')[1])) as { sub?: unknown };
    return typeof sub === 'string' && sub ? sub : null;
  } catch {
    return null;
  }
}

function remove(): void {
  memory = null;
  try {
    localStorage.removeItem(LS_KEY);
  } catch {
    // localStorage unavailable
  }
}

/** The stored session as it is, without removing an expired one (so that looking at it changes nothing). */
function peek(): string | null {
  let token: string | null;
  try {
    token = localStorage.getItem(LS_KEY);
  } catch {
    token = memory;
  }
  return token && !isExpired(token) ? token : null;
}

/** The stored session, whoever it belongs to; an expired one is removed. Never attached to a request as it is. */
function stored(): string | null {
  let token: string | null;
  try {
    token = localStorage.getItem(LS_KEY);
    memory = token;
  } catch {
    token = memory; // localStorage unavailable (SSR, private mode)
  }
  if (!token) return null;
  if (isExpired(token)) {
    remove();
    // Often reached while a component renders: listeners hear about it right after, not in the middle.
    queueMicrotask(() => changed('here'));
    return null;
  }
  return token;
}

/** A session is for one wallet: only that wallet, connected in this tab and confirmed by the wallet app, may use it. */
function usableHere(token: string): boolean {
  const owner = ownerOf(token);
  if (walletInThisTab) {
    const wallet = walletInThisTab();
    return !!wallet && owner === wallet;
  }
  ownerSoFar ??= owner;
  return owner === ownerSoFar;
}

/** The wallet the stored session belongs to, whether or not this tab may use it. Only the public account id. */
export function storedSessionWallet(): string | null {
  const token = stored();
  return token ? ownerOf(token) : null;
}

/** True when a session is stored that this tab may not use: another wallet's, or its account is not confirmed yet. */
export function sessionWithheld(): boolean {
  const token = stored();
  return !!token && !usableHere(token);
}

/**
 * Stores a new session. Refused (false) unless the token is for the wallet connected in this tab right now: a
 * sign-in that finishes after the wallet changed installs nothing.
 */
export function setSessionToken(t: string): boolean {
  if (walletInThisTab ? !usableHere(t) : false) return false;
  ownerSoFar = ownerOf(t);
  memory = t;
  try {
    localStorage.setItem(LS_KEY, t);
  } catch {
    // localStorage unavailable
  }
  changed('here');
  return true;
}

/** The session this tab's wallet may use, or null: none stored, expired, or stored for another wallet. */
export function getSessionToken(): string | null {
  const token = stored();
  return token && usableHere(token) ? token : null;
}

/** Signs out: removes the stored session, whoever it belongs to. */
export function clearSessionToken() {
  remove();
  ownerSoFar = null;
  changed('here');
}

/**
 * The server refused the session a request was sent with: that session ends, and only that one, for the whole
 * tab at once (every private view follows onSessionChanged). An answer that arrives after another sign-in
 * (another wallet, or the same wallet again) ends nothing. Every authenticated request reports its 401 here
 * with the token it actually sent.
 */
export function expireSession(sent: string | null): void {
  if (!sent) return;
  let current: string | null;
  try {
    current = localStorage.getItem(LS_KEY);
  } catch {
    current = memory;
  }
  if (current === sent) clearSessionToken();
}

export function authHeaders(): { Authorization?: string } {
  const t = getSessionToken();
  return t ? { Authorization: `Bearer ${t}` } : {};
}

// Another tab of this browser signed in, signed out or let its session expire: storage already holds the result.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== LS_KEY && event.key !== null) return;
    memory = null;
    changed('another-tab');
  });
}
