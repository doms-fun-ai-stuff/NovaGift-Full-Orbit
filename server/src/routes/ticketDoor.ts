/**
 * Ticket only door (Phase 2), mounted inside the /api/tickets router behind its
 * TICKET_EVENTS feature switch.
 *
 * Organizer routes use the Studio sign-in (requireAuth) and the owner's own
 * events only: the attendance summary, staff device grants and revocation,
 * supervised dispute decisions and closing entry.
 *
 * Staff routes (/gate/*) take their credentials only in POST bodies: a one-time
 * setup secret is exchanged once for the grant's device session, which is
 * checked (paired, unrevoked, unexpired) on every request and scopes the device
 * to its one event. Decisions are HTTP 200; credential and validation failures
 * are non-2xx and say nothing about the event or its guests.
 *
 * No money, wallets, payouts or legacy Project rows are touched here. Logs
 * carry route labels and failure summaries only, never secrets or names.
 */
import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../db/client.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { now } from '../lib/clock.js';
import { hashSecret, newToken } from '../lib/tickets/credentials.js';
import {
  EVENT_CANCELLED,
  EVENT_NOT_FOUND,
  GUEST_NOT_FOUND,
  ID_SHAPE,
  PlainText,
  TX_OPTIONS,
  TicketRefused,
  audit,
  checkId,
  countsFor,
  eventView,
  fail,
  lockEvent,
  ownedEvent,
  ownerOf,
  requireOpen,
  secretBody,
  type Counts,
} from '../lib/tickets/core.js';
import {
  SETUP_TTL_MS,
  SHIFT_MS,
  deviceView,
  gateInfo,
  lookupGuests,
  pairDevice,
  recover,
  scan,
  staffDevice,
  type ScanTarget,
} from '../lib/tickets/door.js';

const router = Router();

/** Grants that are not revoked or expired, per event. */
const MAX_LIVE_DEVICES = 50;
const RECENT_ENTRIES = 200;
const DEVICES_SHOWN = 100;
// A spent or expired setup code must never prevent a replacement. Return
// every active phone even after the recent history contains 100 other grants.
const activeGrants = (eventId: string, at: Date): Prisma.TicketDeviceWhereInput => ({
  eventId, revokedAt: null, expiresAt: { gt: at },
  OR: [{ pairedAt: { not: null } }, { setupExpiresAt: { gt: new Date() } }],
});
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Names are searched with letters, digits, spaces and . ' ’ - only (no pattern characters). */
const LOOKUP_SHAPE = /^[\p{L}\p{M}\p{N} .'’-]+$/u;

const DEVICE_NOT_FOUND = () => new TicketRefused(404, 'device_not_found', 'We could not find that door device on this event.');

// ---------------------------------------------------------------------------
// Organizer: attendance summary
// ---------------------------------------------------------------------------

/**
 * GET /api/tickets/events/:id/summary -> { event, serverTime, version, devices, recent }
 * Read in one repeatable-read snapshot, so the counts, devices and entries agree.
 * recent: up to 200 admissions, newest first, ties by id. version changes
 * whenever the returned data does.
 */
router.get('/events/:id/summary', requireAuth, async (req: Request, res: Response) => {
  try {
    const owner = ownerOf(req);
    const eventId = checkId(req.params.id, EVENT_NOT_FOUND);
    const at = now();
    const data = await prisma.$transaction(
      async (tx) => {
        const event = await ownedEvent(tx, owner, eventId);
        const counts = await countsFor(tx, [eventId]);
        const active = await tx.ticketDevice.findMany({
          where: activeGrants(eventId, at),
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        });
        const history = await tx.ticketDevice.findMany({
          where: { eventId, id: { notIn: active.map(d => d.id) } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: Math.max(0, DEVICES_SHOWN - active.length),
        });
        const devices = [...active, ...history];
        const admissions = await tx.ticketAdmission.findMany({
          where: { eventId },
          orderBy: [{ checkedInAt: 'desc' }, { id: 'desc' }],
          take: RECENT_ENTRIES,
          include: {
            guest: { select: { name: true } },
            attempt: { select: { attemptId: true } },
            dispute: { select: { state: true } },
          },
        });
        return { event, counts: counts.get(eventId) as Counts, devices, admissions };
      },
      { ...TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
    const view = {
      event: eventView(data.event, data.counts, at),
      devices: data.devices.map((d) => deviceView(d, at)),
      recent: data.admissions.map((a) => ({
        guestId: a.guestId,
        name: a.guest.name,
        gate: a.gate,
        operator: a.operator,
        checkedInAt: a.checkedInAt.toISOString(),
        method: a.method,
        attemptId: a.attempt.attemptId,
        deviceId: a.deviceId,
        resolution: a.dispute?.state ?? null,
      })),
    };
    const version = crypto.createHash('sha256').update(JSON.stringify(view)).digest('hex').slice(0, 32);
    res.json({ event: view.event, serverTime: at.toISOString(), version, devices: view.devices, recent: view.recent });
  } catch (error) {
    fail(res, error, 'door summary');
  }
});

// ---------------------------------------------------------------------------
// Organizer: devices
// ---------------------------------------------------------------------------

const CreateDeviceSchema = z.object({
  operator: PlainText('Staff name', 60),
  gate: PlainText('Gate', 40),
});

/**
 * POST /api/tickets/events/:id/devices { operator, gate } -> { device, setup }
 * The setup secret pairs one device once within 10 minutes; the grant lasts
 * 8 hours or until the event ends, whichever is first. Only its hash is kept.
 */
router.post('/events/:id/devices', requireAuth, async (req: Request, res: Response) => {
  try {
    const owner = ownerOf(req);
    const eventId = checkId(req.params.id, EVENT_NOT_FOUND);
    const body = CreateDeviceSchema.parse(req.body ?? {});
    const result = await prisma.$transaction(async (tx) => {
      await lockEvent(tx, eventId);
      const event = await ownedEvent(tx, owner, eventId);
      const at = now();
      requireOpen(event, at);
      const live = await tx.ticketDevice.count({ where: activeGrants(eventId, at) });
      if (live >= MAX_LIVE_DEVICES) {
        throw new TicketRefused(409, 'too_many_devices', `An event can have at most ${MAX_LIVE_DEVICES} door devices at once. Withdraw one you no longer use.`);
      }
      const setup = newToken();
      const device = await tx.ticketDevice.create({
        data: {
          eventId,
          gate: body.gate,
          operator: body.operator,
          createdBy: owner,
          setupHash: hashSecret(setup),
          setupExpiresAt: new Date(Date.now() + SETUP_TTL_MS),
          expiresAt: new Date(Math.min(at.getTime() + SHIFT_MS, event.endsAt.getTime())),
        },
      });
      await audit(tx, eventId, 'DEVICE_CREATED', 'host', null, { deviceId: device.id });
      return { device, setup, at };
    }, TX_OPTIONS);
    res.status(201).json({ device: deviceView(result.device, result.at), setup: result.setup });
  } catch (error) {
    fail(res, error, 'create door device');
  }
});

/**
 * POST /api/tickets/events/:id/devices/:deviceId/revoke {} -> { ok: true }
 * Works on unpaired grants too. Ordered by the event lock, so a scan that
 * commits after this sees the revocation. Repeating it changes nothing.
 */
router.post('/events/:id/devices/:deviceId/revoke', requireAuth, async (req: Request, res: Response) => {
  try {
    const owner = ownerOf(req);
    const eventId = checkId(req.params.id, EVENT_NOT_FOUND);
    const deviceId = checkId(req.params.deviceId, DEVICE_NOT_FOUND);
    await prisma.$transaction(async (tx) => {
      await lockEvent(tx, eventId);
      await ownedEvent(tx, owner, eventId);
      const device = await tx.ticketDevice.findFirst({ where: { id: deviceId, eventId } });
      if (!device) throw DEVICE_NOT_FOUND();
      if (device.revokedAt) return;
      await tx.ticketDevice.update({ where: { id: device.id }, data: { revokedAt: new Date(), setupHash: null } });
      await audit(tx, eventId, 'DEVICE_REVOKED', 'host', null, { deviceId: device.id, wasPaired: device.pairedAt !== null });
    }, TX_OPTIONS);
    res.json({ ok: true });
  } catch (error) {
    fail(res, error, 'revoke door device');
  }
});

// ---------------------------------------------------------------------------
// Organizer: disputes and close
// ---------------------------------------------------------------------------

const ResolveSchema = z.object({
  guestId: z.string().regex(ID_SHAPE, { message: 'is not a guest id' }),
  decision: z.enum(['HOLD', 'HONOR', 'DENY']),
  reason: PlainText('Reason', 500),
});

/**
 * POST /api/tickets/events/:id/resolve { guestId, decision, reason } -> { ok: true }
 * A supervised decision about a guest's existing admission. HOLD may be
 * repeated and later finalized; HONOR and DENY are final, once, even from two
 * tabs at the same moment. Never creates another admission or frees a seat.
 */
router.post('/events/:id/resolve', requireAuth, async (req: Request, res: Response) => {
  try {
    const owner = ownerOf(req);
    const eventId = checkId(req.params.id, EVENT_NOT_FOUND);
    const body = ResolveSchema.parse(req.body ?? {});
    await prisma.$transaction(async (tx) => {
      await lockEvent(tx, eventId);
      const event = await ownedEvent(tx, owner, eventId);
      if (body.decision === 'HONOR') requireOpen(event, now());
      const guest = await tx.ticketGuest.findFirst({ where: { id: body.guestId, eventId }, select: { id: true } });
      if (!guest) throw GUEST_NOT_FOUND();
      const admission = await tx.ticketAdmission.findUnique({ where: { guestId: guest.id }, include: { dispute: true } });
      if (!admission) {
        throw new TicketRefused(409, 'not_admitted', 'This guest has no recorded entry to resolve. Check them in at the door instead.');
      }
      const previous = admission.dispute;
      if (previous && previous.state !== 'HOLD') {
        throw new TicketRefused(409, 'already_resolved', 'A final decision was already recorded for this entry, so it cannot be changed.');
      }
      const data = { state: body.decision, reason: body.reason, decidedBy: owner, decidedAt: now() };
      if (previous) {
        const updated = await tx.ticketDispute.updateMany({ where: { id: previous.id, state: 'HOLD' }, data });
        if (updated.count !== 1) {
          throw new TicketRefused(409, 'already_resolved', 'A final decision was already recorded for this entry, so it cannot be changed.');
        }
      } else {
        await tx.ticketDispute.create({ data: { eventId, admissionId: admission.id, ...data } });
      }
      await audit(tx, eventId, 'ENTRY_RESOLVED', 'host', guest.id, { decision: body.decision, previous: previous?.state ?? null });
    }, TX_OPTIONS);
    res.json({ ok: true });
  } catch (error) {
    fail(res, error, 'resolve entry');
  }
});

/**
 * POST /api/tickets/events/:id/close {} -> { ok: true }
 * Ends registration and new entries at once; every record is kept. A
 * cancelled event stays cancelled. Repeating it changes nothing.
 */
router.post('/events/:id/close', requireAuth, async (req: Request, res: Response) => {
  try {
    const owner = ownerOf(req);
    const eventId = checkId(req.params.id, EVENT_NOT_FOUND);
    await prisma.$transaction(async (tx) => {
      await lockEvent(tx, eventId);
      const event = await ownedEvent(tx, owner, eventId);
      if (event.status === 'CANCELLED') throw EVENT_CANCELLED();
      if (event.status === 'CLOSED') return;
      await tx.ticketEvent.update({ where: { id: eventId }, data: { status: 'CLOSED', closedAt: now() } });
      await audit(tx, eventId, 'EVENT_CLOSED', 'host');
    }, TX_OPTIONS);
    res.json({ ok: true });
  } catch (error) {
    fail(res, error, 'close event');
  }
});

// ---------------------------------------------------------------------------
// Staff: /gate/*
// ---------------------------------------------------------------------------

const SESSION_MESSAGE = 'This door device is not signed in. Ask the organizer for a new setup code.';

const PairSchema = z.object({ setup: z.string().max(200) });
const SessionSchema = z.object({ session: z.string().max(200) });
const LookupSchema = z.object({ session: z.string().max(200), q: z.string().max(200) });
const AttemptId = z.string().regex(UUID_SHAPE);
const ScanSchema = z.object({
  session: z.string().max(200),
  attemptId: AttemptId,
  code: z.string().min(1).max(500).optional(),
  guestId: z.string().regex(ID_SHAPE).optional(),
  challenge: z.string().max(200).optional(),
  confirmed: z.boolean().optional(),
});
const RecoverSchema = z.object({ session: z.string().max(200), attemptId: AttemptId });

/** POST /api/tickets/gate/pair { setup } -> { session, ...GateInfo } */
router.post('/gate/pair', async (req: Request, res: Response) => {
  try {
    const { setup } = secretBody(PairSchema, req.body, 'The setup code is incomplete. Scan or open it again.');
    res.json(await pairDevice(setup));
  } catch (error) {
    fail(res, error, 'gate pair');
  }
});

/** POST /api/tickets/gate/status { session } -> GateInfo (403 once access has ended) */
router.post('/gate/status', async (req: Request, res: Response) => {
  try {
    const { session } = secretBody(SessionSchema, req.body, SESSION_MESSAGE);
    const device = await staffDevice(prisma, session);
    res.json(gateInfo(device, device.event));
  } catch (error) {
    fail(res, error, 'gate status');
  }
});

/** POST /api/tickets/gate/lookup { session, q } -> { guests: [{ guestId, name, checkedInAt }] } */
router.post('/gate/lookup', async (req: Request, res: Response) => {
  try {
    const body = secretBody(LookupSchema, req.body, 'Type at least 2 letters of the guest’s name.');
    const q = body.q.replace(/\s+/g, ' ').trim();
    const letters = q.match(/\p{L}/gu)?.length ?? 0;
    if (letters < 2 || q.length > 60 || !LOOKUP_SHAPE.test(q)) {
      throw new TicketRefused(400, 'validation_failed', 'Type at least 2 letters of the guest’s name, using letters, numbers and spaces.');
    }
    res.json({ guests: await lookupGuests(body.session, q) });
  } catch (error) {
    fail(res, error, 'gate lookup');
  }
});

/**
 * POST /api/tickets/gate/scan { session, attemptId, code | guestId, challenge?, confirmed? } -> Decision
 * challenge and confirmed come together, only to answer CONFIRM_IDENTITY.
 */
router.post('/gate/scan', async (req: Request, res: Response) => {
  try {
    const body = secretBody(ScanSchema, req.body, 'This check is incomplete. Start a new scan.');
    if ((body.code === undefined) === (body.guestId === undefined)) {
      throw new TicketRefused(400, 'validation_failed', 'Send either a scanned ticket or a selected guest, not both.');
    }
    if ((body.challenge === undefined) !== (body.confirmed === undefined)) {
      throw new TicketRefused(400, 'validation_failed', 'An identity answer needs both the challenge and whether the person matched.');
    }
    const target: ScanTarget =
      body.code !== undefined ? { method: 'QR', code: body.code.trim() } : { method: 'MANUAL', guestId: body.guestId as string };
    const decision = await scan({
      session: body.session,
      attemptId: body.attemptId.toLowerCase(),
      target,
      ...(body.challenge !== undefined ? { confirmation: { challenge: body.challenge, confirmed: body.confirmed === true } } : {}),
    });
    res.json(decision);
  } catch (error) {
    fail(res, error, 'gate scan');
  }
});

/** POST /api/tickets/gate/recover { session, attemptId } -> Decision (never ADMITTED) */
router.post('/gate/recover', async (req: Request, res: Response) => {
  try {
    const body = secretBody(RecoverSchema, req.body, 'This check is incomplete. Hand it to the lead.');
    res.json(await recover(body.session, body.attemptId.toLowerCase()));
  } catch (error) {
    fail(res, error, 'gate recover');
  }
});

export default router;
