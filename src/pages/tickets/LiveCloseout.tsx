/**
 * The approved recovery playbook for outages and lost devices, and closing the
 * event: registration and new entries stop at once; every record is kept.
 */
import { useState } from 'react';
import { ChevronDown, DoorClosed, LifeBuoy } from 'lucide-react';
import { closeTicketEvent } from '@/api/ticketHost';
import { errorText } from '@/api/http';
import { Notice, Surface, TButton, TicketDialog } from './ticketUi';

const PLAYBOOK: Array<{ title: string; body: string }> = [
  {
    title: 'A door phone shows STOP or loses signal',
    body: 'Stop both scanning and manual entry. Move the line aside, keep exits clear and try cellular or the backup hotspot. Only a connected gate can admit guests.',
  },
  {
    title: 'Let the phone reconnect',
    body: 'Let the phone resolve its last scan. Give the lead the gate, time and reference for any unknown result. Do not copy ticket codes or guest contact details.',
  },
  {
    title: 'Phone lost, broken or in the wrong hands',
    body: 'Revoke access under Door staff. Pair a spare with Replace. Find the original entry by name, gate, time or reference. Verify actual passage with the operator before resolving a dispute.',
  },
  {
    title: 'The whole venue is offline',
    body: 'Stop all gates and alert the lead on the backup channel. Update guests every five minutes. If service stays down, agree with the venue whether to wait, postpone or cancel. Keep gates closed until the server confirms the decision.',
  },
  {
    title: 'Resuming',
    body: 'Check Live, event time, devices, capacity and the original entries. Resolve holds with guests present. Clear the frame, then tap Resume scanning on one phone. Verify a known duplicate leaves counts unchanged. Confirm the next valid entry before resuming other gates.',
  },
  {
    title: 'Close-out',
    body: 'Settle remaining Holds, revoke door phones you no longer need, then close the event. Records stay for your review.',
  },
];

export function LivePlaybook() {
  return (
    <details className="group rounded-[28px] bg-white ring-1 ring-slate-200/70 dark:bg-[#0f1530] dark:ring-white/10" data-testid="live-playbook">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-[28px] px-5 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a2bd6] sm:px-7 [&::-webkit-details-marker]:hidden">
        <LifeBuoy aria-hidden="true" className="h-5 w-5 shrink-0 text-[#1a2bd6] dark:text-[#9aa6ff]" />
        <span className="flex-1 text-[16px] font-semibold text-slate-950 dark:text-white">Offline and recovery playbook</span>
        <ChevronDown aria-hidden="true" className="h-5 w-5 shrink-0 text-slate-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      <ol className="space-y-4 px-5 pb-6 sm:px-7">
        {PLAYBOOK.map((step, i) => (
          <li key={step.title} className="flex gap-3">
            <span
              aria-hidden="true"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#1a2bd6]/10 text-[13px] font-bold tabular-nums text-[#1a2bd6] dark:bg-[#7f8cff]/15 dark:text-[#cdd3ff]"
            >
              {i + 1}
            </span>
            <div className="min-w-0">
              <p className="text-[15px] font-semibold text-slate-900 dark:text-white">{step.title}</p>
              <p className="mt-0.5 text-[14px] leading-relaxed text-slate-600 dark:text-slate-400">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function LiveCloseEvent({ eventId, eventName, holds, activeDevices, onClosed }: {
  eventId: string;
  eventName: string;
  holds: number;
  activeDevices: number;
  onClosed: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await closeTicketEvent(eventId);
      setOpen(false);
      onClosed();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Surface aria-labelledby="live-close-heading" data-testid="live-close">
      <h2 id="live-close-heading" className="text-[22px] leading-tight tracking-tight text-slate-950 dark:text-white">
        Close the event
      </h2>
      <p className="mt-1 max-w-prose text-[14px] leading-relaxed text-slate-600 dark:text-slate-400">
        Registration ends and every gate stops admitting immediately. The guest list, entries and decisions are kept. It cannot be reopened.
      </p>
      <TButton variant="danger" className="mt-4" onClick={() => setOpen(true)} data-testid="live-close-open">
        <DoorClosed aria-hidden="true" className="h-4 w-4" />
        Close event…
      </TButton>
      <TicketDialog
        open={open}
        title="Close this event now?"
        onClose={() => !busy && setOpen(false)}
        testId="live-close-dialog"
        footer={
          <>
            <TButton variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
              Keep it open
            </TButton>
            <TButton variant="danger" onClick={confirm} busy={busy} data-testid="live-close-confirm">
              Close event
            </TButton>
          </>
        }
      >
        <p>
          <strong className="font-semibold text-slate-900 dark:text-white">{eventName}</strong> stops taking replies and entries at every gate as soon as you confirm.
        </p>
        {(holds > 0 || activeDevices > 0) && (
          <ul className="mt-3 list-disc space-y-1 pl-5 text-[14px]">
            {holds > 0 && (
              <li>
                {holds} {holds === 1 ? 'entry is' : 'entries are'} still on hold. Settle them first while the guests are here.
              </li>
            )}
            {activeDevices > 0 && (
              <li>
                {activeDevices} door {activeDevices === 1 ? 'phone still has' : 'phones still have'} access; they will refuse every scan.
              </li>
            )}
          </ul>
        )}
        {error && (
          <div className="mt-4">
            <Notice tone="error">{error}</Notice>
          </div>
        )}
      </TicketDialog>
    </Surface>
  );
}
