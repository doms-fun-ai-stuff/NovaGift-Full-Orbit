import { eventPhase, formatEventWhen, formatInZone, isSessionEnded } from './ticketPresentation';
/**
 * /studio/events/:id/live: Event Mode, the organizer's phone-first door
 * dashboard. A standalone page (no app layout): live attendance from the
 * summary endpoint, the host's own Scan Ticket (a local door grant handed to
 * /door), the guest list, and secondary door controls: staff access, disputes,
 * the recovery playbook and closing the event. No money is shown or moved.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, MapPin, ScanLine, Users } from 'lucide-react';
import {
  DOOR_RETURN_KEY,
  createDoorDevice,
  fetchEventSummary,
  revokeDoorDevice,
  type DoorDevice,
  type EventSummary,
} from '@/api/ticketHost';
import type { TicketEvent } from '@/api/tickets';
import { errorText } from '@/api/http';
import { useWalletStore } from '@/stores/useWalletStore';
import { HostLoadError, StudioTicketGate } from './StudioTicketGate';
import { HERO_ART, LoadingBlock, Notice, Spinner } from './ticketUi';
import { DEFAULT_GATE, LiveDoorStaff } from './LiveDoorStaff';
import { Attendance } from './LiveEventAttendance';
import { LiveEntries } from './LiveEntries';
import { LiveCloseEvent, LivePlaybook } from './LiveCloseout';
import { POLL_MS, freshnessOf, tabStore, useNow, useOnline, type Freshness } from './liveStatus';
import './astra-host.css';

const HOST_OPERATOR = 'Organizer';
const HOST_GATE_KEY = 'ng.live.gate';
const hostDeviceKey = (eventId: string) => `ng.live.hostDevice.${eventId}`;
const ENTRIES_ID = 'live-entries';

// ---------------------------------------------------------------------------
// Brand and status
// ---------------------------------------------------------------------------

function Wordmark() {
  return (
    <span className="inline-flex items-center gap-2">
      <svg viewBox="0 0 24 24" aria-hidden="true" className="h-6 w-6 text-[#1a2bd6] dark:text-[#9aa6ff]">
        <path fill="currentColor" d="M12 2C12.8 7.6 16.4 11.2 22 12C16.4 12.8 12.8 16.4 12 22C11.2 16.4 7.6 12.8 2 12C7.6 11.2 11.2 7.6 12 2Z" />
        <circle cx="19" cy="5" r="1.6" fill="currentColor" opacity="0.55" />
      </svg>
      <span className="font-inter text-[18px] font-semibold tracking-[-0.03em] text-[#1a2bd6] dark:text-[#cdd3ff]">
        Nova<span className="font-bold">Gift</span>
      </span>
      <span className="rounded-full bg-[#1a2bd6]/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.16em] text-[#1a2bd6] dark:bg-[#7f8cff]/15 dark:text-[#cdd3ff]">
        Event Mode
      </span>
    </span>
  );
}

type Status = { label: string; tone: string; dot: string; pulse?: boolean };

function statusOf(event: TicketEvent, freshness: Freshness, serverNow: number): Status {
  if (event.status === 'CANCELLED') return { label: 'Cancelled', tone: 'bg-red-100 text-red-800', dot: 'bg-red-600' };
  if (event.status === 'CLOSED') return { label: 'Closed', tone: 'bg-slate-100 text-slate-800', dot: 'bg-slate-500' };
  if (freshness === 'offline') return { label: 'Offline', tone: 'bg-red-100 text-red-800', dot: 'bg-red-600' };
  if (freshness === 'delayed') return { label: 'Reconnecting', tone: 'bg-amber-100 text-amber-900', dot: 'bg-amber-500' };
  if (eventPhase(event, serverNow) === 'upcoming') return { label: 'Scheduled', tone: 'bg-white/90 text-indigo-900', dot: 'bg-indigo-600' };
  if (eventPhase(event, serverNow) === 'ended') return { label: 'Ended', tone: 'bg-slate-100 text-slate-800', dot: 'bg-slate-500' };
  return { label: 'Live', tone: 'bg-emerald-100 text-emerald-800', dot: 'bg-emerald-500', pulse: true };
}

function LiveHero({ event, status, asOf }: { event: TicketEvent; status: Status; asOf: string }) {
  return (
    <header className="relative overflow-hidden rounded-[28px] bg-[#efe6ff] ring-1 ring-violet-200/70 dark:ring-white/10">
      <img src={HERO_ART} alt="" aria-hidden="true" className="absolute inset-0 h-full w-full object-cover object-[80%_50%]" />
      <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-r from-[#f6f0ff] via-[#f6f0ff]/85 to-[#f6f0ff]/10" />
      <div className="relative px-5 py-5">
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="live-status"
            data-status={status.label.toLowerCase()}
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-bold leading-none ring-1 ring-inset ring-black/5 ${status.tone}`}
          >
            <span className="relative flex h-2 w-2" aria-hidden="true">
              {status.pulse && <span className={`absolute inline-flex h-full w-full rounded-full opacity-70 motion-safe:animate-ping ${status.dot}`} />}
              <span className={`relative inline-flex h-2 w-2 rounded-full ${status.dot}`} />
            </span>
            {status.label}
          </span>
          <span className="text-[12px] font-medium tabular-nums text-slate-700" data-testid="live-as-of">
            {status.label === 'Live' ? 'as of' : 'Last synced'} {asOf}
          </span>
        </div>
        <h1 className="mt-3 max-w-[15ch] text-[30px] leading-[1.02] tracking-tight text-[#0b1020] [overflow-wrap:anywhere]" data-testid="live-event-name">
          {event.name}
        </h1>
        <p className="mt-2 flex items-start gap-1.5 text-[14px] font-medium text-slate-800">
          <MapPin aria-hidden="true" className="h-4 w-4 shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{event.venue}</span>
        </p>
        <p className="mt-0.5 max-w-[34ch] text-[13px] text-slate-700">{formatEventWhen(event)}</p>
      </div>
    </header>
  );
}

// ---------------------------------------------------------------------------
// Thumb actions
// ---------------------------------------------------------------------------

function ActionBar({ eventId, gates, gate, onGate, canScan, scanBusy, scanError, onScan }: {
  eventId: string;
  gates: string[];
  gate: string;
  onGate: (g: string) => void;
  canScan: boolean;
  scanBusy: boolean;
  scanError: string | null;
  onScan: () => void;
}) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200/80 bg-white/90 backdrop-blur-md dark:border-white/10 dark:bg-[#0b1020]/90" data-testid="live-actions">
      <div className="mx-auto w-full max-w-xl px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5">
        {scanError && (
          <p role="alert" className="mb-2 rounded-xl bg-red-50 px-3 py-2 text-[13px] font-medium text-red-800 dark:bg-red-400/10 dark:text-red-100" data-testid="live-scan-error">
            {scanError}
          </p>
        )}
        {canScan && (
          <div className="mb-2 flex items-center gap-2 text-[13px] text-slate-600 dark:text-slate-400">
            <label htmlFor="live-gate">Scanning as {HOST_OPERATOR} at</label>
            <select
              id="live-gate"
              value={gate}
              onChange={(e) => onGate(e.target.value)}
              className="min-h-9 min-w-0 flex-1 truncate rounded-lg border-0 bg-slate-100 px-2 text-[13px] font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1a2bd6] dark:bg-white/10 dark:text-white"
              data-testid="live-gate"
            >
              {gates.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={onScan}
            disabled={!canScan || scanBusy}
            aria-busy={scanBusy || undefined}
            data-testid="live-scan"
            className="inline-flex min-h-14 items-center justify-center gap-2 rounded-2xl bg-[#1a2bd6] px-4 text-[16px] font-semibold text-white shadow-[0_10px_24px_-12px_rgba(26,43,214,0.8)] transition-colors hover:bg-[#1422b4] active:bg-[#101b94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a2bd6] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[#1a2bd6]/45 disabled:shadow-none dark:focus-visible:ring-offset-[#0b1020]"
          >
            {scanBusy ? <Spinner className="h-5 w-5" /> : <ScanLine aria-hidden="true" className="h-5 w-5" />}
            Scan Ticket
          </button>
          <Link
            to={`/studio/events/${encodeURIComponent(eventId)}#guests`}
            data-testid="live-guest-list"
            className="inline-flex min-h-14 items-center justify-center gap-2 rounded-2xl bg-white px-4 text-[16px] font-semibold text-slate-900 ring-1 ring-inset ring-slate-300 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a2bd6] dark:bg-white/5 dark:text-white dark:ring-white/15 dark:hover:bg-white/10"
          >
            <Users aria-hidden="true" className="h-5 w-5" />
            Guest List
          </Link>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page body
// ---------------------------------------------------------------------------

function LiveBody({ id }: { id: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const online = useOnline();
  const now = useNow(1_000);
  const [gate, setGate] = useState(() => tabStore.get(HOST_GATE_KEY) || DEFAULT_GATE);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [deviceFilter, setDeviceFilter] = useState<DoorDevice | null>(null);
  const [closedNow, setClosedNow] = useState(false);
  const hostDeviceId = tabStore.get(hostDeviceKey(id));

  const key = useMemo(() => ['tickets', 'summary', id] as const, [id]);
  const query = useQuery<EventSummary>({
    queryKey: key,
    queryFn: ({ signal }) => fetchEventSummary(id, signal),
    retry: (count, err) => !isSessionEnded(err) && ((err as { status?: number })?.status ?? 500) >= 500 && count < 2,
    refetchInterval: (q) => (isSessionEnded(q.state.error) ? false : POLL_MS),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });
  const { data, isLoading, error, refetch, dataUpdatedAt, errorUpdatedAt } = query;

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: key });
    void queryClient.invalidateQueries({ queryKey: ['tickets', 'event', id] });
    void queryClient.invalidateQueries({ queryKey: ['tickets', 'events'] });
  }, [queryClient, key, id]);

  const gates = useMemo(
    () => Array.from(new Set([DEFAULT_GATE, gate, ...(data?.devices ?? []).map((d) => d.gate)])),
    [data?.devices, gate],
  );

  if (isLoading) return <LoadingBlock label="Opening Event Mode…" />;
  if (!data) return <HostLoadError error={error} what="this event" onRetry={() => refetch()} testId="live-error" />;

  const { event, devices, recent } = data;
  const freshness = freshnessOf({ online, dataUpdatedAt, errorUpdatedAt, now });
  const serverNow = Date.parse(data.serverTime) + Math.max(0, now - dataUpdatedAt);
  const status = statusOf(event, freshness, serverNow);
  const open = event.status === 'OPEN';
  const ended = eventPhase(event, serverNow) === 'ended';
  const canPair = open && !ended && freshness === 'live' && !isSessionEnded(error);
  const canScan = canPair && serverNow >= Date.parse(event.startsAt);
  const holds = recent.filter((e) => e.resolution === 'HOLD').length;
  const activeDevices = devices.filter((d) => d.state === 'ACTIVE' || d.state === 'PENDING').length;
  const asOf = formatInZone(data.serverTime, event.timeZone, 'h:mm:ss a');
  const latest = recent[0];
  const lastEntry = latest ? `Last entry ${formatInZone(latest.checkedInAt, event.timeZone, 'h:mm a')} at ${latest.gate}` : null;

  async function scan() {
    if (!canScan || scanBusy) return;
    setScanBusy(true);
    setScanError(null);
    try {
      // Revoke the previous live grant before issuing a replacement. Any
      // unresolved request remains visible in the supervisor's entry history.
      const previous = tabStore.get(hostDeviceKey(id));
      if (devices.some(d => d.id === previous && (d.state === 'ACTIVE' || d.state === 'PENDING')) && previous) {
        await revokeDoorDevice(id, previous);
      }
      const { device, setup } = await createDoorDevice(id, { operator: HOST_OPERATOR, gate });
      tabStore.set(hostDeviceKey(id), device.id);
      tabStore.set(HOST_GATE_KEY, gate);
      tabStore.set(DOOR_RETURN_KEY, `/studio/events/${id}/live`);
      navigate(`/door#${setup}`);
    } catch (err) {
      setScanError(`The scanner could not start: ${errorText(err)}`);
      setScanBusy(false);
    }
  }

  function reviewDevice(device: DoorDevice) {
    setDeviceFilter(device);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.requestAnimationFrame(() =>
      document.getElementById(ENTRIES_ID)?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }),
    );
  }

  return (
    <>
      <div className="space-y-4">
        <LiveHero event={event} status={status} asOf={asOf} />

        {error && isSessionEnded(error) && <HostLoadError error={error} what="live figures" onRetry={() => refetch()} testId="live-session-ended" />}
        {freshness !== 'live' && !isSessionEnded(error) && (
          <Notice tone="warning" title={freshness === 'offline' ? 'This phone is offline' : 'Figures are not updating'} testId="live-stale">
            The numbers below are from {asOf} and may be behind. {freshness === 'offline' ? 'They refresh by themselves when the connection returns.' : 'Trying again…'}
          </Notice>
        )}
        {closedNow && (
          <Notice tone="success" testId="live-closed-now">
            The event is closed. Every gate now refuses new entries; all records are kept.
          </Notice>
        )}
        {event.status === 'CANCELLED' && (
          <Notice tone="warning" title="This event was cancelled">
            Tickets no longer work. Entries already recorded are kept below.
          </Notice>
        )}
        {event.status === 'CLOSED' && !closedNow && (
          <Notice tone="info" title="This event is closed">
            No new replies or entries. Records are kept below.
          </Notice>
        )}
        {open && ended && (
          <Notice tone="info" title="The event has ended">
            Door phones stop admitting at the end time. Records are kept below.
          </Notice>
        )}

        <Attendance event={event} serverNow={serverNow} stale={freshness !== 'live'} lastEntry={lastEntry} />

        <p className="px-1 pt-4 font-inter text-[13px] font-semibold uppercase tracking-[0.16em] text-slate-500 dark:text-slate-400">Door control</p>

        <LiveEntries
          allowPassage={canScan}
          eventId={id}
          timeZone={event.timeZone}
          entries={recent}
          devices={devices}
          deviceFilter={deviceFilter}
          onClearDevice={() => setDeviceFilter(null)}
          onChanged={refresh}
          sectionId={ENTRIES_ID}
        />
        <LiveDoorStaff
          eventId={id}
          timeZone={event.timeZone}
          devices={devices}
          entries={recent}
          canAdd={canPair}
          hostDeviceId={hostDeviceId}
          onChanged={refresh}
          onReviewDevice={reviewDevice}
        />
        <LivePlaybook />
        {open && (
          <LiveCloseEvent
            eventId={id}
            eventName={event.name}
            holds={holds}
            activeDevices={activeDevices}
            onClosed={() => {
              setClosedNow(true);
              refresh();
            }}
          />
        )}
      </div>

      <ActionBar
        eventId={id}
        gates={gates}
        gate={gate}
        onGate={setGate}
        canScan={canScan}
        scanBusy={scanBusy}
        scanError={scanError}
        onScan={scan}
      />
    </>
  );
}

export default function LiveEventPage() {
  const { id = '' } = useParams<{ id: string }>();

  // Outside the app layout nothing else starts the wallet store the Studio sign-in uses.
  useEffect(() => {
    void useWalletStore.getState().init();
  }, []);

  return (
    <div className="astra-live min-h-dvh bg-[#f5f2fb] text-slate-950 [overflow-wrap:anywhere] dark:bg-[#0b1020] dark:text-white" data-testid="live-event-page">
      <header className="mx-auto flex w-full max-w-xl items-center justify-between gap-3 px-4 pb-2 pt-[max(0.875rem,env(safe-area-inset-top))]">
        <Wordmark />
        <Link
          to={`/studio/events/${encodeURIComponent(id)}`}
          data-testid="live-back"
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-[14px] font-semibold text-[#1a2bd6] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a2bd6] dark:text-[#b8c0ff]"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          Details
        </Link>
      </header>
      <main className="mx-auto w-full max-w-xl px-4 pb-[calc(11rem+env(safe-area-inset-bottom))] pt-1">
        <StudioTicketGate>
          <LiveBody key={id} id={id} />
        </StudioTicketGate>
      </main>
    </div>
  );
}
