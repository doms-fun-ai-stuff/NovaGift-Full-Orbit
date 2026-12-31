import { Response } from 'express';

/**
 * Standardized API success response
 */
export type ApiSuccess<T> = {
  ok: true;
  data: T;
  meta?: Record<string, unknown>;
};

/**
 * Standardized API error response
 */
export type ApiError = {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

/**
 * Send a successful API response
 * @param res Express response object
 * @param data Response data
 * @param status HTTP status code (default: 200)
 */
export function sendOk<T>(res: Response, data: T, status = 200): void {
  res.status(status).json({
    ok: true,
    data,
  } as ApiSuccess<T>);
}

/**
 * Send an error API response
 * @param res Express response object
 * @param status HTTP status code
 * @param code Machine-readable error code
 * @param message Human-readable error message
 * @param details Optional additional error details
 */
export function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown
): void {
  res.status(status).json({
    ok: false,
    error: {
      code,
      message,
      details,
    },
  } as ApiError);
}
