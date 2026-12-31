import { Resend } from 'resend';
import { env } from '../config/env.js';

/**
 * Transactional email through Resend.
 *
 * There is no silent fallback: a caller tells a guest "check your inbox" only
 * after a provider accepted the message, so a missing provider is an error in
 * every environment except unit tests. The Resend SDK reads RESEND_BASE_URL
 * from the environment itself, which is how the local rig points it at the
 * mail sink without any change here.
 */

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;

/** How long a caller waits for the provider (a guest is waiting on the other end of the request). */
export const EMAIL_SEND_TIMEOUT_MS = 15_000;

/**
 * Resend's answer when messages come faster than the account may send. Its limits are per second, so the next
 * second has room again. A message refused this way was not taken, so sending it again is not a second mail.
 */
const TOO_FAST = 'rate_limit_exceeded';
const TOO_FAST_WAIT_MS = 1_000;
/** A new try starts only with this much of the caller's time left: one cut short could be a mail that went out unnoticed. */
const LAST_TRY_MS = 5_000;

/** The provider did not answer within EMAIL_SEND_TIMEOUT_MS; the message may or may not go out later. */
export class EmailTimeoutError extends Error {
  constructor() {
    super('Email provider did not answer in time');
    this.name = 'EmailTimeoutError';
  }
}

/** True for a send that ran out of time (checked by name, so it holds across module copies). */
export const isEmailTimeout = (error: unknown): boolean => error instanceof Error && error.name === 'EmailTimeoutError';

/** Resolves or rejects as the promise does, or rejects with EmailTimeoutError after ms. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new EmailTimeoutError()), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export interface SendEmailOptions {
  to: string;
  subject: string;
  html: string;
  /** Plain-text alternative for clients that do not render HTML. */
  text?: string;
  from?: string;
  /** Resend drops a second message with the same key for a day: for a mail that is tried again after an unknown answer. */
  idempotencyKey?: string;
}

export interface SendEmailResult {
  success: true;
  id: string;
  /** Set only under NODE_ENV=test when no provider is configured: nothing was sent. */
  mock?: true;
}

export async function sendEmail({
  to,
  subject,
  html,
  text,
  from = env.EMAIL_FROM,
  idempotencyKey,
}: SendEmailOptions): Promise<SendEmailResult> {
  if (!resend) {
    if (env.NODE_ENV === 'test') {
      return { success: true, id: 'not-sent-test-mode', mock: true };
    }
    throw new Error('Email provider is not configured: set RESEND_API_KEY');
  }

  const message = { from, to, subject, html, ...(text ? { text } : {}) };
  const until = Date.now() + EMAIL_SEND_TIMEOUT_MS;
  for (;;) {
    const sending = idempotencyKey ? resend.emails.send(message, { idempotencyKey }) : resend.emails.send(message);
    const result = await withTimeout(sending, until - Date.now());
    if (!result.error && result.data?.id) return { success: true, id: result.data.id };
    // The Resend SDK resolves normally with an error response instead of throwing. Several senders wait at the same
    // time, so each adds a little of its own.
    const wait = TOO_FAST_WAIT_MS + Math.random() * 250;
    if (result.error?.name !== TOO_FAST || Date.now() + wait + LAST_TRY_MS > until) {
      throw new Error('Email provider rejected message');
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}
