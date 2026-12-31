import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ClaimPass } from '@/api/guest.api';
import {
  fetchGiftThanks, forgetRefusedReplyKey, isReplyStorageEvent, noteLength, noteProblem, NOTE_LIMIT, noteReplySent, PRESET_NOTES,
  readReplyKey, replyRefused, replySentAt, sendGiftThanks, thanksFailure,
} from '@/api/thanks.api';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useNetworkName } from '@/hooks/useNetworkName';
import { formatDateTime } from '@/lib/formatTime';
import { receiptDelivery } from '@/lib/payoutDelivery';
import { ThankYouCard } from './ThankYouCard';

type Offer =
  | { kind: 'checking' | 'hidden' }
  | { kind: 'open'; senderName: string | null }
  /**
   * `text` is what the person typed, held in this component's memory only: the server never returns the saved
   * text. It is set only when the server said that this tab's own request stored the note (`created: true`), and
   * it is emptied when the person presses Done. Otherwise it is null and `basis` says what is known instead:
   * `existed`, this request stored nothing because a note was already saved (`created: false`); `unknown`, a note
   * is saved and nothing says whose request stored it (no `created` in the answer, or found by a later read).
   * `earlierTry`: this tab had an unclear Send of its own before, so the saved note may be that one.
   */
  | { kind: 'sent'; senderName: string | null; createdAt: string; text: string | null; basis?: Basis; earlierTry?: boolean };
type Basis = 'existed' | 'unknown';

const CUSTOM = 'custom';
/** A first read that fails without a clear refusal is tried once more after this long, in place. */
const FIRST_READ_RETRY_MS = 4000;
/** Where focus goes after the control the person just used has left the page. */
type FocusTarget = 'compose' | 'note' | 'sent' | 'open' | 'closed' | 'receipt';
const focusable = 'outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded';
// An unclear failure that could not be checked: the note may have been saved, so this never says "not sent".
const UNCONFIRMED = 'We could not confirm whether your thank-you was sent. Your note is still here: try again in a moment.';
// An unclear failure, and the check found nothing saved: the lost request may still be stored after the check, so
// this does not say "not sent" either. Only an answer that never reached the note (429) is a plain "not sent".
const UNSETTLED = 'We could not confirm whether your thank-you was sent. It had not been saved when this page checked, but it may still be. Your note is still here: try again in a moment.';
const NOT_SENT = 'Your thank-you was not sent. Your note is still here: try again in a moment.';
const INVALID = 'This note cannot be sent as written. Change it and try again.';
const CLOSED = 'A thank-you can no longer be sent for this gift.';
// For a browser that holds no reply key. "Only" keeps it true for a gift nobody can thank for any more (collected
// before reply keys existed, or the answer that carried the key was lost): it names the one place, and promises nothing.
const ELSEWHERE = 'A thank-you can only be sent from the browser that collected this gift.';
// For a gift that was one of several: no browser holds a key for it, so nobody is sent to look for one.
const SEVERAL = 'A thank-you can only be sent when a gift goes to one person alone. This one was sent together with others.';
// What is said in place of the words when they cannot be called "the words that were sent" (review T1).
const STORED_NOTHING = 'A thank-you had already been saved for this gift, so this send stored nothing.';
const MAYBE_EARLIER_TRY = ' It may be the note you tried to send a moment ago: this page cannot tell.';
const UNKNOWN_WORDS = 'A thank-you is saved for this gift. This page cannot tell whether its words are the ones written here.';

const button = 'nv-button ng-thanks-btn';
const primary = button;
const quiet = `${button} secondary`;

/**
 * The receipt state of a paid gift, around the normal receipt (`children`): "You received 3 XLM"
 * with the network's name, and the offer to send the giver one private thank-you note.
 *
 * It appears only for a GIFT pass whose payout Stellar has confirmed; anything else renders the
 * receipt alone, unchanged. The offer exists only in the browser that redeemed the gift: it holds
 * the reply key the redemption answer carried (contract revision 2). Without a key the receipt is
 * shown as before and the thank-you routes are never called. `credential` (the token of the
 * emailed link) only names where the key is stored; it is never sent to a thank-you route.
 *
 * Nothing here can start a payment or a wallet prompt: the only calls are the two thank-you
 * requests, authorised by the reply key in a header. A refusal or an outage hides the offer and
 * leaves the receipt complete; a 401 also removes the stored key.
 */
export function GiftThanks({
  pass,
  credential,
  claimedHere = false,
  children,
}: {
  pass: ClaimPass;
  credential: string;
  /**
   * This tab itself completed the claim (it is still in the page's memory). Only then does the heading say "You
   * received": after a reload, or for anyone who opens the link of a gift that was already collected, the page
   * does not know who is looking, and says what happened to the gift instead (review W1).
   */
  claimedHere?: boolean;
  children: ReactNode;
}) {
  const payout = pass.payout;
  const confirmed = pass.kind === 'GIFT' && pass.status === 'REDEEMED' && payout?.status === 'confirmed' && !!payout.txHash;
  const payoutId = confirmed && payout ? payout.id : null;
  const network = useNetworkName();
  // Until the server has named a network, useNetworkName names the one the app was built for: a guess, and the
  // wrong one on the local simulation. This receipt names a network only once the server has named it, and none
  // while the settings are on their way, if they cannot be read, or if they arrive without a network.
  const networkRead = useAppSettings().network !== null;
  const receipt = useRef<HTMLDivElement>(null);
  // Bumped when the stored key may have changed (removed after a 401 here, or changed by another tab).
  const [keyRead, setKeyRead] = useState(0);
  // The receipt may be in view already: a press on "View receipt" marks it, so that it is never without an answer.
  const [shown, setShown] = useState(false);
  const [replyKey, setReplyKey] = useState<string | null>(null);
  const [offer, setOffer] = useState<Offer>({ kind: 'checking' });
  const [composing, setComposing] = useState(false);
  const [done, setDone] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);
  const sendingRef = useRef(false);
  // A note sent from this tab whose outcome was never learned (no clear answer, and the check failed too).
  // While it is set nothing more is sent: the next press reads the saved reply first.
  const unresolved = useRef(false);
  // This tab made a Send that got no clear answer. It stays true after a check found nothing saved yet: the
  // server may still store that request, and a later answer "a note already existed" may be about it.
  const triedUnclearly = useRef(false);
  // The gift the screen is about now: an answer for an earlier one is dropped.
  const current = useRef(payoutId);
  current.current = payoutId;
  const offerKind = useRef(offer.kind);
  offerKind.current = offer.kind;
  // "Send a thank-you", Skip, Send and Done each remove themselves from the page. Focus follows the
  // person to what replaced them, so a keyboard or screen-reader user is not dropped at the top.
  // Set only by the person's own action, never on arrival.
  const focusNext = useRef<FocusTarget | null>(null);
  const targets = useRef<Partial<Record<FocusTarget, HTMLElement | null>>>({});
  const target = (name: FocusTarget) => (el: HTMLElement | null) => {
    targets.current[name] = el;
  };
  useEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    const el = next === 'receipt' ? receipt.current : targets.current[next];
    if (!el) return; // not on the page yet: a later render has it
    focusNext.current = null;
    el.focus();
  });

  // The server refused this browser's key while this page was open (kept here too, for a browser without storage).
  const [keyRefused, setKeyRefused] = useState(false);
  /**
   * The server refused this key (401): it is removed, that is noted, the offer is withdrawn and it is never asked
   * with again. This runs for every 401, also one whose answer the page no longer wants (the person moved on):
   * a refused key must not stay behind for a later request (review T6). A newer key stored since is left alone.
   */
  const dropKey = useCallback((refused: string, startAfresh = true) => {
    if (!forgetRefusedReplyKey(credential, refused)) return false;
    setKeyRefused(true);
    // Reading the stored key again starts the offer afresh (hidden, nothing said). A refusal met while sending
    // has something to say first ("can no longer be sent"), so that path withdraws the offer itself.
    if (startAfresh) setKeyRead((n) => n + 1);
    return true;
  }, [credential]);
  // Whether this is a browser that never held a key for this gift, known at the first render (storage is read here,
  // not in an effect), so its sentence never flashes in the browser that has one. A browser whose key the server
  // refused did collect the gift: it is not sent to look for another browser, now or after a reload. No key, no request.
  const neverHeldKey = useMemo(() => {
    void keyRead; // read again when the key may have changed (removed here, or by another tab)
    return !!payoutId && readReplyKey(credential) === null && !replyRefused(credential);
  }, [payoutId, credential, keyRead]);

  // First read, and again whenever the gift or the stored key changes. No key, no request.
  useEffect(() => {
    const key = payoutId ? readReplyKey(credential) : null;
    setReplyKey(key);
    setOffer({ kind: payoutId && key ? 'checking' : 'hidden' });
    setComposing(false);
    setClosed(false);
    setProblem(null);
    unresolved.current = false;
    triedUnclearly.current = false;
    if (!payoutId || !key) return;
    let stale = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    const read = (mayRetry: boolean) =>
      fetchGiftThanks(payoutId, key)
        .then((thanks) => {
          if (stale) return;
          setOffer(thanks.reply
            ? { kind: 'sent', senderName: thanks.senderName, createdAt: thanks.reply.createdAt, text: null }
            : { kind: 'open', senderName: thanks.senderName });
        })
        .catch((error: unknown) => {
          const failure = thanksFailure(error);
          if (failure === 'unauthorized') return void dropKey(key); // before "stale": the key was refused either way
          if (stale) return;
          // Not eligible, switched off, or unreachable: no offer, and the receipt is complete without it.
          setOffer({ kind: 'hidden' });
          // A refusal is final. An outage or a dropped connection gets one more read, so the offer can
          // still appear without the person reloading the page; a second failure is left alone.
          if (mayRetry && (failure === 'unclear' || failure === 'transient')) again = setTimeout(() => void read(false), FIRST_READ_RETRY_MS);
        });
    // The read starts after this effect has returned, not inside it. React's development build (StrictMode) mounts
    // every effect, cleans it up and mounts it again in one go: started here, each mount sent its own request, so a
    // page that first met the gift already paid asked twice. A mount cleaned up before its turn sends nothing.
    queueMicrotask(() => {
      if (!stale) void read(true);
    });
    return () => {
      stale = true;
      clearTimeout(again);
    };
  }, [payoutId, credential, keyRead, dropKey]);

  // Another tab of this browser removed the key, or sent the one note this gift can take.
  const composingNow = useRef(composing);
  composingNow.current = composing;
  useEffect(() => {
    if (!payoutId) return;
    const changed = (event: StorageEvent) => {
      if (!isReplyStorageEvent(event, credential)) return;
      const key = readReplyKey(credential);
      if (key !== replyKey) {
        setKeyRead((n) => n + 1);
        return;
      }
      // A tab that is only showing the offer follows at once. A tab where a note is being written is
      // left alone: nothing is taken from under the person's hands, and their own Send is answered
      // by the server (`created: false`), which is when they are told.
      if (!key || offerKind.current !== 'open' || composingNow.current || !replySentAt(credential)) return;
      fetchGiftThanks(payoutId, key)
        .then((thanks) => {
          if (current.current !== payoutId || offerKind.current !== 'open' || composingNow.current || !thanks.reply) return;
          setOffer({ kind: 'sent', senderName: thanks.senderName, createdAt: thanks.reply.createdAt, text: null });
        })
        .catch((error: unknown) => {
          if (thanksFailure(error) === 'unauthorized') dropKey(key);
          // anything else: told when this tab sends
        });
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [payoutId, credential, replyKey, dropKey]);

  // In the place it keeps once paid: the receipt's status line says the confirmation only if it stays the same element.
  if (!payoutId || !payout) return <>{null}<div>{children}</div></>;

  const delivered = receiptDelivery(payout);
  const senderName = offer.kind === 'open' || offer.kind === 'sent' ? offer.senderName : null;
  const text = choice === CUSTOM ? custom : (choice ?? '');
  const length = noteLength(custom);
  const customProblem = choice === CUSTOM && length > 0 ? noteProblem(custom) : null;
  const canSend = !!choice && !noteProblem(text) && !sending;

  /** The offer is over: the gift stopped qualifying, or the key was refused and removed. The receipt below is unaffected. */
  const withdraw = (keyRefused: boolean) => {
    focusNext.current = 'closed';
    if (keyRefused) setReplyKey(null);
    setOffer({ kind: 'hidden' });
    setComposing(false);
    setClosed(true);
  };

  /**
   * Sends the note, once per tap. The rules (contract sections 3 and 6, review T1):
   * - an unclear failure (timeout, lost connection, 5xx, gateway error) may have been saved, so the saved reply
   *   is read before anything is said, and a note that may be saved is never called "not sent";
   * - only the person sends again (Try again); the page never repeats a send by itself;
   * - the typed words are shown as "the words that were sent" only when the server answered this very request
   *   with `created: true`. `created: false` means this request stored nothing. No `created`, or a reply found
   *   by a later read, means a thank-you is saved and nothing says whose words it holds (another tab's Send can
   *   commit and lose its answer, leaving no trace in this browser): the date is shown, the words are not.
   */
  const send = async () => {
    const typed = text.trim();
    const key = replyKey;
    if (sendingRef.current || !key || noteProblem(text)) return; // one request per tap, even on a double tap
    sendingRef.current = true;
    setSending(true);
    setProblem(null);
    const showSaved = (senderName: string | null, createdAt: string, words: string | null, basis?: Basis) => {
      noteReplySent(credential, createdAt);
      focusNext.current = 'sent';
      setOffer({ kind: 'sent', senderName, createdAt, text: words, basis, earlierTry: basis === 'existed' && triedUnclearly.current });
      setComposing(false);
    };
    /** A failed call: a refused key is removed whatever the page shows now; true when that ended the offer. */
    const refusedOrClosed = (error: unknown): boolean => {
      const failure = thanksFailure(error);
      const removed = failure === 'unauthorized' && dropKey(key, current.current !== payoutId);
      if (current.current !== payoutId) return true;
      if (failure === 'unauthorized' || failure === 'refused') {
        withdraw(removed);
        return true;
      }
      return false;
    };
    /** Reads what the server holds after an unclear send. True when that settled it (saved, withdrawn, or still unknown). */
    const settledByRead = async (): Promise<boolean> => {
      try {
        const found = await fetchGiftThanks(payoutId, key);
        if (current.current !== payoutId) return true;
        if (found.reply) {
          showSaved(found.senderName, found.reply.createdAt, null, 'unknown');
          return true;
        }
        unresolved.current = false; // nothing saved at this moment: the person may send again, and that answer settles it
        return false;
      } catch (error) {
        if (!refusedOrClosed(error)) setProblem(UNCONFIRMED);
        return true;
      }
    };
    try {
      // An earlier attempt of this tab is still unresolved: check before sending anything.
      if (unresolved.current && (await settledByRead())) return;
      const saved = await sendGiftThanks(payoutId, key, typed);
      if (current.current !== payoutId) return;
      // The contract answers a send with the saved reply; without one nothing is claimed as sent.
      if (!saved.reply) setProblem(NOT_SENT);
      else if (saved.created === true) showSaved(saved.senderName, saved.reply.createdAt, typed); // stored by this request
      else showSaved(saved.senderName, saved.reply.createdAt, null, saved.created === false ? 'existed' : 'unknown');
    } catch (error) {
      if (refusedOrClosed(error)) return;
      const failure = thanksFailure(error);
      if (failure === 'invalid') setProblem(INVALID);
      else if (failure === 'transient') setProblem(NOT_SENT); // refused before it reached the note: nothing was saved
      else {
        unresolved.current = true;
        triedUnclearly.current = true;
        if (!(await settledByRead()) && current.current === payoutId) setProblem(UNSETTLED);
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const viewReceipt = () => {
    receipt.current?.scrollIntoView?.({ block: 'center' });
    receipt.current?.focus({ preventScroll: true });
    setShown(true);
  };

  return (
    <>
      <section data-testid="gift-thanks" aria-label="Your gift" className="ng-thanks">
        <p data-testid="thanks-received" className="ng-thanks-received">
          {!delivered ? 'Delivery details unavailable' : claimedHere
            ? `You received ${delivered.amount} ${delivered.asset}`
            : `This gift was paid: ${delivered.amount} ${delivered.asset}`}
        </p>
        <p className="ng-thanks-small">
          {networkRead ? (
            <span data-testid="thanks-network" data-network={network.kind} className="ng-thanks-network">
              {network.label}
            </span>
          ) : (
            // The badge's place is held with nothing in it, so the buttons below do not move when the name arrives.
            <span data-testid="thanks-network-place" aria-hidden="true" className="ng-thanks-network invisible">
              &nbsp;
            </span>
          )}
        </p>

        {offer.kind === 'sent' && (
          <ThankYouCard gift={pass} testId="thanks-sent">
            <p ref={target('sent')} tabIndex={-1} className={`ng-thanks-title is-sent ${focusable}`}>
              Thank-you sent{senderName ? ` to ${senderName}` : ''}
            </p>
            {/* The words are shown from memory, right after the request that stored them, until Done; after a reload only the date is known. */}
            {offer.text !== null && (
              <p data-testid="thanks-sent-text" dir="auto" className="ng-thanks-words whitespace-pre-wrap break-words">{offer.text}</p>
            )}
            {offer.basis === 'existed' && (
              <p data-testid="thanks-sent-earlier" className="ng-thanks-text">
                {STORED_NOTHING}
                {offer.earlierTry ? MAYBE_EARLIER_TRY : ''}
              </p>
            )}
            {offer.basis === 'unknown' && (
              <p data-testid="thanks-sent-unknown" className="ng-thanks-text">{UNKNOWN_WORDS}</p>
            )}
            <p className="ng-thanks-small">
              <time dateTime={offer.createdAt}>{formatDateTime(offer.createdAt)}</time>
            </p>
          </ThankYouCard>
        )}

        {composing && offer.kind === 'open' && (
          <ThankYouCard gift={pass} testId="thanks-compose">
            <p ref={target('compose')} tabIndex={-1} className={`ng-thanks-title ${focusable}`}>
              Send a thank-you to {senderName ?? 'the sender'}
            </p>
            <p className="ng-thanks-small">A private note, sent once. It does not change your gift.</p>
            <div role="group" aria-label="Choose your note" className="ng-thanks-choices">
              {[...PRESET_NOTES, CUSTOM].map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={choice === option}
                  disabled={sending}
                  onClick={() => {
                    if (option === CUSTOM && choice !== CUSTOM) focusNext.current = 'note';
                    setChoice(option);
                    setProblem(null);
                  }}
                  className={`ng-thanks-choice ${choice === option ? 'is-on' : ''}`}
                >
                  {option === CUSTOM ? 'Write my own' : option}
                </button>
              ))}
            </div>
            {choice === CUSTOM && (
              <div>
                <label htmlFor="thanks-note" className="ng-thanks-label">Your note</label>
                <textarea
                  id="thanks-note"
                  ref={target('note')}
                  data-testid="thanks-note"
                  dir="auto"
                  rows={3}
                  value={custom}
                  disabled={sending}
                  onChange={(e) => {
                    setCustom(e.target.value);
                    setProblem(null);
                  }}
                  aria-invalid={customProblem ? true : undefined}
                  aria-describedby="thanks-count"
                  className="ng-thanks-note"
                />
                <p id="thanks-count" data-testid="thanks-count" className={`ng-thanks-count ${length > NOTE_LIMIT ? 'is-over' : ''}`}>
                  {length}/{NOTE_LIMIT}
                  {customProblem ? ` · ${customProblem}` : ''}
                </p>
              </div>
            )}
            {problem && (
              <p data-testid="thanks-problem" role="alert" className="ng-thanks-problem">{problem}</p>
            )}
            <div className="ng-thanks-actions">
              <button type="button" data-testid="thanks-send" className={primary} disabled={!canSend} onClick={send}>
                {sending ? 'Sending…' : problem ? 'Try again' : 'Send'}
              </button>
              <button
                type="button"
                data-testid="thanks-skip"
                className={quiet}
                disabled={sending}
                onClick={() => {
                  focusNext.current = 'open';
                  setComposing(false);
                }}
              >
                Skip
              </button>
            </div>
          </ThankYouCard>
        )}

        {closed && (
          <p ref={target('closed')} tabIndex={-1} data-testid="thanks-closed" role="status" className={`ng-thanks-text ${focusable}`}>{CLOSED}</p>
        )}

        {!done && !composing && (
          <div className="ng-thanks-actions is-center">
            {/* While the first answer is on its way the offer's place is held, so the buttons beside it do not move under a finger when it arrives. */}
            {offer.kind === 'checking' && (
              <span data-testid="thanks-open-place" aria-hidden="true" className={`${primary} invisible inline-flex items-center`}>
                Send a thank-you
              </span>
            )}
            {offer.kind === 'open' && (
              <button
                ref={target('open')}
                type="button"
                data-testid="thanks-open"
                className={primary}
                onClick={() => {
                  focusNext.current = 'compose';
                  setComposing(true);
                }}
              >
                Send a thank-you
              </button>
            )}
            <button type="button" data-testid="thanks-view-receipt" className={quiet} onClick={viewReceipt}>
              View receipt
            </button>
            <button
              type="button"
              data-testid="thanks-done"
              className={quiet}
              onClick={() => {
                focusNext.current = 'receipt';
                setDone(true);
                // Done: the words just sent, and anything written and not sent, leave the page and its memory
                // (whoever uses this tab next reads none of it). The dated acknowledgment stays (review T4).
                setChoice(null);
                setCustom('');
                setProblem(null);
                setOffer((now) => (now.kind === 'sent' && now.text !== null ? { ...now, text: null } : now));
              }}
            >
              Done
            </button>
          </div>
        )}
        {!!payoutId && neverHeldKey && !keyRefused && !closed && !done && (
          pass.sentToSeveral
            ? <p data-testid="thanks-several" className="ng-thanks-text">{SEVERAL}</p>
            : <p data-testid="thanks-elsewhere" className="ng-thanks-text">{ELSEWHERE}</p>
        )}
      </section>
      <div
        ref={receipt}
        tabIndex={-1}
        data-shown={shown || undefined}
        onBlur={() => setShown(false)}
        className={`outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded-xl ${shown ? 'ring-2 ring-sky-500' : ''}`}
      >
        {children}
      </div>
    </>
  );
}
