import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { loginWithWallet } from '@/lib/auth';
import { expireSession, getSessionToken, onSessionChanged, setSessionToken } from '@/lib/session';
import { sessionWallet } from '@/lib/sessionWallet';
import { DEV_WALLET_ID } from '@/lib/wallet/devWallet';
import { useWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';

const EMPTY_SUMMARY: NotificationSummary = { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] };
const apiBase = () => import.meta.env.VITE_API_BASE || 'http://localhost:4000';

export interface Notification {
  id: string;
  type: 'envelope_received' | 'envelope_opened' | 'envelope_expired' | 'system';
  title: string;
  message: string;
  timestamp: number;
  read: boolean;
  envelopeId?: string;
  amountUsd?: number;
  asset?: string;
  actionUrl?: string;
}

export interface NotificationSummary {
  totalUnread: number;
  pendingEnvelopes: number;
  recentNotifications: Notification[];
}

interface NotificationState {
  /** The session these belong to. Anything held for another owner is never shown. */
  owner: string | null;
  notifications: Notification[];
  summary: NotificationSummary;
  isLoading: boolean;
  /** The server has answered for this owner at least once: only then is an empty list a fact. */
  loaded: boolean;
  error: string | null;
}

const emptyFor = (owner: string | null): NotificationState => ({ owner, notifications: [], summary: EMPTY_SUMMARY, isLoading: false, loaded: false, error: null });

// --- How often the bell is read ------------------------------------------------------------------
//
// A thank-you should reach a sender who has the app in front of them within five seconds of being
// saved. The server does not push, so the bell is read. The API's general limit (100 requests a
// minute in production) is counted per network address, so everyone at one venue shares it, and so
// do all the tabs of one browser. Hence:
//  - every BELL_VISIBLE_MS only in the tab that has the focus: 15 reads a minute;
//  - every BELL_SLOW_MS in every other tab (visible without the focus, or hidden), and after a read
//    that failed, until one succeeds;
//  - sooner than that when something changes (the person comes back, the network returns, a session
//    appears, they open or mark something): the next read is then simply due, by the same rules;
//  - never within BELL_MIN_GAP_MS of the read before, never within BELL_SLOW_MS of a read that
//    failed, and never while a 429 asks to stay away: whatever it was that asked for the read;
//  - one read at a time: the next one starts only when the request before it has ended (answered,
//    failed, timed out or cancelled).
// A 429's stay-away time is kept in localStorage, so a page mounted afresh, a reload and the other
// tabs of this browser all honour it, for as long as the server asked.
export const BELL_VISIBLE_MS = 4_000;
export const BELL_SLOW_MS = 30_000;
export const BELL_MIN_GAP_MS = 1_000;
/** A read that has not answered by now is given up, so that one lost answer cannot stop the bell. */
export const BELL_READ_TIMEOUT_MS = 15_000;
/** The longest a 429 is obeyed for. The server's own windows are a minute long; a day is already not believable. */
export const BELL_LIMITED_MAX_MS = 24 * 60 * 60_000;

const tabVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
/** This tab is the one the person is using: visible, and its window has the focus. */
const tabFocused = () => tabVisible() && (typeof document === 'undefined' || typeof document.hasFocus !== 'function' || document.hasFocus());

/** How long a 429 asks us to stay away, in milliseconds (the header holds seconds, or a date). */
function retryAfterMs(header: string | null): number {
  const seconds = header && /^\s*\d+\s*$/.test(header) ? Number(header) : NaN;
  const until = header && Number.isNaN(seconds) ? Date.parse(header) : NaN;
  const asked = Number.isFinite(seconds) ? seconds * 1000 : Number.isFinite(until) ? until - Date.now() : 0;
  return Math.min(BELL_LIMITED_MAX_MS, Math.max(BELL_SLOW_MS, asked));
}

/** localStorage: until when a 429 asked this browser to stay away from the bell route, and for how long it asked. */
const LIMITED_KEY = 'novagift.bell.limited';
type Limited = { until: number; asked: number };
// Stands in only where storage cannot be used.
let limitedInMemory: Limited | null = null;

function readLimited(): Limited | null {
  try {
    const saved = JSON.parse(localStorage.getItem(LIMITED_KEY) ?? 'null') as Partial<Limited> | null;
    return saved && typeof saved.until === 'number' && typeof saved.asked === 'number' && saved.asked > 0 ? { until: saved.until, asked: saved.asked } : null;
  } catch {
    return limitedInMemory;
  }
}
function writeLimited(next: Limited | null): void {
  limitedInMemory = next;
  try {
    if (next) localStorage.setItem(LIMITED_KEY, JSON.stringify(next));
    else localStorage.removeItem(LIMITED_KEY);
  } catch {
    // Storage unavailable: this page's memory keeps it.
  }
}
function noteLimited(ms: number): void {
  const now = readLimited();
  const until = Date.now() + ms;
  if (!now || until > now.until) writeLimited({ until, asked: ms });
}
/**
 * How much longer a 429 keeps the bell away (0 when it does not). It is the same for every tab, every mount and
 * after a reload. A device clock that was set back cannot make the wait longer than what was asked (it is counted
 * afresh from now), and cannot cancel it.
 */
export function bellLimitedFor(): number {
  const limited = readLimited();
  if (!limited) return 0;
  const left = limited.until - Date.now();
  if (left <= 0) {
    writeLimited(null);
    return 0;
  }
  if (left > limited.asked) {
    writeLimited({ until: Date.now() + limited.asked, asked: limited.asked });
    return limited.asked;
  }
  return left;
}

type Pace = {
  /** Goes up at every read and whenever the person marks something read: an answer from before that is dropped. */
  serial: number;
  /**
   * The look at the bell that is running now (0: none). A look is a possible quiet sign-in and then the request;
   * nothing starts another one while it runs. Cancelling it frees the place at once.
   */
  look: number;
  looks: number;
  /** The request on its way (the real one: it is there until it has ended or was cancelled), or null; and the session it was sent with. */
  flying: AbortController | null;
  flyingToken: string | null;
  /** When the last request started, and when the bell was last looked at (with or without a session to ask with). */
  startedAt: number;
  lookedAt: number;
  /** Something changed that the bell should show: the next read is due as soon as the rules allow. */
  wanted: boolean;
  /** The last read failed: slow down until one succeeds. */
  failed: boolean;
  /** Changes to the read state (mark read) on their way to the server: no read starts meanwhile. */
  storing: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  mounted: boolean;
};

/** Cancels the request on its way, if any: its answer could no longer be used. It is not counted as a failure. */
function cancelRead(p: Pace): void {
  p.serial += 1;
  p.look = 0;
  p.flying?.abort();
  p.flying = null;
  p.flyingToken = null;
}

/** Nothing the bell shows would change: keep what is held, so the header is not drawn again at every read. */
const sameBell = (held: NotificationState, next: NotificationState) =>
  held.owner === next.owner && held.loaded && !held.isLoading && !held.error && JSON.stringify(held.summary) === JSON.stringify(next.summary);

// --- Whose session this tab holds --------------------------------------------------------------

/** How often the session is looked at, to catch one that lapsed by the clock. It is a read of memory, not a request. */
const SESSION_CHECK_MS = 500;
/** At least this long between two sign-ins made without the person asking. */
const QUIET_SIGN_IN_EVERY_MS = 30_000;
/** A session whose token does not name a wallet (never issued by the server; kept so it still counts as a session). */
const UNNAMED = 'session';

/**
 * The wallet this tab's session belongs to, or null when signed out: no session, a lapsed one (the
 * session module drops it when read), one the server refused (it was ended where the 401 arrived:
 * lib/session, expireSession), or one that belongs to another wallet than the connected one.
 */
function sessionOwner(wallet: string | null): string | null {
  if (!getSessionToken()) return null;
  const owner = sessionWallet() ?? UNNAMED;
  return wallet && owner !== UNNAMED && owner !== wallet ? null : owner;
}

/** True while this wallet is the connected one and signs without showing anything: the simulation's own wallet. */
function signsQuietly(wallet: string | null): boolean {
  const now = useWalletStore.getState();
  return !!wallet && now.connected && now.publicKey === wallet && now.walletType === DEV_WALLET_ID;
}

/**
 * Signs in without the person asking, and only with a wallet that signs without showing anything.
 * A real wallet (an extension or a pop-up) shows an approval request, which must never appear
 * because a timer fired; those people get "Sign in to see notifications" instead.
 */
async function signInQuietly(wallet: string): Promise<boolean> {
  try {
    const signedIn = await loginWithWallet();
    // The wallet may have changed while this was on its way: a session for the earlier one is not kept.
    if (signedIn.publicKey !== wallet || !signsQuietly(wallet)) return false;
    setSessionToken(signedIn.token);
    return true;
  } catch {
    return false;
  }
}

export type WalletSession = {
  /** The wallet whose session this tab holds, or null when signed out. */
  owner: string | null;
  signingIn: boolean;
  /** The app's ordinary sign-in, started by the person (it may show the wallet's approval). Rejects when it fails. */
  signIn: () => Promise<void>;
  /** The session to read with: the current one, or a new one when the connected wallet signs without a prompt. */
  ensure: () => Promise<string | null>;
  /** The owner right now (for an answer that arrives later: is it still theirs?). */
  current: () => string | null;
};

/**
 * Follows the session for whatever is private to the signed-in wallet (the bell, the list of
 * thank-yous, the gift page's panel). It hears every change of the session at once (set, removed,
 * expired, refused by the server for any request of this tab, changed in another tab), and renders
 * again in that same moment, so nothing held for the previous owner is shown again. A server
 * refusal is not kept here: whoever received the 401 ended that exact session for the whole tab
 * (lib/session, expireSession), and this hears of it like everyone else.
 */
export function useWalletSession(wallet: string | null): WalletSession {
  useWalletScope(); // re-render when the previous wallet's data must go
  const [, recheck] = useReducer((n: number) => n + 1, 0);
  const [signingIn, setSigningIn] = useState(false);
  const lastQuietTry = useRef<{ at: number; wallet: string | null }>({ at: 0, wallet: null });
  const owner = sessionOwner(wallet);
  const live = useRef({ wallet, owner });
  live.current = { wallet, owner };

  useEffect(() => {
    const check = () => {
      if (sessionOwner(live.current.wallet) !== live.current.owner) recheck();
    };
    // Every change of the session, here or in another tab, and of the connected wallet.
    const stopSession = onSessionChanged(check);
    const stopWallet = useWalletStore.subscribe?.(check);
    // A session that lapses by the clock changes nothing in storage until it is read: this reads it.
    const timer = setInterval(check, SESSION_CHECK_MS);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      stopSession();
      stopWallet?.();
      clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);

  const current = useCallback(() => sessionOwner(live.current.wallet), []);
  const ensure = useCallback(async () => {
    const now = current();
    if (now) return now;
    const wallet = live.current.wallet;
    const last = lastQuietTry.current;
    if (!wallet || !signsQuietly(wallet)) return null;
    // Math.abs: a device clock that was set back must not hold the next try off for as long as it jumped.
    if (last.wallet === wallet && Math.abs(Date.now() - last.at) < QUIET_SIGN_IN_EVERY_MS) return null;
    lastQuietTry.current = { at: Date.now(), wallet };
    setSigningIn(true);
    try {
      if (!(await signInQuietly(wallet))) return null;
    } finally {
      setSigningIn(false);
    }
    recheck();
    return current();
  }, [current]);
  const signIn = useCallback(async () => {
    setSigningIn(true);
    try {
      const { token } = await loginWithWallet();
      setSessionToken(token);
    } finally {
      setSigningIn(false);
      recheck();
    }
  }, []);

  return { owner, signingIn, signIn, ensure, current };
}

/** signed-out: there is no session to read with, which is not the same as having no notifications. */
export type BellAccess = 'signed-in' | 'signing-in' | 'signed-out';

const COULD_NOT_LOAD = 'Failed to load notifications';

/**
 * The signed-in wallet's notifications. `wallet` is the connected wallet's public key (null when
 * none is connected).
 *
 * The bell follows the session: when the wallet or the session changes, what was held is dropped
 * in that same render and read again for the new owner. Every read remembers the exact session
 * token it was sent with: an answer for any other token is ignored, also one for an earlier
 * session of the same wallet, and a 401 ends only the session that was sent (for the whole tab,
 * so an open thank-you and the lists close with it). Nothing is asked without a session. When the
 * session has lapsed and the connected wallet signs without a prompt, it signs in again before
 * the read; a real wallet is never asked from here (see signInQuietly), and `access` says
 * "signed-out" instead.
 *
 * `isLoading` is true while a session's first read, or the read after a failure, is on its way.
 */
export function useNotifications(wallet: string | null = null) {
  const session = useWalletSession(wallet);
  const { owner, ensure } = session;
  const [state, setState] = useState<NotificationState>(() => emptyFor(owner));
  const pace = useRef<Pace>({ serial: 0, look: 0, looks: 0, flying: null, flyingToken: null, startedAt: 0, lookedAt: 0, wanted: false, failed: false, storing: 0, timer: undefined, mounted: false });

  /** One look at the bell: a request when there is a session to ask with and nothing forbids it. Never called while one is running. */
  const once = useCallback(async (): Promise<void> => {
    const p = pace.current;
    const look = (p.look = p.looks += 1);
    p.lookedAt = Date.now();
    const who = await ensure();
    if (p.look !== look) return; // cancelled while signing in (the session changed, or the person marked something read)
    const token = who ? getSessionToken() : null;
    if (!who || !token) {
      setState((prev) => (prev.owner === null && !prev.notifications.length && !prev.isLoading ? prev : emptyFor(null)));
      p.look = 0;
      return;
    }
    // Signing in took a moment: the page may be gone, or a change to the read state may be on its way.
    if (p.storing > 0 || !p.mounted) {
      p.wanted = true;
      p.look = 0;
      return;
    }
    if (bellLimitedFor() > 0) {
      // Told to stay away. Whoever has nothing on screen yet is told it could not be loaded, not left "checking".
      setState((prev) => (prev.owner === who && (prev.loaded || prev.error) ? prev : { ...emptyFor(who), error: COULD_NOT_LOAD }));
      p.look = 0;
      return;
    }
    const serial = (p.serial += 1);
    const request = new AbortController();
    p.flying = request;
    p.flyingToken = token;
    p.startedAt = Date.now();
    // Superseded (the person marked something read since), or no longer the session this was sent with: another
    // wallet's, none, or a newer session of the same wallet.
    const dropped = () => p.serial !== serial || getSessionToken() !== token;
    // "Loading" is the first read for a session, or the one after a failure; a quiet re-read changes nothing on screen.
    setState((prev) => (prev.owner === who ? (prev.loaded && !prev.error ? prev : { ...prev, isLoading: true, error: null }) : { ...emptyFor(who), isLoading: true }));

    const timeout = setTimeout(() => request.abort(), BELL_READ_TIMEOUT_MS);
    try {
      const response = await fetch(`${apiBase()}/api/notifications`, { headers: { Authorization: `Bearer ${token}` }, signal: request.signal });
      if (response.status === 429) noteLimited(retryAfterMs(response.headers.get('Retry-After')));
      if (response.status === 401) {
        // The server no longer accepts the session this read was sent with: that one ends, for the whole tab,
        // and only if it is still the current one. Signed out, not "no notifications".
        const mine = !dropped();
        expireSession(token);
        if (mine) setState(emptyFor(null));
        else p.wanted = true; // the answer was about an earlier session: the current one still needs its read
        return;
      }
      if (dropped()) {
        p.wanted = true; // signed out, switched or superseded while this was on its way: read again for whoever is here now
        return;
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const apiResponse = await response.json();
      if (dropped()) {
        p.wanted = true;
        return;
      }

      if (!apiResponse.ok) {
        throw new Error(apiResponse.error || 'Failed to fetch notifications');
      }

      const apiSummary = apiResponse.data as NotificationSummary;
      const next: NotificationState = {
        owner: who,
        notifications: apiSummary.recentNotifications,
        summary: {
          totalUnread: apiSummary.totalUnread,
          pendingEnvelopes: apiSummary.pendingEnvelopes,
          recentNotifications: apiSummary.recentNotifications,
        },
        isLoading: false,
        loaded: true,
        error: null,
      };
      p.failed = false;
      setState((prev) => (sameBell(prev, next) ? prev : next));
    } catch {
      if (p.serial !== serial) return; // cancelled because the person marked something read: not a failure
      p.failed = true;
      setState((prev) => (prev.owner === who ? { ...prev, isLoading: false, error: COULD_NOT_LOAD } : prev));
    } finally {
      clearTimeout(timeout);
      if (p.flying === request) {
        p.flying = null;
        p.flyingToken = null;
      }
      if (p.look === look) p.look = 0;
    }
  }, [ensure]);

  /**
   * Decides when the next read starts, and starts it. Every way a read can begin comes through here (the
   * timer, coming back, the network returning, a new session, the person's own refresh), so the rules at the
   * top of this file hold for all of them.
   */
  const plan = useCallback((): void => {
    const p = pace.current;
    clearTimeout(p.timer);
    p.timer = undefined;
    if (!p.mounted || p.look || p.storing > 0) return; // whatever is on its way calls this again when it ends
    const now = Date.now();
    // A device clock that was set back: count from now, or the next read would wait for as long as it jumped.
    if (p.startedAt > now) p.startedAt = now;
    if (p.lookedAt > now) p.lookedAt = now;
    const allowedAt = Math.max(p.startedAt + (p.failed ? BELL_SLOW_MS : BELL_MIN_GAP_MS), now + bellLimitedFor());
    const period = tabFocused() && !p.failed ? BELL_VISIBLE_MS : BELL_SLOW_MS;
    const dueAt = p.wanted ? allowedAt : Math.max(allowedAt, Math.max(p.startedAt, p.lookedAt) + period);
    if (dueAt > now) {
      // Looked at again when it fires: the focus, a failure or a 429 since then can move the next read.
      p.timer = setTimeout(plan, Math.min(dueAt - now, BELL_SLOW_MS));
      return;
    }
    p.wanted = false;
    void once().finally(plan);
  }, [once]);

  /** The person did something that changes the bell (opened a thank-you): read as soon as the rules allow. */
  const fetchNotifications = useCallback(async (): Promise<void> => {
    pace.current.wanted = true;
    plan();
  }, [plan]);

  /**
   * The person marked something read. An answer that left the server before this reached it would show the
   * item unread again: the read on its way is cancelled, none starts until the change is stored, and one
   * follows it. The change is given up after as long as a read is (BELL_READ_TIMEOUT_MS): no read starts while it
   * is on its way, so an answer that never came would stop the bell for good (review R4F B3).
   */
  const store = useCallback(
    async (path: string) => {
      const p = pace.current;
      cancelRead(p);
      p.storing += 1;
      clearTimeout(p.timer);
      const token = getSessionToken();
      const request = new AbortController();
      const timeout = setTimeout(() => request.abort(), BELL_READ_TIMEOUT_MS);
      try {
        if (token) {
          const response = await fetch(`${apiBase()}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({}),
            signal: request.signal,
          });
          if (response.status === 401) expireSession(token);
        }
      } catch {
        // Already marked read on screen; the next read shows the server's view.
      } finally {
        clearTimeout(timeout);
        p.serial += 1;
        p.storing -= 1;
        plan();
      }
    },
    [plan],
  );

  const markAsRead = useCallback(
    async (notificationId: string) => {
      setState((prev) => {
        const notifications = prev.notifications.map((n) => (n.id === notificationId ? { ...n, read: true } : n));
        const wasUnread = prev.notifications.some((n) => n.id === notificationId && !n.read);
        return {
          ...prev,
          isLoading: false,
          notifications,
          summary: {
            ...prev.summary,
            recentNotifications: notifications,
            // The server's count covers more than the items listed here: take one off it, never recount the list.
            totalUnread: Math.max(0, prev.summary.totalUnread - (wasUnread ? 1 : 0)),
            pendingEnvelopes: notifications.filter((n) => n.type === 'envelope_received' && !n.read).length,
          },
        };
      });
      await store(`/api/notifications/${encodeURIComponent(notificationId)}/read`);
    },
    [store],
  );

  const markAllAsRead = useCallback(async () => {
    setState((prev) => {
      const notifications = prev.notifications.map((n) => ({ ...n, read: true }));
      return { ...prev, isLoading: false, notifications, summary: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: notifications } };
    });
    await store('/api/notifications/mark-all-read');
  }, [store]);

  // The read loop. None of this can open a wallet's approval: a read signs in by itself only with a wallet
  // that signs without showing anything, and asks nothing while signed out.
  useEffect(() => {
    const p = pace.current;
    p.mounted = true;
    plan();
    window.addEventListener('focus', plan);
    window.addEventListener('blur', plan);
    window.addEventListener('online', plan);
    window.addEventListener('pageshow', plan);
    document.addEventListener('visibilitychange', plan);
    return () => {
      p.mounted = false;
      clearTimeout(p.timer);
      window.removeEventListener('focus', plan);
      window.removeEventListener('blur', plan);
      window.removeEventListener('online', plan);
      window.removeEventListener('pageshow', plan);
      document.removeEventListener('visibilitychange', plan);
      // The pages were mounted afresh (another wallet) or closed: a request still on its way is cancelled, so the
      // bell that replaces this one does not read beside it. (A development double-mount is back before this runs.)
      setTimeout(() => {
        if (!p.mounted) cancelRead(p);
      }, 0);
    };
  }, [plan]);

  // As soon as the wallet or the session changes: what is on screen is put right at once, and a read for the new
  // owner is due (a page that signs in on load fills the bell when the sign-in completes, not at the next read).
  const readFor = useRef<string | null>(null);
  useEffect(() => {
    const p = pace.current;
    const who = `${owner ?? ''}|${wallet ?? ''}`;
    const first = readFor.current === null;
    readFor.current = who;
    // A read still on its way for another session is cancelled: its answer would be dropped anyway, and the new
    // owner's read must not wait for it.
    if (p.flying && p.flyingToken !== getSessionToken()) cancelRead(p);
    if (!owner) setState((prev) => (prev.owner === null && !prev.notifications.length && !prev.isLoading ? prev : emptyFor(null)));
    else if (bellLimitedFor() > 0 || p.failed) {
      // No read can start for a while: whoever has nothing on screen yet is told it could not be loaded, not left "checking".
      setState((prev) => (prev.owner === owner && (prev.loaded || prev.error) ? prev : { ...emptyFor(owner), error: COULD_NOT_LOAD }));
    }
    if (first) return; // the read loop's own first look is for this owner
    p.wanted = true;
    plan();
  }, [plan, owner, wallet]);

  // A newer session of the same wallet (signed in again, here or in another tab) changes no owner, so nothing
  // above runs for it: the read on its way was sent with the earlier session, is cancelled, and one for the
  // newer session is due (review B4).
  useEffect(
    () =>
      onSessionChanged(() => {
        const p = pace.current;
        if (!p.flying || p.flyingToken === getSessionToken()) return;
        cancelRead(p);
        p.wanted = true;
        plan();
      }),
    [plan],
  );

  // Shown only while it belongs to whoever is signed in now, decided at render.
  const mine = owner !== null && state.owner === owner;
  const access: BellAccess = owner ? 'signed-in' : session.signingIn ? 'signing-in' : 'signed-out';

  return {
    notifications: mine ? state.notifications : [],
    summary: mine ? state.summary : EMPTY_SUMMARY,
    isLoading: state.isLoading,
    error: mine ? state.error : null,
    access,
    /** False until this session's first answer has arrived: "nothing yet" must not be said before it. */
    ready: mine && state.loaded,
    signIn: session.signIn,
    refetch: fetchNotifications,
    markAsRead,
    markAllAsRead,
  };
}
