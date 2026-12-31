import sha256 from 'crypto-js/sha256';
import type { Ticket } from '@/api/guest.api';
import { ApiError } from '@/lib/api/errors';

// Available on a phone using the local rig over HTTP as well as in a secure context.
export function ticketKey(code: string): string {
  return 'nv.qr.v1.' + sha256(code).toString();
}

/**
 * One claim this tab sent. `earlier` keeps the destinations of this tab's earlier attempts that were
 * not refused: a later attempt, or its refusal, must not erase a claim that may have committed late.
 */
type Attempt = { id: string; startedAt: number; destinationKey: string; refused?: boolean; earlier?: string[] };
export type TicketRecovery = Attempt | { startedAt: number; sharedDestinations: string[] } | null;
const destinationKey = (key: string, wallet: string) => sha256(key + ':' + wallet).toString();
const DIGEST = /^[a-f0-9]{64}$/;
// The claim limit allows ten attempts per ticket in five minutes; this keeps a day of them.
const MAX_EARLIER = 20;

/** Destinations this tab's attempts may have claimed to: a refused request claimed nothing. */
function possibleDestinations(recovery: TicketRecovery): string[] {
  if (!recovery || !('destinationKey' in recovery)) return [];
  const earlier = recovery.earlier ?? [];
  return recovery.refused ? earlier : [...earlier, recovery.destinationKey];
}

/** `previous` is what this tab already knew; other tabs' shared attempts are never adopted. */
export function beginAttempt(key: string, wallet: string, previous: TicketRecovery = null): Attempt {
  const id = crypto.getRandomValues(new Uint32Array(4)).join('-');
  const earlier = [...new Set(possibleDestinations(previous))].slice(-MAX_EARLIER);
  return { id, startedAt: Date.now(), destinationKey: destinationKey(key, wallet), ...(earlier.length ? { earlier } : {}) };
}

export function saveRetryAt(key: string, retryAt: number) {
  try {
    localStorage.setItem(key, String(retryAt));
  } catch {
    // Private browsers may deny storage. The page still keeps its own deadline.
  }
}

export function readRetryAt(key: string): number {
  try {
    const deadline = Number(localStorage.getItem(key));
    if (Number.isSafeInteger(deadline) && deadline > Date.now()) return deadline;
  } catch {
    // Continue with in-page state.
  }
  return 0;
}

/**
 * A reload follows this tab's submission. A new tab can also recover a closed
 * tab's attempt. Independent slots prevent a second tab (even one submitting
 * the same wallet) from erasing a possible winner before its response arrives.
 */
export function saveAttempt(key: string, attempt: Attempt) {
  try {
    sessionStorage.setItem(key, JSON.stringify(attempt));
  } catch {
    // Shared recovery can still show a neutral receipt when tabs disagree.
  }
  try {
    const prefix = key + '.attempt.';
    // Every attempt has its own slot here, so another tab never inherits this tab's earlier ones.
    const value = JSON.stringify({ ...attempt, earlier: undefined });
    if (attempt.refused) {
      // One shared refusal marker is enough to tell a fresh tab to stay neutral.
      localStorage.setItem(prefix + 'refused', value);
      localStorage.removeItem(prefix + attempt.id);
    } else {
      localStorage.setItem(prefix + attempt.id, value);
    }
  } catch {
    // No storage access: keep recovery in memory.
  }
}

function readAttempt(storage: Storage, key: string): Attempt | null {
  try {
    const saved = storage.getItem(key);
    if (!saved) return null;
    const value = JSON.parse(saved);
    const age = Date.now() - value?.startedAt;
    if (Number.isSafeInteger(value?.startedAt) && age >= 0 && age < 86_400_000 &&
        typeof value.destinationKey === 'string' && DIGEST.test(value.destinationKey) &&
        (value.earlier === undefined || (Array.isArray(value.earlier) && value.earlier.every((d: unknown) => typeof d === 'string' && DIGEST.test(d))))) {
      return value;
    }
    storage.removeItem(key);
  } catch {
    // Ignore malformed or unavailable storage.
  }
  return null;
}

export function readRecovery(key: string): TicketRecovery {
  try {
    const own = readAttempt(sessionStorage, key);
    if (own) return own;
  } catch {
    // Even accessing sessionStorage can throw.
  }
  try {
    const entries = Object.keys(localStorage)
      .filter((name) => name.startsWith(key + '.attempt.'))
      .map((name) => readAttempt(localStorage, name))
      .filter((entry): entry is Attempt => !!entry);
    if (entries.length <= 1) return entries[0] ?? null;
    return {
      startedAt: Math.max(...entries.map((entry) => entry.startedAt)),
      sharedDestinations: entries.filter((entry) => !entry.refused).map((entry) => entry.destinationKey),
    };
  } catch {
    return null;
  }
}

/** What a page says about a gift after a lost answer: while nothing could be read, and once a read found it still waiting. */
export const ANSWER_LOST = {
  unknown: 'The answer did not arrive, so we do not know yet whether this gift was collected. Check again: that only looks, it collects nothing.',
  waiting: 'The answer did not arrive, so this page looked again: this gift is not collected yet. You can collect it now.',
};

/** Network interruption, unreadable response or an intermediary error can hide a committed claim. */
export function uncertainClaim(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.isNetworkError) return true;
  if (error.code === 'horizon_unavailable' || error.code === 'usdc_unavailable') return false;
  return error.status === 408 || (error.status ?? 500) >= 500;
}

// An ACTIVE read may race the original POST. Only a successful read started
// after the wait can offer another explicit confirmation.
const RECHECK_AFTER_MS = 20_000;

export function ticketOutcome(
  key: string,
  attempt: TicketRecovery,
  accepted: boolean,
  ticket: Ticket | undefined,
  readAt: number,
) {
  if (!attempt) return 'ordinary';
  if (ticket?.status === 'RESERVED' || ticket?.status === 'EXPIRED' || ticket?.reserved) return 'ordinary';
  if (ticket?.status === 'USED') {
    // A refusal proves only that its own request claimed nothing; an earlier attempt from this tab may have.
    if ('refused' in attempt && attempt.refused && !attempt.earlier?.length) return 'other';
    const payout = ticket.payout;
    if (payout) {
      if (payout.kind !== 'QR' || !payout.destination) return 'other';
      const destination = destinationKey(key, payout.destination);
      if ('sharedDestinations' in attempt) return attempt.sharedDestinations.includes(destination) ? 'shared' : 'other';
      return possibleDestinations(attempt).includes(destination) ? 'matched' : 'other';
    }
  }
  if (accepted) return 'accepted';
  if (ticket?.status === 'ACTIVE') {
    if ('refused' in attempt && attempt.refused && readAt >= attempt.startedAt) return 'ordinary';
    if (readAt - attempt.startedAt >= RECHECK_AFTER_MS) return 'available';
  }
  return 'checking';
}
