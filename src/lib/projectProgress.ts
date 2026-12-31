/**
 * Gift progress (opened / pending / expired): one rule for the projects list, the
 * project page and the rig's own checks. Pure, with no app or browser imports, so a
 * Playwright spec can import it too.
 */
export type Progress = { opened: number; pending: number; expired: number };

/** The server's window states in which no new ticket claim can start (saved spots may still be collected). */
export const CLOSED_WINDOWS: ReadonlySet<string> = new Set(['redemption-only', 'ended']);

/**
 * Gifts whose payout is confirmed, from the event's confirmed total and its per-gift
 * amount. An API without those totals can only report claims.
 */
export function paidGifts(paidAtomic: string | null | undefined, amountAtomic: string | null | undefined, claimed: number): number {
  const perGift = BigInt(amountAtomic || '0');
  if (paidAtomic == null || perGift <= 0n) return claimed;
  return Number(BigInt(paidAtomic) / perGift);
}

export interface QrCounts {
  /** Tickets printed. */
  generated: number;
  /** Gifts the event gives. Tickets beyond them stand for no gift, so they are not counted. */
  gifts?: number;
  /** Tickets claimed (by a scan or by a redeemed saved spot). */
  claimed: number;
  /** Claims whose payout is confirmed on the ledger. */
  paid: number;
  /** Tickets held by a saved spot that has not expired. */
  savedSpots: number;
  /** The server's own window status ('upcoming', 'active', 'grace', 'redemption-only', 'ended'). */
  windowStatus?: string | null;
}

/** A count as a whole number of gifts: anything negative, fractional or missing counts as 0. */
const count = (n: number) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/**
 * A QR event's progress.
 * - opened: the payout is confirmed on the ledger (a claim alone is not enough);
 * - pending: claimed but not confirmed yet, held by a saved spot that is still valid,
 *   or unclaimed while the event still takes claims (including its grace period);
 * - expired: unclaimed once the server says the event takes no new claims (after its
 *   grace period, or ended by the host).
 * The browser's clock is never used: the server's (the simulator's) clock decides.
 *
 * The counts come from separate reads and may describe slightly different moments
 * (a payout confirmed after the claim count was read, say). Each one is capped by
 * what is left, so opened + pending + expired always equals the tickets printed, or
 * the gifts when there are fewer of them.
 */
export function qrProgress({ generated, gifts, claimed, paid, savedSpots, windowStatus }: QrCounts): Progress {
  const total = gifts ? Math.min(count(generated), count(gifts)) : count(generated);
  const opened = Math.min(count(paid), total);
  // A confirmed payout was claimed, even if the claim count was read before it.
  const claimedNow = Math.min(Math.max(count(claimed), opened), total);
  const inFlight = claimedNow - opened;
  const held = Math.min(count(savedSpots), total - claimedNow);
  const unclaimed = total - claimedNow - held;
  return windowStatus && CLOSED_WINDOWS.has(windowStatus)
    ? { opened, pending: inFlight + held, expired: unclaimed }
    : { opened, pending: unclaimed + held + inFlight, expired: 0 };
}

/**
 * A STANDARD project's progress: opened once a gift's payout is confirmed, expired once
 * its link has expired. Opened + pending + expired always equals the recipients.
 */
export function standardProgress({ recipients, paid, expired }: { recipients: number; paid: number; expired: number }): Progress {
  const total = count(recipients);
  const opened = Math.min(count(paid), total);
  const gone = Math.min(count(expired), total - opened);
  return { opened, pending: total - opened - gone, expired: gone };
}
