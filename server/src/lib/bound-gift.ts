/**
 * Bound gifts (feature 04, rules G1 to G15): a gift tied, when it is sent, to one recipient wallet on one network.
 *
 * What a gift is, is what is stored on its pass. A pass with boundWallet set is a bound gift: only a signed-in
 * session of that wallet reads it, collects it (paid to that wallet only) and replies; everyone else gets the one
 * generic answer below. The three bound columns are written once, when the gift is sent, and the database refuses
 * to change them (migration 20261224100000_bound_gift).
 *
 * The BOUND_GIFTS setting decides one thing only: whether a new bound gift may be made. Nothing that protects,
 * reads, collects, replies to or refunds an existing gift may read it. boundGiftsEnabled() is called by the
 * recipients route and the send route and by nothing else (a test scans the source for that).
 */
import crypto from 'node:crypto';
import type { Request } from 'express';
import { StrKey } from '@stellar/stellar-sdk';
import { distributionAddress, horizonGet, networkPassphrase, newWalletMinAtomic } from './funding.js';
import { giftWords } from './gift-design.js';
import { verifySession } from './jwt.js';
import type { Payout } from './payout-reconcile.js';
import { canRedeemClaimPass } from './windows.js';
import { readPresentation } from '../shared/presentation.js';

// ---------------------------------------------------------------------------
// The setting: creation only
// ---------------------------------------------------------------------------

/** Whether a new bound gift may be made. Off unless BOUND_GIFTS is exactly "true" (validated at boot in config/env.ts). */
export function boundGiftsEnabled(): boolean {
  return process.env.BOUND_GIFTS === 'true';
}

// ---------------------------------------------------------------------------
// The stored type
// ---------------------------------------------------------------------------

/** True for a bound gift: decided by the row, never by the setting. */
export function isBoundGift(pass: { boundWallet?: string | null }): boolean {
  return pass.boundWallet != null;
}

// ---------------------------------------------------------------------------
// The locator: what the link holds
// ---------------------------------------------------------------------------

const LOCATOR = /^[0-9a-f]{32}$/;

/**
 * A new locator. It finds a gift and grants nothing: without the recipient's session every answer to it is the
 * generic one, whether or not a gift exists under it. It is random only so that links cannot be listed.
 */
export function newLocator(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function isLocator(value: unknown): value is string {
  return typeof value === 'string' && LOCATOR.test(value);
}

/**
 * What a bound pass stores in the required, unique tokenHash column. A bound gift has no link token: the older
 * routes look a pass up by a SHA-256 digest (64 hex characters), which this value can never be.
 */
export function boundTokenMarker(locator: string): string {
  return 'bound:' + locator;
}

/**
 * The link the sender shares and the email carries, on the web app's base URL (QR_BASE_URL). The caller passes the
 * base, so that this module needs no server configuration and the routes that import it load as they did.
 */
export function boundGiftLink(baseUrl: string, locator: string): string {
  return `${baseUrl}/gift/${locator}`;
}

// ---------------------------------------------------------------------------
// Who is asking
// ---------------------------------------------------------------------------

/** The one answer for everyone but the recipient: signed out, any other wallet, another network, no such gift. */
export const GENERIC_ANSWER = { access: 'sign_in', message: 'A gift is waiting. Sign in with the wallet it was sent to.' } as const;

/** The one refusal of a private write or read by anyone but the recipient (401: the page asks for sign-in and returns). */
export const SIGN_IN_REQUIRED = { error: 'sign_in_required', message: 'Sign in with the wallet this gift was sent to.' } as const;

export interface Session {
  wallet: string;
  network: string;
}

/**
 * The verified session of a request, or null (no token, a bad one, an expired one).
 *
 * A session token holds the wallet only (lib/jwt.ts). It is minted after a SEP-10 challenge signed for this
 * server's network passphrase, so its network is this server's. When sessions name their own network (rule U2 of
 * the identity port), this is the one place to read it from.
 */
export function sessionOf(req: Pick<Request, 'headers'>): Session | null {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  if (!token) return null;
  try {
    const { sub } = verifySession(token[1]);
    return typeof sub === 'string' && sub ? { wallet: sub, network: networkPassphrase() } : null;
  } catch {
    return null;
  }
}

/** True only for a session of the gift's stored wallet on the gift's stored network. Checked on every request. */
export function isRecipient(session: Session | null, gift: { boundWallet: string | null; boundNetwork: string | null }): boolean {
  return session !== null && gift.boundWallet !== null && gift.boundNetwork !== null &&
    session.wallet === gift.boundWallet && session.network === gift.boundNetwork;
}

// ---------------------------------------------------------------------------
// The binding check: may this recipient be bound?
// ---------------------------------------------------------------------------

/** The network a draft recipient is bound to, or null for an ordinary recipient (whether or not it carries a wallet). */
export function boundNetworkOf(recipient: { metadata?: unknown }): string | null {
  const bound = (recipient.metadata as { bound?: { network?: unknown } } | null | undefined)?.bound;
  return bound && typeof bound.network === 'string' && bound.network ? bound.network : null;
}

export function boundUsernameOf(recipient: { metadata?: unknown }): string | undefined {
  const bound = (recipient.metadata as { bound?: { username?: unknown } } | null)?.bound;
  return typeof bound?.username === 'string' ? bound.username : undefined;
}

/** A recipient's metadata with the binding added. The wallet itself is the recipient's own wallet column. */
export function withBoundNetwork(metadata: unknown, network: string, username?: string): Record<string, unknown> {
  const before = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Record<string, unknown>) : {};
  return { ...before, bound: { network, ...(username ? { username } : {}) } };
}

export type BindingRefusal = 'wallet_required' | 'network_mismatch' | 'recipient_is_sender' | 'recipient_is_distribution';

export const BINDING_MESSAGES: Record<BindingRefusal | 'bound_gifts_disabled' | 'duplicate_wallet', string> = {
  bound_gifts_disabled: 'Gifts sent to a wallet are switched off on this server',
  wallet_required: 'A gift sent to a wallet needs that wallet: a Stellar account address (G...)',
  network_mismatch: 'That network is not the one this server pays on',
  recipient_is_sender: 'A gift cannot be sent to your own wallet',
  recipient_is_distribution: "That is NovaGift's own distribution address, which pays the gifts",
  duplicate_wallet: 'Two recipients of this gift share a wallet',
};

/**
 * Why this wallet and network cannot be bound for this sender, or null. No ledger read.
 * The gift is paid on this server's network, so that is the only network it can be bound to.
 */
export function bindingRefusal(input: { wallet: string | null | undefined; network: string; ownerWallet: string | null }): BindingRefusal | null {
  if (!input.wallet || !StrKey.isValidEd25519PublicKey(input.wallet)) return 'wallet_required';
  if (input.network !== networkPassphrase()) return 'network_mismatch';
  if (input.wallet === input.ownerWallet) return 'recipient_is_sender';
  if (input.wallet === distributionAddress()) return 'recipient_is_distribution';
  return null;
}

// A destination check sits in the send path, so it waits no longer than the one at collection (routes/qr.ts).
const DESTINATION_TIMEOUT_MS = 5_000;

export type DestinationProblem = 'destination_requires_memo' | 'wallet_not_activated';

/**
 * Whether a payment of this amount could reach the wallet now, read from the ledger: the rule destinationProblem()
 * in routes/qr.ts applies again when the gift is collected. A wallet that is not on the ledger can be bound only
 * when the gift is at least the new-wallet minimum (rule G9). Throws HorizonUnavailableError when the ledger
 * cannot say: then nothing is bound.
 */
export async function destinationProblemFor(wallet: string, amountAtomic: bigint): Promise<DestinationProblem | null> {
  const account = await horizonGet<{ data?: Record<string, string> }>(`/accounts/${wallet}`, DESTINATION_TIMEOUT_MS);
  if (account?.data?.['config.memo_required'] === 'MQ==') return 'destination_requires_memo';
  if (!account && amountAtomic < newWalletMinAtomic()) return 'wallet_not_activated';
  return null;
}

// ---------------------------------------------------------------------------
// Who may see what
// ---------------------------------------------------------------------------

/** A bound pass with what the two views read. */
export interface BoundGiftRow {
  status: 'ISSUED' | 'REDEEMED' | 'EXPIRED';
  email: string | null;
  reservedAmount: { toString(): string };
  expiresAt: Date;
  redeemedAt: Date | null;
  boundWallet: string | null;
  boundNetwork: string | null;
  boundLocator: string | null;
  project: {
    assetCode: string;
    qrEvent: {
      metadata: unknown;
      startAt: Date;
      endAt: Date;
      graceMinutes: number | null;
      redemptionEndsAt: Date | null;
      redemptionMode: 'AFTER_EVENT' | 'DURING_EVENT_AND_AFTER';
    } | null;
  };
  recipient: { id: string; name: string } | null;
  thankYou: { text: string; createdAt: Date; notificationId: string } | null;
}

/** A hold whose time is up reads as expired at once; the sweep (lib/pass-expiry.ts) stores it later. Reading never writes. */
function statusAt(pass: BoundGiftRow, at: Date): BoundGiftRow['status'] {
  return pass.status === 'ISSUED' && at > pass.expiresAt ? 'EXPIRED' : pass.status;
}

/**
 * What the recipient, and only the recipient, reads: the note, the look, the amount, the sender's name, the state
 * and the payment. No row id but the payout's, nothing of the sender's wallet or project, and not the reply's text.
 */
export function recipientView(pass: BoundGiftRow, payout: Payout | null, at: Date) {
  const event = pass.project.qrEvent;
  const status = statusAt(pass, at);
  const open = event
    ? canRedeemClaimPass(at, event.startAt, event.endAt, event.graceMinutes, event.redemptionEndsAt, event.redemptionMode).allowed
    : false;
  return {
    access: 'recipient' as const,
    status,
    amount: pass.reservedAmount.toString(),
    assetCode: pass.project.assetCode,
    presentation: readPresentation(event?.metadata),
    ...giftWords(event?.metadata),
    wallet: pass.boundWallet,
    network: pass.boundNetwork,
    expiresAt: pass.expiresAt.toISOString(),
    canCollect: status === 'ISSUED' && open,
    redeemedAt: pass.redeemedAt?.toISOString() ?? null,
    payout: payout && {
      id: payout.id,
      kind: payout.kind,
      destination: payout.destination,
      amountAtomic: payout.amountAtomic,
      status: payout.status,
      txHash: payout.txHash,
      explorerUrl: payout.explorerUrl,
      confirmedAt: payout.confirmedAt,
      deliveredAsset: payout.deliveredAsset,
      deliveredAmountAtomic: payout.deliveredAmountAtomic,
      ...(payout.paymentsTried && { paymentsTried: payout.paymentsTried }),
    },
    reply: pass.thankYou ? { createdAt: pass.thankYou.createdAt.toISOString() } : null,
  };
}

/**
 * What the sender, and only the sender, reads of one bound gift: its record, its state, the link, the payment and
 * the reply received. The wallet and network are the ones stored on the gift, not the recipient row's.
 */
export function senderView(pass: BoundGiftRow, payout: Payout | null, at: Date, baseUrl: string) {
  return {
    recipientId: pass.recipient?.id ?? null,
    name: pass.recipient?.name ?? null,
    wallet: pass.boundWallet,
    network: pass.boundNetwork,
    email: pass.email,
    amount: pass.reservedAmount.toString(),
    assetCode: pass.project.assetCode,
    status: statusAt(pass, at),
    expiresAt: pass.expiresAt.toISOString(),
    link: pass.boundLocator ? boundGiftLink(baseUrl, pass.boundLocator) : null,
    redeemedAt: pass.redeemedAt?.toISOString() ?? null,
    payout,
    reply: pass.thankYou
      ? { text: pass.thankYou.text, createdAt: pass.thankYou.createdAt.toISOString(), notificationId: pass.thankYou.notificationId }
      : null,
  };
}
