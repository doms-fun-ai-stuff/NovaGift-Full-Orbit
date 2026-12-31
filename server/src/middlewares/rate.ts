import { rateLimit } from 'express-rate-limit';

// Every limiter here uses express-rate-limit's default key, req.ip, which
// Express derives from the "trust proxy" setting (TRUST_PROXY in server.ts).

/**
 * Rate limiter for envelope creation
 * Limit: 20 requests per minute per IP
 */
export const createLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many envelope creation requests, please try again later',
});

/**
 * Rate limiter for envelope opening
 * Limit: 60 requests per minute per IP
 */
export const openLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many open requests, please try again later',
});

/**
 * In the local rig every browser (host, guests, the test runner) reaches the
 * API from 127.0.0.1 through the Vite proxy, so they all share one bucket.
 * Only this general limit is raised there. The per-route limits on claiming
 * and Save My Spot stay as they are. NODE_ENV must be named explicitly, so a
 * deployment that forgot to set it keeps the normal limit.
 */
export function generalLimit(env: NodeJS.ProcessEnv = process.env): number {
  const isLocalRig = Boolean(env.RIG_MODE) && (env.NODE_ENV === 'development' || env.NODE_ENV === 'test');
  return isLocalRig ? 1000 : 100;
}

/**
 * General API rate limiter
 * Limit: 100 requests per minute per client (1000 in the local rig)
 */
export const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: generalLimit(),
  standardHeaders: true,
  legacyHeaders: false,
});