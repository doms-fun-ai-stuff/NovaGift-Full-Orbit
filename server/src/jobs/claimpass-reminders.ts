/**
 * Claim Pass reminder job.
 *
 * Emails every guest who saved a spot and has not collected yet (an ISSUED,
 * unexpired Claim Pass on an event with reminders enabled):
 * - "open": once the event and its grace period are over, the gift can be collected.
 * - "last_day": when 24 hours or less remain before the pass expires.
 * A pass that is already inside its last day when the event ends gets only the
 * last-day email, never both at once.
 *
 * Gifts from a STANDARD project (a DIRECT ledger, whose endAt is the send time)
 * get no "open" email: the gift email itself just said the gift is ready. They
 * get the last-day email, in gift wording, when the gift lives longer than a day.
 *
 * Idempotency: each reminder is one EMAIL_SEND outbox row whose dedupeKey is
 * unique per pass and kind, created in the same transaction as the link token
 * it carries. Running the job any number of times, even in two processes at
 * once, enqueues each reminder at most once.
 *
 * Clocks: whether a reminder is due uses business time (now() from lib/clock,
 * which the test rig can move forward). The outbox runAfter stays on real time
 * so the worker sends the email straight away instead of waiting out the offset.
 */

import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { prisma } from '../db/client.js';
import { env } from '../config/env.js';
import { now as businessNow } from '../lib/clock.js';
import { collectionWindow } from '../lib/windows.js';
import { renderClaimReminderEmail } from '../lib/studio-emails.js';
import { isBoundGift } from '../lib/bound-gift.js';

const CHUNK_SIZE = 200;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export type ReminderKind = 'open' | 'last_day';

export interface ReminderRunResult {
  open: number;
  lastDay: number;
}

/** ClaimPassToken.purpose for each reminder; also tells later runs the reminder exists. */
const TOKEN_PURPOSE: Record<ReminderKind, string> = {
  open: 'REMINDER_OPEN',
  last_day: 'REMINDER_LAST_DAY',
};

/**
 * Which reminder, if any, a pass is due at business time `at`. Nothing is due
 * before the event and its grace period end, or once the pass has expired.
 */
export function reminderDue(
  event: Parameters<typeof collectionWindow>[0] & { eventType?: string },
  pass: { expiresAt: Date },
  at: Date
): ReminderKind | null {
  const opensAt = event.endAt.getTime() + (event.graceMinutes ?? 0) * MINUTE_MS;
  const { deadline, impossible, opens } = collectionWindow(event, pass.expiresAt);
  if (impossible || (event.redemptionMode === 'AFTER_EVENT' && opens && at <= opens)) return null;
  const remainingMs = deadline.getTime() - at.getTime();
  if (at.getTime() < opensAt || remainingMs <= 0) return null;
  if (event.eventType === 'DIRECT') {
    // endAt is when the gift email went out; a gift that lived a day or less needs no reminder.
    const lifetimeMs = deadline.getTime() - event.endAt.getTime();
    return remainingMs <= DAY_MS && lifetimeMs > DAY_MS ? 'last_day' : null;
  }
  return remainingMs <= DAY_MS ? 'last_day' : 'open';
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'P2002';
}

/**
 * Passes on finished, reminder-enabled events that may be due (the grace period is checked in code).
 * Never a bound gift: a reminder carries a link token, and a bound gift has none and must never get one.
 */
function candidateFilter(at: Date) {
  return {
    status: 'ISSUED' as const,
    boundWallet: null,
    expiresAt: { gt: at },
    project: { qrEvent: { is: { remindersEnabled: true, endAt: { lte: at } } } },
  };
}

/** Passes on events (not sent gifts) that have had no reminder yet. */
function openSweepFilter(at: Date) {
  const candidates = candidateFilter(at);
  return {
    ...candidates,
    project: { qrEvent: { is: { ...candidates.project.qrEvent.is, eventType: { not: 'DIRECT' as const } } } },
    tokens: { none: { purpose: { in: Object.values(TOKEN_PURPOSE) } } },
  };
}

/** Passes inside their last day that have not had the last-day reminder. */
function lastDaySweepFilter(at: Date) {
  return {
    ...candidateFilter(at),
    OR: [
      { expiresAt: { lte: new Date(at.getTime() + DAY_MS) } },
      { project: { qrEvent: { is: { redemptionEndsAt: { lte: new Date(at.getTime() + DAY_MS) } } } } },
      { project: { qrEvent: { is: { redemptionEndsAt: null, endAt: { lte: new Date(at.getTime() - 4 * DAY_MS) } } } } },
    ],
    tokens: { none: { purpose: TOKEN_PURPOSE.last_day } },
  };
}

type CandidateFilter = ReturnType<typeof openSweepFilter> | ReturnType<typeof lastDaySweepFilter>;

async function findCandidates(where: CandidateFilter, afterId: string | undefined) {
  return prisma.claimPass.findMany({
    where: afterId ? { ...where, id: { gt: afterId } } : where,
    include: { project: { include: { qrEvent: true } } },
    orderBy: { id: 'asc' },
    take: CHUNK_SIZE,
  });
}

type Candidate = Awaited<ReturnType<typeof findCandidates>>[number];

/**
 * Creates the reminder's link token and its email job in one transaction.
 * Returns false when this reminder was already enqueued (by an earlier run or
 * a concurrent one): the unique dedupeKey rolls the whole transaction back.
 */
async function enqueueReminder(candidate: Candidate, kind: ReminderKind, clock: () => Date): Promise<boolean> {
  const eventId = candidate.project.qrEvent!.id;
  try {
    return await prisma.$transaction(async (tx) => {
      // Match redemption's lock order before the token FK takes a reference lock on the pass.
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "QrEvent" WHERE id = ${eventId} FOR UPDATE`;
      if (!rows.length) return false;
      const pass = await tx.claimPass.findFirst({
        where: { id: candidate.id, status: 'ISSUED' },
        include: { project: { include: { qrEvent: true } } },
      });
      const event = pass?.project.qrEvent;
      const at = clock();
      // Decided again on the row itself: no token for a bound gift, whatever selected it, and no mail without an address.
      if (!pass || isBoundGift(pass) || !pass.email) return false;
      if (!event?.remindersEnabled || event.id !== eventId || reminderDue(event, pass, at) !== kind) return false;
      const { deadline } = collectionWindow(event, pass.expiresAt);
      const rawToken = crypto.randomBytes(32).toString('hex');
      const email = renderClaimReminderEmail({
        kind,
        eventName: pass.project.name,
        amount: pass.reservedAmount.toString(),
        assetCode: pass.project.assetCode,
        claimUrl: `${env.QR_BASE_URL}/claim-pass/${rawToken}`,
        expiresAt: deadline,
        timeZone: event.timeZone,
        passKind: event.eventType === 'DIRECT' ? 'GIFT' : 'SPOT',
        referenceId: pass.id,
      });
      await tx.claimPassToken.create({
        data: {
          claimPassId: pass.id,
          tokenHash: hashToken(rawToken),
          purpose: TOKEN_PURPOSE[kind],
          expiresAt: pass.expiresAt,
        },
      });
      await tx.outbox.create({
        data: {
          type: 'EMAIL_SEND',
          payload: {
            template: 'claimpass_reminder',
            to: pass.email,
            data: { subject: email.subject, html: email.html, text: email.text },
          },
          dedupeKey: `claimpass_reminder:${kind}:${pass.id}`,
          runAfter: new Date(),
        },
      });
      // Records when the event's first reminder of this kind went out (business time).
      if (kind === 'open') {
        await tx.qrEvent.updateMany({
          where: { id: event.id, reminderOpenSentAt: null },
          data: { reminderOpenSentAt: at },
        });
      } else {
        await tx.qrEvent.updateMany({
          where: { id: event.id, reminderLastDaySentAt: null },
          data: { reminderLastDaySentAt: at },
        });
      }
      return true;
    });
  } catch (error) {
    if (isUniqueViolation(error)) return false;
    throw error;
  }
}

/** Walks the matching passes in id order and enqueues whatever each one is due. */
async function sweep(where: CandidateFilter, cutoff: Date, clock: () => Date, counts: Record<ReminderKind, number>): Promise<void> {
  let afterId: string | undefined;
  for (;;) {
    const passes = await findCandidates(where, afterId);
    for (const pass of passes) {
      const event = pass.project.qrEvent;
      const kind = event ? reminderDue(event, pass, cutoff) : null;
      if (kind && (await enqueueReminder(pass, kind, clock))) counts[kind] += 1;
    }
    if (passes.length < CHUNK_SIZE) return;
    afterId = passes[passes.length - 1].id;
  }
}

/** One pass over every due reminder. Safe to call as often as you like. */
export async function runClaimPassReminders(at?: Date): Promise<ReminderRunResult> {
  const counts: Record<ReminderKind, number> = { open: 0, last_day: 0 };
  // An explicit time is a fixed simulation snapshot. The live job checks time again after lock waits.
  const clock = at ? () => at : businessNow;
  const cutoff = clock();
  await sweep(openSweepFilter(cutoff), cutoff, clock, counts);
  await sweep(lastDaySweepFilter(cutoff), cutoff, clock, counts);
  return { open: counts.open, lastDay: counts.last_day };
}

function isDirectRun(): boolean {
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
}

// One-off run: node --import tsx server/src/jobs/claimpass-reminders.ts
if (isDirectRun()) {
  runClaimPassReminders()
    .then(({ open, lastDay }) => {
      console.log(`[claimpass-reminders] enqueued ${open} open and ${lastDay} last-day reminders`);
      return prisma.$disconnect();
    })
    .catch(async (error: unknown) => {
      console.error('[claimpass-reminders] failed:', error instanceof Error ? error.message : String(error));
      await prisma.$disconnect();
      process.exitCode = 1;
    });
}
