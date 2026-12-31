/**
 * /door: the staff door scanner, outside the app layout. A /door#<setup> link
 * pairs this tab once (the fragment is scrubbed at once); the gate session then
 * lives in this tab's sessionStorage and is sent only in POST bodies. Tickets
 * are read with the phone's camera and decoded on the phone. Only a new
 * committed admission shows green.
 */
import './door.css';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft, CameraOff, KeyRound, OctagonX, Search, ShieldCheck, WifiOff } from 'lucide-react';
import { useDoorCamera, type CameraState } from './doorCamera';
import { useDoorController, type DoorActivity } from './doorController';
import { gateLabel } from './doorOutcome';
import { formatInZone } from './ticketPresentation';
import { DoorResult, DoorUnresolved } from './DoorResult';
import { DoorLookup } from './DoorLookup';
import { IdentitySheet, ManualConfirmSheet } from './DoorSheets';
import { DoorButton, DoorMark, DoorSpinner } from './DoorUi';

const CAMERA_NOTES: Partial<Record<CameraState, string>> = {
  denied:
    'Camera access is blocked. Allow the camera for this site in your browser settings, then tap Back to camera. Until then, find guests by name.',
  insecure: 'The camera only works on a secure (https) page. Find guests by name, or ask the organizer for a secure link.',
  unavailable: 'No camera was found on this device. Find guests by name.',
  error: 'No live camera image. Find guests by name, or tap Back to camera.',
};

export default function DoorPage() {
  // A new /door#<setup> in the same tab (the organizer's Scan Ticket) starts afresh.
  const location = useLocation();
  return <DoorScreen key={location.key + location.hash} />;
}

function announcement(activity: DoorActivity, ready: boolean, paused: string | null): string {
  switch (activity.k) {
    case 'checking':
      return 'Checking.';
    case 'identity':
      return `Check photo ID. Expected name ${activity.name}.`;
    case 'confirmManual':
      return `Confirm check in for ${activity.guest.name}.`;
    case 'result':
      return [activity.view.title, activity.view.name, activity.view.action].filter(Boolean).join('. ');
    case 'unresolved':
      return 'Stop. Do not admit yet. The last check’s result is unknown.';
    case 'idle':
      return paused ?? (ready ? 'Ready to scan.' : '');
  }
}

function DoorScreen() {
  const door = useDoorController();
  const { phase, gate, activity } = door;
  const [mode, setMode] = useState<'scan' | 'lookup'>('scan');
  const camera = useDoorCamera(
    door.canScan && mode === 'scan' && activity.k !== 'unresolved',
    door.onCode,
    door.trackChanges,
  );
  const cameraNote = CAMERA_NOTES[camera.state] ?? null;

  useEffect(() => {
    document.title = 'Door · NovaGift';
    return () => void (document.title = 'NovaGift'); // not every page after the door names the tab itself
  }, []);

  // A camera that cannot be used sends staff straight to the name lookup, once until it has worked for five seconds
  // on end: "Back to camera" then leads to the camera's own page, with its note, "Try camera again" and "Back to Event
  // Mode". One that only flickers stays there too.
  const sentToLookup = useRef(false);
  useEffect(() => {
    if (camera.state === 'live') {
      const steady = setTimeout(() => (sentToLookup.current = false), 5_000);
      return () => clearTimeout(steady);
    }
    if (!CAMERA_NOTES[camera.state] || sentToLookup.current) return;
    sentToLookup.current = true;
    setMode('lookup');
  }, [camera.state]);

  // Each result starts the lookup afresh, so names and entry times never go stale.
  const resultId = activity.k === 'result' ? activity.id : 0;
  const [lookupEpoch, setLookupEpoch] = useState(0);
  useEffect(() => {
    if (resultId) setLookupEpoch(resultId);
  }, [resultId]);

  const timeZone = gate?.timeZone ?? 'UTC';
  const early = gate && !gate.open && Date.parse(gate.serverTime) < Date.parse(gate.startsAt);
  const canResume = door.paused && gate?.open && door.online && door.reachable && !door.stale;
  const paused = !gate
    ? null
    : !door.online
      ? 'Offline. Do not admit.'
      : !door.reachable || door.stale
        ? 'Reconnecting. Do not admit.'
        : !gate.open
          ? early ? 'Doors open at ' + formatInZone(gate.startsAt, gate.timeZone, 'h:mm a zzz') + '.' : 'Entry is closed.'
          : door.paused ? 'Connection restored.' : null;

  const overlays = (
    <>
      {activity.k === 'result' && (
        <DoorResult
          key={activity.id}
          view={
            activity.view.tone === 'admit' && !activity.view.where && gate
              ? { ...activity.view, where: `${gate.gate} · ${formatInZone(new Date(activity.at).toISOString(), timeZone, 'h:mm a')}` }
              : activity.view
          }
          onNext={door.next}
        />
      )}
      {activity.k === 'unresolved' && (
        <DoorUnresolved
          attemptId={activity.attemptId}
          savedAt={activity.savedAt}
          method={activity.method}
          recovering={activity.recovering}
          ended={activity.ended}
          timeZone={timeZone}
          onCheck={() => void door.recover()}
          onHanded={door.handedToLead}
        />
      )}
      {activity.k === 'identity' && door.canScan && (
        <IdentitySheet
          name={activity.name}
          manual={activity.method === 'MANUAL'}
          onMatch={door.confirmIdentity}
          onMismatch={() => door.declineIdentity(true)}
          onCancel={() => door.declineIdentity(false)}
        />
      )}
      {activity.k === 'confirmManual' && door.canScan && gate && (
        <ManualConfirmSheet
          guest={activity.guest}
          timeZone={timeZone}
          identityCheck={gate.identityCheck}
          onConfirm={door.confirmManual}
          onCancel={door.next}
        />
      )}
      {activity.k === 'checking' && (
        <div className="fixed inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-[#070b18]/85 text-white" data-testid="door-checking">
          <DoorSpinner className="h-12 w-12" />
          <p className="text-[24px] font-semibold">Checking…</p>
        </div>
      )}
      <p className="sr-only" role="status" aria-live="assertive" aria-atomic="true">
        {announcement(activity, door.canScan && camera.state === 'live', paused)}
      </p>
    </>
  );

  if (phase.k !== 'ready' || !gate) {
    return (
      <Shell>
        <PhaseNotice phase={phase} reachable={door.reachable} returnPath={door.returnPath} onRetryPair={door.retryPair} onRetryStatus={() => void door.refresh()} />
        {overlays}
      </Shell>
    );
  }

  const ready = door.canScan && camera.state === 'live' && activity.k === 'idle';
  const status = paused ? 'Scanning paused'
    : activity.k === 'checking' ? 'Checking…'
    : cameraNote ? 'Camera unavailable'
    : ready ? 'Ready to scan' : 'Starting camera…';

  return (
    <Shell>
      <header className="flex items-center gap-3">
        <DoorMark />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[18px] font-semibold leading-tight" data-testid="door-event-name">{gate.name}</p>
          <p className="line-clamp-2 text-[15px] text-slate-300" data-testid="door-gate">{gateLabel(gate)}</p>
        </div>
        <span
          className={`inline-flex shrink-0 items-center gap-2 rounded-full px-3 py-1.5 text-[14px] font-semibold ring-1 ${
            !paused ? 'bg-[#14235e] text-[#cdd8ff] ring-[#475dc9]' : 'bg-[#3d0f14] text-[#ffb3b3] ring-[#d6262f]'
          }`}
        >
          <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${!paused ? 'bg-[#9ab1ff]' : 'bg-[#ff5a63]'}`} />
          {!paused ? 'Live' : !door.online ? 'Offline' : 'Paused'}
        </span>
      </header>

      {door.returnPath && (
        <Link
          to={door.returnPath}
          className="mt-3 inline-flex min-h-12 items-center gap-2 self-start rounded-2xl bg-white/10 px-4 text-[16px] font-semibold ring-1 ring-white/20 hover:bg-white/15 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#8da2ff]"
          data-testid="door-back-to-event"
        >
          <ArrowLeft aria-hidden="true" className="h-5 w-5" />
          Back to Event Mode
        </Link>
      )}

      {paused && (
        <p className="mt-3 flex items-center gap-3 rounded-2xl bg-[#3d0f14] px-4 py-3 text-[17px] font-semibold text-white ring-1 ring-[#d6262f]" data-testid="door-paused">
          {gate.open ? (
            <WifiOff aria-hidden="true" className="h-6 w-6 shrink-0 text-[#ff7a82]" />
          ) : (
            <OctagonX aria-hidden="true" className="h-6 w-6 shrink-0 text-[#ff7a82]" />
          )}
          <span>
            STOP · {paused}
            <span className="block text-[15px] font-normal text-slate-200">
              {canResume ? 'Confirm with the lead and move all tickets out of view before resuming.' :
                gate.open ? 'Every scan needs a connection. No entries are queued.' : 'New entries are not accepted.'}
            </span>
          </span>
        </p>
      )}
      {!paused && door.stale && (
        <p className="mt-3 rounded-2xl bg-[#3a2a05] px-4 py-3 text-[15px] text-[#ffd98a] ring-1 ring-[#f2a900]/40">Rechecking door access…</p>
      )}

      <section aria-label="Ticket scanner" className="relative mt-4 aspect-square w-full overflow-hidden rounded-[28px] bg-black ring-1 ring-white/10">
        <video ref={camera.videoRef} muted playsInline autoPlay aria-hidden="true" className="h-full w-full object-cover" />
        {camera.state === 'live' && (
          <div className="door-reticle pointer-events-none absolute inset-[11%]" data-ready={ready} aria-hidden="true">
            <span className="door-reticle-corner" data-pos="tl" />
            <span className="door-reticle-corner" data-pos="tr" />
            <span className="door-reticle-corner" data-pos="bl" />
            <span className="door-reticle-corner" data-pos="br" />
          </div>
        )}
        {camera.state !== 'live' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-slate-200">
            {camera.state === 'starting' ? (
              <DoorSpinner className="h-10 w-10" />
            ) : cameraNote ? (
              <CameraOff aria-hidden="true" className="h-12 w-12 text-slate-400" />
            ) : (
              <DoorMark size="h-16 w-16" />
            )}
            <p className="text-[17px]">{paused ? 'Camera paused' : cameraNote?.replace('Back to camera', 'Try camera again') ?? 'Starting camera…'}</p>
            {canResume && activity.k === 'idle' && (
              <DoorButton variant="primary" onClick={() => void door.resume()} data-testid="door-resume">
                Resume scanning
              </DoorButton>
            )}
            {cameraNote && !paused && (
              <DoorButton variant="quiet" className="mt-1 w-auto!" onClick={camera.retry}>
                Try camera again
              </DoorButton>
            )}
          </div>
        )}
      </section>

      <div className="mt-5 text-center">
        <p className={`text-[28px] font-bold leading-tight ${paused ? 'text-[#ff9aa0]' : 'text-white'}`} data-testid="door-status">
          {status}
        </p>
        <p className="mt-1.5 text-[16px] text-slate-300">
          {paused ? 'Wait for Live before scanning.' : cameraNote ? door.canScan && 'Guests can still be checked in by name.' : 'Hold the ticket QR inside the frame.'}
        </p>
        {gate.identityCheck && (
          <p className="mt-3 inline-flex items-center gap-2 rounded-full bg-[#16204a] px-3.5 py-1.5 text-[15px] font-medium text-[#c7d0ff] ring-1 ring-[#3346ff]/50">
            <ShieldCheck aria-hidden="true" className="h-5 w-5" />
            ID check on
          </p>
        )}
      </div>

      <div className="mt-auto pt-6">
        <DoorButton variant="quiet" onClick={() => setMode('lookup')} disabled={!door.canScan} data-testid="door-open-lookup">
          <Search aria-hidden="true" />
          Find guest by name
        </DoorButton>
        <p className="mt-3 text-center text-[13px] text-slate-400">
          Access until {formatInZone(gate.expiresAt, timeZone, 'h:mm a')} · names are hidden when the screen is off
        </p>
      </div>

      {mode === 'lookup' && !paused && (
        <DoorLookup
          key={`${door.visible ? 'shown' : 'hidden'}-${lookupEpoch}`}
          enabled={door.canScan}
          timeZone={timeZone}
          cameraNote={cameraNote}
          onPick={door.startManual}
          onAccessEnded={door.refresh}
          onBack={() => {
            if (cameraNote) camera.retry();
            setMode('scan');
          }}
        />
      )}
      {overlays}
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-[#070b18] text-white [overflow-wrap:anywhere]" data-testid="door-page">
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(0.875rem,env(safe-area-inset-top))]">
        {children}
      </main>
    </div>
  );
}

function PhaseNotice({
  phase,
  reachable,
  returnPath,
  onRetryPair,
  onRetryStatus,
}: {
  phase: ReturnType<typeof useDoorController>['phase'];
  reachable: boolean;
  returnPath: string | null;
  onRetryPair: () => void;
  onRetryStatus: () => void;
}) {
  let icon: ReactNode = <DoorMark size="h-16 w-16" />;
  let title = 'Door scanner';
  let body: ReactNode = null;
  let action: ReactNode = null;

  switch (phase.k) {
    case 'pairing':
      icon = <DoorSpinner className="h-12 w-12" />;
      title = 'Connecting this phone…';
      body = 'Setting up door access for this tab.';
      break;
    case 'loading':
      icon = reachable ? <DoorSpinner className="h-12 w-12" /> : <WifiOff aria-hidden="true" className="h-12 w-12 text-[#ff7a82]" />;
      title = reachable ? 'Checking door access…' : 'Can’t reach NovaGift';
      body = reachable ? null : 'Do not admit anyone yet. Retrying every few seconds.';
      if (!reachable) action = <DoorButton onClick={onRetryStatus}>Try again</DoorButton>;
      break;
    case 'pairFailed':
      icon = <KeyRound aria-hidden="true" className="h-12 w-12 text-[#ffb547]" />;
      title = 'This phone isn’t connected';
      body = phase.message;
      if (phase.canRetry) action = <DoorButton onClick={onRetryPair}>Try again</DoorButton>;
      break;
    case 'ended':
      icon = <KeyRound aria-hidden="true" className="h-12 w-12 text-[#ff7a82]" />;
      title = 'Door access ended';
      body = phase.message;
      break;
    case 'noAccess':
      title = 'Set up this phone';
      body = 'Scan the door setup QR code from the organizer with this phone’s camera, or open the setup link they sent you. Each code works once, for one phone.';
      break;
    case 'ready':
      title = 'Checking door access…';
      break;
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center py-10 text-center" data-testid="door-phase" data-phase={phase.k}>
      <span aria-hidden="true">{icon}</span>
      <h1 className="mt-6 text-[28px] font-bold leading-tight">{title}</h1>
      {body && <p className="mt-3 max-w-[32ch] text-[17px] leading-relaxed text-slate-300">{body}</p>}
      <div className="mt-8 grid w-full gap-3">
        {action}
        {returnPath && (
          <Link
            to={returnPath}
            className="inline-flex min-h-14 items-center justify-center gap-2 rounded-2xl bg-white/10 px-5 text-[18px] font-semibold ring-1 ring-white/20 hover:bg-white/15 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#8da2ff]"
          >
            <ArrowLeft aria-hidden="true" className="h-5 w-5" />
            Back to Event Mode
          </Link>
        )}
      </div>
    </div>
  );
}
