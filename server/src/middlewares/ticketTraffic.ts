/**
 * Only verified, recurring Ticket only actions have a reserved allowance.
 * General requests, setup, lookup, RSVP and every other route retain apiLimiter.
 * This is a per-process fixed window, like the original express-rate-limit store.
 * Each lane has a finite IP ceiling, shared across users and events, and a
 * separate principal ceiling across addresses. No pooled overflow borrowing.
 */
import type { Request, RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';

// A deployment can explicitly select a measured venue size. Only the
// guest view IP cap changes. Unknown settings fail back to the baseline.
// No request, role, development flag or forwarded header changes this.
const guestSetting = process.env.TICKET_GUEST_VIEW_LIMIT;
const guestViews = guestSetting === '3200' ? 3200 : guestSetting === '1600' ? 1600 : 800;

export const ticketLimits = {
  guest:     { address: guestViews, principal: 12 },
  organizer: { address: 120, principal: 75 },
  roster:    { address: 120, principal: 60 },
  status:    { address: 120, principal: 36 },
  scan:      { address: 360, principal: 210 },
  recovery:  { address: 120, principal: 30 },
} as const;
export type TicketLane = keyof typeof ticketLimits;
type Verify = (request: Request, lane: TicketLane) => Promise<string | null>;

function classify(req: Request): TicketLane | undefined {
  // Match the router's method, optional final slash and static case handling.
  // Query strings, device names, guest IDs and forwarded headers are not keys.
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (!/^Bearer [^\s]+$/.test(req.headers.authorization ?? '')) return;
    if (req.method === 'GET' && /^\/api\/tickets\/events\/[a-z0-9_-]{1,64}\/?$/i.test(req.path)) return 'roster';
    return /^\/api\/tickets\/events\/[a-z0-9_-]{1,64}\/summary\/?$/i.test(req.path) ? 'organizer' : undefined;
  }
  if (req.method === 'POST' && /^\/api\/tickets\/guest\/wallet\/?$/i.test(req.path) &&
      req.body?.session === undefined && [undefined, 'list'].includes(req.body?.action) &&
      req.headers.cookie?.includes('ng.pass.device=')) return 'guest';
  if (req.method !== 'POST' || typeof req.body?.session !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(req.body.session)) return;
  const path = req.path.toLowerCase().replace(/\/$/, '');
  switch (path) {
    case '/api/tickets/guest/wallet':
      if (req.body.action && req.body.action !== 'list') return;
      return 'guest';
    case '/api/tickets/guest/view': return 'guest';
    case '/api/tickets/gate/status': return 'status';
    case '/api/tickets/gate/scan': return 'scan';
    case '/api/tickets/gate/recover': return 'recovery';
  }
}

const common = {
  windowMs: 60_000,
  legacyHeaders: false,
  message: { error: 'rate_limited', message: 'Too many requests. Wait before trying again.' },
};
const resolvePrincipal: Verify = async (request, lane) => {
  const { ticketPrincipal } = await import('../lib/tickets/traffic.js');
  return ticketPrincipal(request, lane);
};

export function ticketTraffic(general: RequestHandler, verify: Verify = resolvePrincipal): RequestHandler {
  // The authenticated key never comes from a request field or a claimed role.
  // Weak references prevent retaining credentials after a request is released.
  const identities = new WeakMap<Request, string>();
  const limits = new Map<TicketLane, RequestHandler>();
  for (const lane of Object.keys(ticketLimits) as TicketLane[]) {
    const { address, principal } = ticketLimits[lane];
    // Bound the indexed authorization lookups even with constantly changing
    // credentials. Extra verification headroom does not authorize extra traffic.
    const verificationLimit = lane === 'guest' ? Math.max(1700, address + 100) : 2 * address + 100;
    const guard = rateLimit({ ...common, limit: verificationLimit, standardHeaders: true });
    const individual = rateLimit({
      ...common, limit: principal, standardHeaders: true,
      keyGenerator: req => identities.get(req)!,
    });
    const shared = rateLimit({ ...common, limit: address, standardHeaders: true });
    limits.set(lane, (req, res, next) => {
      guard(req, res, (err?: unknown) => {
        if (err) return next(err);
        void verify(req, lane).then(identity => {
          if (res.destroyed) return;
          // Invalid or expired credentials receive the normal limit and the
          // original route's precise refusal. No new principal is allocated.
          if (!identity) return general(req, res, next);
          identities.set(req, identity);
          res.set('X-Ticket-Lane', lane);
          res.set('X-Ticket-Limit', String(address));
          individual(req, res, (error?: unknown) => {
            if (error) return next(error);
            shared(req, res, next);
          });
        }).catch(() => {
          // A failed authorization lookup must not grant an allowance or
          // let a mutation proceed. Do not emit a request value or DB error.
          if (!res.headersSent && !res.destroyed)
            res.status(503).json({ error: 'unavailable', message: 'Ticket service unavailable.' });
        });
      });
    });
  }
  return (req, res, next) => {
    const lane = process.env.TICKET_EVENTS === '1' ? classify(req) : undefined;
    const handler = lane && limits.get(lane);
    return (handler || general)(req, res, next);
  };
}
