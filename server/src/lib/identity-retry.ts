import type { RateLimitExceededEventHandler } from 'express-rate-limit';
import type { Response } from 'express';

// Studio may be on another origin, where Retry-After is hidden from JavaScript.
export const identityLimit: RateLimitExceededEventHandler = (_req, res, _next, options) => {
  const retryAfterSeconds = Number(res.get('Retry-After')) || Math.ceil(options.windowMs / 1000);
  res.set('Retry-After', String(retryAfterSeconds)).status(429).json({ ...options.message, retryAfterSeconds });
};

export function notChecked(res: Response, message?: string) {
  res.set('Retry-After', '5').status(503).json({ error: 'not_checked', message, retryAfterSeconds: 5 });
}
