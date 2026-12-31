// B1, "stop on uncertainty" (network.mjs, stopOnUnresolved): after a submission whose outcome is not known, nothing
// more is handed to the network: not the same signed bytes again (what a worker's reconciliation would hand over),
// not anything new. A refusal by the network itself is an outcome and stops nothing. Reads go on.
// On the harness's own ledger, where the stop is asked for by name; on Testnet it is always on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Asset, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { wallets } from './fixture.mjs';
import { network } from './network.mjs';

process.env.NETWORK_PASSPHRASE = Networks.TESTNET;
process.env.HORIZON_URL = 'https://offline.invalid';

const keys = wallets();
const announced = [];
const net = network(false, keys, { stopOnUnresolved: true, beforeForward: (entry) => announced.push(entry) });
const owner = keys.owner.publicKey();
const scanner = keys.scanner.publicKey();

test.before(async () => {
  await net.setup();
});

async function payment(amount) {
  const account = await net.server.loadAccount(owner);
  const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: scanner, asset: Asset.native(), amount }))
    .setTimebounds(0, Math.floor(Date.now() / 1000) + 600)
    .build();
  tx.sign(keys.owner);
  return tx;
}

test("the network's own refusal is an outcome: the next transaction is forwarded", async () => {
  const forwarded = net.forwarded();
  let landed = null;
  await net.transfer('unit-refused-then-paid', [[owner, scanner, '1', 'payment', null]], async () => {
    net.fault('fail-on-ledger');
    await assert.rejects(net.server.submitTransaction(await payment('1')), (e) => e.response?.status === 400 && e.response.data.extras.result_codes.transaction === 'tx_failed');
    landed = (await net.server.submitTransaction(await payment('1'))).hash;
    return landed;
  });
  assert.match(landed, /^[0-9a-f]{64}$/);
  assert.equal(net.forwarded(), forwarded + 2);
  assert.deepEqual(net.unresolved(), []);
});

test('an outcome that is not known stops every later dispatch: the same bytes again and a new transaction are both refused before they leave; reads go on', async () => {
  const forwarded = net.forwarded();
  const before = await net.balance(scanner);
  const lost = await payment('2');
  const hash = lost.hash().toString('hex');
  await assert.rejects(
    net.transfer('unit-unresolved', [[owner, scanner, '2', 'payment', null]], async () => {
      net.fault('drop-then-timeout'); // handed over, and no answer came back
      return (await net.server.submitTransaction(lost)).hash;
    }),
  );
  assert.equal(net.forwarded(), forwarded + 1);
  assert.deepEqual(announced.at(-1).hash, hash); // it was written down before it left
  assert.deepEqual(net.unresolved(), [hash]);
  // The same signed bytes once more: its permission is still outstanding, and it is stopped at the gate all the same.
  await assert.rejects(net.server.submitTransaction(lost), /nothing more is forwarded: the outcome of a submission is not known/);
  // And anything new.
  await assert.rejects(net.server.submitTransaction(await payment('2')), /nothing more is forwarded: the outcome of a submission is not known/);
  assert.equal(net.forwarded(), forwarded + 1);
  // Reading goes on: the ledger still answers, and shows that the lost transaction did not land here.
  assert.equal(await net.balance(scanner), before);
  assert.equal(await net.feeOf(hash), null);
  assert.throws(() => net.verify()); // the refusals are on the guard's record: such a run is never a pass
});
