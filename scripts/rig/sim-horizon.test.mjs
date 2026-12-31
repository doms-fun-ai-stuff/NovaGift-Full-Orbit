import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Account, Asset, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { startSimHorizon, toStroops, formatStroops } from './sim-horizon.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ng-sim-horizon-'));
const stateFile = join(dir, 'sim-ledger.json');
let sim;
let server;

test.before(async () => {
  sim = await startSimHorizon({ stateFile });
  server = new Horizon.Server(sim.url, { allowHttp: true });
});

test.after(async () => {
  await sim?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function friendbot(keypair) {
  const res = await fetch(sim.url + '/friendbot?addr=' + keypair.publicKey());
  assert.equal(res.status, 200);
  return res.json();
}

async function balance(id) {
  const account = await server.loadAccount(id);
  return toStroops(account.balances.find((b) => b.asset_type === 'native').balance);
}

/** A signed transaction from a freshly loaded account, the way the app builds one. */
async function build(source, operation, { timeout = 30, account } = {}) {
  const from = account ?? (await server.loadAccount(source.publicKey()));
  const builder = new TransactionBuilder(from, { fee: String(await server.fetchBaseFee()), networkPassphrase: Networks.TESTNET })
    .addOperation(operation);
  if (typeof timeout === 'number') builder.setTimeout(timeout);
  else builder.setTimebounds(timeout.minTime, timeout.maxTime);
  const tx = builder.build();
  tx.sign(source);
  return tx;
}

async function submitError(tx) {
  try {
    await server.submitTransaction(tx);
  } catch (error) {
    return error;
  }
  assert.fail('expected the submission to fail');
}

const resultCodes = (error) => error.response?.data?.extras?.result_codes;
const payment = (destination, amount) => Operation.payment({ destination: destination.publicKey(), asset: Asset.native(), amount });

const alice = Keypair.random();
const bob = Keypair.random();

test('root reports the Testnet passphrase and health reports role, start time and last tick', async () => {
  assert.equal((await server.root()).network_passphrase, Networks.TESTNET);
  const health = await (await fetch(sim.url + '/health')).json();
  assert.equal(health.ok, true);
  assert.equal(health.role, 'sim-horizon');
  assert.ok(Date.parse(health.startedAt));
  assert.equal(health.lastTickAt, null);
});

test('Friendbot creates accounts with 10000 XLM through a recorded transaction', async () => {
  const funded = await friendbot(alice);
  assert.equal(funded.successful, true);
  await friendbot(bob);
  assert.equal(await balance(alice.publicKey()), toStroops('10000'));
  const account = await (await fetch(sim.url + '/accounts/' + alice.publicKey())).json();
  assert.deepEqual(account.data, {});
  assert.equal(account.num_sponsoring, 0);
  assert.equal(account.subentry_count, 0);
  assert.equal((await fetch(sim.url + '/accounts/' + Keypair.random().publicKey())).status, 404);
});

test('a payment through the real SDK moves the exact amount and charges the fee', async () => {
  const before = { alice: await balance(alice.publicKey()), bob: await balance(bob.publicKey()) };
  const tx = await build(alice, payment(bob, '25.5'));
  const result = await server.submitTransaction(tx);
  assert.equal(result.hash, tx.hash().toString('hex'));
  assert.equal(result.successful, true);
  assert.equal(await balance(bob.publicKey()), before.bob + toStroops('25.5'));
  assert.equal(await balance(alice.publicKey()), before.alice - toStroops('25.5') - 100n);

  const record = await server.transactions().transaction(result.hash).call();
  assert.equal(record.successful, true);
  assert.equal(record.hash, result.hash);
  assert.equal(record.fee_charged, '100');
  assert.equal(record.source_account, alice.publicKey());
  assert.equal(TransactionBuilder.fromXDR(record.envelope_xdr, Networks.TESTNET).hash().toString('hex'), result.hash);

  const plain = await (await fetch(sim.url + '/transactions/' + result.hash)).json();
  assert.equal(typeof plain.ledger, 'number');
  assert.equal(plain.memo_type, 'none');
  const ops = await (await fetch(sim.url + '/transactions/' + result.hash + '/operations')).json();
  assert.deepEqual(
    ops._embedded.records.map(({ type, from, to, amount, asset_type }) => ({ type, from, to, amount, asset_type })),
    [{ type: 'payment', from: alice.publicKey(), to: bob.publicKey(), amount: '25.5000000', asset_type: 'native' }]
  );
});

test('a text memo is stored and served the way Horizon serves it', async () => {
  const from = await server.loadAccount(alice.publicKey());
  const tx = new TransactionBuilder(from, { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(payment(bob, '1'))
    .addMemo(Memo.text('NG-ABCDEFGHJK'))
    .setTimeout(30)
    .build();
  tx.sign(alice);
  const { hash } = await server.submitTransaction(tx);
  const plain = await (await fetch(sim.url + '/transactions/' + hash)).json();
  assert.equal(plain.memo_type, 'text');
  assert.equal(plain.memo, 'NG-ABCDEFGHJK');
  assert.equal(Buffer.from(plain.memo_bytes, 'base64').toString(), 'NG-ABCDEFGHJK');
});

test('a stale sequence number is rejected with tx_bad_seq and charges nothing', async () => {
  const stale = await server.loadAccount(alice.publicKey());
  const first = await build(alice, payment(bob, '1'), { account: new Account(alice.publicKey(), stale.sequence) });
  await server.submitTransaction(first);
  const before = await balance(alice.publicKey());
  const replay = await build(alice, payment(bob, '2'), { account: new Account(alice.publicKey(), stale.sequence) });
  const error = await submitError(replay);
  assert.equal(error.response.status, 400);
  assert.deepEqual(resultCodes(error), { transaction: 'tx_bad_seq' });
  assert.equal(error.response.data.type, 'https://stellar.org/horizon-errors/transaction_failed');
  assert.equal(await balance(alice.publicKey()), before);
  assert.equal((await fetch(sim.url + '/transactions/' + replay.hash().toString('hex'))).status, 404);
});

test('an expired time bound is rejected with tx_too_late', async () => {
  const now = Math.floor(Date.now() / 1000);
  const tx = await build(alice, payment(bob, '1'), { timeout: { minTime: 0, maxTime: now - 60 } });
  assert.deepEqual(resultCodes(await submitError(tx)), { transaction: 'tx_too_late' });
});

test('a signature from the wrong key or for another network is rejected with tx_bad_auth', async () => {
  const forged = await build(alice, payment(bob, '1'));
  forged.signatures.length = 0;
  forged.sign(bob);
  assert.deepEqual(resultCodes(await submitError(forged)), { transaction: 'tx_bad_auth' });

  const account = await server.loadAccount(alice.publicKey());
  const otherNetwork = new TransactionBuilder(account, { fee: '100', networkPassphrase: Networks.FUTURENET })
    .addOperation(payment(bob, '1'))
    .setTimeout(30)
    .build();
  otherNetwork.sign(alice);
  const res = await fetch(sim.url + '/transactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'tx=' + encodeURIComponent(otherNetwork.toXDR()),
  });
  assert.equal((await res.json()).extras.result_codes.transaction, 'tx_bad_auth');
});

test('createAccount for an existing account fails with op_already_exists, still charging the fee', async () => {
  const before = await balance(alice.publicKey());
  const tx = await build(alice, Operation.createAccount({ destination: bob.publicKey(), startingBalance: '5' }));
  const error = await submitError(tx);
  assert.deepEqual(resultCodes(error), { transaction: 'tx_failed', operations: ['op_already_exists'] });
  assert.equal(await balance(alice.publicKey()), before - 100n);
  const record = await server.transactions().transaction(tx.hash().toString('hex')).call();
  assert.equal(record.successful, false);
});

test('createAccount below the 1 XLM minimum fails with op_low_reserve', async () => {
  const tx = await build(alice, Operation.createAccount({ destination: Keypair.random().publicKey(), startingBalance: '0.9999999' }));
  assert.deepEqual(resultCodes(await submitError(tx)).operations, ['op_low_reserve']);
});

test('createAccount with exactly 1 XLM creates the account', async () => {
  const carol = Keypair.random();
  await server.submitTransaction(await build(alice, Operation.createAccount({ destination: carol.publicKey(), startingBalance: '1' })));
  assert.equal(await balance(carol.publicKey()), toStroops('1'));
});

test('a payment to a missing account fails with op_no_destination', async () => {
  const tx = await build(alice, payment(Keypair.random(), '1'));
  assert.deepEqual(resultCodes(await submitError(tx)).operations, ['op_no_destination']);
});

test('spending into the 1 XLM minimum balance fails with op_underfunded', async () => {
  const dave = Keypair.random();
  await server.submitTransaction(await build(alice, Operation.createAccount({ destination: dave.publicKey(), startingBalance: '3' })));
  // 3 XLM - 1 XLM minimum - 100 stroop fee leaves 1.99999 XLM spendable.
  const tx = await build(dave, payment(alice, '2'));
  assert.deepEqual(resultCodes(await submitError(tx)).operations, ['op_underfunded']);
  assert.equal(await balance(dave.publicKey()), toStroops('3') - 100n);
  await server.submitTransaction(await build(dave, payment(alice, '1.9999800')));
  assert.equal(await balance(dave.publicKey()), toStroops('1'));
});

test('apply-then-drop: the submission fails, but the transaction is on the ledger and a resubmit returns it', async () => {
  const before = await balance(bob.publicKey());
  await fault('apply-then-drop');
  const tx = await build(alice, payment(bob, '3'));
  const error = await submitError(tx);
  assert.equal(error.response?.status, undefined, 'the connection is dropped, so there is no HTTP response');
  const hash = tx.hash().toString('hex');
  const record = await server.transactions().transaction(hash).call();
  assert.equal(record.successful, true);
  const again = await server.submitTransaction(tx);
  assert.equal(again.hash, hash);
  assert.equal(await balance(bob.publicKey()), before + toStroops('3'), 'paid exactly once');
});

test('drop-before-apply: nothing is applied and the same transaction can be submitted again', async () => {
  await fault('drop-before-apply');
  const tx = await build(alice, payment(bob, '1'));
  await submitError(tx);
  assert.equal((await fetch(sim.url + '/transactions/' + tx.hash().toString('hex'))).status, 404);
  assert.equal((await server.submitTransaction(tx)).successful, true);
});

test('tx_bad_seq fault rejects one submission without applying it', async () => {
  await fault('tx_bad_seq');
  const tx = await build(alice, payment(bob, '1'));
  assert.deepEqual(resultCodes(await submitError(tx)), { transaction: 'tx_bad_seq' });
  assert.equal((await server.submitTransaction(tx)).successful, true);
});

test('account answers name their ledger, and account history pages newest first', async () => {
  const res = await fetch(sim.url + '/accounts/' + alice.publicKey());
  const latest = Number(res.headers.get('latest-ledger'));
  assert.ok(Number.isInteger(latest) && latest > 1);
  const history = (query) =>
    fetch(sim.url + '/accounts/' + alice.publicKey() + '/transactions?' + query).then((r) => r.json());

  const all = (await history('order=desc&limit=200&include_failed=true'))._embedded.records;
  assert.ok(all.some((r) => !r.successful), 'failed transactions are listed when asked for');
  const ledgers = all.map((r) => r.ledger);
  assert.deepEqual(ledgers, [...ledgers].sort((a, b) => b - a));
  const own = all.find((r) => r.source_account === alice.publicKey());
  assert.match(own.source_account_sequence, /^\d+$/);
  assert.equal(own.fee_account, alice.publicKey());
  assert.ok(all.some((r) => r.source_account !== alice.publicKey()), 'payments into the account are listed too');

  const successful = (await history('order=desc&limit=200'))._embedded.records;
  assert.ok(successful.length < all.length && successful.every((r) => r.successful));
  const firstPage = (await history('order=desc&limit=2&include_failed=true'))._embedded.records;
  const nextPage = (await history('order=desc&limit=2&include_failed=true&cursor=' + firstPage[1].paging_token))._embedded.records;
  assert.deepEqual([...firstPage, ...nextPage].map((r) => r.hash), all.slice(0, 4).map((r) => r.hash));
});

test('hold: the network keeps a transaction until the next ledger and refuses its sequence number meanwhile', async () => {
  await fault('hold');
  const tx = await build(alice, payment(bob, '1'));
  const held = await submitError(tx);
  assert.equal(held.response.status, 504);
  const hash = tx.hash().toString('hex');
  assert.equal((await fetch(sim.url + '/transactions/' + hash)).status, 404);

  const sameSequence = new Account(alice.publicKey(), (BigInt(tx.sequence) - 1n).toString());
  const rival = await build(alice, payment(bob, '2'), { account: sameSequence });
  const busy = await submitError(rival);
  assert.equal(busy.response.status, 504);
  assert.equal(busy.response.data.extras.result, 'TRY_AGAIN_LATER');

  await server.submitTransaction(await build(bob, payment(alice, '1'))); // the next ledger closes
  const record = await (await fetch(sim.url + '/transactions/' + hash)).json();
  assert.equal(record.successful, true);
  assert.equal((await fetch(sim.url + '/transactions/' + rival.hash().toString('hex'))).status, 404);
});

test('offline refuses Horizon requests until cleared, while health still answers', async () => {
  await fault('offline');
  await assert.rejects(fetch(sim.url + '/fee_stats'));
  assert.equal((await fetch(sim.url + '/health')).status, 200);
  await fault('clear');
  assert.equal((await fetch(sim.url + '/fee_stats')).status, 200);
});

test('fee stats, latest ledger and CORS preflight satisfy the SDK and the browser', async () => {
  assert.equal(await server.fetchBaseFee(), 100);
  const ledgers = await server.ledgers().order('desc').limit(1).call();
  assert.equal(ledgers.records.length, 1);
  assert.ok(ledgers.records[0].sequence > 1);
  const preflight = await fetch(sim.url + '/transactions', {
    method: 'OPTIONS',
    headers: { Origin: 'http://127.0.0.1:25173', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-client-name' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.match(preflight.headers.get('access-control-allow-headers'), /x-client-name/);
});

test('state survives a restart and the ledger file is private', async () => {
  const before = await balance(alice.publicKey());
  await sim.close();
  sim = await startSimHorizon({ stateFile });
  server = new Horizon.Server(sim.url, { allowHttp: true });
  assert.equal(await balance(alice.publicKey()), before);
  assert.equal(statSync(stateFile).mode & 0o777, 0o600);
});

test('amount helpers are exact to the stroop', () => {
  assert.equal(toStroops('0.0000001'), 1n);
  assert.equal(toStroops('3'), 30000000n);
  assert.equal(formatStroops(30000001n), '3.0000001');
});

async function fault(name) {
  const res = await fetch(sim.url + '/__sim/faults', { method: 'POST', body: JSON.stringify({ fault: name }) });
  assert.equal(res.status, 200);
}

test('venue pacing delays the actual transfer and a 429 consumes no balance or sequence', async () => {
  const paced = await startSimHorizon({ stateFile: join(dir, 'paced.json'), submissionDelayMs: 100 });
  try {
    const sdk = new Horizon.Server(paced.url, { allowHttp: true });
    const from = Keypair.random(), to = Keypair.random();
    for (const k of [from, to]) assert.equal((await fetch(paced.url + '/friendbot?addr=' + k.publicKey())).status, 200);
    const before = await sdk.loadAccount(from.publicKey());
    const tx = new TransactionBuilder(await sdk.loadAccount(from.publicKey()), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(payment(to, '3')).setTimeout(30).build();
    tx.sign(from);
    const fault = await fetch(paced.url + '/__sim/faults', { method: 'POST', body: JSON.stringify({ fault: 'rate-limit' }) });
    assert.equal(fault.status, 200);
    const attempt = await fetch(paced.url + '/transactions', { method: 'POST', body: new URLSearchParams({ tx: tx.toXDR() }) });
    assert.equal(attempt.status, 429);
    assert.equal(attempt.headers.get('retry-after'), '5');
    const untouched = await sdk.loadAccount(from.publicKey());
    assert.equal(untouched.sequence, before.sequence);
    assert.deepEqual(untouched.balances, before.balances);
    const t0 = performance.now();
    const res = await sdk.submitTransaction(tx);
    assert.equal(res.successful, true);
    assert(performance.now() - t0 >= 95);
    const after = await sdk.loadAccount(to.publicKey());
    assert.equal(toStroops(after.balances.find((b) => b.asset_type === 'native').balance), toStroops('10003'));
  } finally {
    await paced.close();
  }
});

test('invalid simulated venue settlement delays are refused before startup', async () => {
  for (const submissionDelayMs of [-1, 12.5, 30_001]) {
    await assert.rejects(() => startSimHorizon({ stateFile: join(dir, 'refused.json'), submissionDelayMs }));
  }
});
