import { useEffect, useState, type RefObject } from 'react';

export type PollSchedule = { fastMs: number; slowMs: number; fastForMs: number; stopAfterMs: number };

/** Ticket lookups are cheap: every 4 s for a minute, then every 15 s, for ten minutes in all. */
export const TICKET_RECEIPT_POLL: PollSchedule = { fastMs: 4000, slowMs: 15000, fastForMs: 60_000, stopAfterMs: 600_000 };
/** Pass lookups are rate limited (30 per 5 minutes per IP), so they stay at 15 s throughout. */
export const PASS_RECEIPT_POLL: PollSchedule = { fastMs: 15000, slowMs: 15000, fastForMs: 0, stopAfterMs: 600_000 };

/** Delay before the next look at a pending payout, or false once polling should stop. */
export function receiptPollDelay(elapsedMs: number, schedule: PollSchedule): number | false {
  if (elapsedMs >= schedule.stopAfterMs) return false;
  return elapsedMs < schedule.fastForMs ? schedule.fastMs : schedule.slowMs;
}

/** Milliseconds since the polling clock started (0 before it starts). */
export function sincePollStart(clock: RefObject<number | null>): number {
  return clock.current === null ? 0 : Date.now() - clock.current;
}

/**
 * Starts `clock` when a payout starts being awaited and reports when the
 * schedule has run out, so the page can say how to check later instead of
 * polling forever. The caller's query reads the same clock for its interval.
 */
export function useReceiptDeadline(awaiting: boolean, clock: RefObject<number | null>, schedule: Pick<PollSchedule, 'stopAfterMs'>): boolean {
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (!awaiting) {
      clock.current = null;
      return;
    }
    clock.current = Date.now();
    setTimedOut(false);
    const timer = setTimeout(() => setTimedOut(true), schedule.stopAfterMs);
    return () => clearTimeout(timer);
  }, [awaiting, clock, schedule.stopAfterMs]);

  return awaiting && timedOut;
}

// Allow time for the last guest in a busy venue. Jitter keeps a room full of
// phones that started together from making every subsequent request together.
export const VENUE_RECEIPT_POLL = { stopAfterMs: 30 * 60_000 };

const LATE_PACE_FROM_MS = 300_000;

export function venuePollDelay(elapsedMs: number): number | false {
  if (elapsedMs >= VENUE_RECEIPT_POLL.stopAfterMs) return false;
  const [low, high] = elapsedMs < 30_000 ? [6, 10]
    : elapsedMs < 120_000 ? [18, 30]
    : elapsedMs < LATE_PACE_FROM_MS ? [40, 60] : [60, 90];
  return Math.round((low + Math.random() * (high - low)) * 1000);
}

/**
 * A payout that could not be confirmed changes only if the host retries it, so it is
 * checked at the slowest pace from the start, within the same overall limit.
 */
export function lateVenuePollDelay(elapsedMs: number, stopAfterMs: number = VENUE_RECEIPT_POLL.stopAfterMs): number | false {
  if (elapsedMs >= stopAfterMs) return false;
  return venuePollDelay(Math.max(elapsedMs, LATE_PACE_FROM_MS));
}

/**
 * Is this the window the person is using right now? The closely spaced looks after a claim are for them alone:
 * a second visible window on the same gift would spend the shared allowance (pass lookups are counted per
 * address) for nobody (review R2). Follows focus, blur and visibility.
 */
export function useTabFocused(): boolean {
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const sync = () => setFocused(document.hasFocus());
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  return focused;
}

/**
 * The server refused a look at this pass for asking too often (429), until a time it named. That time is kept
 * for the pass (by a digest of its link, never the link) where a reload and the other windows of this browser
 * find it, so none of them asks again before it (review R2). Never trusted beyond PASS_HOLD_CAP_MS: a clock set
 * back must not shut a gift for hours.
 */
const PASS_HOLD_PREFIX = 'novagift.pass.wait.';
export const PASS_HOLD_CAP_MS = 10 * 60_000;
export const passHoldKey = (digest: string) => `${PASS_HOLD_PREFIX}${digest}`;

/** When this pass may be looked at again (ms since epoch), or 0 when nothing stands in the way. */
export function passHeldUntil(digest: string): number {
  try {
    const until = Number(localStorage.getItem(passHoldKey(digest)));
    const now = Date.now();
    if (!Number.isFinite(until) || until <= now) {
      if (until) localStorage.removeItem(passHoldKey(digest));
      return 0;
    }
    if (until <= now + PASS_HOLD_CAP_MS) return until;
    // Further away than any refusal lasts (a clock set back since): believed for the cap from now, once.
    localStorage.setItem(passHoldKey(digest), String(now + PASS_HOLD_CAP_MS));
    return now + PASS_HOLD_CAP_MS;
  } catch {
    return 0;
  }
}

/** Remembers a refusal that asks for `waitMs` more; returns when the pass may be looked at again. */
export function holdPass(digest: string, waitMs: number): number {
  const until = Math.max(passHeldUntil(digest), Date.now() + Math.min(Math.max(0, waitMs), PASS_HOLD_CAP_MS));
  try {
    localStorage.setItem(passHoldKey(digest), String(until));
  } catch {
    // Storage unavailable: this page still waits.
  }
  return until;
}
