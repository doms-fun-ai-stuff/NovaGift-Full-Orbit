import { identityLimit } from '../lib/identity-retry.js';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';

// Contact saves that resolve a supplied name share both counters with explicit lookups.
const options = {
  windowMs: 60_000,
  limit: 30,
  legacyHeaders: false,
  handler: identityLimit,
  standardHeaders: 'draft-7',
  message: { error: 'lookup_limit' },
} as const;

export const nameLookupLimit = Router().use(
  rateLimit({ ...options, keyGenerator: (_req, res) => res.locals.session.jti ?? res.locals.session.sub }),
  rateLimit({ ...options, keyGenerator: (_req, res) => res.locals.session.sub }),
);
