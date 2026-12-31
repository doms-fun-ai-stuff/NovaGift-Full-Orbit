/**
 * Gift receipt job: one email after a gift is paid.
 *
 * It looks at payments that are already confirmed and queues a receipt for each one that has none. The step that
 * confirms a payment knows nothing of it, so nothing about a mail can undo, delay or repeat a payment, and a crash
 * between the two is made good by the next look.
 *
 * Who gets one: the address on the pass of an emailed gift or a saved spot. Never a gift bound to a wallet (decided by
 * boundWallet, because such a gift may carry an address too), a ticket collected by scan, a refund, or a payment that is
 * not confirmed. A payment whose project was deleted has no pass and so no address.
 *
 * Exactly once: the receipt is an EMAIL_SEND outbox row under the unique key "receipt:<payout id>", written with "on
 * conflict do nothing". Any number of looks, restarts and processes make one row, and the worker sends it like every mail.
 *
 * How far back: a day. A payment confirmed longer ago without a receipt (nothing looked for a day, or it is older than
 * this job) stays without one. The first look after an update therefore writes to everybody paid within the last day.
 *
 * Clocks: real time throughout. confirmedAt and runAfter are real time, so the test rig's business clock (lib/clock) must
 * not be used here: moved forward by more than a day, it would hide every payment.
 *
 * Load: at most MAX_OPEN_RECEIPTS receipts wait or are being sent at any moment, and the worker takes them beside its
 * batch, never in it, two at a time. The rest are queued by the next looks, the oldest payment first.
 */
import { prisma } from '../db/client.js';
import { RECEIPT_KEY_PREFIX, RECEIPT_TEMPLATE, receiptEmailOf, receiptKey, type PaidGift } from '../lib/gift-receipt.js';

/** How often the scheduler looks. With the worker's own two seconds, a guest who collects alone has the mail within ten. */
export const RECEIPT_INTERVAL_MS = 5_000;
export const MAX_OPEN_RECEIPTS = 10;
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** A receipt that could not be made or stored is left out of the looks for this long, so it never stands before the others. */
const SET_ASIDE_MS = 60_000;

export interface ReceiptRunResult {
  /** New receipts. */
  queued: number;
  /** Receipts the worker had given up, handed to it once more. */
  again: number;
  /** Payments whose receipt could not be made in this look. */
  failed: number;
}

interface Due extends PaidGift {
  id: string;
  email: string;
}

/** Payout id -> until when it is left out. Only in memory: after a restart it is tried again at once. */
const setAside = new Map<string, number>();

/** Confirmed payments of the last day that should have a receipt and have none, the oldest first. */
async function paidWithoutReceipt(since: Date, without: string[], limit: number): Promise<Due[]> {
  return prisma.$queryRaw<Due[]>`
    SELECT o."id", o."payload", o."txHash", o."confirmedAt", p."id" AS "passId", p."email",
           j."name" AS "projectName", e."metadata", e."timeZone" AS "eventTimeZone"
    FROM "Outbox" o
    JOIN "ClaimPass" p ON p."id" = o."payload"->>'claimId'
    JOIN "Project" j ON j."id" = p."projectId"
    LEFT JOIN "QrEvent" e ON e."projectId" = p."projectId"
    WHERE o."type" = 'QR_PAYOUT'
      AND o."payload"->>'sponsorType' IN ('GIFT', 'CLAIM_PASS')
      AND o."confirmedAt" > (${since.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      AND o."failedAt" IS NULL
      AND o."txHash" <> ''
      AND p."boundWallet" IS NULL
      AND p."email" <> ''
      AND o."id" <> ALL(${without})
      AND NOT EXISTS (SELECT 1 FROM "Outbox" r WHERE r."dedupeKey" = ${RECEIPT_KEY_PREFIX} || o."id")
    ORDER BY o."confirmedAt", o."id"
    LIMIT ${limit}`;
}

/** False when the payment already has a receipt (another look was quicker). */
async function queueReceipt(paid: Due): Promise<boolean> {
  const { subject, html, text } = receiptEmailOf(paid);
  const { count } = await prisma.outbox.createMany({
    data: [{
      type: 'EMAIL_SEND',
      payload: { template: RECEIPT_TEMPLATE, to: paid.email, data: { subject, html, text } },
      dedupeKey: receiptKey(paid.id),
      runAfter: new Date(),
    }],
    skipDuplicates: true,
  });
  return count === 1;
}

/**
 * Hands the worker again what it gave up after its five tries (about half a minute), so a mail server that was away
 * costs nobody the receipt. Each one rests for as long as it has already been failing, so the tries thin out, and a day
 * after it was made it is left alone.
 */
async function resumeGivenUp(since: Date, limit: number): Promise<number> {
  const now = new Date().toISOString();
  const rested = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Outbox"
    WHERE "type" = 'EMAIL_SEND' AND "dedupeKey" LIKE ${RECEIPT_KEY_PREFIX + '%'}
      AND "failedAt" IS NOT NULL AND "processedAt" IS NULL
      AND "createdAt" > (${since.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      AND (${now}::timestamptz AT TIME ZONE 'UTC') - "failedAt" > GREATEST("failedAt" - "createdAt", INTERVAL '1 minute')
    ORDER BY "failedAt", "id"
    LIMIT ${limit}`;
  if (!rested.length) return 0;
  const { count } = await prisma.outbox.updateMany({
    where: { id: { in: rested.map(({ id }) => id) }, failedAt: { not: null }, processedAt: null },
    data: { failedAt: null, attempts: 0, runAfter: new Date() },
  });
  return count;
}

/** What went wrong in words that hold nothing of the mail: Prisma's own messages quote the row they were given. */
function reasonOf(error: unknown): string {
  const { message, code, name } = (error ?? {}) as { message?: unknown; code?: unknown; name?: unknown };
  if (typeof message === 'string' && /^receipt_[a-z_]+$/.test(message)) return message;
  return typeof code === 'string' ? code : typeof name === 'string' ? name : 'unknown';
}

/** One look. Safe to call as often as you like, and from several processes at once. */
export async function runGiftReceipts(): Promise<ReceiptRunResult> {
  const result: ReceiptRunResult = { queued: 0, again: 0, failed: 0 };
  const now = Date.now();
  const since = new Date(now - WINDOW_MS);
  for (const [id, until] of setAside) if (until < now - WINDOW_MS) setAside.delete(id);
  const without = [...setAside].filter(([, until]) => until > now).map(([id]) => id);

  const open = await prisma.outbox.count({
    where: { type: 'EMAIL_SEND', dedupeKey: { startsWith: RECEIPT_KEY_PREFIX }, processedAt: null, failedAt: null },
  });
  let room = MAX_OPEN_RECEIPTS - open;
  while (room > 0) {
    // Each payment it returns gets its row or is set aside below, so it is not returned again and the loop ends.
    const batch = await paidWithoutReceipt(since, without, room);
    if (!batch.length) break;
    for (const paid of batch) {
      try {
        if (await queueReceipt(paid)) result.queued += 1;
        setAside.delete(paid.id);
        room -= 1;
      } catch (error) {
        result.failed += 1;
        if (!setAside.has(paid.id)) console.error(`[receipts] no receipt for payment ${paid.id}: ${reasonOf(error)}`);
        setAside.set(paid.id, Date.now() + SET_ASIDE_MS);
        without.push(paid.id);
      }
    }
  }
  if (room > 0) result.again = await resumeGivenUp(since, room);
  return result;
}
