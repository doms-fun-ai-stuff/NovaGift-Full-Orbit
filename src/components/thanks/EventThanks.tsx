import { useEffect, useRef, useState } from 'react';
import type { Payout } from '@/api/funding.api';
import {
  eventReplySentAt, eventReplySkipped, forgetEventReplyKey, isEventReplyChange, noteEventReplySent, readEventReplyKey,
  sendEventThanks, skipEventReply,
} from '@/api/eventThanks.api';
import { NOTE_LIMIT, noteLength, noteProblem, PRESET_NOTES, thanksFailure } from '@/api/thanks.api';
import { ApiError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/formatTime';
import { ThankYouCard } from './ThankYouCard';

type Offer =
  | { kind: 'hidden' | 'open' | 'writing' }
  /** unclear: a send of this page had no clear answer before, so nobody can say that nothing was sent. */
  | { kind: 'skipped' | 'closed'; unclear: boolean }
  /** When it was saved, never what it said: at an event the phone is often borrowed. before: by an earlier send. */
  | { kind: 'sent'; createdAt: string; before?: 'sent' | 'maybe-mine' };
type FocusTarget = 'compose' | 'note' | 'sent' | 'skipped' | 'closed';

const CUSTOM = 'custom';
// Whatever happens to the thank-you, the gift was paid before it was offered.
const SAFE = 'Your gift is not affected: there is nothing to collect again.';
const NOT_SENT = 'Your thank-you was not sent. Your note is still here: try again in a moment. ' + SAFE;
// No clear answer: it may have been saved, so this never says "not sent". The server saves one at most.
const UNCONFIRMED = 'We could not confirm whether your thank-you was sent. Your note is still here. Try again in a moment: the host gets it only once. ' + SAFE;
const NOT_YET = 'The payment of this gift is not confirmed yet. Your note is still here: try again in a moment. ' + SAFE;
const INVALID = 'This note cannot be sent as written. Change it and try again.';
const CLOSED = 'A thank-you cannot be sent for this gift. ' + SAFE;
const CLOSED_UNCLEAR = 'An earlier try may have been sent. Another thank-you cannot be sent for this gift. ' + SAFE;
const ALREADY = 'A thank-you was already sent for this ticket, so this one was not saved.';
const MAYBE_MINE = ' It may be the one you tried to send a moment ago.';

const button = 'nv-button ng-thanks-btn';
const quiet = button + ' secondary';
const focusable = 'outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded';

/** What this browser knows without asking: whether it collected the ticket, and what was done with the offer. */
function known(credential: string): Offer {
  const sentAt = eventReplySentAt(credential);
  if (sentAt) return { kind: 'sent', createdAt: sentAt };
  return { kind: readEventReplyKey(credential) && !eventReplySkipped(credential) ? 'open' : 'hidden' };
}

/**
 * The optional thank-you of a guest to the host of an event, for the browser that collected the ticket's gift (it
 * holds the key of that collection) and only once Stellar has confirmed the payment. In any other browser it shows
 * nothing at all. It stands under everything else on the receipt, so its arrival moves nothing.
 *
 * It asks the server nothing until the guest presses Send: 200 guests waiting behind one address make no request more
 * than before. The thank-you of a gift to one person is apart (GiftThanks), with a key and rules of its own.
 */
export function EventThanks({ credential, payout, eventName, gift }: {
  /** What opens this page: the ticket's code, or the token of the saved spot's link. It only names where the key is kept. */
  credential: string;
  payout: Payout | null | undefined;
  eventName: string;
  gift: { presentation?: unknown };
}) {
  const [offer, setOffer] = useState<Offer>(() => known(credential));
  const [choice, setChoice] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sendingRef = useRef(false);
  // A send of this page got no clear answer. A thank-you found saved later may be that one, and no later refusal can
  // say that nothing was sent.
  const triedUnclearly = useRef(false);

  // Each step removes the button that was just pressed: focus follows the guest to what replaced it.
  const focusNext = useRef<FocusTarget | null>(null);
  const targets = useRef<Partial<Record<FocusTarget, HTMLElement | null>>>({});
  const target = (name: FocusTarget) => (el: HTMLElement | null) => {
    targets.current[name] = el;
  };
  useEffect(() => {
    const el = focusNext.current && targets.current[focusNext.current];
    if (!el) return;
    focusNext.current = null;
    el.focus();
  });

  // Another tab of this browser sent it, skipped it or collected the ticket. A note being written here stays: this
  // page's own Send is then answered with "already sent".
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (!isEventReplyChange(event, credential)) return;
      setOffer((now) => (now.kind === 'open' || now.kind === 'hidden' ? known(credential) : now));
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [credential]);

  if (offer.kind === 'hidden' || payout?.status !== 'confirmed' || !payout.txHash) return null;

  const host = 'the host of ' + eventName;
  const text = choice === CUSTOM ? custom : (choice ?? '');
  const length = noteLength(custom);
  const customProblem = choice === CUSTOM && length > 0 ? noteProblem(custom) : null;

  const move = (next: Offer, focus: FocusTarget) => {
    focusNext.current = focus;
    setOffer(next);
  };
  /** The end of it, whichever way: nothing of the note stays on this page. */
  const finish = (next: Extract<Offer, { kind: 'sent' | 'skipped' | 'closed' }>) => {
    setChoice(null);
    setCustom('');
    setProblem(null);
    move(next, next.kind);
  };
  const skip = () => {
    // Another tab of this browser sent one while this one was writing: there is nothing left to skip.
    const sentAt = eventReplySentAt(credential);
    if (sentAt) return finish({ kind: 'sent', createdAt: sentAt });
    skipEventReply(credential);
    finish({ kind: 'skipped', unclear: triedUnclearly.current });
  };

  /** One request for each press. The page never repeats a send by itself, and never starts or asks for a collection. */
  const send = async () => {
    const key = readEventReplyKey(credential);
    if (sendingRef.current || noteProblem(text)) return;
    const close = () => finish({ kind: 'closed', unclear: triedUnclearly.current });
    if (!key) return close();
    sendingRef.current = true;
    setSending(true);
    setProblem(null);
    try {
      const { reply, created } = await sendEventThanks(key, text);
      noteEventReplySent(credential, reply.createdAt);
      const before = triedUnclearly.current ? 'maybe-mine' : 'sent';
      finish({ kind: 'sent', createdAt: reply.createdAt, ...(created ? {} : { before }) });
    } catch (error) {
      const failure = thanksFailure(error);
      if (failure === 'unclear') triedUnclearly.current = true;
      const unclear = triedUnclearly.current;
      if (failure === 'invalid') setProblem(INVALID);
      else if (failure === 'unclear') setProblem(UNCONFIRMED);
      else if (failure === 'transient') setProblem(unclear ? UNCONFIRMED : NOT_SENT); // this one was refused before it reached the note
      else if (error instanceof ApiError && error.code === 'payment_not_confirmed') setProblem(unclear ? UNCONFIRMED : NOT_YET);
      else {
        if (failure === 'unauthorized') forgetEventReplyKey(credential);
        close();
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const skipButton = (
    <button type="button" data-testid="event-thanks-skip" className={quiet} disabled={sending} onClick={skip}>
      Skip
    </button>
  );

  return (
    <section data-testid="event-thanks" aria-label="Thank the host" className="ng-thanks">
      {offer.kind === 'open' && (
        <>
          <p className="ng-thanks-text">If you like, send {host} a private thank-you.</p>
          <div className="ng-thanks-actions is-center">
            <button type="button" data-testid="event-thanks-open" className={button} onClick={() => move({ kind: 'writing' }, 'compose')}>
              Send a thank-you
            </button>
            {skipButton}
          </div>
        </>
      )}

      {offer.kind === 'writing' && (
        <ThankYouCard gift={gift} testId="event-thanks-compose">
          <p ref={target('compose')} tabIndex={-1} className={'ng-thanks-title ' + focusable}>
            Send a thank-you to {host}
          </p>
          <p className="ng-thanks-small">
            A private note, sent once. The host reads it with the number of your ticket. It does not change your gift.
          </p>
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
                className={'ng-thanks-choice ' + (choice === option ? 'is-on' : '')}
              >
                {option === CUSTOM ? 'Write my own' : option}
              </button>
            ))}
          </div>
          {choice === CUSTOM && (
            <div>
              <label htmlFor="event-thanks-note" className="ng-thanks-label">Your note</label>
              <textarea
                id="event-thanks-note"
                ref={target('note')}
                data-testid="event-thanks-note"
                dir="auto"
                rows={3}
                value={custom}
                disabled={sending}
                onChange={(e) => {
                  setCustom(e.target.value);
                  setProblem(null);
                }}
                aria-invalid={customProblem ? true : undefined}
                aria-describedby="event-thanks-count"
                className="ng-thanks-note"
              />
              <p id="event-thanks-count" data-testid="event-thanks-count" className={'ng-thanks-count ' + (length > NOTE_LIMIT ? 'is-over' : '')}>
                {length}/{NOTE_LIMIT}
                {customProblem ? ' · ' + customProblem : ''}
              </p>
            </div>
          )}
          {problem && (
            <p data-testid="event-thanks-problem" role="alert" className="ng-thanks-problem">{problem}</p>
          )}
          <div className="ng-thanks-actions">
            <button type="button" data-testid="event-thanks-send" className={button} disabled={!choice || !!noteProblem(text) || sending} onClick={send}>
              {sending ? 'Sending…' : problem ? 'Try again' : 'Send'}
            </button>
            {skipButton}
          </div>
        </ThankYouCard>
      )}

      {offer.kind === 'sent' && (
        <ThankYouCard gift={gift} testId="event-thanks-sent">
          <p ref={target('sent')} tabIndex={-1} className={'ng-thanks-title is-sent ' + focusable}>
            Thank-you sent to {host}
          </p>
          {offer.before && (
            <p className="ng-thanks-text">
              {ALREADY}
              {offer.before === 'maybe-mine' ? MAYBE_MINE : ''}
            </p>
          )}
          <p className="ng-thanks-small">
            <time dateTime={offer.createdAt}>{formatDateTime(offer.createdAt)}</time>
          </p>
        </ThankYouCard>
      )}

      {offer.kind === 'skipped' && (
        <p ref={target('skipped')} tabIndex={-1} role="status" data-testid="event-thanks-skipped" className={'ng-thanks-text ' + focusable}>
          {offer.unclear ? 'Skipped. An earlier try may have been sent.' : 'Skipped. No thank-you was sent.'}
        </p>
      )}
      {offer.kind === 'closed' && (
        <p ref={target('closed')} tabIndex={-1} role="status" data-testid="event-thanks-closed" className={'ng-thanks-text ' + focusable}>
          {offer.unclear ? CLOSED_UNCLEAR : CLOSED}
        </p>
      )}
    </section>
  );
}
