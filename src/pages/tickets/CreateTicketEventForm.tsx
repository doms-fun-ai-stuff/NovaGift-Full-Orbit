import { formatInZone, isSessionEnded } from './ticketPresentation';
/**
 * New Ticket only event. Every time is typed as the venue's wall clock and sent
 * as UTC; the request id stays the same for this form, so a repeated tap or a
 * retry after a lost reply creates one event.
 */
import { lazy, Suspense, useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { createTicketEvent, newRequestId, type TicketEvent } from '@/api/tickets';
import { errorCode, errorText } from '@/api/http';
import { deviceTimeZone, toInstant, toLocalDateTime, type LocalDateTime } from '@/lib/eventTime';
import { Field, Notice, TButton, ToggleRow, inputClass } from './ticketUi';

import { artworks } from './pass/passModel';
import './create-ticket-event.css';

const PassPreview = lazy(() => import('./pass/StudioPreview'));
const HOUR = 60 * 60 * 1000;
const MAX_CAPACITY = 5_000;

function timeZones(current: string): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  let zones: string[] = [];
  try {
    zones = intl.supportedValuesOf?.('timeZone') ?? [];
  } catch {
    zones = [];
  }
  const all = new Set([current, 'UTC', ...zones]);
  return Array.from(all).sort((a, b) => a.localeCompare(b));
}

/** Tomorrow at the next whole hour, for three hours; replies close when it starts. */
function defaults(timeZone: string): { start: LocalDateTime; end: LocalDateTime; rsvp: LocalDateTime } {
  const now = Date.now();
  const start = new Date(Math.ceil(now / HOUR) * HOUR + 24 * HOUR);
  const end = new Date(start.getTime() + 3 * HOUR);
  return { start: toLocalDateTime(start, timeZone), end: toLocalDateTime(end, timeZone), rsvp: toLocalDateTime(start, timeZone) };
}

type Errors = Partial<Record<'name' | 'venue' | 'start' | 'end' | 'rsvp' | 'capacity', string>>;

export function CreateTicketEventForm({ onCreated, onCancel }: { onCreated: (event: TicketEvent) => void; onCancel: () => void }) {
  const queryClient = useQueryClient();
  const [requestId] = useState(newRequestId);
  // Like the existing guided demo, this fills the form only. No send or
  // creation happens before the host reviews and submits the details.
  const rehearsal = import.meta.env.DEV && import.meta.env.VITE_DEV_WALLET === 'true' &&
    window.location.hostname === '127.0.0.1' && new URLSearchParams(window.location.search).get('demo') === 'toronto';
  const initialZone = useMemo(() => rehearsal ? 'America/Toronto' : deviceTimeZone(), [rehearsal]);
  const initial = useMemo(() => {
    if (!rehearsal) return defaults(initialZone);
    const now = Date.now();
    return {
      start: toLocalDateTime(new Date(now - 10 * 60_000), initialZone),
      end: toLocalDateTime(new Date(now + 4 * HOUR), initialZone),
      rsvp: toLocalDateTime(new Date(now + 3 * HOUR), initialZone),
    };
  }, [initialZone, rehearsal]);
  const zones = useMemo(() => timeZones(initialZone), [initialZone]);

  const [name, setName] = useState(rehearsal ? 'After Hours Toronto' : '');
  const [venue, setVenue] = useState(rehearsal ? 'Harbourfront Centre · East entrance' : '');
  const [timeZone, setTimeZone] = useState(initialZone);
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [rsvp, setRsvp] = useState(initial.rsvp);
  const [capacity, setCapacity] = useState(rehearsal ? '200' : '100');
  const [passArtwork, setArtwork] = useState(0);
  const [entrance, setEntrance] = useState('');
  const [accessLabel, setAccess] = useState('');
  const [passPerk, setPerk] = useState('');
  const [preview, showPreview] = useState(false);
  const [identityCheck, setIdentityCheck] = useState(rehearsal);
  const [errors, setErrors] = useState<Errors>({});
  const [submitError, setSubmitError] = useState<{ title: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const startAt = toInstant(start, timeZone);
  const endAt = toInstant(end, timeZone);
  const rsvpAt = toInstant(rsvp, timeZone);

  function validate(): Errors {
    const next: Errors = {};
    if (!name.trim()) next.name = 'Give the event a name guests will recognise.';
    else if (name.trim().length > 120) next.name = 'Keep the name to 120 characters or fewer.';
    if (!venue.trim()) next.venue = 'Say where it happens, such as the hall or address.';
    else if (venue.trim().length > 200) next.venue = 'Keep the venue to 200 characters or fewer.';
    const skipped = ` Times skipped by a clock change in ${timeZone} cannot be used.`;
    if (!startAt) next.start = 'Enter a valid start date and time.' + skipped;
    if (!endAt) next.end = 'Enter a valid end date and time.' + skipped;
    else if (startAt && endAt <= startAt) next.end = 'The event must end after it starts.';
    if (!rsvpAt) next.rsvp = 'Enter a valid date and time for replies to close.' + skipped;
    else if (endAt && rsvpAt > endAt) next.rsvp = 'Replies must close no later than the end of the event.';
    const cap = Number(capacity);
    if (!/^\d+$/.test(capacity.trim()) || !Number.isInteger(cap) || cap < 1) next.capacity = 'Enter a whole number of places, at least 1.';
    else if (cap > MAX_CAPACITY) next.capacity = `Enter at most ${MAX_CAPACITY.toLocaleString()} places.`;
    return next;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const found = validate();
    setErrors(found);
    setSubmitError(null);
    if (Object.keys(found).length) {
      const firstField = (['name', 'venue', 'start', 'end', 'rsvp', 'capacity'] as const).find((k) => found[k]);
      if (firstField) document.getElementById(`te-${firstField}${['start', 'end', 'rsvp'].includes(firstField) ? '-date' : ''}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const { event } = await createTicketEvent({
        name: name.trim(),
        venue: venue.trim(),
        timeZone,
        startsAt: startAt!.toISOString(),
        endsAt: endAt!.toISOString(),
        rsvpUntil: rsvpAt!.toISOString(),
        capacity: Number(capacity),
        identityCheck,
        passArtwork,
        entrance: entrance.trim() || undefined,
        accessLabel: accessLabel.trim() || undefined,
        passPerk: passPerk.trim() || undefined,
        requestId,
      });
      await queryClient.invalidateQueries({ queryKey: ['tickets', 'events'] });
      onCreated(event);
    } catch (err) {
      const status = (err as { status?: number })?.status ?? 0;
      if (errorCode(err) === 'request_reused') {
        setSubmitError({ title: 'The event was created by an earlier press', text: 'It has the details of that moment. Press Cancel to find it in your list.' });
      } else if (!isSessionEnded(err) && (status === 0 || status === 408 || status >= 500)) {
        // No clear answer: the event may be there. The same request id and details bring back that one event.
        setSubmitError({
          title: 'We could not confirm that the event was created',
          text: `${errorText(err)} Press Create event again with the same details: the event is never made twice.`,
        });
      } else {
        setSubmitError({ title: 'The event was not created', text: errorText(err) });
      }
      void queryClient.invalidateQueries({ queryKey: ['tickets', 'events'] });
    } finally {
      setBusy(false);
    }
  }

  const describe = (id: string, error?: string) => (error ? `${id}-error` : `${id}-hint`);

  const dateTimeRow = (
    key: 'start' | 'end' | 'rsvp',
    label: string,
    value: LocalDateTime,
    set: (v: LocalDateTime) => void,
    instant: Date | null,
    hint: string,
  ) => (
    <fieldset className="w-full min-w-0 space-y-1.5" aria-describedby={describe(`te-${key}`, errors[key])}>
      <legend className="block text-[14px] font-semibold text-slate-800 dark:text-slate-200">{label}</legend>
      <div className="grid min-w-0 grid-cols-1 gap-2 min-[440px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <label className="sr-only" htmlFor={`te-${key}-date`}>
          {label} date
        </label>
        <input
          id={`te-${key}-date`}
          type="date"
          required
          className={inputClass}
          value={value.date}
          aria-invalid={!!errors[key]}
          onChange={(e) => set({ ...value, date: e.target.value })}
        />
        <label className="sr-only" htmlFor={`te-${key}-time`}>
          {label} time
        </label>
        <input
          id={`te-${key}-time`}
          type="time"
          required
          className={inputClass}
          value={value.time}
          aria-invalid={!!errors[key]}
          onChange={(e) => set({ ...value, time: e.target.value })}
        />
      </div>
      {errors[key] ? (
        <p id={`te-${key}-error`} className="text-[13px] font-medium text-red-700 dark:text-red-300">
          {errors[key]}
        </p>
      ) : (
        <p id={`te-${key}-hint`} className="text-[13px] text-slate-500 dark:text-slate-400">
          {instant ? formatInZone(instant.toISOString(), timeZone) : hint}
        </p>
      )}
    </fieldset>
  );

  return (
    <form onSubmit={submit} noValidate aria-labelledby="te-create-title" data-testid="ticket-event-create-form" className="te-create space-y-7">
      <div>
        <h2 id="te-create-title" className="text-[30px] leading-tight tracking-tight text-slate-950 dark:text-white">
          New ticket event
        </h2>
        <p className="mt-1.5 text-[15px] leading-relaxed text-slate-600 dark:text-slate-400">
          Invitations, replies and QR tickets. No gifts, funding or wallets for guests.
        </p>
      </div>

      <div className="space-y-5">
        <Field label="Event name" htmlFor="te-name" error={errors.name}>
          <input
            id="te-name"
            className={inputClass}
            value={name}
            maxLength={160}
            autoComplete="off"
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? 'te-name-error' : undefined}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Venue" htmlFor="te-venue" hint="Shown on every invitation and ticket. Guests can share the event name and venue with calendars. Keep private details out of both." error={errors.venue}>
          <input
            id="te-venue"
            className={inputClass}
            value={venue}
            maxLength={240}
            autoComplete="off"
            aria-invalid={!!errors.venue}
            aria-describedby={describe('te-venue', errors.venue)}
            onChange={(e) => setVenue(e.target.value)}
          />
        </Field>
        <Field label="Venue time zone" htmlFor="te-timezone" hint="Every time below is the clock at the venue.">
          <select
            id="te-timezone"
            className={inputClass}
            value={timeZone}
            aria-describedby="te-timezone-hint"
            onChange={(e) => setTimeZone(e.target.value)}
          >
            {zones.map((z) => (
              <option key={z} value={z}>
                {z.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div className="space-y-5 border-t border-slate-200 pt-6 dark:border-white/10">
        {dateTimeRow('start', 'Starts', start, setStart, startAt, 'Choose the start date and time.')}
        {dateTimeRow('end', 'Ends', end, setEnd, endAt, 'Choose the end date and time.')}
        {dateTimeRow('rsvp', 'Replies close', rsvp, setRsvp, rsvpAt, 'No later than the end. Confirmed guests keep their tickets after this.')}
      </div>

      <div className="space-y-5 border-t border-slate-200 pt-6 dark:border-white/10">
        <Field label="Capacity" htmlFor="te-capacity" hint="Confirmed guests, including anyone already admitted. Cancelled places are released." error={errors.capacity}>
          <input
            id="te-capacity"
            className={`${inputClass} max-w-[12rem]`}
            inputMode="numeric"
            value={capacity}
            aria-invalid={!!errors.capacity}
            aria-describedby={describe('te-capacity', errors.capacity)}
            onChange={(e) => setCapacity(e.target.value.replace(/[^\d]/g, ''))}
          />
        </Field>
        <ToggleRow
          id="te-identity"
          testId="ticket-identity-check"
          checked={identityCheck}
          onChange={setIdentityCheck}
          title="Check names at the door"
          detail="Guests must bring photo ID. Staff compare the name before admission. No ID images or numbers are kept."
        />
      </div>

      <fieldset className="space-y-4 border-t border-slate-200 pt-5 dark:border-white/10">
        <legend className="te-title pr-4 text-lg font-semibold">Guest pass</legend>
        <p className="text-sm text-slate-600 dark:text-slate-300">Suggest an animation. Guests can choose any of the four designs.</p>
        <div className="grid grid-cols-2 gap-2" aria-label="Suggested artwork">
          {artworks.map((art, i) => <button type="button" key={art} aria-pressed={passArtwork === i}
            className="te-art flex min-h-12 items-center justify-center gap-2 rounded-2xl border border-slate-300 px-2 text-sm font-medium aria-pressed:border-blue-600 aria-pressed:bg-blue-50 aria-pressed:text-blue-800 dark:aria-pressed:bg-blue-950 dark:aria-pressed:text-blue-100"
            onClick={() => { setArtwork(i); showPreview(true); }}>{art}</button>)}
        </div>
        <button className="inline-flex min-h-11 items-center text-sm font-semibold text-blue-700 dark:text-blue-300" type="button"
          aria-expanded={preview} onClick={() => showPreview(!preview)}>{preview ? 'Hide guest preview' : 'Preview guest pass'}</button>
        {preview && <Suspense fallback={<p role="status">Loading artwork…</p>}>
          <PassPreview {...{ name, venue, timeZone, accessLabel, passArtwork }} start={startAt?.toISOString()} />
        </Suspense>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Entrance (optional)" htmlFor="te-entrance">
            <input className={inputClass} id="te-entrance" placeholder="Main entrance" maxLength={80} value={entrance} onChange={e => setEntrance(e.target.value)} />
          </Field>
          <Field label="Access (optional)" htmlFor="te-access">
            <input className={inputClass} id="te-access" placeholder="General admission" maxLength={50} value={accessLabel} onChange={e => setAccess(e.target.value)} />
          </Field>
        </div>
        <Field label="Attendance perk (optional)" htmlFor="te-perk" hint="Guests see this note after entry. Every admission includes a souvenir print.">
          <input className={inputClass} id="te-perk" placeholder="A note or invitation for your attendees" maxLength={180} value={passPerk} onChange={e => setPerk(e.target.value)} />
        </Field>
      </fieldset>

      {submitError && <Notice tone="error" title={submitError.title} testId="ticket-create-error">{submitError.text}</Notice>}

      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <TButton variant="secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </TButton>
        <TButton type="submit" busy={busy} data-testid="ticket-event-create-submit">
          {busy ? 'Creating…' : 'Create event'}
        </TButton>
      </div>
    </form>
  );
}
