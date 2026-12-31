#!/usr/bin/env node
// The rehearsal's transaction runner: the only code in the rehearsal that signs
// and submits a Stellar transaction outside NovaGift itself.
//
//   node scripts/rehearsal/tx-runner.mjs pay --mode sim --evidence <file> --from roundTripA --to roundTripB --amount 1 [--create]
//   node scripts/rehearsal/tx-runner.mjs pay --mode testnet --confirm-testnet ...
//   node scripts/rehearsal/tx-runner.mjs resume --mode sim --evidence <file>
// Sim mode needs RIG_PORT_OFFSET (never 0) and talks to that rig's simulated Horizon.
//
// For every transaction it: builds it, encodes it, decodes the encoded envelope
// and runs the policy (lib/policy.mjs) on what was decoded, signs that decoded
// object, writes the entry to the run's evidence (no envelope) and only then
// submits once. No answer, a timeout, a 5xx or a 429 means "unknown": the
// outcome is reconciled against the ledger by hash and by the source account's
// sequence before anything else happens. A replacement is never sent blindly;
// a lost transaction only counts as not applied once a ledger has closed after
// its last valid moment with neither its hash nor its sequence on the ledger.
// Secrets are read from .rig/ by this process only and never printed.
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Account, Asset, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { TESTNET_HORIZON, TESTNET_PASSPHRASE, loopbackUrl, portOffset, rigPorts } from '../rig/lib/config.mjs';
import { formatXlm, toStroops } from '../rig/lib/horizon.mjs';
import { createHorizonClient } from './lib/horizon-client.mjs';
import { Refused, checkNetwork, checkTransaction, MAX_VALIDITY_SECONDS } from './lib/policy.mjs';
import { readBalances, latestLedger } from './lib/ledger-read.mjs';
import { RUNNER_KINDS, UNSETTLED_STATUSES, committedStroops, createRunEvidence, lockRun, readRunEvidence, updateRunEvidence } from './lib/run-evidence.mjs';
import { loadTestnetWalletSet, loadOrCreateSimWalletSet, simWalletsPath } from './lib/wallet-set.mjs';

export class UncertainSettlement extends Error {}

const BASE_FEE = '100';
const DEFAULT_VALIDITY_SECONDS = 120;

/** Seconds since the epoch on the ledger's clock (Testnet) or this machine's (the sim shares it). */
async function ledgerSeconds(client, timeSource, nowMs) {
  if (timeSource === 'local') return Math.floor(nowMs() / 1000);
  const { status, body } = await client.get('/ledgers?order=desc&limit=1');
  const closedAt = status === 200 ? body?._embedded?.records?.[0]?.closed_at : null;
  return closedAt ? Math.floor(Date.parse(closedAt) / 1000) : null;
}

/**
 * Settles a transaction whose submission gave no definite answer. Reads only.
 * Resolves { status: confirmed | failed, record } when its hash is on the ledger,
 * { status: 'conflict' } when its sequence was used by another transaction,
 * { status: 'not-applied' } once it can no longer be applied, else { status: 'unknown' }.
 */
export async function reconcile({ client, hash, source, sequence, maxTime, timeSource = 'ledger', graceSeconds = 10, pollMs = 5000, maxPolls = 120, sleep, nowMs = () => Date.now() }) {
  const byHash = async () => {
    const { status, body } = await client.get(`/transactions/${hash}`);
    if (status === 200 && body?.hash === hash) return { status: body.successful ? 'confirmed' : 'failed', record: body };
    return null;
  };
  for (let poll = 0; poll < maxPolls; poll += 1) {
    const found = await byHash();
    if (found) return found;
    const account = await client.get(`/accounts/${source}`);
    if (account.status === 200 && BigInt(account.body.sequence) >= BigInt(sequence)) {
      // The sequence is used. Ours, if the hash shows up now; otherwise something else used it.
      return (await byHash()) ?? { status: 'conflict' };
    }
    const seconds = await ledgerSeconds(client, timeSource, nowMs);
    if (seconds !== null && seconds > Number(maxTime) + graceSeconds) {
      return (await byHash()) ?? { status: 'not-applied' };
    }
    await sleep(pollMs);
  }
  return { status: 'unknown' };
}

const resultCode = (body) => body?.extras?.result_codes ?? null;

/**
 * Creates a runner bound to one run's evidence file. Before it returns, it
 * checks the network and reconciles every entry an earlier runner left unsettled.
 */
export async function createRunner({
  mode,
  networkPassphrase,
  client,
  wallets,
  evidencePath,
  validitySeconds = DEFAULT_VALIDITY_SECONDS,
  timeSource = mode === 'sim' ? 'local' : 'ledger',
  reconcileOptions = {},
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  nowMs = () => Date.now(),
  log = () => {},
}) {
  checkNetwork({ mode, networkPassphrase, horizonUrl: client.baseUrl });
  if (validitySeconds > MAX_VALIDITY_SECONDS) throw new Error(`validitySeconds may be at most ${MAX_VALIDITY_SECONDS}`);
  const root = await client.get('/');
  if (root.status !== 200 || root.body?.network_passphrase !== networkPassphrase) {
    throw new Refused('network', 'Horizon does not report the expected network passphrase');
  }
  const lock = lockRun(evidencePath);
  const settleOptions = { client, timeSource, sleep, nowMs, ...reconcileOptions };

  function settle(entry, outcome) {
    return updateRunEvidence(evidencePath, (record) => {
      const target = record.transactions.find((t) => t.hash === entry.hash);
      Object.assign(target, outcome, { settledAt: new Date(nowMs()).toISOString() });
      return { ...target };
    });
  }

  const fromRecord = (record) => ({ ledger: record.ledger, feeCharged: String(record.fee_charged), successful: record.successful });

  async function reconcileEntry(entry) {
    log(`reconciling ${entry.label} (${entry.hash.slice(0, 12)}...) against the ledger`);
    const outcome = await reconcile({ ...settleOptions, hash: entry.hash, source: entry.source, sequence: entry.sourceSequence, maxTime: entry.maxTime });
    return settle(entry, { status: outcome.status, ...(outcome.record ? fromRecord(outcome.record) : {}) });
  }

  // Anything an earlier runner left unsettled is settled before anything new is signed.
  try {
    for (const entry of readRunEvidence(evidencePath).transactions.filter((t) => t.signedByRunner && UNSETTLED_STATUSES.includes(t.status))) {
      const settled = await reconcileEntry(entry);
      if (['unknown', 'conflict'].includes(settled.status)) {
        throw new UncertainSettlement(`${settled.label} is still ${settled.status} after reconciliation; stopping this path`);
      }
    }
  } catch (error) {
    lock.release();
    throw error;
  }

  const resolveKey = (who) => (who.startsWith('G') && who.length === 56 ? who : wallets.keyOf(who));

  /**
   * Signs and submits one payment or account creation. Resolves the settled
   * evidence entry (status confirmed, failed, rejected or not-applied); throws
   * Refused before signing, or UncertainSettlement when the outcome stays unknown.
   */
  async function pay({ from, to, amount, create = false, label, kind = 'transfer', memo }) {
    if (!RUNNER_KINDS.includes(kind)) throw new Error(`kind must be one of ${RUNNER_KINDS.join(', ')}`);
    const open = readRunEvidence(evidencePath).transactions.find((t) => t.signedByRunner && [...UNSETTLED_STATUSES, 'conflict'].includes(t.status));
    if (open) throw new UncertainSettlement(`${open.label} is ${open.status}; nothing new is signed until it is settled`);
    const source = resolveKey(from);
    const destination = resolveKey(to);
    const account = await client.get(`/accounts/${source}`);
    if (account.status !== 200) throw new Error(`source account ${source} could not be read (HTTP ${account.status})`);
    const builder = new TransactionBuilder(new Account(source, account.body.sequence), { fee: BASE_FEE, networkPassphrase });
    builder.addOperation(create
      ? Operation.createAccount({ destination, startingBalance: String(amount) })
      : Operation.payment({ destination, asset: Asset.native(), amount: String(amount) }));
    if (memo) builder.addMemo(Memo.text(memo));
    const built = builder.setTimeout(validitySeconds).build();

    // Decode the exact bytes that will be signed and check those, not the request.
    const envelope = built.toEnvelope().toXDR('base64');
    const tx = TransactionBuilder.fromXDR(envelope, networkPassphrase);
    const record = readRunEvidence(evidencePath);
    const checked = checkTransaction(tx, {
      mode,
      networkPassphrase,
      horizonUrl: client.baseUrl,
      roleOf: wallets.roleOf,
      committedStroops: committedStroops(record),
      nowSeconds: Math.floor(nowMs() / 1000),
    });
    tx.sign(wallets.signerFor(tx.source));
    const hash = tx.hash().toString('hex');
    const entry = {
      label: label ?? `${checked.sourceRole} to ${checked.destinationRole}`,
      kind,
      signedByRunner: true,
      hash,
      source,
      sourceRole: checked.sourceRole,
      sourceSequence: checked.sequence,
      destination,
      destinationRole: checked.destinationRole,
      operation: checked.operation,
      asset: 'native',
      amountStroops: checked.amountStroops.toString(),
      maxFee: checked.feeStroops.toString(),
      maxTime: checked.maxTime,
      status: 'signed',
      signedAt: new Date(nowMs()).toISOString(),
    };
    updateRunEvidence(evidencePath, (r) => r.transactions.push(entry));
    log(`signed ${entry.label}: ${checked.operation} ${formatXlm(checked.amountStroops)} (${hash.slice(0, 12)}...)`);

    const answer = await client.submit(tx.toEnvelope().toXDR('base64'));
    let settled;
    if (answer.status === 200 && answer.body?.hash === hash) {
      settled = settle(entry, { status: answer.body.successful ? 'confirmed' : 'failed', ...fromRecord(answer.body) });
    } else if (answer.status === 400) {
      // A definite answer. tx_failed is in the ledger (fee charged); anything else never entered it. Read to be sure.
      const onLedger = await client.get(`/transactions/${hash}`);
      settled = onLedger.status === 200
        ? settle(entry, { status: onLedger.body.successful ? 'confirmed' : 'failed', ...fromRecord(onLedger.body), resultCodes: resultCode(answer.body) })
        : settle(entry, { status: 'rejected', resultCodes: resultCode(answer.body) });
    } else {
      log(`no definite answer for ${entry.label} (${answer.lost ? 'lost: ' + answer.error : 'HTTP ' + answer.status}); reconciling, not resending`);
      updateRunEvidence(evidencePath, (r) => Object.assign(r.transactions.find((t) => t.hash === hash), { status: 'unknown', submitAnswer: answer.lost ? 'lost' : `HTTP ${answer.status}` }));
      settled = await reconcileEntry({ ...entry, status: 'unknown' });
    }
    if (['unknown', 'conflict'].includes(settled.status)) {
      throw new UncertainSettlement(`${settled.label} is ${settled.status} after reconciliation; stopping this path, sending nothing else`);
    }
    log(`${settled.label}: ${settled.status}${settled.ledger ? ' in ledger ' + settled.ledger : ''}`);
    return settled;
  }

  return { pay, close: () => lock.release(), client };
}

// ---------------------------------------------------------------- shared CLI settings

/**
 * Where a rehearsal command points: sim (this RIG_PORT_OFFSET's simulated Horizon,
 * never offset 0) or testnet (only with --confirm-testnet).
 */
export async function resolveTarget({ mode, confirmTestnet = false, env = process.env, rate, budget, patient = false }) {
  if (mode === 'testnet') {
    if (!confirmTestnet) throw new Error('Testnet mode moves real Testnet XLM: add --confirm-testnet to say so');
    // 300 a process keeps a whole live run (sequential processes) far under the 1,500-an-hour limit.
    // The first HTTP 429 ends whatever sends or belongs to a run; only the audit, which reads afterwards, is patient.
    const client = createHorizonClient({ baseUrl: TESTNET_HORIZON, ratePerSecond: 2, budget: budget ?? 300, ...(patient ? {} : { max429: 1 }) });
    return { mode, client, networkPassphrase: TESTNET_PASSPHRASE };
  }
  if (mode !== 'sim') throw new Error('--mode must be sim or testnet');
  const offset = portOffset(env);
  if (offset === 0) throw new Error('Set RIG_PORT_OFFSET (not 0): offset 0 is the baseline rig, which the rehearsal never touches');
  const client = createHorizonClient({ baseUrl: loopbackUrl(rigPorts(offset).sim), ratePerSecond: rate ?? 10, budget: budget ?? 5000 });
  const root = await client.get('/');
  if (root.status !== 200 || root.body?.horizon_version !== 'novagift-sim-1') {
    throw new Error(`No simulated Horizon answers at ${client.baseUrl}; start the rig with RIG_PORT_OFFSET=${offset} npm run rig:up -- --tmux`);
  }
  return { mode, client, networkPassphrase: root.body.network_passphrase, offset };
}

export function loadWallets(target) {
  if (target.mode === 'testnet') return loadTestnetWalletSet({ networkPassphrase: target.networkPassphrase });
  return loadOrCreateSimWalletSet({ path: simWalletsPath(target.offset), networkPassphrase: target.networkPassphrase }).set;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      mode: { type: 'string', default: 'sim' },
      evidence: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      amount: { type: 'string' },
      create: { type: 'boolean', default: false },
      kind: { type: 'string', default: 'transfer' },
      label: { type: 'string' },
      'confirm-testnet': { type: 'boolean', default: false },
    },
  });
  const command = positionals[0];
  if (!['pay', 'resume'].includes(command) || !values.evidence) {
    console.error('Usage: tx-runner.mjs pay|resume --mode sim|testnet --evidence <file> [--from ROLE --to ROLE --amount XLM [--create] [--kind transfer|return|setup]] [--confirm-testnet]');
    process.exit(2);
  }
  const target = await resolveTarget({ mode: values.mode, confirmTestnet: values['confirm-testnet'] });
  const wallets = loadWallets(target);
  if (!existsSync(values.evidence)) {
    // A new run: its accounts and their starting balances, so the audit can reconcile it later.
    const accounts = wallets.publicRoles();
    createRunEvidence(values.evidence, {
      runId: `runner-${target.mode}-${new Date().toISOString().replace(/[:.]/g, '-')}`,
      mode: target.mode,
      networkPassphrase: target.networkPassphrase,
      horizonUrl: target.client.baseUrl,
      startLedger: (await latestLedger(target.client)).sequence,
      accounts,
      balancesStart: await readBalances(target.client, Object.values(accounts)),
    });
    console.log(`[runner] started ${values.evidence}`);
  }
  const runner = await createRunner({ ...target, wallets, evidencePath: values.evidence, log: (line) => console.log('[runner] ' + line) });
  try {
    if (command === 'pay') {
      toStroops(values.amount ?? '');
      const entry = await runner.pay({ from: values.from, to: values.to, amount: values.amount, create: values.create, kind: values.kind, label: values.label });
      console.log(`[runner] ${entry.status}: ${entry.hash} ledger ${entry.ledger ?? '-'} fee ${entry.feeCharged ?? '-'}`);
      if (entry.status !== 'confirmed') process.exitCode = 1;
    } else {
      console.log('[runner] every earlier entry is settled');
    }
  } finally {
    runner.close();
    console.log(`[runner] Horizon requests used: ${target.client.used}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[runner] ' + error.message);
    process.exitCode = 1;
  });
}
