/**
 * Typed API error for consistent error handling across fetch calls.
 */
export class ApiError extends Error {
  status?: number;
  code?: string;
  /** Absolute client time in milliseconds. A sleeping phone still observes the same deadline. */
  retryAt?: number;
  isNetworkError: boolean;
  /** The parsed error body, for errors that carry data (e.g. funding_required includes funding). */
  details?: unknown;

  constructor(opts: {
    message: string;
    status?: number;
    code?: string;
    retryAt?: number;
    isNetworkError?: boolean;
    details?: unknown;
  }) {
    super(opts.message);
    this.name = 'ApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.retryAt = opts.retryAt;
    this.isNetworkError = opts.isNetworkError ?? false;
    this.details = opts.details;
  }
}

/** A server failure that names no reason: what was asked may have been carried out all the same, or may still be. */
export const isUnexplained = (error: unknown): boolean =>
  error instanceof ApiError && (error.status ?? 0) >= 500 && (!error.code || error.code === 'internal_server_error');
