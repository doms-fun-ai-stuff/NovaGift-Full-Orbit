import { formatInTimeZone } from 'date-fns-tz';
import type { TicketEventStatus } from '@/api/tickets';

/** "Sat 19 Dec 2026, 7:30 PM EST" in the venue's zone; the raw value if it cannot be read. */
export function formatInZone(iso: string, timeZone: string, pattern = 'EEE d MMM yyyy, h:mm a zzz'): string {
  try {
    return formatInTimeZone(new Date(iso), timeZone, pattern);
  } catch {
    return iso;
  }
}

/** The event's date and times as one line, with the end's date only when it differs. */
export function formatEventWhen(event: { startsAt: string; endsAt: string; timeZone: string }): string {
  const sameDay =
    formatInZone(event.startsAt, event.timeZone, 'yyyy-MM-dd') === formatInZone(event.endsAt, event.timeZone, 'yyyy-MM-dd');
  const changesOffset =
    formatInZone(event.startsAt, event.timeZone, 'xxx') !== formatInZone(event.endsAt, event.timeZone, 'xxx');
  const start = formatInZone(event.startsAt, event.timeZone, changesOffset ? 'EEE d MMM yyyy, h:mm a zzz (xxx)' : 'EEE d MMM yyyy, h:mm a');
  const end = formatInZone(event.endsAt, event.timeZone,
    (sameDay ? '' : 'EEE d MMM yyyy, ') + (changesOffset ? 'h:mm a zzz (xxx)' : 'h:mm a zzz'));
  return `${start} – ${end}`;
}

export type EventPhase = 'upcoming' | 'live' | 'ended' | 'cancelled' | 'closed';

/** A label for the event's state; the server's status always wins over this device's clock. */
export function eventPhase(event: { status: TicketEventStatus; startsAt: string; endsAt: string }, now = Date.now()): EventPhase {
  if (event.status === 'CANCELLED') return 'cancelled';
  if (event.status === 'CLOSED') return 'closed';
  if (now >= Date.parse(event.endsAt)) return 'ended';
  if (now >= Date.parse(event.startsAt)) return 'live';
  return 'upcoming';
}

/** True when a host call was refused because the Studio session ended. */
export function isSessionEnded(error: unknown): boolean {
  const e = error as { code?: string; status?: number } | null;
  return e?.code === 'AUTH_REQUIRED' || e?.status === 401;
}
