import { useEffect, useRef, useState, type ReactNode } from 'react';
import { fetchBoundReply, isSignInRequired, sendBoundReply, type RecipientGift } from '@/api/boundGift.api';
import { NOTE_LIMIT, noteLength, noteProblem, PRESET_NOTES } from '@/api/thanks.api';
import { ApiError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/formatTime';
import { deliveredCells } from '@/lib/payoutDelivery';
import { ThankYouCard } from '@/components/thanks/ThankYouCard';

type Offer =
  | { kind: 'checking' | 'hidden' | 'closed' }
  | { kind: 'open' }
  /** `text`: the words, held in memory only and only when the server said this very request stored them. */
  | { kind: 'sent'; createdAt: string; text: string | null; basis?: 'existed' | 'unknown' };

const CUSTOM = 'custom';
// A send that got no clear answer may have been saved: nothing here ever calls it "not sent".
const UNSETTLED = 'We could not confirm whether your thank-you was sent. It had not been saved when this page checked, but it may still be. Your note is still here: try again in a moment.';
const UNCONFIRMED = 'We could not confirm whether your thank-you was sent. Your note is still here: try again in a moment.';
const NOT_SENT = 'Your thank-you was not sent. Your note is still here: try again in a moment.';
const INVALID = 'This note cannot be sent as written. Change it and try again.';
const CLOSED = 'A thank-you can no longer be sent for this gift.';
const STORED_NOTHING = 'A thank-you had already been saved for this gift, so this send stored nothing.';
// True for a gift to a wallet only: its recipient signs in, on any device, and its reply has no end (check B-23).
const LATER = 'Keep this link: you can send your thank-you with it later.';
const UNKNOWN_WORDS = 'A thank-you is saved for this gift. This page cannot tell whether its words are the ones written here.';

const button = 'nv-button ng-thanks-btn';
const primary = button;
const quiet = `${button} secondary`;

/** What a failed reply call means: the gift takes no reply, the note is refused, nothing reached the note, or nobody knows. */
function failure(error: unknown): 'signin' | 'refused' | 'invalid' | 'transient' | 'unclear' {
  if (isSignInRequired(error)) return 'signin';
  if (!(error instanceof ApiError) || error.status === undefined) return 'unclear';
  if (error.status === 400) return 'invalid';
  if (error.status === 403 || error.status === 404 || error.status === 409) return 'refused';
  if (error.status === 429) return 'transient';
  return 'unclear';
}

/**
 * The receipt of a gift to a wallet (`children`), with what was received and the recipient's one private thank-you
 * (rule G10). The thank-you is offered only once Stellar has confirmed the payment, once, and also after the gift's
 * expiry (check B-23): the server decides, by the recipient's session. Before the confirmation nothing is asked.
 *
 * It stands in for the emailed gift's thank-you (components/thanks/GiftThanks), which is tied to a key kept in the
 * collecting browser; here the recipient's sign-in is the authority, on any device. Nothing here can start a payment.
 */
export function BoundGiftThanks({ locator, gift, children }: { locator: string; gift: RecipientGift; children: ReactNode }) {
  const payout = gift.payout;
  const confirmed = gift.status === 'REDEEMED' && payout?.status === 'confirmed' && !!payout.txHash;
  const saved = gift.reply?.createdAt ?? null;
  const [offer, setOffer] = useState<Offer>(saved ? { kind: 'sent', createdAt: saved, text: null } : { kind: 'checking' });
  const [composing, setComposing] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // A send had no clear answer: a thank-you may be saved already, so none is promised for later.
  const [unclear, setUnclear] = useState(false);
  const sendingRef = useRef(false);
  // A send of this tab whose outcome was never learned: the next press reads the saved reply before sending anything.
  const unresolved = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The reply's state is asked once the payment is confirmed, and not when the gift's view already carries a reply.
  useEffect(() => {
    if (!confirmed || saved) return;
    let stale = false;
    fetchBoundReply(locator)
      .then((state) => {
        if (stale) return;
        setOffer(state.reply ? { kind: 'sent', createdAt: state.reply.createdAt, text: null } : { kind: 'open' });
      })
      .catch(() => {
        // Not open (409), switched off, unreachable or signed out: no offer, and the receipt is complete without it.
        if (!stale) setOffer({ kind: 'hidden' });
      });
    return () => {
      stale = true;
    };
  }, [confirmed, saved, locator]);

  // In the place it keeps once paid: the receipt's status line says the confirmation only if it stays the same element.
  if (!confirmed || !payout) return <>{null}{children}</>;

  const [asset, amount] = deliveredCells(payout);
  const senderName = gift.senderName;
  const text = choice === CUSTOM ? custom : (choice ?? '');
  const length = noteLength(custom);
  const customProblem = choice === CUSTOM && length > 0 ? noteProblem(custom) : null;
  const canSend = !!choice && !noteProblem(text) && !sending;

  const send = async () => {
    const typed = text.trim();
    if (sendingRef.current || noteProblem(text)) return; // one request per press, even on a double press
    sendingRef.current = true;
    setSending(true);
    setProblem(null);
    /** Reads what the server holds after an unclear send. True when that settled what to show. */
    const settledByRead = async (): Promise<boolean> => {
      try {
        const found = await fetchBoundReply(locator);
        if (!alive.current) return true;
        if (found.reply) {
          setOffer({ kind: 'sent', createdAt: found.reply.createdAt, text: null, basis: 'unknown' });
          setComposing(false);
          return true;
        }
        unresolved.current = false; // nothing saved at this moment: the person may send again
        return false;
      } catch (error) {
        if (!alive.current) return true;
        if (failure(error) === 'refused') setOffer({ kind: 'closed' });
        else if (failure(error) !== 'signin') setProblem(UNCONFIRMED);
        return true;
      }
    };
    try {
      if (unresolved.current && (await settledByRead())) return;
      const answer = await sendBoundReply(locator, typed);
      if (!alive.current) return;
      if (!answer.reply) setProblem(NOT_SENT);
      else {
        // The typed words are shown as "sent" only when the server said this request stored them.
        setOffer({ kind: 'sent', createdAt: answer.reply.createdAt, text: answer.created === true ? typed : null, basis: answer.created === true ? undefined : answer.created === false ? 'existed' : 'unknown' });
        setComposing(false);
      }
    } catch (error) {
      if (!alive.current) return;
      const kind = failure(error);
      if (kind === 'signin') return; // the session ended: the page asks for sign-in and comes back to this gift
      if (kind === 'refused') {
        setOffer({ kind: 'closed' });
        setComposing(false);
      } else if (kind === 'invalid') setProblem(INVALID);
      else if (kind === 'transient') setProblem(NOT_SENT); // refused before it reached the note: nothing was saved
      else {
        unresolved.current = true;
        setUnclear(true);
        if (!(await settledByRead()) && alive.current) setProblem(UNSETTLED);
      }
    } finally {
      sendingRef.current = false;
      if (alive.current) setSending(false);
    }
  };

  return (
    <>
      <section data-testid="gift-thanks" aria-label="Your gift" className="ng-thanks">
        <p data-testid="thanks-received" className="ng-thanks-received">
          You received {amount} {asset}
        </p>

        {offer.kind === 'sent' && (
          <ThankYouCard gift={gift} testId="thanks-sent">
            <p className="ng-thanks-title is-sent">Thank-you sent{senderName ? ` to ${senderName}` : ''}</p>
            {offer.text !== null && (
              <p data-testid="thanks-sent-text" dir="auto" className="ng-thanks-words whitespace-pre-wrap break-words">{offer.text}</p>
            )}
            {offer.basis === 'existed' && (
              <p data-testid="thanks-sent-earlier" className="ng-thanks-text">{STORED_NOTHING}</p>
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
          <ThankYouCard gift={gift} testId="thanks-compose">
            <p className="ng-thanks-title">Send a thank-you to {senderName ?? 'the sender'}</p>
            <p className="ng-thanks-small">A private note, sent once. It does not change your gift.</p>
            <div role="group" aria-label="Choose your note" className="ng-thanks-choices">
              {[...PRESET_NOTES, CUSTOM].map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={choice === option}
                  disabled={sending}
                  onClick={() => {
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
                <label htmlFor="bound-thanks-note" className="ng-thanks-label">Your note</label>
                <textarea
                  id="bound-thanks-note"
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
                  aria-describedby="bound-thanks-count"
                  className="ng-thanks-note"
                />
                <p id="bound-thanks-count" data-testid="thanks-count" className={`ng-thanks-count ${length > NOTE_LIMIT ? 'is-over' : ''}`}>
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
              <button type="button" data-testid="thanks-skip" className={quiet} disabled={sending} onClick={() => setComposing(false)}>
                Skip
              </button>
            </div>
          </ThankYouCard>
        )}

        {offer.kind === 'closed' && (
          <p data-testid="thanks-closed" role="status" className="ng-thanks-text">{CLOSED}</p>
        )}

        {offer.kind === 'open' && !composing && (
          <div className="ng-thanks-actions is-center">
            <button type="button" data-testid="thanks-open" className={primary} onClick={() => setComposing(true)}>
              Send a thank-you
            </button>
          </div>
        )}
        {offer.kind === 'open' && !unclear && <p className="ng-thanks-small">{LATER}</p>}
      </section>
      {children}
    </>
  );
}
