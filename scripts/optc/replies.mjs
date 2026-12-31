// The private thank-yous of an event's guests to its host, as the records say them: which ticket, which payment,
// which alert, and when. The words are never read here, and nor is the key a guest writes with.
import { check } from './common.mjs';
import { guest } from './ledger.mjs';

// The one place that names the table and its columns. A build without the table (from before migration
// 20261224150000_event_thank_you) has nothing to count: it is not observed, which is not the same as none.
export const THANKS_TABLE = 'EventThankYou';
export const NOT_OBSERVED = 'not observed: this build has no table ' + THANKS_TABLE;
const ROWS = `SELECT t."qrCodeId" AS ticket, t."payoutId" AS payout, t."notificationId" AS alert, t."createdAt" AS "at",
    n."type"::text AS type, n."walletAddress" AS wallet, n."read" AS "read", n."readAt" AS "readAt"
  FROM "${THANKS_TABLE}" t LEFT JOIN "Notification" n ON n."id" = t."notificationId"
  WHERE t."qrCodeId" IN (SELECT "id" FROM "QrCode" WHERE "eventId" = $1)
     OR t."payoutId" IN (SELECT "id" FROM "Outbox" WHERE "type" = 'QR_PAYOUT' AND "payload"->>'eventId' = $1)
  ORDER BY t."createdAt", t."qrCodeId"`;
// What the host's bell can show (server/src/routes/notifications.ts, visibleTo): an alert whose reply is still there.
const VISIBLE = `SELECT count(*)::int AS n FROM "Notification" n
  WHERE n."walletAddress" = $1 AND n."type"::text = 'THANK_YOU' AND (
    EXISTS (SELECT 1 FROM "${THANKS_TABLE}" t WHERE t."notificationId" = n."id") OR
    EXISTS (SELECT 1 FROM "GiftThankYou" g WHERE g."notificationId" = n."id"))`;
const VERSIONS = `SELECT "qrCodeId" AS id, xmin::text AS version FROM "${THANKS_TABLE}" ORDER BY "qrCodeId"`;

async function present(db) {
  const [row] = await db.$queryRawUnsafe(
    `SELECT to_regclass('"${THANKS_TABLE}"') IS NOT NULL AS present`
  );
  check(typeof row?.present === 'boolean', 'cannot tell whether this build stores thank-yous');
  return row.present;
}

/** The thank-yous of this event's tickets with their alerts, and how many the host can see in all. Null without the table. */
export async function readThanks(db, f) {
  if (!(await present(db))) return null;
  const rows = await db.$queryRawUnsafe(ROWS, f.eventId);
  const [{ n }] = await db.$queryRawUnsafe(VISIBLE, f.identities.host);
  return { rows, visible: n };
}

/** Every row of the table with its version, for the proof that a case without an event changed none. */
export const thanksVersions = async (db) =>
  (await present(db)) ? db.$queryRawUnsafe(VERSIONS) : null;

const whole = (n) => Number.isSafeInteger(n) && n >= 0;
const time = (value) => {
  check(value instanceof Date && Number.isFinite(+value), 'thank-you without its time');
  return value;
};

/**
 * What the rows prove, oldest first; null when the build has no table. A row counts only with everything it names:
 * a ticket of this event, the confirmed payout that paid that very ticket, that payment as a guest's credit on the
 * ledger, and an alert of its own for this event's host. Whatever is missing or says something else is refused.
 */
export function checkThanks(f, { event, jobs, thanks }, entries) {
  const before = f.opening.hostThanks;
  if (!thanks) {
    check(thanks === null && before === undefined, 'the reading of the thank-yous is missing');
    return null;
  }
  check(whole(before) && whole(thanks.visible), "the host's thank-yous were not counted at the opening");
  const numbers = new Map(Object.entries(f.tickets ?? {}).map(([n, id]) => [id, Number(n)]));
  const seen = new Set();
  const once = (kind, id) => {
    check(typeof id === 'string' && id && !seen.has(kind + id), 'thank-you ' + kind + ' missing or repeated');
    seen.add(kind + id);
  };
  const replies = thanks.rows.map((row) => {
    for (const kind of ['ticket', 'payout', 'alert']) once(kind, row[kind]);
    const ticket = numbers.get(row.ticket);
    const code = event.codes.find((c) => c.id === row.ticket);
    check(ticket && code, 'thank-you for an unknown ticket');
    const job = jobs.find((j) => j.id === row.payout);
    const p = job?.payload;
    const paidTicket =
      p?.sponsorType === 'QR_EVENT' ? p.claimId : p?.sponsorType === 'CLAIM_PASS' ? p.codeId : null;
    check(
      job && job.confirmedAt && !job.failedAt && job.txHash && paidTicket === row.ticket && code.claimTxHash === job.txHash,
      'thank-you names no confirmed payout of its ticket'
    );
    const credit = entries.find(
      (e) => e.kind === 'credits' && e.hash === job.txHash && e.item.result === 'success'
    );
    check(
      credit?.item.ticket === ticket && credit.item.to === guest(ticket),
      "thank-you without its guest's credit on the ledger"
    );
    check(
      row.type === 'THANK_YOU' && row.wallet === f.identities.host,
      'thank-you alert is missing or not for the host'
    );
    const at = time(row.at);
    // A thank-you comes after the payment it is for: after its ledger, and after the server knew of it.
    check(
      at > job.confirmedAt && +at >= Date.parse(credit.closedAt),
      'thank-you is older than the confirmed payment it is for'
    );
    const readAt = row.readAt === null ? null : time(row.readAt);
    check(
      typeof row.read === 'boolean' && row.read === (readAt !== null) && (!readAt || readAt > at),
      'thank-you alert contradicts when it was read'
    );
    return { ticket, hash: job.txHash, alert: row.alert, at, readAt };
  });
  check(
    thanks.visible >= replies.length && thanks.visible - replies.length <= before,
    'the host has a thank-you that this event does not explain'
  );
  return replies;
}

/** The three figures of a row. Null is "not observed". */
export function thanksCounts(replies) {
  if (!replies) return { replies: null, notifications: null, unread: null };
  return {
    replies: replies.length,
    notifications: replies.length, // one alert each, checked above: missing, shared or foreign alerts are refused
    unread: replies.filter((r) => !r.readAt).length,
  };
}

/** Where the figures come from, and what they rest on: aliases, transactions and times. */
export function thanksProvenance(replies) {
  if (!replies) return { replies: NOT_OBSERVED, notifications: NOT_OBSERVED, unread: NOT_OBSERVED };
  return {
    replies: THANKS_TABLE + " rows of this event's tickets, each with its confirmed payout and credit",
    notifications: "the THANK_YOU alerts those rows name, each for the host's wallet",
    unread: 'those alerts not opened yet',
    thanks: replies.map((r) => ({
      from: guest(r.ticket),
      ticket: r.ticket,
      paidBy: 'tx-' + r.hash,
      at: r.at.toISOString(),
      readAt: r.readAt?.toISOString() ?? null,
    })),
  };
}
