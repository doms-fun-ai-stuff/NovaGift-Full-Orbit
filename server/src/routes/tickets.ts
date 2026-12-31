/**
 * Ticket only events (Phase 1): organizer events, guest lists, invitations and
 * the private guest ticket page. Mounted at /api/tickets only when
 * TICKET_EVENTS=1.
 *
 * Kept apart from Project, QrEvent, ClaimPass and every financial route: there
 * is no asset, budget, deposit, payout or claim here. The door (Phase 2: staff
 * devices, admission, disputes and close) lives in ticketDoor.ts.
 *
 * Organizer routes use the Studio sign-in (requireAuth) and see only events
 * their own wallet created. Guest routes take secrets only in POST bodies:
 * a one-time invite (from the /ticket#<invite> link) is exchanged once for a
 * private session, and the entry code shown in the QR is a separate opaque
 * value that reissue rotates and cancellation revokes. Secrets, names and
 * addresses are never logged; logs carry ids and outcome codes only.
 *
 * Event windows use the business clock (lib/clock now()); link records, session
 * expiry and message throttles use real time.
 */
import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { Prisma, type TicketEvent, type TicketGuest } from '@prisma/client';
import { prisma } from '../db/client.js';
import { env } from '../config/env.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { now } from '../lib/clock.js';
import { sendEmail } from '../lib/email.js';
import { logger } from '../lib/log.js';
import { failureSummary } from '../lib/api-errors.js';
import { formatEventTime } from '../lib/studio-emails.js';
import { binding, deviceToken, WALLET_COOKIE, REVOKED_ENTRY, entryCode, hashSecret, isTokenShape, issueEntry, newToken } from '../lib/tickets/credentials.js';
import {
  renderEventCancelledEmail,
  renderGuestCancelledEmail,
  renderLinkEmail,
  type LinkPurpose,
  type TicketEmail,
} from '../lib/tickets/emails.js';
import {
  CONTROL_CHARS,
  EVENT_CANCELLED,
  EVENT_ENDED,
  EVENT_NOT_FOUND,
  GUEST_NOT_FOUND,
  ID_SHAPE,
  PlainText,
  TX_OPTIONS,
  TicketRefused,
  audit,
  checkId,
  countsFor,
  eventStatus,
  eventView,
  fail,
  isUniqueViolation,
  lockEvent,
  ownedEvent,
  ownerOf,
  requireOpen,
  secretBody as guestBody,
  type Counts,
  type Db,
} from '../lib/tickets/core.js';
import doorRoutes from './ticketDoor.js';
import { waitForAdmission } from '../lib/tickets/arrival.js';

const router = Router();

type GuestStatus = TicketGuest['status'];

const MAX_ROWS = 200;
const MAX_CAPACITY = 5000;
const NAME_MAX = 100;
const EMAIL_MAX = 254;
/** A guest link works until a day after the event ends (business time). */
const LINK_GRACE_MS = 24 * 60 * 60 * 1000;
/** A guest session lasts 30 days (real time), or until reissue revokes it. */
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Organizer resends and reissues per guest per hour. */
const HOST_MESSAGES_PER_HOUR = 10;
/** Recovery links per guest: at most this many per window, and not two within the cooldown. */
const RECOVERY_PER_WINDOW = 3;
const RECOVERY_WINDOW_MS = 15 * 60 * 1000;
const RECOVERY_COOLDOWN_MS = 60 * 1000;
/** Parallel sends for one request. */
const SEND_CONCURRENCY = 4;

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const EMAIL_SHAPE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:".]+(?:\.[^\s@<>()[\]\\,;:".]+)+$/;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

const GUEST_CANCELLED = (action: 'resend' | 'reissue') =>
  new TicketRefused(409, 'guest_cancelled', action === 'reissue'
    ? 'This guest was cancelled, so their ticket cannot be reissued.'
    : 'This guest was cancelled. Their history is kept, but they cannot be sent new links.');
const SESSION_ENDED = () =>
  new TicketRefused(
    401,
    'session_ended',
    'This ticket page is no longer signed in. Open the newest email link you received, or ask for a new link with your email address.'
  );

// ---------------------------------------------------------------------------
// Feature switch
// ---------------------------------------------------------------------------

router.use((_req: Request, res: Response, next: NextFunction) => {
  if (process.env.TICKET_EVENTS !== '1') {
    res.status(404).json({ error: 'not_enabled', message: 'Ticket only events are not switched on here.' });
    return;
  }
  next();
});

// Phase 2: the door (organizer dashboard, staff devices, admission).
router.use(doorRoutes);

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

/** The organizer's view of a guest: no links, sessions or entry codes. */
function hostGuestView(guest: TicketGuest) {
  return {
    id: guest.id,
    name: guest.name,
    email: guest.email,
    status: guest.status,
    delivery: guest.delivery,
    checkedInAt: guest.checkedInAt?.toISOString() ?? null,
  };
}

function guestDetails(event: TicketEvent, at: Date) {
  return {
    entrance: event.entrance,
    accessLabel: event.accessLabel,
    name: event.name,
    venue: event.venue,
    timeZone: event.timeZone,
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt.toISOString(),
    status: eventStatus(event, at),
    identityCheck: event.identityCheck,
  };
}

function guestEventView(event: TicketEvent, at: Date) {
  return {
    ...guestDetails(event, at),
    id: event.id,
    passArtwork: event.passArtwork,
    rsvpUntil: event.rsvpUntil.toISOString(),
  };
}

// One lookup per snapshot, including a wallet with several admitted guests.
// Gate and time belong to the admission, never to the advertised entrance.
async function admissionViews(db: Db, guests: TicketGuest[]) {
  const ids = guests.filter(g => g.checkedInAt).map(g => g.id);
  const rows = ids.length ? await db.ticketAdmission.findMany({
    where: { guestId: { in: ids } },
    select: { guestId: true, gate: true, checkedInAt: true, keepsake: { select: { version: true } } },
  }) : [];
  return new Map(rows.map(row => [row.guestId, row]));
}

type Admission = { gate: string; checkedInAt: Date; keepsake: { version: number } | null };

/** The guest's own view. The entry code shows only for a confirmed, unrevoked ticket of an open event. */
function guestView(guest: TicketGuest, event: TicketEvent, at: Date, admission?: Admission) {
  const showCode = guest.status === 'CONFIRMED' && guest.checkedInAt === null && guest.entrySalt !== null && eventStatus(event, at) === 'OPEN';
  return {
    name: guest.name,
    status: guest.status,
    checkedInAt: (admission?.checkedInAt ?? guest.checkedInAt)?.toISOString() ?? null,
    gate: admission?.gate ?? null,
    hasKeepsake: !!admission?.keepsake,
    code: showCode ? entryCode(guest.id, guest.entrySalt as string) : null,
  };
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function appOrigin(): string {
  return env.QR_BASE_URL.replace(/\/+$/, '');
}

/** The guest link; the invite is in the fragment, which browsers never send to a server. */
function guestLink(eventId: string, invite: string): string {
  return `${appOrigin()}/ticket?event=${encodeURIComponent(eventId)}#${invite}`;
}

function linkExpiry(event: TicketEvent): Date {
  return new Date(event.endsAt.getTime() + LINK_GRACE_MS);
}

/** A new one-time link record; the raw invite exists only in memory until it is emailed. */
async function createInvite(tx: Db, event: TicketEvent, guestId: string, purpose: LinkPurpose) {
  const invite = newToken();
  const row = await tx.ticketInvite.create({
    data: { guestId, tokenHash: hashSecret(invite), purpose, expiresAt: linkExpiry(event) },
    select: { id: true },
  });
  return { inviteId: row.id, invite };
}

async function eachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/** The last message begun for each guest while it is under way. One API process sends them all. */
const lastMessage = new Map<string, symbol>();

/** Takes a message's place in the order. Done as the last thing under the event's lock, so that a later message is really the later one. */
function beginMessage(guestId: string): symbol {
  const mine = Symbol(guestId);
  lastMessage.set(guestId, mine);
  return mine;
}

/**
 * Sends one message and records the outcome on the guest. Never throws. A slow earlier message that ends after a later one was
 * begun is not recorded: the list says what became of the last one, which may be the news that the event is cancelled.
 */
async function deliver(
  eventId: string,
  guestId: string,
  to: string,
  email: () => TicketEmail,
  mine: symbol
): Promise<'SENT' | 'FAILED'> {
  let delivery: 'SENT' | 'FAILED' = 'FAILED';
  try {
    const message = email();
    await sendEmail({ to, subject: message.subject, html: message.html, text: message.text });
    delivery = 'SENT';
  } catch (error) {
    logger.warn({ eventId, guestId, failure: failureSummary(error) }, 'ticket email not delivered');
  }
  if (lastMessage.get(guestId) !== mine) return delivery;
  try {
    await prisma.ticketGuest.update({ where: { id: guestId }, data: { delivery } });
  } catch (error) {
    logger.error({ eventId, guestId, failure: failureSummary(error) }, 'ticket delivery status not saved');
  }
  if (lastMessage.get(guestId) === mine) lastMessage.delete(guestId);
  return delivery;
}

/** Whether a link was replaced or cancelled since it was made. When nobody can say, it counts as alive and its message goes out. */
async function isDead(inviteId: string): Promise<boolean> {
  try {
    const link = await prisma.ticketInvite.findUnique({
      where: { id: inviteId },
      select: { revokedAt: true, guest: { select: { status: true, event: { select: { status: true } } } } },
    });
    return !!link && (!!link.revokedAt || link.guest.status === 'CANCELLED' || link.guest.event.status === 'CANCELLED');
  } catch {
    return false;
  }
}

/**
 * Emails a link. When it fails the undelivered link is revoked, so it can never be used; earlier access is untouched.
 * A link that was replaced or cancelled while its message waited is not sent: nobody reads that a dead ticket is ready.
 */
async function deliverLink(
  event: TicketEvent,
  guest: Pick<TicketGuest, 'id' | 'name' | 'email' | 'status'>,
  invite: { inviteId: string; invite: string },
  purpose: LinkPurpose,
  mine: symbol
): Promise<'SENT' | 'FAILED'> {
  // A batch may have waited behind other deliveries. Check again at handoff.
  // If the optional check fails, still send the original ticket email.
  const eligible = guest.status === 'CONFIRMED' && await prisma.ticketInvite.findFirst({
    where: {
      id: invite.inviteId, guestId: guest.id, usedAt: null, revokedAt: null,
      guest: {
        eventId: event.id, status: 'CONFIRMED', checkedInAt: null, entrySalt: { not: null },
        event: { status: 'OPEN' },
      },
    },
    select: { id: true },
  }).catch(() => null);
  if (await isDead(invite.inviteId)) {
    if (lastMessage.get(guest.id) === mine) lastMessage.delete(guest.id);
    return 'FAILED';
  }
  const delivery = await deliver(event.id, guest.id, guest.email, () =>
    renderLinkEmail({
      event,
      guestName: guest.name,
      confirmed: guest.status === 'CONFIRMED',
      offerCalendar: !!eligible && eventStatus(event, now()) === 'OPEN',
      purpose,
      url: guestLink(event.id, invite.invite),
    }),
    mine
  );
  if (delivery === 'FAILED') {
    await prisma.ticketInvite
      .updateMany({ where: { id: invite.inviteId, usedAt: null }, data: { revokedAt: new Date() } })
      .catch((error) => logger.error({ eventId: event.id, failure: failureSummary(error) }, 'undelivered ticket link not revoked'));
  }
  return delivery;
}

// ---------------------------------------------------------------------------
// Organizer: events
// ---------------------------------------------------------------------------

function validZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const IsoDate = z
  .string()
  .trim()
  .max(40)
  .refine((v) => ISO_SHAPE.test(v) && !Number.isNaN(Date.parse(v)), {
    message: 'must be a date and time with a time zone offset, such as 2026-12-31T18:00:00Z',
  });

const CreateEventSchema = z.object({
  passArtwork: z.number().int().min(0).max(3).optional(),
  entrance: PlainText('Entrance', 80).optional(),
  accessLabel: PlainText('Access', 50).optional(),
  passPerk: PlainText('Perk', 180).optional(),
  name: PlainText('Event name', 120),
  venue: PlainText('Venue', 200),
  timeZone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine(validZone, { message: 'is not a time zone we recognise, such as Europe/London' }),
  startsAt: IsoDate,
  endsAt: IsoDate,
  rsvpUntil: IsoDate,
  capacity: z.number().int().min(1).max(MAX_CAPACITY),
  identityCheck: z.boolean(),
  requestId: z.string().trim().regex(UUID_SHAPE, { message: 'must be a UUID' }),
});

/**
 * GET /api/tickets/events -> { events: Event[] }
 */
router.get('/events', requireAuth, async (req: Request, res: Response) => {
  try {
    const owner = ownerOf(req);
    const events = await prisma.ticketEvent.findMany({
      where: { ownerWallet: owner },
      orderBy: [{ startsAt: 'asc' }, { createdAt: 'asc' }],
      take: 500,
    });
    const counts = await countsFor(prisma, events.map((e) => e.id));
    const at = now();
    res.json({ events: events.map((e) => eventView(e, counts.get(e.id) as Counts, at)) });
  } catch (error) {
    fail(res, error, 'list events');
  }
});

/**
 * POST /api/tickets/events
 *   { name, venue, timeZone, startsAt, endsAt, rsvpUntil, capacity, identityCheck, requestId } -> { event }
 * Idempotent on requestId (per owner, stored with the event): a repeat with the
 * same details returns the same event; different details with it are refused.
 */
router.post('/events', requireAuth, async (req: Request, res: Response) => {
  try {
    const owner = ownerOf(req);
    const body = CreateEventSchema.parse(req.body ?? {});
    const startsAt = new Date(body.startsAt);
    const endsAt = new Date(body.endsAt);
    const rsvpUntil = new Date(body.rsvpUntil);
    const requestId = body.requestId.toLowerCase();
    const fingerprint = hashSecret(
      JSON.stringify([
        body.name,
        body.venue,
        body.timeZone,
        startsAt.toISOString(),
        endsAt.toISOString(),
        rsvpUntil.toISOString(),
        body.capacity,
        body.identityCheck,
        // Preserve idempotent retries of events created before artwork was supported.
        ...(body.passArtwork != null || body.entrance || body.accessLabel || body.passPerk
          ? [body.passArtwork, body.entrance, body.accessLabel, body.passPerk] : []),
      ])
    );

    const replay = async (): Promise<boolean> => {
      const existing = await prisma.ticketEvent.findUnique({
        where: { ownerWallet_requestId: { ownerWallet: owner, requestId } },
      });
      if (!existing) return false;
      if (existing.fingerprint !== fingerprint) {
        throw new TicketRefused(
          409,
          'request_reused',
          'This request id was already used to create a different event. Start a new event form and try again.'
        );
      }
      const counts = await countsFor(prisma, [existing.id]);
      res.status(200).json({ event: eventView(existing, counts.get(existing.id) as Counts) });
      return true;
    };

    // A retry is answered before any time check, so a slow retry still gets its event.
    if (await replay()) return;

    const at = now();
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new TicketRefused(400, 'invalid_dates', 'The event must end after it starts.');
    }
    if (rsvpUntil.getTime() > endsAt.getTime()) {
      throw new TicketRefused(400, 'invalid_dates', 'Replies must close at or before the end of the event.');
    }
    if (endsAt.getTime() <= at.getTime()) {
      throw new TicketRefused(400, 'invalid_dates', 'The end time has already passed.');
    }
    if (rsvpUntil.getTime() <= at.getTime()) {
      throw new TicketRefused(400, 'invalid_dates', 'The reply deadline has already passed. Choose a later time.');
    }

    let event: TicketEvent;
    try {
      event = await prisma.$transaction(async (tx) => {
        const created = await tx.ticketEvent.create({
          data: {
            ownerWallet: owner,
            requestId,
            fingerprint,
            name: body.name,
            venue: body.venue,
            timeZone: body.timeZone,
            startsAt,
            endsAt,
            rsvpUntil,
            capacity: body.capacity,
            identityCheck: body.identityCheck,
            passArtwork: body.passArtwork, entrance: body.entrance,
            accessLabel: body.accessLabel, passPerk: body.passPerk,
          },
        });
        await audit(tx, created.id, 'EVENT_CREATED', 'host', null, { capacity: body.capacity, identityCheck: body.identityCheck });
        return created;
      });
    } catch (error) {
      // A concurrent retry with the same requestId won the insert: answer as a replay.
      if (isUniqueViolation(error) && (await replay())) return;
      throw error;
    }
    res.status(201).json({ event: eventView(event, { invited: 0, registered: 0, checkedIn: 0 }, at) });
  } catch (error) {
    fail(res, error, 'create event');
  }
});

/**
 * GET /api/tickets/events/:id -> { event, guests, serverTime }
 * As at the door, an admission between the queries must not split the snapshot.
 */
router.get('/events/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const owner = ownerOf(req);
    const eventId = checkId(req.params.id, EVENT_NOT_FOUND);
    const at = now();
    const { event, guests, counts } = await prisma.$transaction(
      async (tx) => {
        const event = await ownedEvent(tx, owner, eventId);
        const guests = await tx.ticketGuest.findMany({ where: { eventId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
        const counts = await countsFor(tx, [eventId]);
        return { event, guests, counts: counts.get(eventId) as Counts };
      },
      { ...TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
    res.json({ event: eventView(event, counts, at), guests: guests.map(hostGuestView), serverTime: at.toISOString() });
  } catch (error) {
    fail(res, error, 'event detail');
  }
});

// ---------------------------------------------------------------------------
// Organizer: invitations
// ---------------------------------------------------------------------------

const InviteSchema = z.object({
  rows: z
    .array(z.unknown())
    .min(1, { message: 'Add at least one guest' })
    .max(MAX_ROWS, { message: `At most ${MAX_ROWS} guests can be added at once` }),
  confirmed: z.boolean(),
  preview: z.boolean(),
});

type RowStatus = 'valid' | 'duplicate' | 'invalid' | 'full';
interface RowResult {
  row: number;
  status: RowStatus;
  reason?: string;
  duplicateOfRow?: number;
}
interface CheckedRow {
  name: string;
  email: string;
}

// Joiners and combining marks may be part of a name, but cannot stand in for one.
// The blank Braille pattern is a symbol, outside Unicode's default ignorable set.
const VISIBLE_NAME_CHARACTER = /[^\p{C}\p{Z}\p{M}\p{Default_Ignorable_Code_Point}\u2800]/u;
const INVISIBLE_IN_EMAIL = /[\p{C}\p{Default_Ignorable_Code_Point}\u2800]|[^\S ]/u;

function checkRow(raw: unknown): CheckedRow | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'This row needs a name and an email address.';
  const { name: rawName, email: rawEmail } = raw as { name?: unknown; email?: unknown };
  const name = typeof rawName === 'string' ? rawName.replace(/\s+/g, ' ').trim() : '';
  if (!VISIBLE_NAME_CHARACTER.test(name)) return 'Name is missing.';
  if (name.length > NAME_MAX) return `Name is longer than ${NAME_MAX} characters.`;
  if (CONTROL_CHARS.test(name)) return 'Name has characters we cannot use.';
  // Inspect the original value too: trim() would hide a tab, newline or byte order mark.
  const address = typeof rawEmail === 'string' ? rawEmail : '';
  const email = address.trim().toLowerCase();
  if (!email) return 'Email address is missing.';
  if (INVISIBLE_IN_EMAIL.test(address)) return 'Email address has an invisible character in it. Type it again.';
  if (email.length > EMAIL_MAX || !EMAIL_SHAPE.test(email) || email.includes('..')) {
    return 'Email address is not valid.';
  }
  const domain = email.split('@')[1];
  if (domain.split('.').some((label) => label.startsWith('-') || label.endsWith('-'))) return 'Email address is not valid.';
  return { name, email };
}

/**
 * Decides every row: invalid, a repeat (of an earlier row or of a guest already
 * listed), full (confirmed rows beyond the spots left) or valid.
 */
function planRows(rows: unknown[], existing: Set<string>, spotsLeft: number | null) {
  const results: RowResult[] = [];
  const toCreate: Array<CheckedRow & { index: number }> = [];
  const firstRow = new Map<string, number>();
  let remaining = spotsLeft;
  rows.forEach((raw, index) => {
    const row = index + 1;
    const checked = checkRow(raw);
    if (typeof checked === 'string') {
      results.push({ row, status: 'invalid', reason: checked });
      return;
    }
    if (existing.has(checked.email)) {
      results.push({ row, status: 'duplicate', reason: 'This email is already on the guest list.' });
      return;
    }
    const earlier = firstRow.get(checked.email);
    if (earlier !== undefined) {
      results.push({ row, status: 'duplicate', duplicateOfRow: earlier, reason: `Same email address as row ${earlier}.` });
      return;
    }
    firstRow.set(checked.email, row);
    if (remaining !== null) {
      if (remaining <= 0) {
        results.push({ row, status: 'full', reason: 'No spots are left for another confirmed guest.' });
        return;
      }
      remaining -= 1;
    }
    results.push({ row, status: 'valid' });
    toCreate.push({ ...checked, index });
  });
  return { results, toCreate };
}

/** Checks the event can take these guests now; unconfirmed invitations need replies to be open. */
function requireInvitable(event: TicketEvent, confirmed: boolean, at: Date): void {
  requireOpen(event, at);
  if (!confirmed && at.getTime() >= event.rsvpUntil.getTime()) {
    throw new TicketRefused(
      409,
      'rsvp_closed',
      `Replies closed on ${formatEventTime(event.rsvpUntil, event.timeZone)}, so a new invitation could not be answered. Add these guests as already confirmed instead.`
    );
  }
}

async function rosterState(db: Db, event: TicketEvent, confirmed: boolean) {
  const listed = await db.ticketGuest.findMany({ where: { eventId: event.id }, select: { email: true, status: true } });
  const existing = new Set(listed.map((g) => g.email));
  const registered = listed.filter((g) => g.status === 'CONFIRMED').length;
  return { existing, spotsLeft: confirmed ? Math.max(0, event.capacity - registered) : null };
}

/**
 * POST /api/tickets/events/:id/invite { rows: [{ name, email }], confirmed, preview }
 *   -> { rows: [{ row, status, reason?, duplicateOfRow? }], created }
 * For repeats within this batch, duplicateOfRow is the first matching row (1-based).
 * A preview changes nothing. A commit re-checks every row under the event lock,
 * creates only valid rows (confirmed rows within capacity), emails each guest
 * and answers once every delivery status is saved. Repeating a commit creates
 * nothing new: its rows come back as duplicates.
 */
router.post('/events/:id/invite', requireAuth, async (req: Request, res: Response) => {
  try {
    const owner = ownerOf(req);
    const eventId = checkId(req.params.id, EVENT_NOT_FOUND);
    const body = InviteSchema.parse(req.body ?? {});

    if (body.preview) {
      const event = await ownedEvent(prisma, owner, eventId);
      requireInvitable(event, body.confirmed, now());
      const { existing, spotsLeft } = await rosterState(prisma, event, body.confirmed);
      const { results } = planRows(body.rows, existing, spotsLeft);
      res.json({ rows: results, created: 0 });
      return;
    }

    const status: GuestStatus = body.confirmed ? 'CONFIRMED' : 'INVITED';
    let committed: {
      event: TicketEvent;
      results: RowResult[];
      created: Array<{ index: number; guestId: string; name: string; email: string; inviteId: string; invite: string; mine: symbol }>;
    };
    try {
      committed = await prisma.$transaction(async (tx) => {
        await lockEvent(tx, eventId);
        const event = await ownedEvent(tx, owner, eventId);
        const at = now();
        requireInvitable(event, body.confirmed, at);
        const { existing, spotsLeft } = await rosterState(tx, event, body.confirmed);
        const { results, toCreate } = planRows(body.rows, existing, spotsLeft);
        if (toCreate.length === 0) return { event, results, created: [] };

        const created = toCreate.map((row) => ({
          index: row.index,
          guestId: crypto.randomUUID(),
          name: row.name,
          email: row.email,
          inviteId: crypto.randomUUID(),
          invite: newToken(),
        }));
        const respondedAt = body.confirmed ? at : null;
        await tx.ticketGuest.createMany({
          data: created.map((c) => ({
            id: c.guestId,
            eventId,
            name: c.name,
            email: c.email,
            status,
            delivery: 'PENDING' as const,
            respondedAt,
            ...(body.confirmed ? issueEntry(c.guestId) : {}),
          })),
        });
        await tx.ticketInvite.createMany({
          data: created.map((c) => ({
            id: c.inviteId,
            guestId: c.guestId,
            tokenHash: hashSecret(c.invite),
            purpose: 'INVITE' as const,
            expiresAt: linkExpiry(event),
          })),
        });
        await audit(tx, eventId, 'GUESTS_ADDED', 'host', null, { count: created.length, confirmed: body.confirmed });
        return { event, results, created: created.map((c) => ({ ...c, mine: beginMessage(c.guestId) })) };
      }, TX_OPTIONS);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new TicketRefused(409, 'roster_changed', 'The guest list changed while these guests were being added. Preview the list again.');
      }
      throw error;
    }

    const failed = new Set<number>();
    await eachLimited(committed.created, SEND_CONCURRENCY, async (c) => {
      const delivery = await deliverLink(
        committed.event,
        { id: c.guestId, name: c.name, email: c.email, status },
        { inviteId: c.inviteId, invite: c.invite },
        'INVITE',
        c.mine
      );
      if (delivery === 'FAILED') failed.add(c.index);
    });
    const rows = committed.results.map((r) =>
      failed.has(r.row - 1)
        ? { ...r, reason: 'Added, but the email could not be sent. Use Resend on the guest list to try again.' }
        : r
    );
    res.json({ rows, created: committed.created.length });
  } catch (error) {
    fail(res, error, 'invite guests');
  }
});

// ---------------------------------------------------------------------------
// Organizer: one guest
// ---------------------------------------------------------------------------

const GUEST_ACTIONS = ['resend', 'reissue', 'cancel'] as const;
type GuestAction = (typeof GUEST_ACTIONS)[number];

/**
 * What the host's list showed of this guest when the question "Cancel?" or "Reissue?" was opened. Optional: a caller that sends nothing is answered as
 * before. Sent and wrong in form is refused, so that no page believes itself protected when it is not.
 */
const SeenSchema = z.object({
  seen: z.object({ status: z.enum(['INVITED', 'CONFIRMED', 'DECLINED', 'CANCELLED']), checkedIn: z.boolean() }).optional(),
});

/** Organizer resends and reissues are limited per guest, counted from the stored link records. */
async function checkHostMessageLimit(tx: Db, guestId: string): Promise<void> {
  const recent = await tx.ticketInvite.count({
    where: { guestId, purpose: { in: ['RESEND', 'REISSUE'] }, createdAt: { gt: new Date(Date.now() - 60 * 60 * 1000) } },
  });
  if (recent >= HOST_MESSAGES_PER_HOUR) {
    throw new TicketRefused(429, 'too_many_messages', 'This guest has been sent many links in the last hour. Please wait before sending another.');
  }
}

/**
 * POST /api/tickets/events/:id/guests/:guestId/:action (resend | reissue | cancel) { seen?: { status, checkedIn } }
 *   -> { ok: true, delivery: 'SENT' | 'FAILED' }, or for a guest cancelled before, to whom nothing is sent again,
 *      { ok: true, already: true, delivery: 'SENT' | 'FAILED' | 'PENDING' }
 *
 * resend: one more one-time link to the guest's original address; existing
 *   links, sessions and the entry code keep working whatever happens.
 * reissue: at once rotates the entry code and revokes every earlier link and
 *   session, then emails a new link.
 * cancel: revokes the ticket and unused links, keeps the guest's record and
 *   history, frees their spot and tells them. Repeating it changes nothing.
 *
 * seen, with reissue and cancel: when the guest is not (any more) as the host saw
 *   them, 409 roster_changed, and nothing is changed, revoked or sent.
 */
router.post('/events/:id/guests/:guestId/:action', requireAuth, async (req: Request, res: Response) => {
  try {
    const owner = ownerOf(req);
    const eventId = checkId(req.params.id, EVENT_NOT_FOUND);
    const guestId = checkId(req.params.guestId, GUEST_NOT_FOUND);
    const action = req.params.action as GuestAction;
    if (!GUEST_ACTIONS.includes(action)) {
      throw new TicketRefused(404, 'unknown_action', 'Choose resend, reissue or cancel.');
    }
    const { seen } = SeenSchema.parse(req.body ?? {});

    const outcome = await prisma.$transaction(async (tx) => {
      await lockEvent(tx, eventId);
      const event = await ownedEvent(tx, owner, eventId);
      const guest = await tx.ticketGuest.findFirst({
        where: { id: guestId, eventId },
        include: { admission: action === 'reissue' && { select: { id: true } } },
      });
      if (!guest) throw GUEST_NOT_FOUND();
      const at = now();

      if (action === 'cancel' && guest.status === 'CANCELLED') {
        // While the message of the first cancel is still under way, nobody knows yet what becomes of it.
        const delivery = lastMessage.has(guest.id) ? ('PENDING' as const) : guest.delivery === 'SENT' ? ('SENT' as const) : ('FAILED' as const);
        return { kind: 'done' as const, delivery };
      }
      // Under the event's lock: a reply or an admission is either in this row already, or waits until the action is through.
      if (seen && action !== 'resend' && (seen.status !== guest.status || seen.checkedIn !== !!guest.checkedInAt)) {
        throw new TicketRefused(409, 'roster_changed', 'This guest changed after you opened the question. Nothing was done. Look at the list again.');
      }

      if (action === 'cancel') {
        requireOpen(event, at);
        if (guest.checkedInAt) {
          throw new TicketRefused(409, 'already_checked_in', 'This guest has already been admitted, so their ticket cannot be cancelled.');
        }
        const updated = await tx.ticketGuest.update({
          where: { id: guest.id },
          data: { status: 'CANCELLED', cancelledAt: at, delivery: 'PENDING', ...REVOKED_ENTRY },
        });
        await tx.ticketInvite.updateMany({ where: { guestId: guest.id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
        await audit(tx, eventId, 'GUEST_CANCELLED', 'host', guest.id, { previous: guest.status });
        return { kind: 'cancelled' as const, event, guest: updated, mine: beginMessage(guest.id) };
      }

      if (guest.status === 'CANCELLED') throw GUEST_CANCELLED(action);
      if (action === 'reissue') {
        if (guest.checkedInAt || guest.admission) {
          throw new TicketRefused(409, 'already_checked_in', 'This guest has already been admitted, so their ticket cannot be reissued.');
        }
        if (guest.status === 'DECLINED') {
          throw new TicketRefused(409, 'guest_declined', 'This guest declined the invitation, so their ticket cannot be reissued.');
        }
      }
      requireOpen(event, at);
      await checkHostMessageLimit(tx, guest.id);

      if (action === 'reissue') {
        const revokedAt = new Date();
        await tx.ticketSession.updateMany({ where: { guestId: guest.id, revokedAt: null }, data: { revokedAt } });
        await tx.ticketInvite.updateMany({ where: { guestId: guest.id, usedAt: null, revokedAt: null }, data: { revokedAt } });
        // The earlier link is dead from here on, so the list must not go on saying that its mail was sent.
        const updated = await tx.ticketGuest.update({
          where: { id: guest.id },
          data: { delivery: 'PENDING', ...(guest.status === 'CONFIRMED' && issueEntry(guest.id)) },
        });
        const invite = await createInvite(tx, event, guest.id, 'REISSUE');
        await audit(tx, eventId, 'GUEST_REISSUED', 'host', guest.id, { codeRotated: guest.status === 'CONFIRMED' });
        return { kind: 'link' as const, purpose: 'REISSUE' as const, event, guest: updated, invite, mine: beginMessage(guest.id) };
      }

      const invite = await createInvite(tx, event, guest.id, 'RESEND');
      await audit(tx, eventId, 'LINK_RESENT', 'host', guest.id);
      return { kind: 'link' as const, purpose: 'RESEND' as const, event, guest, invite, mine: beginMessage(guest.id) };
    });

    if (outcome.kind === 'done') {
      res.json({ ok: true, delivery: outcome.delivery, already: true });
      return;
    }
    if (outcome.kind === 'cancelled') {
      const { event, guest } = outcome;
      const delivery = await deliver(event.id, guest.id, guest.email, () =>
        renderGuestCancelledEmail({ event, guestName: guest.name }),
        outcome.mine
      );
      res.json({ ok: true, delivery });
      return;
    }
    const delivery = await deliverLink(outcome.event, outcome.guest, outcome.invite, outcome.purpose, outcome.mine);
    res.json({ ok: true, delivery });
  } catch (error) {
    fail(res, error, 'guest action');
  }
});

// ---------------------------------------------------------------------------
// Organizer: cancel the event
// ---------------------------------------------------------------------------

const CancelEventSchema = z.object({
  reason: z
    .string()
    .max(2000)
    .transform((v) => v.trim())
    .refine((v) => v.length <= 500, { message: 'The reason must be at most 500 characters' }),
});

/**
 * POST /api/tickets/events/:id/cancel { reason } -> { ok: true }
 * Final. Every entry code is revoked, records and history are kept, and every
 * invited or confirmed guest is told by email. Repeating it changes nothing.
 */
router.post('/events/:id/cancel', requireAuth, async (req: Request, res: Response) => {
  try {
    const owner = ownerOf(req);
    const eventId = checkId(req.params.id, EVENT_NOT_FOUND);
    const { reason } = CancelEventSchema.parse(req.body ?? {});

    const outcome = await prisma.$transaction(async (tx) => {
      await lockEvent(tx, eventId);
      const event = await ownedEvent(tx, owner, eventId);
      if (event.status === 'CANCELLED') return null;
      const at = now();
      if (eventStatus(event, at) === 'CLOSED') throw EVENT_ENDED();
      const updated = await tx.ticketEvent.update({
        where: { id: eventId },
        data: { status: 'CANCELLED', cancelReason: reason || null, cancelledAt: at },
      });
      await tx.ticketGuest.updateMany({ where: { eventId }, data: { ...REVOKED_ENTRY } });
      const recipients = await tx.ticketGuest.findMany({
        where: { eventId, status: { in: ['INVITED', 'CONFIRMED'] } },
        select: { id: true, name: true, email: true },
        orderBy: { createdAt: 'asc' },
      });
      await audit(tx, eventId, 'EVENT_CANCELLED', 'host', null, { notified: recipients.length });
      return { event: updated, recipients: recipients.map((guest) => ({ ...guest, mine: beginMessage(guest.id) })) };
    }, TX_OPTIONS);

    if (outcome) {
      const { event, recipients } = outcome;
      await eachLimited(recipients, SEND_CONCURRENCY, async (guest) => {
        await deliver(event.id, guest.id, guest.email, () => renderEventCancelledEmail({ event, guestName: guest.name, reason }), guest.mine);
      });
    }
    res.json({ ok: true });
  } catch (error) {
    fail(res, error, 'cancel event');
  }
});

// ---------------------------------------------------------------------------
// Guest: ticket page
// ---------------------------------------------------------------------------

const OpenSchema = z.object({ invite: z.string().max(200) });
const ViewSchema = z.object({ session: z.string().max(200), waitForEntry: z.boolean().optional() });
const RsvpSchema = z.object({ session: z.string().max(200), accept: z.boolean() });
const RecoverSchema = z.object({
  email: z.string().max(EMAIL_MAX + 20),
  eventId: z.string().max(200),
});

const LINK_INVALID = () =>
  new TicketRefused(
    404,
    'link_invalid',
    'This link does not work any more. It may have been replaced by a newer email. Ask for a new link with your email address.'
  );
const LINK_USED = () =>
  new TicketRefused(
    410,
    'link_used',
    'This link has already been opened. Each link works once. Ask for a new link with your email address.'
  );
const LINK_EXPIRED = () =>
  new TicketRefused(410, 'link_expired', 'This link has expired because the event is over.');

type SessionGuest = TicketGuest & { event: TicketEvent };

/** The guest behind a session, or session_ended. */
async function sessionGuest(db: Db, session: string): Promise<SessionGuest> {
  if (!isTokenShape(session)) throw SESSION_ENDED();
  const row = await db.ticketSession.findUnique({
    where: { tokenHash: hashSecret(session) },
    include: { guest: { include: { event: true } } },
  });
  if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now()) throw SESSION_ENDED();
  return row.guest;
}

async function guestReply(guest: SessionGuest, db: Db = prisma) {
  const admissions = await admissionViews(db, [guest]);
  const at = now();
  return {
    serverTime: at.toISOString(),
    event: guestEventView(guest.event, at),
    guest: guestView(guest, guest.event, at, admissions.get(guest.id)),
  };
}

/**
 * POST /api/tickets/guest/open { invite } -> { session, serverTime, event, guest }
 * Exchanges a one-time link for a private session. Of two simultaneous opens
 * of the same link exactly one succeeds.
 */
router.post('/guest/open', async (req: Request, res: Response) => {
  try {
    const { invite } = guestBody(OpenSchema, req.body, 'The link is incomplete. Open it again from your email.');
    if (!isTokenShape(invite)) throw LINK_INVALID();
    const tokenHash = hashSecret(invite);
    const candidate = await prisma.ticketInvite.findUnique({
      where: { tokenHash }, select: { guest: { select: { eventId: true } } },
    });
    if (!candidate) throw LINK_INVALID();
    const result = await prisma.$transaction(async (tx) => {
      // Order the exchange with reissue, cancellation and RSVP. A replaced pass must
      // never acquire a new session between revocation and rotation of its QR.
      await lockEvent(tx, candidate.guest.eventId);
      const link = await tx.ticketInvite.findUnique({
        where: { tokenHash },
        include: { guest: { include: { event: true } } },
      });
      if (!link || link.revokedAt) throw LINK_INVALID();
      if (link.usedAt) throw LINK_USED();
      if (link.expiresAt.getTime() <= now().getTime()) throw LINK_EXPIRED();
      const claimed = await tx.ticketInvite.updateMany({
        where: { id: link.id, usedAt: null, revokedAt: null },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) throw LINK_USED();
      const session = newToken();
      await tx.ticketSession.create({
        data: { guestId: link.guestId, tokenHash: hashSecret(session), expiresAt: new Date(Date.now() + SESSION_TTL_MS) },
      });
      await audit(tx, link.guest.eventId, 'LINK_OPENED', 'guest', link.guestId, { purpose: link.purpose });
      // Read before the link counts as used: a failure here leaves it whole, and the guest can press again.
      return { session, ...(await guestReply(link.guest, tx)) };
    });
    res.json(result);
  } catch (error) {
    fail(res, error, 'guest open');
  }
});

/**
 * POST /api/tickets/guest/view { session, waitForEntry? } -> { serverTime, event, guest }
 */
router.post('/guest/view', async (req: Request, res: Response) => {
  try {
    const { session, waitForEntry } = guestBody(ViewSchema, req.body, 'This ticket page is no longer signed in. Open your email link again.');
    const snapshot = () => prisma.$transaction(tx => sessionGuest(tx, session), { isolationLevel: 'RepeatableRead' });
    let guest = await snapshot();
    const started = now();
    if (waitForEntry && guest.status === 'CONFIRMED' && !guest.checkedInAt && guest.entrySalt &&
        guest.event.startsAt <= started && eventStatus(guest.event, started) === 'OPEN') {
      await waitForAdmission(guest.id, res);
      if (res.destroyed) return;
      // Never return cached pass data after a revocation, transfer or timeout.
      guest = await snapshot();
    }
    res.json(await guestReply(guest));
  } catch (error) {
    fail(res, error, 'guest view');
  }
});

/**
 * POST /api/tickets/guest/rsvp { session, accept } -> { serverTime, event, guest }
 * Accepting registers the guest under the event lock, so the last spot goes to
 * exactly one guest. Replies close strictly at rsvpUntil; a confirmed guest
 * keeps their ticket after that. Repeating the same reply changes nothing.
 */
router.post('/guest/rsvp', async (req: Request, res: Response) => {
  try {
    const { session, accept } = guestBody(RsvpSchema, req.body, 'Choose whether you will attend.');
    const first = await sessionGuest(prisma, session);
    const result = await prisma.$transaction(async (tx) => {
      await lockEvent(tx, first.eventId);
      // Again under the lock: a reissue or cancellation may have landed meanwhile.
      const guest = await sessionGuest(tx, session);
      const event = guest.event;
      const at = now();
      if (eventStatus(event, at) === 'CANCELLED') throw EVENT_CANCELLED();
      if (eventStatus(event, at) === 'CLOSED') throw EVENT_ENDED();
      if (guest.status === 'CANCELLED') {
        throw new TicketRefused(409, 'guest_cancelled', 'The organizer cancelled your place at this event. Please contact them if you think this is a mistake.');
      }

      if (accept) {
        if (guest.status === 'CONFIRMED') return guest;
        if (at.getTime() >= event.rsvpUntil.getTime()) {
          throw new TicketRefused(
            409,
            'rsvp_closed',
            `Replies closed on ${formatEventTime(event.rsvpUntil, event.timeZone)}. Please contact the organizer.`
          );
        }
        const registered = await tx.ticketGuest.count({ where: { eventId: event.id, status: 'CONFIRMED' } });
        if (registered >= event.capacity) {
          throw new TicketRefused(409, 'event_full', 'Sorry, this event is full. Every spot has been taken.');
        }
        const updated = await tx.ticketGuest.update({
          where: { id: guest.id },
          data: { status: 'CONFIRMED', respondedAt: at, ...issueEntry(guest.id) },
          include: { event: true },
        });
        await audit(tx, event.id, 'RSVP_ACCEPTED', 'guest', guest.id);
        return updated;
      }

      if (guest.status === 'DECLINED') return guest;
      if (at.getTime() >= event.rsvpUntil.getTime()) {
        throw new TicketRefused(409, 'rsvp_closed', 'Replies have closed. Please contact the organizer to release your place.');
      }
      if (guest.checkedInAt) {
        throw new TicketRefused(409, 'already_checked_in', 'You have already been admitted to this event.');
      }
      const updated = await tx.ticketGuest.update({
        where: { id: guest.id },
        data: { status: 'DECLINED', respondedAt: at, ...REVOKED_ENTRY },
        include: { event: true },
      });
      await audit(tx, event.id, 'RSVP_DECLINED', 'guest', guest.id, { previous: guest.status });
      return updated;
    });
    res.json(await guestReply(result));
  } catch (error) {
    fail(res, error, 'guest rsvp');
  }
});

/**
 * Recovery requests per client address. Generous, so a venue's shared network
 * with 200 guests can each ask (and retry) within one window; each guest is
 * additionally limited by the stored link records.
 */
const recoverLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 500,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req: Request, res: Response) => {
    res.status(429).json({
      error: 'rate_limited',
      message: 'Too many link requests from this network. Please wait a few minutes and try again.',
    });
  },
});

/** Sends a recovery link to the guest's original address when one exists and is allowed. Never throws. */
async function sendRecovery(email: string, eventId: string): Promise<void> {
  if (!ID_SHAPE.test(eventId) || email.length > EMAIL_MAX || !EMAIL_SHAPE.test(email)) return;
  const found = await prisma.ticketGuest.findUnique({ where: { eventId_email: { eventId, email } }, select: { id: true } });
  if (!found) return;
  const issued = await prisma.$transaction(async (tx) => {
    await lockEvent(tx, eventId);
    const guest = await tx.ticketGuest.findUnique({ where: { id: found.id }, include: { event: true } });
    if (!guest || guest.status === 'CANCELLED' || eventStatus(guest.event) !== 'OPEN') return null;
    const recent = await tx.ticketInvite.findMany({
      where: { guestId: guest.id, purpose: 'RECOVERY', createdAt: { gt: new Date(Date.now() - RECOVERY_WINDOW_MS) } },
      select: { createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    if (recent.length >= RECOVERY_PER_WINDOW) return null;
    if (recent[0] && Date.now() - recent[0].createdAt.getTime() < RECOVERY_COOLDOWN_MS) return null;
    const invite = await createInvite(tx, guest.event, guest.id, 'RECOVERY');
    await audit(tx, eventId, 'RECOVERY_SENT', 'guest', guest.id);
    return { guest, invite, mine: beginMessage(guest.id) };
  });
  if (issued) await deliverLink(issued.guest.event, issued.guest, issued.invite, 'RECOVERY', issued.mine);
}

/**
 * POST /api/tickets/guest/recover { email, eventId } -> { ok: true }
 * The same reply, at once, whether or not the address is on the list: the
 * lookup and any email happen after the reply. A link goes only to the
 * address the guest was originally invited at.
 */
router.post('/guest/recover', recoverLimiter, (req: Request, res: Response) => {
  try {
    const body = guestBody(RecoverSchema, req.body, 'Enter the email address your invitation was sent to.');
    const email = body.email.trim().toLowerCase();
    const eventId = body.eventId.trim();
    if (!email || email.length > EMAIL_MAX || !EMAIL_SHAPE.test(email)) {
      throw new TicketRefused(400, 'validation_failed', 'Enter the email address your invitation was sent to.');
    }
    res.json({ ok: true });
    setImmediate(() => {
      sendRecovery(email, eventId).catch((error) => logger.warn({ failure: failureSummary(error) }, 'ticket recovery not sent'));
    });
  } catch (error) {
    fail(res, error, 'guest recover');
  }
});

// The private device collection is explicit. A token identifies only the
// previously remembered, still-valid sessions. An email never grants access.
const cookieOptions = {
  path: '/api/tickets/guest/wallet', httpOnly: true, sameSite: 'strict' as const,
  secure: env.QR_BASE_URL.startsWith('https:'),
};
const WalletBody = z.object({
  session: z.string().max(200).optional(),
  action: z.enum(['list', 'remember', 'forget', 'style']).default('list'),
  edition: z.string().uuid().optional(),
  leather: z.number().int().min(0).max(2).optional(),
  artwork: z.number().int().min(0).max(3).optional(),
  waitFor: z.string().uuid().optional(),
});

router.post('/guest/wallet', async (req: Request, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    if (!req.is('application/json') || (req.get('sec-fetch-site') && req.get('sec-fetch-site') !== 'same-origin')) {
      throw new TicketRefused(403, 'private_device', 'Open the wallet in NovaGift.');
    }
    const { session, action, waitFor, leather, edition, artwork } = guestBody(WalletBody, req.body, 'Open your private ticket link again.');
    let device = deviceToken(req.headers.cookie);
    if (action === 'forget') {
      const filters = [
        ...(device ? [{walletHash: binding(device)}] : []),
        ...(session && isTokenShape(session) ? [{tokenHash: hashSecret(session)}] : []),
      ];
      if (filters.length) await prisma.ticketSession.updateMany({
        where: { OR: filters, revokedAt: null }, data: { walletHash: null, revokedAt: new Date() },
      });
      res.clearCookie(WALLET_COOKIE, cookieOptions);
      res.json({ serverTime: now().toISOString(), passes: [], active: null, holder: null, terminal: null });
      return;
    }

    // A reissue must never combine an old session with the new QR. Read all
    // related rows in one snapshot, then release the connection before waiting.
    const snapshot = () => prisma.$transaction(async tx => {
      const active = session !== undefined ? await sessionGuest(tx, session) : null;
      const saved = device ? await tx.ticketSession.findMany({
        where: { walletHash: binding(device), revokedAt: null, expiresAt: { gt: new Date() } },
        select: { guest: { include: { event: true } } },
        orderBy: { createdAt: 'desc' },
      }) : [];
      const holder = active?.email ?? saved[0]?.guest.email;
      const members = new Map<string, SessionGuest>();
      if (active) members.set(active.edition, active);
      for (const { guest } of saved) {
        if (guest.email === holder && !members.has(guest.edition)) members.set(guest.edition, guest);
      }
      const guests = [...members.values()].filter(g => g.status === 'CONFIRMED' && (g.checkedInAt || eventStatus(g.event) === 'OPEN'));
      const admissions = await admissionViews(tx, guests);
      const selected = members.get(edition ?? waitFor ?? active?.edition ?? '') ??
        (!edition && !waitFor && !active && !guests.length ? saved[0]?.guest : undefined);
      // The keyed reference groups preferences only. It never authorizes a pass.
      const key = holder ? crypto.createHmac('sha256', env.POSTER_SIGNING_KEY).update('pass-preference:' + holder).digest('hex').slice(0, 32) : null;
      if (action === 'style') {
        const guest = guests.find(g => g.edition === edition);
        if (!guest || !key) throw SESSION_ENDED();
        if (leather !== undefined) await tx.ticketWalletPreference.upsert({
          where: {holder: key}, create: {holder: key, leather}, update: {leather},
        });
        if (artwork !== undefined) await tx.ticketGuest.update({
          where: {id: guest.id}, data: {passArtOverride: artwork},
        });
      }
      const style = key ? await tx.ticketWalletPreference.findUnique({ where: {holder: key} }) : null;
      return { active, holder, saved, guests, admissions, key, style, selected };
    }, { isolationLevel: 'RepeatableRead' });
    // Two tabs can save a style from the same snapshot. Retry only a rolled
    // back preference transaction, rechecking session and ticket each time.
    const read = async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await snapshot();
        } catch (error) {
          const conflict = error instanceof Error && 'code' in error && error.code === 'P2034';
          if (action !== 'style' || attempt >= 2 || (!conflict && !isUniqueViolation(error))) throw error;
        }
      }
    };
    let state = await read();
    if (action === 'style') {
      res.json({ ok: true, serverTime: now().toISOString() });
      return;
    }
    if (action === 'remember') {
      const { active } = state;
      if (!active || !session || !state.guests.some(g => g.id === active.id)) throw SESSION_ENDED();
      if (state.saved.some(row => row.guest.email !== active.email)) {
        throw new TicketRefused(409, 'another_holder', 'This browser remembers another guest. Forget those passes first, or use a private window.');
      }
      if (!state.saved.length || !device) device = newToken();
      const result = await prisma.ticketSession.updateMany({
        where: { tokenHash: hashSecret(session), guestId: active.id, revokedAt: null, expiresAt: { gt: new Date() } },
        data: { walletHash: binding(device) },
      });
      if (!result.count) throw SESSION_ENDED();
      res.cookie(WALLET_COOKIE, device, { ...cookieOptions, maxAge: SESSION_TTL_MS });
      state = await read();
    } else if (waitFor) {
      const live = state.guests.filter(g => !g.checkedInAt && g.event.startsAt <= now() && g.entrySalt);
      if (live.length) {
        live.sort((a, b) => Number(b.edition === waitFor) - Number(a.edition === waitFor));
        await waitForAdmission(live.map(g => g.id), res);
        if (res.destroyed) return;
        state = await read();
      }
    }
    const { active, holder, guests, saved, admissions, selected } = state;
    const at = now();
    // A terminal notice is not a wallet pass. It cannot authorize styling,
    // remembering or entry, and only the selected holder can receive it.
    const terminal = selected && !selected.checkedInAt && (selected.status === 'CANCELLED' ||
      (selected.status === 'CONFIRMED' && eventStatus(selected.event, at) !== 'OPEN'))
      ? { edition: selected.edition, event: guestDetails(selected.event, at), status: selected.status }
      : null;
    res.json({
      serverTime: at.toISOString(),
      terminal,
      holder: state.key,
      leather: state.style?.leather ?? 0,
      active: active?.edition ?? null,
      otherDeviceHolder: saved.some(row => row.guest.email !== holder),
      passes: guests.filter(g => g.checkedInAt || eventStatus(g.event, at) === 'OPEN').map(g => {
        const admission = admissions.get(g.id);
        const unlock = admission?.keepsake;
        return {
          event: guestEventView(g.event, at), guest: guestView(g, g.event, at, admission), edition: g.edition,
          remembered: saved.some(r => r.guest.id === g.id), artwork: g.passArtOverride ?? g.event.passArtwork ?? 0,
          keepsake: unlock ? { version: unlock.version, perk: g.event.passPerk || 'Your commemorative ticket print is ready to download.' } : null,
        };
      }),
    });
  } catch (error) {
    fail(res, error, 'guest wallet');
  }
});

export default router;
