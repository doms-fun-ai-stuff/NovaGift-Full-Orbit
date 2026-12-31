import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { fetchThankYous, THANK_YOU_PAGE, type ThankYouItem } from '@/api/thanks.api';
import { useWalletSession } from '@/hooks/useNotifications';
import { ApiError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/formatTime';
import { getSessionToken } from '@/lib/session';
import { SIGNED_OUT_ELSEWHERE, useSignedOutElsewhere } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { ThankYouDetailDialog } from './ThankYouDetailDialog';
import '@/components/untitled-ui/fields.css';
import './thanks.css';

type Loaded = {
  /** The session these belong to; anything held for another owner is never shown. */
  owner: string | null;
  items: ThankYouItem[];
  /** How many of the server's rows were asked for so far (the next page's offset). */
  next: number;
  hasMore: boolean;
  status: 'loading' | 'ready' | 'error';
};
const none = (owner: string | null, status: Loaded['status'] = 'ready'): Loaded => ({ owner, items: [], next: 0, hasMore: false, status });

const button = 'st-btn ng-thanks-link';
const primary = `${button} st-primary`;
const quiet = button;

/**
 * Every thank-you the signed-in wallet has received, newest first, a page at a time. The bell
 * shows only the five newest notifications of any kind, so this is how an older thank-you is
 * reached (from the bell's "All thank-yous" and on the Activity page).
 *
 * A row is the list's own generic line and the date: nothing the server sent as title or message
 * is shown, and the note, who wrote it and the gift are read only when a row is opened, by the
 * existing private dialog. The list follows the session like the bell: it is dropped the moment
 * the wallet or the session changes, a late answer for an earlier session is ignored, and without
 * a session nothing is asked.
 */
export function ThankYouList() {
  const wallet = useWalletStore((s) => (s.connected && s.publicKey) || null);
  const { owner, ensure, current, signIn, signingIn } = useWalletSession(wallet);
  const [list, setList] = useState<Loaded>(() => none(owner, owner ? 'loading' : 'ready'));
  const [openId, setOpenId] = useState<string | null>(null);
  const [signInFailed, setSignInFailed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const { hash, key: visit } = useLocation();
  // Each press on the bell's "All thank-yous" is a visit of its own, also when this list is already on the screen.
  const asked = hash === '#thank-yous' ? visit : '';
  // Which read is the last one: an earlier one that answers later has nothing to add to this list.
  const turn = useRef(0);
  const elsewhere = useSignedOutElsewhere();

  const load = useCallback(async function read(offset: number): Promise<void> {
    const mine = (turn.current += 1);
    const who = await ensure();
    if (turn.current !== mine) return;
    if (!who) {
      setList(none(null));
      return;
    }
    setList((prev) => (prev.owner === who && offset > 0 ? { ...prev, status: 'loading' } : none(who, 'loading')));
    // The exact session this request is sent with (the request layer reads it in this same step). Kept only here.
    const sentWith = getSessionToken();
    try {
      const page = await fetchThankYous(offset);
      if (current() !== who || turn.current !== mine) return; // signed out or switched while this was on its way, or read again
      setList((prev) => {
        const kept = prev.owner === who && offset > 0 ? prev.items : [];
        const seen = new Set(kept.map((item) => item.id));
        // A thank-you that arrived meanwhile shifts the next page by one: nothing is listed twice.
        return { owner: who, items: [...kept, ...page.items.filter((item) => !seen.has(item.id))], next: offset + THANK_YOU_PAGE, hasMore: page.hasMore, status: 'ready' };
      });
    } catch (error) {
      if (current() !== who || turn.current !== mine) return;
      if ((error instanceof ApiError && error.status === 401) || (error as { code?: string } | null)?.code === 'AUTH_REQUIRED') {
        // The refusal is about the session the request was sent with. The wallet has signed in again since (here or
        // in another tab): it says nothing about the session there is now, so it is discarded and the same page is
        // read again with that one. A refusal of that one ends it, so this cannot go round (review R4F B7).
        if (getSessionToken() !== sentWith) return read(offset);
        // The server no longer accepts this session: signed out, not an error. The session itself was ended where
        // the 401 arrived (the authenticated request layer), for the whole tab.
        setList(none(null));
        return;
      }
      setList((prev) => ({ ...(prev.owner === who ? prev : none(who)), status: 'error' }));
    }
  }, [ensure, current]);

  // Read on arrival, again as soon as the wallet or the session changes, and at every press on "All thank-yous".
  useEffect(() => {
    setOpenId(null);
    void load(0);
  }, [load, owner, wallet, asked]);

  // Arriving from the bell's "All thank-yous": bring the list into view and put focus on its heading.
  useEffect(() => {
    if (!asked) return;
    heading.current?.scrollIntoView?.({ block: 'start' });
    heading.current?.focus({ preventScroll: true });
  }, [asked]);

  const signInHere = async () => {
    setSignInFailed(false);
    try {
      await signIn();
    } catch {
      setSignInFailed(true);
    }
  };

  // Decided at render: what is held is shown only to the session it was read for.
  const mine = owner !== null && list.owner === owner ? list : null;
  const loading = owner !== null && (!mine || mine.status === 'loading');

  return (
    <section id="thank-yous" data-testid="thank-you-list" aria-labelledby="thank-yous-title" className="ng-thanks-list">
      <h2 id="thank-yous-title" ref={heading} tabIndex={-1} className="ng-thanks-list-title outline-none">
        Thank-yous
      </h2>
      <p className="ng-thanks-list-intro">Private notes from people who collected a gift you sent. Open one to read it.</p>

      {!owner && (
        <div data-testid="thank-you-list-signed-out" className="ng-thanks-list-stack">
          {signingIn ? (
            <p role="status" className="ng-thanks-text">Signing in…</p>
          ) : (
            <>
              <p className="ng-thanks-text">You are signed out. Thank-yous are shown only to the wallet that sent the gift.</p>
              {elsewhere && !wallet && <p data-testid="thank-you-list-signed-out-why" className="ng-thanks-text">{SIGNED_OUT_ELSEWHERE}</p>}
              <button type="button" className={primary} onClick={signInHere}>
                Sign in to see your thank-yous
              </button>
              {signInFailed && (
                <p role="alert" className="ng-thanks-caution">Could not sign in. Approve the request in your wallet and try again.</p>
              )}
            </>
          )}
        </div>
      )}

      {mine && mine.items.length > 0 && (
        <ul className="ng-thanks-list-items">
          {mine.items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                data-testid="thank-you-item"
                data-id={item.id}
                onClick={() => setOpenId(item.id)}
                className="ng-thanks-item"
              >
                <span className="ng-thanks-item-title">You received a thank-you</span>
                <span className="ng-thanks-item-meta">
                  {item.timestamp > 0 && <time dateTime={new Date(item.timestamp).toISOString()}>{formatDateTime(new Date(item.timestamp).toISOString())}</time>}
                  <span
                    className={`ng-thanks-badge ${item.read ? '' : 'is-new'}`}
                  >
                    {item.read ? 'Opened' : 'New'}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {mine && mine.status === 'ready' && mine.items.length === 0 && !mine.hasMore && (
        <p className="ng-thanks-text">No thank-yous yet. When someone thanks you for a gift, it appears here.</p>
      )}
      {loading && <p role="status" className="ng-thanks-text ng-thanks-list-note">Loading…</p>}
      {mine && mine.status === 'error' && (
        <div className="ng-thanks-list-stack ng-thanks-list-note">
          <p role="alert" className="ng-thanks-text">Your thank-yous could not be loaded.</p>
          <button type="button" className={quiet} onClick={() => void load(mine.items.length ? mine.next : 0)}>
            Try again
          </button>
        </div>
      )}
      {mine && mine.status === 'ready' && mine.hasMore && (
        <button type="button" data-testid="thank-you-more" className={`${quiet} ng-thanks-list-note`} onClick={() => void load(mine.next)}>
          Show more
        </button>
      )}

      <ThankYouDetailDialog
        notificationId={openId}
        wallet={wallet}
        onClose={() => setOpenId(null)}
        // The server marked it read when it was opened: show that here without another request.
        onOpened={() => setList((prev) => ({ ...prev, items: prev.items.map((item) => (item.id === openId ? { ...item, read: true } : item)) }))}
      />
    </section>
  );
}
