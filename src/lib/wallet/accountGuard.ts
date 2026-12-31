/**
 * The account guard of the funding panel (Option C).
 *
 * Before each approval, and whenever the organizer comes back to the page, three accounts must be the same
 * one: the account the wallet app is using right now, the account this Studio session was signed in with,
 * and the account that owns the event. If they are not, nothing is asked of the wallet, and the panel shows
 * nothing of a quote, a conversion or what an account would need: only that the account changed.
 *
 * It never opens a wallet window: a wallet that is not connected, or cannot be read, also stops here.
 *
 * The session is read from the browser's storage on every check, not from this tab's remembered copy: a
 * sign-out or a sign-in as another account made in another tab counts here at once.
 * The same check runs again after every wallet answer, before anything is submitted.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { NOT_SENT_BY_NOVAGIFT } from '@/api/conversion.api';
import { shortAddress } from '@/lib/stellarAddress';
import { storedSessionWallet } from '@/lib/session';
import { useWalletStore } from '@/stores/useWalletStore';

export type AccountMismatchReason =
  | 'wallet_changed' // the wallet app uses another account than the one signed in
  | 'session_mismatch' // the wallet is the owner, but the Studio session belongs to another account
  | 'not_owner' // signed in consistently, as an account that does not own this event
  | 'no_session'
  | 'no_wallet'
  | 'no_owner';

export type AccountCheck = { ok: true; account: string } | { ok: false; reason: AccountMismatchReason; message: string };

export class FundingAccountError extends Error {
  constructor(readonly reason: AccountMismatchReason, message: string) {
    super(message);
    this.name = 'FundingAccountError';
  }
}

/**
 * When the account was read, as far as it says something about the wallet. before: a press, right before the wallet
 * would have been asked. signed: the wallet has answered, and may have signed. Neither: the page only noticed the
 * change (or the person declined). Then nothing is said about it, because a conversion approved a moment ago may be on
 * its way.
 */
export type AccountCheckedAt = 'before' | 'signed';
const SAID: Record<AccountCheckedAt, string> = { before: 'Your wallet was not asked.', signed: NOT_SENT_BY_NOVAGIFT };

function mismatchOf(reason: AccountMismatchReason, live: string | null, session: string | null, owner: string | null, at?: AccountCheckedAt): AccountCheck {
  const said = at ? ` ${SAID[at]}` : '';
  const messages: Record<AccountMismatchReason, string> = {
    wallet_changed: `Your wallet is now using account ${shortAddress(live ?? '')}, not ${shortAddress(owner ?? '')}, the account that owns this event.${said} Switch back to ${shortAddress(owner ?? '')} in your wallet to continue.`,
    session_mismatch: `You are signed in to Studio as ${shortAddress(session ?? '')}, but your wallet is using ${shortAddress(live ?? '')}.${said} Disconnect, then sign in again with the account that owns this event.`,
    not_owner: `This event belongs to another account (${shortAddress(owner ?? '')}), not the one you are signed in with.${said} Sign in with the account that owns this event to fund it.`,
    no_session: `Your Studio session has ended, so NovaGift cannot tell which account is signed in.${said} Sign in again to continue.`,
    no_wallet: `NovaGift could not read which account your wallet is using.${said} Connect and unlock your wallet, then try again.`,
    no_owner: `This event has no owner wallet on record, so it cannot be funded from here.${said}`,
  };
  return { ok: false, reason, message: messages[reason] };
}

/** Reads the wallet's account now (without opening a wallet window) and compares the three accounts. */
export async function checkFundingAccount(ownerWallet: string | null | undefined, { at }: { at?: AccountCheckedAt } = {}): Promise<AccountCheck> {
  const owner = ownerWallet || null;
  const mismatch = (reason: AccountMismatchReason, live: string | null, session: string | null, owner: string | null) => mismatchOf(reason, live, session, owner, at);
  const session = storedSessionWallet();
  if (!owner) return mismatch('no_owner', null, session, owner);
  const wallet = useWalletStore.getState();
  let live: string | null = null;
  if (wallet.connected) {
    try {
      live = (await wallet.liveAddress()) || null;
    } catch {
      live = null;
    }
  }
  if (!live) return mismatch('no_wallet', live, session, owner);
  if (!session) return mismatch('no_session', live, session, owner);
  if (live !== session) return mismatch(live === owner ? 'session_mismatch' : 'wallet_changed', live, session, owner);
  if (live !== owner) return mismatch('not_owner', live, session, owner);
  return { ok: true, account: live };
}

/** The owner's account when all three agree; throws FundingAccountError otherwise. */
export async function requireFundingAccount(ownerWallet: string | null | undefined): Promise<string> {
  const result = await checkFundingAccount(ownerWallet, { at: 'before' });
  if (!result.ok) throw new FundingAccountError(result.reason, result.message);
  return result.account;
}

export type AccountGuardState =
  | { status: 'off' }
  | { status: 'checking' }
  | { status: 'ok'; account: string }
  | { status: 'changed'; reason: AccountMismatchReason; message: string };

/** Storage keys whose change in another tab can mean another account: a sign-in, a sign-out, a wallet switch. */
const ACCOUNT_KEYS = new Set(['auth_token', 'wallet_address', 'wallet_connected']);
// The rig's dev wallet keeps its account in storage too. Development builds only: a production build carries
// nothing of the dev wallet, not even the names of its keys.
if (import.meta.env.DEV) for (const key of ['novagift_dev_wallet_account', 'novagift_dev_wallet_secret']) ACCOUNT_KEYS.add(key);

/**
 * Every guard that is on, on this page (the funding card's and the event page's own). What one of them learns
 * about the account in a check of its own (before an approval, after a wallet answered) the others read for
 * themselves at once, instead of waiting for a focus or storage event that may never come: a wallet's account
 * can be switched while its window is open, and the page is told nothing.
 */
type CheckOptions = { at?: AccountCheckedAt };
const peers = new Set<(options: CheckOptions) => void>();

/**
 * The guard as the panel uses it. While `active`, the account is read when the panel opens, when the page
 * gets the focus back or becomes visible again (a wallet's account is switched in the wallet app, away from
 * the page), and when another tab signs in or out. `require` reads it again right before an approval.
 */
export function useFundingAccountGuard(ownerWallet: string | null | undefined, active: boolean) {
  const [state, setState] = useState<AccountGuardState>(active ? { status: 'checking' } : { status: 'off' });
  // Reads can overlap (focus during a press): only the latest one started may set the state.
  const latest = useRef(0);
  // What this guard last found, to tell news from a repeat: only news is passed on to the other guards.
  const found = useRef<string | null>(null);
  const hear = useRef<(options: CheckOptions) => void>(() => {});

  const check = useCallback(
    async (options: CheckOptions = {}, heard = false): Promise<AccountCheck> => {
      const mine = ++latest.current;
      const result = await checkFundingAccount(ownerWallet, options);
      if (mine === latest.current) {
        // The same change noticed once more (the page got the focus back, say) does not take away what was said about
        // the wallet when it was found.
        setState((shown) =>
          result.ok
            ? { status: 'ok', account: result.account }
            : !options.at && shown.status === 'changed' && shown.reason === result.reason
              ? shown
              : { status: 'changed', reason: result.reason, message: result.message },
        );
        const now = result.ok ? `ok:${result.account}` : `changed:${result.reason}`;
        const news = found.current !== null && found.current !== now;
        found.current = now;
        // A check another guard asked for is never passed on again, so guards cannot keep asking each other.
        if (news && !heard) for (const peer of peers) if (peer !== hear.current) peer(options);
      }
      return result;
    },
    [ownerWallet],
  );

  useEffect(() => {
    if (!active) {
      latest.current += 1; // a read still running must not report into a guard that is off
      found.current = null;
      setState({ status: 'off' });
      return;
    }
    setState((current) => (current.status === 'off' ? { status: 'checking' } : current));
    void check();
    const onPeer = (options: CheckOptions) => void check(options, true);
    hear.current = onPeer;
    peers.add(onPeer);
    const onFocus = () => void check();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || ACCOUNT_KEYS.has(event.key)) void check();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('storage', onStorage);
    return () => {
      peers.delete(onPeer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('storage', onStorage);
    };
  }, [active, check]);

  const require = useCallback(async (): Promise<string> => {
    const result = await check({ at: 'before' });
    if (!result.ok) throw new FundingAccountError(result.reason, result.message);
    return result.account;
  }, [check]);

  /**
   * After a wallet answered (approved, declined, closed or never answered): the wallet's account and the
   * session are read again. If either is no longer the owner's, this throws, the caller discards the signature
   * and the panel shows the account change and nothing else. `maySigned`: false when the person declined.
   */
  const requireAfterAnswer = useCallback(async (maySigned = true): Promise<void> => {
    const result = await check(maySigned ? { at: 'signed' } : {});
    if (!result.ok) throw new FundingAccountError(result.reason, result.message);
  }, [check]);

  return { ...state, require, requireAfterAnswer, recheck: check };
}
