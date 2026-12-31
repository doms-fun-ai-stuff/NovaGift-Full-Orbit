import { ApiError } from './errors';

/** Auth/session error codes that should never be retried. */
const NON_RETRYABLE_CODES = new Set([
  'AUTH_REQUIRED',
  'WALLET_DISCONNECTED',
  'VERIFY_FAILED',
  'SESSION_EXPIRED',
  'WALLET_SESSION_STALE',
  'FORBIDDEN',
]);

/** HTTP statuses that are definitively non-retryable. */
const NON_RETRYABLE_STATUSES = new Set([401, 403, 404]);

const MAX_RETRIES = 2;

/**
 * React Query retry callback for the projects query.
 * Returns true if the request should be retried.
 */
export function shouldRetryProjectsQuery(
  error: unknown,
  failureCount: number,
): boolean {
  if (failureCount >= MAX_RETRIES) return false;

  if (error instanceof ApiError) {
    if (error.code && NON_RETRYABLE_CODES.has(error.code)) return false;
    if (error.status && NON_RETRYABLE_STATUSES.has(error.status)) return false;
    // Network errors & 5xx are retryable
    return true;
  }

  // Unknown error shape — allow a couple of retries (could be a transient issue)
  return true;
}
