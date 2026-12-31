import { formatInZone } from './ticketPresentation';
/**
 * The guest list: who was invited, who replied, whether each email arrived, and
 * the three repairs a host needs (resend a link, reissue the ticket, cancel).
 * With the opt-in pilot on, a host can also offer "Save as NFT" to one guest.
 */
import { memo, useMemo, useState } from 'react';
import { Mail, RotateCcw, Search, Ticket, UserX } from 'lucide-react';
import { guestAction, type GuestAction, type GuestStatus, type TicketGuest } from '@/api/tickets';
import { passNftEnabled, passNftSimulated, setNftPilot, type NftPilotCall } from '@/api/ticketNft';
import { errorCode, errorText } from '@/api/http';
import { DeliveryPill, GuestStatusPill, Notice, TButton, TicketDialog, inputClass } from './ticketUi';
import { GuestRows } from './GuestRows';

type Filter = 'ALL' | GuestStatus | 'FAILED' | 'CHECKED_IN' | 'NOT_ARRIVED';

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'CONFIRMED', label: 'Confirmed' },
  { id: 'CHECKED_IN', label: 'Checked in' },
  { id: 'NOT_ARRIVED', label: 'Not arrived yet' },
  { id: 'INVITED', label: 'Awaiting reply' },
  { id: 'DECLINED', label: 'Declined' },
  { id: 'CANCELLED', label: 'Cancelled' },
  { id: 'FAILED', label: 'Email failed' },
];

function matches(guest: TicketGuest, filter: Filter) {
  switch (filter) {
    case 'ALL': return true;
    // The server refuses cancellation after admission. The timestamp records attendance.
    case 'CHECKED_IN': return !!guest.checkedInAt;
    case 'NOT_ARRIVED': return guest.status === 'CONFIRMED' && !guest.checkedInAt;
    case 'FAILED': return guest.delivery === 'FAILED' && guest.status !== 'CANCELLED';
    default: return guest.status === filter;
  }
}

type Outcome = { tone: 'success' | 'warning' | 'error'; text: string };
type RowAction = GuestAction | (Outcome & { forStatus?: GuestStatus; whileOpen?: boolean });
type Question = { guest: TicketGuest; action: Exclude<GuestAction, 'resend'> };

function changeSince(previous: TicketGuest, current: TicketGuest | undefined, open: boolean) {
  if (!current) return 'is no longer on the guest list.';
  if (current.status === 'CANCELLED') return 'was cancelled.';
  if (current.checkedInAt && !previous.checkedInAt) return 'has checked in.';
  if (current.status === 'DECLINED' && previous.status !== 'DECLINED') return 'declined the invitation.';
  if (current.status !== previous.status) return current.status === 'CONFIRMED' ? 'is confirmed now.' : 'changed on the guest list.';
  if (!open) return 'can no longer be changed: the event is not open any more.';
}

const NFT_WITHDRAW = 'Withdraw Save as NFT for this event';
/**
 * What a withdrawal does to a save (disablePilot in server/src/routes/ticketNft.ts). A step that was already under way
 * may still send for up to 2 seconds, and nothing that was sent can be called back.
 */
const NFT_SAVES =
  'A save that was not sent yet is paused. One that was already sent, or is being sent right now, cannot be taken back and may still finish.';
/** Follows the server's sentence when an offer is refused because there is one already. */
const NFT_TAKEN = `To switch it off in this event, press "${NFT_WITHDRAW}" above the list. Then offer it again. If the same message comes back, it is offered on another event and has to be withdrawn in that event's guest list, by the host who made it.`;
/** Ends the hint above the list when this copy's settings say so, and stands in the notice of an offer when the server does. */
const NFT_SIMULATION = ' On this copy it is a simulation: no blockchain is used.';

function outcomeText(action: GuestAction, delivery: 'SENT' | 'FAILED', name: string): Outcome {
  if (action === 'resend') {
    return delivery === 'SENT'
      ? { tone: 'success', text: `A new link was emailed to ${name}. Their existing link still works.` }
      : { tone: 'warning', text: `The email to ${name} could not be delivered. Their existing access still works; try again later.` };
  }
  if (action === 'reissue') {
    return delivery === 'SENT'
      ? { tone: 'success', text: `${name}'s ticket was reissued. Old links and QR codes no longer work; a new link was emailed.` }
      : { tone: 'warning', text: `${name}'s ticket was reissued and old access no longer works, but the new link could not be emailed. Use Resend to try again.` };
  }
  return delivery === 'SENT'
    ? { tone: 'success', text: `${name} was cancelled and told by email. Their place is free again.` }
    : { tone: 'warning', text: `${name} was cancelled and their place is free again, but the email telling them could not be delivered.` };
}

const CONFIRM: Record<Exclude<GuestAction, 'resend'>, { title: string; body: (name: string) => string; cta: string }> = {
  reissue: {
    title: 'Reissue this ticket?',
    body: (name) =>
      `${name}'s current QR code and every link they have stop working straight away. A new private link is emailed to their original address. Use this when a ticket was lost or shared.`,
    cta: 'Reissue ticket',
  },
  cancel: {
    title: 'Cancel this guest?',
    body: (name) =>
      `${name}'s ticket stops working and they are told by email. Their place is released. They stay on the list as cancelled, with their history. This cannot be undone.`,
    cta: 'Cancel guest',
  },
};

function GuestItem({ guest, timeZone, open, stale, confirm, ask, action, run, nftOn, nftOffered, nftSimulated, nftCall, nftAnswer, onNft }: {
  guest: TicketGuest;
  timeZone: string;
  open: boolean;
  stale: boolean;
  confirm?: Question['action'];
  ask: (question: Question | null) => void;
  action?: GuestAction | Outcome;
  run: (action: GuestAction) => void;
  /** The pilot "Save as NFT" is switched on in this build. */
  nftOn: boolean;
  /** This list offered it to this guest and has not withdrawn it. */
  nftOffered: boolean;
  /** The server said with that offer that it is a simulation. False also when it said nothing. */
  nftSimulated: boolean;
  /** A call about it is on its way: from this row, or from another place on the list. */
  nftCall: 'own' | 'other' | null;
  /** What came of the last call about it, when that was made from this row. */
  nftAnswer: Outcome | null;
  onNft: (enabled: boolean) => void;
}) {
  const busy = typeof action === 'string' ? action : (nftCall === 'own' ? 'nft' : null);
  const result = typeof action === 'string' ? null : action ?? nftAnswer;

  const cancelled = guest.status === 'CANCELLED';
  const canResend = open && !cancelled;
  const canReissue = open && !stale && !guest.checkedInAt && (guest.status === 'CONFIRMED' || guest.status === 'INVITED');
  const canCancel = open && !stale && !cancelled && !guest.checkedInAt;
  // Only a confirmed guest whose ticket still leads to a keepsake: one who can yet be checked in, or, also after the
  // event, one who was. The server asks only that the guest is confirmed (enablePilot in server/src/routes/ticketNft.ts).
  // A guest it is offered to keeps the way to withdraw it whatever becomes of the ticket.
  const canOfferNft = nftOn && !nftOffered && guest.status === 'CONFIRMED' && (open || !!guest.checkedInAt);

  return (
    <li className="py-5 break-inside-avoid" tabIndex={-1} data-testid="guest-row" data-guest-id={guest.id} data-guest-status={guest.status} data-guest-delivery={guest.delivery}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="truncate text-[16px] font-semibold text-slate-950 dark:text-white" data-testid="guest-name">
            {guest.name}
          </p>
          <p className="truncate text-[14px] text-slate-500 dark:text-slate-400">{guest.email}</p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <GuestStatusPill status={guest.status} />
            {!cancelled && <DeliveryPill delivery={guest.delivery} />}
            {guest.checkedInAt && (
              <span className="text-[12px] font-medium text-emerald-700 dark:text-emerald-300" data-testid="guest-checked-in">
                Checked in {formatInZone(guest.checkedInAt, timeZone, 'h:mm a zzz')}
              </span>
            )}
          </div>
        </div>
        {(canResend || canReissue || canCancel) && (
          <div className="flex flex-wrap gap-2 print:hidden sm:justify-end" role="group" aria-label={`Actions for ${guest.name}`}>
            {canResend && (
              <TButton
                variant="secondary"
                className="min-h-10! px-4! text-[14px]!"
                busy={busy === 'resend'}
                disabled={!!busy}
                onClick={() => run('resend')}
                aria-label={`Resend link to ${guest.name}`}
                data-testid="guest-resend"
              >
                {busy !== 'resend' && <Mail aria-hidden="true" className="h-4 w-4" />}
                Resend
              </TButton>
            )}
            {canReissue && (
              <TButton
                variant="secondary"
                className="min-h-10! px-4! text-[14px]!"
                busy={busy === 'reissue'}
                disabled={!!busy}
                onClick={() => ask({ guest, action: 'reissue' })}
                aria-label={`Reissue ticket for ${guest.name}`}
                data-testid="guest-reissue"
              >
                {busy !== 'reissue' && <RotateCcw aria-hidden="true" className="h-4 w-4" />}
                Reissue
              </TButton>
            )}
            {canCancel && (
              <TButton
                variant="danger"
                className="min-h-10! px-4! text-[14px]!"
                busy={busy === 'cancel'}
                disabled={!!busy}
                onClick={() => ask({ guest, action: 'cancel' })}
                aria-label={`Cancel ${guest.name}`}
                data-testid="guest-cancel"
              >
                {busy !== 'cancel' && <UserX aria-hidden="true" className="h-4 w-4" />}
                Cancel
              </TButton>
            )}
          </div>
        )}
      </div>
      {guest.delivery === 'FAILED' && !cancelled && !result && open && (
        <p className="mt-2 text-[13px] text-red-700 dark:text-red-300">The last email to this guest was not delivered. Check the address with them, then use Resend.</p>
      )}
      {canOfferNft && (
        <TButton
          variant="secondary"
          className="mt-3 min-h-10! px-4! text-[14px]! print:hidden"
          busy={busy === 'nft'}
          disabled={!!busy || !!nftCall}
          onClick={() => onNft(true)}
          aria-label={`Offer Save as NFT to ${guest.name}`}
          data-testid="guest-nft-offer"
        >
          {busy !== 'nft' && <Ticket aria-hidden="true" className="h-4 w-4" />}
          Offer Save as NFT
        </TButton>
      )}
      {nftOffered && (
        <div className="mt-3 print:hidden">
          <Notice
            tone="success"
            testId="guest-nft-offered"
            action={
              <TButton
                variant="secondary"
                className="min-h-10! px-4! text-[14px]!"
                busy={busy === 'nft'}
                disabled={!!busy || !!nftCall}
                onClick={() => onNft(false)}
                data-testid="guest-nft-withdraw"
              >
                {NFT_WITHDRAW}
              </TButton>
            }
          >
            This page offered Save as NFT to {guest.name}.{nftSimulated && NFT_SIMULATION} No other guest can be offered it until it is withdrawn.
          </Notice>
        </div>
      )}
      {result && (
        <div className="mt-3">
          <Notice tone={result.tone} testId="guest-action-result">
            {result.text}
          </Notice>
        </div>
      )}
      {confirm && (
        <TicketDialog
          open
          title={CONFIRM[confirm].title}
          onClose={() => ask(null)}
          testId={`guest-${confirm}-dialog`}
          footer={
            <>
              <TButton variant="secondary" onClick={() => ask(null)}>
                Keep as is
              </TButton>
              <TButton variant={confirm === 'cancel' ? 'danger' : 'primary'} onClick={() => run(confirm)} data-testid={`guest-${confirm}-confirm`}>
                {CONFIRM[confirm].cta}
              </TButton>
            </>
          }
        >
          {CONFIRM[confirm].body(guest.name)}
        </TicketDialog>
      )}
    </li>
  );
}

// React Query reuses the guest array on a read where only the timestamp changed.
export const GuestRoster = memo(function GuestRoster({ guests, eventId, timeZone, open, stale = false, settling = false, onChanged }: {
  guests: TicketGuest[];
  eventId: string;
  timeZone: string;
  open: boolean;
  /** Until the next fresh list, no ticket is cancelled or reissued. */
  stale?: boolean;
  /** A list read after the last action is still on its way: only the guests acted on wait for it. */
  settling?: boolean;
  onChanged: () => void;
}) {
  const [filter, setFilter] = useState<Filter>('ALL');
  const [q, setQ] = useState('');
  // A refresh can take the guest out of the current filter. Their question
  // and the answer to a press must survive the row leaving the screen.
  const [question, ask] = useState<Question | null>(null);
  const [actions, setActions] = useState(new Map<string, RowAction>());
  function record(id: string, value: RowAction | null) {
    setActions(previous => {
      const next = new Map(previous);
      if (value) next.set(id, value);
      else next.delete(id);
      return next;
    });
  }

  /** `seen` is the guest as the list showed them when the question opened, not as the row stands by now. */
  async function run(guest: TicketGuest, action: GuestAction, seen?: TicketGuest) {
    ask(null);
    record(guest.id, action);
    try {
      const res = await guestAction(eventId, guest.id, action, seen && { status: seen.status, checkedIn: !!seen.checkedInAt });
      if (res.already) record(guest.id, { tone: 'warning', text: `${guest.name} was cancelled already. Nothing was sent again.` });
      // What a resend says about the guest's links holds only while they are who they were.
      else record(guest.id, { ...outcomeText(action, res.delivery, guest.name), ...(action === 'resend' && { forStatus: guest.status, whileOpen: true }) });
    } catch (err) {
      record(guest.id, { tone: 'error', text: errorText(err) });
    } finally {
      onChanged();
    }
  }

  const nftOn = passNftEnabled();
  // Whom this list offered "Save as NFT" to, and whether the server called it a simulation. The server cannot be asked,
  // so neither is known once the page was left.
  const [nftOffer, setNftOffer] = useState<{ guestId: string; simulated: boolean } | null>(null);
  // One call about it at a time, and only the answer to the last one on the page: otherwise a sentence could stay that a
  // later call has made untrue. Without a guest the call is about the event as a whole.
  const [nftCall, setNftCall] = useState<{ guestId?: string } | null>(null);
  const [nftAnswer, setNftAnswer] = useState<(Outcome & { guestId?: string }) | null>(null);

  /**
   * On for one guest. Off is always for the event as a whole, whichever of its guests had it: from the row it is offered
   * in (`guest`), or from the control above the list. By then another tab may have offered it to another guest, so the
   * answer names the event and no guest. An offer on another event is not touched, and the server answers the same
   * whether anything was on or not. Nothing on the guest list changes with it, so the list is not read again.
   */
  async function switchNft(call: NftPilotCall, guest?: TicketGuest) {
    const guestId = guest?.id;
    if (guestId) record(guestId, null);
    setNftCall({ guestId });
    setNftAnswer(null);
    try {
      const { pilot } = await setNftPilot(call);
      setNftOffer(call.enabled ? { guestId: call.guestId, simulated: pilot.simulated === true } : null);
      if (!call.enabled) {
        setNftAnswer({ guestId, tone: 'success', text: `Save as NFT is not offered to anyone in this event now. ${NFT_SAVES}` });
      }
    } catch (err) {
      // The server keeps one guest at a time and cannot be asked who it is: after a reload this list no longer knows,
      // and the guest may have no row with a button by now. So that refusal names the way out.
      const taken = call.enabled && errorCode(err) === 'pilot_already_set';
      setNftAnswer({ guestId, tone: 'error', text: taken ? `${errorText(err)} ${NFT_TAKEN}` : errorText(err) });
    } finally {
      setNftCall(null);
    }
  }

  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const found = guests.filter(g => !needle || g.name.toLowerCase().includes(needle) || g.email.toLowerCase().includes(needle));
    return FILTERS.map(f => ({ ...f, rows: found.filter(g => matches(g, f.id)) }));
  }, [guests, q]);
  const shown = useMemo(() => [...results.find(f => f.id === filter)!.rows].sort((a, b) => a.name.localeCompare(b.name)), [results, filter]);

  // A guest can accept again after declining. Retire an explanation when
  // the reply it described changes, keeping actual server refusals intact.
  for (const [id, action] of actions) {
    if (typeof action === 'string') continue;
    const changed = action.forStatus && guests.find(g => g.id === id)?.status !== action.forStatus;
    if (changed || (action.whileOpen && !open)) record(id, null);
  }
  if (question) {
    const { guest } = question;
    const current = guests.find(g => g.id === guest.id);
    const change = changeSince(guest, current, open);
    if (change) record(guest.id, { tone: 'warning', text: `${guest.name} ${change} No request was sent.`, forStatus: current?.status });
    if (change || stale || !shown.some(g => g.id === guest.id)) ask(null);
  }
  const activeId = question?.guest.id ?? nftCall?.guestId ?? Array.from(actions).find(([, value]) => typeof value === 'string')?.[0];

  // Always there with the feature on, whoever is on the list: an offer may exist that no row knows of.
  const nftForEvent = nftOn && (
    <div className="mt-3 space-y-2 print:hidden" data-testid="guest-nft-event">
      <p className="text-[13px] leading-relaxed text-slate-500 dark:text-slate-400" data-testid="guest-nft-hint">
        Save as NFT is for one guest at a time. A guest can be offered it once they are confirmed. After check-in they see it under View keepsake on their ticket. It needs the Midnight Vinyl design.{passNftSimulated() && NFT_SIMULATION}
      </p>
      <TButton
        variant="quiet"
        className="min-h-10! px-3! text-[13px]!"
        busy={!!nftCall && !nftCall.guestId}
        disabled={!!nftCall}
        onClick={() => switchNft({ eventId, enabled: false })}
        data-testid="guest-nft-clear"
      >
        {NFT_WITHDRAW}
      </TButton>
      {nftAnswer && !nftAnswer.guestId && (
        <Notice tone={nftAnswer.tone} testId="guest-nft-clear-result">
          {nftAnswer.text}
        </Notice>
      )}
    </div>
  );

  if (!guests.length) {
    return (
      <div className="py-8 text-center" data-testid="guest-roster-empty">
        <p className="text-[16px] font-semibold text-slate-900 dark:text-white">No guests yet</p>
        <p className="mt-1 text-[14px] text-slate-500 dark:text-slate-400">Add guests above. Each one gets a private email link.</p>
        {nftForEvent}
      </div>
    );
  }

  return (
    <div data-testid="guest-roster">
      <div className="space-y-3 print:hidden">
        <div className="relative">
          <label htmlFor="roster-search" className="sr-only">
            Search guests
          </label>
          <Search aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            id="roster-search"
            type="search"
            className={`${inputClass} pl-10!`}
            placeholder="Search by name or email"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="group" aria-label="Show guests">
          {results.map((f) => {
            const active = filter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={active}
                data-testid={`roster-filter-${f.id.toLowerCase()}`}
                onClick={() => setFilter(f.id)}
                className={`min-h-10 shrink-0 whitespace-nowrap rounded-full px-4 text-[14px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a2bd6] ${active ? 'bg-slate-950 text-white dark:bg-white dark:text-slate-950' : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10'}`}
              >
                {f.label} <span className="tabular-nums opacity-70">{f.rows.length}</span>
              </button>
            );
          })}
        </div>
        {nftForEvent}
      </div>
      <p className="sr-only">
        Showing {shown.length} of {guests.length} guests
      </p>
      {(filter !== 'ALL' || !!q.trim()) && (
        <p className="hidden text-[14px] font-semibold print:block" data-testid="roster-print-part">
          Only part of the list: {FILTERS.find(f => f.id === filter)!.label}{q.trim() && ` matching “${q.trim()}”`}, {shown.length} of {guests.length} guests.
        </p>
      )}
      {Array.from(actions, ([id, value]) => {
        if (typeof value === 'string' || value.tone === 'success' || shown.some(g => g.id === id)) return null;
        return <Notice key={id} tone={value.tone} testId="guest-action-result">{value.text}</Notice>;
      })}
      <GuestRows activeId={activeId}>
        {shown.map((g) => (
          <GuestItem
            key={g.id}
            guest={g}
            timeZone={timeZone}
            open={open}
            stale={stale || (settling && actions.has(g.id))}
            confirm={question?.guest.id === g.id ? question.action : undefined}
            ask={ask}
            action={actions.get(g.id)}
            run={(action) => run(g, action, question?.guest.id === g.id ? question.guest : undefined)}
            nftOn={nftOn}
            nftOffered={nftOffer?.guestId === g.id}
            nftSimulated={nftOffer?.simulated === true}
            nftCall={nftCall && (nftCall.guestId === g.id ? 'own' : 'other')}
            nftAnswer={nftAnswer?.guestId === g.id ? nftAnswer : null}
            onNft={(enabled) => switchNft(enabled ? { eventId, guestId: g.id, enabled: true } : { eventId, enabled: false }, g)}
          />
        ))}
      </GuestRows>
    </div>
  );
});
