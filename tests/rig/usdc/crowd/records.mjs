// What a crowd run reads for its records, from three places that know nothing of the browsers: the simulated ledger's
// own file, the database, and the app server's request log. Local simulation of this copy only, and nothing here is
// ever printed. Left out on purpose: signed transactions, keys, ticket codes, links and settings.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT, portOffset, rigFiles } from '../../../../scripts/rig/lib/config.mjs';
import { withPrisma } from '../../../../scripts/rig/lib/db.mjs';
import { loadRigEnv } from '../../../../scripts/rig/lib/envfile.mjs';
import { fixed7, toCsv } from './figures.mjs';

const rigEnv = () => {
  const env = loadRigEnv('sim', portOffset());
  if (env.RIG_MODE !== 'sim' || !portOffset()) throw new Error('the crowd runs read a simulated copy at an offset of its own only');
  return env;
};
export const saveText = (folder, name, body) => writeFileSync(join(folder, name), body, { mode: 0o600 });
export const saveJson = (folder, name, value) => saveText(folder, name, JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? String(v) : v), 2) + '\n');
export const saveTable = (folder, name, columns, rows) => saveText(folder, name, toCsv(columns, rows));

// ---------------------------------------------------------------- the ledger

/** The simulator's file as it stands: it is replaced as a whole with each transaction, so a reading is never half of one. */
const ledgerFile = () => JSON.parse(readFileSync(resolve(ROOT, rigEnv().SIM_LEDGER_FILE), 'utf8'));

/** An operation with amounts named by their asset. A new account's first balance is what it was paid. */
function operation(op) {
  const native = op.type === 'create_account' || op.asset_type === 'native';
  const amount = op.amount ?? op.starting_balance ?? null;
  return {
    type: op.type, result: op.code, from: op.from ?? op.funder ?? op.source, to: op.to ?? op.account ?? null,
    xlm: native ? amount : null, usdc: !native && op.asset_code === 'USDC' ? amount : null,
    ...(op.source_amount === undefined ? {} : { [op.source_asset_type === 'native' ? 'xlmSpent' : 'usdcSpent']: op.source_amount }),
    ...(op.source_max === undefined ? {} : { [op.source_asset_type === 'native' ? 'xlmAtMost' : 'usdcAtMost']: op.source_max }),
  };
}
/** Every transaction the simulated ledger holds, oldest first, without its signed form. */
export const transactionsIn = (state) =>
  Object.values(state.transactions)
    .sort((a, b) => a.ledger - b.ledger)
    .map((tx) => ({
      ledger: tx.ledger, closedAt: tx.createdAt, hash: tx.hash, successful: tx.successful, source: tx.sourceAccount, sequence: tx.sourceAccountSequence,
      feeStroops: tx.feeCharged, memoType: tx.memo_type, memo: tx.memo ?? null, operations: tx.operations.map(operation),
    }));

/** The ledger now: the number of its newest transaction, every transaction, how often each was handed over, and what an account holds. */
export function readLedger() {
  const state = ledgerFile();
  const usdc = 'USDC:' + state.usdc.issuer;
  return {
    newest: state.ledgers.at(-1).sequence,
    transactions: transactionsIn(state),
    submissions: state.submissions,
    market: state.usdc.marketMaker,
    /** { xlm, usdc } with seven decimals, or null where there is no account. */
    holds: (address) => {
      const account = state.accounts[address];
      return account ? { xlm: fixed7(account.balance), usdc: account.trustlines?.[usdc] ? fixed7(account.trustlines[usdc].balance) : '' } : null;
    },
  };
}

// ---------------------------------------------------------------- the database

const iso = (date) => date?.toISOString() ?? null;

/** The event's tickets and payouts as the database holds them, in one read-only look. No ticket code and no signed bytes. */
export const readDatabase = (eventId, projectId) =>
  withPrisma(rigEnv().DATABASE_URL, (prisma) =>
    prisma.$transaction(
      async (db) => {
        await db.$executeRaw`SET TRANSACTION READ ONLY`;
        const tickets = await db.qrCode.findMany({ where: { eventId }, select: { id: true, status: true, claimedAt: true }, orderBy: { id: 'asc' } });
        const jobs = await db.outbox.findMany({
          where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: projectId } },
          select: { payload: true, attempts: true, lastError: true, createdAt: true, submittedAt: true, confirmedAt: true, failedAt: true, txHash: true },
          orderBy: { createdAt: 'asc' },
        });
        const event = await db.qrEvent.findUniqueOrThrow({ where: { id: eventId }, select: { fundedAtomic: true, paidAtomic: true, refundedAtomic: true, spentAtomic: true, redeemed: true, poolSize: true } });
        return {
          tickets: tickets.map((t) => ({ id: t.id, status: t.status, claimedAt: iso(t.claimedAt) })),
          payouts: jobs.map((job) => ({
            ticketId: job.payload.claimId, to: job.payload.recipient, xlm: fixed7(job.payload.amountAtomic), attempts: job.attempts, rebuilds: job.payload.deadRebuilds ?? 0, lastError: job.lastError,
            createdAt: iso(job.createdAt), submittedAt: iso(job.submittedAt), confirmedAt: iso(job.confirmedAt), failedAt: iso(job.failedAt), txHash: job.txHash,
          })),
          event: { funded: fixed7(event.fundedAtomic), paid: fixed7(event.paidAtomic), refunded: fixed7(event.refundedAtomic), spent: fixed7(event.spentAtomic), claimed: event.redeemed, gifts: event.poolSize },
        };
      },
      { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 30_000 },
    ),
  );

// ---------------------------------------------------------------- the app server's log

export const APP_REQUEST_COLUMNS = ['arrived_at', 'from', 'method', 'status', 'milliseconds', 'limit'];

/** Who sent a request, by the browser it names: the guests' phones, another browser (the organizer's), or this runner. */
const senderOf = (agent = '') => (agent.includes('Pixel 5') ? 'guest' : /Mozilla\//.test(agent) ? 'browser' : agent === 'node' ? 'runner' : 'other');

/** The requests in the text of the server's log that arrived at or after since (milliseconds). Addresses, headers and paths are left behind. */
export function requestsInLog(text, since) {
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"responseTime"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // a line cut short by the end of the file
    }
    if (!entry.req || !entry.res) continue;
    const arrived = entry.time - entry.responseTime;
    if (arrived < since) continue;
    rows.push({ arrived_at: new Date(arrived).toISOString(), from: senderOf(entry.req.headers?.['user-agent']), method: entry.req.method, status: entry.res.statusCode, milliseconds: entry.responseTime, limit: entry.res.headers?.['ratelimit-policy'] ?? '' });
  }
  return rows.sort((a, b) => (a.arrived_at < b.arrived_at ? -1 : 1));
}
export function appRequestsSince(since) {
  const file = join(rigFiles('sim', portOffset()).logs, 'api.log');
  return existsSync(file) ? requestsInLog(readFileSync(file, 'utf8'), since) : [];
}
/** The addresses the server's log names for the guests' requests, each with its count: how the crowd looks to the limits. */
export function guestAddressesSince(since) {
  const file = join(rigFiles('sim', portOffset()).logs, 'api.log');
  const seen = {};
  for (const line of existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []) {
    if (!line.includes('"responseTime"') || !line.includes('Pixel 5')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.time - entry.responseTime >= since) seen[entry.req.remoteAddress] = (seen[entry.req.remoteAddress] ?? 0) + 1;
    } catch {
      // a line cut short by the end of the file
    }
  }
  return seen;
}
