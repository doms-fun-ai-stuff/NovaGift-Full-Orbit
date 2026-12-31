/**
 * Studio (host) endpoints for funding a QR event, inviting guests and following
 * payouts. Amounts ending in Atomic are decimal strings of stroops.
 */
import { errorCode, requestJson } from './http';
import { ApiError } from '@/lib/api/errors';
import { REFUND_MESSAGES, RETRY_MESSAGES } from './errorMessages';
import type { FundingConversion, UsdcPayment } from './conversion.api';

export type DepositRecord = {
  txHash: string;
  source: string;
  amountAtomic: string;
  ledger: number;
  createdAt: string;
  /** null on the local simulation, which has no public explorer. */
  explorerUrl: string | null;
};

export type DepositInstructions = {
  destination: string;
  memo: string;
  memoType: 'text';
  amountDueAtomic: string;
  networkPassphrase: string;
};

export type OperatorFloat = {
  balanceAtomic: string;
  reserveAtomic: string;
  liabilitiesAtomic: string;
  feeFloatAtomic: string;
};

/** Always holds: funded = paid + reserved + available + excess + refunded. */
export type Funding = {
  eventId: string;
  assetCode: 'XLM';
  requiredAtomic: string;
  fundedAtomic: string;
  paidAtomic: string;
  reservedAtomic: string;
  availableAtomic: string;
  excessAtomic: string;
  shortfallAtomic: string;
  /** Unspent funds returned to the owner (or on their way back). */
  refundedAtomic: string;
  isFullyFunded: boolean;
  /** null when the server has no distribution account configured. */
  deposit: DepositInstructions | null;
  deposits: DepositRecord[];
  /** Account-level float; null when Horizon could not be reached. */
  float: OperatorFloat | null;
  /**
   * Funding this event from USDC (conversion.api.ts): present only for the owner of a Studio event, with the
   * server's flag on or a conversion prepared or converted. As sent: read it with readConversion, never directly.
   */
  conversion?: FundingConversion | null;
  /**
   * What this event was already paid with from USDC (the latest few), for its owner and only when there is any: also after
   * the event has ended and with the server's flag off again. As sent: read it with readUsdcHistory, never directly.
   */
  usdcHistory?: UsdcPayment[];
};

export type PayoutStatus = 'queued' | 'submitted' | 'confirmed' | 'failed';

/** QR: ticket scan; PASS: saved spot; GIFT: a STANDARD project's emailed gift; REFUND: unspent funds back to the owner. */
export type PayoutKind = 'QR' | 'PASS' | 'GIFT' | 'REFUND';

/** What a guest can receive: the gift's XLM, or USDC converted from it on Stellar's exchange. */
export type PayoutAsset = 'XLM' | 'USDC';

export type Payout = {
  id: string;
  kind: PayoutKind;
  /** USDC when the guest chose it; delivered may still be XLM after a fallback (see fallbackReason). */
  requestedAsset?: PayoutAsset | null;
  deliveredAsset?: PayoutAsset | null;
  /** Read from the ledger once confirmed, in the delivered asset's 7-decimal units. */
  deliveredAmountAtomic?: string | null;
  /** The USDC the guest was promised at least. */
  minReceiveAtomic?: string | null;
  fallbackReason?: string | null;
  /** Only on a failed payout with no payment under way: how many were given up, and how. */
  paymentsTried?: { failed: number; neverArrived: number };
  codeId: string | null;
  /** The recipient a GIFT paid; null for every other kind. */
  recipientId: string | null;
  destination: string;
  /** XLM debited from the event, whatever was delivered. */
  amountAtomic: string;
  status: PayoutStatus;
  txHash: string | null;
  explorerUrl: string | null;
  confirmedAt: string | null;
};

export type DepositResult = { deposit: DepositRecord; funding: Funding; alreadyRecorded: boolean };

export type FundingStatus = 'Not funded' | 'Partially funded' | 'Funded';

/** By what is still credited: money that was requested back no longer funds the event (review 9, S15). */
export function fundingStatus(funding: Funding): FundingStatus {
  if (funding.isFullyFunded) return 'Funded';
  return BigInt(funding.fundedAtomic) > BigInt(funding.refundedAtomic) ? 'Partially funded' : 'Not funded';
}

/** A payout that will not change any more, so polling for it can stop. */
export function isPayoutSettled(payout: Payout | null | undefined): boolean {
  return payout?.status === 'confirmed' || payout?.status === 'failed';
}

export async function fetchFunding(projectId: string): Promise<Funding> {
  const { funding } = await requestJson<{ funding: Funding }>(`/api/qr/projects/${projectId}/funding`, { auth: true });
  return funding;
}

/**
 * found: successful payments carrying the memo; refused: those the deposit rules
 * reject (sent from another wallet); complete false: the one page read did not
 * reach back to the project's creation.
 */
export type ScanResult = { recorded: number; found?: number; refused?: number; complete?: boolean; funding: Funding };

/** Seconds to wait after a 429 scan_throttled answer (one scan per project every 15 seconds). */
export function scanRetryAfterMs(error: unknown): number | null {
  if (errorCode(error) !== 'scan_throttled') return null;
  const seconds = (error as { details?: { retryAfterSeconds?: unknown } }).details?.retryAfterSeconds;
  return (typeof seconds === 'number' && seconds > 0 ? seconds : 15) * 1000;
}

/** Asks the server to look for payments with this project's memo that were never recorded (owner only). */
export function scanDeposits(projectId: string): Promise<ScanResult> {
  return requestJson(`/api/qr/projects/${projectId}/deposits/scan`, {
    method: 'POST',
    body: {},
    auth: true,
    messages: {
      scan_throttled: 'NovaGift looked for this payment a few seconds ago. Try again in a moment.',
    },
  });
}

export function recordDeposit(projectId: string, txHash: string): Promise<DepositResult> {
  return requestJson<DepositResult>(`/api/qr/projects/${projectId}/deposits`, {
    method: 'POST',
    body: { txHash },
    auth: true,
  });
}

/**
 * The server's reservation of one deposit transaction for a project. Exactly one exists per project at a time;
 * txHash is the hash of the unsigned transaction, which a signature does not change.
 */
export type DepositAttempt = {
  id: string;
  /** 'USDC': the deposit that follows a conversion from USDC. The payment itself is the same XLM payment either way. */
  route: 'XLM' | 'USDC';
  state: 'PREPARED';
  txHash: string;
  amountAtomic: string;
  /** The transaction's time limit as the server wrote it (see timeLimitOf). */
  validUntil: string;
};

/** What POST /deposits/prepare answers once the reservation is stored: the one transaction to check, sign and submit. */
export type PreparedDeposit = {
  attempt: DepositAttempt;
  /** The unsigned transaction, exactly as it was reserved. */
  xdr: string;
  networkPassphrase: string;
  horizonUrl: string;
  deposit: { destination: string; memo: string; memoType: 'text'; amountAtomic: string; networkFeeAtomic: string };
  funding: Funding;
};

/**
 * The refusals of POST /deposits/prepare that carry a meaning of their own for the paying page, each with the
 * extras the server sends. None of them ever carries a transaction.
 */
export type PrepareRefusal =
  /** Another window or device holds the reservation (attempt), or this wallet is paying another project (otherProjectId). */
  /** attempt.kind is set only when the attempt in the way is a conversion from USDC, not a deposit. */
  | { code: 'funding_in_progress'; attempt: { route: string; state: string; amountAtomic: string; validUntil: string; kind?: 'CONVERSION' } | null; otherProjectId: string | null }
  /** recorded: how many earlier payments the server found on Stellar and recorded while answering. */
  | { code: 'nothing_due' | 'funding_changed'; funding: Funding; recorded: number }
  /** The server offers no payment for this project now; reason 'event_ended': the host ended it, 'gifts_sent': every gift was sent, 'distribution_wallet': the owner's wallet is the account gifts are paid from. Null when the server names none. */
  | { code: 'not_eligible'; reason: string | null }
  | { code: 'insufficient_xlm'; neededAtomic: string | null }
  /**
   * A payment reserved earlier is on the ledger, and the deposit rules refuse it (no later look changes that). It is this
   * project's, or, when the answer carries otherProjectId, another project's of the same wallet (null: its id is gone).
   */
  | { code: 'attempt_unverifiable'; otherProjectId?: string | null }
  /** network_fee_high: the network asks for more than NovaGift pays for one payment, so none was prepared. */
  | { code: 'history_incomplete' | 'history_unreachable' | 'payment_expired' | 'account_not_found' | 'horizon_unavailable' | 'network_fee_high' };

/** The server answered, but not with a prepared deposit this page can read: nothing may be signed or submitted on it. */
export class PrepareUnreadableError extends Error {
  constructor() {
    super("NovaGift's answer about this payment could not be read, so nothing was prepared.");
    this.name = 'PrepareUnreadableError';
  }
}

/** What each refusal of the prepare and reconcile requests means, before the page adds what it did about it (the wallet was not asked, the payment was not sent). */
const PREPARE_MESSAGES: Record<string, string> = {
  funding_in_progress: 'A payment for this project is already in progress.',
  not_eligible: 'This project cannot be funded right now.',
  history_incomplete: "NovaGift is still reading this wallet's earlier payments on Stellar.",
  history_unreachable: "NovaGift cannot read far enough back in this wallet's earlier payments on Stellar to check them.",
  nothing_due: 'Nothing is due for this project any more.',
  funding_changed: 'The amount due for this project has changed.',
  payment_expired: 'The time limit of the payment NovaGift prepared has passed.',
  insufficient_xlm: 'The paying account does not hold enough XLM for this payment and its network fee.',
  account_not_found: 'The paying account does not exist on the Stellar network yet.',
  network_fee_high: 'The Stellar network asks for an unusually high fee right now, so no payment was prepared. Try again later.',
  horizon_unavailable: 'NovaGift could not reach the Stellar network to check for earlier payments. Try again in a moment.',
  attempt_unverifiable: 'A payment prepared earlier is on Stellar but could not be matched to this project. NovaGift support is needed.',
  look_throttled: 'NovaGift looked for payments on Stellar a moment ago. Try again in a few seconds.',
  invalid_idempotency_key: 'This page could not identify itself to NovaGift. Reload the page and try again.',
};

const TX_HASH = /^[0-9a-f]{64}$/i;
const STROOPS = /^(0|[1-9]\d*)$/;
const text = (value: unknown): value is string => typeof value === 'string' && value !== '';
const stroops = (value: unknown): value is string => typeof value === 'string' && STROOPS.test(value);

/** What the pages show of a funding, compute with it and compare before a payment: the server always sends every one of them. */
const COUNTERS = ['requiredAtomic', 'fundedAtomic', 'paidAtomic', 'reservedAtomic', 'availableAtomic', 'excessAtomic', 'refundedAtomic', 'shortfallAtomic'] as const;

/** Enough of a funding answer to show it and to work out what is due. */
function isFunding(value: unknown): value is Funding {
  const funding = value as Partial<Funding> | null;
  if (!funding || typeof funding !== 'object' || !Array.isArray(funding.deposits)) return false;
  if (!COUNTERS.every((name) => stroops(funding[name])) || typeof funding.isFullyFunded !== 'boolean') return false;
  if (!funding.deposits.every((d) => typeof d?.txHash === 'string')) return false;
  return funding.deposit == null || (typeof funding.deposit === 'object' && stroops(funding.deposit.amountDueAtomic));
}

function readPrepared(value: unknown): PreparedDeposit | null {
  const answer = value as Partial<PreparedDeposit> | null;
  const attempt = answer?.attempt;
  const deposit = answer?.deposit;
  if (!answer || typeof answer !== 'object' || !attempt || typeof attempt !== 'object' || !deposit || typeof deposit !== 'object') return null;
  if ((attempt.route !== 'XLM' && attempt.route !== 'USDC') || attempt.state !== 'PREPARED') return null;
  if (typeof attempt.txHash !== 'string' || !TX_HASH.test(attempt.txHash)) return null;
  if (!stroops(attempt.amountAtomic) || BigInt(attempt.amountAtomic) <= 0n) return null;
  if (!text(answer.xdr) || !text(answer.networkPassphrase) || !text(answer.horizonUrl)) return null;
  if (!text(deposit.destination) || typeof deposit.memo !== 'string' || !stroops(deposit.amountAtomic)) return null;
  if (!isFunding(answer.funding)) return null;
  return { ...(answer as PreparedDeposit), attempt: { ...attempt, txHash: attempt.txHash.toLowerCase() } };
}

/**
 * Asks the server to prepare and reserve this project's deposit (owner only), before any wallet is asked. The
 * server first settles an earlier attempt from the ledger and reads the owner's payment history up to now, so a
 * payment made from any window or device is found here. `expectedDueAtomic` is the amount the page showed, in
 * whole stroops; `key` is this window's own key (8 to 128 characters of [A-Za-z0-9._:-]), sent as Idempotency-Key:
 * asking again with it returns the same transaction while its reservation stands, and no other window gets one.
 * A refusal is thrown as an ApiError (see prepareRefusal); an answer that cannot be read as PrepareUnreadableError.
 */
export async function prepareDeposit(projectId: string, expectedDueAtomic: bigint, key: string): Promise<PreparedDeposit> {
  let answer: unknown;
  try {
    answer = await requestJson<unknown>(`/api/qr/projects/${projectId}/deposits/prepare`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: { expectedDueAtomic: expectedDueAtomic.toString() },
      auth: true,
      messages: PREPARE_MESSAGES,
    });
  } catch (error) {
    // A 200 whose body is not JSON (a proxy's page): requestJson lets the parser's error through.
    if (error instanceof SyntaxError) throw new PrepareUnreadableError();
    throw error;
  }
  const prepared = readPrepared(answer);
  if (!prepared) throw new PrepareUnreadableError();
  return prepared;
}

/**
 * For a refused prepareDeposit: the refusal with its extras, or null when the error is not one of the named
 * refusals (another code, a lost connection, or extras this page cannot read).
 */
export function prepareRefusal(error: unknown): PrepareRefusal | null {
  if (!(error instanceof ApiError)) return null;
  const body = (error.details ?? {}) as { attempt?: unknown; otherProjectId?: unknown; funding?: unknown; recorded?: unknown; neededAtomic?: unknown; reason?: unknown };
  switch (error.code) {
    case 'not_eligible':
      return { code: error.code, reason: text(body.reason) ? body.reason : null };
    case 'funding_in_progress': {
      const attempt = body.attempt as { route?: unknown; state?: unknown; amountAtomic?: unknown; validUntil?: unknown; kind?: unknown } | null | undefined;
      return {
        code: error.code,
        attempt:
          attempt && typeof attempt === 'object'
            ? {
                route: String(attempt.route ?? ''),
                state: String(attempt.state ?? ''),
                amountAtomic: String(attempt.amountAtomic ?? ''),
                validUntil: String(attempt.validUntil ?? ''),
                ...(attempt.kind === 'CONVERSION' ? { kind: 'CONVERSION' as const } : {}),
              }
            : null,
        otherProjectId: text(body.otherProjectId) ? body.otherProjectId : null,
      };
    }
    case 'nothing_due':
    case 'funding_changed': {
      if (!isFunding(body.funding)) return null;
      const recorded = typeof body.recorded === 'number' && Number.isInteger(body.recorded) && body.recorded > 0 ? body.recorded : 0;
      return { code: error.code, funding: body.funding, recorded };
    }
    case 'insufficient_xlm':
      return { code: error.code, neededAtomic: stroops(body.neededAtomic) ? body.neededAtomic : null };
    case 'history_incomplete':
    case 'history_unreachable':
    case 'payment_expired':
    case 'account_not_found':
    case 'horizon_unavailable':
    case 'network_fee_high':
      return { code: error.code };
    case 'attempt_unverifiable':
      return { code: error.code, ...(body.otherProjectId === undefined ? {} : { otherProjectId: text(body.otherProjectId) ? body.otherProjectId : null }) };
    default:
      return null;
  }
}

/**
 * The server paces its look for earlier payments: prepareDeposit or reconcileDeposits asked within 15 seconds of the
 * last look for the same project and wallet is answered 429 look_throttled, and nothing is released. Returns how
 * long the server asks the page to wait, in milliseconds: the answer's retryAfterSeconds, else its Retry-After
 * header, else the pace itself. Null for every other error.
 */
export function lookRetryAfterMs(error: unknown): number | null {
  if (errorCode(error) !== 'look_throttled') return null;
  const seconds = (error as { details?: { retryAfterSeconds?: unknown } }).details?.retryAfterSeconds;
  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1000);
  const retryAt = (error as { retryAt?: unknown }).retryAt;
  if (typeof retryAt === 'number' && Number.isFinite(retryAt)) return Math.max(1_000, retryAt - Date.now());
  return 15_000;
}

/**
 * What POST /deposits/reconcile answers: the funding after the server settled an earlier attempt from the ledger and
 * read the owner's payment history up to now, how many payments it recorded while doing so, and what still stands
 * in the way of paying. Never a transaction.
 * attempt: the project's reservation if one is still unresolved. `mine`: it belongs to the asking window's key.
 * `pastLimit`: it is past its time limit by the server's clock, but the ledger has not yet proven that it expired.
 * `txHash`: the reserved transaction's hash when the server names it (64 hex, lower case here), else null.
 * otherProjectId: this wallet's unresolved reservation on another project, if any.
 * serverTime: the server's own time when it answered (milliseconds since 1970), when the answer states it.
 * A server build that does not send pastLimit, otherProjectId or serverTime reads as false, null and null.
 */
export type ReconcileResult = {
  funding: Funding;
  recorded: number;
  attempt: { route: string; state: 'PREPARED'; amountAtomic: string; validUntil: string; mine: boolean; pastLimit: boolean; txHash: string | null; kind?: 'CONVERSION' } | null;
  otherProjectId: string | null;
  serverTime: number | null;
};

/** The refusals of POST /deposits/reconcile that carry a meaning of their own for the page. */
export type ReconcileRefusal = { code: 'history_incomplete' | 'history_unreachable' | 'horizon_unavailable' | 'attempt_unverifiable' };

/** The server answered, but not with something this page can read: nothing can be said about earlier payments on it. */
export class ReconcileUnreadableError extends Error {
  constructor() {
    super("NovaGift's answer about earlier payments could not be read.");
    this.name = 'ReconcileUnreadableError';
  }
}

function readReconciled(value: unknown): ReconcileResult | null {
  const answer = value as { funding?: unknown; recorded?: unknown; attempt?: unknown; otherProjectId?: unknown; serverTime?: unknown } | null;
  if (!answer || typeof answer !== 'object' || !isFunding(answer.funding)) return null;
  const recorded = typeof answer.recorded === 'number' && Number.isInteger(answer.recorded) && answer.recorded > 0 ? answer.recorded : 0;
  // Missing (a server build before the field) is no other project; anything else must be a project's id.
  if (answer.otherProjectId != null && typeof answer.otherProjectId !== 'string') return null;
  const otherProjectId = answer.otherProjectId ? answer.otherProjectId : null;
  const serverTime = timeLimitOf(answer.serverTime);
  // The server always says null or which reservation stands. An answer that says neither is no word that nothing was
  // paid: a payment held in this browser would be dropped on it.
  if (answer.attempt === undefined) return null;
  if (answer.attempt === null) return { funding: answer.funding, recorded, attempt: null, otherProjectId, serverTime };
  const attempt = answer.attempt as { route?: unknown; state?: unknown; amountAtomic?: unknown; validUntil?: unknown; mine?: unknown; pastLimit?: unknown; txHash?: unknown; kind?: unknown };
  // Whose reservation it is decides what the page says: an answer that does not say so is not guessed at.
  if (typeof attempt !== 'object' || attempt.state !== 'PREPARED' || typeof attempt.mine !== 'boolean') return null;
  // Its time limit tells it from the payment held here when the server names no hash.
  if (timeLimitOf(attempt.validUntil) === null) return null;
  // Missing reads as not past its limit; a value that is neither yes nor no is not guessed at either.
  if (attempt.pastLimit != null && typeof attempt.pastLimit !== 'boolean') return null;
  return {
    funding: answer.funding,
    recorded,
    attempt: {
      route: String(attempt.route ?? ''),
      state: 'PREPARED',
      amountAtomic: String(attempt.amountAtomic ?? ''),
      validUntil: String(attempt.validUntil ?? ''),
      mine: attempt.mine,
      pastLimit: attempt.pastLimit === true,
      txHash: typeof attempt.txHash === 'string' && /^[0-9a-f]{64}$/i.test(attempt.txHash) ? attempt.txHash.toLowerCase() : null,
      ...(attempt.kind === 'CONVERSION' ? { kind: 'CONVERSION' as const } : {}),
    },
    otherProjectId,
    serverTime,
  };
}

/**
 * Asks the server to look, without paying (owner only): it settles an earlier attempt from the ledger and reads the
 * owner's payment history up to now, recording what it finds. It never builds, reserves or releases a transaction.
 * `key` is this window's own key, as for prepareDeposit, so the server can say whether an unresolved reservation
 * is this window's. A refusal is thrown as an ApiError (see reconcileRefusal); an answer that cannot be read as
 * ReconcileUnreadableError.
 */
export async function reconcileDeposits(projectId: string, key: string): Promise<ReconcileResult> {
  let answer: unknown;
  try {
    answer = await requestJson<unknown>(`/api/qr/projects/${projectId}/deposits/reconcile`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: {},
      auth: true,
      messages: PREPARE_MESSAGES,
    });
  } catch (error) {
    if (error instanceof SyntaxError) throw new ReconcileUnreadableError();
    throw error;
  }
  const reconciled = readReconciled(answer);
  if (!reconciled) throw new ReconcileUnreadableError();
  return reconciled;
}

/** For a refused reconcileDeposits: the refusal, or null when the error is not one of the named ones (another code, a lost connection). */
export function reconcileRefusal(error: unknown): ReconcileRefusal | null {
  if (!(error instanceof ApiError)) return null;
  const { code } = error;
  return code === 'history_incomplete' || code === 'history_unreachable' || code === 'horizon_unavailable' || code === 'attempt_unverifiable' ? { code } : null;
}

/**
 * The server's own time in prepare's 200 answer (serverTime, as in the refusals), in milliseconds since 1970: with
 * the reservation's time limit in the same answer it says how much time is left, whatever this device's clock shows.
 * Null when the answer states none (a server build before the field) or one that cannot be read.
 */
export function preparedServerTime(prepared: PreparedDeposit): number | null {
  return timeLimitOf((prepared as { serverTime?: unknown }).serverTime);
}

/**
 * The server's own time in a refusal (serverTime), in milliseconds since 1970, when the refusal states one: what a
 * reservation's time limit in the same answer is compared with, so that this device's clock is not asked. Null
 * when it states none, or when the error is no refusal.
 */
export function refusalServerTime(error: unknown): number | null {
  if (!(error instanceof ApiError)) return null;
  return timeLimitOf((error.details as { serverTime?: unknown } | undefined)?.serverTime);
}

/**
 * For a payment_expired refusal: the time limit of the reservation it is about, when the refusal states it (as
 * attempt.validUntil, or validUntil). Null otherwise.
 */
export function expiredAttemptLimit(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.code !== 'payment_expired') return null;
  const body = error.details as { attempt?: { validUntil?: unknown } | null; validUntil?: unknown } | undefined;
  return timeLimitOf(body?.attempt?.validUntil) ?? timeLimitOf(body?.validUntil);
}

/**
 * A reservation's time limit in milliseconds since 1970, for display: from an ISO time, or from a number of
 * seconds or milliseconds. Null when it cannot be read.
 */
export function timeLimitOf(validUntil: unknown): number | null {
  if (typeof validUntil === 'number') return Number.isFinite(validUntil) && validUntil > 0 ? (validUntil < 1e12 ? validUntil * 1000 : validUntil) : null;
  if (typeof validUntil !== 'string' || validUntil === '') return null;
  if (/^\d+$/.test(validUntil)) return timeLimitOf(Number(validUntil));
  const at = Date.parse(validUntil);
  return Number.isFinite(at) ? at : null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Records a deposit, asking again while the API answers deposit_not_found:
 * a just-submitted payment can take a few ledgers to show up on Horizon.
 * Every other error is final and is thrown at once.
 */
export async function recordDepositWhenSeen(
  projectId: string,
  txHash: string,
  { attempts = 10, delayMs = 2000, wait = sleep }: { attempts?: number; delayMs?: number; wait?: (ms: number) => Promise<unknown> } = {},
): Promise<DepositResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await recordDeposit(projectId, txHash);
    } catch (error) {
      if (errorCode(error) !== 'deposit_not_found' || attempt >= attempts) throw error;
      await wait(delayMs);
    }
  }
}

export function activateProject(projectId: string): Promise<unknown> {
  return requestJson(`/api/qr/projects/${projectId}/activate`, { method: 'POST', auth: true });
}

/**
 * Emails one ticket link. Reserves nothing and moves no funds. A ticket already exported as a file is
 * refused (409 ticket_already_exported) unless the host says nobody has it (allowExported).
 */
export function sendTicketInvite(eventId: string, invite: { email: string; codeId: string; allowExported?: boolean }): Promise<{ invited: true }> {
  return requestJson(`/api/qr/events/${eventId}/invites`, { method: 'POST', body: invite, auth: true });
}

/** Makes more tickets for an event; it reserves nothing and moves no funds. */
export function generateTickets(eventId: string, count: number): Promise<{ created: number }> {
  return requestJson(`/api/qr/events/${eventId}/codes`, { method: 'POST', body: { count }, auth: true });
}

/** A ticket the server recorded as handed out as a file. */
export type HandedOutTicket = { id: string; code: string; exportedAt: string };

/**
 * Records tickets as handed out (exported) before any file or link leaves Studio, and answers with exactly
 * the tickets that may go in it: never one that is emailed, used, held or assigned. Omitted codeIds means
 * every ticket of the event. An empty list is a normal answer; repeating an export returns the same tickets.
 */
export async function handoutTickets(eventId: string, codeIds?: string[]): Promise<HandedOutTicket[]> {
  const { codes } = await requestJson<{ codes: HandedOutTicket[] }>(`/api/qr/events/${eventId}/handouts`, {
    method: 'POST',
    body: codeIds ? { codeIds } : {},
    auth: true,
  });
  return codes;
}

/** Stops new claims on an ACTIVE QR event; saved spots stay redeemable until they expire. */
export function endProject(projectId: string): Promise<unknown> {
  return requestJson(`/api/qr/projects/${projectId}/end`, { method: 'POST', auth: true });
}

export type RefundResult = { refundAtomic: string; payout: Payout; funding: Funding };

/**
 * Returns the event's unspent funds (available + excess) to the owner's wallet. `expectedRefundAtomic` is the
 * amount the sender reviewed, in whole stroops: the server takes back exactly that or nothing, and answers
 * 409 `refund_amount_changed` with `currentRefundAtomic` when it no longer matches (see amountNowRefundable).
 */
export function refundUnspent(projectId: string, expectedRefundAtomic: bigint): Promise<RefundResult> {
  return requestJson(`/api/qr/projects/${projectId}/refund`, {
    method: 'POST',
    body: { expectedRefundAtomic: expectedRefundAtomic.toString() },
    auth: true,
    messages: REFUND_MESSAGES,
  });
}

/**
 * For a refused Take back: the amount the server says can be taken back now (`refund_amount_changed`), in
 * stroops; `undefined` when the refusal is another one, `null` when it carries no usable amount.
 */
export function amountNowRefundable(error: unknown): bigint | null | undefined {
  if (!(error instanceof ApiError) || error.code !== 'refund_amount_changed') return undefined;
  const current = (error.details as { currentRefundAtomic?: unknown } | undefined)?.currentRefundAtomic;
  return typeof current === 'string' && /^(0|[1-9]\d*)$/.test(current) ? BigInt(current) : null;
}

/**
 * queued: the payout will be sent again; checking: the ledger is asked once more about the earlier payment before anything
 * is sent; already_paid: it had in fact reached the ledger and is now recorded.
 */
export type RetryOutcome = 'queued' | 'checking' | 'already_paid';

/**
 * Sends a failed payout or refund again (owner only). The API first checks the
 * ledger for the payout's earlier transaction, so a payment that had in fact
 * landed is recorded instead of being paid twice.
 */
export async function retryPayout(payoutId: string): Promise<RetryOutcome> {
  const { outcome } = await requestJson<{ success: boolean; outcome?: 'requeued' | 'checking' | 'already_paid' }>(
    `/api/outbox/${encodeURIComponent(payoutId)}/retry`,
    { method: 'POST', body: {}, auth: true, messages: RETRY_MESSAGES },
  );
  return outcome === 'already_paid' || outcome === 'checking' ? outcome : 'queued';
}

/** For a 400 job_not_failed: whether the payout is already being retried or had already been paid. */
export function retryRefusalOutcome(error: unknown): 'already_retrying' | 'already_paid' | null {
  const outcome = (error as { details?: { outcome?: unknown } } | null)?.details?.outcome;
  return outcome === 'already_paid' || outcome === 'already_retrying' ? outcome : null;
}

/** What a refund may return right now: everything not paid, held or already refunded. */
export function refundableAtomic(funding: Funding): bigint {
  return BigInt(funding.availableAtomic) + BigInt(funding.excessAtomic);
}

export type SavedSpot = {
  id: string;
  email: string;
  status: 'ISSUED' | 'REDEEMED' | 'EXPIRED';
  reservedAmount: string;
  issuedAt: string;
  expiresAt: string;
  redeemedAt: string | null;
  walletAddress: string | null;
  /** EXPIRED before its expiry time by the server's clock (released by the host); missing counts as false. */
  endedEarly?: boolean;
};

/** Save My Spot passes of a QR event (owner only). Holds guests' emails, so it is never exported with links. */
export async function fetchSavedSpots(projectId: string): Promise<SavedSpot[]> {
  const { claimPasses } = await requestJson<{ claimPasses: SavedSpot[] }>(
    `/api/qr/projects/${projectId}/claim-passes`,
    { auth: true },
  );
  return claimPasses;
}

/** What a refused release means to the host (the server's own words are written for the API). */
const RELEASE_MESSAGES: Record<string, string> = {
  pass_redeemed: 'The guest has already claimed this spot, so it can no longer be released.',
  pass_not_found: 'This saved spot was not found. Refresh the page to see the current list.',
};

/**
 * Release spot (owner only): ends a saved spot that is still waiting, through the existing revoke endpoint.
 * The guest's link stops working, the guest is not told, and the held amount returns to the event's budget.
 */
export function releaseSavedSpot(projectId: string, passId: string): Promise<{ success: boolean }> {
  return requestJson(`/api/qr/projects/${projectId}/claim-passes/${passId}/revoke`, {
    method: 'POST',
    auth: true,
    messages: RELEASE_MESSAGES,
  });
}

export async function fetchPayouts(projectId: string): Promise<Payout[]> {
  const { payouts } = await requestJson<{ payouts: Payout[] }>(`/api/outbox/projects/${projectId}/payouts`, {
    auth: true,
  });
  return payouts;
}
