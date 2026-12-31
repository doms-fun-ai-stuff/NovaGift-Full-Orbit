/**
 * Public guest endpoints: the scanned ticket and the emailed Claim Pass.
 * Reading a ticket or pass never reserves or moves funds; only the explicit
 * claim, Save My Spot and redeem calls do.
 */
import type { Presentation } from '@/lib/presentation';
import type { Payout } from './funding.api';
import { requestJson } from './http';
import { ApiError } from '@/lib/api/errors';
import { CLAIM_MESSAGES } from './errorMessages';

// A pass redeemed outside its window is about the gift, not about Save My Spot (the shared wording).
const REDEEM_MESSAGES = {
  ...CLAIM_MESSAGES,
  window_closed: 'This gift cannot be collected at this time; the gift page shows when it can be. Nothing was claimed.',
};

export type TicketStatus = 'ACTIVE' | 'RESERVED' | 'USED' | 'EXPIRED';

export type Ticket = {
  /** False for reserved and used tickets, outside the event window, or before activation. */
  active: boolean;
  amount: string;
  assetCode: string;
  eventId: string;
  /** Bound to this ticket by the server. Keep off URLs and out of browser storage. */
  ticketProof?: string;
  usdcPayouts?: boolean;
  network?: 'testnet' | 'simulated';
  eventName: string;
  status: TicketStatus;
  eventType: 'POOL' | 'ASSIGNED' | 'CHECKIN';
  presentation?: Presentation;
  projectId?: string;
  windowStatus?: 'upcoming' | 'active' | 'grace' | 'redemption-only' | 'ended';
  /** When the event starts, or when it ended: sent only while it has not started, or once its end has passed. */
  startsAt?: string;
  endedAt?: string;
  reserved?: boolean;
  /** Sent for an active ticket: whether a gift was free when it was read. Only the claim itself decides. */
  giftFree?: boolean;
  /** Present for USED tickets; null until the payout is queued or when the API withholds it. */
  payout?: Payout | null;
  /** The smallest payment that can open a brand-new Stellar wallet, in stroops. */
  newWalletMinAtomic?: string;
};

export type ReceiveAsset = 'XLM' | 'USDC';

/** On success with USDC, the server's guaranteed minimum (fixed at claim time from its own quote). */
export type ClaimResult = {
  success: true;
  /** Once, to the browser that collected a ticket or a saved spot: with it a guest can thank the host (eventThanks.api). Checked before it is kept. */
  eventReplyKey?: unknown;
  amount: string;
  assetCode: string;
  message?: string;
  receiveAsset?: ReceiveAsset;
  minReceiveAtomic?: string;
};

export type UsdcUnavailableReason = 'no_account' | 'no_trustline' | 'not_authorized' | 'line_full' | 'no_path' | 'unavailable';

export type UsdcOption = {
  asset: 'USDC';
  available: boolean;
  reason?: UsdcUnavailableReason;
  estimateAtomic?: string;
  minReceiveAtomic?: string;
  quotedAt?: string;
};

export type PayoutOptions = {
  /** The quoted gift's amount, in stroops. */
  amountAtomic?: string;
  options: Array<{ asset: 'XLM'; available: true } | UsdcOption>;
  usdc: { code: 'USDC'; issuer: string };
  /** True only on Stellar Testnet; the local simulation's prices are simulated. */
  pricesAreTestnet: boolean;
  network?: 'simulated' | 'testnet';
};

/** Which gift to quote: a scanned ticket's code, or an emailed gift link's token. */
export type PayoutGift = { code: string; ticketProof?: string; usdcPayouts?: boolean } | { token: string };

function ticketHeaders(proof?: string) {
  return proof ? { 'X-Ticket-Proof': proof } : undefined;
}

/**
 * Whether this address can receive this gift as USDC, with a quote for the gift's
 * own amount (the API no longer quotes free amounts). Reads only; reserves nothing.
 */
export function fetchPayoutOptions(address: string, gift: PayoutGift, signal?: AbortSignal): Promise<PayoutOptions> {
  const params = new URLSearchParams({ address });
  if ('code' in gift) params.set('code', gift.code);
  else params.set('token', gift.token);
  const headers = 'code' in gift ? ticketHeaders(gift.ticketProof) : undefined;
  return requestJson<PayoutOptions>(`/api/qr/payout-options?${params}`, { signal, headers });
}

/** Refusals of a USDC claim that consume nothing: the guest can confirm again in XLM. */
export const USDC_REFUSALS = new Set(['usdc_trustline_required', 'usdc_unavailable']);
/**
 * Refusals that consume nothing and leave USDC on offer at other figures: the page asks for the quote again, keeps
 * the guest's choice and shows the new minimum before anything can be confirmed.
 */
export const USDC_REQUOTES = new Set(['usdc_quote_changed']);
/** Refusals of the address itself: it can never receive the gift (NovaGift's own payout address), so it must change. */
export const ADDRESS_REFUSALS = new Set(['destination_is_distribution']);

/** What the guest asked for, until the payout itself reports it. */
export type RequestedPayout = { asset: ReceiveAsset; minReceiveAtomic?: string | null };

// XLM is the default, so the field is sent only when the guest chose USDC. With it goes the minimum this page
// showed: the server never accepts the claim for less (it answers usdc_quote_changed and consumes nothing).
// The issuer of the USDC this page quoted and named goes too: another issuer's USDC is another asset.
const assetField = (receiveAsset: ReceiveAsset, shownMinReceiveAtomic?: string, shownUsdcIssuer?: string) =>
  receiveAsset === 'USDC'
    ? { receiveAsset, ...(shownMinReceiveAtomic ? { shownMinReceiveAtomic } : {}), ...(shownUsdcIssuer ? { shownUsdcIssuer } : {}) }
    : {};

/**
 * A signal that ends a request after `ms`: the browser's own AbortSignal.timeout where it exists, and a timer on an
 * AbortController where it does not, so that an older browser has the same limits.
 */
function timeLimit(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(typeof DOMException === 'function' ? new DOMException('The operation timed out.', 'TimeoutError') : undefined), ms);
  return controller.signal;
}

// Bound a stalled connection. A timed-out claim is uncertain and must be checked by GET.
export function fetchTicket(code: string, proof?: string): Promise<Ticket> {
  return requestJson<Ticket>(`/api/qr/${encodeURIComponent(code)}`, {
    headers: ticketHeaders(proof),
    signal: timeLimit(15_000),
  });
}

// Why a USDC claim was refused, by the reason the API gives with usdc_trustline_required or usdc_unavailable.
const USDC_REFUSAL_REASONS: Record<string, string> = {
  no_trustline: 'Your wallet cannot receive USDC right now: it needs a USDC trustline.',
  not_authorized: 'The USDC issuer has not authorized your wallet to hold USDC.',
  line_full: "Your wallet's USDC limit does not leave enough room for the USDC quoted.",
  no_account: 'Your wallet does not exist on Stellar yet, and a new wallet can only be opened with XLM.',
  no_path: 'There is no way to convert this gift to USDC right now.',
  unavailable: 'USDC cannot be priced right now.',
};
const NOTHING_CLAIMED = ' Nothing was claimed: XLM is selected, so you can confirm again.';
// usdc_quote_changed with reason issuer_changed: the asset changed, not its price, and no figures come with it.
const ISSUER_CHANGED =
  'The USDC issuer changed. This attempt claimed nothing. Review the available options before confirming again.';

/** A refused USDC claim, worded by its reason when the API gives one; any other error unchanged. */
function explainUsdcRefusal(error: unknown): unknown {
  if (error instanceof ApiError && error.code === 'usdc_quote_changed' && (error.details as { reason?: unknown } | undefined)?.reason === 'issuer_changed') {
    return new ApiError({ message: ISSUER_CHANGED, status: error.status, code: error.code, details: error.details });
  }
  if (!(error instanceof ApiError) || !error.code || !USDC_REFUSALS.has(error.code)) return error;
  const reason = (error.details as { reason?: unknown } | undefined)?.reason;
  const why = typeof reason === 'string' ? USDC_REFUSAL_REASONS[reason] : undefined;
  if (!why) return error;
  return new ApiError({ message: why + NOTHING_CLAIMED, status: error.status, code: error.code, details: error.details });
}

export async function claimTicket(
  code: string, wallet: string, receiveAsset: ReceiveAsset = 'XLM', proof?: string, shownMinReceiveAtomic?: string, shownUsdcIssuer?: string,
): Promise<ClaimResult> {
  try {
    return await requestJson<ClaimResult>('/api/qr/claim', {
      method: 'POST',
      body: { code, wallet, ...assetField(receiveAsset, shownMinReceiveAtomic, shownUsdcIssuer) },
      headers: ticketHeaders(proof),
      signal: timeLimit(20_000),
      messages: CLAIM_MESSAGES,
    });
  } catch (error) {
    throw explainUsdcRefusal(error);
  }
}

/** Binds a Claim Pass to the scanned ticket, so nobody else can take it. */
export function saveMySpot(
  spot: { projectId: string; code: string; email: string },
  ticketProof?: string,
): Promise<{ success: true; expiresAt?: string; opensAt?: string | null }> {
  return requestJson('/api/qr/passes/issue', { method: 'POST', body: spot, headers: ticketHeaders(ticketProof) });
}

export type PassStatus = 'ISSUED' | 'REDEEMED' | 'EXPIRED';

/**
 * Either the full pass (issued, expired, or a legacy redeemed pass) or the
 * read-only receipt the API returns once a redeemed pass link is reopened.
 */
export type ClaimPass = {
  /** GIFT: a STANDARD project's emailed gift; PASS: a spot saved at a QR event. */
  kind?: 'GIFT' | 'PASS';
  status: PassStatus;
  amount: string;
  assetCode: string;
  eventName?: string | null;
  projectName?: string | null;
  /** The look the sender chose; null or missing shows the default look. */
  presentation?: Presentation | null;
  /** A gift's note and the sender's display name, as the sender wrote them (null when none). */
  note?: string | null;
  senderName?: string | null;
  expiresAt?: string;
  walletAddress: string | null;
  canRedeem?: boolean;
  windowMessage?: string;
  /** From when a saved spot can be collected, while that is ahead by the server's clock. */
  opensAt?: string;
  payout?: Payout | null;
  /** The smallest payment that can open a brand-new Stellar wallet, in stroops. */
  newWalletMinAtomic?: string;
  /**
   * EXPIRED before its expiry time by the server's own clock (today: the host released the spot). Decides
   * "ended" versus "expired on <date>"; missing (an older server) counts as false.
   */
  endedEarly?: boolean;
  /** A collected gift of a project with several recipients: no thank-you can be sent for it, from any browser. */
  sentToSeveral?: boolean;
};

/**
 * The redeem answer. For a personal gift (the pass of a one-recipient STANDARD gift) the server adds
 * `replyKey` (64 lowercase hex), once, to the browser that redeemed: it authorises the one thank-you
 * note. Absent for every other pass. Typed as unknown: it is checked
 * before it is kept (storeReplyKey), and must never be logged or put in a URL.
 */
export type RedeemResult = ClaimResult & { replyKey?: unknown };

// Bounded like the ticket read: a stalled read must leave "Check again" usable.
export function fetchPass(token: string): Promise<ClaimPass> {
  return requestJson<ClaimPass>(`/api/qr/passes/${encodeURIComponent(token)}`, { signal: timeLimit(15_000) });
}

export async function redeemPass(
  token: string, wallet: string, receiveAsset: ReceiveAsset = 'XLM', shownMinReceiveAtomic?: string, shownUsdcIssuer?: string,
): Promise<RedeemResult> {
  try {
    return await requestJson<RedeemResult>(`/api/qr/passes/${encodeURIComponent(token)}/redeem`, {
      method: 'POST',
      body: { wallet, ...assetField(receiveAsset, shownMinReceiveAtomic, shownUsdcIssuer) },
      // Bounded like the ticket claim. A redemption that runs into the limit is uncertain and is checked by GET.
      signal: timeLimit(20_000),
      messages: REDEEM_MESSAGES,
    });
  } catch (error) {
    throw explainUsdcRefusal(error);
  }
}
