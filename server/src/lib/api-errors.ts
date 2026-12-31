/**
 * Error bodies shared by the Studio routes. Every error a person might see
 * carries a machine-readable `error` code and a `message` written for people.
 */
import type { z } from 'zod';

export const INTERNAL_ERROR = {
  error: 'internal_server_error',
  message: 'Something went wrong on our side. Please try again.',
} as const;

/** A 400 body for a request that failed validation, naming the first problem. */
export function validationFailed(error: z.ZodError) {
  const issue = error.issues[0];
  const field = issue?.path.join('.');
  return {
    error: 'validation_failed',
    message: issue ? `${field ? field + ': ' : ''}${issue.message}` : 'The request is not valid.',
    details: error.issues,
  };
}

/**
 * One log line for an unexpected failure: its kind, any error code and the
 * line that says what went wrong (the last line of a database error), never a
 * stack, a query or a payload.
 */
export function failureSummary(error: unknown): string {
  if (!(error instanceof Error)) return String(error).split('\n')[0].slice(0, 300);
  const code = (error as { code?: unknown }).code;
  const lines = error.message.split('\n').map((line) => line.trim()).filter(Boolean);
  // A database error's detail quotes the row it refused; leave the row's values out of the log.
  const cause = (lines[lines.length - 1] ?? '').replace(/detail: Some\("(?:[^"\\]|\\.)*"\)/g, 'detail: <omitted>').slice(0, 300);
  return `${error.name}${typeof code === 'string' ? ' ' + code : ''}: ${cause}`;
}
