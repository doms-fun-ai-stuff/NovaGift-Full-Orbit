/**
 * In-Memory Rate Limiter (IMPROVEMENT 6)
 *
 * Simple fixed-window rate limiter using Map + TTL
 * No external dependencies required
 *
 * Features:
 * - Per-client tracking on req.ip, which Express derives from the "trust proxy"
 *   setting (TRUST_PROXY): X-Forwarded-For counts only when a trusted proxy sent it
 * - Fixed window (e.g., 30 requests per 5 minutes)
 * - Automatic cleanup of expired entries
 * - Returns 429 with consistent error format
 */

import type { Request, Response, NextFunction } from 'express';

interface RateLimitEntry {
  count: number;
  resetAt: number; // Unix timestamp (ms)
}

// Global store for rate limit entries
const store = new Map<string, RateLimitEntry>();

// Cleanup interval (every 5 minutes)
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

// Periodic cleanup to prevent memory bloat; unref'd so it never keeps a process alive
setInterval(() => {
  const now = Date.now();
  let cleaned = 0;

  for (const [key, entry] of store.entries()) {
    if (now > entry.resetAt) {
      store.delete(key);
      cleaned++;
    }
  }

  if (cleaned > 0) {
    console.log(`[rate-limiter] Cleaned ${cleaned} expired entries`);
  }
}, CLEANUP_INTERVAL_MS).unref();

/** The client's bucket: req.ip, never a raw header, so only a trusted proxy can name another address. */
function clientKey(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

/**
 * Create a rate limiter middleware
 *
 * @param maxRequests - Maximum number of requests allowed in the window
 * @param windowMs - Window duration in milliseconds
 * @returns Express middleware function
 */
export function createRateLimiter(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const key = `${clientKey(req)}:${req.path}`;

    // Get or create entry for this client
    let entry = store.get(key);

    if (!entry || now > entry.resetAt) {
      // Create new entry (window start)
      entry = {
        count: 1,
        resetAt: now + windowMs,
      };
      store.set(key, entry);
      next();
      return;
    }

    // Increment count
    entry.count++;

    // Check if limit exceeded
    if (entry.count > maxRequests) {
      res.status(429).json({
        error: 'rate_limited',
        message: 'Too many requests',
      });
      return;
    }

    next();
  };
}

/**
 * Predefined rate limiters for common use cases
 */
export const rateLimiters = {
  /**
   * 30 requests per 5 minutes (for GET /api/qr/passes/:token)
   */
  claimPassStatus: createRateLimiter(30, 5 * 60 * 1000),

  /**
   * 10 requests per 5 minutes (for POST claim endpoints)
   */
  claim: createRateLimiter(10, 5 * 60 * 1000),
};
