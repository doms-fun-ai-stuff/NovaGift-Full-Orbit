/**
 * Dates as people read them: with the time and the time zone whenever the
 * moment is close enough for the hour to matter.
 */
const DAY_MS = 24 * 60 * 60 * 1000;

const DATE: Intl.DateTimeFormatOptions = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
const DATE_TIME: Intl.DateTimeFormatOptions = { ...DATE, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' };

/** "Saturday, December 19, 2026 at 3:30 PM EST": always with the time and zone. */
export function formatDateTime(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleString('en-US', { ...DATE_TIME, timeZone });
}

/**
 * An expiry: the date alone when it is more than 48 hours away (or ago), and
 * the date, time and zone when it is within 48 hours (a 30-minute gift link
 * must say when it stops working, not just which day).
 */
export function formatExpiry(iso: string, now: number = Date.now(), timeZone?: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  return Math.abs(at - now) <= 2 * DAY_MS ? formatDateTime(iso, timeZone) : new Date(iso).toLocaleDateString('en-US', { ...DATE, timeZone });
}

/** Text that ends a sentence, with one full stop: a time can bring its own ("1:56:03 p.m." in Canadian English). */
export const withStop = (text: string): string => (text.endsWith('.') ? text : `${text}.`);

const RECEIPT_MS = 30_000;
/**
 * For how long a receipt of what was read at `from` may say that the gift is held or on its way: half a minute,
 * and never past the expiry it shows.
 */
export function receiptFreshMs(expiresAt: string | null | undefined, from: number): number {
  const left = expiresAt ? Date.parse(expiresAt) - from : NaN;
  return Number.isNaN(left) ? RECEIPT_MS : Math.max(0, Math.min(RECEIPT_MS, left));
}
