import { ApiError } from '@/lib/api/errors';
import { withStop } from '@/lib/formatTime';

let lastWall: number | null = null;
let steady = 0;

/**
 * A clock for ordering and ageing the money figures that never runs backwards: when the device clock is set back,
 * it pauses instead, so a reading never looks older than the one before it and an age never shrinks. Time that
 * passes while the device sleeps, or a clock set forward, counts as time passed (figures may then be marked out of
 * date until the next reading, which is the safe side). In milliseconds; equal to Date.now() until the clock is set back.
 */
export function steadyNow(): number {
  const wall = Date.now();
  if (lastWall === null) steady = wall;
  else if (wall > lastWall) steady += wall - lastWall;
  lastWall = wall;
  return steady;
}

/** A moment on the steady clock, as the device clock shows it now (for display only). */
export const wallTime = (steadyMs: number): number => Date.now() - (steadyNow() - steadyMs);

/** The last failed attempt to read the money figures, and when the next one is due (steady clock). */
export type MoneyFailure = { at: number; rateLimited: boolean; retryAt: number };

/**
 * How current the money figures on a Studio page are. asOf: when the reading they come from was taken (steady
 * clock; null before the first one). live: the page keeps reading them by itself, so they can fall behind.
 */
export type MoneyFreshness = {
  asOf: number | null;
  /** A list that is read only when it can have changed: when it was last seen that it cannot have changed since asOf. */
  checked?: number | null;
  failure: MoneyFailure | null;
  live: boolean;
  staleAfterMs: number;
  /** Nothing shown can change any more (the event ended, nothing is left, every payment settled): figures are final. */
  final?: boolean;
  /** The balances and the project or payout rows still disagreed after a second reading. */
  reconciling?: boolean;
  /** Shown again after being hidden, with a read put off meanwhile that has not landed yet. */
  catchingUp?: boolean;
};

/** Without a usable Retry-After, a refused read waits this long (the API's limits count per minute). */
export const DEFAULT_LIMIT_WAIT_MS = 30_000;
/** A refused read is never asked again sooner than this, whatever the server says. */
const MIN_WAIT_MS = 1_000;
/** Nor later than this: a longer wait is shown but capped. */
const MAX_WAIT_MS = 10 * 60_000;
/** Other failures (a dropped connection, a 5xx) wait a little longer each time. */
const BACKOFF_MS = [5_000, 10_000, 20_000, 40_000, 60_000];

export const isRateLimited = (error: unknown): boolean => error instanceof ApiError && error.status === 429;

/**
 * The server refused a host action for a reason in the data (nothing left to take back, already ended, not funded):
 * the page's figures were behind what happened elsewhere, so it must read them again at once. Not a request limit
 * (wait for it), not a signed-out session, not a network failure.
 */
export const contradictsPage = (error: unknown): boolean =>
  error instanceof ApiError && !!error.status && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 429;

/**
 * When to read again after a failed read (steady clock): when a 429 said to (Retry-After), else after a growing
 * pause. Never at once.
 */
export function nextAttemptAt(error: unknown, failures: number, now: number = steadyNow()): number {
  if (isRateLimited(error)) {
    // Retry-After was turned into a device-clock deadline as the answer arrived: keep only the wait it asks for.
    const asked = (error as ApiError).retryAt;
    const wait = asked === undefined ? DEFAULT_LIMIT_WAIT_MS : asked - Date.now();
    return now + Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, wait));
  }
  return now + BACKOFF_MS[Math.min(Math.max(failures, 1), BACKOFF_MS.length) - 1];
}

/**
 * refused: the last read was refused (HTTP 429); failed: it failed otherwise; old: no reading for longer than expected;
 * reconciling: the money figures of the last reading did not agree.
 */
export type Staleness = { reason: 'refused' | 'failed' | 'old' | 'reconciling' | 'catching-up'; retryAt: number | null };

/** Whether the figures must be marked as possibly out of date right now, and why. */
export function staleness(freshness: MoneyFreshness, now: number): Staleness | null {
  if (freshness.failure) return { reason: freshness.failure.rateLimited ? 'refused' : 'failed', retryAt: freshness.failure.retryAt };
  if (freshness.reconciling) return { reason: 'reconciling', retryAt: null };
  if (freshness.catchingUp) return { reason: 'catching-up', retryAt: null };
  const seen = Math.max(freshness.asOf ?? 0, freshness.checked ?? 0);
  if (freshness.live && !freshness.final && freshness.asOf !== null && now - seen > freshness.staleAfterMs) return { reason: 'old', retryAt: null };
  return null;
}

const clock = (steadyMs: number) => new Date(wallTime(steadyMs)).toLocaleTimeString();

/** Plain words for figures that may be out of date: since when, why, and when NovaGift reads them again. */
export function staleText(stale: Staleness, asOf: number | null): string {
  const from = asOf === null ? 'These figures may be out of date.' : `These figures are from ${clock(asOf)} and may be out of date.`;
  if (stale.reason === 'refused' && stale.retryAt !== null) {
    return `${from} NovaGift was asked to wait before reading them again (too many requests); it will try again at ${withStop(clock(stale.retryAt))}`;
  }
  if (stale.reason === 'failed' && stale.retryAt !== null) return `${from} NovaGift could not read them just now; it will try again at ${withStop(clock(stale.retryAt))}`;
  if (stale.reason === 'catching-up') return `${from} This window was hidden: NovaGift is catching up with what changed meanwhile.`;
  if (stale.reason === 'reconciling') {
    return `The project’s money figures did not agree when they were read at ${withStop(asOf === null ? 'the last reading' : clock(asOf))} NovaGift is reading them again while they are being reconciled.`;
  }
  return `${from} NovaGift is reading them again.`;
}
