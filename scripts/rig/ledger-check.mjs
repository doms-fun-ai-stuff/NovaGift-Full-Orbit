#!/usr/bin/env node
// npm run ledger:check [-- --mode sim|testnet] [--json] [--settings auto|env|rig] [--db-host NAME]
// Checks that the money balances: every event's ledger in the rig database
// against the distribution account's history on that mode's Horizon. Prints one
// balance sheet per event, the account reconciliation, then PASS, WARN or FAIL
// lines like the doctor; exits 1 on any FAIL. --json also writes
// test-results/ledger-check.json (amounts as strings; no emails, tokens or links).
//
// Settings: from the process environment when it holds all of DATABASE_URL,
// HORIZON_URL, NETWORK_PASSPHRASE and DISTRIBUTION_SECRET (or the public
// DISTRIBUTION_ACCOUNT), as inside a Docker container; otherwise from the rig's
// env file for the mode. --settings env or rig forces one source. The mode comes
// from --mode, else LEDGER_CHECK_MODE, else the Horizon URL (loopback is sim).
//
// Safety: Testnet only, never production, and the database on loopback. The one
// exception is a container host named with --db-host (a single name such as the
// Compose service "db", no dots), for running inside the Docker stack.
//
// Horizon use is frugal (public Testnet limits each address): the account read
// before the database and again after the account's history, which comes in
// pages of 200 transactions, each read once per reading. Operations are decoded from each transaction's envelope, so there is no
// request per transaction. HTTP 429 is reported as unavailable, never retried.
// --rate N spaces the requests to at most N a second; the count is printed.
//
// Payments credited to no project: every incoming XLM payment that is neither a
// recorded deposit nor the operator's float has its own WARN line with sender,
// amount and hash (a project's deposit not counted yet, a payment under a
// project's memo that the deposit rule refuses, or a stray payment), is listed
// in the JSON report as account.unmatched, and is counted in the last line:
// "credited to no project: N". Float is what the account that created the
// distribution account sent (Friendbot, in every rig mode), and what the
// accounts named in LEDGER_CHECK_OPERATORS sent (account ids separated by
// commas, from the shell or with the other settings; none by default).
//
// Settling money: the distribution account (balance and sequence) is read
// before the database and again after its history, and the database in one
// repeatable-read transaction. If the account moved in between (a payout or a
// deposit landing while the check read), it reads everything again, up to 3
// more times. Still moving after that, it gives no money result: it says it
// could not get a stable reading and exits 3, neither a pass nor a failure.
//
// Read-only: Prisma's engine does not read libpq's PGOPTIONS variable, so the
// check passes PGOPTIONS on as the database URL's options parameter. When it
// asks for default_transaction_read_only=on, the check confirms the session is
// read-only before reading anything, and stops if it is not.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { tsImport } from 'tsx/esm/api';
import { ROOT, parseMode } from './lib/config.mjs';
import { withPrisma } from './lib/db.mjs';
import { loadRigEnv } from './lib/envfile.mjs';
import { nativeBalance, toStroops } from './lib/horizon.mjs';
import { formatCheck } from './lib/output.mjs';
import { isLoopbackHost, networkProblems, productionProblems } from './lib/safety.mjs';
import { readOffset } from './clock.mjs';
import { decodeTransaction, reconcileLedger, xlmText } from './ledger-reconcile.mjs';

const HISTORY_PAGE_SIZE = 200;
const MAX_HISTORY_PAGES = 25;
const HORIZON_TIMEOUT_MS = 15_000;

export class HorizonUnavailable extends Error {}

/** One Horizon GET: the JSON body, or null for 404. Rate limiting and errors mean "unavailable". */
async function horizonJson(url, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS), headers: { accept: 'application/json' } });
  } catch (error) {
    throw new HorizonUnavailable('Horizon unreachable: ' + (error.cause?.code ?? error.message));
  }
  if (res.status === 429) {
    throw new HorizonUnavailable('Horizon is rate limiting this address (HTTP 429); wait a few minutes, then run it again');
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new HorizonUnavailable('Horizon answered HTTP ' + res.status);
  return res.json();
}

/** The account's whole history, oldest first, failed transactions included (they charge fees). */
async function fetchHistory(horizonUrl, account, fetchImpl) {
  const records = [];
  let cursor = null;
  for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
    const query = 'include_failed=true&order=asc&limit=' + HISTORY_PAGE_SIZE + (cursor ? '&cursor=' + cursor : '');
    const body = await horizonJson(horizonUrl + '/accounts/' + account + '/transactions?' + query, fetchImpl);
    const batch = body?._embedded?.records ?? [];
    records.push(...batch);
    if (batch.length < HISTORY_PAGE_SIZE) return records;
    cursor = batch[batch.length - 1].paging_token;
  }
  throw new HorizonUnavailable('the account has more than ' + MAX_HISTORY_PAGES * HISTORY_PAGE_SIZE + ' transactions, more than this check reads');
}

/** The distribution account's balance and decoded history. A missing account has neither. */
export async function readChain(horizonUrl, distribution, networkPassphrase, fetchImpl = fetch) {
  const account = await horizonJson(horizonUrl + '/accounts/' + distribution, fetchImpl);
  if (!account) return { balance: null, transactions: [] };
  const records = await fetchHistory(horizonUrl, distribution, fetchImpl);
  return { balance: nativeBalance(account), transactions: records.map((record) => decodeTransaction(record, networkPassphrase)) };
}

/** Prisma Decimal (XLM) to stroops; toFixed avoids exponent notation for tiny amounts. */
const decimalStroops = (value) => (value ? toStroops(value.toFixed(7)) : 0n);

function payoutJob(job, eventByProject) {
  const payload = job.payload ?? {};
  return {
    id: job.id,
    eventId: payload.eventId ?? eventByProject.get(payload.projectId) ?? null,
    sponsorType: payload.sponsorType,
    recipient: payload.recipient,
    amountAtomic: payload.amountAtomic ? BigInt(payload.amountAtomic) : toStroops(payload.amount),
    txHash: job.txHash,
    confirmed: job.confirmedAt !== null,
    failed: job.failedAt !== null && job.failedAt !== undefined,
    // What the job pays for, as the server keys it: the used ticket's id (a scan) or the redeemed pass's id.
    claimKey: payload.claimId ?? (job.dedupeKey?.startsWith('qr_payout:') ? job.dedupeKey.slice('qr_payout:'.length) : null),
    // Recorded by the worker on confirmation (a USDC gift or its XLM fallback); absent on older payouts.
    deliveredAsset: payload.deliveredAsset ?? null,
    deliveredAmountAtomic: payload.deliveredAmountAtomic ? BigInt(payload.deliveredAmountAtomic) : null,
  };
}

/**
 * Every consumed claim, keyed as the server keys its payout job: a used ticket
 * by its own id (a scan), unless a redeemed pass held it, and a redeemed pass
 * (a saved spot or an emailed gift) by the pass id.
 */
export function consumedClaims(codes, passes, eventByProject) {
  const claims = [];
  for (const code of codes) {
    if (code.claimPass?.status === 'REDEEMED') continue; // paid through its pass
    claims.push({ key: code.id, eventId: code.eventId, kind: 'used ticket' });
  }
  for (const pass of passes) {
    claims.push({ key: pass.id, eventId: eventByProject.get(pass.projectId) ?? null, kind: pass.recipient ? 'claimed emailed gift' : 'redeemed pass' });
  }
  return claims;
}

/** Every event ledger (QR events and STANDARD projects' DIRECT rows), every payout or refund job and every consumed claim. */
export async function readDatabase(prisma, at) {
  const [events, jobs, held, codes, passes] = await Promise.all([
    prisma.qrEvent.findMany({
      include: { project: { select: { name: true, ownerWallet: true } }, deposits: { select: { txHash: true, source: true, amountAtomic: true } } },
      orderBy: { startAt: 'asc' },
    }),
    prisma.outbox.findMany({ where: { type: 'QR_PAYOUT' }, select: { id: true, payload: true, txHash: true, confirmedAt: true, failedAt: true, dedupeKey: true } }),
    // What live Save My Spot passes and sent gifts hold, as the server counts it (ISSUED and unexpired).
    prisma.claimPass.groupBy({ by: ['projectId'], where: { status: 'ISSUED', expiresAt: { gt: at } }, _sum: { reservedAmount: true } }),
    prisma.qrCode.findMany({ where: { status: 'USED' }, select: { id: true, eventId: true, claimPass: { select: { status: true } } } }),
    prisma.claimPass.findMany({ where: { status: 'REDEEMED' }, select: { id: true, projectId: true, recipient: { select: { id: true } } } }),
  ]);
  const heldByProject = new Map(held.map((h) => [h.projectId, decimalStroops(h._sum.reservedAmount)]));
  const eventByProject = new Map(events.map((e) => [e.projectId, e.id]));
  return {
    events: events.map((e) => ({
      id: e.id,
      name: e.project.name,
      ownerWallet: e.project.ownerWallet,
      kind: e.eventType === 'DIRECT' ? 'standard gifts' : 'QR event, ' + e.eventType,
      depositMemo: e.depositMemo,
      poolSize: e.poolSize,
      amountAtomic: BigInt(e.amountAtomic),
      fundedAtomic: BigInt(e.fundedAtomic),
      paidAtomic: BigInt(e.paidAtomic),
      refundedAtomic: BigInt(e.refundedAtomic),
      spentAtomic: BigInt(e.spentAtomic),
      passHeldAtomic: heldByProject.get(e.projectId) ?? 0n,
      deposits: e.deposits.map((d) => ({ txHash: d.txHash, source: d.source, amountAtomic: BigInt(d.amountAtomic) })),
    })),
    jobs: jobs.map((job) => payoutJob(job, eventByProject)),
    claims: consumedClaims(codes, passes, eventByProject),
  };
}

/** Business time as the rig's server sees it (the sim rig's test clock may be moved forward). */
export function businessNow(env, realNow = Date.now()) {
  const testClock = env.NOVAGIFT_TEST_CLOCK === '1' && env.NODE_ENV !== 'production' && env.NOVAGIFT_CLOCK_FILE;
  return new Date(realNow + (testClock ? readOffset(resolve(ROOT, env.NOVAGIFT_CLOCK_FILE)) : 0));
}

/**
 * The server's own summarizeFunding. Importing funding.ts also runs the
 * server's Stellar network guard (Testnet passphrase only; plain http only on
 * loopback), which this check wants anyway; it opens nothing and sends nothing.
 */
async function serverSummary() {
  const { summarizeFunding } = await tsImport('../../server/src/lib/funding.ts', import.meta.url);
  return summarizeFunding;
}

/** PGOPTIONS asks for read-only sessions. */
export const wantsReadOnly = (pgoptions) => /default_transaction_read_only\s*=\s*(on|true|1)\b/i.test(pgoptions ?? '');

/**
 * The database URL with PGOPTIONS as its options parameter: Prisma ignores the
 * PGOPTIONS variable itself, so without this a read-only request would not apply.
 */
export function withSessionOptions(databaseUrl, pgoptions) {
  if (!pgoptions) return databaseUrl;
  const url = new URL(databaseUrl);
  if (url.searchParams.has('options')) throw new Error('the database URL already has an options parameter; refusing to add PGOPTIONS to it');
  url.searchParams.set('options', pgoptions);
  return url.toString();
}

export class NotReadOnly extends Error {}

/** A fetch that starts at most one request every intervalMs, and counts them. */
export function pacedFetch(fetchImpl = fetch, intervalMs = 0, sleep = (ms) => new Promise((done) => setTimeout(done, ms))) {
  let next = 0;
  const paced = async (url, init) => {
    const wait = next - Date.now();
    if (wait > 0) await sleep(wait);
    next = Date.now() + intervalMs;
    paced.count += 1;
    return fetchImpl(url, init);
  };
  paced.count = 0;
  return paced;
}

/** The money moved while the check read it, on every attempt: no money result. */
export class UnstableReading extends Error {}

/** The first reading and up to 3 more. */
export const READING_ATTEMPTS = 4;

/** The distribution account's native balance and sequence, or null when it does not exist. */
async function readAccount(horizonUrl, distribution, fetchImpl) {
  const account = await horizonJson(horizonUrl + '/accounts/' + distribution, fetchImpl);
  return account ? { balance: nativeBalance(account), sequence: String(account.sequence) } : null;
}

const sameAccount = (a, b) => (a === null ? b === null : b !== null && a.balance === b.balance && a.sequence === b.sequence);
const accountText = (a) => (a === null ? 'no account' : xlmText(a.balance) + ', sequence ' + a.sequence);

/**
 * Reads both sides and reconciles them. Throws HorizonUnavailable when the
 * ledger cannot be read, and UnstableReading when the distribution account
 * moved during every reading. The order closes the window in which a payout
 * signed after the database read and landed before the history read would look
 * like an unexplained outflow: the account (balance and sequence) is read
 * before the database and again after its history, and any movement in between
 * means reading everything again. The database is read in one repeatable-read
 * transaction, so its rows are one moment's.
 */
export async function runLedgerCheck({ databaseUrl, horizonUrl, distribution, networkPassphrase, at, fetchImpl = fetch, pgoptions = null, attempts = READING_ATTEMPTS, retryPauseMs = 2000, operators = [] }) {
  const summarizeFunding = await serverSummary();
  return withPrisma(withSessionOptions(databaseUrl, pgoptions), async (prisma) => {
    if (wantsReadOnly(pgoptions)) {
      const [row] = await prisma.$queryRawUnsafe('SHOW default_transaction_read_only');
      if (row?.default_transaction_read_only !== 'on') throw new NotReadOnly('PGOPTIONS asks for a read-only session, but the session is not read-only; nothing was read');
    }
    let moved = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (attempt > 1 && retryPauseMs > 0) await new Promise((done) => setTimeout(done, retryPauseMs));
      const before = await readAccount(horizonUrl, distribution, fetchImpl);
      const db = await prisma.$transaction((tx) => readDatabase(tx, at), { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 30_000 });
      const records = before ? await fetchHistory(horizonUrl, distribution, fetchImpl) : [];
      const after = await readAccount(horizonUrl, distribution, fetchImpl);
      if (!sameAccount(before, after)) {
        moved = { before, after };
        continue;
      }
      const transactions = records.map((record) => decodeTransaction(record, networkPassphrase));
      const report = reconcileLedger({ distribution, ...db, balance: after?.balance ?? null, transactions, operators }, { summarizeFunding, networkPassphrase });
      return { ...report, readings: attempt };
    }
    throw new UnstableReading('could not get a stable reading: the distribution account moved during each of ' + attempts + ' readings (last: ' + accountText(moved.before) + ' before, ' + accountText(moved.after) + ' after), so there is no money result; run it again once payouts, deposits and refunds have settled');
  });
}

// ---------------------------------------------------------------------------
// Settings and safety
// ---------------------------------------------------------------------------

const REQUIRED_SETTINGS = ['DATABASE_URL', 'HORIZON_URL', 'NETWORK_PASSPHRASE'];
const TESTNET_HORIZON_HOST = 'horizon-testnet.stellar.org';
// One DNS label, as Docker names containers and Compose names services: no dots, so never a public host name.
const CONTAINER_HOST = /^[a-z0-9][a-z0-9_-]{0,62}$/i;

function hostnameOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** The settings the process environment lacks for a complete check. */
export function missingProcessSettings(processEnv) {
  const missing = REQUIRED_SETTINGS.filter((name) => !processEnv[name]);
  if (!processEnv.DISTRIBUTION_SECRET && !processEnv.DISTRIBUTION_ACCOUNT) missing.push('DISTRIBUTION_SECRET or DISTRIBUTION_ACCOUNT');
  return missing;
}

/**
 * Where the settings come from and which mode they describe. source is auto
 * (the process environment when complete, else the rig env file), env or rig.
 */
export function resolveSettings({ mode, source = 'auto' }, processEnv, loadRig = loadRigEnv) {
  if (!['auto', 'env', 'rig'].includes(source)) throw new Error('--settings must be auto, env or rig');
  const missing = missingProcessSettings(processEnv);
  if (source === 'env' && missing.length) throw new Error('the environment lacks ' + missing.join(', '));
  if (source === 'env' || (source === 'auto' && missing.length === 0)) {
    const horizonHost = hostnameOf(processEnv.HORIZON_URL);
    const derived = horizonHost && isLoopbackHost(horizonHost) ? 'sim' : 'testnet';
    return { mode: parseMode(mode ?? processEnv.LEDGER_CHECK_MODE ?? derived), source: 'the process environment', env: processEnv };
  }
  const rigMode = parseMode(mode ?? 'sim');
  return { mode: rigMode, source: 'the rig env file', env: loadRig(rigMode) };
}

/** The distribution account's public key; never echoes a secret. */
export function distributionAccount(env) {
  if (env.DISTRIBUTION_ACCOUNT) {
    if (!StrKey.isValidEd25519PublicKey(env.DISTRIBUTION_ACCOUNT)) throw new Error('DISTRIBUTION_ACCOUNT is not a Stellar public key');
    return env.DISTRIBUTION_ACCOUNT;
  }
  try {
    return Keypair.fromSecret(env.DISTRIBUTION_SECRET).publicKey();
  } catch {
    throw new Error('DISTRIBUTION_SECRET is not a valid Stellar secret key');
  }
}

/**
 * LEDGER_CHECK_OPERATORS: the operator's own accounts, whose payments into the distribution account
 * are float (besides the account that created it). Account ids separated by commas; none by default.
 * Anything that is not an account id is refused, and never echoed.
 */
export function operatorAccounts(env) {
  const accounts = (env.LEDGER_CHECK_OPERATORS ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  if (!accounts.every((account) => StrKey.isValidEd25519PublicKey(account))) {
    throw new Error('LEDGER_CHECK_OPERATORS must be Stellar account ids (G...), separated by commas');
  }
  return accounts;
}

/** The database must be PostgreSQL on loopback, or on the one container host named with --db-host. */
export function databaseHostProblems(env, containerHost) {
  const problems = [];
  if (containerHost !== undefined && (!CONTAINER_HOST.test(containerHost) || /^\d+$/.test(containerHost))) {
    problems.push('--db-host must be a container or Compose service name such as db (one name, no dots)');
    containerHost = undefined;
  }
  for (const name of ['DATABASE_URL', 'DIRECT_URL']) {
    if (!env[name]) continue;
    let url;
    try {
      url = new URL(env[name]);
    } catch {
      problems.push(name + ' is not a valid URL');
      continue;
    }
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) problems.push(name + ' is not PostgreSQL');
    const allowed = isLoopbackHost(url.hostname) || (containerHost !== undefined && url.hostname.toLowerCase() === containerHost.toLowerCase());
    if (!allowed) {
      problems.push(name + ' is on ' + url.hostname + ', not loopback' + (containerHost ? ' or the container host ' + containerHost : ' (name a container host with --db-host)'));
    }
  }
  return problems;
}

/** Sim reads a loopback Horizon and Testnet reads the public Testnet Horizon: a mismatch means the wrong stack. */
function modeProblems(mode, env) {
  const host = hostnameOf(env.HORIZON_URL ?? '');
  if (!host) return ['HORIZON_URL is not set or not a valid URL'];
  if (mode === 'sim' && !isLoopbackHost(host)) return ['sim mode needs a loopback HORIZON_URL, not ' + host];
  if (mode === 'testnet' && host !== TESTNET_HORIZON_HOST) return ['testnet mode needs HORIZON_URL on ' + TESTNET_HORIZON_HOST + ', not ' + host];
  return [];
}

/** Every reason not to run: the rig's network and production rules, the database host rule and the mode. */
export function ledgerSafetyProblems(env, { mode, containerHost } = {}) {
  return [...networkProblems(env), ...productionProblems(env), ...databaseHostProblems(env, containerHost), ...modeProblems(mode, env)];
}

const pad = (label) => ('  ' + label).padEnd(30);

/** The report as plain text a person can read aloud. */
export function renderReport(report) {
  const lines = [];
  for (const { name, kind, sheet, identityHolds } of report.events) {
    lines.push(name + ' (' + kind + ')');
    lines.push(pad('funded') + xlmText(sheet.funded));
    lines.push(pad('paid') + xlmText(sheet.paid));
    lines.push(pad('reserved') + xlmText(sheet.reserved));
    lines.push(pad('available') + xlmText(sheet.available));
    lines.push(pad('excess') + xlmText(sheet.excess));
    lines.push(pad('refunded') + xlmText(sheet.refunded) + ' (requested ' + xlmText(sheet.refundRequested) + ', confirmed ' + xlmText(sheet.refundConfirmed) + ')');
    const usdc = sheet.usdcGifts ? ' (' + xlmText(sheet.usdcDelivered).replace(/ XLM$/, ' USDC') + ')' : '';
    lines.push(pad('delivered as USDC') + sheet.usdcGifts + ' of ' + sheet.gifts + ' gift(s)' + usdc);
    lines.push(pad('identity') + (identityHolds ? 'holds' : 'DOES NOT HOLD') + ': funded = paid + reserved + available + excess + refunded');
    lines.push('');
  }
  const a = report.account;
  lines.push('Distribution account ' + a.distribution);
  lines.push(pad('balance on the ledger') + xlmText(a.balance));
  lines.push(pad('operator float paid in') + xlmText(a.floatIn));
  lines.push(pad('plus events funded') + xlmText(a.funded));
  lines.push(pad('minus paid out') + xlmText(a.paid));
  lines.push(pad('minus refunds confirmed') + xlmText(a.refundsConfirmed));
  lines.push(pad('minus network fees') + xlmText(a.fees));
  if (a.unmatched.length) lines.push(pad('plus credited to no project') + xlmText(a.unrecordedIn) + ' (' + (a.unmatched.length === 1 ? '1 payment, named below' : a.unmatched.length + ' payments, each named below') + ')');
  if (a.inFlightOut) lines.push(pad('minus payouts in flight') + xlmText(a.inFlightOut));
  lines.push(pad('expected balance') + xlmText(a.expected));
  lines.push(pad('difference') + xlmText(a.difference));
  return lines;
}

/** The report's last line: how many incoming payments are credited to no project, and their sum. */
export function unmatchedSummary(report) {
  const { unmatched, unrecordedIn } = report.account;
  if (!unmatched.length) return 'credited to no project: 0';
  return 'credited to no project: ' + unmatched.length + (unmatched.length === 1 ? ' payment, ' : ' payments, ') + xlmText(unrecordedIn);
}

/** JSON with every BigInt as a decimal string. */
export const toJson = (value) => JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n';

/** The JSON report's body: result PASS, FAIL, or UNSTABLE when no stable reading was had (no money result). */
export function jsonBody(mode, report, failure, unstable = false) {
  return { generatedAt: new Date().toISOString(), mode, result: unstable ? 'UNSTABLE' : report?.ok ? 'PASS' : 'FAIL', failure: failure ?? null, ...(report ?? {}) };
}

function writeJson(mode, report, failure, unstable = false) {
  const dir = join(ROOT, 'test-results');
  mkdirSync(dir, { recursive: true });
  const body = jsonBody(mode, report, failure, unstable);
  writeFileSync(join(dir, 'ledger-check.json'), toJson(body));
  console.log('Wrote test-results/ledger-check.json');
}

async function main() {
  const { values } = parseArgs({
    options: {
      mode: { type: 'string' },
      json: { type: 'boolean', default: false },
      settings: { type: 'string', default: 'auto' },
      'db-host': { type: 'string' },
      rate: { type: 'string' },
    },
  });
  const rate = values.rate === undefined ? null : Number(values.rate);
  if (rate !== null && !(rate > 0)) throw new Error('--rate must be a positive number of requests a second');
  const { mode, source, env } = resolveSettings({ mode: values.mode, source: values.settings }, process.env);
  const problems = ledgerSafetyProblems(env, { mode, containerHost: values['db-host'] });
  if (problems.length) {
    for (const problem of problems) console.log(formatCheck({ id: 'safety', status: 'FAIL', detail: problem }));
    process.exitCode = 1;
    return;
  }
  const distribution = distributionAccount(env);
  // The shell's setting first; else the one that came with the other settings.
  const operators = operatorAccounts({ LEDGER_CHECK_OPERATORS: process.env.LEDGER_CHECK_OPERATORS ?? env.LEDGER_CHECK_OPERATORS });
  console.log('NovaGift ledger check: ' + mode + ' mode, settings from ' + source + ', distribution account ' + distribution + '\n');
  let report = null;
  let failure = null;
  let unstable = false;
  const horizon = pacedFetch(fetch, rate ? Math.ceil(1000 / rate) : 0);
  const pgoptions = process.env.PGOPTIONS ?? null;
  if (wantsReadOnly(pgoptions)) console.log('Read-only database session requested (PGOPTIONS); confirming it before reading\n');
  try {
    report = await runLedgerCheck({
      databaseUrl: env.DATABASE_URL,
      horizonUrl: env.HORIZON_URL,
      distribution,
      networkPassphrase: env.NETWORK_PASSPHRASE,
      at: businessNow(env),
      fetchImpl: horizon,
      pgoptions,
      operators,
    });
  } catch (error) {
    // Prisma messages name the host, never the password; Horizon errors carry only a status.
    unstable = error instanceof UnstableReading;
    const where = error instanceof HorizonUnavailable ? 'ledger not read: ' : error instanceof NotReadOnly ? 'stopped: ' : unstable ? '' : 'database not read: ';
    failure = where + error.message.split('\n').find(Boolean);
  }
  console.log('Horizon requests: ' + horizon.count + (rate ? ' (at most ' + rate + ' a second)' : '') + '\n');
  if (report) {
    for (const line of renderReport(report)) console.log(line);
    console.log('');
    for (const check of report.checks) console.log(formatCheck(check));
    const count = (status) => report.checks.filter((c) => c.status === status).length;
    console.log(count('PASS') + ' pass, ' + count('WARN') + ' warn, ' + count('FAIL') + ' fail' + (report.readings > 1 ? ' (on reading ' + report.readings + ': the account moved during the earlier ones)' : ''));
  } else if (unstable) {
    // Neither a pass nor a money failure: nothing was concluded.
    console.log('UNSTABLE  ledger-check         ' + failure);
  } else {
    console.log(formatCheck({ id: 'ledger-check', status: 'FAIL', detail: failure }));
  }
  if (values.json) writeJson(mode, report, failure, unstable);
  // Always the last line of a reading: how many incoming payments are credited to no project.
  if (report) console.log(unmatchedSummary(report));
  process.exitCode = unstable ? 3 : report?.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[ledger-check] ' + error.message);
    process.exitCode = 1;
  });
}
