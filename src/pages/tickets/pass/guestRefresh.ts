import { ApiError } from '@/lib/api/errors';

/** Only HTTP retry deadlines use client wall time (as returned by requestJson).
 * Count the remaining delay down on the same monotonic timer as the poll. */
export function retryDeadline(error: unknown) {
  if (!(error instanceof ApiError) || error.status !== 429) return 0;
  const delay = error.retryAt == null ? 60_000 : Math.max(1000, error.retryAt - Date.now());
  return performance.now() + delay;
}
