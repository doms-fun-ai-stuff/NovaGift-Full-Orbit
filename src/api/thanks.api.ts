/**
 * Private thank-you notes.
 *
 * Recipient calls prove authority with the reply key alone: the server returns it once, in the
 * redemption answer, to the browser that redeemed. It travels only in an Authorization header
 * (scheme GiftReply) and is kept only in this browser's localStorage, under a digest of the email
 * credential. The email credential itself is never sent to a thank-you route, and neither it nor
 * the key goes into a URL, a query key, a body, telemetry or a log. These calls carry no wallet
 * session. Sender calls use the signed-in wallet session only. Nothing in this module can start
 * a payment or a wallet prompt.
 */
import { ApiError } from '@/lib/api/errors';
import { requestJson } from './http';

export const NOTE_LIMIT = 240;
export const PRESET_NOTES = ['You made my day 💙', 'That was so thoughtful'] as const;

/** The saved text is never returned on the recipient side: only when it was saved. */
export type ThanksReply = { createdAt: string };
export type GiftThanks = { senderName: string | null; reply: ThanksReply | null };
/**
 * The answer to Send. `created` (contract addendum, section 6) is true only for the request that
 * stored the note and false when a note already existed; null when the server did not say (unknown).
 */
export type SentGiftThanks = GiftThanks & { created: boolean | null };

export type ThankYouGift = { projectId: string; amount: string; assetCode: string; presentation: unknown };
/** From a guest at an event: which ticket it answers, and where the host had emailed that ticket (nobody proved a name). */
export type ThankYouEvent = { name: string; ticketNumber: number; emailedTo: string | null };
export type ThankYouDetail = {
  text: string;
  /** Who a personal gift went to; an event's thank-you has `event` instead. */
  recipientLabel?: string;
  event?: ThankYouEvent;
  createdAt: string;
  read: true;
  /** Addendum: may be missing (an older server) or null. */
  gift?: ThankYouGift | null;
};

/** Length as the server counts it: Unicode code points of the trimmed text. */
export function noteLength(text: string): number {
  return Array.from(text.trim()).length;
}

/** Why this note cannot be sent, or null when it can: 1 to 240 code points, no NUL, no unpaired surrogates. */
export function noteProblem(text: string): string | null {
  const points = Array.from(text.trim());
  if (points.length === 0) return 'Write a few words first.';
  if (points.length > NOTE_LIMIT) return `Keep it to ${NOTE_LIMIT} characters or fewer.`;
  // Array.from splits by code point, so a surrogate left on its own is an unpaired one.
  const unsendable = points.some((ch) => ch === '\u0000' || (ch.length === 1 && ch >= '\uD800' && ch <= '\uDFFF'));
  return unsendable ? 'This note has a character that cannot be sent. Remove it and try again.' : null;
}

// --- The reply key ---------------------------------------------------------------------------

const REPLY_KEY = /^[0-9a-f]{64}$/;
const isReplyKey = (value: unknown): value is string => typeof value === 'string' && REPLY_KEY.test(value);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
// SHA-256's constants: the fractional parts of the square and cube roots of the first primes.
const H0: number[] = [];
const K: number[] = [];
for (let n = 2; K.length < 64; n += 1) {
  let prime = true;
  for (let d = 2; d * d <= n; d += 1) if (n % d === 0) prime = false;
  if (!prime) continue;
  const fraction = (x: number) => ((x - Math.floor(x)) * 0x100000000) | 0;
  if (H0.length < 8) H0.push(fraction(Math.sqrt(n)));
  K.push(fraction(Math.cbrt(n)));
}

/**
 * SHA-256 of a text (as UTF-8), in lowercase hex. Written out here because the browser's own
 * (crypto.subtle) is asynchronous and missing on a page opened over plain http, such as a phone
 * reaching the rig on the local network; the storage name must be known before the first render.
 */
export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bytes.length / 0x20000000));
  view.setUint32(padded.length - 4, (bytes.length << 3) >>> 0);
  const h = [...H0];
  const w = new Int32Array(64);
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getInt32(block + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const x = w[i - 15];
      const y = w[i - 2];
      w[i] = (w[i - 16] + (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) + w[i - 7] + (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10))) | 0;
    }
    let [a, b, c, d, e, f, g, last] = h;
    for (let i = 0; i < 64; i += 1) {
      const t1 = (last + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      last = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, last].forEach((value, i) => {
      h[i] = (h[i] + value) | 0;
    });
  }
  return h.map((value) => (value >>> 0).toString(16).padStart(8, '0')).join('');
}

/**
 * Where this gift's reply key lives in localStorage: a digest of the email credential, so the
 * name gives the credential away to nobody. The prefix inside the digest keeps the name different
 * from any digest of the bare credential kept elsewhere.
 */
export function replyKeyName(credential: string): string {
  return `ng.reply.${sha256Hex(`novagift reply key v1:${credential}`)}`;
}
const sentName = (credential: string) => `${replyKeyName(credential)}.sent`;
const refusedName = (credential: string) => `${replyKeyName(credential)}.refused`;

/** Keeps the key from the redeem answer in this browser. False when there was no usable key or no storage. */
export function storeReplyKey(credential: string, key: unknown): boolean {
  if (!credential || !isReplyKey(key)) return false;
  try {
    localStorage.setItem(replyKeyName(credential), key);
    localStorage.removeItem(refusedName(credential));
    return true;
  } catch {
    return false; // no storage: this browser shows the receipt only
  }
}

/** The reply key this browser holds for the gift link, or null (the link was redeemed elsewhere, or the answer was lost). */
export function readReplyKey(credential: string): string | null {
  if (!credential) return null;
  try {
    const stored = localStorage.getItem(replyKeyName(credential));
    return isReplyKey(stored) ? stored : null;
  } catch {
    return null;
  }
}

/** Removes the key (the server answered 401 for it) and the note that a reply was sent with it. */
export function forgetReplyKey(credential: string): void {
  try {
    localStorage.removeItem(replyKeyName(credential));
    localStorage.removeItem(sentName(credential));
  } catch {
    // no storage: nothing was kept
  }
}

/**
 * The server answered 401 for `refused`: that key goes, with the note that a reply was sent with it, and the fact
 * that it was refused is kept. Only that key: an answer that arrives late, after another key was stored for the
 * same gift link, removes nothing (false). Called for every 401, whether or not the page still wants the answer.
 */
export function forgetRefusedReplyKey(credential: string, refused: string): boolean {
  if (!credential) return false;
  try {
    const stored = localStorage.getItem(replyKeyName(credential));
    if (stored !== null && stored !== refused) return false;
  } catch {
    // no storage: nothing is kept, so there is nothing newer to protect
  }
  forgetReplyKey(credential);
  noteReplyRefused(credential);
  return true;
}

/**
 * Notes that the server refused this browser's key for the gift link (the fact alone: no key, no words). This is
 * the browser that collected the gift, so it is never told that a thank-you is sent "from the browser that collected".
 */
export function noteReplyRefused(credential: string): void {
  try {
    localStorage.setItem(refusedName(credential), '1');
  } catch {
    // no storage: nothing was kept, the key included
  }
}

/** True when this browser held a key for the gift link and the server refused it. */
export function replyRefused(credential: string): boolean {
  try {
    return !!credential && localStorage.getItem(refusedName(credential)) !== null;
  } catch {
    return false;
  }
}

/**
 * Notes, for this browser's other tabs, that a reply was saved with this key (when, never what).
 * A second tab still writing its own note then says the truth instead of sending a note that
 * would not be the one saved.
 */
export function noteReplySent(credential: string, createdAt: string): void {
  try {
    localStorage.setItem(sentName(credential), createdAt);
  } catch {
    // no storage: the other tab learns it from the server when it sends
  }
}

/** When a tab of this browser saved a reply for this gift link, or null. */
export function replySentAt(credential: string): string | null {
  try {
    return localStorage.getItem(sentName(credential));
  } catch {
    return null;
  }
}

/** True for a storage event that is about this gift link's reply key or its sent note. */
export function isReplyStorageEvent(event: StorageEvent, credential: string): boolean {
  return event.key === null || event.key === replyKeyName(credential) || event.key === sentName(credential) || event.key === refusedName(credential);
}

// --- The recipient calls ---------------------------------------------------------------------

const giftPath = (payoutId: string) => `/api/thanks/gifts/${encodeURIComponent(payoutId)}`;
/** Refuses anything that is not a reply key before a request exists, so the email credential cannot be sent by mistake. */
function replyAuth(replyKey: string) {
  if (!isReplyKey(replyKey)) throw new ApiError({ message: 'A thank-you needs the reply key from the redemption.' });
  return { Authorization: `GiftReply ${replyKey}` };
}
// A stalled connection ends as an unclear failure, which the caller resolves by reading the saved reply.
const bounded = () => AbortSignal.timeout?.(15_000);
// These requests are made from the page of the emailed link, whose address holds the email credential. The browser
// must not put that address in a Referer header on them (review T5), whatever the document's own policy is.
const NO_REFERRER = { referrerPolicy: 'no-referrer' } as const;

/** Whether this gift can take a thank-you, and when the reply already saved for it was saved (if any). */
export async function fetchGiftThanks(payoutId: string, replyKey: string): Promise<GiftThanks> {
  return requestJson<GiftThanks>(giftPath(payoutId), { headers: replyAuth(replyKey), signal: bounded(), ...NO_REFERRER });
}

/** Saves the note. First write wins: a repeat returns the original reply's time and changes nothing. */
export async function sendGiftThanks(payoutId: string, replyKey: string, text: string): Promise<SentGiftThanks> {
  const answer = await requestJson<GiftThanks & { created?: unknown }>(giftPath(payoutId), {
    method: 'POST',
    body: { text: text.trim() },
    headers: replyAuth(replyKey),
    signal: bounded(),
    ...NO_REFERRER,
  });
  return { senderName: answer.senderName, reply: answer.reply, created: typeof answer.created === 'boolean' ? answer.created : null };
}

/**
 * Opens a thank-you for the wallet that sent the gift; the server marks that notification read. Sent through the
 * authenticated request layer: a 401 ends the exact session it was sent with, for the whole tab (review T2).
 */
export function openThankYou(notificationId: string, signal?: AbortSignal): Promise<ThankYouDetail> {
  return requestJson<ThankYouDetail>(`/api/thanks/notifications/${encodeURIComponent(notificationId)}/open`, {
    method: 'POST',
    body: {},
    auth: true,
    signal,
  });
}

/** The bell's thank-you item. Typed loosely so the notifications hook needs no change. */
export function isThankYou(notification: { type: string }): boolean {
  return notification.type === 'thank_you';
}

export type ThanksFailure = 'unauthorized' | 'refused' | 'invalid' | 'unclear' | 'transient';

/**
 * What a failed recipient call means for the screen.
 * `unauthorized`: the server does not accept this key (401): remove it.
 * `refused`: the gift cannot take a thank-you (409), or the feature is absent.
 * `unclear`: a timeout, a lost connection, a 5xx or a gateway error. A sent note may have been
 * saved, so the saved reply is read before anything is said.
 * `transient`: refused before it reached the note (429): nothing was saved.
 */
export function thanksFailure(error: unknown): ThanksFailure {
  if (!(error instanceof ApiError) || error.status === undefined) return 'unclear';
  if (error.status === 400) return 'invalid';
  if (error.status === 401) return 'unauthorized';
  if (error.status === 403 || error.status === 404 || error.status === 409) return 'refused';
  if (error.status === 408 || error.status >= 500) return 'unclear';
  return 'transient';
}

// --- The owner's list ------------------------------------------------------------------------

/** One thank-you in the owner's list: when it came and whether it was opened. Never the note. */
export type ThankYouItem = { id: string; timestamp: number; read: boolean };
export type ThankYouPage = { items: ThankYouItem[]; hasMore: boolean };
export const THANK_YOU_PAGE = 10;

/**
 * A page of the signed-in wallet's thank-yous, newest first. One more than a page is asked for,
 * to know whether "Show more" has anything to show. Only the id, the time and the read state are
 * kept; anything that is not a thank-you is left out (a server that does not filter by type yet).
 */
export async function fetchThankYous(offset: number, signal?: AbortSignal): Promise<ThankYouPage> {
  const query = new URLSearchParams({ type: 'thank_you', limit: String(THANK_YOU_PAGE + 1), offset: String(offset) });
  const answer = await requestJson<{ data?: { recentNotifications?: unknown } }>(`/api/notifications?${query}`, {
    auth: true, // a 401 ends the exact session this was sent with, for the whole tab
    signal,
  });
  const rows: unknown[] = Array.isArray(answer?.data?.recentNotifications) ? answer.data.recentNotifications : [];
  const items = rows.slice(0, THANK_YOU_PAGE).flatMap((row) => {
    const item = row as { id?: unknown; type?: unknown; timestamp?: unknown; read?: unknown } | null;
    if (!item || typeof item.id !== 'string' || typeof item.type !== 'string' || !isThankYou({ type: item.type })) return [];
    return [{ id: item.id, timestamp: typeof item.timestamp === 'number' ? item.timestamp : 0, read: item.read === true }];
  });
  return { items, hasMore: rows.length > THANK_YOU_PAGE };
}

/** True when the open call says this wallet may not read the note (or it does not exist). */
export function isNotYours(error: unknown): boolean {
  if ((error as { code?: string } | null)?.code === 'AUTH_REQUIRED') return true;
  return error instanceof ApiError && (error.status === 401 || error.status === 403 || error.status === 404);
}
