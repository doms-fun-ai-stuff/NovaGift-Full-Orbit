import { createHash } from 'node:crypto';
import { Router, type Request, type RequestHandler } from 'express';
import { StrKey } from '@stellar/stellar-sdk';
import { ipKeyGenerator, MemoryStore, rateLimit } from 'express-rate-limit';
import { prisma } from '../db/client.js';
import { INTERNAL_ERROR } from '../lib/api-errors.js';
import { ROOM, roomFor } from './room.js';
import { claimProvenBy } from '../lib/event-reply-key.js';
import { verifySession } from '../lib/jwt.js';
import { apiLimiter, generalLimit } from './rate.js';
import { scopeOf, verifyTicketProof } from './ticketProof.js';

const minute = { windowMs: 60_000, standardHeaders: true, legacyHeaders: false };
const network = (req: Request) => ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? 'unknown');

// Budgets are per API process, just like the general and legacy claim limits.
const ticketLimit = 30;
const perTicket = () => rateLimit({ ...minute, limit: ticketLimit, keyGenerator: (_req, res) => res.locals.venueTicket.ticket });

function guestReads(ticket: RequestHandler, perNetwork: number, perProject: number) {
  return Router().use(
    ticket,
    rateLimit({ ...minute, limit: perNetwork }),
    rateLimit({ ...minute, limit: perProject, keyGenerator: (_req, res) => res.locals.venueTicket.project }),
  );
}
const ticketLooks = perTicket();
const ticketReads = guestReads(ticketLooks, roomFor(ticketLimit), roomFor(ticketLimit));
// Every new wallet that is quoted costs a request to Horizon, which the payouts need as well: not sized for a room.
const optionReads = guestReads(perTicket(), 600, 800);

// A ticket code is all that can be guessed here, so tries without the proof of an opened ticket have one tight counter
// that nothing else uses up, whatever the request: an opening counts when its lookup found no ticket; collecting, saving
// a spot and asking for a quote count before anything is looked up.
const codeTries = rateLimit({ ...minute, limit: generalLimit() });

// Links of saved spots that lead to nothing. Nobody guesses 64 random hex digits, but every made-up link costs the
// database a search. The route says so when it has found nothing; a true link costs nothing here.
const missed = new MemoryStore();
const missedLinks = rateLimit({ ...minute, limit: generalLimit(), store: missed });
export const linkFoundNothing = (req: Request): void => void missed.increment(network(req));

// The page of a saved spot, by its link, with the numbers of the route's own limits (rateLimiters in
// lib/rate-limiter.ts). Here the address comes first: a made-up link would otherwise add a key of its own to the memory.
const enoughMisses: RequestHandler = async (req, res, next) => {
  const misses = await missedLinks.getKey(network(req));
  return misses && misses.totalHits >= generalLimit() ? missedLinks(req, res, next) : next();
};
const linkKey = (link: string) => createHash('sha256').update(link).digest('hex');
const spotLink = /^\/api\/qr\/passes\/([0-9a-f]{64})(\/redeem)?\/?$/i;
function spotPage(perLink: number) {
  const window = { ...minute, windowMs: 5 * 60_000, message: { error: 'rate_limited', message: 'Too many requests' } };
  return Router().use(
    enoughMisses,
    rateLimit({ ...window, limit: roomFor(perLink) }),
    rateLimit({
      ...window,
      limit: perLink,
      keyGenerator: (req, res) => network(req) + ':' + linkKey(res.locals.spotLink),
    }),
  );
}
// The quote for a gift opened by its link: thirty a minute for the link, in the same budget for Stellar as the tickets'.
const linkQuotes = Router().use(enoughMisses, optionReads);
const spotLooks = spotPage(30);
const spotCollections = spotPage(10);

// The public settings: the pages of guests ask for them, and the answer costs neither the database nor Stellar. In the
// ordinary hundred a full room used up what its host needs behind the same address to run the event, and a page that got
// no settings could not offer USDC for a saved spot.
const settingsReads = rateLimit({ ...minute, limit: 3 * ROOM });

const dashboardReads = Router().use(
  rateLimit({ ...minute, limit: 100 }),
  rateLimit({ ...minute, limit: 100, keyGenerator: (_req, res) => res.locals.dashboardWallet }),
);

// A guest's thank-you to the host of an event, sent with the key of a claim. First the claim's own budget, so one
// guest who keeps pressing takes nothing from the others behind the same address.
const eventReplies = Router().use(
  rateLimit({ ...minute, limit: 10, keyGenerator: (_req, res) => res.locals.thanksClaim }),
  rateLimit({ ...minute, limit: 600 }),
);

function lookup(code: string) {
  return prisma.qrCode.findUnique({
    where: { code },
    include: {
      qrEvent: { include: { project: true } },
      claimPass: { select: { id: true } },
    },
  });
}

// Reuse the first-open lookup, including misses, only within this request.
const opened = new WeakMap<Request, Awaited<ReturnType<typeof lookup>>>();
export function readTicket(req: Request) {
  return opened.has(req) ? opened.get(req) : lookup(req.params.code);
}

// A first open has only the random code. Bound the lookup *before* touching
// Prisma, including simultaneous opens, and stop looking up anonymous codes once
// the tries have been spent. A guest opens up to three times in one minute: the
// proof is kept in the page's memory only, so a reload or a second tab opens anew.
// A right code then costs its own ticket's looks and nothing that others need.
const firstOpen = Router().use(
  rateLimit({ ...minute, limit: 3 * ROOM }),
  async (req, res, next) => {
    try {
      const tries = await codeTries.getKey(network(req));
      if (tries && tries.totalHits >= generalLimit()) return codeTries(req, res, next);
      const row = await lookup(res.locals.openCode);
      opened.set(req, row);
      if (!row || row.qrEvent.eventType === 'DIRECT') return codeTries(req, res, next);
      res.locals.venueTicket = scopeOf(row);
      return ticketLooks(req, res, next);
    } catch {
      return apiLimiter(req, res, () => res.status(500).json(INTERNAL_ERROR));
    }
  },
);

/**
 * Which gift a quote asks about: the ticket's code, or else the token of a link, without the blanks around them. A code of
 * blanks alone is none. The counters here, the lookup and the count of what was not found all read it here (routes/qr.ts).
 */
export function giftAskedFor(query: Request['query']): { code: string; token: string } {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const code = text(query.code);
  return { code, token: code ? '' : text(query.token) };
}

// The very code, without a blank more: a counter keeps one ticket under one key.
const ticketCode = (value: unknown) => (typeof value === 'string' && /^[\w-]{6,10}$/.test(value) ? value : undefined);
function decoded(segment: string | undefined) {
  try {
    return segment && decodeURIComponent(segment);
  } catch {
    return undefined; // Express refuses it too
  }
}

// Exact endpoints only. A bad proof, a session-shaped header or a ticket
// supplied on an unrelated route earns no extra capacity. All auth and
// ownership checks still run in the original handlers.
// Express finds a route in any case, with slashes too many or an encoded code, and answers a HEAD like the GET: so do the
// patterns for whatever takes a code, or another spelling would be a second set of tries.
export const venueOrApiLimiter: RequestHandler = (req, res, next) => {
  const path = req.path.replace(/\/{2,}/g, '/');
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  const dashboard = /^\/api\/qr\/projects(?:\/[\w-]+(?:\/(?:funding|claim-passes))?)?\/?$/.test(path)
    || /^\/api\/outbox\/projects\/[\w-]+\/payouts\/?$/.test(path)
    || /^\/api\/activity\/received\/?$/.test(path);
  if (method === 'GET' && dashboard) {
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    if (bearer) {
      try {
        const { sub } = verifySession(bearer[1]);
        if (StrKey.isValidEd25519PublicKey(sub)) {
          res.locals.dashboardWallet = sub;
          return dashboardReads(req, res, next);
        }
      } catch {
        // Ordinary limit, followed by requireAuth's normal refusal.
      }
    }
  }

  if (method === 'POST' && path === '/api/thanks/event') {
    const claimId = claimProvenBy(req.get('authorization'));
    if (claimId) {
      res.locals.thanksClaim = claimId;
      return eventReplies(req, res, next);
    }
  }

  const spot = spotLink.exec(path);
  if (spot && method === (spot[2] ? 'POST' : 'GET')) {
    res.locals.spotLink = spot[1].toLowerCase();
    return (spot[2] ? spotCollections : spotLooks)(req, res, next);
  }

  // Collecting a ticket, or saving a spot with it.
  const spend = method === 'POST' && /^\/api\/qr\/(?:claim|passes\/issue)\/?$/i.test(path);
  const options = method === 'GET' && /^\/api\/qr\/payout-options\/?$/i.test(path);
  const asked = options ? giftAskedFor(req.query) : { code: '', token: '' };
  const named = ticketCode(spend ? req.body?.code : asked.code);
  if (named) {
    const scope = verifyTicketProof(req.get('X-Ticket-Proof'), named, false);
    // The proof of a ticket that is used or held buys nothing here, but whoever has one knows the code: no try at one.
    if (!scope) return (verifyTicketProof(req.get('X-Ticket-Proof'), named, true) ? apiLimiter : codeTries)(req, res, next);
    res.locals.venueTicket = scope;
    // Claims and saved spots have limits of their own, by network and by ticket.
    return spend ? next() : optionReads(req, res, next);
  }

  if (/^[0-9a-f]{64}$/i.test(asked.token)) {
    res.locals.venueTicket = { ticket: 'link:' + linkKey(asked.token), project: 'links:' + network(req) };
    return linkQuotes(req, res, next);
  }

  if (method === 'GET' && /^\/api\/qr\/settings\/?$/i.test(path)) return settingsReads(req, res, next);

  const code = method === 'GET' ? ticketCode(decoded(/^\/api\/qr\/([^/]+)\/?$/i.exec(path)?.[1])) : undefined;
  if (code && !/^(settings|projects)$/i.test(code)) {
    const scope = verifyTicketProof(req.get('X-Ticket-Proof'), code, true);
    if (scope) {
      res.locals.venueTicket = scope;
      return ticketReads(req, res, next);
    }
    res.locals.openCode = code;
    return firstOpen(req, res, next);
  }
  return apiLimiter(req, res, next);
};
