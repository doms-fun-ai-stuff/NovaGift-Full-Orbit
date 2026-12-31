/**
 * Gifts to a wallet (bound gifts, feature 04). The server's contract is server/src/routes/bound-gift.ts and the two
 * creating routes (recipients, standard send).
 *
 * The sender's calls use the signed-in wallet session, like every Studio call: a 401 ends the exact session it was
 * sent with, for the whole tab. The recipient's calls (further down) use the same session layer: the server gives
 * the private view, collects and takes the reply only for a session of the wallet stored on the gift.
 */
import { ApiError } from '@/lib/api/errors';
import { BINDING_MESSAGES, MAX_WALLET_RECIPIENTS_PER_REQUEST } from '@/lib/boundGift';
import { getSessionToken } from '@/lib/session';
import { xlmToStroops } from '@/lib/stellarAmount';
import type { Payout } from './funding.api';
import { requestJson } from './http';
import type { ExpectedDesign, ExpectedRecipient, SendResult } from './standard.api';

/** A recipient bound to a wallet: the network is what binds it (the server refuses any but its own). */
export type BoundRecipientInput = { name: string; amount: string; wallet: string; network: string; username?: string };

// The shared HTTP reader uses the JSON delay when Retry-After is hidden.
// Preserve the code, ids and deadline for controls that also show a countdown.
function giftRefusal(error: unknown, named: boolean): never {
  if (error instanceof ApiError && error.code === 'username_wallet_limit') throw error;
  if (named && error instanceof ApiError && error.retryAt && (error.status === 429 || error.status === 503)) {
    const seconds = Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000));
    const reason = error.status === 429 ? 'Too many username lookups.'
      : error.code === 'horizon_unavailable' ? 'The wallet could not be checked on Stellar.' : 'Username not checked.';
    error.message = `${reason} Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`;
  }
  throw error;
}

/** Adds recipients bound to their wallets to a project. Refused as a whole when any one cannot be bound. */
export async function addBoundRecipients(projectId: string, recipients: BoundRecipientInput[]): Promise<{ created: number }> {
  // The server reads the ledger once for each of these before it stores any, and refuses a request that names
  // too many. The screens add one at a time; a caller that would exceed the limit is refused here, unsent.
  if (recipients.length > MAX_WALLET_RECIPIENTS_PER_REQUEST) {
    throw new ApiError({ message: BINDING_MESSAGES.too_many_wallet_recipients, status: 400, code: 'too_many_wallet_recipients' });
  }
  const { created } = await requestJson<{ created: number }>('/api/recipients/bulk', {
    method: 'POST',
    // The API refuses unknown fields, so only these fields are ever sent.
    body: { projectId, recipients: recipients.map(({ name, amount, wallet, network, username }) => ({ name, amount, wallet, network, username })) },
    auth: true,
    messages: BINDING_MESSAGES,
  }).catch(error => giftRefusal(error, recipients.some(r => !!r.username)));
  return { created };
}

/** One recipient as the sender sees it; a bound one is listed with its wallet and network. */
export type ExpectedBoundRecipient = ExpectedRecipient & { wallet?: string; network?: string; username?: string; walletOnly?: true };

/**
 * The recipients a page displays, in the form send compares. A recipient bound to a wallet is listed with that
 * wallet and its network; an ordinary one with neither, also when it carries a wallet for the sender's records.
 */
export function expectedWithBound(shown: Array<{ email?: string | null; amount: string; wallet?: string | null; boundNetwork?: string | null; username?: string; walletOnly?: true }>): ExpectedBoundRecipient[] {
  return shown.map((r) => ({
    email: r.email ?? '',
    amountAtomic: xlmToStroops(r.amount).toString(),
    ...(r.wallet && r.boundNetwork ? {
      wallet: r.wallet, network: r.boundNetwork,
      ...(r.walletOnly ? { walletOnly: true as const } : r.username ? { username: r.username } : {}),
    } : {}),
  }));
}

/**
 * Sends every unsent gift of a project that has recipients bound to a wallet, through the existing send route. The
 * server checks each bound wallet on the ledger before any hold; its refusals are worded for the sender.
 */
export function sendBoundGifts(projectId: string, expected: ExpectedBoundRecipient[], expectedDesign: ExpectedDesign, expiresInMinutes: number): Promise<SendResult> {
  return requestJson<SendResult>(`/api/qr/projects/${projectId}/standard/send`, {
    method: 'POST',
    body: { expiresInMinutes, expected, expectedDesign },
    auth: true,
    messages: BINDING_MESSAGES,
  }).catch(error => giftRefusal(error, expected.some(row => !!row.username || !!row.walletOnly)));
}

// --- The sender's record ---------------------------------------------------------------------

/** ENDED: the sender cancelled it before its expiry. EXPIRED: its time ran out, or it was cancelled and that time has passed. */
export type BoundGiftStatus = 'ISSUED' | 'REDEEMED' | 'EXPIRED' | 'ENDED';

/** One gift to a wallet as its sender, and only its sender, reads it (GET /api/bound-gifts/sent/:projectId). */
export type SentBoundGift = {
  recipientId: string | null;
  /** The name as the sender gave it. */
  name: string | null;
  /** The wallet and network stored on the gift when it was sent: they never change. */
  wallet: string | null;
  network: string | null;
  email: string | null;
  amount: string;
  assetCode: string;
  status: BoundGiftStatus;
  expiresAt: string;
  /** The link the sender shares. It holds a locator, not a credential: only the recipient's own sign-in opens the gift. */
  link: string | null;
  redeemedAt: string | null;
  payout: Payout | null;
  /** The recipient's one thank-you, once it is written. */
  reply: { text: string; createdAt: string; notificationId: string } | null;
};

/**
 * The record of a project's gifts to a wallet, oldest first. Reading it changes nothing: sharing again reads the
 * same link and the same expiry here, and makes no new hold.
 */
export async function fetchSentBoundGifts(projectId: string, signal?: AbortSignal): Promise<SentBoundGift[]> {
  const answer = await requestJson<{ gifts?: unknown }>(`/api/bound-gifts/sent/${encodeURIComponent(projectId)}`, { auth: true, signal });
  return Array.isArray(answer?.gifts) ? (answer.gifts as SentBoundGift[]) : [];
}

/** The one sentence a share carries with the link. A constant: no amount, note, name or wallet can be in it. */
export const TELEGRAM_SHARE_TEXT = 'A gift is waiting for you on NovaGift. Open the link and sign in with the wallet it was sent to.';

/** Telegram's own share page for a link (https://t.me/share/url): the person picks the chat there. Nothing is sent by NovaGift. */
export function telegramShareUrl(link: string): string {
  return `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(TELEGRAM_SHARE_TEXT)}`;
}

/** What a refused cancellation means to the sender (the release route's own words are written for a saved spot). */
const CANCEL_MESSAGES: Record<string, string> = {
  pass_redeemed: 'This gift was already collected, so it can no longer be cancelled.',
  pass_not_found: 'This gift was not found. Refresh the page to see how it stands.',
};

/**
 * Cancels a gift that is not collected, through the existing release route (owner only): the recipient's link
 * stops offering it, the recipient is not told, and its amount is no longer held, so the sender can take it back.
 * A collected gift is refused (400 pass_redeemed).
 */
export function cancelBoundGift(projectId: string, passId: string): Promise<{ success: boolean }> {
  return requestJson(`/api/qr/projects/${encodeURIComponent(projectId)}/claim-passes/${encodeURIComponent(passId)}/revoke`, {
    method: 'POST',
    auth: true,
    messages: CANCEL_MESSAGES,
  });
}

// --- The recipient's side --------------------------------------------------------------------

/** The one sentence everyone but the recipient is shown, word for word the server's generic answer. */
export const GIFT_WAITING = 'A gift is waiting. Sign in with the wallet it was sent to.';

/** What a gift's link holds: 32 hex characters that find the gift and grant nothing. */
export function isLocator(value: string): boolean {
  return /^[0-9a-f]{32}$/.test(value);
}

/** The gift as its recipient, and only its recipient, reads it (GET /api/bound-gifts/:locator with their session). */
export type RecipientGift = {
  access: 'recipient';
  status: BoundGiftStatus;
  amount: string;
  assetCode: string;
  presentation: unknown;
  note: string | null;
  senderName: string | null;
  /** The wallet stored on the gift: the only one it is paid to. */
  wallet: string;
  network: string;
  expiresAt: string;
  canCollect: boolean;
  redeemedAt: string | null;
  payout: Payout | null;
  /** When the recipient's one thank-you was saved; never its words. */
  reply: { createdAt: string } | null;
};
/** `sign_in`: the generic answer. The page cannot tell "signed in as someone else" from "no such gift": by design. */
export type BoundGiftAnswer = { access: 'sign_in' } | RecipientGift;

const SIGN_IN: BoundGiftAnswer = { access: 'sign_in' };

/** True when a call was refused for want of a session the server accepts. The session it was sent with has been ended. */
export function isSignInRequired(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'AUTH_REQUIRED';
}

function asRecipientGift(answer: unknown): RecipientGift | null {
  const gift = answer as Partial<RecipientGift> | null;
  if (!gift || gift.access !== 'recipient' || typeof gift.amount !== 'string' || typeof gift.wallet !== 'string') return null;
  // The recipient's view carries the payout without the fields that only a sender's list needs.
  const payout: Payout | null = gift.payout ? { ...gift.payout, codeId: gift.payout.codeId ?? null, recipientId: gift.payout.recipientId ?? null } : null;
  return { ...(gift as RecipientGift), payout, reply: gift.reply ?? null };
}

/**
 * What the gift's link answers for whoever is signed in here. Without a session nothing is asked at all: the
 * answer would be the generic one, and nothing private may be requested before the recipient's session exists.
 */
export async function fetchBoundGift(locator: string, signal?: AbortSignal): Promise<BoundGiftAnswer> {
  if (!isLocator(locator) || !getSessionToken()) return SIGN_IN;
  try {
    return asRecipientGift(await requestJson<unknown>(`/api/bound-gifts/${locator}`, { auth: true, signal })) ?? SIGN_IN;
  } catch (error) {
    if (isSignInRequired(error)) return SIGN_IN;
    throw error;
  }
}

/** What a refused collection means to the recipient (the collect core's own words are written for a ticket). */
const COLLECT_MESSAGES: Record<string, string> = {
  pass_expired: 'This gift has expired, so it can no longer be collected.',
  window_closed: 'This gift can no longer be collected.',
  pass_not_found: 'This gift is no longer available.',
  wallet_mismatch: 'This gift can only be paid to the wallet it was sent to.',
  destination_requires_memo: 'Your wallet only accepts payments with a memo, so this gift cannot be paid to it. Nothing was collected.',
  horizon_unavailable: 'The Stellar network could not be reached to check your wallet. Nothing was collected: try again in a minute.',
};

/**
 * Collect: an explicit request by the signed-in recipient. The body is empty: the server pays the wallet stored on
 * the gift, in XLM, and nothing else can be named. Collecting again answers the same booking, then the same receipt.
 * Without a session the server accepts it throws the sign-in error (isSignInRequired) and nothing is booked.
 */
export async function collectBoundGift(locator: string): Promise<RecipientGift> {
  const answer = await requestJson<unknown>(`/api/bound-gifts/${locator}/collect`, { method: 'POST', body: {}, auth: true, messages: COLLECT_MESSAGES });
  const gift = asRecipientGift(answer);
  if (!gift) throw new Error('The gift could not be read after collecting. Reload this page to see how it stands.');
  return gift;
}

/** The state of the recipient's one reply. `created`: true only for the request that stored it; null when the server did not say. */
export type BoundReply = { senderName: string | null; reply: { createdAt: string } | null; created: boolean | null };

const replyOf = (answer: { senderName?: unknown; reply?: unknown; created?: unknown }): BoundReply => ({
  senderName: typeof answer?.senderName === 'string' ? answer.senderName : null,
  reply: (answer?.reply as { createdAt?: unknown } | null)?.createdAt ? { createdAt: String((answer.reply as { createdAt: unknown }).createdAt) } : null,
  created: typeof answer?.created === 'boolean' ? answer.created : null,
});
// A stalled connection ends as an unclear failure, which the screen resolves by reading the saved reply.
const bounded = () => AbortSignal.timeout?.(15_000);

/** Whether this gift can take its thank-you now (409 gift_unavailable until the payment is confirmed), and when one was saved. */
export async function fetchBoundReply(locator: string): Promise<BoundReply> {
  return replyOf(await requestJson(`/api/bound-gifts/${locator}/reply`, { auth: true, signal: bounded() }));
}

/** Saves the thank-you. The first one wins: a repeat changes nothing and answers `created: false`. */
export async function sendBoundReply(locator: string, text: string): Promise<BoundReply> {
  return replyOf(await requestJson(`/api/bound-gifts/${locator}/reply`, { method: 'POST', body: { text: text.trim() }, auth: true, signal: bounded() }));
}
