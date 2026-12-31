import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';

/** A wall-clock date (YYYY-MM-DD) and time (HH:mm), as a host types it. */
export type LocalDateTime = { date: string; time: string };

const HOUR_MS = 60 * 60 * 1000;

/** The timezone event times are entered in: this device's IANA zone. */
export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** An instant as the wall-clock date and time in `timeZone`, to the minute. */
export function toLocalDateTime(instant: Date, timeZone: string): LocalDateTime {
  return {
    date: formatInTimeZone(instant, timeZone, 'yyyy-MM-dd'),
    time: formatInTimeZone(instant, timeZone, 'HH:mm'),
  };
}

/**
 * The instant a wall-clock time in `timeZone` names, using the same conversion
 * as the API (date-fns-tz). Null when the input is incomplete or names a time
 * that does not exist there (skipped by a daylight-saving change).
 */
export function toInstant(local: LocalDateTime, timeZone: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(local.date) || !/^\d{2}:\d{2}$/.test(local.time)) return null;
  const instant = fromZonedTime(`${local.date}T${local.time}:00`, timeZone);
  if (Number.isNaN(instant.getTime())) return null;
  const roundTrip = toLocalDateTime(instant, timeZone);
  return roundTrip.date === local.date && roundTrip.time === local.time ? instant : null;
}

/** A new event starts now and, unless told otherwise, ends an hour later, in the host's timezone. */
export function defaultSchedule(
  now: Date,
  timeZone: string,
  durationMs = HOUR_MS,
): { start: LocalDateTime; end: LocalDateTime } {
  return { start: toLocalDateTime(now, timeZone), end: toLocalDateTime(new Date(now.getTime() + durationMs), timeZone) };
}

/** Why a start/end pair cannot be used, in plain words, or null when it is fine. */
export function scheduleProblem(start: LocalDateTime, end: LocalDateTime, timeZone: string): string | null {
  const from = toInstant(start, timeZone);
  const to = toInstant(end, timeZone);
  if (!from || !to) {
    const which = !from ? 'start' : 'end';
    return `Enter a valid ${which} date and time. Times skipped by a clock change in ${timeZone} cannot be used.`;
  }
  return to > from ? null : 'The event must end after it starts.';
}
