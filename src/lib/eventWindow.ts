import { formatInTimeZone } from 'date-fns-tz';
import type { ProjectStatus } from '@/api/projects.api';
import { deviceTimeZone } from './eventTime';

/**
 * Where a QR event stands for guests, from its status and its dates:
 * upcoming (active, before the start), open (claims accepted), closed (active,
 * but past the end time and its grace period, so new claims are refused) or ended.
 */
export type WindowState = 'draft' | 'upcoming' | 'open' | 'closed' | 'ended';

export function eventWindow(
  status: ProjectStatus,
  event: { startAt?: string; endAt?: string; graceMinutes?: number | null } | null | undefined,
  now: number,
): WindowState {
  if (status === 'ENDED') return 'ended';
  if (status !== 'ACTIVE') return 'draft';
  const start = event?.startAt ? Date.parse(event.startAt) : NaN;
  const end = event?.endAt ? Date.parse(event.endAt) + (event.graceMinutes ?? 0) * 60_000 : NaN;
  if (!Number.isNaN(start) && now < start) return 'upcoming';
  if (!Number.isNaN(end) && now > end) return 'closed';
  return 'open';
}

/**
 * Whether the event's end time has passed, by the server's last reading or by this device's clock. From then on no
 * guest is invited and no ticket is made; the grace period is for tickets that are already out.
 */
export function pastEndTime(event: { endAt?: string } | null | undefined, now: number, server?: ServerWindow | null): boolean {
  return (!!server && ['grace', 'redemption-only', 'ended'].includes(server.status)) || now > Date.parse(event?.endAt ?? '');
}

/**
 * Whether the last claim is over by the event's times alone, its grace period included, whatever its status: an event
 * that was never activated is past it too. By the server's last reading or by this device's clock, as above.
 */
export function pastLastClaim(event: WindowEvent, now: number, server?: ServerWindow | null): boolean {
  return (!!server && ['redemption-only', 'ended'].includes(server.status)) || eventWindow('ACTIVE', event, now) === 'closed';
}

/** An instant in the viewer's own zone, with the zone named (never a raw UTC timestamp). */
export function formatLocalInstant(instant: string | number | Date, timeZone = deviceTimeZone()): string {
  return `${formatInTimeZone(new Date(instant), timeZone, 'MMM d, yyyy, HH:mm')} (${timeZone})`;
}

type WindowEvent = {
  startAt?: string;
  endAt?: string;
  graceMinutes?: number | null;
  redemptionEndsAt?: string | null;
  redemptionMode?: string | null;
} | null | undefined;

const HOST_ENDED = 'The host ended this event. No new claims are accepted, and unclaimed tickets are closed.';

/** GET /api/qr/projects/:id windowStatus: messages carry no time; endsAt is the instant to show. */
export type ServerWindow = {
  status: 'upcoming' | 'active' | 'grace' | 'redemption-only' | 'ended';
  message?: string;
  endsAt?: string;
  endedByHost?: boolean;
};

/** What the host's page says about the window: one short label (badge and header) and one sentence. */
export type WindowSummary = { state: WindowState | 'grace'; label: string; message: string };

/**
 * The event window for the host, from the project's status and the event's
 * times: an event the host ended reads as ended whatever its end time, and
 * an active event past its end (and grace) reads as closed for new claims.
 * Times are given in the viewer's zone, with the zone named.
 */
export function windowSummary(
  status: ProjectStatus,
  event: WindowEvent,
  now: number,
  timeZone = deviceTimeZone(),
  server?: ServerWindow | null,
): WindowSummary {
  const at = (instant: string | number) => formatLocalInstant(instant, timeZone);
  // The server's window (it knows the grace and redemption rules) is used when given; its message has
  // no timestamp, and its endsAt is shown here in the viewer's zone. The host's End always reads as
  // ended, and a snapshot taken before the end time never keeps a closed event looking open.
  const local = eventWindow(status, event, now);
  const stale = local === 'closed' && server && server.status !== 'redemption-only' && server.status !== 'ended';
  if (server && status === 'ACTIVE' && !stale) {
    const endsAt = server.endsAt ? at(server.endsAt) : null;
    switch (server.status) {
      case 'upcoming':
        return { state: 'upcoming', label: 'Upcoming', message: endsAt ? `Opens for claims at ${endsAt}.` : 'Not open for claims yet.' };
      case 'active':
        return { state: 'open', label: 'Open', message: endsAt ? `Open for claims until ${endsAt}.` : 'Open for claims.' };
      case 'grace':
        return { state: 'grace', label: 'Grace period', message: endsAt ? `The event time is over; claims are accepted until ${endsAt}.` : 'The event time is over; claims are still accepted for a short while.' };
      case 'redemption-only':
        return {
          state: 'closed',
          label: 'Closed for new claims',
          message: `Closed for new ticket claims.${endsAt ? ` Saved spots can still be redeemed until ${endsAt}.` : ''} End the event to settle it.`,
        };
      case 'ended':
        if (server.endedByHost) return { state: 'ended', label: 'Ended', message: HOST_ENDED };
        return { state: 'closed', label: 'Closed for new claims', message: 'Closed for new claims. End the event to settle it.' };
    }
  }
  const state = local;
  const end = event?.endAt ? Date.parse(event.endAt) : NaN;
  const grace = event?.graceMinutes ?? 0;
  switch (state) {
    case 'ended':
      return { state, label: 'Ended', message: HOST_ENDED };
    case 'draft':
      if (event?.startAt && event.endAt && pastLastClaim(event, now, server)) {
        return {
          state,
          label: 'Never activated',
          message: `Scheduled from ${at(event.startAt)} to ${at(event.endAt)}. It was never activated, and its end time has passed.`,
        };
      }
      return {
        state,
        label: 'Not open yet',
        message: event?.startAt && event.endAt
          ? `Scheduled from ${at(event.startAt)} to ${at(event.endAt)}. Guests can claim once the event is activated.`
          : 'Guests can claim once the event is activated.',
      };
    case 'upcoming':
      return { state, label: 'Upcoming', message: `Opens for claims at ${at(event?.startAt as string)}.` };
    case 'open':
      if (!Number.isNaN(end) && now > end) {
        return { state: 'grace', label: 'Grace period', message: `The event ended at ${at(end)}; claims are accepted until ${at(end + grace * 60_000)}.` };
      }
      return {
        state,
        label: 'Open',
        message: Number.isNaN(end)
          ? 'Open for claims.'
          : `Open for claims until ${at(end)}${grace > 0 ? `, then ${grace} minutes of grace` : ''}.`,
      };
    case 'closed': {
      const redeemUntil = event?.redemptionEndsAt ? Date.parse(event.redemptionEndsAt) : NaN;
      const passes =
        event?.redemptionMode === 'DURING_EVENT_AND_AFTER' && redeemUntil > now
          ? ` Saved spots can still be redeemed until ${at(redeemUntil)}.`
          : '';
      return {
        state,
        label: 'Closed for new claims',
        message: `Closed for new ticket claims since ${at(end + grace * 60_000)}.${passes} End the event to settle it.`,
      };
    }
  }
}
