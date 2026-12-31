/**
 * Full-screen door results. Green is reserved for ADMIT: a new committed
 * admission. Amber holds, red refuses, STOP means this phone cannot decide.
 */
import { useState } from 'react';
import { Check, Hand, OctagonX, RefreshCw, TriangleAlert, UserRound } from 'lucide-react';
import { attemptRef, type DoorView } from './doorOutcome';
import { formatInZone } from './ticketPresentation';
import { DoorButton, DoorSheet, DoorSpinner } from './DoorUi';

const TONE: Record<DoorView['tone'], { page: string; badge: string; sub: string }> = {
  admit: { page: 'bg-[#087549] text-white', badge: 'bg-white text-[#087549]', sub: 'text-white/90' },
  hold: { page: 'bg-[#f2a900] text-[#1a1300]', badge: 'bg-[#1a1300] text-[#f2a900]', sub: 'text-[#1a1300]/85' },
  deny: { page: 'bg-[#b4141f] text-white', badge: 'bg-white text-[#b4141f]', sub: 'text-white/90' },
  stop: { page: 'bg-[#11162b] text-white', badge: 'bg-[#d6262f] text-white', sub: 'text-slate-200' },
  info: { page: 'bg-[#0f1633] text-white', badge: 'bg-white text-[#0f1633]', sub: 'text-slate-200' },
};

function ToneIcon({ tone }: { tone: DoorView['tone'] }) {
  const cls = 'h-[58%] w-[58%]';
  if (tone === 'admit') return <Check className={cls} strokeWidth={3.5} />;
  if (tone === 'hold') return <TriangleAlert className={cls} strokeWidth={2.75} />;
  if (tone === 'deny') return <OctagonX className={cls} strokeWidth={2.75} />;
  return <Hand className={cls} strokeWidth={2.5} />;
}

export function DoorResult({ view, onNext }: { view: DoorView; onNext: () => void }) {
  const t = TONE[view.tone];
  const admit = view.tone === 'admit';
  return (
    <div
      className={`fixed inset-0 z-30 flex flex-col overflow-y-auto px-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-[max(1.5rem,env(safe-area-inset-top))] text-center ${t.page}`}
      data-testid="door-result"
      data-tone={view.tone}
    >
      <div className="flex flex-1 flex-col items-center justify-center">
        <span
          aria-hidden="true"
          className={`flex h-28 w-28 items-center justify-center rounded-full sm:h-32 sm:w-32 ${t.badge} ${admit ? 'door-pulse' : ''}`}
        >
          <ToneIcon tone={view.tone} />
        </span>
        <p
          className={`mt-6 font-black uppercase leading-none tracking-tight ${admit ? 'text-[clamp(56px,19vw,84px)]' : 'text-[clamp(34px,11vw,52px)]'}`}
          data-testid="door-result-title"
        >
          {view.title}
        </p>
        {view.name && (
          <p className="mt-5 flex max-w-full items-center justify-center gap-2 text-[clamp(24px,7.5vw,34px)] font-semibold leading-tight [overflow-wrap:anywhere]" data-testid="door-result-name">
            {!admit && <UserRound aria-hidden="true" className="h-7 w-7 shrink-0" />}
            {view.name}
          </p>
        )}
        {view.where && <p className={`mt-3 text-[19px] font-medium ${t.sub}`} data-testid="door-result-where">{view.where}</p>}
        <p className={`mt-5 max-w-[30ch] text-[18px] leading-snug ${t.sub}`}>{view.action}</p>
      </div>
      {!admit && (
        <DoorButton variant={view.tone === 'hold' ? 'dark' : 'quiet'} onClick={onNext} data-testid="door-next">
          Scan next
        </DoorButton>
      )}
    </div>
  );
}

/**
 * STOP while the last attempt's outcome is unknown. Scanning stays blocked; the
 * scan is never sent again. Staff may hand the reference to the lead.
 */
export function DoorUnresolved({
  attemptId,
  savedAt,
  recovering,
  ended,
  method,
  timeZone,
  onCheck,
  onHanded,
}: {
  attemptId: string;
  savedAt: number;
  recovering: boolean;
  ended: boolean;
  method?: string;
  timeZone: string;
  onCheck: () => void;
  onHanded: () => void;
}) {
  const [handoff, setHandoff] = useState(false);
  const ref = attemptRef(attemptId);
  const when = formatInZone(new Date(savedAt).toISOString(), timeZone, 'h:mm a zzz');
  const t = TONE.stop;
  return (
    <div className={`fixed inset-0 z-30 flex flex-col overflow-y-auto px-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-[max(1.5rem,env(safe-area-inset-top))] text-center ${t.page}`} data-testid="door-unresolved">
      <div className="flex flex-1 flex-col items-center justify-center">
        <span aria-hidden="true" className={`flex h-28 w-28 items-center justify-center rounded-full ${t.badge}`}>
          <Hand className="h-[58%] w-[58%]" strokeWidth={2.5} />
        </span>
        <p className="mt-6 text-[clamp(44px,15vw,64px)] font-black leading-none tracking-tight">STOP</p>
        <p className="mt-4 text-[22px] font-semibold leading-tight">Don’t admit yet</p>
        <p className="mt-3 max-w-[32ch] text-[18px] leading-snug text-slate-200">
          {ended
            ? 'This phone can’t confirm the last check. Keep the guest waiting and give this reference to the lead.'
            : recovering
              ? 'Checking whether the last scan went through…'
              : 'The last scan’s result is unknown. Keep the guest waiting. This phone keeps checking and never scans twice.'}
        </p>
        <p className="mt-6 rounded-2xl bg-white/10 px-4 py-2 font-mono text-[20px] tracking-[0.2em]" aria-label={`Reference ${ref.split('').join(' ')}`}>
          {ref}
        </p>
        {recovering && <DoorSpinner className="mt-5 h-8 w-8" />}
      </div>
      <div className="grid gap-3">
        {!ended && (
          <DoorButton variant="primary" onClick={onCheck} disabled={recovering} data-testid="door-recover">
            <RefreshCw aria-hidden="true" />
            Check again
          </DoorButton>
        )}
        <DoorButton variant="quiet" onClick={() => setHandoff(true)} disabled={recovering} data-testid="door-handoff">
          Hand to lead
        </DoorButton>
      </div>
      {handoff && (
        <DoorSheet
          title="Hand to the lead"
          icon={<Hand aria-hidden="true" className="h-7 w-7 text-[#ffb547]" />}
          onCancel={() => setHandoff(false)}
          testId="door-handoff-sheet"
          footer={
            <>
              <DoorButton variant="primary" onClick={onHanded} data-testid="door-handoff-confirm">
                I’ve told the lead
              </DoorButton>
              <DoorButton variant="quiet" onClick={() => setHandoff(false)}>
                {ended ? 'Go back' : 'Keep checking'}
              </DoorButton>
            </>
          }
        >
          <p>Tell the lead the result of a check is unknown and give them this reference. They decide whether the guest goes in.</p>
          <p className="mt-4 rounded-2xl bg-white/10 px-4 py-3 text-center font-mono text-[26px] tracking-[0.25em] text-white">{ref}</p>
          <p className="mt-3 text-center text-[16px] text-slate-300">
            {when}
            {method === 'MANUAL' ? ' · name lookup' : ' · QR scan'}
          </p>
          <p className="mt-4 text-[15px] text-slate-300">Check that this phone is connected to the right entrance before scanning again.</p>
        </DoorSheet>
      )}
    </div>
  );
}
