import { eventPhase, formatEventWhen, formatInZone } from './ticketPresentation';
/**
 * /studio/events/:id: one Ticket only event. Its numbers, adding guests, the
 * guest list with each email's delivery, and cancelling the whole event.
 */
import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ArrowLeft, Printer, Radio, RefreshCw } from 'lucide-react';
import { cancelTicketEvent, type TicketEvent } from '@/api/tickets';
import { errorText } from '@/api/http';
import { GuestRoster } from './GuestRoster';
import { useGuestList } from './useGuestList';
import { InviteGuestsPanel } from './InviteGuestsPanel';
import { HostLoadError, StudioTicketGate } from './StudioTicketGate';
import { inShell } from './pass/usePreviewFrame';
import { TicketBreadcrumbs } from './TicketEventsPage';
import { EventPhasePill, Field, LoadingBlock, Notice, Surface, TButton, TicketDialog, TicketHero, inputClass } from './ticketUi';
import './astra-host.css';

/** A secondary button on the always-light hero art keeps dark type in both themes. */
const ON_ART = 'bg-white/90! text-slate-900! ring-slate-300! hover:bg-white!';

function Stat({ label, value, detail, testId }: { label: string; value: string; detail?: string; testId: string }) {
  return (
    <div className="px-1 py-4 sm:px-5" data-testid={testId}>
      <dt className="text-[13px] font-medium text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="mt-1">
        <span className="font-antonio text-[34px] leading-none tracking-tight text-slate-950 tabular-nums dark:text-white">{value}</span>
        {detail && <span className="ml-1.5 text-[14px] text-slate-500 dark:text-slate-400">{detail}</span>}
      </dd>
    </div>
  );
}

function EventFacts({ event }: { event: TicketEvent }) {
  const left = Math.max(0, event.capacity - event.registered);
  return (
    <Surface aria-label="Event at a glance" className="py-2! sm:py-2!">
      <dl className="grid grid-cols-2 divide-slate-100 sm:grid-cols-4 sm:divide-x dark:divide-white/5">
        <Stat label="Registered" value={String(event.registered)} detail={`of ${event.capacity}`} testId="event-registered" />
        <Stat label="Registration places left" value={String(left)} testId="event-places-left" />
        <Stat label="Invitations issued" value={String(event.invited)} testId="event-invited" />
        <Stat label="Checked in" value={String(event.checkedIn)} testId="event-checked-in" />
      </dl>
      <dl className="grid gap-x-6 gap-y-3 border-t border-slate-100 px-1 py-4 text-[14px] sm:grid-cols-3 sm:px-5 dark:border-white/5">
        <div>
          <dt className="text-slate-500 dark:text-slate-400">Replies close</dt>
          <dd className="mt-0.5 font-medium text-slate-900 dark:text-white" data-testid="event-rsvp-until">
            {formatInZone(event.rsvpUntil, event.timeZone)}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500 dark:text-slate-400">Venue time zone</dt>
          <dd className="mt-0.5 font-medium text-slate-900 dark:text-white">{event.timeZone.replace(/_/g, ' ')}</dd>
        </div>
        <div>
          <dt className="text-slate-500 dark:text-slate-400">Name check at the door</dt>
          <dd className="mt-0.5 font-medium text-slate-900 dark:text-white" data-testid="event-identity-check">
            {event.identityCheck ? 'On · Photo ID required' : 'Off'}
          </dd>
        </div>
      </dl>
    </Surface>
  );
}

function CancelEvent({ event, stale, onDone }: { event: TicketEvent; stale: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (!reason.trim()) {
      setError('Say why, in a sentence. Guests see this in the cancellation email.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await cancelTicketEvent(event.id, reason.trim());
      setOpen(false);
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Surface aria-labelledby="cancel-event-heading" className="print:hidden">
      <h2 id="cancel-event-heading" className="text-[22px] leading-tight tracking-tight text-slate-950 dark:text-white">
        Cancel the event
      </h2>
      <p className="mt-1.5 max-w-prose text-[14px] leading-relaxed text-slate-600 dark:text-slate-400">
        All tickets stop working. Invited and confirmed guests receive a cancellation email. The guest list and its history are kept. This is final.
      </p>
      <TButton variant="danger" className="mt-4" disabled={stale} onClick={() => setOpen(true)} data-testid="event-cancel-open">
        Cancel event…
      </TButton>
      <TicketDialog
        open={open}
        title="Cancel this event?"
        onClose={() => !busy && setOpen(false)}
        testId="event-cancel-dialog"
        footer={
          <>
            <TButton variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
              Keep the event
            </TButton>
            <TButton variant="danger" onClick={confirm} busy={busy} disabled={stale} data-testid="event-cancel-confirm">
              Cancel event and notify guests
            </TButton>
          </>
        }
      >
        <p>
          <strong className="font-semibold text-slate-900 dark:text-white">{event.name}</strong> will be cancelled for everyone. This cannot be undone.
        </p>
        {stale && <Notice tone="warning">Wait for a fresh guest list before cancelling.</Notice>}
        <div className="mt-4">
          <Field label="Reason for guests" htmlFor="event-cancel-reason" error={error}>
            <textarea
              id="event-cancel-reason"
              rows={3}
              maxLength={500}
              className={inputClass}
              value={reason}
              aria-invalid={!!error}
              aria-describedby={error ? 'event-cancel-reason-error' : undefined}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
        </div>
      </TicketDialog>
    </Surface>
  );
}

function EventBody({ id }: { id: string }) {
  const location = useLocation();
  const justCreated = (location.state as { created?: boolean } | null)?.created === true;
  const [cancelledNow, setCancelledNow] = useState(false);

  const { data, isPending, error, failed, stale, settling, unavailable, refresh, changed, canRead, online } = useGuestList(id, cancelledNow);

  // Event Mode's Guest List links to #guests: go straight to the roster once it is on screen.
  const loaded = !!data;
  useEffect(() => {
    if (loaded && location.hash === '#guests') document.getElementById('guests')?.scrollIntoView({ block: 'start' });
  }, [loaded, location.hash]);

  if (!data && !online) return <Notice tone="warning">You’re offline. The guest list will load when you reconnect.</Notice>;
  if (isPending) return <LoadingBlock label="Loading the event…" />;
  // A read that failed on the way or in the server says nothing about the event: what is on the page stays, with
  // what the host has typed there. An ended session and an event that is not there any more do.
  if (!data || unavailable) {
    return <HostLoadError error={error} what="this event" onRetry={refresh} testId="ticket-event-error" />;
  }

  const { guests } = data;
  // A cancellation that the server confirmed holds here at once, also when the event cannot be read again.
  const event: TicketEvent = cancelledNow ? { ...data.event, status: 'CANCELLED' } : data.event;
  const open = event.status === 'OPEN';
  const phase = eventPhase(event, Date.parse(data.serverTime));
  // The list keeps only what became of the last email that was tried. A failed one is the last that this guest should
  // have got: the cancellation, or the invitation while the cancellations still go out. Nothing sends it again.
  const untold = data.event.status === 'CANCELLED'
    ? guests.filter((g) => g.delivery === 'FAILED' && (g.status === 'INVITED' || g.status === 'CONFIRMED')).length
    : 0;

  return (
    <div className="space-y-6">
      <TicketHero
        compact
        eyebrow={event.venue}
        title={event.name}
        actions={
          <>
            <Link
              to={`/studio/events/${encodeURIComponent(event.id)}/live`}
              target={inShell ? '_blank' : undefined}
              rel="noopener noreferrer"
              data-testid="ticket-event-live"
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-[#1a2bd6] px-5 text-[15px] font-semibold text-white shadow-[0_6px_18px_-8px_rgba(26,43,214,0.7)] transition-colors hover:bg-[#1422b4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a2bd6] focus-visible:ring-offset-2"
            >
              <Radio aria-hidden="true" className="h-4 w-4" />
              Open Event Mode
            </Link>
            <TButton variant="secondary" onClick={refresh} disabled={!canRead} data-testid="ticket-event-refresh" className={ON_ART}>
              <RefreshCw aria-hidden="true" className="h-4 w-4" />
              Refresh
            </TButton>
            <TButton variant="secondary" onClick={() => window.print()} data-testid="ticket-event-print" className={ON_ART}>
              <Printer aria-hidden="true" className="h-4 w-4" />
              Print list
            </TButton>
          </>
        }
      >
        <span className="flex flex-wrap items-center gap-2">
          <EventPhasePill phase={phase} onArt />
          <span data-testid="event-when">{formatEventWhen(event)}</span>
        </span>
      </TicketHero>

      {justCreated && guests.length === 0 && open && (
        <Notice tone="success" title="Event created" testId="ticket-event-created">
          Add your first guests below. Nothing is emailed until you send.
        </Notice>
      )}
      {cancelledNow && (
        <Notice tone="success" testId="ticket-event-cancelled-now">
          The event was cancelled and guests are being told by email.
        </Notice>
      )}
      {event.status === 'CANCELLED' && !cancelledNow && (
        <Notice tone="warning" title="This event was cancelled" testId="ticket-event-cancelled">
          Tickets no longer work. The guest list below is kept for your records.
        </Notice>
      )}
      {untold > 0 && (
        <Notice tone="error" testId="ticket-event-untold">
          NovaGift could not confirm that the last email to {untold === 1 ? 'one guest' : `${untold} guests`} went out. Look for “Email failed” in the list below, and tell them another way that the event was cancelled.
        </Notice>
      )}
      {event.status === 'CLOSED' && (
        <Notice tone="info" title="This event is closed">
          The guest list below is kept for your records.
        </Notice>
      )}

      <EventFacts event={event} />

      {open && phase !== 'ended' && (
        <Surface aria-labelledby="add-guests-heading" className="print:hidden">
          <h2 id="add-guests-heading" className="text-[26px] leading-tight tracking-tight text-slate-950 dark:text-white">
            Add guests
          </h2>
          <p className="mb-5 mt-1 text-[14px] text-slate-600 dark:text-slate-400">
            Each guest gets a private link by email. Their QR ticket appears once they accept, or straight away if already confirmed.
          </p>
          <InviteGuestsPanel eventId={event.id} open={open} onChanged={changed} roster={guests} identityCheck={event.identityCheck} />
        </Surface>
      )}

      <Surface aria-labelledby="guests-heading" id="guests" className="scroll-mt-4">
        <div className="mb-4 flex items-baseline justify-between gap-3">
          <h2 id="guests-heading" className="text-[26px] leading-tight tracking-tight text-slate-950 dark:text-white">
            Guests <span className="font-inter text-[15px] font-medium text-slate-500 dark:text-slate-400">· {guests.length}</span>
            <time dateTime={data.serverTime} className="ml-3 inline-block font-inter text-[14px] font-medium text-slate-600 tabular-nums dark:text-slate-300">
              As of {formatInZone(data.serverTime, event.timeZone, 'h:mm:ss a')}
              <span className="hidden print:inline" data-testid="roster-print-date">{formatInZone(data.serverTime, event.timeZone, "' on' EEE d MMM yyyy, zzz")}</span>
            </time>
          </h2>
          {location.hash === '#guests' && (
            <Link
              to={`/studio/events/${encodeURIComponent(event.id)}/live`}
              target={inShell ? '_blank' : undefined}
              rel="noopener noreferrer"
              data-testid="guests-back-live"
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-2 text-[14px] font-semibold text-[#1a2bd6] hover:underline print:hidden dark:text-[#b8c0ff]"
            >
              <Radio aria-hidden="true" className="h-4 w-4" />
              Event Mode
            </Link>
          )}
        </div>
        {stale && (
          <Notice tone="warning" testId="ticket-event-stale" action={
            <TButton variant="secondary" className="print:hidden" onClick={refresh} disabled={!canRead}>Try again</TButton>
          }>
            This list may be out of date. {!online ? 'You’re offline.' : failed && `The newest guest list could not be loaded. ${errorText(failed)}`}
            {open && guests.length > 0 && <span className="print:hidden"> Cancel and Reissue come back with the next fresh list.</span>}
          </Notice>
        )}
        <GuestRoster guests={guests} eventId={event.id} timeZone={event.timeZone} open={open} stale={stale} settling={settling} onChanged={changed} />
        {open && guests.length > 0 && (
          <p className="mt-4 border-t border-slate-100 pt-4 text-[13px] leading-relaxed text-slate-500 print:hidden dark:border-white/5 dark:text-slate-400">
            A guest who lost their email can ask for a new link on their ticket page. It goes only to the address you invited. Resend does the same from here.
          </p>
        )}
      </Surface>

      {open && (
        <CancelEvent
          event={event}
          stale={stale}
          onDone={() => {
            setCancelledNow(true);
            changed();
          }}
        />
      )}
    </div>
  );
}

export default function TicketEventPage() {
  const { id = '' } = useParams<{ id: string }>();
  return (
    <div className="astra-event mx-auto w-full max-w-3xl px-4 pb-16 pt-5 sm:px-6 sm:pt-8" data-testid="ticket-event-page">
      <div className="flex items-center justify-between gap-3">
        <TicketBreadcrumbs trail={[{ label: 'Studio', to: '/studio/projects' }, { label: 'Ticket events', to: '/studio/events' }, { label: 'Event' }]} />
      </div>
      <Link
        to="/studio/events"
        className="mb-4 inline-flex min-h-11 items-center gap-2 rounded-full pr-3 text-[14px] font-semibold text-[#1a2bd6] hover:underline sm:hidden dark:text-[#b8c0ff] print:hidden"
      >
        <ArrowLeft aria-hidden="true" className="h-4 w-4" />
        All ticket events
      </Link>
      <StudioTicketGate>
        {/* One body for each event: nothing typed or checked for one is there on another. */}
        <EventBody key={id} id={id} />
      </StudioTicketGate>
    </div>
  );
}
