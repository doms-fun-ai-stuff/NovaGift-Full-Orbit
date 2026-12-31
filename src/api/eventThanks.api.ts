/**
 * A guest at an event thanks its host, once for each paid ticket.
 *
 * The right to do so is a key the server gives once, in the answer to the collection (a scan or a saved spot), to the
 * browser that collected. Like the personal reply key (thanks.api.ts) it stays in this browser's localStorage, under a
 * digest of what opens the page (the ticket's code, or the token of the saved spot's link), and travels only in an
 * Authorization header: never in an address, a body, a query key or a log. Nothing here can start a payment.
 */
import { requestJson } from './http';
import { sha256Hex, type ThanksReply } from './thanks.api';

const KEY = /^[\w-]{1,64}\.[0-9a-f]{64}$/;
const isKey = (value: unknown): value is string => typeof value === 'string' && KEY.test(value);

/** Where the key is kept. The digest gives the ticket's code or the link's token away to nobody who reads the name. */
export const eventReplyKeyName = (credential: string) => 'ng.event-reply.' + sha256Hex('novagift event reply key v1:' + credential);
type Kept = '' | '.sent' | '.skipped'; // the key itself, and what was done with it

// The thank-you is optional and the receipt is not: working out the name and using the storage never throw from here.
function read(credential: string, kept: Kept): string | null {
  try {
    return localStorage.getItem(eventReplyKeyName(credential) + kept);
  } catch {
    return null; // this browser shows the receipt only
  }
}
function keep(credential: string, kept: Kept, value: string): boolean {
  try {
    localStorage.setItem(eventReplyKeyName(credential) + kept, value);
    return true;
  } catch {
    return false;
  }
}

/** Keeps the key of a collection's answer. False when there was no usable key, or no storage. */
export const storeEventReplyKey = (credential: string, key: unknown): boolean =>
  !!credential && isKey(key) && keep(credential, '', key);

/** The key this browser holds for a ticket or a saved spot, or null: then it did not collect it, or the answer was lost. */
export function readEventReplyKey(credential: string): string | null {
  const key = credential ? read(credential, '') : null;
  return isKey(key) ? key : null;
}

/** The server does not accept this key: it goes. */
export function forgetEventReplyKey(credential: string): void {
  try {
    localStorage.removeItem(eventReplyKeyName(credential));
  } catch {
    // no storage: nothing was kept
  }
}

/** Notes when the thank-you was saved (never what it said), for a reload and for this browser's other tabs. */
export const noteEventReplySent = (credential: string, createdAt: string) => void keep(credential, '.sent', createdAt);
export const eventReplySentAt = (credential: string) => read(credential, '.sent');

/** The guest pressed Skip: nothing is created anywhere, and this browser does not offer it again. */
export const skipEventReply = (credential: string) => void keep(credential, '.skipped', '1');
export const eventReplySkipped = (credential: string) => read(credential, '.skipped') !== null;

/** True for a storage event about this ticket's key, or about what was done with it. */
export const isEventReplyChange = (event: StorageEvent, credential: string) =>
  event.key === null || event.key.startsWith(eventReplyKeyName(credential));

/** created: true only for the request that saved the note; false when one had been saved before. */
export type SentEventThanks = { reply: ThanksReply; created: boolean };

/** Sends the note. The first one stands: a repeat answers when that one was saved and changes nothing. */
export function sendEventThanks(key: string, text: string): Promise<SentEventThanks> {
  return requestJson<SentEventThanks>('/api/thanks/event', {
    method: 'POST',
    body: { text: text.trim() },
    headers: { Authorization: 'EventReply ' + key },
    signal: AbortSignal.timeout?.(15_000), // a stalled connection ends as an unclear failure
    referrerPolicy: 'no-referrer', // this page's address holds the ticket's code, or the token of the saved spot
  });
}
