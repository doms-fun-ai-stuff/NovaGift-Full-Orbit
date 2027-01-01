import { removeCalendarEntry } from '../../../server/src/shared/calendar';
import { PassActions } from './pass/PassActions';
import { EventTimes } from './pass/EventTimes';
import { canShowTicket, passPhase } from './pass/passPhase';
import { useServerClock } from './pass/useServerClock';
import { retryDeadline } from './pass/guestRefresh';
import ArrivalTicket from './ArrivalTicket';
import { formatEventWhen, formatInZone } from './ticketPresentation';
/**
 * /ticket: a guest's invitation and ticket, outside the app layout and with no
 * wallet. The emailed link's fragment (#<invite>) is moved into this tab's
 * sessionStorage and scrubbed from the address bar, then exchanged for a private
 * session only when the guest taps. The session is sent only in POST bodies.
 * The QR carries the opaque entry code and nothing else.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import QRCode from 'qrcode';
import { CalendarDays, MapPin, Printer, ShieldCheck } from 'lucide-react';
import {
  guestStore,
  openGuestInvite,
  recoverGuestTicket,
  rsvpGuestTicket,
  viewGuestTicket,
  type GuestTicket,
  type GuestResponse,
} from '@/api/tickets';
import { errorText } from '@/api/http';
import { ApiError } from '@/lib/api/errors';
import { Field, LoadingBlock, Notice, Spinner, TButton, TicketDialog, TicketHero, inputClass } from './ticketUi';
import './clover-ticket.css';

type Phase =
  | { kind: 'invite' }
  | { kind: 'opening' }
  | { kind: 'loading' }
  | { kind: 'ticket'; data: GuestTicket }
  | { kind: 'recover'; reason?: string }
  | { kind: 'retry'; message: string; from: 'open' | 'view' };

/** The server may keep a read open for up to 30 seconds, waiting for the door. */
const REQUEST_LIMIT_MS = 34_000;

/** A failure worth retrying as is (connection, server trouble, rate limit), as opposed to a dead link. */
function isTransient(error: unknown): boolean {
  if (error instanceof ApiError) return error.isNetworkError || (error.status ?? 0) >= 500 || error.status === 408 || error.status === 429;
  return true;
}

/**
 * Reads the emailed link once: the invite (fragment) and event id (?event) go to
 * this tab's storage and the fragment leaves the address bar and history entry.
 * Safe to call more than once.
 */
function absorbLink(): void {
  const { hash, pathname, search } = window.location;
  const eventId = new URLSearchParams(search).get('event');
  const invite = hash.replace(/^#/, '').trim();
  // Never substitute the previous guest when a new link is malformed or used.
  if (invite || (eventId && eventId !== guestStore.get('event'))) {
    guestStore.remove('session');
    guestStore.remove('invite');
    guestStore.remove('event');
  }
  if (eventId) guestStore.set('event', eventId);
  if (invite) {
    guestStore.set('invite', invite);
    window.history.replaceState(window.history.state, '', pathname + search);
  }
}

function initialPhase(): Phase {
  absorbLink();
  if (guestStore.get('invite')) return { kind: 'invite' };
  if (guestStore.get('session')) return { kind: 'loading' };
  return { kind: 'recover' };
}

// ---------------------------------------------------------------------------

function QrTicket({ data, onReady }: { data: GuestTicket; onReady: (ready: boolean) => void }) {
  const { event, guest } = data;
  const [src, setSrc] = useState<string | null>(null);
  const [qrError, setQrError] = useState(false);

  useEffect(() => {
    let live = true;
    onReady(false);
    setSrc(null);
    setQrError(false);
    if (!guest.code) return;
    QRCode.toDataURL(guest.code, {
      errorCorrectionLevel: 'M',
      margin: 4,
      width: 720,
      color: { dark: '#0b1020', light: '#ffffff' },
    })
      .then((url) => live && setSrc(url))
      .catch(() => live && setQrError(true));
    return () => {
      live = false;
    };
  }, [guest.code, onReady]);

  return (
    <article
      id="guest-ticket-card"
      tabIndex={-1}
      aria-labelledby="ticket-guest-name"
      data-testid="guest-ticket-card"
      className="break-inside-avoid overflow-hidden rounded-[32px] bg-white [overflow-wrap:anywhere] text-slate-950 shadow-[0_24px_60px_-28px_rgba(26,43,214,0.45)] ring-1 ring-slate-200 print:shadow-none print:ring-slate-400"
    >
      <div className="flex flex-col items-center px-6 pb-6 pt-7 text-center sm:px-10">
        <p className="text-[12px] font-semibold uppercase tracking-[0.18em] text-[#3b2a8f]">Admit one</p>
        <h2 id="ticket-guest-name" className="mt-2 w-full max-w-full text-balance text-[clamp(25px,8vw,38px)] leading-[1.08] tracking-tight text-slate-950 [overflow-wrap:anywhere] print:text-[26px]!" data-testid="guest-ticket-name">
          {guest.name}
        </h2>
        <div className="mt-5 w-full max-w-[280px] print:max-w-[224px]">
          {guest.code ? (
            src ? (
              <img
                src={src}
                onLoad={(e) => onReady(e.currentTarget.naturalWidth > 0)}
                onError={() => { onReady(false); setSrc(null); setQrError(true); }}
                alt={`Entry QR code for ${event.name}`}
                data-testid="guest-ticket-qr"
                className="aspect-square w-full rounded-2xl [image-rendering:pixelated]"
              />
            ) : qrError ? (
              <Notice tone="error">The QR code could not be drawn on this device. Reload the page to try again.</Notice>
            ) : (
              <div role="status" className="flex aspect-square w-full items-center justify-center rounded-2xl bg-slate-50 text-slate-500">
                <Spinner className="h-6 w-6" />
                <span className="sr-only">Drawing your QR code…</span>
              </div>
            )
          ) : null}
        </div>
        {guest.code && (
          <p className="mt-4 max-w-[30ch] text-[15px] leading-snug text-slate-600 print:hidden">
            Show this code at the door.
          </p>
        )}
      </div>
      <div className="relative border-t-2 border-dashed border-slate-200 px-6 py-5 sm:px-10">
        <span aria-hidden="true" className="absolute -left-3 -top-3 h-6 w-6 rounded-full bg-[#f5f2fb] ring-1 ring-slate-200 print:hidden" />
        <span aria-hidden="true" className="absolute -right-3 -top-3 h-6 w-6 rounded-full bg-[#f5f2fb] ring-1 ring-slate-200 print:hidden" />
        <dl className="space-y-3 text-[15px]">
          <div>
            <dt className="sr-only">Event</dt>
            <dd className="text-[18px] font-semibold leading-snug text-slate-950">{event.name}</dd>
          </div>
          <div className="flex gap-2.5">
            <dt className="sr-only">When</dt>
            <CalendarDays aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#1a2bd6]" />
            <dd className="text-slate-700">{formatEventWhen(event)}</dd>
          </div>
          <div className="flex gap-2.5">
            <dt className="sr-only">Where</dt>
            <MapPin aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#1a2bd6]" />
            <dd className="text-slate-700">{event.venue}</dd>
          </div>
          {event.identityCheck && (
            <div className="flex gap-2.5">
              <dt className="sr-only">At the door</dt>
              <ShieldCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#1a2bd6]" />
              <dd className="text-slate-700">Bring photo ID. Staff will confirm your name. No ID details are saved.</dd>
            </div>
          )}
        </dl>
      </div>
    </article>
  );
}

// ---------------------------------------------------------------------------

function Recover({ reason }: { reason?: string }) {
  const eventId = guestStore.get('event');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !eventId) return;
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError('Enter the email address your invitation was sent to.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await recoverGuestTicket(email.trim(), eventId);
      setSent(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="recover-heading" data-testid="guest-recover" className="rounded-[28px] bg-white p-6 ring-1 ring-slate-200/80 sm:p-8 dark:bg-[#0f1530] dark:ring-white/10">
      {reason && (
        <div className="mb-5">
          <Notice tone="warning" testId="guest-recover-reason">{reason}</Notice>
        </div>
      )}
      <h2 id="recover-heading" className="text-[30px] leading-tight tracking-tight text-slate-950 dark:text-white">
        Get a new ticket link
      </h2>
      {!eventId ? (
        <p className="mt-2 text-[15px] leading-relaxed text-slate-600 dark:text-slate-300" data-testid="guest-recover-manual">
          Open the link in your invitation email. If you no longer have it, ask the organizer to resend your invitation. It goes only to the address they invited.
        </p>
      ) : sent ? (
        <div className="mt-4">
          <Notice tone="success" title="Check your inbox" testId="guest-recover-sent">
            If that address is on the guest list for this event, a new link is on its way. It works once, in the browser you open it in. Check your spam folder too.
          </Notice>
          <TButton variant="quiet" className="mt-3" onClick={() => setSent(false)}>
            Use a different address
          </TButton>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="mt-4 space-y-4">
          <p className="text-[15px] leading-relaxed text-slate-600 dark:text-slate-300">
            Ticket links work once, in one browser. Enter the address your invitation was sent to and we’ll email a fresh link there.
          </p>
          <Field label="Email address" htmlFor="recover-email" error={error}>
            <input
              id="recover-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              className={inputClass}
              value={email}
              aria-invalid={!!error}
              aria-describedby={error ? 'recover-email-error' : undefined}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <TButton type="submit" busy={busy} className="w-full" data-testid="guest-recover-submit">
            Email me a new link
          </TButton>
        </form>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------

function PhotoIdReminder() {
  return (
    <div className="mt-4 flex items-start gap-3 rounded-2xl bg-[#f1efff] px-3.5 py-3 text-[#2a2863] dark:bg-[#22294f] dark:text-indigo-100" data-testid="guest-id-requirement" id="guest-id-requirement">
      <ShieldCheck aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#4037ad] dark:text-indigo-200" />
      <div className="text-[14px] leading-snug">
        <p className="font-semibold">Bring photo ID</p>
        <p className="mt-0.5">The name must match your ticket. No ID details are saved.</p>
      </div>
    </div>
  );
}

function TicketView({ data, now, onChange, onReply }: {
  data: GuestTicket;
  now: () => number;
  onChange: (next: GuestResponse | null, reason?: string) => void;
  /** Called when a reply is sent, and when it has failed. A reply that was saved ends with onChange. */
  onReply: (state: 'sent' | 'failed', error?: unknown) => void;
}) {
  const { event, guest } = data;
  const navigate = useNavigate();
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);
  // Refreshes from another browser can change this same guest's RSVP. Feedback
  // and the withdrawal dialog belong only to the view that produced them.
  const [message, setMessage] = useState<{
    ticket: GuestTicket;
    kind: 'success' | 'error' | 'full';
    text: string;
    /** The reply had no answer: it may have been saved. */
    unanswered?: boolean;
  } | null>(null);
  const [printReady, setPrintReady] = useState(false);
  const [declineFor, setDeclineFor] = useState<GuestTicket | null>(null);
  const statusRef = useRef<HTMLDivElement>(null);

  const at = now();
  const phase = passPhase(event, guest, at);
  const usable = canShowTicket(phase);
  const ended = event.status === 'CLOSED' || (event.status === 'OPEN' && at >= Date.parse(event.endsAt));
  const eventOpen = event.status === 'OPEN' && !ended;
  const repliesOpen = eventOpen && at < Date.parse(event.rsvpUntil);
  const feedback = message?.ticket === data ? message : null;
  const full = feedback?.kind === 'full' && repliesOpen;
  const deadline = formatInZone(event.rsvpUntil, event.timeZone);

  // Two activations can arrive before React paints the disabled button.
  const reserving = useRef(false);
  async function reply(accept: boolean) {
    if (reserving.current || !repliesOpen || now() >= Date.parse(event.rsvpUntil)) return;
    const session = guestStore.get('session');
    if (!session) {
      onChange(null, 'This page lost its private session. Request a new link below.');
      return;
    }
    reserving.current = true;
    setDeclineFor(null);
    if (accept) setPrintReady(false);
    setBusy(accept ? 'accept' : 'decline');
    setMessage(null);
    onReply('sent');
    // A reply that gets no answer is given up like a read, so that the reads go on and show what became of it.
    const request = new AbortController();
    const limit = window.setTimeout(() => request.abort(), REQUEST_LIMIT_MS);
    try {
      const next = await rsvpGuestTicket(session, accept, request.signal);
      if (guestStore.get('session') !== session) return;
      setMessage({
        ticket: next,
        kind: 'success',
        text: accept
          ? next.guest.status === 'CONFIRMED'
            ? 'You’re going. Your ticket is on this page.'
            : 'Your reply was saved.'
          : 'You declined. Your reply is saved.',
      });
      onChange(next);
      statusRef.current?.focus();
    } catch (err) {
      if (guestStore.get('session') !== session) return;
      const status = err instanceof ApiError ? err.status : undefined;
      if (status === 401 || status === 403) {
        guestStore.remove('session');
        onChange(null, 'This private link is no longer active. Request a new one below.');
        return;
      }
      const unanswered = isTransient(err) && status !== 429;
      const atCapacity = accept && err instanceof ApiError && err.code === 'event_full';
      setMessage({
        ticket: data,
        kind: atCapacity ? 'full' : 'error',
        text: atCapacity
          ? 'This event is full. All spots are taken. If a spot opens, tapping below reserves it for you.'
          : unanswered
            ? `${errorText(err)} If your reply was saved after all, this page shows it as soon as it is connected.`
            : errorText(err),
        unanswered,
      });
      statusRef.current?.focus();
      onReply('failed', err);
    } finally {
      window.clearTimeout(limit);
      reserving.current = false;
      setBusy(null);
    }
  }

  const going = guest.status === 'CONFIRMED';
  // An existing receipt stays still on reload. Only the transition from this
  // tab's live ticket to its first server acknowledgement earns the stamp.
  const [arrivedOnLoad] = useState(() => Boolean(guest.checkedInAt));
  const celebrating = phase === 'entered';
  useEffect(() => {
    if (celebrating && !arrivedOnLoad) window.scrollTo({ top: 0, behavior: 'instant' });
  }, [celebrating, arrivedOnLoad]);

  const classic = new URLSearchParams(window.location.search).has('classic');
  if (going && (usable || guest.checkedInAt) && event.passArtwork != null && !classic) {
    return <Navigate replace to="/passes" />;
  }
  const walletLink = <Link to="/passes" className="flex min-h-12 items-center justify-center rounded-full bg-[#2722ed] font-semibold text-white print:hidden">Open Clover Passes</Link>;

  const actions = (
    <PassActions
      key={[event.status, guest.status, guest.checkedInAt, ended].join('/')}
      event={event}
      guest={guest}
      phase={phase}
      now={now}
      showTicket={() => {
        const card = document.getElementById('guest-ticket-card');
        card?.focus({ preventScroll: true });
        card?.scrollIntoView?.({ block: 'start' });
      }}
      keepsake={guest.hasKeepsake ? () => navigate('/passes', { state: { openKeepsakeFor: event.id } }) : undefined}
    />
  );

  if (celebrating) {
    return (
      <div aria-live="polite" aria-atomic="true">
        <ArrivalTicket data={data} animate={!arrivedOnLoad} />
        <div className="my-4 text-sm"><EventTimes event={event} /></div>
        <div className="mb-4">{actions}</div>
        {walletLink}
      </div>
    );
  }

  return (
    <div className={usable ? 'space-y-4 print:[&>*:not(article)]:hidden! print:space-y-0!' : 'space-y-6'}>
      <TicketHero
        compact={going || guest.status === 'INVITED'}
        eyebrow={going ? 'Your ticket' : guest.status === 'INVITED' ? 'You’re invited' : 'Your invitation'}
        title={event.name}
      >
        <EventTimes event={event} />
        <span className="block">{event.venue}</span>
      </TicketHero>

      <div ref={statusRef} aria-live="polite" tabIndex={-1} className="space-y-4 focus:outline-none">
        {feedback?.kind === 'success' && eventOpen && !guest.checkedInAt && guest.status !== 'CANCELLED' && (
          <Notice tone="success" testId="guest-rsvp-result">{feedback.text}</Notice>
        )}
        {feedback && feedback.kind !== 'success' && (repliesOpen || feedback.unanswered) && (
          <Notice tone={full ? 'warning' : 'error'} testId="guest-rsvp-error">{feedback.text}</Notice>
        )}

        {event.status === 'CANCELLED' && (
          <Notice tone="warning" title="This event was cancelled" testId="guest-event-cancelled">
            The organizer cancelled {event.name}. Your ticket no longer works. {removeCalendarEntry}
          </Notice>
        )}
        {ended && guest.status !== 'CANCELLED' && (
          <Notice tone="info" title="This event has finished" testId="guest-event-closed">
            {guest.checkedInAt ? 'Thank you for coming.' : <span data-testid="pass-ended">This event has ended.{event.status === 'CLOSED' && ' No check-in was recorded.'}</span>}
          </Notice>
        )}
        {guest.status === 'CANCELLED' && event.status !== 'CANCELLED' && (
          <Notice tone="warning" title="Your place was cancelled" testId="guest-cancelled">
            The organizer cancelled your place at this event, so your ticket no longer works. Contact them if you think this is a mistake. {removeCalendarEntry}
          </Notice>
        )}
        {guest.checkedInAt && (
          <Notice tone="info" title="Attendance record" testId="guest-checked-in">
            Admitted at <time dateTime={guest.checkedInAt}>{formatInZone(guest.checkedInAt, event.timeZone, 'h:mm a zzz, EEE d MMM')}</time>{guest.gate ? ' · ' + guest.gate : ''}.
          </Notice>
        )}
      </div>

      {guest.status === 'INVITED' && eventOpen && (
        <section aria-labelledby="rsvp-heading" data-testid="guest-rsvp" className="rounded-[28px] bg-white p-6 ring-1 ring-slate-200/80 sm:p-8 dark:bg-[#0f1530] dark:ring-white/10">
          <h2 id="rsvp-heading" className="text-balance text-[clamp(21px,6.5vw,30px)] leading-tight [overflow-wrap:anywhere] tracking-tight text-slate-950 dark:text-white">
            {guest.name.trim().split(/\s+/u)[0]}, will you join us?
          </h2>
          {repliesOpen ? (
            <>
              <p className="mt-2 text-[15px] text-slate-600 dark:text-slate-300">
                Reply by{' '}
                <time dateTime={event.rsvpUntil}>
                  {formatInZone(event.rsvpUntil, event.timeZone, 'd MMM yyyy')},{' '}
                  <span className="whitespace-nowrap">{formatInZone(event.rsvpUntil, event.timeZone, 'h:mm a zzz')}</span>
                </time>.
              </p>
              {event.identityCheck && <PhotoIdReminder />}
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                <TButton className="min-h-14! text-[17px]!" busy={busy === 'accept'} disabled={!!busy} onClick={() => reply(true)} aria-describedby={event.identityCheck ? 'guest-id-requirement' : undefined} data-testid="guest-accept">
                  {full ? 'Try to reserve a spot' : 'Accept invitation'}
                </TButton>
                <TButton variant="secondary" className="min-h-14! text-[17px]!" busy={busy === 'decline'} disabled={!!busy} onClick={() => setDeclineFor(data)} data-testid="guest-decline">
                  Decline
                </TButton>
              </div>
            </>
          ) : (
            <p className="mt-2 text-[15px] text-slate-600 dark:text-slate-300" data-testid="guest-rsvp-closed">
              Replies closed on {deadline}. Contact the organizer if you still hope to come.
            </p>
          )}
        </section>
      )}

      {actions}
      {usable && <QrTicket key={guest.code} data={data} onReady={setPrintReady} />}
      {going && !usable && !guest.checkedInAt && eventOpen && (
        <Notice tone="info" title="Your ticket is unavailable" testId="guest-ticket-unavailable">
          You’re on the guest list. The QR code is shown only while the ticket can be used. If the event has ended or your ticket was reissued, ask the organizer.
        </Notice>
      )}

      {guest.status === 'DECLINED' && eventOpen && (
        <section aria-labelledby="declined-heading" data-testid="guest-declined" className="rounded-[28px] bg-white p-6 ring-1 ring-slate-200/80 sm:p-8 dark:bg-[#0f1530] dark:ring-white/10">
          <h2 id="declined-heading" className="text-[28px] leading-tight tracking-tight text-slate-950 dark:text-white">
            You declined
          </h2>
          {repliesOpen ? (
            <>
              <p className="mt-2 text-[15px] text-slate-600 dark:text-slate-300">Changed your mind? You can still accept until {deadline}, if places remain.</p>
              {event.identityCheck && <PhotoIdReminder />}
              <TButton className="mt-5 w-full sm:w-auto" busy={busy === 'accept'} onClick={() => reply(true)} aria-describedby={event.identityCheck ? 'guest-id-requirement' : undefined} data-testid="guest-accept">
                {full ? 'Try to reserve a spot' : 'Accept after all'}
              </TButton>
            </>
          ) : (
            <p className="mt-2 text-[15px] text-slate-600 dark:text-slate-300">Replies closed on {deadline}.</p>
          )}
        </section>
      )}

      {going && (usable || guest.checkedInAt) && walletLink}
      {(going || guest.status === 'CANCELLED' || event.status !== 'OPEN') && (
        <div className="flex flex-col gap-3 sm:flex-row print:hidden">
          {usable && (
            <TButton disabled={!printReady || !!busy} onClick={() => { if (canShowTicket(passPhase(event, guest, now()))) window.print(); }} data-testid="guest-print">
              <Printer aria-hidden="true" className="h-4 w-4" />
              Print ticket
            </TButton>
          )}
          {going && repliesOpen && !guest.checkedInAt && (
            <TButton variant="secondary" busy={busy === 'decline'} disabled={!!busy} onClick={() => setDeclineFor(data)} data-testid="guest-decline">
              I can no longer come
            </TButton>
          )}
        </div>
      )}

      <p className="px-1 text-[13px] leading-relaxed text-slate-500 print:hidden dark:text-slate-400">
        Keep this ticket private. To recover it, use the email address on your invitation.
      </p>

      <TicketDialog
        open={declineFor === data && repliesOpen && !guest.checkedInAt}
        title={going ? 'Give up your place?' : 'Decline this invitation?'}
        onClose={() => setDeclineFor(null)}
        testId="guest-decline-dialog"
        footer={
          <>
            <TButton variant="secondary" onClick={() => setDeclineFor(null)}>
              {going ? 'Keep my ticket' : 'Go back'}
            </TButton>
            <TButton variant="danger" onClick={() => reply(false)} data-testid="guest-decline-confirm">
              {going ? 'Give up my place' : 'Decline invitation'}
            </TButton>
          </>
        }
      >
        {going
          ? `Your ticket will stop working and your place will go to someone else. You can accept again until ${deadline} if places remain.`
          : `The organizer will see that you can’t come. You can change your mind until ${deadline}.`}
      </TicketDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------

export default function GuestTicketPage() {
  // A second link may change only the fragment without reloading the document.
  const location = useLocation();
  return <PrivateTicket key={location.key + location.hash + location.search} />;
}

const GUEST_REFRESH_MS = 30_000;

function PrivateTicket() {
  const [phase, setPhase] = useState<Phase>(initialPhase);
  const [pendingVerification, setPendingVerification] = useState(!navigator.onLine);
  const reads = useRef<{ stop: () => void; again: () => void; wake: () => void } | null>(null);
  const boundary = useCallback(() => reads.current?.wake(), []);
  const { now, sample } = useServerClock(phase.kind === 'ticket' ? phase.data.event : undefined, boundary);
  const retry = useRef(0);

  useEffect(() => {
    document.title = 'Your ticket · NovaGift';
  }, []);

  const view = useCallback(async () => {
    if (performance.now() < retry.current) return;
    const session = guestStore.get('session');
    if (!session) {
      setPhase({ kind: 'recover' });
      return;
    }
    setPhase({ kind: 'loading' });
    try {
      const data = await viewGuestTicket(session);
      if (guestStore.get('session') !== session) return;
      sample(data.serverTime);
      setPhase({ kind: 'ticket', data });
    } catch (err) {
      if (guestStore.get('session') !== session) return;
      if (isTransient(err)) {
        retry.current = retryDeadline(err);
        setPhase({ kind: 'retry', message: errorText(err), from: 'view' });
      } else {
        guestStore.remove('session');
        setPhase({ kind: 'recover', reason: 'This private link is no longer active. It may have been replaced by a newer one.' });
      }
    }
  }, [sample]);

  // A stored session (a reload after opening the link) loads straight away; an invite waits for a tap.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (phase.kind === 'loading') void view();
  }, [phase.kind, view]);

  // A wake cancels the one admission wait and reads immediately. A reply
  // stops both, so a read started before it cannot overwrite its result.
  useEffect(() => {
    if (phase.kind !== 'ticket' || phase.data.event.status !== 'OPEN') return;
    const session = guestStore.get('session');
    if (!session) return;
    let stopped = false;
    const admitted = !!phase.data.guest.checkedInAt;
    const hasPass = !!phase.data.guest.code && !admitted;
    const cadence = admitted ? 60_000 : GUEST_REFRESH_MS;
    let pending: AbortController | undefined;
    let timer: number | undefined;
    let deadline: number | undefined;
    const cancel = () => {
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
      pending?.abort();
      pending = undefined;
    };
    const schedule = (delay: number, wait: boolean) => {
      timer = window.setTimeout(() => void refresh(wait), Math.max(delay, retry.current - performance.now(), 0));
    };
    const refresh = async (wait: boolean) => {
      if (stopped || pending || document.hidden || !navigator.onLine) return;
      const began = performance.now();
      if (began < retry.current) {
        schedule(0, false);
        return;
      }
      const request = new AbortController();
      pending = request;
      deadline = window.setTimeout(() => request.abort(), REQUEST_LIMIT_MS);
      let resumeWait = false;
      try {
        const next = await viewGuestTicket(session, request.signal, wait);
        if (pending !== request || request.signal.aborted || guestStore.get('session') !== session) return;
        setPendingVerification(false);
        sample(next.serverTime);
        // A refreshed sample alone must not replace the object an RSVP dialog belongs to.
        if (JSON.stringify(next.event) !== JSON.stringify(phase.data.event) ||
            JSON.stringify(next.guest) !== JSON.stringify(phase.data.guest)) {
          setPhase(current => current === phase ? { kind: 'ticket', data: next } : current);
        } else {
          resumeWait = !wait && hasPass && Date.parse(next.serverTime) >= Date.parse(next.event.startsAt);
        }
      } catch (err) {
        if (pending !== request || guestStore.get('session') !== session) return;
        if (isTransient(err)) {
          retry.current = retryDeadline(err);
          setPendingVerification(true);
          return;
        }
        guestStore.remove('session');
        setPhase(current => current === phase
          ? { kind: 'recover', reason: 'This ticket was replaced or expired. Open your latest invitation.' }
          : current);
      } finally {
        if (pending === request) {
          window.clearTimeout(deadline);
          pending = undefined;
          schedule(resumeWait ? 0 : cadence - (performance.now() - began), hasPass);
        }
      }
    };
    const wake = () => {
      if (!navigator.onLine) setPendingVerification(true);
      cancel();
      void refresh(false);
    };
    const restore = (e: PageTransitionEvent) => { if (e.persisted) wake(); };
    reads.current = {
      wake,
      stop: () => { stopped = true; cancel(); },
      again: () => { stopped = false; wake(); },
    };
    if (hasPass) void refresh(true);
    else schedule(cadence, false);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    window.addEventListener('offline', wake);
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', wake);
    return () => {
      reads.current = null;
      cancel();
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', wake);
      window.removeEventListener('pageshow', restore);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [phase, sample]);

  async function openInvite() {
    if (performance.now() < retry.current) return;
    const invite = guestStore.get('invite');
    if (!invite) {
      void view();
      return;
    }
    setPhase({ kind: 'opening' });
    try {
      const { session, serverTime, event, guest } = await openGuestInvite(invite);
      if (guestStore.get('invite') !== invite) return;
      sample(serverTime);
      guestStore.set('session', session);
      guestStore.set('event', event.id);
      guestStore.remove('invite');
      setPhase({ kind: 'ticket', data: { event, guest } });
    } catch (err) {
      if (guestStore.get('invite') !== invite) return;
      if (isTransient(err)) {
        retry.current = retryDeadline(err);
        setPhase({ kind: 'retry', message: errorText(err), from: 'open' });
        return;
      }
      guestStore.remove('invite');
      guestStore.remove('session');
      setPhase({
        kind: 'recover',
        reason: 'This link has already been used or has been replaced. Each link works once; request a fresh one below.',
      });
    }
  }

  let body: ReactNode;
  switch (phase.kind) {
    case 'invite':
    case 'opening':
      body = (
        <div className="space-y-6">
          <TicketHero eyebrow="NovaGift ticket" title="You have an invitation">
            Tap below to open it. Open your link once and keep this tab for the door.
          </TicketHero>
          <section className="rounded-[28px] bg-white p-6 ring-1 ring-slate-200/80 sm:p-8 dark:bg-[#0f1530] dark:ring-white/10" aria-label="Open your invitation">
            <TButton
              className="min-h-14! w-full text-[17px]!"
              onClick={openInvite}
              busy={phase.kind === 'opening'}
              data-testid="guest-open-invite"
            >
              {phase.kind === 'opening' ? 'Opening…' : 'Open my invitation'}
            </TButton>
            <p className="mt-4 text-center text-[13px] leading-relaxed text-slate-500 dark:text-slate-400">
              No account or wallet needed. Keep this page to yourself.
            </p>
          </section>
        </div>
      );
      break;
    case 'loading':
      body = <LoadingBlock label="Loading your ticket…" />;
      break;
    case 'retry':
      body = (
        <div className="space-y-6">
          <TicketHero eyebrow="NovaGift ticket" title="Almost there" />
          <Notice
            tone="error"
            title="We couldn’t reach NovaGift"
            testId="guest-retry"
            action={<TButton onClick={phase.from === 'open' ? openInvite : () => void view()}>Try again</TButton>}
          >
            {phase.message} Try again. If the link has already been used, request a fresh link.
          </Notice>
        </div>
      );
      break;
    case 'recover':
      body = (
        <div className="space-y-6">
          <TicketHero eyebrow="NovaGift ticket" title="Find your ticket" />
          <Recover reason={phase.reason} />
          <Link to="/passes" className="block text-center font-semibold">Open saved passes</Link>
        </div>
      );
      break;
    case 'ticket':
      body = (
        <TicketView
          data={phase.data}
          now={now}
          onChange={(next, reason) => {
            if (next) sample(next.serverTime);
            setPhase(current => current !== phase ? current : next ? { kind: 'ticket', data: next } : { kind: 'recover', reason });
          }}
          onReply={(state, error) => {
            if (state === 'sent') reads.current?.stop();
            else {
              retry.current = retryDeadline(error);
              reads.current?.again();
            }
          }}
        />
      );
      break;
  }

  return (
    <div className="ng-guest min-h-screen bg-[#f5f2fb] text-slate-950 [overflow-wrap:anywhere] print:min-h-0 print:bg-white! dark:bg-[#0b1020] dark:text-white" data-testid="guest-ticket-page">
      <main className="mx-auto w-full max-w-lg px-4 pb-[max(3rem,env(safe-area-inset-bottom))] pt-[max(1.25rem,env(safe-area-inset-top))] sm:px-6 sm:pt-10 print:max-w-[600px]! print:p-0!">
        <div className="mb-3 flex items-center justify-between px-1 print:hidden">
          <img src="/NovaGift-Signature.svg" width="80" height="44" alt="NovaGift" />
          <span className="text-xs font-medium tracking-wide text-slate-500 dark:text-slate-400">{phase.kind === 'ticket' && phase.data.guest.checkedInAt ? 'Your visit' : 'Private invitation'}</span>
        </div>
        {phase.kind === 'ticket' && pendingVerification && (
          <div role="status" className="mb-3 print:hidden">Verification pending. Reconnect to confirm entry.</div>
        )}
        {body}
      </main>
    </div>
  );
}
