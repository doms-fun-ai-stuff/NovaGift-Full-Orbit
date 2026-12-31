import { useEffect, useState } from 'react';
import { errorText } from '@/api/http';
import type { ProjectKind } from '@/api/projects.api';
import type { StartsFrom, StartWords } from '@/api/runAgain.api';
import { label } from '@/components/gift/editions';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { stroopsToXlm, xlmToStroops } from '@/lib/stellarAmount';

interface RunAgainNoticeProps {
  /** What the draft starts from, as the server stores it with the draft. */
  carried: StartsFrom;
  kind: ProjectKind;
  assetCode: string;
  /** The host would rather start from a blank draft: the server empties the stored start. Rejects with words when it cannot. */
  onDiscard: () => Promise<void>;
  /**
   * A Standard draft: the host changes the message and the signature, or leaves them out, keeping the design and
   * the suggestions. The server stores them under the rule carried words pass. Rejects with words when it refuses.
   */
  onEditing?: (editing: boolean) => void;
  onSaveWords?: (words: StartWords) => Promise<void>;
}

/** "3 gifts of 3 XLM each (9 XLM in all)", or what can be said when the earlier gifts differed. */
function suggestion({ suggestedAmount, suggestedCount }: StartsFrom, assetCode: string): string | null {
  if (!suggestedCount) return null;
  const gifts = `${suggestedCount} gift${suggestedCount === 1 ? '' : 's'}`;
  if (!suggestedAmount) return `${gifts} (the earlier gifts were not all the same amount, so none is suggested)`;
  let total = '';
  try {
    total = ` (${stroopsToXlm(xlmToStroops(suggestedAmount) * BigInt(suggestedCount))} ${assetCode} in all)`;
  } catch {
    // An amount this page cannot add up is still shown as it is.
  }
  return `${gifts} of ${suggestedAmount} ${assetCode} each${total}`;
}

/** One sentence for a message that was not copied, so the host is not left wondering where it went. */
const LEFT_BEHIND: Record<NonNullable<StartsFrom['wordsLeftBehind']>, string> = {
  not_to_several: 'The earlier message was not copied: it was not sent to several people, so it may have been written for one.',
  names_recipient: 'The earlier message or its signature was not copied, because it names one of the earlier recipients.',
  private_detail: 'The earlier message or its signature was not copied, because it holds a number, an address, a link or a payment reference.',
};

/**
 * On a draft made by Run it again: what it starts from, what was left behind,
 * and what the host still has to do before anything can be sent.
 */
export function RunAgainNotice({ carried, kind, assetCode, onDiscard, onSaveWords, onEditing }: RunAgainNoticeProps) {
  const event = kind === 'QR_EVENT';
  const suggested = suggestion(carried, assetCode);
  const { busy, run } = useSingleFlight();
  const [error, setError] = useState<string | null>(null);
  const discard = () =>
    run(async () => {
      setError(null);
      try {
        await onDiscard();
      } catch (err) {
        setError(`The suggestions were not removed. ${errorText(err)}`);
      }
    });

  // The host's own words: open while editing, with what is typed so far.
  const [typed, setTyped] = useState<{ note: string; senderName: string } | null>(null);
  const editing = !!typed || busy;
  useEffect(() => { onEditing?.(editing); }, [editing, onEditing]);
  const hasWords = !!(carried.note || carried.senderName);
  const store = (words: StartWords) =>
    run(async () => {
      setError(null);
      try {
        await onSaveWords?.(words);
        setTyped(null);
      } catch (err) {
        setError(`The message was not saved. ${errorText(err)}`);
      }
    });
  const closeWords = () => {
    setTyped(null);
    setError(null);
  };
  const field =
    'st-input';
  const plain = 'st-btn';

  return (
    <section
      data-testid="run-again-notice"
      className="st-panel st-card space-y-3"
    >
      <div className="st-label">RUN IT AGAIN · NEW DRAFT</div>
      <p className="text-sm text-slate-700 dark:text-slate-300">
        This draft starts from a project you ran before. Nothing has been sent or paid, and nothing will be until you{' '}
        {event ? 'set a new schedule, make new tickets and fund it' : 'add recipients, prepare funding and fund it'}.
      </p>
      <ul className="text-sm text-slate-700 dark:text-slate-300 space-y-1">
        <li data-testid="run-again-design">
          Design: {carried.presentation ? label(carried.presentation).name : 'the standard one (the earlier project had none of its own)'}
          {carried.presentation?.initial ? `, with the initial ${carried.presentation.initial} on every gift's ribbon` : ''}
        </li>
        {(carried.note || carried.senderName) && (
          <li data-testid="run-again-message">
            {carried.note ? `Message: “${carried.note}”` : ''}
            {carried.note && carried.senderName ? ' signed ' : ''}
            {!carried.note && carried.senderName ? 'Signed ' : ''}
            {carried.senderName ? `“${carried.senderName}”` : ''}
          </li>
        )}
        {carried.wordsLeftBehind && <li data-testid="run-again-left-behind">{LEFT_BEHIND[carried.wordsLeftBehind]}</li>}
        {suggested && <li data-testid="run-again-suggestion">Suggested: {suggested}</li>}
      </ul>
      <p className="text-sm text-slate-600 dark:text-slate-400">
        Not copied: recipients and contacts, dates, tickets and links, deposits, payouts and history.{' '}
        {event
          ? 'The design, the count and the amount are filled in when you finish setting up the event, where you can change them.'
          : 'The design and the message are applied when you prepare funding; the amount is offered when you add recipients, where you can change it.'}
      </p>
      {onSaveWords && typed && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void store({ note: typed.note.trim() || null, senderName: typed.senderName.trim() || null });
          }}
        >
          <label htmlFor="run-again-note" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
            Message, sent to every recipient
          </label>
          <textarea
            id="run-again-note"
            data-testid="run-again-note"
            disabled={busy}
            value={typed.note}
            onChange={(e) => setTyped({ ...typed, note: e.target.value })}
            maxLength={500}
            rows={3}
            className={field}
          />
          <label htmlFor="run-again-sender" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
            Signed
          </label>
          <input
            id="run-again-sender"
            data-testid="run-again-sender"
            type="text"
            disabled={busy}
            value={typed.senderName}
            onChange={(e) => setTyped({ ...typed, senderName: e.target.value })}
            maxLength={60}
            className={field}
          />
          <p className="text-xs text-slate-500">
            Plain words only: no numbers, addresses or links, and nobody&apos;s name. It is the same for everyone who gets a gift.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" data-testid="run-again-save-words" disabled={busy} className={plain}>
              {busy ? 'Saving…' : 'Save message'}
            </button>
            <button type="button" data-testid="run-again-cancel-words" onClick={closeWords} disabled={busy} className={plain}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <div className="flex flex-wrap gap-2">
        {onSaveWords && !typed && (
          <button
            type="button"
            data-testid="run-again-edit-words"
            onClick={() => setTyped({ note: carried.note ?? '', senderName: carried.senderName ?? '' })}
            disabled={busy}
            className={plain}
          >
            {hasWords ? 'Edit the message' : 'Write a message'}
          </button>
        )}
        {onSaveWords && !typed && hasWords && (
          <button type="button" data-testid="run-again-drop-words" onClick={() => void store({ note: null, senderName: null })} disabled={busy} className={plain}>
            Leave the message out
          </button>
        )}
        <button type="button" data-testid="run-again-discard" onClick={discard} disabled={busy} className={plain}>
          Start from a blank draft instead
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
    </section>
  );
}
