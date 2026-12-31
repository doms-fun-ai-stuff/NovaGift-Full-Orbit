import { useSyncExternalStore } from 'react';
import { useWalletStore } from '@/stores/useWalletStore';
import { bindSessionWallet, clearSessionToken, onSessionChanged, sessionGeneration, storedSessionWallet } from './session';
import { sessionWallet } from './sessionWallet';
import { devWalletActive, rememberDevDisconnect } from './wallet/devWalletSession';

/**
 * What this tab has loaded belongs to one wallet. When that wallet goes away (Disconnect), or the
 * wallet turns out to be another account than the stored session's (the person picked another
 * account in the wallet app, or another person connected theirs), everything loaded for the
 * previous wallet is dropped at once: a session left behind by the other wallet is cleared, the
 * request cache is emptied (its requests still in flight are cancelled) and the pages are mounted
 * afresh, so nothing they held is shown again and a late answer has nothing to land in.
 *
 * A first connection in a tab that held nothing for anyone else changes nothing, so a gift typed
 * before connecting stays on the form.
 *
 * The browser has one wallet, shared by its tabs. A wallet change in one tab (sign-out, another
 * wallet, another account) is announced to the others, and a tab that still shows the previous
 * wallet signs out at once (in memory only: the other tab's session and stored wallet are its own).
 * It connects again like any signed-out tab, on the person's click or on a reload.
 *
 * The session follows the same rule (lib/session, bound to the wallet below): it is used only by
 * its own wallet, connected in this tab and confirmed by the wallet app.
 */
let scope = 0;
const watchers = new Set<() => void>();
const resets = new Set<() => void>();

/** Runs when the previous wallet's data must go (before the pages mount afresh). */
export function onWalletScopeReset(reset: () => void): () => void {
  resets.add(reset);
  return () => {
    resets.delete(reset);
  };
}

/**
 * The current scope, for work that outlives a render: remember it when a request starts, and drop the
 * answer's side effects (cache writes, toasts, messages) when it is no longer the same on arrival.
 */
export const walletScopeNow = (): number => scope;

/** Where the wallet change that last threw the pages away happened: in this tab, or in another tab this one followed. */
export type WalletScopeCause = 'here' | 'another-tab';
let cause: WalletScopeCause = 'here';
export const walletScopeCause = (): WalletScopeCause => cause;

// True while this tab is signed out because it followed another tab's sign-out or wallet change.
let elsewhere = false;

const walletOf = (state: { connected: boolean; publicKey: string }) => (state.connected ? state.publicKey : '');

/** localStorage: the wallet this browser moved to last, written by the tab where it happened. A public key or ''. */
const ANNOUNCED = 'novagift.walletScope';
// True while this tab applies another tab's change, which is not announced back.
let following = false;

function announce(wallet: string): void {
  try {
    localStorage.setItem(ANNOUNCED, JSON.stringify({ wallet, at: Date.now(), id: Math.random().toString(36).slice(2) }));
  } catch {
    // Storage unavailable: other tabs find out at their next sign-in or reload.
  }
}

function announced(raw: string | null): string | null {
  try {
    const wallet = (JSON.parse(raw ?? 'null') as { wallet?: unknown } | null)?.wallet;
    return typeof wallet === 'string' ? wallet : null;
  } catch {
    return null;
  }
}

/** Another tab moved the browser to `wallet` ('' = signed out): a tab still showing another wallet signs out. */
function follow(wallet: string): void {
  const mine = walletOf(useWalletStore.getState());
  if (!mine || mine === wallet) return;
  following = true;
  try {
    // A sign-out elsewhere lasts across this tab's reloads too, as it does in the tab where it was pressed.
    if (!wallet && devWalletActive()) rememberDevDisconnect(true);
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined, accountUnconfirmed: false });
  } finally {
    following = false;
  }
}

let watching = false;

/**
 * Starts watching the wallet. Called once from main.tsx before the app renders, so this runs first on
 * every wallet change and the render that shows the new wallet already has the new scope.
 */
export function watchWalletScope(): void {
  if (watching) return;
  watching = true;
  // From here on a Studio session is used only by its own wallet: the one connected in this tab, once the
  // wallet app has confirmed the account (see lib/session).
  bindSessionWallet(() => {
    const state = useWalletStore.getState();
    return state.connected && !state.accountUnconfirmed ? state.publicKey : '';
  });
  useWalletStore.subscribe((state, previous) => {
    const now = walletOf(state);
    const before = walletOf(previous);
    if (now === before) return;
    if (!following) announce(now);
    // Why this tab has no wallet, for the signed-out screens: only "another tab did it" is worth a sentence.
    elsewhere = !now && following;
    const owner = storedSessionWallet();
    const leftBehind = !!now && !!owner && owner !== now;
    if (leftBehind) clearSessionToken();
    if (!before && !leftBehind) return;
    cause = following ? 'another-tab' : 'here';
    scope += 1;
    resets.forEach((reset) => reset());
    watchers.forEach((notify) => notify());
  });
  // A session for another wallet appeared in storage: the browser's wallet changed in another tab.
  onSessionChanged((origin) => {
    const owner = origin === 'another-tab' ? storedSessionWallet() : null;
    if (owner) follow(owner);
  });
  if (typeof window === 'undefined') return;
  window.addEventListener('storage', (event) => {
    if (event.key !== ANNOUNCED) return;
    const wallet = announced(event.newValue);
    if (wallet !== null) follow(wallet);
  });
  // A page brought back by the back button (back-forward cache) heard nothing while it was away.
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    let last: string | null = null;
    try {
      last = announced(localStorage.getItem(ANNOUNCED));
    } catch {
      // Storage unavailable.
    }
    if (last !== null) follow(last);
  });
}

const watch = (notify: () => void) => {
  watchers.add(notify);
  return () => watchers.delete(notify);
};

/** A number that changes whenever the previous wallet's pages must be thrown away: use it as a React key. */
export const useWalletScope = (): number => useSyncExternalStore(watch, () => scope);

const watchSession = (notify: () => void) => {
  const stopSession = onSessionChanged(() => notify());
  const stopWallet = useWalletStore.subscribe(notify);
  return () => {
    stopSession();
    stopWallet();
  };
};

/**
 * The wallet whose session this tab may use right now, or null (sessionWallet(), for a component). It renders
 * again when the session is set, removed or replaced, in this tab or in another one, and when the connected
 * wallet changes. Whatever a component loaded for one value must not be shown for another.
 */
export const useSessionWallet = (): string | null => useSyncExternalStore(watchSession, sessionWallet);

/**
 * Goes up every time this tab loses the session it could use (lib/session, sessionGeneration), and renders again
 * when it does. A private view keeps what it read only while this is the number it was read under.
 */
export const useSessionGeneration = (): number => useSyncExternalStore(watchSession, sessionGeneration);

/**
 * True while this tab has no wallet because another tab signed out or changed wallet (not because of a Disconnect
 * here). The signed-out screens say so, so that the person knows why their pages emptied. In memory only: after
 * a reload the tab is simply signed out.
 */
export const useSignedOutElsewhere = (): boolean => useSyncExternalStore(watchSession, () => elsewhere);

/** The one sentence the signed-out screens show for it. */
export const SIGNED_OUT_ELSEWHERE = 'You signed out, or changed wallet, in another tab.';
