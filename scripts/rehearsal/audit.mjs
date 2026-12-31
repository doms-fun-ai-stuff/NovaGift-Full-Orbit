#!/usr/bin/env node
// Independent audit of a rehearsal session against Horizon.
//
//   node scripts/rehearsal/audit.mjs --snapshot <file> --evidence <file> [--evidence <file>]... [--control] --confirm-testnet [--report-dir <dir>]
//   RIG_PORT_OFFSET=5000 node scripts/rehearsal/audit.mjs [--snapshot <file>] --evidence <file>... [--control]
//
// Evidence files may be run-evidence files (the runner's runs, the persona run,
// lib/run-evidence.mjs) or the judged journeys' files (rig-testnet*.json, read
// through lib/journey-evidence.mjs). For every listed transaction it fetches the
// transaction and its operations from Horizon itself and checks success,
// sender, recipient, amount, asset, operation type, hash, ledger, memo (when
// recorded) and fee charged (when recorded). Understood operations: native
// payments, account creations, a USDC gift payout (a path payment that sends
// exactly the gift's XLM and delivers at least the promised USDC) and a USDC
// trustline change; anything else touching a run-owned account fails.
// For every run-owned account (the snapshot's and the evidence's) it reads the
// history since the snapshot ledger: an unlisted transaction is accepted only
// as setup found on the ledger (the account's creation by a funder outside the
// run, i.e. Friendbot, never distribution or any account the evidence shows
// sending or receiving; or its own trustline change for a USDC asset the
// evidence records), and fails otherwise. Then: start (snapshot) + every operation's
// effect - fees = the balance now, per account, in XLM and in USDC; the
// sequence moved by exactly the number of transactions it sent; reserves and
// account creations reported. Exactly one confirmed payout per gift across all
// files (a gift may declare expectedPayouts: 0). Setup, round-trip transfers,
// returns, deposits and refunds are totalled apart from gift payouts.
// Writes audit-report-<time>.json and .md next to the first evidence file (or
// --report-dir). --control proves the audit can fail: one amount and one hash
// tampered in copies (written to test-results/rehearsal/controls/) must each
// fail. Exit code 1 on any mismatch.
//
// Labels (lib/account-labels.mjs): every account is named by one label
// everywhere in the report; the names each file uses are listed beside it. A
// Friendbot creation names Friendbot and the operation's source as the sender,
// and the transaction's source and fee payer apart from it. Every account the
// snapshot does not hold and that had no account at the start is proved new
// from its whole ledger history (no history at all, or a history whose first
// successful transaction is its own creation, after the snapshot ledger). The
// report says which earlier audit reports it supersedes (those beside it and
// beside the first evidence file) and gives every run-owned account's balance
// before and after each evidence file's transactions.
//   --control       every control copy must fail: a changed amount, a changed hash, a payment
//                   left out (one record's copies); a gift payout relabelled as a Friendbot
//                   creation, a transfer, a return, a refund or a deposit with its gift dropped,
//                   a deposit relabelled as a gift payout with a made-up gift,
//                   and a guest left out completely (across the session, and also on their own
//                   file alone when it passes alone untampered); a second record of one
//                   transaction naming the wrong fee payer, read after and before the accurate one;
//                   and the two wrong-payer scenarios: a transfer relabelled as a gift payout with
//                   its sender left out and the distribution account as operation source, and the
//                   distribution role left to inference with a rejected deposit aimed at the payer.
//                   A control the evidence cannot build, or that meets a rate-limit answer, is
//                   reported as "not run": never a pass and never a failure
//   --rate N --budget N   Horizon pace and request cap (Testnet: default 2 a second, 400)
//   --setup-supplement FILE     writes the setup found on the ledger as a
//                   supplement (run-evidence shape, marked written after the run)
//                   and audits again with it, from the same cached reads
//   --snapshot-supplement FILE  writes every account the snapshot lacks, with
//                   the ledger proof that it had no account at the start
//   --label-notes FILE  notes on labels ({ kind: 'novagift-label-notes',
//                   notes: [{ term, note }] }), shown where the term appears
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ROOT } from '../rig/lib/config.mjs';
import { formatXlm, toStroops } from '../rig/lib/horizon.mjs';
import { formatCheck } from '../rig/lib/output.mjs';
import { MAX_FEE_STROOPS } from './lib/policy.mjs';
import { aliasText, roleOf, termIn } from './lib/account-labels.mjs';
import { BudgetExhausted, HorizonUnreachable, RateLimited, createHorizonClient } from './lib/horizon-client.mjs';
import { HOME_PATH_PATTERNS } from './lib/home-paths.mjs';
import { buildSetupSupplement, buildSnapshotSupplement, writeSupplement } from './lib/supplements.mjs';
import { accountsOf, assetKeyOf, balanceEffects, cachedClient, compareTransaction, latestLedger, readTransaction } from './lib/ledger-read.mjs';
import { adaptJourneyEvidence, isJourneyEvidence, isRunEvidence } from './lib/journey-evidence.mjs';
import { EVIDENCE_KINDS } from './lib/run-evidence.mjs';
import { mergeSession } from './lib/session.mjs';
import { resolveTarget } from './tx-runner.mjs';

const SETTLED_ON_LEDGER = ['confirmed', 'failed'];
/** The operations the audit decodes (sender, recipient and amount compared with the ledger); change_trust only as setup. */
export const DECODED_OPERATIONS = Object.freeze(['payment', 'create_account', 'path_payment_strict_send', 'change_trust']);
const NEVER_ON_LEDGER = ['rejected', 'not-applied'];
const short = (key) => (key ? key.slice(0, 4) + '...' + key.slice(-4) : '-');
const code = (asset) => (asset === 'native' ? 'XLM' : asset.split(':')[0]);
const amountOf = (stroops, asset = 'native') => formatXlm(BigInt(stroops)).replace(/ XLM$/, ' ' + code(asset));

async function accountState(client, id) {
  const { status, body } = await client.get(`/accounts/${id}`);
  if (status === 404) return null;
  if (status !== 200) throw new Error(`account ${id} could not be read (HTTP ${status})`);
  return body;
}

/** Hashes in the account's history after a ledger (newest first), and whether it was active at or before it. */
async function historySince(client, id, startLedger) {
  const hashes = [];
  let path = `/accounts/${id}/transactions?order=desc&limit=200&include_failed=true`;
  for (let page = 0; page < 10; page += 1) {
    const { status, body } = await client.get(path);
    if (status === 404) return { hashes, olderActivity: false, notFound: page === 0 };
    if (status !== 200) throw new Error(`history of ${id} could not be read (HTTP ${status})`);
    const records = body?._embedded?.records ?? [];
    for (const record of records) {
      if (Number(record.ledger) <= startLedger) return { hashes, olderActivity: true };
      hashes.push(record.hash);
    }
    if (records.length < 200) return { hashes, olderActivity: false };
    path = `/accounts/${id}/transactions?order=desc&limit=200&include_failed=true&cursor=${records[records.length - 1].paging_token}`;
  }
  throw new Error(`history of ${id} is longer than this audit reads`);
}

/**
 * An unlisted transaction that is only setup: the account's creation by an
 * outside funder (Friendbot), or its own USDC trustline change. `runSide` holds
 * every run-owned account and every account the evidence shows sending or
 * receiving (distribution included even when a file's accounts map leaves it
 * out): a creation by any of them is a payment, which must be listed.
 */
function classifySetup({ record, operations }, key, runSide, known, name) {
  if (!record?.successful || operations.length !== 1) return null;
  const op = operations[0];
  const base = {
    hash: record.hash, ledger: record.ledger, status: 'confirmed', feeCharged: String(record.fee_charged), discovered: true, file: 'found on the ledger', account: key,
    transactionSource: record.source_account, feePayer: record.fee_account ?? record.source_account,
    memo: record.memo_type === 'none' || record.memo === undefined ? null : record.memo,
  };
  if (op.type === 'create_account' && op.account === key && !runSide.has(op.funder)) {
    const amount = toStroops(op.starting_balance).toString();
    return { ...base, label: `setup: Friendbot (an outside funder) creates ${name} with ${amountOf(amount)}`, kind: 'friendbot', source: op.funder, destination: key, operation: 'create_account', asset: 'native', amountStroops: amount };
  }
  const trustor = op.trustor ?? op.source_account;
  if (op.type === 'change_trust' && trustor === key && record.source_account === key && known.has(assetKeyOf(op))) {
    return { ...base, label: `setup: ${name} ${Number(op.limit) === 0 ? 'removes' : 'adds'} a ${op.asset_code} trustline`, kind: 'setup', source: key, destination: op.asset_issuer, operation: 'change_trust', asset: assetKeyOf(op), amountStroops: '0' };
  }
  return null;
}

/**
 * Who sent it, as the report names it: for a Friendbot creation, Friendbot and
 * the operation's source (Friendbot signs with its own account as operation
 * source; the transaction source and fee payer is one of its channel accounts).
 */
export function senderText(entry, name) {
  if (entry.kind === 'friendbot') return `Friendbot (operation source ${short(entry.source)})`;
  return name(entry.source);
}

/** The transaction's source and fee payer, said apart from the sender only when they differ from it. */
export function sourceAndFeeText(row, name) {
  if (!row.transactionSource) return '-';
  if (row.transactionSource === row.operationSource && row.feePayer === row.transactionSource) return 'same as sender';
  const channel = row.kind === 'friendbot' ? ', a Friendbot channel account, not the operation source' : '';
  if (row.transactionSource === row.feePayer) return `${name(row.transactionSource)} (transaction source and fee payer${channel})`;
  return `transaction source ${name(row.transactionSource)}, fee payer ${name(row.feePayer)}${channel}`;
}

/**
 * Proof that an account had no account at the session start, from its whole
 * ledger history (historySince read it to its first entry and found nothing at
 * or before the start ledger): no history at all, or a history whose first
 * successful transaction is its own creation. An account that existed at the
 * start ledger was created at or before it, so that creation would be in its
 * history. When the account exists now, its sequence number must start at the
 * creation ledger (Stellar sets it to the creation ledger times 2^32).
 */
export async function proveNew(client, key, history, startLedger, included = new Map()) {
  if (!history.hashes.length) {
    return { ok: true, kind: 'never-created', historyStatus: history.notFound ? 404 : 200, text: history.notFound ? 'Horizon has no account and no history for it (HTTP 404)' : 'its ledger history is empty' };
  }
  for (const hash of [...history.hashes].reverse()) {
    const found = included.get(hash) ?? (await readTransaction(client, hash));
    if (!found.record?.successful) continue;
    const op = found.operations.find((o) => o.type === 'create_account' && o.account === key);
    const ledger = Number(found.record.ledger);
    if (!op) return { ok: false, text: `its first successful transaction, ${hash.slice(0, 12)}... in ledger ${ledger}, is not its creation` };
    if (ledger <= startLedger) return { ok: false, text: `it was created in ledger ${ledger}, not after ledger ${startLedger}` };
    const account = await accountState(client, key);
    const sequenceLedger = account ? Number(BigInt(account.sequence) >> 32n) : null;
    if (sequenceLedger !== null && sequenceLedger !== ledger) return { ok: false, text: `its sequence number starts at ledger ${sequenceLedger}, but its first creation in its history is in ledger ${ledger}` };
    return { ok: true, kind: 'created-in-session', creationHash: hash, creationLedger: ledger, funder: op.funder, startingBalanceStroops: toStroops(op.starting_balance).toString(), sequenceNow: account ? String(account.sequence) : null, sequenceLedger };
  }
  return { ok: false, text: 'it has history but no successful transaction, so nothing created it' };
}

/**
 * The run-side accounts the evidence shows acting: signers (the source of any
 * listed entry but a Friendbot creation, and an entry's operation source) and
 * funding targets (who receives a deposit: the distribution account). The audit
 * reconciles each one's whole history, named in an accounts map or not.
 */
export function runAccounts(transactions) {
  const signers = new Set();
  const fundingTargets = new Set();
  for (const t of transactions) {
    if (t.kind !== 'friendbot') for (const key of [t.source, t.opSource]) if (key) signers.add(key);
    if (t.kind === 'gift-funding' && t.destination) fundingTargets.add(t.destination);
  }
  return { signers, fundingTargets };
}

/**
 * A listed Friendbot or setup entry is setup only when the ledger shows it is:
 * a Friendbot entry must be an account creation funded from outside the run (an
 * account the run creates with its own XLM is a payment, which must be listed
 * as one, with its gift); a setup entry must be a trustline change, since XLM a
 * run-side account moves is a transfer, a gift payout or a refund.
 */
export function setupProblems(t, found, runSide, name = (key) => key) {
  if (!found.record || !['friendbot', 'setup'].includes(t.kind)) return [];
  const op = found.operations[t.opIndex ?? 0];
  if (t.kind === 'friendbot') {
    if (op?.type !== 'create_account') return [`a Friendbot entry must be an account creation, not ${op?.type ?? 'nothing'}`];
    if (runSide.has(op.funder)) return [`a Friendbot entry funded by ${name(op.funder)}, a run-side account: an account the run creates with its own XLM is a payment (list it as a gift payout or a transfer, with its gift), never Friendbot setup`];
    return [];
  }
  if (op?.type !== 'change_trust') return [`setup must be a trustline change, not ${op?.type ?? 'nothing'}: XLM that ${name(op?.funder ?? op?.from ?? t.source)} moves is a transfer, a gift payout or a refund, never setup`];
  return [];
}

/**
 * What the kind rules need: the account that receives deposits (the
 * distribution account) and each host's confirmed deposits and refunds. The
 * role comes from what a snapshot or an accounts map names "distribution".
 * Only when nothing names it is it inferred, from confirmed entries only, and
 * then only for an account seen on both sides: it receives confirmed deposits
 * and also pays confirmed gift payouts or refunds. An entry recorded as
 * rejected or not applied is only checked for being absent from the ledger, so
 * it never supplies a side. Limit: two confirmed entries that are both
 * mislabelled can still supply both sides when no file names the account.
 */
export function kindContext(session) {
  const payer = (t) => t.opSource ?? t.source;
  // A role recorded independently of any entry's label wins: an account the snapshot or an accounts map names "distribution".
  const named = new Set();
  for (const [key, names] of session.accounts) if (names.some((n) => roleOf(n) === 'distribution')) named.add(key);
  let distribution = named;
  let basis = 'named in the snapshot or an accounts map';
  if (!named.size) {
    // Only when no file names it: an account seen on both sides, receiving deposits and paying gift payouts or refunds.
    // One relabelled entry gives an account one side, never both, so it cannot make the role it is then judged by.
    const receives = new Set(session.transactions.filter((t) => t.kind === 'gift-funding' && t.status === 'confirmed').map((t) => t.destination));
    const pays = new Set(session.transactions.filter((t) => ['gift-payout', 'refund'].includes(t.kind) && t.status === 'confirmed').map(payer));
    distribution = new Set([...receives].filter((key) => pays.has(key)));
    basis = 'inferred: it receives deposits and pays gift payouts or refunds';
  }
  const deposited = new Map();
  const refunded = new Map();
  const add = (map, key, stroops) => map.set(key, (map.get(key) ?? 0n) + BigInt(stroops ?? 0));
  for (const t of session.transactions.filter((x) => x.status === 'confirmed')) {
    if (t.kind === 'gift-funding' && distribution.has(t.destination)) add(deposited, payer(t), t.amountStroops);
    if (t.kind === 'refund') add(refunded, t.destination, t.amountStroops);
  }
  return { distribution, basis, deposited, refunded };
}

/**
 * Who may pay whom under each kind. A deposit (gift-funding) is paid into the
 * account that receives deposits, by a host. A refund goes from that account to
 * a host that deposited, never more in all than it deposited. A gift payout is
 * paid by that account and never to it. A transfer or a return is signed by a
 * run-owned account other than that account and stays between run-owned
 * accounts. Anything else that account pays is a gift payout (whose gift must
 * be listed). Friendbot and setup entries have their own rules.
 */
export function kindProblems(t, { distribution, deposited, refunded, owned }, name = (key) => key) {
  if (!['payment', 'create_account', 'path_payment_strict_send'].includes(t.operation)) return [];
  const payer = t.opSource ?? t.source;
  const holder = [...distribution].map(name).join(', ') || 'none known: no file names it, and no account both receives deposits and pays gifts or refunds';
  const problems = [];
  if (t.kind === 'gift-payout') {
    if (!distribution.has(payer)) problems.push(`a gift payout must be paid by the account that receives deposits (${holder}), not by ${name(payer)}`);
    if (distribution.has(t.destination)) problems.push(`a gift payout never goes to the account that receives deposits (${name(t.destination)})`);
  } else if (t.kind === 'gift-funding') {
    if (!distribution.has(t.destination)) problems.push(`a deposit must be paid into the account that receives deposits (${holder}), not to ${name(t.destination)}`);
    if (distribution.has(payer)) problems.push(`a deposit must come from a host, not from ${name(payer)}, the account that receives deposits`);
  } else if (t.kind === 'refund') {
    if (!distribution.has(payer)) problems.push(`a refund must come from the account that receives deposits (${holder}), not from ${name(payer)}`);
    if (!deposited.has(t.destination)) problems.push(`a refund must go to a host that deposited; ${name(t.destination)} made no deposit`);
    else if ((refunded.get(t.destination) ?? 0n) > deposited.get(t.destination)) problems.push(`refunds to ${name(t.destination)} (${formatXlm(refunded.get(t.destination))}) exceed what it deposited (${formatXlm(deposited.get(t.destination))})`);
  } else if (t.kind === 'transfer' || t.kind === 'return') {
    if (!owned.has(payer) || distribution.has(payer)) problems.push(`a ${t.kind} must be signed by a run-owned account other than the account that receives deposits, not by ${name(payer)}`);
    if (!owned.has(t.destination)) problems.push(`a ${t.kind} must stay between run-owned accounts; ${name(t.destination)} is not one`);
  }
  if (distribution.has(payer) && !['gift-payout', 'refund'].includes(t.kind)) problems.push(`the account that receives deposits pays only gift payouts (with their gift listed) and refunds; this ${t.kind} entry from ${name(payer)} is neither`);
  return problems;
}

/** One row of the transaction table, from the ledger's own records when they were read. */
export function rowOf(entry, ledger, verified, name) {
  const op = ledger?.operations?.[entry.opIndex ?? 0];
  const record = ledger?.record ?? null;
  let amount = amountOf(entry.amountStroops ?? 0, entry.operation === 'path_payment_strict_send' ? 'native' : entry.asset ?? 'native');
  if (op?.type === 'path_payment_strict_send') amount = `${amountOf(toStroops(op.source_amount))} -> ${amountOf(toStroops(op.amount), assetKeyOf(op))}`;
  if (op?.type === 'change_trust') amount = `trustline ${op.asset_code}`;
  return {
    label: entry.label,
    kind: entry.kind,
    file: entry.file ?? '',
    hash: entry.hash,
    ledger: ledger?.record?.ledger ?? entry.ledger ?? null,
    status: entry.status,
    operation: op?.type ?? entry.operation,
    amount,
    feeStroops: ledger?.record ? String(ledger.record.fee_charged) : entry.feeCharged ?? null,
    sender: senderText(entry, name),
    recipient: name(entry.destination),
    operationSource: op ? op.source_account ?? record?.source_account ?? null : null,
    transactionSource: record?.source_account ?? null,
    feePayer: record ? record.fee_account ?? record.source_account : null,
    verified,
  };
}

/**
 * Audits a session: { snapshot?, evidences: [{ name, record }] } with records
 * in run-evidence shape. Resolves { ok, checks, totals, transactions, accounts, gifts }.
 */
export async function auditSession({ snapshot = null, evidences }, { client: given }) {
  const client = given.cached ? given : Object.assign(cachedClient(given), { cached: true });
  const session = mergeSession({ snapshot, evidences });
  const checks = [];
  const add = (status, id, detail) => checks.push({ status, id, detail });
  const owned = new Set(session.accounts.keys());
  // One unambiguous label per account (lib/account-labels.mjs); other names are listed in the accounts table.
  const name = (key) => session.labels.get(key)?.label ?? short(key);
  const known = session.usdcAssets;
  for (const problem of session.problems) add('FAIL', 'evidence', problem);
  for (const url of session.horizonUrls) if (url !== client.baseUrl) add('FAIL', 'horizon', `evidence written against ${url}, this audit reads ${client.baseUrl}`);
  if (session.modes.size > 1) add('FAIL', 'mode', `the files mix modes: ${[...session.modes].join(', ')}`);

  const listed = new Set(session.transactions.map((t) => t.hash));
  // The run's side: owned accounts, every sender (but a Friendbot entry's funder) and every receiver (but a trustline's issuer) the evidence names.
  // Every account that signs for the run (the source of any listed entry but a Friendbot creation) and every account
  // that receives a deposit (the distribution account) is reconciled like a named one: its whole history since the
  // start must be listed, so a guest left out of the evidence still shows in the history of the account that paid it.
  const { signers, fundingTargets } = runAccounts(session.transactions);
  const reconciled = new Set([...owned, ...signers, ...fundingTargets]);
  const runSide = new Set([
    ...reconciled,
    ...session.transactions.filter((t) => t.operation !== 'change_trust').map((t) => t.destination),
    ...session.gifts.map((g) => g.recipient),
  ].filter(Boolean));
  const kinds = { ...kindContext(session), owned };
  // Only one account may hold the role: a second one named distribution in any file would be an accepted gift payer.
  if (kinds.basis.startsWith('named') && kinds.distribution.size > 1) {
    const where = [...kinds.distribution].map((key) => `${short(key)} (${(session.labels.get(key)?.aliases ?? []).filter((a) => roleOf(a.name) === 'distribution').map((a) => `${a.name} in ${a.file}`).join(', ')})`);
    add('FAIL', 'distribution', `${kinds.distribution.size} accounts are named distribution: ${where.join('; ')}. A session has one distribution account; gift payouts from a second one are not accepted`);
  }
  const included = new Map(); // hash -> { entry, record, operations }
  const rows = [];
  for (const t of session.transactions) {
    if (!EVIDENCE_KINDS.includes(t.kind)) add('FAIL', 'kind', `${t.label}: unknown kind ${t.kind}`);
    if (NEVER_ON_LEDGER.includes(t.status)) {
      const found = await readTransaction(client, t.hash);
      if (found.record) add('FAIL', 'tx', `${t.label}: recorded as ${t.status} but it is on the ledger in ledger ${found.record.ledger}`);
      else add('PASS', 'tx', `${t.label}: ${t.status}, and not on the ledger`);
      rows.push(rowOf(t, null, !found.record, name));
      continue;
    }
    if (!SETTLED_ON_LEDGER.includes(t.status)) {
      add('FAIL', 'tx', `${t.label}: still ${t.status}; an unsettled transaction cannot pass`);
      rows.push(rowOf(t, null, false, name));
      continue;
    }
    const found = await readTransaction(client, t.hash);
    const problems = compareTransaction(found, {
      hash: t.hash,
      ledger: t.ledger,
      source: t.kind === 'friendbot' ? undefined : t.source,
      destination: t.destination,
      operation: t.operation,
      amountStroops: t.amountStroops,
      feeCharged: t.feeCharged,
      successful: t.status === 'confirmed',
      maxFee: t.signedByRunner ? t.maxFee : undefined,
      singleOperation: Boolean(t.signedByRunner),
      opIndex: t.opIndex,
      opSource: t.opSource,
      memo: t.memo,
      asset: t.asset ?? 'native',
      destMinStroops: t.destMinStroops,
      deliveredStroops: t.deliveredStroops,
      transactionSource: t.transactionSource,
      feePayer: t.feePayer,
    });
    if (found.record && t.signedByRunner && BigInt(found.record.fee_charged) > MAX_FEE_STROOPS) problems.push(`fee ${found.record.fee_charged} is above the 10,000 stroop cap`);
    if (t.kind === 'friendbot' && found.record && found.operations[t.opIndex ?? 0]?.funder !== t.source) problems.push('the Friendbot funder differs from the evidence');
    // Any other operation would be checked only for its hash, ledger, result and type: who paid whom, and how much, never.
    if (!DECODED_OPERATIONS.includes(t.operation)) problems.push(`the audit does not decode operations of type ${t.operation ?? '(none given)'}, so it cannot check who paid whom or how much: an entry must be a payment, an account creation or a strict-send path payment (or a trustline change as setup)`);
    // Who paid must be on record for anything that moves XLM: with neither field there is no sender to compare with the ledger.
    if (t.kind !== 'friendbot' && ['payment', 'create_account', 'path_payment_strict_send'].includes(t.operation) && !t.source && !t.opSource) problems.push('the evidence names no sender (neither source nor opSource)');
    problems.push(...setupProblems(t, found, runSide, name));
    problems.push(...kindProblems(t, kinds, name));
    if (t.operation === 'path_payment_strict_send' && t.kind !== 'gift-payout') problems.push('a path payment is accepted only as a gift payout');
    if (t.operation === 'change_trust' && t.kind !== 'setup') problems.push('a trustline change is accepted only as setup');
    if (problems.length) {
      add('FAIL', 'tx', `${t.label} (${t.hash.slice(0, 12)}...): ${problems.join('; ')}`);
      rows.push(rowOf(t, found, false, name));
      continue;
    }
    included.set(t.hash, { entry: t, ...found });
    rows.push(rowOf(t, found, true, name));
    const row = rows.at(-1);
    const payer = sourceAndFeeText(row, name);
    add('PASS', 'tx', `${t.label}: ${row.operation} ${row.amount} ${row.sender} to ${name(t.destination)}${payer === 'same as sender' ? '' : `; ${payer}`}, ${t.status} in ledger ${found.record.ledger}, fee ${found.record.fee_charged} stroops`);
  }

  // History since the session began: every transaction is listed, or is setup found on the ledger.
  const unexplained = new Map();
  const discovered = [];
  const startProofs = new Map();
  for (const key of reconciled) {
    const history = await historySince(client, key, session.startLedger);
    unexplained.set(key, []);
    for (const hash of history.hashes) {
      if (included.has(hash) || listed.has(hash)) continue;
      const found = await readTransaction(client, hash);
      const setup = classifySetup(found, key, runSide, known, name(key));
      if (!setup) {
        unexplained.get(key).push(hash);
        continue;
      }
      included.set(hash, { entry: setup, ...found });
      discovered.push(setup);
      rows.push(rowOf(setup, found, true, name));
      const payer = sourceAndFeeText(rows.at(-1), name);
      add('PASS', 'setup', `${setup.label} (found on the ledger, ledger ${found.record.ledger}, fee ${found.record.fee_charged} stroops${payer === 'same as sender' ? '' : `; ${payer}`})`);
    }
    // Not in the snapshot and no account at the start (assumed, or the evidence says so): prove it from the whole history.
    const mustProveNew = session.assumedNew.has(key) || (snapshot && session.notInSnapshot.has(key) && session.start.get(key) === null);
    if (mustProveNew && history.olderActivity) {
      add('FAIL', 'history', `${name(key)}: not in the snapshot, yet active before it; add it to the snapshot with --account`);
    } else if (mustProveNew) {
      startProofs.set(key, await proveNew(client, key, history, session.startLedger, included));
    }
  }
  for (const [key, proof] of startProofs) {
    if (!proof.ok) {
      add('FAIL', 'start', `${name(key)}: not in the snapshot, and its history does not show it new: ${proof.text}`);
      continue;
    }
    if (proof.kind === 'created-in-session') {
      const by = senderText(included.get(proof.creationHash)?.entry ?? { source: proof.funder }, name);
      proof.funderText = by;
      proof.text = `its whole history begins with its creation in ledger ${proof.creationLedger} (${proof.creationHash.slice(0, 12)}..., ${amountOf(proof.startingBalanceStroops)} from ${by})${proof.sequenceLedger === null ? '' : ', and its sequence number starts at that ledger'}`;
    }
    add('PASS', 'start', `${name(key)}: not in the snapshot; no account at ledger ${session.startLedger}: ${proof.text}`);
  }
  for (const [key, hashes] of unexplained) {
    const who = owned.has(key) ? name(key) : `${name(key)} (${fundingTargets.has(key) ? 'receives the deposits' : 'signs for the run'}, named in no accounts map)`;
    if (hashes.length) add('FAIL', 'history', `${who}: ${hashes.length} transaction(s) since ledger ${session.startLedger} that no evidence lists and that are not setup: ${hashes.map((h) => h.slice(0, 12) + '...').join(', ')}`);
    else add('PASS', 'history', `${who}: every transaction since ledger ${session.startLedger} is explained`);
  }

  // Balance effects come from the ledger's own operation records, never from the evidence.
  const deltas = new Map([...owned].map((key) => [key, new Map()]));
  const fees = new Map([...owned].map((key) => [key, 0n]));
  const sent = new Map([...owned].map((key) => [key, 0]));
  const created = new Set();
  const totals = Object.fromEntries(EVIDENCE_KINDS.map((kind) => [kind, { count: 0, stroops: 0n }]));
  const bump = (key, asset, delta) => deltas.get(key).set(asset, (deltas.get(key).get(asset) ?? 0n) + delta);
  for (const { entry, record, operations } of included.values()) {
    const payer = record.fee_account ?? record.source_account;
    if (owned.has(payer)) fees.set(payer, fees.get(payer) + BigInt(record.fee_charged));
    if (owned.has(record.source_account)) sent.set(record.source_account, sent.get(record.source_account) + 1);
    if (entry.status === 'confirmed' && totals[entry.kind]) {
      totals[entry.kind].count += 1;
      totals[entry.kind].stroops += BigInt(entry.amountStroops ?? 0);
    }
    if (!record.successful) continue;
    for (const op of operations) {
      const effects = balanceEffects(op, known);
      if (!effects) {
        if (accountsOf(op).some((key) => owned.has(key))) add('FAIL', 'balance', `${entry.label}: a ${op.type} operation touches a run-owned account; the audit cannot reconcile it`);
        continue;
      }
      for (const [key, asset, delta] of effects) if (owned.has(key)) bump(key, asset, delta);
      if (op.type === 'create_account' && owned.has(op.account)) created.add(op.account);
    }
  }

  // Every run-owned account's XLM balance before and after each evidence file's transactions, replayed in ledger order.
  const fileBalances = balancesAroundFiles({ included, owned, start: session.start, known });

  const { baseReserveStroops } = await latestLedger(client);
  const accounts = [];
  for (const key of owned) {
    const role = name(key);
    const start = session.start.get(key);
    if (start === undefined) {
      add('FAIL', 'balance', `${role}: no starting balance (give the audit a --snapshot)`);
      continue;
    }
    const account = await accountState(client, key);
    const nativeDelta = deltas.get(key).get('native') ?? 0n;
    const expected = BigInt(start ?? 0) + nativeDelta - fees.get(key);
    const actual = account ? toStroops(account.balances.find((b) => b.asset_type === 'native').balance) : null;
    const startKnownFrom = !snapshot || session.notInSnapshot.has(key) ? (startProofs.has(key) ? 'ledger history' : 'evidence') : 'snapshot';
    const row = {
      name: role, publicKey: key, alsoCalled: session.labels.get(key)?.aliases ?? [], startKnownFrom, startProof: startProofs.get(key) ?? null,
      start, change: nativeDelta.toString(), fees: fees.get(key).toString(), expected: expected.toString(), actual: actual === null ? null : actual.toString(),
      sequence: account ? String(account.sequence) : null, createdInSession: created.has(key), trustlines: [],
    };
    accounts.push(row);
    if (start === null && account && !created.has(key)) add('FAIL', 'balance', `${role}: had no account at the start and exists now, but nothing explained creates it`);
    if (actual === null) {
      if (expected !== 0n || created.has(key)) add('FAIL', 'balance', `${role}: no account on the ledger, expected ${formatXlm(expected)}`);
      else add('PASS', 'balance', `${role}: no account at the start or now, and nothing touched it`);
      row.ok = !(expected !== 0n || created.has(key));
      continue;
    }
    const entries = 2n + BigInt(account.subentry_count ?? 0) + BigInt(account.num_sponsoring ?? 0) - BigInt(account.num_sponsored ?? 0);
    row.reserve = (entries * baseReserveStroops).toString();
    row.spendable = (actual - entries * baseReserveStroops).toString();
    const startText = start === null ? '0 (created in this session)' : formatXlm(BigInt(start));
    const arithmetic = `start ${startText} ${nativeDelta < 0n ? '-' : '+'} ${formatXlm(nativeDelta < 0n ? -nativeDelta : nativeDelta)} - fees ${formatXlm(fees.get(key))}`;
    row.ok = actual === expected && actual >= BigInt(row.reserve);
    if (actual !== expected) add('FAIL', 'balance', `${role}: ${formatXlm(actual)} on the ledger, expected ${formatXlm(expected)} = ${arithmetic}`);
    else add(row.ok ? 'PASS' : 'FAIL', 'balance', `${role}: ${formatXlm(actual)} = ${arithmetic}; reserve ${formatXlm(BigInt(row.reserve))}, spendable ${formatXlm(BigInt(row.spendable))}`);

    // Sequence: an account that existed at the start sends exactly as many transactions as are explained.
    if (session.startSequence.has(key)) {
      const moved = BigInt(account.sequence) - BigInt(session.startSequence.get(key));
      if (moved !== BigInt(sent.get(key))) add('FAIL', 'sequence', `${role}: sequence moved by ${moved}, explained transactions sent ${sent.get(key)}`);
      else if (moved > 0n) add('PASS', 'sequence', `${role}: sequence moved by ${moved}, one per explained transaction it sent`);
    }

    // Trustlines (USDC): start + delivered = the balance now.
    const startLines = session.trustStart.get(key) ?? {};
    const lineAssets = new Set([...Object.keys(startLines), ...[...deltas.get(key).keys()].filter((a) => a !== 'native')]);
    for (const asset of lineAssets) {
      const line = account.balances.find((b) => b.asset_type !== 'native' && `${b.asset_code}:${b.asset_issuer}` === asset);
      const lineActual = line ? toStroops(line.balance) : 0n;
      const lineExpected = BigInt(startLines[asset] ?? 0) + (deltas.get(key).get(asset) ?? 0n);
      row.trustlines.push({ asset, start: String(startLines[asset] ?? 0), expected: lineExpected.toString(), actual: lineActual.toString() });
      if (lineActual !== lineExpected) {
        row.ok = false;
        add('FAIL', 'balance', `${role}: ${amountOf(lineActual, asset)} on the ledger, expected ${amountOf(lineExpected, asset)}`);
      } else add('PASS', 'balance', `${role}: ${amountOf(lineActual, asset)} = start ${amountOf(startLines[asset] ?? 0, asset)} + delivered ${amountOf(deltas.get(key).get(asset) ?? 0n, asset)}`);
    }
    const end = session.single?.balancesEnd?.[key];
    if (end !== undefined && end !== null && String(end) !== String(actual)) add('FAIL', 'balance', `${role}: the evidence ends at ${end} stroops, the ledger holds ${actual}`);
  }

  // Exactly one confirmed payout per gift (or as many as it declares), across every file.
  const giftIds = new Set(session.gifts.map((g) => g.id));
  for (const t of session.transactions.filter((t) => t.kind === 'gift-payout' && !giftIds.has(t.giftId))) {
    add('FAIL', 'gift', `${t.label}: a payout for gift ${t.giftId}, which no evidence lists`);
  }
  const gifts = [];
  for (const gift of session.gifts) {
    const want = gift.expectedPayouts ?? 1;
    const payouts = session.transactions.filter((t) => t.kind === 'gift-payout' && t.giftId === gift.id && t.status === 'confirmed' && included.has(t.hash));
    const wrong = payouts.filter((t) => String(t.amountStroops) !== String(gift.amountStroops) || (gift.recipient && t.destination !== gift.recipient));
    const ok = payouts.length === want && !wrong.length;
    gifts.push({ id: gift.id, amountStroops: String(gift.amountStroops), recipient: gift.recipient ?? null, recipientLabel: gift.recipient ? name(gift.recipient) : null, expectedPayouts: want, confirmedPayouts: payouts.length, ok });
    if (payouts.length !== want) add('FAIL', 'gift', `gift ${gift.id}: ${payouts.length} confirmed payouts, exactly ${want} required`);
    else if (wrong.length) add('FAIL', 'gift', `gift ${gift.id}: the payout differs from the gift (amount or recipient)`);
    else add('PASS', 'gift', want ? `gift ${gift.id}: exactly one confirmed payout of ${amountOf(gift.amountStroops)} to ${name(payouts[0].destination)}` : `gift ${gift.id}: unpaid, as it must be`);
  }
  if (!gifts.length) add('PASS', 'gift', 'no gifts in this session (gift total 0 XLM)');

  return { ok: checks.every((c) => c.status !== 'FAIL'), checks, totals, transactions: rows, accounts, gifts, fileBalances, discovered, startLedger: session.startLedger, horizon: client.baseUrl };
}

/**
 * Each run-owned account's XLM balance before the first and after the last
 * transaction of each evidence file that touches it, replayed in ledger order
 * from the starting balances with the ledger's own effects and fees. Fills the
 * balances a file did not record (open-and-track on 2026-12-20 recorded none
 * for the distribution account). Other files' transactions may fall between a
 * file's first and last; "before" and "after" are around the file's own.
 * { file: { publicKey: { before (null: no account), after, first, last, transactions } } }.
 */
export function balancesAroundFiles({ included, owned, start, known = new Set() }) {
  const order = (x) => BigInt(x.record.paging_token ?? BigInt(x.record.ledger) << 32n);
  const items = [...included.values()].sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
  const balance = new Map();
  for (const key of owned) if (start.get(key) !== undefined) balance.set(key, start.get(key) === null ? null : BigInt(start.get(key)));
  const out = {};
  for (const { entry, record, operations } of items) {
    const delta = new Map();
    const bump = (key, d) => {
      if (owned.has(key)) delta.set(key, (delta.get(key) ?? 0n) + d);
    };
    bump(record.fee_account ?? record.source_account, -BigInt(record.fee_charged));
    if (record.successful) for (const op of operations) for (const [key, asset, d] of balanceEffects(op, known) ?? []) if (asset === 'native') bump(key, d);
    for (const [key, d] of delta) {
      if (!balance.has(key)) continue;
      const before = balance.get(key);
      const after = (before ?? 0n) + d;
      balance.set(key, after);
      for (const file of String(entry.file ?? '').split(', ').filter(Boolean)) {
        out[file] ??= {};
        const slot = out[file][key];
        if (!slot) out[file][key] = { before: before === null ? null : before.toString(), after: after.toString(), first: record.hash, last: record.hash, transactions: 1 };
        else Object.assign(slot, { after: after.toString(), last: record.hash, transactions: slot.transactions + 1 });
      }
    }
  }
  return out;
}

/** One evidence record on its own (no snapshot): the round trip, a runner run. */
export const auditRun = (evidence, { client }) => auditSession({ evidences: [{ name: evidence.adaptedFrom ?? 'evidence', record: evidence }] }, { client });

export function renderTotals(totals) {
  const gift = totals['gift-payout'];
  const lines = [`gifts paid: ${gift.count} payout(s), ${formatXlm(gift.stroops)} (setup, transfers, returns, deposits and refunds are not part of this total)`];
  for (const kind of ['friendbot', 'setup', 'transfer', 'return', 'gift-funding', 'refund']) {
    if (totals[kind].count) lines.push(`${kind}: ${totals[kind].count} transaction(s), ${formatXlm(totals[kind].stroops)}`);
  }
  return lines;
}

/** The record with one confirmed entry tampered: { label, amount, hash }. */
export function tamperedCopies(evidence) {
  const target = evidence.transactions.find((t) => t.signedByRunner && t.status === 'confirmed')
    ?? evidence.transactions.find((t) => t.kind === 'gift-payout' && t.status === 'confirmed')
    ?? evidence.transactions.find((t) => t.status === 'confirmed');
  if (!target) throw new Error('the evidence has no confirmed transaction to tamper with');
  const index = evidence.transactions.indexOf(target);
  const amount = structuredClone(evidence);
  amount.transactions[index].amountStroops = (BigInt(target.amountStroops) + 10_000_000n).toString();
  const hash = structuredClone(evidence);
  hash.transactions[index].hash = target.hash.slice(0, -1) + (target.hash.endsWith('0') ? '1' : '0');
  // Unlisted: one confirmed payment that is not a gift payout (a deposit, refund or transfer) left out, so only the
  // history, balance and sequence rules can catch it; never a Friendbot or setup entry, which the ledger alone explains.
  const gone = evidence.transactions.find((t) => t.status === 'confirmed' && ['payment', 'create_account', 'path_payment_strict_send'].includes(t.operation) && !['gift-payout', 'friendbot', 'setup'].includes(t.kind))
    ?? evidence.transactions.find((t) => t.status === 'confirmed' && t.kind === 'gift-payout');
  const unlisted = gone ? structuredClone(evidence) : null;
  if (unlisted) unlisted.transactions.splice(evidence.transactions.indexOf(gone), 1);
  return { label: target.label, amount, hash, unlisted, unlistedLabel: gone?.label ?? null };
}

/**
 * Controls built across the whole session, beyond one record's tampered copies:
 * - "relabelled" and "relabelled-<kind>": a gift payout that created an account,
 *   relabelled as a Friendbot creation, a transfer, a return, a refund or a
 *   deposit (gift-funding), its source still the payer and its gift dropped;
 * - "deposit-as-payout": a deposit relabelled as a gift payout to the account
 *   that receives deposits, with a made-up gift to match;
 * - "guest-removed": a guest left out of every file completely (its account,
 *   balances, transactions and gifts);
 * - "duplicate-after" and "duplicate-before": a second record of one transaction,
 *   in its own file, that names the wrong fee payer, read after and before the
 *   accurate one.
 * Each relabelling and the removal also name their file, to audit alone (no
 * snapshot) when that file passes alone untampered.
 * [{ which, what, evidences, alone: { original, changed } | null, written }]
 */
export function sessionControls({ snapshot = null, evidences }) {
  const inSnapshot = new Set(Object.values(snapshot?.accounts ?? {}).map((a) => a.publicKey));
  const controls = [];
  const isCreation = (t) => t.kind === 'gift-payout' && t.status === 'confirmed' && t.operation === 'create_account';
  const relabelAt = evidences.findIndex((e) => e.record.transactions.some(isCreation));
  if (relabelAt >= 0) {
    for (const kind of ['friendbot', 'transfer', 'return', 'refund', 'gift-funding']) {
      const original = evidences[relabelAt];
      const record = structuredClone(original.record);
      const t = record.transactions.find(isCreation);
      const as = kind === 'friendbot' ? 'a Friendbot creation' : kind === 'gift-funding' ? 'a deposit (gift-funding)' : `a ${kind}`;
      const what = `"${t.label}" relabelled as ${as} (source still ${short(t.source)}), its gift dropped`;
      record.gifts = (record.gifts ?? []).filter((g) => g.id !== t.giftId);
      delete t.giftId;
      Object.assign(t, { kind, label: `${t.label} [relabelled as ${kind} by the control]` });
      const changed = { name: original.name, record };
      controls.push({ which: kind === 'friendbot' ? 'relabelled' : `relabelled-${kind}`, what, evidences: evidences.map((e, i) => (i === relabelAt ? changed : e)), alone: { original, changed }, written: changed });
    }
  }
  // A deposit relabelled as a gift payout to the account that receives deposits, with a made-up gift to match.
  const isDeposit = (t) => t.kind === 'gift-funding' && t.status === 'confirmed';
  const depositAt = relabelAt >= 0 && evidences[relabelAt].record.transactions.some(isDeposit) ? relabelAt : evidences.findIndex((e) => e.record.transactions.some(isDeposit));
  if (depositAt >= 0) {
    const original = evidences[depositAt];
    const record = structuredClone(original.record);
    const t = record.transactions.find(isDeposit);
    const what = `"${t.label}" relabelled as a gift payout to ${short(t.destination)}, with a made-up gift`;
    Object.assign(t, { kind: 'gift-payout', giftId: 'control-made-up-gift', label: `${t.label} [relabelled as a gift payout by the control]` });
    record.gifts = [...(record.gifts ?? []), { id: 'control-made-up-gift', amountStroops: t.amountStroops, recipient: t.destination }];
    const changed = { name: original.name, record };
    controls.push({ which: 'deposit-as-payout', what, evidences: evidences.map((e, i) => (i === depositAt ? changed : e)), alone: { original, changed }, written: changed });
  }
  const paidGuest = (e) => e.record.transactions.find((t) => t.kind === 'gift-payout' && t.status === 'confirmed' && !inSnapshot.has(t.destination) && Object.values(e.record.accounts ?? {}).includes(t.destination));
  const guestAt = evidences.findIndex((e) => paidGuest(e));
  if (guestAt >= 0) {
    const key = paidGuest(evidences[guestAt]).destination;
    let dropped = 0;
    const without = (e) => {
      const record = structuredClone(e.record);
      record.accounts = Object.fromEntries(Object.entries(record.accounts ?? {}).filter(([, k]) => k !== key));
      for (const field of ['balancesStart', 'balancesEnd']) if (record[field]) delete record[field][key];
      const before = record.transactions.length;
      record.transactions = record.transactions.filter((t) => ![t.source, t.destination, t.opSource].includes(key));
      dropped += before - record.transactions.length;
      record.gifts = (record.gifts ?? []).filter((g) => g.recipient !== key);
      return { name: e.name, record };
    };
    const changedAll = evidences.map(without);
    controls.push({ which: 'guest-removed', what: `the guest ${short(key)} left out completely (account, balances, ${dropped} transaction(s), gifts)`, evidences: changedAll, alone: { original: evidences[guestAt], changed: changedAll[guestAt] }, written: changedAll[guestAt] });
  }
  const dupAt = evidences.findIndex((e) => e.record.transactions.some((t) => t.status === 'confirmed'));
  if (dupAt >= 0) {
    const source = evidences[dupAt];
    const t = source.record.transactions.find((x) => x.status === 'confirmed');
    const truePayer = t.feePayer ?? t.transactionSource ?? t.source;
    const wrong = [t.destination, t.source, ...Object.values(source.record.accounts ?? {})].find((k) => k && k !== truePayer);
    const duplicate = {
      name: source.name.replace(/\.json$/, '.duplicate.json'),
      record: { version: 1, kind: 'novagift-rehearsal-run', mode: source.record.mode, horizonUrl: source.record.horizonUrl, accounts: {}, gifts: [], transactions: [{ ...t, feePayer: wrong }] },
    };
    const what = (order) => `a second record of "${t.label}" naming ${short(wrong)} as fee payer, read ${order} the accurate one`;
    controls.push({ which: 'duplicate-after', what: what('after'), evidences: [...evidences, duplicate], alone: null, written: duplicate });
    controls.push({ which: 'duplicate-before', what: what('before'), evidences: [duplicate, ...evidences], alone: null, written: duplicate });
  }
  controls.push(...wrongPayerControls({ snapshot, evidences }));
  return controls;
}

/** The made-up hash of the rejected deposit the role-from-rejected control adds: never on any ledger. */
export const MADE_UP_HASH = 'deadbeef'.repeat(8);

/**
 * The two wrong-payer scenarios as controls. Each relabels a confirmed transfer
 * as a gift payout with a made-up gift:
 * - "payer-hidden": the sender left out and the distribution account named as
 *   the operation source, so only the ledger's own sender shows the real payer;
 * - "role-from-rejected": every name that makes an account the distribution
 *   account renamed, so the role must be inferred, plus a deposit recorded as
 *   rejected (made-up hash) aimed at the transfer's payer. Its untampered
 *   starting point (the names removed, nothing else) must pass first.
 * A control the evidence cannot build carries notRun (its reason); both may be
 * "not run" when the ledger cannot be read (mayNotRun), never a pass or a failure.
 */
function wrongPayerControls({ snapshot, evidences }) {
  const isTransfer = (t) => t.status === 'confirmed' && t.kind === 'transfer' && t.operation === 'payment';
  const transferAt = evidences.findIndex((e) => e.record.transactions.some(isTransfer));
  const hidden = { which: 'payer-hidden', what: 'a confirmed transfer relabelled as a gift payout, its sender left out and the distribution account named as operation source', alone: null, mayNotRun: true };
  const guessed = { which: 'role-from-rejected', what: 'the distribution names removed, a confirmed transfer relabelled as a gift payout and a rejected deposit aimed at its payer', alone: null, mayNotRun: true };
  if (transferAt < 0) return [{ ...hidden, notRun: 'no confirmed transfer in the evidence to relabel' }, { ...guessed, notRun: 'no confirmed transfer in the evidence to relabel' }];
  const relabel = (record, giftId) => {
    const t = record.transactions.find(isTransfer);
    Object.assign(t, { kind: 'gift-payout', giftId, label: `${t.label} [relabelled as a gift payout by the control]` });
    record.gifts = [...(record.gifts ?? []), { id: giftId, amountStroops: t.amountStroops, recipient: t.destination }];
    return t;
  };
  const controls = [];

  const named = [...mergeSession({ snapshot, evidences }).accounts].filter(([, names]) => names.some((n) => roleOf(n) === 'distribution')).map(([key]) => key);
  if (named.length !== 1) controls.push({ ...hidden, notRun: named.length ? 'more than one account is named distribution' : 'no account is named distribution' });
  else {
    const record = structuredClone(evidences[transferAt].record);
    const t = relabel(record, 'control-payer-hidden');
    const payer = t.source;
    delete t.source;
    delete t.transactionSource;
    delete t.feePayer;
    t.opSource = named[0];
    const changed = { name: evidences[transferAt].name, record };
    controls.push({ ...hidden, what: `${hidden.what} (the real payer is ${short(payer)})`, evidences: evidences.map((e, i) => (i === transferAt ? changed : e)), written: changed });
  }

  // The role must be inferred: rename every "distribution" name (the role is the name's last segment).
  const rename = (accounts) => {
    const taken = new Set(Object.keys(accounts));
    return Object.fromEntries(Object.entries(accounts).map(([n, value]) => {
      if (roleOf(n) !== 'distribution') return [n, value];
      let next = n.replace(/distribution$/, 'operator');
      while (taken.has(next)) next += '-renamed';
      taken.add(next);
      return [next, value];
    }));
  };
  const renamedSnapshot = snapshot ? { ...structuredClone(snapshot), accounts: rename(snapshot.accounts) } : null;
  const renamed = evidences.map((e) => ({ name: e.name, record: { ...structuredClone(e.record), accounts: rename(e.record.accounts ?? {}) } }));
  const tampered = structuredClone(renamed);
  const t = relabel(tampered[transferAt].record, 'control-role-from-rejected');
  tampered[transferAt].record.transactions.push({
    label: 'control: a deposit recorded as rejected, aimed at the payer', kind: 'gift-funding', hash: MADE_UP_HASH,
    source: t.destination, destination: t.source, operation: 'payment', amountStroops: '10000000', status: 'rejected',
  });
  controls.push({ ...guessed, what: `${guessed.what} (${short(t.source)})`, snapshot: renamedSnapshot, baseline: { snapshot: renamedSnapshot, evidences: renamed }, evidences: tampered, written: tampered[transferAt] });
  return controls;
}

/**
 * Runs one session control. It fails the audit only when its tampered copy
 * passes. It is "not run" when the evidence cannot build it (notRun), when its
 * untampered starting point does not pass, or, for a control that may not run,
 * when the ledger cannot be read (a rate-limit answer included): unknown, never
 * a pass and never a failure.
 * Resolves { result: 'fails' | 'passed' | 'not run', reason?, failures, alone, aloneFailures }.
 */
export async function runSessionControl(c, { snapshot, client }) {
  if (c.notRun) return { result: 'not run', reason: c.notRun, failures: [], alone: null, aloneFailures: [] };
  try {
    if (c.baseline) {
      const base = await auditSession({ snapshot: c.baseline.snapshot ?? snapshot, evidences: c.baseline.evidences }, { client });
      const first = base.checks.find((x) => x.status === 'FAIL');
      if (!base.ok) return { result: 'not run', reason: `its untampered starting point does not pass (${first.id}: ${first.detail})`, failures: [], alone: null, aloneFailures: [] };
    }
    const tampered = await auditSession({ snapshot: c.snapshot ?? snapshot, evidences: c.evidences }, { client });
    const failures = tampered.checks.filter((x) => x.status === 'FAIL');
    let alone = c.alone ? 'alone: not run (the file does not pass on its own untampered)' : 'alone: not applicable';
    let aloneOk = false;
    let aloneFailures = [];
    if (c.alone && (await auditSession({ evidences: [c.alone.original] }, { client })).ok) {
      const single = await auditSession({ evidences: [c.alone.changed] }, { client });
      aloneOk = single.ok;
      aloneFailures = single.checks.filter((x) => x.status === 'FAIL');
      alone = single.ok ? 'alone: PASSED, which is wrong' : `alone: fails as it must (${aloneFailures.length} FAIL)`;
    }
    return { result: tampered.ok || aloneOk ? 'passed' : 'fails', tamperedOk: tampered.ok, failures, alone, aloneFailures };
  } catch (error) {
    if (!c.mayNotRun) throw error;
    // Only a ledger read error is the ledger's; anything else is reported as what it is.
    const reason = isLedgerReadError(error) ? 'the ledger could not be read: ' + error.message : `the control stopped on an error, not on the ledger: ${error.name}: ${error.message}`;
    return { result: 'not run', reason, failures: [], alone: null, aloneFailures: [] };
  }
}

/** A Horizon read that failed (rate limit, request budget, unreachable, or an HTTP error from lib/ledger-read.mjs), as opposed to a programming error. */
function isLedgerReadError(error) {
  if (error instanceof RateLimited || error instanceof BudgetExhausted || error instanceof HorizonUnreachable) return true;
  if (['RateLimited', 'BudgetExhausted', 'HorizonUnreachable'].includes(error?.name)) return true;
  return /could not be read \(HTTP \d+\)/.test(error?.message ?? '');
}

const CONTROL_WORDS = {
  relabelled: 'payout relabelled as Friendbot setup',
  'relabelled-transfer': 'payout relabelled as a transfer',
  'relabelled-return': 'payout relabelled as a return',
  'relabelled-refund': 'payout relabelled as a refund',
  'relabelled-gift-funding': 'payout relabelled as a deposit',
  'deposit-as-payout': 'deposit relabelled as a gift payout',
  'guest-removed': 'guest left out',
  'duplicate-after': 'conflicting duplicate read second',
  'duplicate-before': 'conflicting duplicate read first',
  'payer-hidden': 'payer hidden behind the distribution account',
  'role-from-rejected': 'distribution role guessed from a rejected deposit',
};

/**
 * Every control of one audit run: the three tampered copies of one record
 * (amount, hash, a payment left out), then the session controls (or the
 * controls given, for a test). A control that passes fails the run. Resolves
 * { ok, control (the summary text), counts: { failed, notRun, passed } }.
 * log(line) prints a line; write(name, record) keeps a control copy.
 */
export async function runControls({ snapshot, evidences, client, controls = null, log = () => {}, write = () => null }) {
  let ok = true;
  const outcomes = [];
  const counts = { failed: 0, notRun: 0, passed: 0 };
  const index = evidences.findIndex((e) => e.record.transactions.some((t) => t.status === 'confirmed'));
  const copies = index >= 0 ? tamperedCopies(evidences[index].record) : {};
  for (const which of ['amount', 'hash', 'unlisted']) {
    if (!copies[which]) {
      counts.notRun += 1;
      log(`[audit] control: no ${which === 'unlisted' ? 'payment to leave out' : 'confirmed transaction to tamper with'}${index >= 0 ? ` in ${evidences[index].name}` : ''}; the ${which} control is not run`);
      outcomes.push(`${which === 'unlisted' ? 'unlisted payment' : `tampered ${which}`} not run`);
      continue;
    }
    const path = write(evidences[index].name.replace(/\.json$/, `.tampered-${which}.json`), copies[which]);
    const changed = evidences.map((e, i) => (i === index ? { name: e.name, record: copies[which] } : e));
    const tampered = await auditSession({ snapshot, evidences: changed }, { client });
    const failures = tampered.checks.filter((c) => c.status === 'FAIL');
    const what = which === 'unlisted' ? `"${copies.unlistedLabel}" left out` : `one ${which} changed in "${copies.label}"`;
    log(`[audit] control: ${what}${path ? ` (${basename(path)})` : ''}: ${tampered.ok ? 'PASSED, which is wrong' : `fails as it must (${failures.length} FAIL)`}`);
    for (const failure of failures) log('    ' + formatCheck(failure));
    outcomes.push(`${which === 'unlisted' ? 'unlisted payment' : `tampered ${which}`} ${tampered.ok ? 'PASSED (wrong)' : 'fails'}`);
    counts[tampered.ok ? 'passed' : 'failed'] += 1;
    if (tampered.ok) ok = false;
  }
  // Across the session: relabellings, a guest left out, conflicting duplicates and the wrong-payer scenarios; some also on their own file alone.
  for (const c of controls ?? sessionControls({ snapshot, evidences })) {
    const path = c.written ? write(c.written.name.replace(/(\.duplicate)?\.json$/, `.tampered-${c.which}.json`), c.written.record) : null;
    const outcome = await runSessionControl(c, { snapshot, client });
    const { failures, alone } = outcome;
    for (const failure of outcome.aloneFailures) log('    alone ' + formatCheck(failure));
    if (outcome.result === 'not run') log(`[audit] control: ${c.what}: not run (${outcome.reason})`);
    else log(`[audit] control: ${c.what}${path ? ` (${basename(path)})` : ''}: ${outcome.tamperedOk ? 'PASSED, which is wrong' : `fails as it must (${failures.length} FAIL)`}; ${alone}`);
    for (const failure of failures) log('    ' + formatCheck(failure));
    const words = CONTROL_WORDS[c.which] ?? c.which;
    if (outcome.result === 'not run') outcomes.push(`${words} not run`);
    else outcomes.push(`${words} ${outcome.result === 'passed' ? 'PASSED (wrong)' : 'fails'}${alone?.startsWith('alone: fails') ? ' (also alone)' : ''}`);
    counts[outcome.result === 'not run' ? 'notRun' : outcome.result === 'passed' ? 'passed' : 'failed'] += 1;
    if (outcome.result === 'passed') ok = false;
  }
  return { ok, control: outcomes.join(', '), counts };
}

/**
 * The audit's last line. A control that was not run is neither a pass nor a
 * failure: it never changes the exit code, but the line never claims that every
 * control failed when one did not run. controls: the counts, or null without --control.
 */
export function closingLine({ ok, controls }) {
  if (!ok) return '[audit] FAIL see the FAIL lines above';
  const base = '[audit] PASS every transaction, balance and gift matches the ledger';
  if (!controls) return base;
  if (controls.notRun === 0) return `${base}; all ${controls.failed} control copies failed as they must`;
  return `${base}; ${controls.failed} control copies failed as they must, ${controls.notRun} not run (neither a pass nor a failure)`;
}

/** Reads one evidence file in run-evidence shape, adapting a judged-journey file. */
export function loadEvidence(path) {
  const record = JSON.parse(readFileSync(path, 'utf8'));
  if (isRunEvidence(record)) return { name: basename(path), record };
  if (isJourneyEvidence(record)) return { name: basename(path), record: adaptJourneyEvidence(record, basename(path)) };
  throw new Error(`${basename(path)} is neither a run-evidence file nor a judged-journey evidence file`);
}

const cell = (value) => String(value ?? '').replace(/\|/g, '\\|');
const fmtStart = (v) => (v === null || v === undefined ? 'no account' : formatXlm(BigInt(v)));

/** "[note 1]" marks for every label note whose term appears in the text. */
function noteMarks(text, notes = []) {
  const marks = notes.map((n, i) => (termIn(text, n.term) ? ` [note ${i + 1}]` : '')).join('');
  return String(text ?? '') + marks;
}

function startText(a) {
  if (a.startKnownFrom === 'ledger history') return 'ledger history: ' + (a.startProof?.text ?? 'proved new');
  if (a.startKnownFrom === 'evidence') return 'the evidence (balancesStart)';
  return 'the snapshot';
}

export function renderMarkdown(report, { snapshotName, evidenceNames, requests, control, supersedes = [], setupSupplement = null, snapshotSupplement = null, labelNotes = [], relabelled = [] }) {
  const fails = report.checks.filter((c) => c.status === 'FAIL');
  const label = (key) => report.accounts.find((a) => a.publicKey === key)?.name ?? short(key);
  const fileRows = Object.entries(report.fileBalances ?? {}).flatMap(([file, byKey]) => Object.entries(byKey).map(([key, b]) => `| ${cell(file)} | ${cell(label(key))} | ${fmtStart(b.before)} | ${formatXlm(BigInt(b.after))} | ${b.transactions} |`));
  return [
    '# Rehearsal audit report',
    '',
    `Result: **${report.ok ? 'PASS' : 'FAIL'}** (${report.checks.length - fails.length} pass, ${fails.length} fail)${control ? `; control: ${control}` : ''}.`,
    `Horizon: ${report.horizon}. Session start: ledger ${report.startLedger}${snapshotName ? ` (snapshot ${snapshotName})` : ''}. Evidence: ${evidenceNames.join(', ')}. Horizon requests: ${requests}.`,
    ...(supersedes.length ? ['', `This report supersedes the earlier audit report(s) ${supersedes.join(', ')} (each with its .md). They are kept unchanged for the record; this report is the current one.`] : []),
    ...(setupSupplement ? ['', `Setup found on the ledger is also written to ${setupSupplement.file}, a supplement written after the run from the ledger; audited again with it as evidence (same Horizon reads): ${setupSupplement.reAudit.ok ? 'PASS' : 'FAIL'} (${setupSupplement.reAudit.pass} pass, ${setupSupplement.reAudit.fail} fail).`] : []),
    ...(snapshotSupplement ? ['', `Every account the snapshot does not hold is written to ${snapshotSupplement.file}, a supplement written after the run from the ledger, with the proof that it had no account at ledger ${report.startLedger}.`] : []),
    '',
    `Labels: every account has one label in this report. The Accounts table lists the other names the files give it. A Friendbot creation names Friendbot and the operation's source as the sender, and the transaction's source and fee payer in their own column.${labelNotes.length || relabelled.length ? ' Notes on labels are at the end.' : ''}`,
    '',
    ...(fails.length ? ['## Failures', '', ...fails.map((c) => `- ${c.id}: ${c.detail}`), ''] : []),
    '## Transactions',
    '',
    '| Label | Kind | Hash | Ledger | Operation | Amount | Fee (stroops) | Sender (operation source) | Transaction source and fee payer | Recipient | Verified | File |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...report.transactions.map((r) => `| ${cell(noteMarks(r.label, labelNotes))} | ${r.kind} | \`${r.hash}\` | ${r.ledger ?? '-'} | ${r.operation} | ${cell(r.amount)} | ${r.feeStroops ?? '-'} | ${cell(r.sender)} | ${cell(sourceAndFeeText(r, label))} | ${cell(r.recipient)} | ${r.verified ? 'yes' : 'NO'} | ${cell(r.file)} |`),
    '',
    '## Accounts: one label each',
    '',
    '| Label | Public key | Also called (file) | Starting balance known from |',
    '| --- | --- | --- | --- |',
    ...report.accounts.map((a) => `| ${cell(a.name)} | \`${a.publicKey}\` | ${cell(aliasText({ label: a.name, aliases: a.alsoCalled }) || '-')} | ${cell(startText(a))} |`),
    '',
    '## Balances (XLM): start + change - fees = expected; actual on the ledger',
    '',
    '| Account | Start | Change | Fees | Expected | Actual | Reserve | Spendable | Created in session | OK |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...report.accounts.map((a) => `| ${cell(a.name)} | ${fmtStart(a.start)} | ${formatXlm(BigInt(a.change))} | ${formatXlm(BigInt(a.fees))} | ${formatXlm(BigInt(a.expected))} | ${fmtStart(a.actual)} | ${a.reserve ? formatXlm(BigInt(a.reserve)) : '-'} | ${a.spendable ? formatXlm(BigInt(a.spendable)) : '-'} | ${a.createdInSession ? 'yes' : 'no'} | ${a.ok ? 'yes' : 'NO'} |`),
    ...report.accounts.flatMap((a) => a.trustlines.map((l) => `\n${cell(a.name)} ${code(l.asset)} trustline: start ${amountOf(l.start, l.asset)}, expected ${amountOf(l.expected, l.asset)}, actual ${amountOf(l.actual, l.asset)}`)),
    '',
    ...(fileRows.length ? [
      '## Balances around each evidence file (XLM, replayed from the ledger)',
      '',
      "Each run-owned account a file's transactions touch: its balance just before the first of them and just after the last, from the starting balances and the ledger's own effects and fees. Other files' transactions can fall in between.",
      '',
      '| File | Account | Before its first transaction | After its last transaction | Transactions |',
      '| --- | --- | --- | --- | --- |',
      ...fileRows,
      '',
    ] : []),
    '## Gifts',
    '',
    '| Gift | Amount | Recipient | Payouts required | Confirmed payouts | OK |',
    '| --- | --- | --- | --- | --- | --- |',
    ...report.gifts.map((g) => `| ${cell(noteMarks(g.id, labelNotes))} | ${amountOf(g.amountStroops)} | ${g.recipient ? cell(g.recipientLabel && g.recipientLabel !== short(g.recipient) ? `${g.recipientLabel} (${short(g.recipient)})` : short(g.recipient)) : '-'} | ${g.expectedPayouts} | ${g.confirmedPayouts} | ${g.ok ? 'yes' : 'NO'} |`),
    '',
    '## Totals',
    '',
    ...renderTotals(report.totals).map((line) => `- ${line}`),
    '',
    ...SCOPE,
    '',
    ...(labelNotes.length || relabelled.length ? [
      '## Notes on labels',
      '',
      ...labelNotes.map((n, i) => `${i + 1}. "${n.term}": ${n.note}`),
      ...relabelled.map((r, i) => `R${i + 1}. \`${r.hash.slice(0, 12)}...\`: the evidence file's label says "${r.original}"; this report says "${r.label}" instead${r.why ? `. ${r.why}` : ''}`),
      '',
    ] : []),
  ].join('\n');
}

/** What an audit establishes and what it does not: printed in every report. */
export const SCOPE = Object.freeze([
  '## What this audit establishes, and what it does not',
  '',
  'It establishes, from Horizon\'s own records:',
  '',
  '- every listed transaction is on the ledger as recorded (hash, ledger, result, sender, recipient, amount, asset, and the memo and fee where recorded), and its kind fits who paid whom: deposits into the account that receives them, from a host; gift payouts by that account and never to it; refunds from it to a host that deposited; transfers between run-owned accounts; anything else that account pays is a gift payout. That account is the one the snapshot or an accounts map names "distribution", or, when no file names it, the one that both receives confirmed deposits and pays confirmed gifts or refunds; every payment, account creation and path payment must name its sender, which is compared with the ledger\'s own; any other operation type is refused, since the audit could not check who paid whom; and only one account may be named distribution across the snapshot and the files;',
  '- every run-owned account, every account that signs for the run and the account that receives the deposits has each transaction since the session start listed, or it is setup the ledger itself explains (an account created by Friendbot from outside the run, or its own USDC trustline);',
  '- every run-owned account\'s balance now equals its start plus the ledger\'s own effects, minus fees, to the stroop, and its sequence number moved once for each transaction it sent;',
  '- each gift the evidence lists was paid exactly as often as it says (once, or never), to its recipient, for its amount; and, with --control, that each tampered control copy fails.',
  '',
  'It does not establish:',
  '',
  '- **a promised-gift list for the judged journeys.** For rig-testnet.json, rig-testnet-standard.json and rig-testnet-front-door.json the gifts are built from the payouts the journey recorded (scripts/rehearsal/lib/journey-evidence.mjs), so their exactly-once check has no independent list of promised gifts: a gift a journey promised but whose payout it never recorded would not show as unpaid. A payment that was made but not listed still fails the history check. The persona and open-and-track runs record their own gift ids, including gifts that must stay unpaid;',
  '- **which event or project a deposit belongs to.** The ledger shows the memo, amount and route; the link from a memo to an event is in NovaGift\'s database;',
  '- **signatures.** It reads Horizon\'s decoded records and does not decode envelopes or check signatures; "nothing sent" proves nothing was submitted, not that nothing was signed;',
  '- **a refund from a payout to a depositor.** A payment from the account that receives deposits to someone who also deposited, no larger than what they deposited, looks like a refund on the ledger;',
  '- **a Friendbot creation whose funder the evidence hides.** A creation counts as Friendbot setup only when its funder is outside the run; an evidence set with no snapshot that hides every other trace of the funder could still pass one;',
  '- **anything before the start without a snapshot.** Without a snapshot, starting balances come from the evidence files;',
  '- **two mislabelled entries that agree.** When no file names the distribution account, two confirmed entries that are both mislabelled (a payment to the host recorded as a deposit, and the host\'s own payment recorded as a gift payout) can still make the host count as that account.',
]);

const UNSAFE = [/\bS[A-Z2-7]{55}\b/, ...HOME_PATH_PATTERNS];

/** Earlier audit reports in these folders (audit-report-*.json), as paths relative to the report folder. */
export function earlierReports(dirs, reportDir) {
  const found = new Set();
  for (const dir of dirs) {
    if (!dir || !existsSync(dir)) continue;
    for (const name of readdirSync(dir)) if (/^audit-report-.*\.json$/.test(name)) found.add(relative(reportDir, join(dir, name)) || name);
  }
  return [...found].sort();
}

/** Writes the JSON and Markdown reports; refuses anything shaped like a secret key or a home-directory path. */
export function writeReports(report, dir, meta) {
  const { stamp = new Date().toISOString().replace(/[:.]/g, '-'), ...rest } = meta;
  const json = JSON.stringify({ kind: 'novagift-rehearsal-audit-report', generatedAt: new Date().toISOString(), ...rest, ...report }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n';
  const md = renderMarkdown(report, rest);
  for (const text of [json, md]) if (UNSAFE.some((re) => re.test(text))) throw new Error('refusing to write the report: it holds a secret-shaped value or a home-directory path');
  mkdirSync(dir, { recursive: true });
  const paths = { json: join(dir, `audit-report-${stamp}.json`), md: join(dir, `audit-report-${stamp}.md`) };
  writeFileSync(paths.json, json);
  writeFileSync(paths.md, md);
  return paths;
}

function printTables(report) {
  const label = (key) => report.accounts.find((a) => a.publicKey === key)?.name ?? short(key);
  console.log('\nTransactions');
  for (const r of report.transactions) {
    const payer = sourceAndFeeText(r, label);
    console.log(`  ${(r.verified ? '' : 'NOT VERIFIED ') + r.label}\n      ${r.hash}  ledger ${r.ledger ?? '-'}  ${r.operation} ${r.amount}  fee ${r.feeStroops ?? '-'}  ${r.sender} -> ${r.recipient}${payer === 'same as sender' ? '' : `  (${payer})`}`);
  }
  console.log('\nBalances (XLM): start + change - fees = expected | actual');
  for (const a of report.accounts) {
    console.log(`  ${a.ok ? 'ok  ' : 'BAD '} ${a.name}: ${fmtStart(a.start)} + (${formatXlm(BigInt(a.change))}) - ${formatXlm(BigInt(a.fees))} = ${formatXlm(BigInt(a.expected))} | ${fmtStart(a.actual)}${a.reserve ? `  reserve ${formatXlm(BigInt(a.reserve))}` : ''}${a.createdInSession ? '  created in this session' : ''}`);
  }
  console.log('');
}

/**
 * Reads a label-notes file: { kind: 'novagift-label-notes', notes: [{ term, note }],
 * relabel?: [{ hash, original, label, why? }] }. A relabel replaces the text
 * `original` with `label` in that transaction's label in what the tools write;
 * the evidence file itself is never changed, and the report lists every relabel.
 */
export function readLabelNotes(path) {
  const record = JSON.parse(readFileSync(path, 'utf8'));
  const text = (v) => typeof v === 'string' && v.length > 0;
  const okNotes = Array.isArray(record?.notes) && record.notes.every((n) => text(n.term) && text(n.note));
  const okRelabel = (record?.relabel ?? []).every((r) => /^[0-9a-f]{64}$/.test(r.hash ?? '') && text(r.original) && text(r.label));
  if (record?.kind !== 'novagift-label-notes' || !okNotes || !okRelabel) {
    throw new Error(`${basename(path)} is not a label-notes file ({ kind: 'novagift-label-notes', notes: [{ term, note }], relabel: [{ hash, original, label }] })`);
  }
  return { notes: record.notes.map(({ term, note }) => ({ term, note })), relabel: (record.relabel ?? []).map(({ hash, original, label, why }) => ({ hash, original, label, ...(why ? { why } : {}) })) };
}

/** Applies relabels to loaded evidence (in memory only); throws when a relabel's original text is not in its transaction's label. */
export function applyRelabel(evidences, relabel = []) {
  for (const fix of relabel) {
    const hits = evidences.flatMap((e) => e.record.transactions.filter((t) => t.hash === fix.hash));
    if (!hits.length) throw new Error(`relabel ${fix.hash.slice(0, 12)}...: no evidence lists that transaction`);
    for (const t of hits) {
      if (!t.label.includes(fix.original)) throw new Error(`relabel ${fix.hash.slice(0, 12)}...: the label "${t.label}" does not contain "${fix.original}"`);
      t.label = t.label.split(fix.original).join(fix.label);
    }
  }
  return evidences;
}

const positive = (value, what) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--${what} must be a positive number`);
  return n;
};

async function main() {
  const { values } = parseArgs({
    options: {
      evidence: { type: 'string', multiple: true },
      snapshot: { type: 'string' },
      control: { type: 'boolean', default: false },
      'report-dir': { type: 'string' },
      'confirm-testnet': { type: 'boolean', default: false },
      rate: { type: 'string' },
      budget: { type: 'string' },
      'setup-supplement': { type: 'string' },
      'snapshot-supplement': { type: 'string' },
      'label-notes': { type: 'string' },
    },
  });
  if (!values.evidence?.length) {
    console.error('Usage: audit.mjs [--snapshot <file>] --evidence <file> [--evidence <file>]... [--control] [--report-dir <dir>] [--confirm-testnet] [--rate N] [--budget N] [--setup-supplement <file>] [--snapshot-supplement <file>] [--label-notes <file>]');
    process.exit(2);
  }
  const snapshot = values.snapshot ? JSON.parse(readFileSync(values.snapshot, 'utf8')) : null;
  if (snapshot && snapshot.kind !== 'novagift-rehearsal-snapshot') throw new Error(`${basename(values.snapshot)} is not a snapshot file`);
  if (values['snapshot-supplement'] && !snapshot) throw new Error('--snapshot-supplement needs --snapshot');
  for (const flag of ['setup-supplement', 'snapshot-supplement']) if (values[flag] && existsSync(values[flag])) throw new Error(`${values[flag]} already exists; a supplement is never overwritten`);
  const { notes: labelNotes, relabel } = values['label-notes'] ? readLabelNotes(values['label-notes']) : { notes: [], relabel: [] };
  const evidences = applyRelabel(values.evidence.map(loadEvidence), relabel);
  const modes = new Set([snapshot?.mode, ...evidences.map((e) => e.record.mode)].filter(Boolean));
  if (modes.size !== 1) throw new Error(`the files must all be one mode, not: ${[...modes].join(', ') || 'none'}`);
  // ~2 reads per transaction and per account, cached across the control audits.
  const budget = values.budget ? positive(values.budget, 'budget') : 400;
  const rate = values.rate ? positive(values.rate, 'rate') : undefined;
  const target = await resolveTarget({ mode: [...modes][0], confirmTestnet: values['confirm-testnet'], budget, rate, patient: true });
  // Testnet's client is made at 2 a second; a slower pace or a smaller cap replaces it before any request.
  if (target.mode === 'testnet' && (rate || values.budget)) target.client = createHorizonClient({ baseUrl: target.client.baseUrl, ratePerSecond: rate ?? 2, budget });
  const client = Object.assign(cachedClient(target.client), { cached: true });
  console.log(`[audit] ${evidences.length} evidence file(s), ${evidences.reduce((n, e) => n + e.record.transactions.length, 0)} listed transaction(s)${snapshot ? `, snapshot at ledger ${snapshot.ledger.sequence}` : ''}; reading ${target.client.baseUrl}${rate ? ` at most ${rate} a second` : ''}, at most ${target.client.budget} requests`);
  const report = await auditSession({ snapshot, evidences }, { client });
  for (const check of report.checks) console.log(formatCheck(check));
  printTables(report);
  for (const line of renderTotals(report.totals)) console.log('  ' + line);
  let ok = report.ok;
  let control = null;
  let controlCounts = null;
  if (values.control) {
    const dir = join(ROOT, 'test-results', 'rehearsal', 'controls');
    const keep = (name, record) => {
      mkdirSync(dir, { recursive: true });
      const path = join(dir, name);
      writeFileSync(path, JSON.stringify(record, null, 2) + '\n');
      return path;
    };
    const controls = await runControls({ snapshot, evidences, client, log: (line) => console.log(line), write: keep });
    if (!controls.ok) ok = false;
    control = controls.control;
    controlCounts = controls.counts;
  }
  const dir = values['report-dir'] ?? dirname(values.evidence[0]);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportName = `audit-report-${stamp}.json`;
  const writtenAt = new Date().toISOString();
  let setupSupplement = null;
  if (values['setup-supplement']) {
    const record = buildSetupSupplement({ report, snapshot, evidences, auditReport: reportName, writtenAt });
    if (!record) console.log('[audit] no setup was found on the ledger; no setup supplement written');
    else {
      writeSupplement(values['setup-supplement'], record);
      const file = basename(values['setup-supplement']);
      for (const row of report.transactions) if (row.file === 'found on the ledger') row.file = `found on the ledger; listed in ${file} (supplement written after the run)`;
      const again = await auditSession({ snapshot, evidences: [...evidences, loadEvidence(values['setup-supplement'])] }, { client });
      const failed = again.checks.filter((c) => c.status === 'FAIL');
      for (const failure of failed) console.log('    ' + formatCheck(failure));
      setupSupplement = { file, reAudit: { ok: again.ok, pass: again.checks.length - failed.length, fail: failed.length } };
      console.log(`[audit] setup supplement: ${relative(ROOT, values['setup-supplement'])}; audited again with it: ${again.ok ? 'PASS' : 'FAIL'} (${failed.length} FAIL)`);
      if (!again.ok) ok = false;
    }
  }
  let snapshotSupplement = null;
  if (values['snapshot-supplement']) {
    const record = buildSnapshotSupplement({ report, snapshot, snapshotName: basename(values.snapshot), auditReport: reportName, writtenAt });
    writeSupplement(values['snapshot-supplement'], record);
    snapshotSupplement = { file: basename(values['snapshot-supplement']), accounts: Object.keys(record.accounts).length };
    console.log(`[audit] snapshot supplement: ${relative(ROOT, values['snapshot-supplement'])} (${snapshotSupplement.accounts} account(s) the snapshot does not hold)`);
  }
  const supersedes = earlierReports([dir, dirname(values.evidence[0])], dir);
  const paths = writeReports({ ...report, ok }, dir, {
    stamp,
    snapshotName: values.snapshot ? basename(values.snapshot) : null,
    evidenceNames: evidences.map((e) => e.name),
    requests: target.client.used,
    control,
    supersedes,
    setupSupplement,
    snapshotSupplement,
    labelNotes,
    relabelled: relabel,
  });
  console.log(`[audit] reports: ${relative(ROOT, paths.json)} and ${basename(paths.md)}${supersedes.length ? `; supersedes ${supersedes.join(', ')}` : ''}`);
  console.log(`[audit] Horizon requests used: ${target.client.used}`);
  console.log(closingLine({ ok, controls: controlCounts }));
  process.exitCode = ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[audit] FAIL ' + error.message);
    process.exitCode = 1;
  });
}
