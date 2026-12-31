import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Account, Asset, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { createHorizonClient } from './lib/horizon-client.mjs';
import { Refused } from './lib/policy.mjs';
import { evidenceLeaks } from './lib/evidence-leaks.mjs';
import { createRunEvidence, readRunEvidence, updateRunEvidence } from './lib/run-evidence.mjs';
import { entriesOf, keypairs, startFixture } from './lib/sim-fixture.mjs';
import { walletSetFrom } from './lib/wallet-set.mjs';
import { UncertainSettlement, createRunner } from './tx-runner.mjs';

let fx;
let n = 0;
const keys = keypairs('roundTripA', 'roundTripB', 'distribution');
const wallets = walletSetFrom(entriesOf(keys));
const A = keys.roundTripA.publicKey();
const B = keys.roundTripB.publicKey();
const fast = { pollMs: 100, graceSeconds: 0, maxPolls: 100 };

before(async () => {
  fx = await startFixture();
  for (const k of Object.values(keys)) await fx.fund(k.publicKey());
});
after(() => fx.close());

function evidence() {
  const path = join(fx.dir, `run-${(n += 1)}.json`);
  createRunEvidence(path, { runId: 'test', mode: 'sim', networkPassphrase: Networks.TESTNET, horizonUrl: fx.url, accounts: wallets.publicRoles() });
  return path;
}

/** A client whose fetch can be wrapped to disturb one submission. */
function clientWith(wrap) {
  return createHorizonClient({ baseUrl: fx.url, ratePerSecond: 1000, budget: 10_000, fetchImpl: wrap ? wrap(fetch) : fetch });
}

const runnerFor = (path, { client = clientWith(), ...rest } = {}) =>
  createRunner({ mode: 'sim', networkPassphrase: Networks.TESTNET, client, wallets, evidencePath: path, reconcileOptions: fast, ...rest });

test('pays 1 XLM, confirms it, and writes hashes and amounts but never an envelope', async () => {
  const path = evidence();
  const runner = await runnerFor(path);
  const beforeB = fx.balance(B);
  try {
    const entry = await runner.pay({ from: 'roundTripA', to: 'roundTripB', amount: '1' });
    assert.equal(entry.status, 'confirmed');
    assert.equal(fx.balance(B) - beforeB, 10_000_000n);
    assert.equal(entry.feeCharged, '100');
  } finally {
    runner.close();
  }
  const text = readFileSync(path, 'utf8');
  assert.deepEqual(evidenceLeaks(text), [], 'the evidence holds an envelope, signed bytes or a secret');
});

test('a refused transaction is never signed, recorded or submitted', async () => {
  const path = evidence();
  const runner = await runnerFor(path);
  const count = fx.txCount();
  try {
    await assert.rejects(runner.pay({ from: 'roundTripA', to: 'roundTripB', amount: '5' }), (e) => e instanceof Refused && e.code === 'amount');
    await assert.rejects(runner.pay({ from: 'distribution', to: 'roundTripB', amount: '1' }), (e) => e instanceof Refused && e.code === 'source-role');
  } finally {
    runner.close();
  }
  assert.equal(fx.txCount(), count);
  assert.equal(readRunEvidence(path).transactions.length, 0);
});

test('the 40 XLM run total counts what earlier entries committed', async () => {
  const path = evidence();
  updateRunEvidence(path, (r) => r.transactions.push({ label: 'earlier', kind: 'transfer', signedByRunner: true, hash: 'f'.repeat(64), status: 'confirmed', amountStroops: String(39n * 10_000_000n) }));
  const runner = await runnerFor(path);
  try {
    await assert.rejects(runner.pay({ from: 'roundTripA', to: 'roundTripB', amount: '2' }), (e) => e.code === 'over-commitment');
  } finally {
    runner.close();
  }
});

test('refuses a Horizon that reports another network passphrase', async () => {
  await assert.rejects(runnerFor(evidence(), { networkPassphrase: 'Standalone Network ; February 2017' }), (e) => e instanceof Refused && e.code === 'network');
});

test('one runner per run: a second runner on the same evidence is refused', async () => {
  const path = evidence();
  const runner = await runnerFor(path);
  try {
    await assert.rejects(runnerFor(path), /another runner holds this run/);
  } finally {
    runner.close();
  }
});

test('lost response, transaction applied: reconciled by hash as confirmed, nothing resent', async () => {
  const path = evidence();
  const runner = await runnerFor(path);
  const [count, beforeB] = [fx.txCount(), fx.balance(B)];
  await fx.fault('apply-then-drop');
  try {
    const entry = await runner.pay({ from: 'roundTripA', to: 'roundTripB', amount: '1' });
    assert.equal(entry.status, 'confirmed');
    assert.equal(entry.submitAnswer, 'lost');
  } finally {
    runner.close();
  }
  assert.equal(fx.txCount(), count + 1, 'exactly one transaction reached the ledger');
  assert.equal(fx.balance(B) - beforeB, 10_000_000n, 'B received 1 XLM once');
});

test('lost response, transaction not applied: proven dead only after it expires, and no replacement is sent', async () => {
  const path = evidence();
  let posts = 0;
  const client = clientWith((real) => async (url, init) => {
    if (init.method === 'POST') posts += 1;
    return real(url, init);
  });
  const runner = await runnerFor(path, { client, validitySeconds: 1 });
  const [count, beforeA, beforeB] = [fx.txCount(), fx.balance(A), fx.balance(B)];
  await fx.fault('drop-before-apply');
  const started = Date.now();
  try {
    const entry = await runner.pay({ from: 'roundTripA', to: 'roundTripB', amount: '1' });
    assert.equal(entry.status, 'not-applied');
    assert.ok(Date.now() - started >= 1000, 'it waited until the transaction could no longer be applied');
  } finally {
    runner.close();
  }
  assert.equal(posts, 1, 'one submission, no blind replacement');
  assert.equal(fx.txCount(), count);
  assert.equal(fx.balance(A), beforeA);
  assert.equal(fx.balance(B), beforeB);
});

test('a 504 timeout with the transaction held: reconciled as confirmed once the ledger applies it', async () => {
  const path = evidence();
  const runner = await runnerFor(path, { validitySeconds: 30, reconcileOptions: { ...fast, pollMs: 500 } });
  const [count, beforeB] = [fx.txCount(), fx.balance(B)];
  await fx.fault('hold');
  try {
    const entry = await runner.pay({ from: 'roundTripA', to: 'roundTripB', amount: '1' });
    assert.equal(entry.status, 'confirmed');
    assert.equal(entry.submitAnswer, 'HTTP 504');
  } finally {
    runner.close();
  }
  assert.equal(fx.txCount(), count + 1);
  assert.equal(fx.balance(B) - beforeB, 10_000_000n);
});

test('HTTP 429 on the submission means unknown: read the ledger, never resend', async () => {
  const path = evidence();
  let posts = 0;
  const client = clientWith((real) => async (url, init) => {
    if (init.method !== 'POST') return real(url, init);
    posts += 1;
    await real(url, init); // Horizon took it; the answer we get is a 429
    return new Response('{"status":429}', { status: 429 });
  });
  const runner = await runnerFor(path, { client });
  const beforeB = fx.balance(B);
  try {
    const entry = await runner.pay({ from: 'roundTripA', to: 'roundTripB', amount: '1' });
    assert.equal(entry.status, 'confirmed');
    assert.equal(entry.submitAnswer, 'HTTP 429');
  } finally {
    runner.close();
  }
  assert.equal(posts, 1);
  assert.equal(fx.balance(B) - beforeB, 10_000_000n);
});

test('HTTP 429 on reconciliation reads: waits and reads again', async () => {
  const path = evidence();
  let reads429 = 0;
  const client = createHorizonClient({
    baseUrl: fx.url, ratePerSecond: 1000, budget: 10_000, backoffMs: 10,
    fetchImpl: async (url, init) => {
      if (init.method === 'POST') {
        await fetch(url, init);
        throw new TypeError('fetch failed');
      }
      if (String(url).includes('/transactions/') && reads429 < 2) {
        reads429 += 1;
        return new Response('{}', { status: 429 });
      }
      return fetch(url, init);
    },
  });
  const runner = await runnerFor(path, { client });
  try {
    assert.equal((await runner.pay({ from: 'roundTripA', to: 'roundTripB', amount: '1' })).status, 'confirmed');
  } finally {
    runner.close();
  }
  assert.equal(reads429, 2);
});

test('sequence used by another transaction while ours was lost: conflict, and the path stops', async () => {
  const path = evidence();
  const client = clientWith((real) => async (url, init) => {
    if (init.method !== 'POST') return real(url, init);
    // Before ours arrives, something else spends the same sequence number.
    const account = fx.ledger.account(A);
    const other = new TransactionBuilder(new Account(A, account.sequence), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: B, asset: Asset.native(), amount: '2' }))
      .setTimeout(60)
      .build();
    other.sign(keys.roundTripA);
    fx.ledger.submit(other.toEnvelope().toXDR('base64'));
    throw new TypeError('fetch failed');
  });
  const runner = await runnerFor(path, { client });
  try {
    await assert.rejects(runner.pay({ from: 'roundTripA', to: 'roundTripB', amount: '1' }), UncertainSettlement);
  } finally {
    runner.close();
  }
  assert.equal(readRunEvidence(path).transactions[0].status, 'conflict');
});

test('a runner that cannot settle an earlier entry at start refuses to run and releases the lock', async () => {
  const path = evidence();
  const account = fx.ledger.account(A);
  updateRunEvidence(path, (r) => r.transactions.push({
    label: 'lost earlier', kind: 'transfer', signedByRunner: true, hash: '9'.repeat(64), source: A,
    sourceSequence: String(BigInt(account.sequence) + 1n), maxTime: Math.floor(Date.now() / 1000) + 60, status: 'signed', amountStroops: '10000000',
  }));
  await assert.rejects(runnerFor(path, { reconcileOptions: { ...fast, maxPolls: 1 } }), UncertainSettlement);
  assert.equal(readRunEvidence(path).transactions[0].status, 'unknown');
  const again = await runnerFor(path, { reconcileOptions: { ...fast, maxPolls: 0 } }).catch((e) => e);
  assert.ok(again instanceof UncertainSettlement, 'the lock was released, so the second attempt got as far as reconciling');
});

test('nothing new is signed while an earlier entry of the run is in conflict', async () => {
  const path = evidence();
  updateRunEvidence(path, (r) => r.transactions.push({ label: 'earlier', kind: 'transfer', signedByRunner: true, hash: 'e'.repeat(64), status: 'conflict', amountStroops: '10000000' }));
  const runner = await runnerFor(path);
  const count = fx.txCount();
  try {
    await assert.rejects(runner.pay({ from: 'roundTripA', to: 'roundTripB', amount: '1' }), UncertainSettlement);
  } finally {
    runner.close();
  }
  assert.equal(fx.txCount(), count);
});

test('a crash mid-flight: the next runner reconciles the unsettled entry before signing anything', async () => {
  const path = evidence();
  const crashing = clientWith((real) => async (url, init) => {
    if (init.method !== 'POST') return real(url, init);
    await real(url, init);
    throw new TypeError('fetch failed');
  });
  const first = await runnerFor(path, { client: crashing, reconcileOptions: { ...fast, maxPolls: 0 } });
  try {
    await assert.rejects(first.pay({ from: 'roundTripA', to: 'roundTripB', amount: '1' }), UncertainSettlement);
  } finally {
    first.close();
  }
  assert.equal(readRunEvidence(path).transactions[0].status, 'unknown');
  const second = await runnerFor(path);
  second.close();
  const [entry] = readRunEvidence(path).transactions;
  assert.equal(entry.status, 'confirmed');
  assert.ok(entry.ledger > 0);
});
