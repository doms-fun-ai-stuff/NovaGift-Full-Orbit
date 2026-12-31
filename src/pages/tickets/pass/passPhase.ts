import type { GuestEvent, GuestView } from '@/api/tickets';
import { instant, venueDates } from '../../../../server/src/shared/eventTime';

export type PassPhase = 'unavailable' | 'closed' | 'entered' | 'event-day' | 'confirmed';

function day(dates: Intl.DateTimeFormat, at: number) {
  const parts = dates.formatToParts(at);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return part('year') * 10000 + part('month') * 100 + part('day');
}

const HALF_DAY = 12 * 60 * 60 * 1000;

/** A display rule only. Admission is always decided at the door. */
export function passPhase(
  event: Pick<GuestEvent, 'startsAt' | 'endsAt' | 'status' | 'timeZone'> | undefined,
  guest: GuestView | undefined,
  serverNow: number
): PassPhase {
  if (
    !event ||
    guest?.status !== 'CONFIRMED' ||
    (event.status !== 'OPEN' && event.status !== 'CLOSED') ||
    (guest.checkedInAt != null && !Number.isFinite(instant(guest.checkedInAt))) ||
    !Number.isFinite(serverNow)
  )
    return 'unavailable';
  const start = instant(event.startsAt);
  const end = instant(event.endsAt);
  const dates = venueDates(event.timeZone);
  if (!dates || !(start < end)) return 'unavailable';
  if (event.status === 'CLOSED' || serverNow >= end) return 'closed';
  if (guest.checkedInAt) return 'entered';
  if (!guest.code?.trim()) return 'unavailable';
  return serverNow >= start - HALF_DAY || day(dates, serverNow) >= day(dates, start)
    ? 'event-day'
    : 'confirmed';
}

export function canShowTicket(phase: PassPhase) {
  return phase === 'confirmed' || phase === 'event-day';
}

/** Find the first transition within the next local tick. Search instants only
 * when the venue date actually changes, so even a skipped midnight works. */
export function nextBoundary(event: GuestEvent, now: number, until: number) {
  const start = instant(event.startsAt);
  const end = instant(event.endsAt);
  if (!(start < end) || event.status !== 'OPEN' || now >= end) return Infinity;
  const dates = venueDates(event.timeZone);
  if (!dates) return Infinity;
  let next = Math.min(...[instant(event.rsvpUntil), start, end].filter((at) => at > now));
  const target = day(dates, start);
  if (now < start - HALF_DAY && day(dates, now) < target) {
    next = Math.min(next, start - HALF_DAY);
    if (day(dates, until) >= target) {
      let low = Math.floor(now);
      let high = Math.ceil(until);
      while (high - low > 1) {
        const mid = Math.floor((low + high) / 2);
        if (day(dates, mid) < target) low = mid;
        else high = mid;
      }
      next = Math.min(next, high);
    }
  }
  return next;
}
