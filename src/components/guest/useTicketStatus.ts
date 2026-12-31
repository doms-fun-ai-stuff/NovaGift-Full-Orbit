import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchTicket, type Ticket } from '@/api/guest.api';
import { ApiError } from '@/lib/api/errors';
import { readRetryAt, saveRetryAt, ticketOutcome, type TicketRecovery } from './ticketRecovery';
import {
  lateVenuePollDelay, receiptPollDelay, sincePollStart, TICKET_RECEIPT_POLL, useReceiptDeadline, VENUE_RECEIPT_POLL, venuePollDelay,
} from './receiptPolling';

function subscribe(listener: () => void) {
  document.addEventListener('visibilitychange', listener);
  window.addEventListener('pageshow', listener);
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    document.removeEventListener('visibilitychange', listener);
    window.removeEventListener('pageshow', listener);
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

const foreground = () => !document.hidden && navigator.onLine !== false;

type TicketRead = Ticket & { readAt: number };

/** The proof expires at 15 minutes. Leave a minute for the claim to arrive. */
export function needsFreshProof(ticket: TicketRead): boolean {
  const age = Date.now() - ticket.readAt;
  return !!ticket.ticketProof && (age < 0 || age >= 14 * 60_000);
}

/** A suspended tab may miss any number of ticks. Always compute from the deadline. */
export function useRetrySeconds(deadline: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!deadline) return;
    let timer: ReturnType<typeof setTimeout>;
    function update() {
      clearTimeout(timer);
      const current = Date.now();
      setNow(current);
      const remaining = deadline - current;
      if (remaining > 0 && !document.hidden) timer = setTimeout(update, remaining % 1000 || 1000);
    }
    update();
    const unsubscribe = subscribe(update);
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [deadline]);
  return Math.max(0, Math.ceil((deadline - Math.max(now, Date.now())) / 1000));
}

const retryTime = (error: unknown) => error instanceof ApiError ? error.retryAt ?? 0 : 0;

export function useTicketStatus(code: string, key: string, attempt: TicketRecovery, accepted: boolean) {
  const active = useSyncExternalStore(subscribe, foreground);
  const clock = useRef<number | null>(null);
  const proof = useRef<string | undefined>(undefined);
  const preflight = useRef<AbortController | null>(null);
  useEffect(() => {
    // An in-flight check can still finish, but must never start a claim after
    // leaving the page, switching away or losing the connection.
    const cancel = () => preflight.current?.abort();
    const unsubscribe = subscribe(cancel);
    return () => {
      unsubscribe();
      cancel();
    };
  }, []);
  // A throttled receipt read and a throttled claim have independent deadlines.
  const readKey = key + '.read';
  const [retryAt, setRetryAt] = useState(() => readRetryAt(readKey));
  const checkWait = useRetrySeconds(retryAt);

  function awaiting(ticket: TicketRead | undefined, error: unknown) {
    if (!ticket) {
      return !!code && (!(error instanceof ApiError) || error.isNetworkError || error.status === 429 || (error.status ?? 500) >= 500);
    }
    const outcome = ticketOutcome(key, attempt, accepted, ticket, ticket.readAt);
    if (outcome === 'checking' || outcome === 'accepted') return true;
    if (outcome === 'other') return false;
    // Only a confirmed payout is final: one that could not be confirmed changes if the host retries it.
    return ticket.status === 'USED' && !!ticket.payout && ticket.payout.status !== 'confirmed';
  }

  // Older servers offered public receipt polling without a verified ticket.
  const legacyReceipt = (ticket?: Ticket) =>
    ticket?.status === 'USED' && !ticket.ticketProof && ticket.usdcPayouts === undefined && !ticket.network;
  const query = useQuery({
    queryKey: ['qr-ticket', key],
    queryFn: async () => {
      try {
        const readAt = Date.now();
        const ticket = await fetchTicket(code, proof.current);
        if (!ticket?.status || typeof ticket.amount !== 'string') throw new Error('Could not read this ticket.');
        if (proof.current && ticket.active && !ticket.ticketProof) throw new Error('Could not verify this ticket.');
        proof.current = ticket.ticketProof;
        return { ...ticket, readAt };
      } catch (error) {
        const deadline = retryTime(error);
        if (deadline > Date.now()) {
          saveRetryAt(readKey, deadline);
          setRetryAt(deadline);
        }
        throw error;
      }
    },
    enabled: !!code && active && checkWait === 0,
    retry: false,
    gcTime: 0,
    staleTime: ({ state }) => {
      if (awaiting(state.data, state.error)) return 0;
      // Renew a 15-minute proof after a long absence, without polling an idle form.
      return state.data?.active && state.data.ticketProof ? 12 * 60_000 : Infinity;
    },
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: ({ state }) => {
      if (!active || !awaiting(state.data, state.error)) return false;
      const elapsed = sincePollStart(clock);
      const legacy = legacyReceipt(state.data);
      if (state.data?.payout?.status === 'failed') {
        return lateVenuePollDelay(elapsed, (legacy ? TICKET_RECEIPT_POLL : VENUE_RECEIPT_POLL).stopAfterMs);
      }
      return legacy ? receiptPollDelay(elapsed, TICKET_RECEIPT_POLL) : venuePollDelay(elapsed);
    },
  });
  const ticket = query.data;
  const outcome = ticketOutcome(key, attempt, accepted, ticket, ticket?.readAt ?? 0);
  const pending = awaiting(ticket, query.error);
  const schedule = legacyReceipt(ticket) ? TICKET_RECEIPT_POLL : VENUE_RECEIPT_POLL;
  const stopped = useReceiptDeadline(pending, clock, schedule);
  const check = () => {
    if (foreground() && Date.now() >= retryAt) void query.refetch({ cancelRefetch: false });
  };
  async function refreshForClaim() {
    if (!foreground() || Date.now() < retryAt) return;
    const guard = new AbortController();
    preflight.current = guard;
    // Reuse a visibility-triggered read if it is already in progress. A failed
    // refetch can still have cached data, so check the result before using it.
    const result = await query.refetch({ cancelRefetch: false });
    preflight.current = null;
    if (guard.signal.aborted || !foreground() || !result.isSuccess || needsFreshProof(result.data)) return;
    return result.data;
  }
  return { ticket, outcome, pending, stopped, check, checkWait, active, checking: query.isFetching, error: query.error, refreshForClaim };
}
