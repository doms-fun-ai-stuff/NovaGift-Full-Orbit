// The ceiling on transactions handed to the network (network.mjs, submissionCeiling): the Testnet gift trial may
// forward sixteen at most, every retry counted. Here, on the harness's own ledger: with a ceiling of two the third
// is refused before it is forwarded, nothing of it reaches the ledger, each forwarded one was announced to
// beforeForward first, and the guard then reports a refusal (which fails a run).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Asset, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { wallets } from './fixture.mjs';
import { network, stroops } from './network.mjs';

process.env.NETWORK_PASSPHRASE = Networks.TESTNET;
process.env.HORIZON_URL = 'https://offline.invalid';

const keys = wallets();
const announced = [];
const realFetch = globalThis.fetch;
const net = network(false, keys, { submissionCeiling: 2, beforeForward: (entry) => announced.push(entry) });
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
  let hash;
  await net.transfer('ceiling-' + amount, [[owner, scanner, amount, 'payment']], async () => (hash = (await net.server.submitTransaction(tx)).hash));
  return { hash, local: tx.hash().toString('hex') };
}

test('two are forwarded, each announced first; the third is refused before it leaves and moves nothing', async () => {
  await net.setup();
  const before = await net.balance(scanner);
  const first = await pay('1');
  const second = await pay('2');
  assert.equal(net.forwarded(), 2);
  assert.deepEqual(announced.map((e) => [e.n, e.kind, e.hash, e.source, e.to]), [
    [1, 'payment', first.local, owner, scanner],
    [2, 'payment', second.local, owner, scanner],
  ]);
  assert.deepEqual([first.hash, second.hash], [first.local, second.local]);
  await assert.rejects(pay('4'), /submission ceiling reached/);
  assert.equal(net.forwarded(), 2); // not counted, because not forwarded
  assert.equal(announced.length, 2); // and never announced
  assert.equal((await net.balance(scanner)) - before, stroops('3')); // 1 + 2, and nothing of the third
  assert.equal(net.submissions.length, 2);
  assert.throws(() => net.verify()); // the refusal is on the guard's record: a run that met it fails
});

test('after a halt nothing is forwarded at all, whatever the count: the refusal names the reason', async () => {
  net.halt('the run was interrupted');
  net.halt('a later reason does not replace the first');
  // The payment of 4 XLM announced above was never sent, so it is still the one the guard expects: offered again, it
  // passes the guard's own check and is stopped by the halt, before the count is even looked at.
  await assert.rejects(net.server.submitTransaction(await signed('4')), /nothing more is forwarded: the run was interrupted/);
  assert.equal(net.forwarded(), 2);
  assert.equal(announced.length, 2);
});
