// Evidence before the fact (network.mjs, beforeForward and beforeFunding): a transaction's hash is handed to the
// record before the transaction is handed to the network, and a funding request is noted before it is made. If the
// record cannot be written, the transaction does not leave, and nothing after it does: the failure latches.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Asset, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { wallets } from './fixture.mjs';
import { network } from './network.mjs';

process.env.NETWORK_PASSPHRASE = Networks.TESTNET;
process.env.HORIZON_URL = 'https://offline.invalid';

const keys = wallets();
const realFetch = globalThis.fetch;
const disk = { full: false };
const written = [];
const funded = [];
const stop = { reason: null }; // the caller's own reason to stop (in the harness: an interruption)
const net = network(false, keys, {
  mayProceed: () => stop.reason,
  beforeForward: (entry) => {
    if (disk.full) throw Error('ENOSPC');
    written.push(entry.hash);
  },
  beforeFunding: (account) => funded.push(account),
});
const owner = keys.owner.publicKey();
const scanner = keys.scanner.publicKey();

test.after(() => {
  globalThis.fetch = realFetch;
});

async function signed(amount) {
  const tx = new TransactionBuilder(await net.server.loadAccount(owner), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: scanner, asset: Asset.native(), amount }))
    .setTimeout(120)
    .build();
  tx.sign(keys.owner);
  return tx;
}

async function pay(amount) {
  const tx = await signed(amount);
  await net.transfer('evidence-' + amount, [[owner, scanner, amount, 'payment']], async () => (await net.server.submitTransaction(tx)).hash);
  return tx.hash().toString('hex');
}

test('every funding request is noted before it is made, in the order it is made', async () => {
  await net.setup();
  assert.deepEqual(funded, ['owner', 'operator', 'scanner', 'usdcGuest', 'fickleGuest'].map((k) => keys[k].publicKey()));
});

test("the caller's own reason to stop is asked at every gate: no funding request and no transaction passes it, and nothing is noted", async () => {
  const before = await net.balance(scanner);
  stop.reason = 'the run was interrupted';
  await assert.rejects(net.setup(), /nothing more is asked of the network: the run was interrupted/);
  assert.equal(funded.length, 5); // no further request was noted, so none was made
  await assert.rejects(pay('1'), /nothing more is forwarded: the run was interrupted/);
  assert.deepEqual([net.forwarded(), written.length], [0, 0]);
  assert.equal(await net.balance(scanner), before);
  stop.reason = null; // (only so that the next check can use this ledger; in the harness an interruption is for good)
});

test('a record that cannot be written stops the transaction before it leaves, and every one after it', async () => {
  const before = await net.balance(scanner);
  // The payment of 1 XLM announced above was never sent, so it is still the one the guard expects: it is sent now.
  const firstTx = await signed('1');
  const first = firstTx.hash().toString('hex');
  assert.equal((await net.server.submitTransaction(firstTx)).hash, first);
  assert.deepEqual(written, [first]);
  disk.full = true;
  await assert.rejects(pay('2'), /nothing more is forwarded: the record could not be written/);
  assert.equal(net.forwarded(), 1); // not counted, because it never left
  disk.full = false; // the disk is fine again; the run is over all the same
  // The payment of 2 XLM was never sent, so it is still the one the guard expects: offered again, it is stopped again.
  await assert.rejects(net.server.submitTransaction(await signed('2')), /nothing more is forwarded: the record could not be written/);
  assert.deepEqual(written, [first]);
  assert.equal((await net.balance(scanner)) - before, 10000000n); // the first payment, and nothing of the others
  assert.throws(() => net.verify());
});
