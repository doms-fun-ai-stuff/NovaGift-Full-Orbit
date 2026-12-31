import { useEffect, useState } from 'react';
import { sendTicketInvite } from '@/api/funding.api';
import type { QrCode } from '@/api/projects.api';
import { errorCode, errorText } from '@/api/http';
import { ApiError } from '@/lib/api/errors';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { incompleteEmailHint, isEmail } from '@/lib/email';
import { isFreeTicket, isShareableTicket } from '@/lib/qrTicket';
import type { TicketLock } from '@/lib/ticketLock';

interface InviteFormProps {
  eventId: string;
  codes: QrCode[];
  /** Called with the ticket and address just emailed, so the page can mark the ticket at once. */
  onSent: (invite: { codeId: string; email: string }) => void;
  /** Shared with the exports: while one hands a ticket out, the other waits. */
  lock?: TicketLock;
  /** The server said the page's ticket list is out of date (a ticket was exported meanwhile): read it again, and say whether that worked. */
  onStale?: () => Promise<boolean>;
  /** Set while no gift of the event is free: a ticket can still be emailed, but not in silence. */
  noGift?: { now: string; newTicket: string; invitation: string };
}

const ALREADY_EXPORTED =
  "This ticket was already exported (downloaded or in a CSV), so it may already be in someone else's hands.";
/**
 * The server, or the sign-in before it, said no: nothing was sent. Anything else leaves open whether the guest got the
 * ticket, a 408 too: whoever answered gave up waiting.
 */
const isRefusal = (err: unknown) =>
  (err as { code?: string } | null)?.code === 'AUTH_REQUIRED' || (err instanceof ApiError && !!err.status && err.status < 500 && err.status !== 408);
/** Refusals that settle an earlier try whose answer was lost: that ticket did not go to this guest. No other refusal says so. */
const WENT_ELSEWHERE = ['ticket_already_invited', 'ticket_already_exported'];
/** Confirmed while a free ticket was shown: it goes to the first exported one that is chosen then. */
const NEXT_CHOSEN = 'next';

/**
 * Emails one specific ticket to one guest. Reserves nothing and moves no funds.
 * One ticket, one guest: only free tickets are offered (nobody was sent them, nobody holds them,
 * and they were never exported as a file). An exported ticket is offered only when none is free,
 * and only after the host confirms nobody has it.
 */
export function InviteForm({ eventId, codes, onSent, lock, onStale, noGift }: InviteFormProps) {
  // A ticket the server refused as exported counts as such, whatever a list read before that still says.
  const [refused, setRefused] = useState<string[]>([]);
  const isExported = (c: QrCode) => !!c.exportedAt || refused.includes(c.id);
  const free = codes.filter((c) => isFreeTicket(c) && !isExported(c));
  const exported = codes.filter((c) => isShareableTicket(c) && isExported(c));
  const [codeId, setCodeId] = useState('');
  // Exported tickets are offered only after the host confirms, and after the free ones, until the one that was shown is gone
  // (emailed or claimed elsewhere). The confirmation is for one ticket: another one, or one exported meanwhile, wants its own.
  const [offered, setOffered] = useState(false);
  const [confirmed, setConfirmed] = useState('');
  const offerExported = offered && [...free, ...exported].some((c) => c.id === codeId);
  const allow = (yes: boolean) => {
    const shown = ticket ?? exported[0];
    setOffered(yes);
    setConfirmed(!yes ? '' : isExported(shown) ? shown.id : NEXT_CHOSEN);
    if (yes) setCodeId(shown.id);
  };
  useEffect(() => {
    if (offered && !offerExported) setOffered(false);
  }, [offered, offerExported]);
  const choose = (id: string) => {
    setCodeId(id);
    if (exported.some((c) => c.id === id)) setConfirmed((given) => (given === NEXT_CHOSEN || given === id ? id : ''));
  };
  const tickets = offerExported ? [...free, ...exported] : free;
  const [email, setEmail] = useState('');
  const { busy: sending, run } = useSingleFlight();
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  // Invitations whose answer was lost: the guest may have that ticket, so no other one goes to the same address instead.
  const [unsure, setUnsure] = useState<{ id: string; code: string; email: string }[]>([]);
  useEffect(() => {
    const read = (id: string) => codes.find((c) => c.id === id);
    const known = unsure.find(({ id }) => !read(id) || !isShareableTicket(read(id)!));
    if (!known) return;
    const arrived = read(known.id)?.assignedContact?.toLowerCase() === known.email;
    setUnsure((all) => all.filter((u) => u !== known));
    setEmail((typed) => (typed.trim().toLowerCase() === known.email ? '' : typed));
    setResult({
      ok: arrived,
      text: arrived
        ? `Invitation for ticket ${known.code} sent to ${known.email}.`
        : `Ticket ${known.code} is no longer free. Look for it in the list of tickets before you email this guest again.`,
    });
  }, [unsure, codes]);

  const ticket = tickets.find((c) => c.id === codeId) ?? tickets[0];
  // An export running right now holds the tickets: emailing waits for it.
  const exporting = (lock?.holder ?? null) !== null && lock?.holder !== 'invite';
  const allowed = !!ticket && (!isExported(ticket) || confirmed === ticket.id);
  const instead = unsure.find((u) => u.email === email.trim().toLowerCase() && u.id !== ticket?.id);
  // One guest, one gift is the rule, not a must: the host may mean another gift, so it is said and not refused. All this page
  // knows is that a ticket was asked to go to that address, not whether it arrived, nor whether its gift is still there.
  const typed = email.trim().toLowerCase();
  const second = !!ticket && !instead && !sending && !!typed && codes.some((c) => c.id !== ticket.id && c.assignedContact?.trim().toLowerCase() === typed);
  const canSend = allowed && !instead && isEmail(email) && !sending && !exporting;
  const emailHint = incompleteEmailHint(email, 'guest@example.com');

  const send = () =>
    run(async () => {
      if (!ticket) return;
      if (lock && !lock.acquire('invite')) return;
      setResult(null);
      const to = email.trim().toLowerCase();
      const settled = () => setUnsure((all) => all.filter((u) => u.id !== ticket.id || u.email !== to));
      try {
        // allowExported only for a ticket that was exported: a free one never needs (or carries) it.
        await sendTicketInvite(eventId, { email: email.trim(), codeId: ticket.id, ...(isExported(ticket) ? { allowExported: true } : {}) });
        setUnsure((all) => all.filter((u) => u.id !== ticket.id)); // it is this guest's now, whoever was tried before
        setResult({ ok: true, text: `Invitation for ticket ${ticket.code} sent to ${email.trim()}.` });
        setEmail('');
        setOffered(false); // each exported ticket needs its own confirmation
        setConfirmed('');
        onSent({ codeId: ticket.id, email: email.trim() });
      } catch (err) {
        if (WENT_ELSEWHERE.includes(errorCode(err) ?? '')) settled();
        if (errorCode(err) === 'ticket_already_exported') {
          setRefused((before) => [...before, ticket.id]);
          setResult({ ok: false, text: ALREADY_EXPORTED });
          const readAgain = await onStale?.();
          setResult({
            ok: false,
            text: `${ALREADY_EXPORTED} ${readAgain ? 'The list of tickets has been refreshed.' : 'The list of tickets could not be refreshed. Reload the page before you email another one.'}`,
          });
        } else if (isRefusal(err)) {
          setResult({ ok: false, text: errorText(err) });
        } else {
          setCodeId(ticket.id);
          settled();
          setUnsure((all) => [...all, { id: ticket.id, code: ticket.code, email: to }]);
          setResult({
            ok: false,
            text: `${errorText(err)} Ticket ${ticket.code} may have been emailed all the same. You can send it to this address again: the guest gets it only once.`,
          });
        }
      } finally {
        lock?.release();
      }
    });

  return (
    <section className="st-panel st-card space-y-3">
      <div className="st-label">EMAIL A TICKET</div>
      {exported.length > 0 && (
        <div className="space-y-2">
          {free.length === 0 ? (
            <p data-testid="invite-only-exported" className="text-sm text-slate-600 dark:text-slate-400">
              Every ticket left was already exported (downloaded or in a CSV), so it may already be in someone&apos;s hands.
            </p>
          ) : (
            <p data-testid="invite-exported-note" className="text-sm text-slate-600 dark:text-slate-400">
              Some tickets were already exported (downloaded or in a CSV), so they may already be in someone&apos;s hands. They are offered
              only if you confirm below.
            </p>
          )}
          <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              data-testid="invite-allow-exported"
              checked={offerExported && allowed}
              disabled={sending}
              onChange={(e) => allow(e.target.checked)}
              className="mt-0.5"
            />
            Email a ticket I already exported. I have not given it to anyone.
          </label>
        </div>
      )}
      {noGift && tickets.length > 0 && (
        <p data-testid="invite-no-gift" className="text-sm text-amber-700 dark:text-amber-300">
          {noGift.now} {noGift.invitation}
        </p>
      )}
      {tickets.length === 0 ? (
        <div className="space-y-2">
          {exported.length === 0 && (
            <p data-testid="invite-none-left" className="text-sm text-slate-600 dark:text-slate-400">
              {codes.length === 0
                ? 'There are no tickets to email yet. Choose Generate Codes first.'
                : 'Every ticket has already been emailed to a guest, used or held for a saved spot, so none is left to send.'}
              {noGift ? ` ${noGift.now} ${noGift.newTicket}` : codes.length > 0 && ' Generate more tickets to invite someone else.'}
            </p>
          )}
          <button type="button" data-testid="invite-send" disabled className="st-btn st-primary">
            Send invite
          </button>
        </div>
      ) : (
        <form
          className="grid gap-2 sm:grid-cols-[auto_1fr_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSend) send();
          }}
        >
          <label className="text-xs text-slate-500">
            Ticket
            <select
              data-testid="invite-ticket-select"
              value={ticket?.id ?? ''}
              disabled={sending}
              onChange={(e) => choose(e.target.value)}
              className="st-input mt-1 font-mono"
            >
              {tickets.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs text-slate-500">
            Guest email
            <input
              type="email"
              data-testid="invite-email-input"
              value={email}
              readOnly={sending}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="guest@example.com"
              aria-invalid={emailHint ? true : undefined}
              aria-describedby={emailHint ? 'invite-email-hint' : undefined}
              autoComplete="off"
              className="st-input mt-1"
            />
          </label>
          <button
            type="submit"
            data-testid="invite-send"
            disabled={!canSend}
            className="st-btn st-primary"
          >
            {sending ? 'Sending…' : 'Send invite'}
          </button>
        </form>
      )}
      {emailHint && (
        <p id="invite-email-hint" data-testid="invite-email-hint" className="text-xs text-red-700 dark:text-red-300">
          {emailHint}
        </p>
      )}
      {ticket && !allowed && !sending && (
        <p data-testid="invite-needs-yes" className="text-xs text-red-700 dark:text-red-300">
          Ticket {ticket.code} was already exported. If you have not given it to anyone, tick the box above to send it.
        </p>
      )}
      {/* Always there, so that a screen reader hears what appears in it. */}
      <div aria-live="polite" className={second ? undefined : 'sr-only'}>
        {second && (
          <p data-testid="invite-second-ticket" className="text-xs text-amber-700 dark:text-amber-300">
            This address is already listed on another ticket for this event. Send this one only if you intend another gift.
          </p>
        )}
      </div>
      {instead && !sending && (
        <p data-testid="invite-unsure" className="text-xs text-red-700 dark:text-red-300">
          Ticket {instead.code} may already have been emailed to this address. Choose that ticket to send it again, or reload the page.
        </p>
      )}
      <p className="text-xs text-slate-500">The email links to that ticket. Sending it reserves nothing and moves no funds.</p>
      {result && (
        <p
          role={result.ok ? 'status' : 'alert'}
          className={`text-sm ${result.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}
        >
          {result.text}
        </p>
      )}
    </section>
  );
}
