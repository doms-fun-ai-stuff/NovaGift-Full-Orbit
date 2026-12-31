import fs from 'node:fs';

/**
 * Business-time clock.
 *
 * Returns real time by default. In a test rig (NOVAGIFT_TEST_CLOCK=1 and
 * NODE_ENV explicitly development or test) it adds an offset, in milliseconds, read from
 * the file named by NOVAGIFT_CLOCK_FILE. The API, worker and scheduler are
 * separate processes, so they share the offset through that file.
 *
 * Use it for event windows, pass expiry and reminder timing. Outbox runAfter and
 * locks, session expiry and Stellar time bounds must stay on real time: use
 * new Date() for those.
 */

const RECHECK_MS = 250;

let cachedOffsetMs = 0;
let cachedMtimeMs = -1;
let lastCheckedAt = 0;

function testClockEnabled(): boolean {
  // NODE_ENV must be named explicitly: a deployment that forgot to set it must
  // never accept a shifted clock.
  const nodeEnv = process.env.NODE_ENV;
  return (
    process.env.NOVAGIFT_TEST_CLOCK === '1' &&
    (nodeEnv === 'development' || nodeEnv === 'test') &&
    Boolean(process.env.NOVAGIFT_CLOCK_FILE)
  );
}

/** Offset currently applied to business time, in milliseconds (0 outside a test rig). */
export function clockOffsetMs(): number {
  if (!testClockEnabled()) return 0;

  const realNow = Date.now();
  if (realNow - lastCheckedAt < RECHECK_MS) return cachedOffsetMs;
  lastCheckedAt = realNow;

  try {
    const file = process.env.NOVAGIFT_CLOCK_FILE as string;
    const { mtimeMs } = fs.statSync(file);
    if (mtimeMs !== cachedMtimeMs) {
      const parsed = Number.parseInt(fs.readFileSync(file, 'utf8').trim(), 10);
      cachedOffsetMs = Number.isFinite(parsed) ? parsed : 0;
      cachedMtimeMs = mtimeMs;
    }
  } catch {
    // No clock file means no offset.
    cachedOffsetMs = 0;
    cachedMtimeMs = -1;
  }
  return cachedOffsetMs;
}

/** Current business time. */
export function now(): Date {
  return new Date(Date.now() + clockOffsetMs());
}
