#!/usr/bin/env node
// RIG_PORT_OFFSET=5000 node scripts/rehearsal/beneficiary-audit.mjs --mode sim --settings rig
// Run after settlement, while this copy's simulated Horizon and database are still up.
// Only settings and safety helpers are shared with the balance check. Read the
// intended beneficiaries from the original rows and actual credits from Horizon.
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { StrKey } from '@stellar/stellar-sdk';
import { distributionAccount, ledgerSafetyProblems, resolveSettings, withSessionOptions } from '../rig/ledger-check.mjs';
import { portOffset, rigPorts } from '../rig/lib/config.mjs';
import { withPrisma } from '../rig/lib/db.mjs';
import { loadRigEnv } from '../rig/lib/envfile.mjs';
import { formatXlm, toStroops } from '../rig/lib/horizon.mjs';
import { createHorizonClient } from './lib/horizon-client.mjs';

const wallet = (key) => typeof key === 'string' && StrKey.isValidEd25519PublicKey(key);
const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const atomic = (value) => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? BigInt(value) : null;

function stroops(value) {
  // Prisma Decimal.toFixed() with no argument preserves every digit. Never round a corrupt row.
  const text = typeof value === 'object' ? value?.toFixed?.() : value;
  return typeof text === 'string' && /^\d+(\.\d{1,7})?$/.test(text) ? toStroops(text) : null;
}

function group(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const id = key(row);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return groups;
}

function credited(tx, source, destination, amount, payload, usdcIssuer) {
  if (!tx || tx.successful !== true || tx.source_account !== source || tx.operation_count !== 1 ||
      tx.operations.length !== 1 || !wallet(destination) || source === destination || !(amount > 0n)) return false;
  const [op] = tx.operations;
  if (op.transaction_successful !== true || op.transaction_hash !== tx.hash || op.source_account !== source) return false;
  const refund = payload.sponsorType === 'REFUND';
  if (op.type === 'path_payment_strict_send') {
    const delivered = stroops(op.amount);
    const minimum = stroops(op.destination_min);
    return !refund && payload.requestedAsset === 'USDC' && !payload.fallbackReason &&
      op.from === source && op.to === destination && op.source_asset_type === 'native' && stroops(op.source_amount) === amount &&
      op.asset_type === 'credit_alphanum4' && op.asset_code === 'USDC' && wallet(usdcIssuer) && op.asset_issuer === usdcIssuer &&
      minimum > 0n && minimum === atomic(payload.minReceiveAtomic) && delivered >= minimum &&
      payload.deliveredAsset === 'USDC' && delivered === atomic(payload.deliveredAmountAtomic);
  }
  // Older native payouts lack delivery fields. When present both must agree.
  if (payload.requestedAsset === 'USDC' && !payload.fallbackReason) return false;
  if (payload.deliveredAsset != null || payload.deliveredAmountAtomic != null) {
    if (payload.deliveredAsset !== 'XLM' || atomic(payload.deliveredAmountAtomic) !== amount) return false;
  }
  if (op.type === 'create_account') {
    return !refund && op.funder === source && op.account === destination && stroops(op.starting_balance) === amount;
  }
  return op.type === 'payment' && op.asset_type === 'native' && op.from === source &&
    op.to === destination && stroops(op.amount) === amount;
}

/** Pure comparison of the selected rows and Horizon records. Return counts and verified totals only. */
export function auditBeneficiaries({ events, passes, tickets, jobs, thanks, eventThanks = [], unlinkedNotices, transactions, distribution, usdcIssuer, strict = false }) {
  const counts = new Map();
  function check(id, passed) {
    if (!counts.has(id)) counts.set(id, { id, status: 'PASS', checked: 0, failed: 0 });
    const line = counts.get(id);
    line.checked++;
    if (!passed) {
      line.failed++;
      line.status = 'FAIL';
    }
    return Boolean(passed);
  }
  const byEvent = new Map(events.map((e) => [e.id, e]));
  const byProject = new Map(events.map((e) => [e.projectId, e]));
  const byPass = new Map(passes.map((p) => [p.id, p]));
  const byTicket = new Map(tickets.map((t) => [t.id, t]));
  const byHash = group(transactions, (tx) => tx.hash);
  const jobsByHash = group(jobs, (job) => job.txHash);
  const payouts = jobs.filter((j) => j.payload?.sponsorType !== 'REFUND');
  const byClaim = group(payouts, (job) => job.payload?.claimId);
  const claims = new Map();
  const confirmedGifts = new Set();
  const confirmedTickets = new Map(); // claim of a ticket -> the job that paid it
  const refundJobs = new Map();
  check('run', wallet(distribution) && events.length > 0 && jobs.length > 0);

  for (const pass of passes) {
    const event = byProject.get(pass.projectId);
    check('pass-event', event);
    const gift = event?.eventType === 'DIRECT';
    const amount = stroops(pass.reservedAmount);
    const recipient = pass.recipient;
    check('gift-amount', amount > 0n && (gift
      ? recipient?.projectId === pass.projectId && recipient.status === 'OPENED' && stroops(recipient.amount) === amount
      : !recipient && event?.amountAtomic === amount));
    if (pass.qrCodeId != null) {
      const ticket = byTicket.get(pass.qrCodeId);
      check('pass-ticket', !gift && ticket?.claimPass?.id === pass.id && ticket.eventId === event?.id);
    }
    claims.set(pass.id, { event, amount, destination: pass.walletAddress, receipt: pass.claimTxHash,
      kind: gift ? 'GIFT' : 'CLAIM_PASS', codeId: pass.qrCodeId, recipientId: recipient?.id });
  }

  let unverified = 0;
  for (const ticket of tickets) {
    const event = byEvent.get(ticket.eventId);
    check('ticket-event', event && event.eventType !== 'DIRECT');
    if (ticket.claimPass) {
      // A saved spot consumes both records with the pass's one payout.
      const pass = byPass.get(ticket.claimPass.id);
      check('ticket-pass', pass && pass.qrCodeId === ticket.id && event?.projectId === pass.projectId &&
        ticket.claimTxHash === pass.claimTxHash && (!ticket.walletAddress || ticket.walletAddress === pass.walletAddress));
      continue;
    }
    // A direct scan with no wallet on the ticket has no independent beneficiary evidence.
    // Never fill this from the job, the transaction or a contact's current wallet.
    if (ticket.walletAddress == null) unverified++;
    else check('ticket-wallet', wallet(ticket.walletAddress));
    check('distinct-claim', !claims.has(ticket.id));
    claims.set(ticket.id, { event, amount: event?.amountAtomic, destination: ticket.walletAddress,
      receipt: ticket.claimTxHash, kind: 'QR_EVENT' });
  }

  for (const key of claims.keys()) check('one-job', byClaim.get(key)?.length === 1);
  for (const job of jobs) {
    const p = job.payload ?? {};
    const refund = p.sponsorType === 'REFUND';
    const claim = refund ? null : claims.get(p.claimId);
    const event = refund ? byEvent.get(p.eventId) : claim?.event;
    const owner = event?.project?.ownerWallet;
    const destination = refund ? owner : claim?.destination;
    const unverifiedScan = claim?.kind === 'QR_EVENT' && destination == null;
    const amount = refund ? atomic(p.amountAtomic) : claim?.amount;
    if (refund) {
      if (amount > 0n) refundJobs.set(p.eventId, (refundJobs.get(p.eventId) ?? 0n) + amount);
      check('refund-owner', wallet(owner) && p.recipient === owner && owner !== distribution);
    } else {
      check('job-claim', claim);
      if (!unverifiedScan) check('job-wallet', wallet(destination) && destination !== distribution && p.recipient === destination);
      check('receipt', hash(job.txHash) && claim?.receipt === job.txHash);
    }
    const bound = check('job-binding', event && event.id === p.eventId && event.projectId === p.projectId &&
      (refund ? p.claimId === event.id && job.dedupeKey?.startsWith('refund:' + event.id + ':')
        : p.sponsorType === claim.kind && job.dedupeKey === 'qr_payout:' + p.claimId &&
          (p.codeId ?? null) === (claim.codeId ?? null) && (p.recipientId ?? null) === (claim.recipientId ?? null)));
    const exact = check('job-amount', amount > 0n && p.assetCode === 'XLM' &&
      atomic(p.amountAtomic) === amount && stroops(p.amount) === amount);
    const confirmed = check('confirmed', job.confirmedAt && !job.failedAt && hash(job.txHash));
    const matches = byHash.get(job.txHash) ?? [];
    const unique = check('one-transaction', matches.length === 1 && jobsByHash.get(job.txHash).length === 1);
    // In the absence of independent evidence we can still verify delivery to the job's payee.
    const payee = unverifiedScan ? p.recipient : destination;
    const debit = unverifiedScan ? atomic(p.amountAtomic) : amount;
    const paid = check('ledger-credit', credited(matches[0], distribution, payee, debit, p, usdcIssuer));
    const settled = !refund && bound && exact && confirmed && unique && paid &&
      claim.receipt === job.txHash && p.recipient === payee && byClaim.get(p.claimId).length === 1;
    if (settled && p.sponsorType === 'GIFT') confirmedGifts.add(p.claimId);
    else if (settled) confirmedTickets.set(p.claimId, job.id);
  }
  for (const event of events) {
    check('refund-reservation', typeof event.refundedAtomic === 'bigint' &&
      (refundJobs.get(event.id) ?? 0n) === event.refundedAtomic);
  }
  // A complete second payment under a new hash is also a duplicate, even with only one job.
  for (const tx of transactions) {
    if (tx.successful && (tx.source_account === distribution || tx.operations.some((op) => op.source_account === distribution))) {
      check('outflow', jobsByHash.get(tx.hash)?.length === 1);
    }
  }
  check('notice-pass', unlinkedNotices === 0);
  for (const { claimPassId, notification } of thanks) {
    const owner = claims.get(claimPassId)?.event?.project?.ownerWallet;
    check('thank-you', confirmedGifts.has(claimPassId) && wallet(owner) &&
      notification?.type === 'THANK_YOU' && notification.walletAddress === owner);
  }
  // A guest's thank-you to the host of an event: for a ticket that was paid, by the payment it names.
  for (const { qrCodeId, payoutId, notification } of eventThanks) {
    const ticket = byTicket.get(qrCodeId);
    const claimId = ticket?.claimPass?.id ?? ticket?.id;
    const owner = claims.get(claimId)?.event?.project?.ownerWallet;
    check('event-thank-you', payoutId != null && confirmedTickets.get(claimId) === payoutId && wallet(owner) &&
      notification?.type === 'THANK_YOU' && notification.walletAddress === owner);
  }
  const checks = [...counts.values()];
  if (unverified) checks.push({
    id: 'unverified-direct-scans', status: strict ? 'FAIL' : 'WARN', checked: unverified, failed: strict ? unverified : 0,
  });
  if (checks.some((line) => line.status === 'FAIL')) return { ok: false, checks };
  // The gift debit is always in XLM, even when the destination received USDC.
  const giftDebits = [...claims.values()].reduce((sum, claim) => sum + claim.amount, 0n);
  const refunds = jobs.filter((j) => j.payload.sponsorType === 'REFUND')
    .reduce((sum, j) => sum + atomic(j.payload.amountAtomic), 0n);
  return { ok: true, checks, giftDebits, refunds };
}

/** Query from the consumed rows, never by walking known events. Exclude codes, credentials and message text. */
export async function readAuditRows(tx) {
  const [mode] = await tx.$queryRaw`SHOW transaction_read_only`;
  if (mode?.transaction_read_only !== 'on') throw new Error('read-only-required');
  const events = await tx.qrEvent.findMany({
    select: { id: true, projectId: true, eventType: true, amountAtomic: true, refundedAtomic: true, project: { select: { ownerWallet: true } } },
  });
  const passes = await tx.claimPass.findMany({
    where: { status: 'REDEEMED' },
    select: {
      id: true, projectId: true, walletAddress: true, reservedAmount: true, qrCodeId: true, claimTxHash: true,
      recipient: { select: { id: true, projectId: true, status: true, amount: true } },
    },
  });
  const tickets = await tx.qrCode.findMany({
    where: { status: 'USED' },
    select: { id: true, eventId: true, claimTxHash: true, claimPass: { select: { id: true } } },
  });
  const jobs = await tx.outbox.findMany({
    where: { type: 'QR_PAYOUT' },
    select: { id: true, dedupeKey: true, payload: true, txHash: true, confirmedAt: true, failedAt: true },
  });
  const thanks = await tx.giftThankYou.findMany({
    select: { claimPassId: true, notification: { select: { type: true, walletAddress: true } } },
  });
  const eventThanks = await tx.eventThankYou.findMany({
    select: { qrCodeId: true, payoutId: true, notification: { select: { type: true, walletAddress: true } } },
  });
  const unlinkedNotices = await tx.notification.count({ where: { type: 'THANK_YOU', thankYou: null, eventThankYou: null } });
  return { events, passes, tickets, jobs, thanks, eventThanks, unlinkedNotices };
}

async function get(client, path) {
  const { status, body } = await client.get(path);
  if (status !== 200 || !body) throw new Error('incomplete-read');
  return body;
}

/**
 * What moves when a transaction lands on the simulated ledger, and only then: how many transactions it
 * holds and the newest ledger that holds one (the simulator's /health). The ledger number itself is no
 * measure: an empty ledger closes every 5 seconds whether or not anything happened.
 */
async function ledgerActivity(client, networkPassphrase) {
  const root = await get(client, '/');
  if (root.horizon_version !== 'novagift-sim-1' || root.network_passphrase !== networkPassphrase ||
      !Number.isSafeInteger(root.history_latest_ledger)) throw new Error('sim-required');
  const health = await get(client, '/health');
  if (health.role !== 'sim-horizon' || !Number.isSafeInteger(health.ledger) || !Number.isSafeInteger(health.transactions)) {
    throw new Error('sim-required');
  }
  return health.ledger + ':' + health.transactions;
}

/** Read actual operations, including successful payouts whose jobs have gone missing. */
export async function readHistory(client, distribution) {
  const transactions = [];
  let cursor = '';
  for (;;) {
    const page = await get(client, '/accounts/' + distribution + '/transactions?order=asc&limit=200' + cursor);
    const records = page._embedded?.records;
    if (!Array.isArray(records) || records.length > 200) throw new Error('incomplete-history');
    for (const record of records) {
      if (!hash(record.hash) || typeof record.successful !== 'boolean') throw new Error('invalid-transaction');
      if (!record.successful) continue;
      const response = await get(client, '/transactions/' + record.hash + '/operations?limit=200');
      const operations = response._embedded?.records;
      if (!Array.isArray(operations) || !operations.length || operations.length !== record.operation_count) {
        throw new Error('incomplete-operations');
      }
      const { hash: txHash, successful, source_account, operation_count } = record;
      transactions.push({ hash: txHash, successful, source_account, operation_count, operations });
    }
    if (records.length < 200) return transactions;
    const next = records.at(-1).paging_token;
    if (!/^\d+$/.test(next) || cursor === '&cursor=' + next) throw new Error('invalid-cursor');
    cursor = '&cursor=' + next;
  }
}

export function settingsForAudit(values, processEnv = process.env, loadRig = loadRigEnv) {
  const offset = portOffset(processEnv);
  if ((values.mode ?? processEnv.LEDGER_CHECK_MODE ?? 'sim') !== 'sim') throw new Error('sim-required');
  const { env } = resolveSettings({ mode: 'sim', source: values.settings }, processEnv, (mode) => loadRig(mode, offset));
  const containerHost = values['db-host'];
  if (ledgerSafetyProblems(env, { mode: 'sim', containerHost }).length || (env.RIG_MODE && env.RIG_MODE !== 'sim')) {
    throw new Error('unsafe-settings');
  }
  const horizon = new URL(env.HORIZON_URL);
  const database = new URL(env.DATABASE_URL);
  if (horizon.origin !== env.HORIZON_URL.replace(/\/$/, '') || !['http:', 'https:'].includes(horizon.protocol)) {
    throw new Error('sim-origin-required');
  }
  const ports = rigPorts(offset);
  if (offset && (Number(horizon.port) !== ports.sim || (!containerHost && Number(database.port) !== ports.db))) {
    throw new Error('offset-mismatch');
  }
  const ratePerSecond = Number(values.rate ?? 10);
  const budget = Number(values.budget ?? 5000);
  if (![ratePerSecond, budget].every((n) => Number.isSafeInteger(n) && n > 0)) throw new Error('invalid-limits');
  const options = [processEnv.PGOPTIONS, '-c default_transaction_read_only=on'].filter(Boolean).join(' ');
  return {
    strict: values.strict ?? false,
    databaseUrl: withSessionOptions(env.DATABASE_URL, options),
    distribution: distributionAccount(env), networkPassphrase: env.NETWORK_PASSPHRASE,
    baseUrl: horizon.origin, ratePerSecond, budget,
  };
}

export async function runAudit(settings, { client, connect = withPrisma } = {}) {
  const { baseUrl, ratePerSecond, budget, distribution, databaseUrl, networkPassphrase } = settings;
  client ??= createHorizonClient({
    baseUrl, ratePerSecond, budget,
    fetchImpl: (url, init) => fetch(url, { ...init, redirect: 'error' }),
  });
  const before = await ledgerActivity(client, networkPassphrase);
  const { usdc } = await get(client, '/__sim/assets');
  if (usdc?.code !== 'USDC' || !wallet(usdc.issuer)) throw new Error('sim-assets');
  const rows = await connect(databaseUrl, (db) => db.$transaction(readAuditRows, {
    isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 30_000,
  }));
  const transactions = await readHistory(client, distribution);
  if (before !== await ledgerActivity(client, networkPassphrase)) throw new Error('ledger-moved');
  return auditBeneficiaries({ ...rows, transactions, distribution, usdcIssuer: usdc.issuer, strict: settings.strict });
}

export function formatCheck({ id, status, failed, checked }) {
  if (id === 'unverified-direct-scans') {
    return status + '  ' + id + '  ' + checked + '  To verify future scans, store the chosen wallet on the ticket when it is used.';
  }
  return status + '  ' + id + '  ' + (checked - failed) + '/' + checked;
}

async function main() {
  const string = { type: 'string' };
  const { values } = parseArgs({ options: { strict: { type: 'boolean' }, mode: string, settings: string, 'db-host': string, rate: string, budget: string } });
  const settings = settingsForAudit(values);
  console.log('PASS  distribution  ' + settings.distribution);
  const report = await runAudit(settings);
  for (const line of report.checks) console.log(formatCheck(line));
  if (report.ok) {
    console.log('PASS  gift-debits  ' + formatXlm(report.giftDebits));
    console.log('PASS  refunds  ' + formatXlm(report.refunds));
  }
  process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    // Never print an exception, URL, credential, transaction, note or raw database value.
    console.error(error?.message === 'ledger-moved' ? 'FAIL  ledger-moved' : 'FAIL  audit-unavailable');
    process.exitCode = 1;
  });
}
