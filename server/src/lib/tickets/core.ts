/**
 * Helpers shared by the Ticket only organizer, guest and door routes: refusals,
 * the event lock, ownership, the public event view and its counts, and history.
 *
 * Counts come from the authoritative rows: invitations from guest records
 * (cancelled ones included), registrations from confirmed guests and check-ins
 * from TicketAdmission. Nothing here logs a name, address or secret.
 */
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Prisma, TicketEvent } from '@prisma/client';
import { logger } from '../log.js';
import { now } from '../clock.js';
import { INTERNAL_ERROR, failureSummary, validationFailed } from '../api-errors.js';

export type Db = Prisma.TransactionClient;

export const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;
export const ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;
// eslint-disable-next-line no-control-regex
export const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** A refused request, answered as { error, message } with its status. */
export class TicketRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export const EVENT_NOT_FOUND = () => new TicketRefused(404, 'event_not_found', 'We could not find that event in your projects.');
export const GUEST_NOT_FOUND = () => new TicketRefused(404, 'guest_not_found', 'We could not find that guest on this event.');
export const EVENT_CANCELLED = () =>
  new TicketRefused(409, 'event_cancelled', 'This event has been cancelled, so nothing about it can change.');
export const EVENT_ENDED = () => new TicketRefused(409, 'event_ended', 'This event has ended.');

export function fail(res: Response, error: unknown, label: string): void {
  if (res.headersSent) return;
  if (error instanceof TicketRefused) {
    res.status(error.status).json({ error: error.code, message: error.message });
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json(validationFailed(error));
    return;
  }
  logger.error({ route: label, failure: failureSummary(error) }, 'ticket route failed');
  res.status(500).json(INTERNAL_ERROR);
}

/** Bodies that hold secrets: a validation failure names the problem without echoing any input. */
export function secretBody<O>(schema: z.ZodType<O>, body: unknown, message: string): O {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new TicketRefused(400, 'validation_failed', message);
  return parsed.data;
}

export const isUniqueViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === 'P2002';

export const PlainText = (label: string, max: number) =>
  z
    .string()
    .transform((v) => v.replace(/\s+/g, ' ').trim())
    .refine((v) => v.length > 0, { message: `${label} is required` })
    .refine((v) => v.length <= max, { message: `${label} must be at most ${max} characters` })
    .refine((v) => !CONTROL_CHARS.test(v), { message: `${label} has characters we cannot use` });

// ---------------------------------------------------------------------------
// Event state and view
// ---------------------------------------------------------------------------

export type PublicStatus = 'OPEN' | 'CANCELLED' | 'CLOSED';

/** OPEN covers a scheduled event until it ends or is closed; then CLOSED. */
export function eventStatus(event: Pick<TicketEvent, 'status' | 'endsAt'>, at: Date = now()): PublicStatus {
  if (event.status === 'CANCELLED') return 'CANCELLED';
  if (event.status === 'CLOSED' || at.getTime() >= event.endsAt.getTime()) return 'CLOSED';
  return 'OPEN';
}

export interface Counts {
  invited: number;
  registered: number;
  checkedIn: number;
}

/** invited: distinct invitations issued, including later cancellations; registered: confirmed (admitted guests stay confirmed); checkedIn: admissions. */
export async function countsFor(db: Db, eventIds: string[]): Promise<Map<string, Counts>> {
  const counts = new Map<string, Counts>(eventIds.map((id) => [id, { invited: 0, registered: 0, checkedIn: 0 }]));
  if (eventIds.length === 0) return counts;
  const byStatus = await db.ticketGuest.groupBy({
    by: ['eventId', 'status'],
    where: { eventId: { in: eventIds } },
    _count: { _all: true },
  });
  for (const row of byStatus) {
    const entry = counts.get(row.eventId);
    if (!entry) continue;
    entry.invited += row._count._all;
    if (row.status === 'CONFIRMED') entry.registered += row._count._all;
  }
  const admitted = await db.ticketAdmission.groupBy({
    by: ['eventId'],
    where: { eventId: { in: eventIds } },
    _count: { _all: true },
  });
  for (const row of admitted) {
    const entry = counts.get(row.eventId);
    if (entry) entry.checkedIn = row._count._all;
  }
  return counts;
}

export function eventView(event: TicketEvent, counts: Counts, at: Date = now()) {
  return {
    id: event.id,
    name: event.name,
    venue: event.venue,
    timeZone: event.timeZone,
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt.toISOString(),
    rsvpUntil: event.rsvpUntil.toISOString(),
    capacity: event.capacity,
    identityCheck: event.identityCheck,
    status: eventStatus(event, at),
    invited: counts.invited,
    registered: counts.registered,
    checkedIn: counts.checkedIn,
  };
}

// ---------------------------------------------------------------------------
// Ownership, locking and history
// ---------------------------------------------------------------------------

export function ownerOf(req: Request): string {
  const wallet = req.auth?.wallet;
  if (!wallet) throw new TicketRefused(401, 'missing_token', 'Sign in to manage events.');
  return wallet;
}

export function checkId(value: string | undefined, notFound: () => TicketRefused): string {
  if (!value || !ID_SHAPE.test(value)) throw notFound();
  return value;
}

/** Takes the event's row lock: every change to its guest list, registrations, devices, admissions and status is ordered by it. */
export async function lockEvent(tx: Db, eventId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "TicketEvent" WHERE "id" = ${eventId} FOR UPDATE`;
}

/** The event, when the signed-in wallet created it; otherwise not found (no hint that it exists). */
export async function ownedEvent(db: Db, owner: string, eventId: string): Promise<TicketEvent> {
  const event = await db.ticketEvent.findUnique({ where: { id: eventId } });
  if (!event || event.ownerWallet !== owner) throw EVENT_NOT_FOUND();
  return event;
}

/** Refuses changes to a cancelled or finished event. */
export function requireOpen(event: TicketEvent, at: Date): void {
  const status = eventStatus(event, at);
  if (status === 'CANCELLED') throw EVENT_CANCELLED();
  if (status === 'CLOSED') throw EVENT_ENDED();
}

export type AuditActor = 'host' | 'guest' | 'staff' | 'system';

/** One history row. Detail holds ids, counts and outcome codes only: never names, addresses, reasons, links or codes. */
export async function audit(
  db: Db,
  eventId: string,
  action: string,
  actor: AuditActor,
  guestId: string | null = null,
  detail?: Prisma.InputJsonValue
): Promise<void> {
  await db.ticketAudit.create({ data: { eventId, guestId, action, actor, ...(detail !== undefined ? { detail } : {}) } });
}
