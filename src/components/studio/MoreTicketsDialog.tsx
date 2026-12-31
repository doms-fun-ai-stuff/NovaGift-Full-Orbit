import { useId, useState, type FormEvent } from 'react';
import { generateTickets } from '@/api/funding.api';
import { errorText } from '@/api/http';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { Modal } from '@/components/ui/Modal';
import { noGiftWords } from '@/lib/giftsFree';

/** What the server makes at once (GenerateCodesSchema). */
const MOST = 2000;
const counted = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

interface MoreTicketsDialogProps {
  eventId: string;
  /** Gifts a guest can still collect now; null before the event is active, when all `poolSize` of them are to come. */
  free: number | null;
  poolSize: number;
  /** Tickets that are out and not used. */
  waiting: number;
  /** A saved spot holds a gift. */
  held: boolean;
  onAdded: (count: number) => void;
  onClose: () => void;
}

/** "Generate More": how many, and what the new tickets are worth. More tickets than gifts are allowed, and said. */
export function MoreTicketsDialog({ eventId, free, poolSize, waiting, held, onAdded, onClose }: MoreTicketsDialogProps) {
  const { busy, run } = useSingleFlight();
  const [error, setError] = useState<string | null>(null);
  const gifts = free ?? poolSize;
  // One ticket for each gift that has none yet.
  const [typed, setTyped] = useState(() => String(Math.min(MOST, Math.max(1, gifts - waiting))));
  const count = /^\d+$/.test(typed.trim()) ? Number(typed) : 0;
  const valid = count >= 1 && count <= MOST;
  const id = useId();
  const words = noGiftWords(held);

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    void run(async () => {
      setError(null);
      try {
        onAdded((await generateTickets(eventId, count)).created);
      } catch (err) {
        setError(errorText(err));
      }
    });
  };

  return (
    <Modal
      title="More tickets"
      testId="more-tickets"
      onClose={onClose}
      busy={busy}
      error={error ?? undefined}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="np-cancel">
            Cancel
          </button>
          <button type="submit" form={id} data-testid="more-tickets-submit" disabled={busy || !valid} className="st-btn st-primary">
            {busy ? 'Generating…' : `Generate ${counted(valid ? count : 0, 'ticket')}`}
          </button>
        </>
      }
    >
      <form id={id} onSubmit={add} noValidate className="space-y-4">
        {gifts === 0 ? (
          <p data-testid="more-tickets-none" className="st-note-box st-caution text-sm">
            {words.now} {words.newTicket}
          </p>
        ) : (
          <p data-testid="more-tickets-free">
            {free === null ? `This event is set up for ${counted(gifts, 'gift')}` : `${counted(gifts, 'gift')} ${gifts === 1 ? 'is' : 'are'} still free`}
            , and {counted(waiting, 'ticket')} {waiting === 1 ? 'is' : 'are'} waiting to be used.
          </p>
        )}
        <div className="u-field">
          <label htmlFor={`${id}-count`}>How many new tickets?</label>
          <div className="u-control">
            <input
              id={`${id}-count`}
              data-testid="more-tickets-count"
              type="number"
              inputMode="numeric"
              min={1}
              max={MOST}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              aria-invalid={valid ? undefined : true}
              aria-describedby={`${id}-hint`}
              className="dark:[color-scheme:dark]"
              data-autofocus
            />
          </div>
        </div>
        {/* One line, always there: the dialog does not grow while the host types. */}
        <div id={`${id}-hint`} role="status" className="min-h-10 text-sm">
          {!valid ? (
            <p className="text-red-700 dark:text-red-300">Enter a whole number from 1 to {MOST}.</p>
          ) : gifts > 0 && waiting + count > gifts ? (
            <p data-testid="more-tickets-over" className="text-amber-700 dark:text-amber-300">
              That makes {counted(waiting + count, 'ticket')} for {counted(gifts, 'gift')}. The first{' '}
              {gifts === 1 ? 'guest' : `${gifts.toLocaleString()} guests`} who claim{gifts === 1 ? 's' : ''} or save{gifts === 1 ? 's' : ''} a spot can get one.
            </p>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}
