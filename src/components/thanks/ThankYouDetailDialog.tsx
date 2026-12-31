import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { isNotYours, openThankYou, type ThankYouDetail } from '@/api/thanks.api';
import { formatDateTime } from '@/lib/formatTime';
import { sessionGeneration } from '@/lib/session';
import { sessionWallet } from '@/lib/sessionWallet';
import { formatDecimalAmount } from '@/lib/stellarAmount';
import { useSessionGeneration, useSessionWallet, walletScopeCause, walletScopeNow } from '@/lib/walletScope';
import { thankYouClosedBy } from './thankYouClosed';
import { rememberThankYou } from './thankYouIndex';
import { ThankYouCard } from './ThankYouCard';
import '@/components/untitled-ui/fields.css';
import '@/components/ui/modal.css';

type View =
  | { kind: 'idle' | 'loading' | 'denied' | 'error' }
  /** `owner` is who it was opened for; it is shown only while that is still who is signed in. */
  | { kind: 'detail'; owner: string; detail: ThankYouDetail };

const SIGN_IN = 'Sign in with the wallet that sent this gift to read it.';
/** Who is signed in: the connected wallet, the session's own wallet (public keys only), and which session of theirs it is. */
const ownerKey = (wallet: string | null, session: string | null, generation: number) => `${wallet ?? ''}|${session ?? ''}|${generation}`;

const link = 'st-btn ng-thanks-link';

/**
 * A thank-you opened from the bell. The summary in the bell is generic; the note, who sent it and
 * the gift it answers are read here with the signed-in wallet session, when the item is opened.
 *
 * The answer is private to the wallet that sent the gift. It lives only in this component's
 * state (no browser storage, no query cache), is dropped the moment the wallet or session
 * changes, and an answer that arrives after such a change is ignored. Every string is rendered
 * as text.
 */
export function ThankYouDetailDialog({
  notificationId,
  wallet,
  onClose,
  onOpened,
  returnFocus,
}: {
  /** The bell item to open, or null when nothing is open. */
  notificationId: string | null;
  /** The connected wallet's public key, or null. */
  wallet: string | null;
  onClose: () => void;
  /** Called after a successful open: the server has marked the item read, so the bell should refresh. */
  onOpened?: () => void;
  /** Where focus goes on close when the control that opened the item is no longer on the page. */
  returnFocus?: () => HTMLElement | null;
}) {
  const [view, setView] = useState<View>({ kind: 'idle' });
  // The session is followed, not read from storage here: this renders again the moment it is set, removed,
  // expired, refused by the server for any request of this tab (the bell's read, a list, a page), or changed in
  // another tab (review T2). The generation goes up at every loss, so a note read under one session is not shown
  // under the next one, even for the same wallet.
  const sessionOf = useSessionWallet();
  const generation = useSessionGeneration();
  const owner = ownerKey(wallet, sessionOf, generation);
  const live = useRef({ owner, onOpened });
  live.current = { owner, onOpened };
  const openedFor = useRef(owner);
  const request = useRef<AbortController | null>(null);
  // The control that opened the item (a bell item, a list row). The dialog has no trigger of its own, so
  // without this a keyboard or screen-reader user is dropped at the top of the page when it closes.
  const opener = useRef<HTMLElement | null>(null);
  if (notificationId && !opener.current && typeof document !== 'undefined') opener.current = document.activeElement as HTMLElement | null;

  // A wallet change mounts every page afresh (lib/walletScope), and this dialog goes with the page that held it.
  // If an item was open at that moment, the notice outside the pages says why it closed (ThankYouClosedNotice).
  // Only the fact is passed on: not the item, not a word of it. Leaving the page any other way says nothing.
  const openNow = useRef(false);
  openNow.current = !!notificationId;
  useEffect(() => {
    const mountedIn = walletScopeNow();
    return () => {
      if (openNow.current && walletScopeNow() !== mountedIn) thankYouClosedBy(walletScopeCause());
    };
  }, []);

  // Opening an item (again, too: an already-read item can be reopened).
  useEffect(() => {
    request.current?.abort();
    request.current = null;
    if (!notificationId) {
      setView({ kind: 'idle' });
      return;
    }
    if (!sessionWallet()) {
      setView({ kind: 'denied' });
      return;
    }
    const abort = new AbortController();
    request.current = abort;
    const startedFor = live.current.owner;
    openedFor.current = startedFor;
    setView({ kind: 'loading' });
    // Asked of the session itself as well, not only of the last render: an answer can arrive before React has drawn the change.
    const startedSession = sessionWallet();
    const startedGeneration = sessionGeneration();
    const stillMine = () =>
      !abort.signal.aborted && live.current.owner === startedFor && sessionWallet() === startedSession && sessionGeneration() === startedGeneration;
    openThankYou(notificationId, abort.signal)
      .then((detail) => {
        if (!stillMine()) return; // the wallet changed while this was on its way: not theirs to see
        setView({ kind: 'detail', owner: startedFor, detail });
        // The gift's own page in Studio can now say that its thank-you arrived (ids and a date only, this tab's memory).
        // Not for an event: many guests can thank for one, and its page has no such place.
        if (detail.gift?.projectId && !detail.event) rememberThankYou(sessionWallet(), detail.gift.projectId, { notificationId, createdAt: detail.createdAt });
        live.current.onOpened?.();
      })
      .catch((error: unknown) => {
        if (stillMine()) setView({ kind: isNotYours(error) ? 'denied' : 'error' });
      });
    return () => abort.abort();
  }, [notificationId]);

  // The wallet or session changed while an item was open: forget it at once and say why.
  useEffect(() => {
    if (openedFor.current === owner) return;
    openedFor.current = owner;
    request.current?.abort();
    request.current = null;
    setView((now) => (now.kind === 'idle' ? now : { kind: 'denied' }));
  }, [owner]);

  // Guarded at render as well, so not even one frame shows it to another wallet.
  const detail = view.kind === 'detail' && view.owner === owner ? view.detail : null;
  const denied = view.kind === 'denied' || (view.kind === 'detail' && !detail);
  const gift = detail?.gift ?? null;
  const event = detail?.event ?? null;
  const from = event ? `A guest at ${event.name}` : detail?.recipientLabel;

  return (
    <Dialog.Root open={!!notificationId} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="np-overlay ng-thanks-overlay fixed">
          <Dialog.Content
            data-testid="thank-you-detail"
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              const back = opener.current?.isConnected && opener.current !== document.body ? opener.current : (returnFocus?.() ?? null);
              opener.current = null;
              if (!back) return;
              event.preventDefault();
              back.focus();
            }}
            className="np-modal ng-thanks-dialog"
          >
            <Dialog.Title className="ng-thanks-dialog-title [overflow-wrap:anywhere]">
              {detail ? `${from} sent you a thank-you` : 'Thank-you'}
            </Dialog.Title>

            {view.kind === 'loading' && <p role="status" className="ng-thanks-text">Opening…</p>}
            {denied && <p data-testid="thank-you-denied" role="status" className="ng-thanks-text">{SIGN_IN}</p>}
            {view.kind === 'error' && (
              <p data-testid="thank-you-error" role="alert" className="ng-thanks-text">
                This thank-you could not be opened right now. Close this and try again in a moment.
              </p>
            )}

            {detail && (
              <ThankYouCard gift={gift} testId="thank-you-card">
                <p data-testid="thank-you-text" dir="auto" className="ng-thanks-words is-large whitespace-pre-wrap break-words">{detail.text}</p>
                <p className="ng-thanks-small">
                  <time dateTime={detail.createdAt}>{formatDateTime(detail.createdAt)}</time>
                </p>
                {gift && (
                  <p data-testid="thank-you-gift" className="ng-thanks-small">
                    For your gift of {formatDecimalAmount(gift.amount, gift.assetCode)}
                  </p>
                )}
                {/* Where the ticket went, never "from": it can be forwarded, and nobody proved who wrote. */}
                {event && (
                  <p data-testid="thank-you-ticket" className="ng-thanks-small [overflow-wrap:anywhere]">
                    Ticket {event.ticketNumber}
                    {event.emailedTo && `, sent to ${event.emailedTo}`}
                  </p>
                )}
              </ThankYouCard>
            )}

            <div className="ng-thanks-actions">
              {gift && (
                <Link
                  to={`/studio/projects/${encodeURIComponent(gift.projectId)}`}
                  data-testid="thank-you-view-gift"
                  onClick={onClose}
                  className={`${link} st-primary`}
                >
                  {event ? 'View event' : 'View gift'}
                </Link>
              )}
              <Link
                to="/activity"
                data-testid="thank-you-back"
                onClick={onClose}
                className={link}
              >
                Back to Activity
              </Link>
              <Dialog.Close className={`${link} is-ghost`}>Close</Dialog.Close>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
