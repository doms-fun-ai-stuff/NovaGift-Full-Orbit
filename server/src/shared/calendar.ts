import sha256 from 'crypto-js/sha256.js';
import { instant, venueDates } from './eventTime.js';

type CalendarEvent = {
  name: string;
  venue: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
};

export const removeCalendarEntry =
  'If the event is in your calendar, remove it there. NovaGift can’t do that for you.';

const details =
  'Open the tab where you saved your ticket or use your NovaGift invitation to request a new link while the event is open.';
const bytes = new TextEncoder();

// A title or venue may itself contain a pasted link, session, entry code,
// Stellar address or email. Refuse the whole export instead of editing it.
function publicText(value: string) {
  const text = value.replace(/\s+/gu, ' ').trim();
  if (/[\p{Cc}\p{Cs}]/u.test(text) || /\S+@\S+|https?:\/\/|www\.|mailto:|\/ticket[?#]/i.test(text))
    return null;
  if (
    /(?:^|[^\w-])(?:[\w-]{43}|NGT1[\w-]{43}|[SGCM][A-Z2-7]{55}|eyJ[\w-]+\.[\w-]+\.[\w-]+)(?![\w-])/i.test(
      text
    )
  )
    return null;
  return text;
}

function utc(at: number) {
  return new Date(at)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
}

/** Construct a fresh allowlist. In particular, never spread an API response
 * into an export or derive its UID from a holder or collectible edition. */
export function calendarData(event: CalendarEvent) {
  const name = publicText(event.name);
  const venue = publicText(event.venue);
  const start = instant(event.startsAt);
  const end = instant(event.endsAt);
  const { timeZone } = event;
  if (!name || !venue || !(start < end) || !venueDates(timeZone)) return null;
  const startUtc = utc(start);
  const endUtc = utc(end);
  if (startUtc === endUtc) return null;
  return Object.freeze({ name, venue, startUtc, endUtc, timeZone });
}

type CalendarData = NonNullable<ReturnType<typeof calendarData>>;

export function googleCalendarUrl(data: CalendarData): string | null {
  const query = new URLSearchParams({
    action: 'TEMPLATE',
    dates: data.startUtc + '/' + data.endUtc,
    stz: data.timeZone,
    etz: data.timeZone,
    details,
    location: data.venue,
    text: data.name,
  });
  const url = 'https://calendar.google.com/calendar/r/eventedit?' + query;
  return bytes.encode(url).length <= 2048 ? url : null;
}

function escape(value: string) {
  return value.replace(/([\\,;])/g, '\\$1');
}

/** RFC 5545 counts octets, including the space that starts a continuation. */
function fold(line: string) {
  let result = '';
  let width = 0;
  for (const char of line) {
    const size = bytes.encode(char).length;
    if (width + size > 75) {
      result += '\r\n ';
      width = 1;
    }
    result += char;
    width += size;
  }
  return result;
}

export function toIcs(data: CalendarData, serverTime: string | number) {
  const at = typeof serverTime === 'number' ? serverTime : instant(serverTime);
  if (!Number.isFinite(at)) throw new Error('A server time is required.');
  const { name, venue, startUtc, endUtc, timeZone } = data;
  const uid = sha256(JSON.stringify([name, venue, startUtc, endUtc, timeZone])).toString();
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//NovaGift//Pass Wallet//EN',
    'X-WR-TIMEZONE:' + timeZone,
    'BEGIN:VEVENT',
    'UID:' + uid,
    'DTSTAMP:' + utc(at),
    'DTSTART:' + startUtc,
    'DTEND:' + endUtc,
    'SUMMARY:' + escape(name),
    'LOCATION:' + escape(venue),
    'DESCRIPTION:' + escape(details),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n');
}
