#!/usr/bin/env node
// SDK control, not a NovaGift feature: NovaGift has no direct wallet-to-wallet
// send (its equivalent is a pair of reciprocal front-door gifts). This sends
// 1 XLM from roundTripA to roundTripB, verifies it on the ledger, then sends
// 1 XLM back and verifies that, all through the transaction runner.
//
//   RIG_PORT_OFFSET=5000 node scripts/rehearsal/round-trip.mjs --mode sim [--evidence <file>]
//   node scripts/rehearsal/round-trip.mjs --mode testnet --confirm-testnet [--evidence <file>]
// Sim: the sim-only wallets are created on first use and funded by the
// simulated Friendbot (GET <sim>/friendbot?addr=G...: a real signed
// create_account of 10,000 XLM from the sim's own funder). Testnet: the two
// accounts must already exist (scripts/rehearsal/wallets.mjs fund); this never calls Friendbot.
// Success: the last line is "[round-trip] PASS ..." and the exit code is 0.
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ROOT } from '../rig/lib/config.mjs';
import { formatXlm, toStroops, xlm } from '../rig/lib/horizon.mjs';
import { HorizonUnreachable, RateLimited } from './lib/horizon-client.mjs';
import { ALLOWED_AMOUNTS, MAX_FEE_STROOPS, MAX_RUN_TOTAL_STROOPS } from './lib/policy.mjs';
import { compareTransaction, latestLedger, readBalances, readTransaction } from './lib/ledger-read.mjs';
import { createRunEvidence, readRunEvidence, updateRunEvidence } from './lib/run-evidence.mjs';
import { createRunner, loadWallets, resolveTarget } from './tx-runner.mjs';

export const ROUND_TRIP_LABEL = 'SDK control: wallet round trip (NovaGift has no direct wallet-to-wallet send)';

const stamp = (date = new Date()) => date.toISOString().replace(/[:.]/g, '-');

export function defaultEvidencePath(mode, date = new Date()) {
  return mode === 'testnet'
    ? join(ROOT, 'docs', 'evidence', 'archive', date.toISOString().slice(0, 10), 'runs', `round-trip-testnet-${stamp(date)}.json`)
    : join(ROOT, 'test-results', 'rehearsal', `round-trip-sim-${stamp(date)}.json`);
}

/** Sim only: the simulated Friendbot creates a missing account; its transaction is recorded as setup. */
async function simFriendbot(client, evidencePath, role, publicKey) {
  const { status, body } = await client.get(`/friendbot?addr=${publicKey}`);
  if (status !== 200 || !body?.hash) throw new Error(`the simulated Friendbot did not fund ${role} (HTTP ${status})`);
  const { operations } = await readTransaction(client, body.hash);
  const op = operations[0];
  updateRunEvidence(evidencePath, (record) => record.transactions.push({
    label: `setup: simulated Friendbot creates ${role}`,
    kind: 'friendbot',
    signedByRunner: false,
    hash: body.hash,
    source: body.source_account,
    destination: publicKey,
    destinationRole: role,
    operation: 'create_account',
    asset: 'native',
    amountStroops: toStroops(op.starting_balance).toString(),
    status: 'confirmed',
    ledger: body.ledger,
    feeCharged: String(body.fee_charged),
    successful: true,
  }));
}

/**
 * What a confirmed payment has to show, read again until all of it is there: the transaction, its operation and both
 * balances. Horizon may show them a moment apart. For a minute at most, and only reading: nothing is ever paid again to
 * repair a view. What is missing yet (no record, no operation, a balance as it was) is waited for; anything else is a
 * conflict and fails at once. Returns the balances.
 */
async function settledLeg({ client, entry, fromKey, toKey, before, names, limitMs = 60_000, pollMs = 1500, sleep = pause, now = Date.now }) {
  const until = now() + limitMs;
  let recorded = false;
  for (;;) {
    const missing = [];
    const problems = [];
    if (!recorded) {
      const seen = await readTransaction(client, entry.hash);
      if (!seen.record) missing.push('the transaction is not on the ledger (Horizon answered 404)');
      else if (seen.record.successful && !seen.operations.length) missing.push('its operation is missing');
      else {
        problems.push(...compareTransaction(seen, {
          hash: entry.hash, ledger: entry.ledger, source: fromKey, destination: toKey, operation: 'payment',
          amountStroops: xlm(1), feeCharged: entry.feeCharged, successful: true, maxFee: MAX_FEE_STROOPS, singleOperation: true,
        }));
        recorded = true;
      }
    }
    const after = await readBalances(client, [fromKey, toKey]);
    const moved = (key, want, text) => {
      if (after[key] === null) return missing.push(`${text}: no account in this answer`);
      const by = BigInt(after[key]) - BigInt(before[key]);
      if (by === want) return null;
      return (by === 0n ? missing : problems).push(text + ` by ${by} stroops, not ${want}`);
    };
    moved(fromKey, -(xlm(1) + BigInt(entry.feeCharged)), `${names.from} moved`);
    moved(toKey, xlm(1), `${names.to} moved`);
    if (problems.length) throw new Error(`${entry.label} does not match the ledger: ${problems.join('; ')}`);
    if (!missing.length) return after;
    if (now() >= until) throw new Error(`${entry.label} is confirmed and still not all to be seen after ${limitMs / 1000} s of reading: ${missing.join('; ')}`);
    await sleep(pollMs);
  }
}

/** Pays one leg, then checks the ledger record and both balances moved by exactly the amount (and the fee). Returns the balances after it, from which the next leg counts. */
async function leg({ runner, client, mode, from, to, wallets, kind, label, log, before, settleOptions }) {
  const fromKey = wallets.keyOf(from);
  const toKey = wallets.keyOf(to);
  let entry = await runner.pay({ from, to, amount: '1', kind, label });
  // On Testnet nothing is sent again to repair a run: a payment that did not happen ends it.
  if (entry.status === 'not-applied' && mode === 'sim') {
    // Proven dead on the ledger (expired, hash and sequence absent): one new transaction is allowed.
    log(`${label}: the first transaction was proven not applied; building one new transaction`);
    entry = await runner.pay({ from, to, amount: '1', kind, label: label + ' (after a proven non-application)' });
  }
  if (entry.status !== 'confirmed') throw new Error(`${label}: ${entry.status}${entry.resultCodes ? ' ' + JSON.stringify(entry.resultCodes) : ''}`);
  const after = await settledLeg({ client, entry, fromKey, toKey, before, names: { from, to }, ...settleOptions });
  log(`${label}: confirmed in ledger ${entry.ledger}, fee ${entry.feeCharged} stroops, ${entry.hash}; ledger record and both balances verified`);
  return after;
}

export async function runRoundTrip({ target, wallets, evidencePath, log = () => {}, runnerOptions = {}, settleOptions = {} }) {
  const { client, mode, networkPassphrase } = target;
  const accounts = { roundTripA: wallets.keyOf('roundTripA'), roundTripB: wallets.keyOf('roundTripB') };
  const start = await latestLedger(client);
  createRunEvidence(evidencePath, {
    runId: `round-trip-${mode}-${stamp()}`,
    label: ROUND_TRIP_LABEL,
    mode,
    networkPassphrase,
    horizonUrl: client.baseUrl,
    startLedger: start.sequence,
    limits: {
      allowedAmountsStroops: ALLOWED_AMOUNTS.map(String),
      maxFeeStroops: MAX_FEE_STROOPS.toString(),
      maxRunTotalStroops: MAX_RUN_TOTAL_STROOPS.toString(),
    },
    accounts,
    balancesStart: await readBalances(client, Object.values(accounts)),
  });
  for (const [role, key] of Object.entries(accounts)) {
    if (readRunEvidence(evidencePath).balancesStart[key] !== null) continue;
    if (mode !== 'sim') throw new Error(`${role} has no account on Testnet; fund it with scripts/rehearsal/wallets.mjs fund --confirm-testnet first`);
    await simFriendbot(client, evidencePath, role, key);
    log(`${role} ${key} created by the simulated Friendbot`);
  }
  const runner = await createRunner({ ...target, wallets, evidencePath, log, ...runnerOptions });
  let balancesEnd = null;
  let silent = false;
  try {
    const before = await readBalances(client, Object.values(accounts));
    const between = await leg({ runner, client, mode, wallets, from: 'roundTripA', to: 'roundTripB', kind: 'transfer', label: 'round trip 1: A sends 1 XLM to B', log, before, settleOptions });
    balancesEnd = await leg({ runner, client, mode, wallets, from: 'roundTripB', to: 'roundTripA', kind: 'return', label: 'round trip 2: B sends 1 XLM back to A', log, before: between, settleOptions });
  } catch (error) {
    silent = error instanceof RateLimited || error instanceof HorizonUnreachable;
    throw error;
  } finally {
    runner.close();
    // After a refusal the ledger is asked nothing more, not even for the balances of the end.
    if (!balancesEnd && !silent) balancesEnd = await readBalances(client, Object.values(accounts));
    updateRunEvidence(evidencePath, (record) => Object.assign(record, { balancesEnd, finishedAt: new Date().toISOString(), horizonRequests: client.used }));
  }
  return readRunEvidence(evidencePath);
}

async function main() {
  const { values } = parseArgs({
    options: { mode: { type: 'string', default: 'sim' }, evidence: { type: 'string' }, 'confirm-testnet': { type: 'boolean', default: false } },
  });
  const target = await resolveTarget({ mode: values.mode, confirmTestnet: values['confirm-testnet'] });
  const evidencePath = values.evidence ?? defaultEvidencePath(target.mode);
  console.log(`[round-trip] ${ROUND_TRIP_LABEL}; ${target.mode} at ${target.client.baseUrl}`);
  const record = await runRoundTrip({ target, wallets: loadWallets(target), evidencePath, log: (line) => console.log('[round-trip] ' + line) });
  const fees = record.transactions.filter((t) => t.signedByRunner).reduce((sum, t) => sum + BigInt(t.feeCharged ?? 0), 0n);
  console.log(`[round-trip] evidence: ${evidencePath.replace(ROOT + '/', '')} (${target.client.used} Horizon requests)`);
  console.log(`[round-trip] PASS 1 XLM A to B and 1 XLM B to A, both confirmed and verified on the ledger; fees ${formatXlm(fees)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[round-trip] FAIL ' + error.message);
    process.exitCode = 1;
  });
}
