import type { TicketEvent } from '@/api/tickets';
import { Surface } from './ticketUi';

function Figure({ label, value, testId }: { label: string; value: number; testId: string }) {
  return (
    <div role="group" aria-label={`${value} ${label}`} className="rounded-2xl bg-slate-50 px-3 py-3 dark:bg-white/5" data-testid={testId}>
      <dl aria-hidden="true" className="flex flex-col-reverse gap-1">
        <dt className="text-[13px] font-medium leading-tight text-slate-600 dark:text-slate-300">{label}</dt>
        <dd className="font-antonio text-[30px] leading-none tracking-tight text-slate-950 tabular-nums dark:text-white">{value}</dd>
      </dl>
    </div>
  );
}

export function Attendance({ event, stale, lastEntry, serverNow }: {
  event: TicketEvent;
  stale: boolean;
  lastEntry: string | null;
  serverNow: number;
}) {
  const { capacity, checkedIn, registered, invited } = event;
  const pct = capacity > 0 ? Math.min(100, Math.round((checkedIn * 100) / capacity)) : 0;
  const remaining = Math.max(0, capacity - checkedIn);
  const expected = Math.max(0, registered - checkedIn);
  const placesLeft = Math.max(0, capacity - registered);
  const ongoing = event.status === 'OPEN' && serverNow < Date.parse(event.endsAt);
  const takingReplies = ongoing && serverNow < Date.parse(event.rsvpUntil);
  const spots = placesLeft === 1 ? 'spot' : 'spots';
  const guests = expected === 1 ? 'guest' : 'guests';

  return (
    <Surface aria-labelledby="live-attendance-heading" className={`p-5! transition-opacity motion-reduce:transition-none ${stale ? 'opacity-60' : ''}`} data-testid="live-attendance">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <h2 id="live-attendance-heading" className="font-inter text-[14px] font-semibold uppercase tracking-[0.14em] text-slate-500 dark:text-slate-400">
          Checked in
        </h2>
        <span data-testid="live-capacity-percent" className="text-[13px] font-medium tabular-nums text-slate-600 dark:text-slate-300">{pct}% of capacity</span>
        {stale && (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[12px] font-semibold text-amber-900 dark:bg-amber-400/15 dark:text-amber-200">Last known</span>
        )}
      </div>
      <p className="mt-1 flex items-baseline gap-2">
        <span className="font-antonio text-[76px] leading-[0.9] tracking-tight text-slate-950 tabular-nums dark:text-white" data-testid="live-checked-in">
          {checkedIn}
        </span>
        <span className="font-antonio text-[30px] leading-none text-slate-400 tabular-nums dark:text-slate-500" data-testid="live-capacity">
          / {capacity}
        </span>
      </p>
      <div
        role="progressbar"
        aria-label="Checked in against capacity"
        aria-valuemin={0}
        aria-valuemax={capacity}
        aria-valuenow={checkedIn}
        aria-valuetext={`${checkedIn} of ${capacity} checked in, ${pct}% of capacity`}
        className="mt-4 h-3 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/10"
      >
        <div
          className={`h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none ${pct >= 100 ? 'bg-amber-500' : 'bg-[#1a2bd6] dark:bg-[#7f8cff]'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="mt-2 text-balance text-[14px] font-semibold text-slate-900 dark:text-white" data-testid="live-capacity-remaining">
        <span className="tabular-nums">{remaining}</span> {remaining === 1 ? 'place' : 'places'} {ongoing ? 'left' : 'unused'}
        {ongoing && expected > 0 && `, including ${expected} reserved`}
      </p>
      {lastEntry && <p className="mt-1 text-[13px] text-slate-500 dark:text-slate-400" data-testid="live-last-entry">{lastEntry}</p>}

      <div className="mt-4 grid grid-cols-2 gap-2.5">
        <Figure label={ongoing ? `${guests} still expected` : `registered ${guests} absent`} value={expected} testId="live-expected" />
        <Figure label={takingReplies ? `${spots} open for registration` : `unfilled ${spots}`} value={placesLeft} testId="live-places-left" />
        <Figure label="registered" value={registered} testId="live-registered" />
        <Figure label={invited === 1 ? 'invitation issued' : 'invitations issued'} value={invited} testId="live-invited" />
      </div>
    </Surface>
  );
}
