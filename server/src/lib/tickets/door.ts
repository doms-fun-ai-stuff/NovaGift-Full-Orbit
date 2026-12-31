/**
 * Ticket only door: staff devices, gate info and admission decisions.
 *
 * Ordering: every pairing, scan, confirmation and recovery takes the event's
 * row lock (the same lock Phase 1 uses for RSVP, reissue, cancel and close)
 * and then re-reads the device, event, guest, admission and attempt rows, so
 * competing requests from any number of API processes are decided one at a
 * time on the current data. Unique indexes back this up: one admission per
 * guest, one attempt per (device, attempt id), one admission per attempt.
 *
 * Green (ADMITTED) is returned only by the request whose transaction created
 * the admission. Every repeat of that attempt answers RECORDED; any other
 * attempt for the same guest answers DUPLICATE with the original gate and
 * time. A recovery of an attempt the server never saw stores a fenced
 * NO_ENTRY row, so a late copy of that request can never admit.
 *
 * Secrets (setup, session, challenge, entry code) are only hashed and compared;
 * they are never logged or stored raw.
 */
import crypto from 'node:crypto';
import type { TicketAttempt, TicketDevice, TicketEvent, TicketGuest } from '@prisma/client';
import { prisma } from '../../db/client.js';
import { now } from '../clock.js';
import { hashSecret, isTokenShape, newToken } from './credentials.js';
import { TX_OPTIONS, TicketRefused, audit, eventStatus, isUniqueViolation, lockEvent, type Db } from './core.js';

/** A setup secret pairs a device within 10 minutes (real time). */
export const SETUP_TTL_MS = 10 * 60 * 1000;
/** A grant lasts one shift at most, and never past the event end (business time). */
export const SHIFT_MS = 8 * 60 * 60 * 1000;
/** An identity challenge must be answered within 3 minutes (real time). */
const CHALLENGE_TTL_MS = 3 * 60 * 1000;
/** Invalid scans allowed per device per window, shared by every API process (valid scans never count). */
const INVALID_LIMIT = 50;
const INVALID_WINDOW_MS = 10 * 60 * 1000;
/** Guest lookups per device per window, shared by every API process. */
const LOOKUP_LIMIT = 300;
const LOOKUP_WINDOW_MS = 10 * 60 * 1000;
const LOOKUP_RESULTS = 10;
const ENTRY_CODE_SHAPE = /^NGT1[A-Za-z0-9_-]{43}$/;

type DeviceWithEvent = TicketDevice & { event: TicketEvent };

// ---------------------------------------------------------------------------
// Refusals (non-2xx). None of them says anything about the event or its guests.
// ---------------------------------------------------------------------------

const ACCESS_ENDED = () =>
  new TicketRefused(403, 'access_ended', 'This door device is not signed in. Ask the organizer for a new setup code.');
const DEVICE_REVOKED = () =>
  new TicketRefused(403, 'device_revoked', 'The organizer withdrew access for this device. Stop scanning and hand any open cases to the lead.');
const ACCESS_EXPIRED = () =>
  new TicketRefused(403, 'access_expired', 'Access for this device has expired. Ask the organizer for a new setup code.');
const SETUP_INVALID = () =>
  new TicketRefused(403, 'setup_invalid', 'This setup code has been used, has expired or was withdrawn. Ask the organizer for a new one.');
const SETUP_EVENT_CLOSED = () => new TicketRefused(403, 'event_closed', 'Entry to this event has closed, so this device cannot be set up.');
const ATTEMPT_REUSED = () =>
  new TicketRefused(409, 'attempt_reused', 'This attempt id was already used for a different ticket. Start a new scan.');
const TOO_MANY_INVALID = () =>
  new TicketRefused(429, 'too_many_invalid', 'Too many invalid tickets on this device in the last few minutes. Pause and ask the lead for help.');
const TOO_MANY_LOOKUPS = () =>
  new TicketRefused(429, 'too_many_lookups', 'Too many guest searches on this device in the last few minutes. Please wait a moment.');

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

export type Outcome = 'ADMITTED' | 'RECORDED' | 'DUPLICATE' | 'CONFIRM_IDENTITY' | 'INVALID' | 'CLOSED' | 'FULL' | 'NO_ENTRY';

export interface Decision {
  outcome: Outcome;
  name?: string;
  gate?: string;
  checkedInAt?: string;
  challenge?: string;
  reason?: string;
}

type FinalOutcome = 'DUPLICATE' | 'INVALID' | 'CLOSED' | 'FULL' | 'NO_ENTRY';

const REASON = {
  notValid: 'This is not a valid ticket for this event.',
  guestCancelled: 'This ticket was cancelled.',
  notConfirmed: 'This guest has not confirmed a place.',
  withdrawn: 'This ticket has been replaced or withdrawn.',
  eventCancelled: 'This event was cancelled.',
  entryClosed: 'Entry to this event has closed.',
  full: 'The event is at capacity.',
  duplicate: 'This ticket has already been used to enter.',
  notReceived: 'This check never reached the server, so it admitted no one. Scan the ticket again.',
  identityNotConfirmed: 'Identity was not confirmed, so no one was admitted.',
  confirmationStale: 'This identity check expired or no longer matches the ticket. Scan the ticket again.',
  unknownConfirmation: 'This confirmation does not match a check on this device. Scan the ticket again.',
} as const;

// ---------------------------------------------------------------------------
// Devices and gate info
// ---------------------------------------------------------------------------

export type DeviceState = 'PENDING' | 'ACTIVE' | 'REVOKED' | 'EXPIRED';

export function deviceState(device: TicketDevice, at: Date = now()): DeviceState {
  if (device.revokedAt) return 'REVOKED';
  if (device.expiresAt.getTime() <= at.getTime()) return 'EXPIRED';
  if (device.pairedAt) return 'ACTIVE';
  if (device.setupExpiresAt.getTime() <= Date.now()) return 'EXPIRED';
  return 'PENDING';
}

export function deviceView(device: TicketDevice, at: Date = now()) {
  return {
    id: device.id,
    gate: device.gate,
    operator: device.operator,
    expiresAt: device.expiresAt.toISOString(),
    state: deviceState(device, at),
  };
}

export function gateInfo(device: TicketDevice, event: TicketEvent, at: Date = now()) {
  return {
    eventId: event.id,
    name: event.name,
    timeZone: event.timeZone,
    gate: device.gate,
    operator: device.operator,
    identityCheck: event.identityCheck,
    expiresAt: device.expiresAt.toISOString(),
    open: eventStatus(event, at) === 'OPEN' && at >= event.startsAt,
    startsAt: event.startsAt.toISOString(),
    serverTime: at.toISOString(),
  };
}

/** The paired, unrevoked, unexpired device behind a staff session; checked on every staff request. */
export async function staffDevice(db: Db, session: string): Promise<DeviceWithEvent> {
  if (!isTokenShape(session)) throw ACCESS_ENDED();
  const device = await db.ticketDevice.findUnique({ where: { sessionHash: hashSecret(session) }, include: { event: true } });
  if (!device || !device.pairedAt) throw ACCESS_ENDED();
  if (device.revokedAt) throw DEVICE_REVOKED();
  if (device.expiresAt.getTime() <= now().getTime()) throw ACCESS_EXPIRED();
  return device;
}

/** Exchanges a one-time setup secret for the grant's only device session. Of two simultaneous pairings exactly one succeeds. */
export async function pairDevice(setup: string): Promise<{ session: string } & ReturnType<typeof gateInfo>> {
  if (!isTokenShape(setup)) throw SETUP_INVALID();
  const setupHash = hashSecret(setup);
  const candidate = await prisma.ticketDevice.findUnique({ where: { setupHash }, select: { eventId: true } });
  if (!candidate) throw SETUP_INVALID();
  return prisma.$transaction(async (tx) => {
    await lockEvent(tx, candidate.eventId);
    const device = await tx.ticketDevice.findUnique({ where: { setupHash }, include: { event: true } });
    const at = now();
    if (!device || device.revokedAt || device.pairedAt) throw SETUP_INVALID();
    if (device.setupExpiresAt.getTime() <= Date.now() || device.expiresAt.getTime() <= at.getTime()) throw SETUP_INVALID();
    if (eventStatus(device.event, at) !== 'OPEN') throw SETUP_EVENT_CLOSED();
    const session = newToken();
    const pairedAt = new Date();
    const claimed = await tx.ticketDevice.updateMany({
      where: { id: device.id, setupHash, pairedAt: null, revokedAt: null },
      data: { setupHash: null, sessionHash: hashSecret(session), pairedAt },
    });
    if (claimed.count !== 1) throw SETUP_INVALID();
    await audit(tx, device.eventId, 'DEVICE_PAIRED', 'staff', null, { deviceId: device.id });
    return { session, ...gateInfo(device, device.event, at) };
  }, TX_OPTIONS);
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

/**
 * Match revocation and closure ordering at the door. Read authority, consume
 * the shared device budget and fetch the minimal roster under one event lock.
 */
export async function lookupGuests(session: string, q: string) {
  const candidate = await staffDevice(prisma, session);
  return prisma.$transaction(async (tx) => {
    await lockEvent(tx, candidate.eventId);
    const device = await staffDevice(tx, session);
    if (!gateInfo(device, device.event).open) throw new TicketRefused(409, 'gate_closed', 'Guest lookup is paused while entry is closed.');
    const fresh = device.lookupWindowAt.getTime() <= Date.now() - LOOKUP_WINDOW_MS;
    if (!fresh && device.lookupCount >= LOOKUP_LIMIT) throw TOO_MANY_LOOKUPS();
    await tx.ticketDevice.update({
      where: { id: device.id },
      data: fresh ? { lookupWindowAt: new Date(), lookupCount: 1 } : { lookupCount: { increment: 1 } },
    });
    const guests = await tx.ticketGuest.findMany({
      where: { eventId: device.eventId, status: 'CONFIRMED', name: { contains: q, mode: 'insensitive' } },
      select: { id: true, name: true, checkedInAt: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: LOOKUP_RESULTS,
    });
    return guests.map((g) => ({ guestId: g.id, name: g.name, checkedInAt: g.checkedInAt?.toISOString() ?? null }));
  }, TX_OPTIONS);
}

// ---------------------------------------------------------------------------
// Scan, confirm and recover
// ---------------------------------------------------------------------------

export type ScanTarget = { method: 'QR'; code: string } | { method: 'MANUAL'; guestId: string };

export interface ScanInput {
  session: string;
  attemptId: string;
  target: ScanTarget;
  /** Present (with confirmed) only when answering CONFIRM_IDENTITY. */
  confirmation?: { challenge: string; confirmed: boolean };
}

type Evaluation =
  | { kind: 'final'; outcome: FinalOutcome; reason: string; guestId: string | null }
  | { kind: 'ready'; guest: TicketGuest };

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function requestKey(target: ScanTarget): string {
  return hashSecret(target.method === 'QR' ? `qr:${hashSecret(target.code)}` : `guest:${target.guestId}`);
}

const stop = (outcome: FinalOutcome, reason: string, guestId: string | null = null): Evaluation => ({
  kind: 'final',
  outcome,
  reason,
  guestId,
});

/** Every condition for entry, read again under the event lock with business time. */
async function evaluate(tx: Db, event: TicketEvent, target: ScanTarget): Promise<Evaluation> {
  const at = now();
  const status = eventStatus(event, at);
  if (status === 'CANCELLED') return stop('CLOSED', REASON.eventCancelled);
  if (status === 'CLOSED') return stop('CLOSED', REASON.entryClosed);
  if (at < event.startsAt) return stop('CLOSED', 'Doors have not opened yet.');

  let guest: TicketGuest | null = null;
  if (target.method === 'QR') {
    if (ENTRY_CODE_SHAPE.test(target.code)) {
      guest = await tx.ticketGuest.findUnique({ where: { entryCodeHash: hashSecret(target.code) } });
    }
  } else {
    guest = await tx.ticketGuest.findUnique({ where: { id: target.guestId } });
  }
  // Unknown, rotated, revoked and other events' tickets look the same.
  if (!guest || guest.eventId !== event.id) return stop('INVALID', REASON.notValid);

  // Already admitted wins over every other condition, capacity included.
  const admission = await tx.ticketAdmission.findUnique({ where: { guestId: guest.id }, select: { id: true } });
  if (admission || guest.checkedInAt) return stop('DUPLICATE', REASON.duplicate, guest.id);

  if (guest.status === 'CANCELLED') return stop('INVALID', REASON.guestCancelled, guest.id);
  if (guest.status !== 'CONFIRMED') return stop('INVALID', REASON.notConfirmed, guest.id);
  if (!guest.entryCodeHash) return stop('INVALID', REASON.withdrawn, guest.id);

  const admitted = await tx.ticketAdmission.count({ where: { eventId: event.id } });
  if (admitted >= event.capacity) return stop('FULL', REASON.full, guest.id);
  return { kind: 'ready', guest };
}

/** The original gate, time and name of a guest's admission. */
async function duplicateDecision(tx: Db, guestId: string | null): Promise<Decision> {
  if (!guestId) return { outcome: 'DUPLICATE', reason: REASON.duplicate };
  const admission = await tx.ticketAdmission.findUnique({ where: { guestId }, include: { guest: { select: { name: true } } } });
  if (admission) {
    return {
      outcome: 'DUPLICATE',
      name: admission.guest.name,
      gate: admission.gate,
      checkedInAt: admission.checkedInAt.toISOString(),
      reason: REASON.duplicate,
    };
  }
  const guest = await tx.ticketGuest.findUnique({ where: { id: guestId }, select: { name: true, checkedInAt: true } });
  return {
    outcome: 'DUPLICATE',
    ...(guest ? { name: guest.name } : {}),
    ...(guest?.checkedInAt ? { checkedInAt: guest.checkedInAt.toISOString() } : {}),
    reason: REASON.duplicate,
  };
}

/** The answer for an attempt already decided. Never green: a committed admission comes back as RECORDED. */
async function storedDecision(tx: Db, attempt: TicketAttempt): Promise<Decision> {
  if (attempt.outcome === 'ADMITTED') {
    const admission = await tx.ticketAdmission.findUnique({
      where: { attemptRowId: attempt.id },
      include: { guest: { select: { name: true } } },
    });
    if (!admission) return { outcome: 'NO_ENTRY', reason: REASON.notReceived };
    return { outcome: 'RECORDED', name: admission.guest.name, gate: admission.gate, checkedInAt: admission.checkedInAt.toISOString() };
  }
  if (attempt.outcome === 'DUPLICATE') return duplicateDecision(tx, attempt.guestId);
  if (attempt.outcome === 'CONFIRM_IDENTITY') return { outcome: 'NO_ENTRY', reason: REASON.identityNotConfirmed };
  return { outcome: attempt.outcome, ...(attempt.reason ? { reason: attempt.reason } : {}) };
}

const CLEAR_CHALLENGE = { challengeHash: null, challengeVersion: null, challengeExpiresAt: null } as const;

interface AttemptContext {
  tx: Db;
  device: DeviceWithEvent;
  attemptId: string;
  target: ScanTarget;
  key: string;
  existing: TicketAttempt | null;
}

/** Stores a final (non-green) outcome on the attempt, new or pending. */
async function settle(ctx: AttemptContext, outcome: FinalOutcome, reason: string, guestId: string | null): Promise<Decision> {
  const data = { outcome, reason, guestId, ...CLEAR_CHALLENGE };
  const row = ctx.existing
    ? await ctx.tx.ticketAttempt.update({ where: { id: ctx.existing.id }, data })
    : await ctx.tx.ticketAttempt.create({
        data: {
          eventId: ctx.device.eventId,
          deviceId: ctx.device.id,
          attemptId: ctx.attemptId,
          requestKey: ctx.key,
          method: ctx.target.method,
          ...data,
        },
      });
  return storedDecision(ctx.tx, row);
}

/** Issues a fresh one-time challenge bound to this event, device, attempt, guest and ticket version. */
async function challengeFor(ctx: AttemptContext, guest: TicketGuest): Promise<Decision> {
  const challenge = newToken();
  const data = {
    outcome: 'CONFIRM_IDENTITY' as const,
    reason: null,
    guestId: guest.id,
    challengeHash: hashSecret(challenge),
    challengeVersion: guest.entryCodeHash,
    challengeExpiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
  };
  if (ctx.existing) {
    await ctx.tx.ticketAttempt.update({ where: { id: ctx.existing.id }, data });
  } else {
    await ctx.tx.ticketAttempt.create({
      data: {
        eventId: ctx.device.eventId,
        deviceId: ctx.device.id,
        attemptId: ctx.attemptId,
        requestKey: ctx.key,
        method: ctx.target.method,
        ...data,
      },
    });
  }
  return { outcome: 'CONFIRM_IDENTITY', name: guest.name, challenge };
}

/** Commits the one admission for this guest and answers green, once. */
async function admit(ctx: AttemptContext, guest: TicketGuest, identityConfirmed: boolean): Promise<Decision> {
  const { tx, device } = ctx;
  const at = now();
  const attemptData = { outcome: 'ADMITTED' as const, reason: null, guestId: guest.id, ...CLEAR_CHALLENGE };
  const attempt = ctx.existing
    ? await tx.ticketAttempt.update({ where: { id: ctx.existing.id }, data: attemptData })
    : await tx.ticketAttempt.create({
        data: {
          eventId: device.eventId,
          deviceId: device.id,
          attemptId: ctx.attemptId,
          requestKey: ctx.key,
          method: ctx.target.method,
          ...attemptData,
        },
      });
  await tx.ticketAdmission.create({
    data: {
      keepsake: { create: { version: 1 } },
      eventId: device.eventId,
      guestId: guest.id,
      deviceId: device.id,
      attemptRowId: attempt.id,
      gate: device.gate,
      operator: device.operator,
      method: ctx.target.method,
      identityConfirmed,
      checkedInAt: at,
    },
  });
  const marked = await tx.ticketGuest.updateMany({ where: { id: guest.id, checkedInAt: null }, data: { checkedInAt: at } });
  // Cannot happen under the lock; rolling back keeps the admission and the guest row in step.
  if (marked.count !== 1) throw new Error('guest check-in time out of step with admission');
  await audit(tx, device.eventId, 'GUEST_ADMITTED', 'staff', guest.id, {
    deviceId: device.id,
    method: ctx.target.method,
    identityConfirmed,
  });
  return { outcome: 'ADMITTED', name: guest.name, gate: device.gate, checkedInAt: at.toISOString() };
}

async function checkInvalidBudget(tx: Db, deviceId: string): Promise<void> {
  const recent = await tx.ticketAttempt.count({
    where: { deviceId, outcome: 'INVALID', createdAt: { gt: new Date(Date.now() - INVALID_WINDOW_MS) } },
  });
  if (recent >= INVALID_LIMIT) throw TOO_MANY_INVALID();
}

/** Runs a door transaction; a unique-index race (another process won) is answered by running it once more on the committed data. */
async function doorTransaction<T>(eventId: string, run: (tx: Db) => Promise<T>): Promise<T> {
  const once = () =>
    prisma.$transaction(async (tx) => {
      await lockEvent(tx, eventId);
      return run(tx);
    }, TX_OPTIONS);
  try {
    return await once();
  } catch (error) {
    if (isUniqueViolation(error)) return once();
    throw error;
  }
}

/** POST /gate/scan: one QR or manual entry attempt, or its identity confirmation. */
export async function scan(input: ScanInput): Promise<Decision> {
  const first = await staffDevice(prisma, input.session);
  return doorTransaction(first.eventId, async (tx) => {
    // Again under the lock: a revocation or expiry that landed first wins.
    const device = await staffDevice(tx, input.session);
    const existing = await tx.ticketAttempt.findUnique({
      where: { deviceId_attemptId: { deviceId: device.id, attemptId: input.attemptId } },
    });
    const ctx: AttemptContext = { tx, device, attemptId: input.attemptId, target: input.target, key: requestKey(input.target), existing };

    if (existing) {
      if (existing.requestKey !== null && existing.requestKey !== ctx.key) throw ATTEMPT_REUSED();
      if (existing.outcome !== 'CONFIRM_IDENTITY') return storedDecision(tx, existing);
    } else {
      if (input.confirmation) {
        // A confirmation for a check this device never started: fence the id.
        return settle(ctx, 'NO_ENTRY', REASON.unknownConfirmation, null);
      }
      await checkInvalidBudget(tx, device.id);
    }

    const evaluation = await evaluate(tx, device.event, input.target);
    if (evaluation.kind === 'final') return settle(ctx, evaluation.outcome, evaluation.reason, evaluation.guestId);
    const { guest } = evaluation;

    if (!device.event.identityCheck) return admit(ctx, guest, false);

    // Identity-checked event.
    if (!existing) return challengeFor(ctx, guest);
    if (!input.confirmation) {
      // The same check asked again (its answer was lost): a new challenge replaces the old one.
      if (existing.guestId !== guest.id) return settle(ctx, 'NO_ENTRY', REASON.confirmationStale, guest.id);
      return challengeFor(ctx, guest);
    }

    const { challenge, confirmed } = input.confirmation;
    const fresh =
      isTokenShape(challenge) &&
      existing.challengeHash !== null &&
      sameHash(existing.challengeHash, hashSecret(challenge)) &&
      existing.challengeExpiresAt !== null &&
      existing.challengeExpiresAt.getTime() > Date.now() &&
      existing.guestId === guest.id &&
      existing.challengeVersion !== null &&
      existing.challengeVersion === guest.entryCodeHash;
    if (!fresh) return settle(ctx, 'NO_ENTRY', REASON.confirmationStale, guest.id);
    if (!confirmed) {
      await audit(tx, device.eventId, 'IDENTITY_NOT_CONFIRMED', 'staff', guest.id, { deviceId: device.id });
      return settle(ctx, 'NO_ENTRY', REASON.identityNotConfirmed, guest.id);
    }
    return admit(ctx, guest, true);
  });
}

/** POST /gate/recover: the safe answer for an attempt whose response was lost. Never green. */
export async function recover(session: string, attemptId: string): Promise<Decision> {
  const first = await staffDevice(prisma, session);
  return doorTransaction(first.eventId, async (tx) => {
    const device = await staffDevice(tx, session);
    const existing = await tx.ticketAttempt.findUnique({ where: { deviceId_attemptId: { deviceId: device.id, attemptId } } });
    if (!existing) {
      const fenced = await tx.ticketAttempt.create({
        data: { eventId: device.eventId, deviceId: device.id, attemptId, outcome: 'NO_ENTRY', reason: REASON.notReceived },
      });
      return storedDecision(tx, fenced);
    }
    if (existing.outcome === 'CONFIRM_IDENTITY') {
      const closed = await tx.ticketAttempt.update({
        where: { id: existing.id },
        data: { outcome: 'NO_ENTRY', reason: REASON.identityNotConfirmed, ...CLEAR_CHALLENGE },
      });
      return storedDecision(tx, closed);
    }
    return storedDecision(tx, existing);
  });
}
