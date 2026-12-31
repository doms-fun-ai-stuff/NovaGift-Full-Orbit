import { describe, it, expect } from 'vitest';
import { shouldRetryProjectsQuery } from './retryPolicy';
import { ApiError } from './errors';

describe('shouldRetryProjectsQuery', () => {
  // ---------- Non-retryable: HTTP status ----------

  it('returns false for 401 (Unauthorized)', () => {
    const err = new ApiError({ message: 'Unauthorized', status: 401 });
    expect(shouldRetryProjectsQuery(err, 0)).toBe(false);
  });

  it('returns false for 403 (Forbidden)', () => {
    const err = new ApiError({ message: 'Forbidden', status: 403 });
    expect(shouldRetryProjectsQuery(err, 0)).toBe(false);
  });

  it('returns false for 404 (Not Found)', () => {
    const err = new ApiError({ message: 'Not Found', status: 404 });
    expect(shouldRetryProjectsQuery(err, 0)).toBe(false);
  });

  // ---------- Non-retryable: auth/session codes ----------

  it('returns false for AUTH_REQUIRED code', () => {
    const err = new ApiError({ message: 'auth', status: 401, code: 'AUTH_REQUIRED' });
    expect(shouldRetryProjectsQuery(err, 0)).toBe(false);
  });

  it('returns false for WALLET_DISCONNECTED code', () => {
    const err = new ApiError({ message: 'disconnected', code: 'WALLET_DISCONNECTED' });
    expect(shouldRetryProjectsQuery(err, 0)).toBe(false);
  });

  it('returns false for VERIFY_FAILED code', () => {
    const err = new ApiError({ message: 'verify', code: 'VERIFY_FAILED' });
    expect(shouldRetryProjectsQuery(err, 0)).toBe(false);
  });

  it('returns false for SESSION_EXPIRED code', () => {
    const err = new ApiError({ message: 'expired', code: 'SESSION_EXPIRED' });
    expect(shouldRetryProjectsQuery(err, 0)).toBe(false);
  });

  it('returns false for FORBIDDEN code', () => {
    const err = new ApiError({ message: 'forbidden', code: 'FORBIDDEN' });
    expect(shouldRetryProjectsQuery(err, 0)).toBe(false);
  });

  it('returns false for WALLET_SESSION_STALE code', () => {
    const err = new ApiError({ message: 'stale session', code: 'WALLET_SESSION_STALE' });
    expect(shouldRetryProjectsQuery(err, 0)).toBe(false);
  });

  // ---------- Retryable ----------

  it('returns true for 500 (server error) on first failure', () => {
    const err = new ApiError({ message: 'Internal Server Error', status: 500 });
    expect(shouldRetryProjectsQuery(err, 0)).toBe(true);
  });

  it('returns true for 502 (Bad Gateway)', () => {
    const err = new ApiError({ message: 'Bad Gateway', status: 502 });
    expect(shouldRetryProjectsQuery(err, 0)).toBe(true);
  });

  it('returns true for network errors', () => {
    const err = new ApiError({ message: 'Failed to fetch', isNetworkError: true });
    expect(shouldRetryProjectsQuery(err, 0)).toBe(true);
  });

  it('returns true for unknown Error (not ApiError)', () => {
    const err = new Error('something unexpected');
    expect(shouldRetryProjectsQuery(err, 0)).toBe(true);
  });

  // ---------- Cap ----------

  it('returns false once failureCount reaches max retries (2)', () => {
    const err = new ApiError({ message: 'Server Error', status: 500 });
    expect(shouldRetryProjectsQuery(err, 2)).toBe(false);
  });

  it('returns true at failureCount 1 for retryable error', () => {
    const err = new ApiError({ message: 'Server Error', status: 500 });
    expect(shouldRetryProjectsQuery(err, 1)).toBe(true);
  });
});
