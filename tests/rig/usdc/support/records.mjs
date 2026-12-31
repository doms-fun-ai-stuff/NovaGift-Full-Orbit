// What the ledger's own file and the database hold of a case, for whoever wants to check its row without the exporter:
// <case folder>/raw-records.json, written by cases/run.mjs after the last look and before the rig is wiped.
//
// A second reading on purpose. Nothing here uses scripts/optc: no decoding, no comparison, no judgement, and no figure
// that is worked out. The one exception is an amount of the ledger's accounts, written with seven decimals.
// Private like the rest of a case folder (mode 600), and never printed. Left out: signed and unsigned transaction bytes,
// signatures, keys, ticket codes, e-mail addresses, hashes of keys and tokens, and all words that people wrote. Every column
// of a table that is left out is named in LEFT_OUT; support/records.test.mjs holds that list against the schema.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT, portOffset } from '../../../../scripts/rig/lib/config.mjs';
import { withPrisma } from '../../../../scripts/rig/lib/db.mjs';
import { loadRigEnv } from '../../../../scripts/rig/lib/envfile.mjs';

const OPENING = 'raw-opening.json';
const RECORDS = 'raw-records.json';

// ---------------------------------------------------------------- what is taken

/** The columns that are read, by table. */
export const TAKEN = {
  Project: ['id', 'kind', 'status', 'assetCode', 'budget', 'issueAt', 'ownerWallet', 'createdAt', 'updatedAt'],
  QrEvent: ['id', 'projectId', 'startAt', 'endAt', 'eventType', 'poolSize', 'amountAtomic', 'generated', 'redeemed', 'spentAtomic', 'graceMinutes', 'redemptionEndsAt', 'redemptionMode', 'timeZone', 'remindersEnabled', 'reminderOpenSentAt', 'reminderLastDaySentAt', 'fundedAtomic', 'paidAtomic', 'refundedAtomic', 'depositMemo'],
  StudioConversion: ['id', 'eventId', 'ownerWallet', 'acknowledgeConversionId', 'network', 'issuer', 'state', 'destAtomic', 'estimatedSourceAtomic', 'sendMaxAtomic', 'toleranceBps', 'networkFeeAtomic', 'depositFeeAtomic', 'lookSequence', 'lookLedger', 'quotedAt', 'expiresAt', 'actualSourceAtomic', 'feeChargedAtomic', 'ledger', 'failureCode', 'resolvedAt', 'createdAt'],
  StudioQuoteReply: ['ownerWallet', 'eventId', 'issuedAt', 'expiresAt', 'errorCode'],
  EventDepositAttempt: ['id', 'eventId', 'ownerWallet', 'network', 'route', 'kind', 'conversionId', 'txHash', 'sequence', 'amountAtomic', 'feeAtomic', 'validUntil', 'state', 'resultCode', 'feeChargedAtomic', 'ledger', 'slotCursor', 'createdAt', 'resolvedAt'],
  EventDepositCursor: ['eventId', 'ownerWallet', 'cursor', 'backfillCursor', 'updatedAt'],
  EventDeposit: ['id', 'eventId', 'txHash', 'source', 'amountAtomic', 'ledger', 'createdAt'],
  QrCode: ['id', 'eventId', 'status', 'claimedAt', 'claimTxHash', 'expiresAt', 'exportedAt', 'updatedAt'],
  ClaimPass: ['id', 'projectId', 'status', 'reservedAmount', 'issuedAt', 'expiresAt', 'redeemedAt', 'claimTxHash', 'walletAddress', 'qrCodeId', 'boundWallet', 'boundNetwork'],
  Outbox: ['id', 'type', 'runAfter', 'attempts', 'lockedAt', 'processedAt', 'failedAt', 'createdAt', 'updatedAt', 'dedupeKey', 'txHash', 'submittedAt', 'confirmedAt'],
  EventThankYou: ['qrCodeId', 'payoutId', 'notificationId', 'createdAt'],
  Notification: ['id', 'type', 'walletAddress', 'read', 'readAt', 'createdAt', 'updatedAt'],
};
/** The columns that are not, and why. */
export const LEFT_OUT = {
  Project: { name: 'words', startsFrom: 'the look and the words of a draft' },
  QrEvent: { metadata: 'words', startDateLocal: 'startAt, as typed', startTimeLocal: 'startAt, as typed', endDateLocal: 'endAt, as typed', endTimeLocal: 'endAt, as typed' },
  StudioConversion: { requestHash: "hash of a window's key", requestAliases: "hashes of windows' keys", revision: "digest of the project's settings" },
  StudioQuoteReply: { requestHash: "hash of a window's key", fingerprint: 'digest of a request', answer: 'the whole answer, kept for a repeated request' },
  EventDepositAttempt: { keyHash: "hash of a window's key", unsignedXdr: 'transaction bytes' },
  EventDepositCursor: {},
  EventDeposit: {},
  QrCode: { code: 'the ticket itself', assignedContact: 'e-mail address', metadata: 'words' },
  ClaimPass: { email: 'e-mail address', tokenHash: 'hash of a link', replyKeyHash: 'hash of a key', boundLocator: 'part of a link' },
  Outbox: { payload: 'its known fields are taken (PAYLOAD), any other is only named', lockedBy: 'name of a worker process', lastError: 'only whether there is one', txXdr: 'signed bytes' },
  EventThankYou: { text: "the guest's words" },
  Notification: { title: 'words', message: 'words', envelopeId: 'of another product', amountUsd: 'of another product', asset: 'of another product', actionUrl: 'a link', metadata: 'words' },
};
/** The fields of a payout job's payload that are taken. */
export const PAYLOAD = ['eventId', 'projectId', 'sponsorType', 'claimId', 'codeId', 'recipient', 'assetCode', 'amount', 'amountAtomic', 'requestedAsset', 'deliveredAsset', 'deliveredAmountAtomic', 'deadRebuilds'];

const select = (table) => Object.fromEntries(TAKEN[table].map((column) => [column, true]));
const text = (value) => JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? String(v) : v), 2) + '\n';

/** Refuses anything that has the look of a seed, of signed bytes, of an e-mail address or of a link, before it reaches the disk. */
export function withoutSecrets(body) {
  if (/\bS[A-Z2-7]{55}\b|[A-Za-z0-9+/_=-]{80,}|[\w.+-]+@[\w-]+\.|https?:/.test(body)) throw new Error('the raw records hold something private: nothing was written');
  return body;
}

// ---------------------------------------------------------------- the ledger

const fixed7 = (stroops) => {
  const digits = String(stroops).padStart(8, '0');
  return digits.slice(0, -7) + '.' + digits.slice(-7);
};
/** Every account of the ledger with what it holds. */
export const accountsIn = (state) =>
  Object.fromEntries(
    Object.entries(state.accounts).map(([address, a]) => [
      address,
      { xlm: fixed7(a.balance), usdc: a.trustlines?.['USDC:' + state.usdc.issuer] ? fixed7(a.trustlines['USDC:' + state.usdc.issuer].balance) : null, sequence: a.sequence },
    ])
  );
/** Every transaction as the ledger's file has it, oldest first, without its bytes and signatures, and how often it was handed over. */
export const transactionsIn = (state) =>
  Object.values(state.transactions)
    .sort((a, b) => a.ledger - b.ledger)
    .map(({ envelopeXdr: _envelope, resultXdr: _result, signatures: _signatures, createdAt, ...tx }) => ({ closedAt: createdAt, ...tx, submitted: state.submissions[tx.hash] ?? 0 }));

const env = () => {
  const offset = portOffset();
  const settings = loadRigEnv('sim', offset);
  if (!offset || settings.RIG_MODE !== 'sim') throw new Error('raw records are read from a simulated copy at an offset of its own only');
  return settings;
};
/** The simulator replaces its file as a whole with each transaction, so a reading is never half of one. */
const readLedger = () => JSON.parse(readFileSync(resolve(ROOT, env().SIM_LEDGER_FILE), 'utf8'));

/** At a case's opening: what every account holds, and the number of the newest ledger that has a transaction. */
export function writeOpening(folder) {
  const state = readLedger();
  writeFileSync(join(folder, OPENING), withoutSecrets(text({ readAt: new Date().toISOString(), ledger: state.ledgers.at(-1).sequence, pathRequests: state.pathRequests, accounts: accountsIn(state) })), { mode: 0o600, flag: 'wx' });
}

// ---------------------------------------------------------------- the database

const readDatabase = (eventId, projectId) =>
  withPrisma(env().DATABASE_URL, (prisma) =>
    prisma.$transaction(
      async (db) => {
        await db.$executeRaw`SET TRANSACTION READ ONLY`;
        const tables = {};
        for (const table of Object.keys(TAKEN)) [{ rows: tables[table] }] = await db.$queryRawUnsafe(`SELECT count(*)::int AS rows FROM "${table}"`);
        if (!eventId) return { rowsOnThisCopy: tables, stored: null };
        const project = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: select('Project') });
        const jobs = (
          await db.outbox.findMany({
            where: { type: 'QR_PAYOUT', OR: [{ payload: { path: ['eventId'], equals: eventId } }, { payload: { path: ['projectId'], equals: projectId } }] },
            select: { ...select('Outbox'), payload: true, lastError: true },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          })
        ).map(({ payload, lastError, ...job }) => ({
          ...job,
          payload: Object.fromEntries(PAYLOAD.filter((field) => payload[field] !== undefined).map((field) => [field, payload[field]])),
          otherPayloadFields: Object.keys(payload).filter((field) => !PAYLOAD.includes(field)),
          hasError: lastError !== null,
        }));
        const oldest = [{ createdAt: 'asc' }, { id: 'asc' }];
        return {
          rowsOnThisCopy: tables,
          stored: {
            project,
            event: await db.qrEvent.findUniqueOrThrow({ where: { id: eventId }, select: select('QrEvent') }),
            conversions: await db.studioConversion.findMany({ where: { eventId }, select: select('StudioConversion'), orderBy: oldest }),
            quoteReplies: await db.studioQuoteReply.findMany({ where: { eventId }, select: select('StudioQuoteReply'), orderBy: { issuedAt: 'asc' } }),
            reservations: await db.eventDepositAttempt.findMany({ where: { eventId }, select: select('EventDepositAttempt'), orderBy: oldest }),
            deposits: await db.eventDeposit.findMany({ where: { eventId }, select: select('EventDeposit'), orderBy: oldest }),
            depositReading: await db.eventDepositCursor.findUnique({ where: { eventId }, select: select('EventDepositCursor') }),
            tickets: await db.qrCode.findMany({ where: { eventId }, select: select('QrCode'), orderBy: { id: 'asc' } }),
            savedSpots: await db.claimPass.findMany({ where: { projectId }, select: select('ClaimPass'), orderBy: { id: 'asc' } }),
            payouts: jobs.filter((job) => job.payload.sponsorType !== 'REFUND'),
            refunds: jobs.filter((job) => job.payload.sponsorType === 'REFUND'),
            thankYous: await db.eventThankYou.findMany({ where: { qrCode: { eventId } }, select: select('EventThankYou'), orderBy: { createdAt: 'asc' } }),
            // Every alert of the host's account, also one that belongs to no thank-you of this event.
            hostAlerts: await db.notification.findMany({ where: { walletAddress: project.ownerWallet }, select: select('Notification'), orderBy: oldest }),
          },
        };
      },
      { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 30_000 }
    )
  );

/**
 * One case, once it is over: every transaction of the ledger, before and since the opening; every account at the opening and
 * now, with the name the case gives it; and the rows of its event. `folder` is the run's folder, with the case in `id`.
 */
export async function writeRecords(folder, id) {
  const fixture = JSON.parse(readFileSync(join(folder, id, 'fixture.json'), 'utf8'));
  if (!existsSync(join(folder, OPENING))) throw new Error('nothing was read at the opening');
  const opening = JSON.parse(readFileSync(join(folder, OPENING), 'utf8'));
  const state = readLedger();
  const { rowsOnThisCopy, stored } = await readDatabase(fixture.eventId, fixture.projectId);
  const names = new Map(Object.entries({ marketMaker: state.usdc.marketMaker, ...fixture.identities }).map(([name, address]) => [address, name]));
  const now = accountsIn(state);
  const transactions = transactionsIn(state);
  const records = {
    says: 'read straight from the ledger file and the database of this copy, without the exporter',
    case: fixture.case,
    build: fixture.build,
    readAt: new Date().toISOString(),
    networkPassphrase: state.networkPassphrase,
    usdcIssuer: state.usdc.issuer,
    opening: { readAt: opening.readAt, ledger: opening.ledger, pathRequests: opening.pathRequests },
    end: { ledger: state.ledgers.at(-1).sequence, pathRequests: state.pathRequests },
    // Every account of the case, there or not, then the others on this ledger: a stranger who paid, the rig's own.
    accounts: [...new Set([...names.keys(), ...Object.keys(now)])].map((address) => ({ name: names.get(address) ?? null, address, opening: opening.accounts[address] ?? null, end: now[address] ?? null })),
    transactions: transactions.filter((tx) => tx.ledger > opening.ledger),
    transactionsOfTheSetup: transactions.filter((tx) => tx.ledger <= opening.ledger),
    submittedButOnNoLedger: Object.fromEntries(Object.entries(state.submissions).filter(([hash]) => !state.transactions[hash])),
    rowsOnThisCopy,
    stored,
    leftOut: LEFT_OUT,
  };
  writeFileSync(join(folder, id, RECORDS), withoutSecrets(text(records)), { mode: 0o600, flag: 'wx' });
}
