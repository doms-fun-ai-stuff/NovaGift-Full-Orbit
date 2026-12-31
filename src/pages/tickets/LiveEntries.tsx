import { formatInZone } from './ticketPresentation';
/**
 * Entries and disputes: the host's private list of recorded admissions,
 * searchable by name, time, gate, staff member and reference. A supervisor
 * settles a disputed or uncertain entry once: Honor the existing admission,
 * Deny a repeat, or Hold while unclear. Nothing here creates an admission or
 * frees a place.
 */
import { useId, useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { resolveDoorEntry, type DoorDevice, type DoorEntry, type EntryResolution } from '@/api/ticketHost';
import { errorCode, errorText } from '@/api/http';
import { Field, Notice, Surface, TButton, TicketDialog, inputClass } from './ticketUi';
import { attemptRef } from './liveStatus';

const PAGE = 20;

const RESOLUTION: Record<EntryResolution, { label: string; tone: string }> = {
  HONOR: { label: 'Honored', tone: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200' },
  DENY: { label: 'Denied', tone: 'bg-red-100 text-red-800 dark:bg-red-400/15 dark:text-red-200' },
  HOLD: { label: 'On hold', tone: 'bg-amber-100 text-amber-900 dark:bg-amber-400/15 dark:text-amber-200' },
};

const DECISIONS: Array<{ id: EntryResolution; title: string; detail: string }> = [
  {
    id: 'HONOR',
    title: 'Honor: let them in on this record',
    detail: 'Only after you have checked who they are and are sure this person never came through. Uses the existing entry; no new place.',
  },
  {
    id: 'DENY',
    title: 'Deny: the earlier entry stands',
    detail: 'This ticket already got someone in. Do not admit again.',
  },
  {
    id: 'HOLD',
    title: 'Hold: not sure yet',
    detail: 'Keep them aside while you find out. You can Honor or Deny later.',
  },
];

function matches(entry: DoorEntry, needle: string, timeZone: string): boolean {
  if (!needle) return true;
  const hay = [
    entry.name,
    entry.gate,
    entry.operator,
    entry.attemptId,
    attemptRef(entry.attemptId),
    formatInZone(entry.checkedInAt, timeZone, 'h:mm a'),
    formatInZone(entry.checkedInAt, timeZone, 'HH:mm'),
    entry.method === 'MANUAL' ? 'manual' : 'qr scan',
    entry.resolution ? RESOLUTION[entry.resolution].label : '',
  ]
    .join(' ')
    .toLowerCase();
  return needle.split(/\s+/).every((word) => hay.includes(word));
}

const isFinal = (entry: DoorEntry) => entry.resolution === 'HONOR' || entry.resolution === 'DENY';

function ResolveDialog({ allowPassage, entry, eventId, timeZone, device, onClose, onDone }: {
  allowPassage: boolean;
  /** The entry as the newest list has it. */
  entry: DoorEntry;
  eventId: string;
  timeZone: string;
  device: DoorDevice | undefined;
  onClose: () => void;
  onDone: (decision: EntryResolution) => void;
}) {
  const id = useId();
  const options = DECISIONS.filter(d => (entry.resolution !== 'HOLD' || d.id !== 'HOLD') && (allowPassage || d.id !== 'HONOR'));
  const [decision, setDecision] = useState<EntryResolution | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The server knows a final decision that the list here does not show yet: the next look at it does.
  const [decided, setDecided] = useState(false);

  async function submit() {
    if (!options.some(o => o.id === decision) || !decision) {
      setError('Choose an available decision. A live, open gate is required to honor an entry.');
      return;
    }
    if (!reason.trim()) {
      setError('Write what you checked, in a sentence. It is kept with the record.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await resolveDoorEntry(eventId, { guestId: entry.guestId, decision, reason: reason.trim() });
      onDone(decision);
    } catch (err) {
      const conflict = errorCode(err) === 'already_resolved';
      setDecided(conflict);
      setError(
        conflict
          ? 'This entry was already decided, perhaps in another tab, and that decision stands.'
          : errorText(err),
      );
    } finally {
      setBusy(false);
    }
  }

  // Another tab or supervisor can settle this entry while the question is open here. Not while this
  // tab's own decision is on its way: the list may show it before the answer is here.
  const settled = busy || !isFinal(entry) ? null : entry.resolution;

  const facts = (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-2xl bg-slate-50 px-4 py-3 text-[14px] dark:bg-white/5">
      <dt className="text-slate-500 dark:text-slate-400">Guest</dt>
      <dd className="font-semibold text-slate-950 dark:text-white">{entry.name}</dd>
      <dt className="text-slate-500 dark:text-slate-400">Entered</dt>
      <dd>{formatInZone(entry.checkedInAt, timeZone, 'h:mm:ss a zzz')}</dd>
      <dt className="text-slate-500 dark:text-slate-400">Where</dt>
      <dd>
        {entry.gate} · {entry.operator} · {entry.method === 'MANUAL' ? 'name lookup' : 'QR scan'}
        {device && (device.state === 'REVOKED' || device.state === 'EXPIRED') && <> · phone {device.state === 'REVOKED' ? 'revoked' : 'expired'}</>}
      </dd>
      <dt className="text-slate-500 dark:text-slate-400">Reference</dt>
      <dd className="font-mono tracking-wider">{attemptRef(entry.attemptId)}</dd>
    </dl>
  );

  if (settled) {
    return (
      <TicketDialog
        open
        title="This entry is settled"
        onClose={onClose}
        testId="live-resolve-dialog"
        footer={
          // A key of its own: a new button takes the focus, "Not now" would only change its words.
          <TButton key="close" onClick={onClose} autoFocus data-testid="live-resolve-close">
            Close
          </TButton>
        }
      >
        {facts}
        <div className="mt-4">
          <Notice tone="info" testId="live-resolve-settled">
            The decision is {RESOLUTION[settled].label.toLowerCase()}, and it is final.
          </Notice>
        </div>
      </TicketDialog>
    );
  }

  return (
    <TicketDialog
      open
      title="Settle this entry"
      onClose={() => !busy && onClose()}
      testId="live-resolve-dialog"
      footer={
        <>
          <TButton variant="secondary" onClick={onClose} disabled={busy}>
            Not now
          </TButton>
          <TButton onClick={submit} busy={busy} disabled={decided} data-testid="live-resolve-confirm">
            Record decision
          </TButton>
        </>
      }
    >
      {facts}

      <fieldset className="mt-4 space-y-2">
        <legend className="mb-1 text-[14px] font-semibold text-slate-800 dark:text-slate-200">Decision</legend>
        {options.map((o) => (
          <label
            key={o.id}
            className="flex cursor-pointer items-start gap-3 rounded-2xl px-4 py-3 ring-1 ring-inset ring-slate-200 has-[:checked]:bg-[#1a2bd6]/[0.05] has-[:checked]:ring-[#1a2bd6]/50 dark:ring-white/10 dark:has-[:checked]:bg-[#7f8cff]/10 dark:has-[:checked]:ring-[#7f8cff]/50"
          >
            <input
              type="radio"
              name={`${id}-decision`}
              value={o.id}
              checked={decision === o.id}
              onChange={() => setDecision(o.id)}
              className="mt-1 h-4 w-4 accent-[#1a2bd6]"
              data-testid={`live-resolve-${o.id.toLowerCase()}`}
            />
            <span>
              <span className="block text-[15px] font-semibold text-slate-900 dark:text-white">{o.title}</span>
              <span className="block text-[13px] leading-snug text-slate-600 dark:text-slate-400">{o.detail}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="mt-4">
        <Field label="What you checked" htmlFor={`${id}-reason`} error={error} hint="Do not record ID numbers or document details.">
          <textarea
            id={`${id}-reason`}
            rows={2}
            maxLength={500}
            className={inputClass}
            value={reason}
            aria-invalid={!!error}
            onChange={(e) => setReason(e.target.value)}
            data-testid="live-resolve-reason"
          />
        </Field>
      </div>
      {entry.resolution !== 'HOLD' && (
        <p className="mt-3 text-[13px] text-slate-500 dark:text-slate-400">Honor and Deny are final. Each entry can be honored at most once.</p>
      )}
    </TicketDialog>
  );
}

export function LiveEntries({ allowPassage, eventId, timeZone, entries, devices, deviceFilter, onClearDevice, onChanged, sectionId }: {
  allowPassage: boolean;
  eventId: string;
  timeZone: string;
  entries: DoorEntry[];
  devices: DoorDevice[];
  deviceFilter: DoorDevice | null;
  onClearDevice: () => void;
  onChanged: () => void;
  sectionId: string;
}) {
  const [q, setQ] = useState('');
  const [onlyHolds, setOnlyHolds] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [active, setActive] = useState<DoorEntry | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // The list is read again every few seconds. An entry that has left it, being older than the newest 200, stays as it
  // was last seen.
  const newest = active && entries.find((e) => e.guestId === active.guestId && e.attemptId === active.attemptId);
  if (newest && newest !== active) setActive(newest);

  const holds = entries.filter((e) => e.resolution === 'HOLD').length;
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return entries.filter(
      (e) =>
        (!deviceFilter || e.deviceId === deviceFilter.id) &&
        (!onlyHolds || e.resolution === 'HOLD') &&
        matches(e, needle, timeZone),
    );
  }, [entries, q, onlyHolds, deviceFilter, timeZone]);

  return (
    <Surface aria-labelledby={`${sectionId}-heading`} id={sectionId} data-testid="live-entries">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={`${sectionId}-heading`} className="text-[22px] leading-tight tracking-tight text-slate-950 dark:text-white">
          Entries and disputes
        </h2>
        <span className="text-[13px] font-medium tabular-nums text-slate-500 dark:text-slate-400">{entries.length} latest</span>
      </div>
      <p className="mt-1 text-[14px] leading-relaxed text-slate-600 dark:text-slate-400">
        Someone says they never got in, or a lost phone left an entry in doubt? Find it by name, gate, time or reference, then settle it.
      </p>

      {done && (
        <div className="mt-3">
          <Notice tone="success" testId="live-resolve-done">
            {done}
          </Notice>
        </div>
      )}

      <div className="mt-4 space-y-3">
        <div className="relative">
          <label htmlFor={`${sectionId}-search`} className="sr-only">
            Search entries
          </label>
          <Search aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            id={`${sectionId}-search`}
            type="search"
            className={`${inputClass} pl-10!`}
            placeholder="Name, gate, 7:42 or reference"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setLimit(PAGE);
            }}
            data-testid="live-entries-search"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={onlyHolds}
            onClick={() => setOnlyHolds((v) => !v)}
            data-testid="live-entries-holds"
            className={`min-h-10 rounded-full px-4 text-[14px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a2bd6] ${onlyHolds ? 'bg-slate-950 text-white dark:bg-white dark:text-slate-950' : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10'}`}
          >
            On hold <span className="tabular-nums opacity-70">{holds}</span>
          </button>
          {deviceFilter && (
            <button
              type="button"
              onClick={onClearDevice}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[#1a2bd6]/10 px-4 text-[14px] font-semibold text-[#1a2bd6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a2bd6] dark:bg-[#7f8cff]/15 dark:text-[#cdd3ff]"
              aria-label={`Stop showing only ${deviceFilter.operator}'s phone`}
            >
              {deviceFilter.operator} · {deviceFilter.gate}
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      <p className="sr-only" role="status" aria-live="polite">
        {shown.length} matching entries
      </p>

      {entries.length === 0 ? (
        <p className="py-6 text-center text-[14px] text-slate-500 dark:text-slate-400" data-testid="live-entries-empty">
          No one has been checked in yet.
        </p>
      ) : shown.length === 0 ? (
        <p className="py-6 text-center text-[14px] text-slate-500 dark:text-slate-400">No entries match.</p>
      ) : (
        <ul className="mt-2 divide-y divide-slate-100 dark:divide-white/5" aria-label="Recorded entries">
          {shown.slice(0, limit).map((e) => {
            const canSettle = !isFinal(e);
            return (
              <li key={`${e.guestId}-${e.attemptId}`} className="flex items-center gap-3 py-3" data-testid="live-entry-row" data-resolution={e.resolution ?? 'NONE'}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-semibold text-slate-950 dark:text-white">{e.name}</p>
                  <p className="truncate text-[13px] text-slate-500 dark:text-slate-400">
                    <span className="tabular-nums">{formatInZone(e.checkedInAt, timeZone, 'h:mm a')}</span> · {e.gate} · {e.operator}
                    {e.method === 'MANUAL' && ' · by name'} · <span className="font-mono">{attemptRef(e.attemptId)}</span>
                  </p>
                </div>
                {e.resolution && (
                  <span className={`shrink-0 rounded-full px-2.5 py-1 text-[12px] font-semibold leading-none ${RESOLUTION[e.resolution].tone}`}>
                    {RESOLUTION[e.resolution].label}
                  </span>
                )}
                {canSettle && (
                  <TButton
                    variant="secondary"
                    className="min-h-10! shrink-0 px-4! text-[14px]!"
                    onClick={() => {
                      setDone(null);
                      setActive(e);
                    }}
                    aria-label={`Settle ${e.name}'s entry`}
                    data-testid="live-entry-settle"
                  >
                    Settle
                  </TButton>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {shown.length > limit && (
        <TButton variant="quiet" className="mt-2" onClick={() => setLimit((n) => n + PAGE)}>
          Show more ({shown.length - limit})
        </TButton>
      )}
      {entries.length >= 200 && (
        <p className="mt-3 text-[13px] text-slate-500 dark:text-slate-400">Showing the 200 newest entries. For older ones, use the guest list.</p>
      )}

      {active && (
        <ResolveDialog
          allowPassage={allowPassage}
          entry={active}
          eventId={eventId}
          timeZone={timeZone}
          device={devices.find((d) => d.id === active.deviceId)}
          onClose={() => {
            setActive(null);
            onChanged();
          }}
          onDone={(decision) => {
            setDone(`${active.name}: ${RESOLUTION[decision].label.toLowerCase()}. Recorded with your reason and the time.`);
            setActive(null);
            onChanged();
          }}
        />
      )}
    </Surface>
  );
}
