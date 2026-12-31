/**
 * Save as NFT (NG-PASS-001, private pilot). Mounted at /api/tickets, before the
 * ticket routes, only when TICKET_EVENTS=1 and PASS_NFT=1.
 *
 * - POST /guest/wallet/nft: the guest's status, wallet challenge and request.
 *   The path sits under /guest/wallet so that the remembered-device cookie,
 *   which is limited to that path, reaches it.
 * - POST /nft/pilot: the organizer names the pilot event and its one guest.
 * - GET /nft/:collection/:number: public metadata, without any guest field.
 *
 * The door, admission and the keepsake never depend on anything here. Every
 * database call goes through nftDb(), a small pool the door does not share, and
 * each of the three routes works in a lane of its own (limit.ts), so none of
 * them can hold up another or the sweep. Logs carry ids and codes only.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../config/env.js';
import { generalLimit } from '../middlewares/rate.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { INTERNAL_ERROR } from '../lib/api-errors.js';
import { logger } from '../lib/log.js';
import {
  EVENT_NOT_FOUND,
  TX_OPTIONS,
  TicketRefused,
  checkId,
  isUniqueViolation,
  ownedEvent,
  ownerOf,
  secretBody,
} from '../lib/tickets/core.js';
import { DESTINATION_CONFLICT, databaseChallenges, issueChallenge } from '../lib/tickets/nft/challenge.js';
import { nftConfig, type LedgerMode } from '../lib/tickets/nft/config.js';
import { nftDb } from '../lib/tickets/nft/db.js';
import { MAX_EDITION } from '../lib/tickets/nft/decide.js';
import { NftUnavailable, PILOT_ID, eligibility } from '../lib/tickets/nft/eligibility.js';
import { guestForEdition, liveSession, type GuestWithEvent } from '../lib/tickets/nft/guest-auth.js';
import { metadataSlot, nftSlot, organizerSlot } from '../lib/tickets/nft/limit.js';
import { failureCode, nftLog } from '../lib/tickets/nft/log.js';
import { publicMetadata } from '../lib/tickets/nft/metadata.js';
import { requestMint } from '../lib/tickets/nft/mint.js';
import { currentView, viewFor, type NftView } from '../lib/tickets/nft/view.js';

const router = Router();

const NOT_FOUND = (message: string) => new TicketRefused(404, 'not_found', message);

function privateAnswer(_req: Request, res: Response, next: NextFunction): void {
  res.set('Cache-Control', 'private, no-store');
  next();
}

/** Answers a refusal. An unexpected failure is logged by code only: its message could quote an address. */
function refuse(res: Response, error: unknown, label: string): void {
  if (res.headersSent) return;
  if (error instanceof TicketRefused) {
    res.status(error.status).json({ error: error.code, message: error.message });
    return;
  }
  logger.error({ route: label, failure: failureCode(error) }, 'ticket route failed');
  res.status(500).json(INTERNAL_ERROR);
}

// ---------------------------------------------------------------------------
// Guest
// ---------------------------------------------------------------------------

/**
 * One client's guest calls: 30 a minute, beside the general limit. In the local
 * rig every browser and the test runner share one address, so there it is ten
 * times that, on exactly the condition that raises the general limit from 100
 * to 1000.
 */
const guestLimiter = rateLimit({
  windowMs: 60_000,
  limit: () => (30 * generalLimit()) / 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'rate_limited', message: 'Too many requests. Wait a minute before trying again.' },
});

const GuestBody = z.object({
  session: z.string().max(200).optional(),
  edition: z.string().uuid(),
  action: z.enum(['status', 'challenge', 'request']),
  destination: z.string().max(200).optional(),
  consent: z.string().max(20).optional(),
  signedXdr: z.string().max(8_192).optional(),
});

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

const shortWallet = (address: string): string => `${address.slice(0, 6)}…${address.slice(-6)}`;

/** The one request is for another wallet. That wallet is named shortened; its view, hash and full address are never sent. */
function conflictAnswer(wallet: string | undefined): Answer {
  const { status, code, message } = DESTINATION_CONFLICT();
  return { status, body: { error: code, message, ...(wallet ? { conflict: { wallet: shortWallet(wallet) } } : {}) } };
}

/** Refusals that carry the guest's current view, so that the page can show where things stand. */
const WITH_VIEW = new Set(['nft_unavailable', 'ledger_unavailable', 'destination_conflict']);

/**
 * The answer to such a refusal. `chosen` is the wallet the page asked for. The
 * view of a request for any other wallet is not this page's result, whatever
 * the refusal was: then the answer is the conflict.
 */
async function refusalWithView(error: TicketRefused, guest: GuestWithEvent, chosen: string | undefined): Promise<Answer> {
  const plain = { status: error.status, body: { error: error.code, message: error.message } };
  let nft: NftView;
  try {
    nft = await currentView(guest, error instanceof NftUnavailable ? error.reason : undefined);
  } catch (failure) {
    logger.error({ route: 'guest nft', failure: failureCode(failure) }, 'save as NFT view not read');
    return plain;
  }
  const { destination } = nft;
  const another = destination !== undefined && destination !== chosen;
  if (error.code === 'destination_conflict' || (another && chosen !== undefined)) return conflictAnswer(destination);
  // The call named no wallet, so nothing says that this request is its own.
  if (another) return plain;
  const message = error instanceof NftUnavailable ? nft.message : error.message;
  return { status: error.status, body: { error: error.code, message, nft } };
}

async function guestAnswer(call: z.infer<typeof GuestBody>, cookie: string | undefined): Promise<Answer> {
  const found = await guestForEdition({ session: call.session, cookie, edition: call.edition });
  const { guest } = found;
  if (call.action === 'status') return { status: 200, body: { nft: await viewFor(guest, { live: found.live }) } };

  const sessionId = liveSession(found);
  try {
    if (call.action === 'request') {
      // It returns only when the request that exists is for the wallet that signed this proof.
      await requestMint({ guest, sessionId, consent: call.consent, signedXdr: call.signedXdr });
      return { status: 200, body: { nft: await currentView(guest) } };
    }
    const destination = call.destination ?? '';
    const eligible = await eligibility(nftConfig(), guest, { live: true });
    if (!eligible.ok) throw new NftUnavailable(eligible.reason);
    const challenge = await issueChallenge(databaseChallenges(nftDb()), eligible.config, eligible, sessionId, destination);
    const nft = await currentView(guest);
    // Another tab may have made the one request in the meantime.
    if (nft.destination !== undefined && nft.destination !== destination) throw DESTINATION_CONFLICT();
    return { status: 200, body: { nft, challenge } };
  } catch (error) {
    if (error instanceof TicketRefused && WITH_VIEW.has(error.code)) return refusalWithView(error, guest, call.destination);
    throw error;
  }
}

/**
 * POST /api/tickets/guest/wallet/nft
 *   { session?, edition, action: 'status' } -> { nft }
 *   { session, edition, action: 'challenge', destination } -> { nft, challenge }
 *   { session, edition, action: 'request', destination, consent: 'v2', signedXdr } -> { nft }
 * A remembered device alone may only read the state of the request, and its
 * `nft` is { state, message } and nothing else. When the one request is for
 * another wallet, both other actions answer
 * 409 { error: 'destination_conflict', message, conflict: { wallet } }.
 */
router.post('/guest/wallet/nft', privateAnswer, guestLimiter, async (req: Request, res: Response) => {
  try {
    if (!req.is('application/json') || (req.get('sec-fetch-site') && req.get('sec-fetch-site') !== 'same-origin')) {
      throw new TicketRefused(403, 'private_device', 'Open the wallet in NovaGift.');
    }
    const call = secretBody(GuestBody, req.body, 'Open your private ticket link again.');
    // Everything that touches the database is inside, the view of a refusal included.
    const { status, body } = await nftSlot(() => guestAnswer(call, req.headers.cookie));
    res.status(status).json(body);
  } catch (error) {
    refuse(res, error, 'guest nft');
  }
});

// ---------------------------------------------------------------------------
// Organizer
// ---------------------------------------------------------------------------

const PilotBody = z.object({
  eventId: z.string().max(64),
  guestId: z.string().max(64).optional(),
  enabled: z.boolean(),
});

/**
 * Makes this event and guest the pilot. Repeating the same call changes nothing, whatever became of the guest since;
 * another pair is refused. A new offer is only for a guest who has accepted: for any other one nothing is written.
 */
async function enablePilot(owner: string, eventId: string, guestId: string | undefined): Promise<void> {
  const db = nftDb();
  const guest = guestId
    ? await db.ticketGuest.findUnique({ where: { id: guestId }, select: { id: true, eventId: true, status: true } })
    : null;
  if (!guest || guest.eventId !== eventId) throw NOT_FOUND('We could not find that guest on this event.');
  const alreadySet = async (): Promise<boolean> => {
    const pilot = await db.ticketNftPilot.findUnique({ where: { id: PILOT_ID } });
    if (!pilot) return false;
    if (pilot.eventId === eventId && pilot.guestId === guest.id) return true;
    throw new TicketRefused(409, 'pilot_already_set', 'Save as NFT is already switched on for another event or guest. Switch that off first.');
  };
  if (await alreadySet()) return;
  if (guest.status !== 'CONFIRMED') {
    throw new TicketRefused(409, 'guest_not_confirmed', 'Save as NFT can be offered once this guest has accepted the invitation.');
  }
  try {
    await db.$transaction(async (tx) => {
      await tx.ticketNftPilot.create({ data: { id: PILOT_ID, eventId, guestId: guest.id, enabledBy: owner } });
      await nftLog(tx, 'PILOT_ENABLED', { detail: { eventId, guestId: guest.id } });
    }, TX_OPTIONS);
  } catch (error) {
    // Another call set it first: the same pair is fine, a different one is refused.
    if (!isUniqueViolation(error) || !(await alreadySet())) throw error;
  }
}

/**
 * Switches the pilot off for this event. Requests already made are paused: the
 * pilot row is read again before every reservation and before every signature,
 * and without it the request waits until it is on again.
 *
 * It does not stop a step that had read the row before this was committed. Such
 * a step may still reserve one transaction, which is not a signature, or sign
 * and send one that was reserved, at most 2 seconds after its read
 * (GATE_TO_SEND_MS in decide.ts). What became of a reserved transaction is
 * still looked up and recorded while the pilot is off.
 */
async function disablePilot(eventId: string): Promise<void> {
  await nftDb().$transaction(async (tx) => {
    const { count } = await tx.ticketNftPilot.deleteMany({ where: { id: PILOT_ID, eventId } });
    if (count === 1) await nftLog(tx, 'PILOT_DISABLED', { detail: { eventId } });
  }, TX_OPTIONS);
}

/**
 * POST /api/tickets/nft/pilot { eventId, guestId, enabled } -> { pilot: { eventId, enabled, simulated } }
 * Only for an event the signed-in wallet created. In a lane of its own, so
 * switching the pilot off is never refused because guests are busy.
 * Switching it on is refused with 409 pilot_already_set while another event or
 * guest has it, and otherwise with 409 guest_not_confirmed when this guest has
 * not accepted the invitation, declined it or was cancelled. Switching it off
 * never asks about a guest.
 * `simulated`: this server's keepsake ledger is the stand-in, asked as the
 * guest's view asks it (view.ts). It says nothing about the network of the gifts.
 */
router.post('/nft/pilot', privateAnswer, requireAuth, async (req: Request, res: Response) => {
  try {
    const owner = ownerOf(req);
    const body = secretBody(PilotBody, req.body, 'Send the event, the guest and whether to switch it on.');
    const eventId = checkId(body.eventId, EVENT_NOT_FOUND);
    await organizerSlot(async () => {
      await ownedEvent(nftDb(), owner, eventId);
      if (body.enabled) await enablePilot(owner, eventId, body.guestId);
      else await disablePilot(eventId);
    });
    const config = nftConfig();
    res.json({ pilot: { eventId, enabled: body.enabled, simulated: config.on && config.ledger === 'simulated' } });
  } catch (error) {
    refuse(res, error, 'nft pilot');
  }
});

// ---------------------------------------------------------------------------
// Public metadata
// ---------------------------------------------------------------------------

/** The metadata of one edition of the configured deployment, once it was saved and while that deployment is active. */
async function savedMetadata(collection: string, number: string) {
  const config = nftConfig();
  const edition = /^[1-9]\d{0,9}$/.test(number) ? Number(number) : 0;
  if (!config.on || collection !== config.collection || edition < 1 || edition > MAX_EDITION) return null;
  // The same collection name or address can exist on another ledger, so all three parts are matched.
  const { ledger, networkPassphrase } = config;
  const mint = await nftDb().ticketNftMint.findFirst({
    where: {
      tokenNumber: BigInt(edition),
      status: { in: ['SAVED', 'MOVED'] },
      deployment: { ledger, networkPassphrase, collection, state: 'ACTIVE' },
    },
    select: { eventId: true, deployment: { select: { ledger: true } } },
  });
  if (!mint) return null;
  const event = await nftDb().ticketEvent.findUnique({ where: { id: mint.eventId }, select: { name: true } });
  if (!event) return null;
  const origin = new URL(env.APP_BASE_URL).origin;
  return publicMetadata({ eventName: event.name, edition, origin, ledger: mint.deployment.ledger as LedgerMode });
}

/** GET /api/tickets/nft/:collection/:number -> the token's public metadata. */
router.get('/nft/:collection/:number', privateAnswer, async (req: Request, res: Response) => {
  try {
    const { collection, number } = req.params;
    const metadata = await metadataSlot(() => savedMetadata(collection, number));
    if (!metadata) throw NOT_FOUND('There is no such keepsake.');
    res.set('Cache-Control', 'public, max-age=60');
    res.json(metadata);
  } catch (error) {
    refuse(res, error, 'nft metadata');
  }
});

export default router;
