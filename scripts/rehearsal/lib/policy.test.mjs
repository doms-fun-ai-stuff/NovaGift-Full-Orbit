import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { ALLOWED_AMOUNTS, MAX_RUN_TOTAL_STROOPS, Refused, STANDALONE_PASSPHRASE, checkNetwork, checkTransaction } from './policy.mjs';

const keys = Object.fromEntries(['roundTripA', 'roundTripB', 'distribution', 'guestB', 'webAuth', 'outsider'].map((r) => [r, Keypair.random()]));
const roles = new Map(Object.entries(keys).filter(([r]) => r !== 'outsider').map(([r, k]) => [k.publicKey(), r]));
const now = Math.floor(Date.now() / 1000);
const ctx = (over = {}) => ({ mode: 'sim', networkPassphrase: Networks.TESTNET, horizonUrl: 'http://127.0.0.1:29080', roleOf: (k) => roles.get(k), committedStroops: 0n, nowSeconds: now, ...over });

/** Builds, encodes and decodes a transaction, as the runner does before checking. */
function decoded({ from = 'roundTripA', to = 'roundTripB', amount = '1', create = false, fee = '100', timeout = 60, ops, opSource, asset, memo, passphrase = Networks.TESTNET } = {}) {
  const b = new TransactionBuilder(new Account(keys[from].publicKey(), '100'), { fee, networkPassphrase: passphrase });
  const list = ops ?? [create
    ? Operation.createAccount({ destination: keys[to].publicKey(), startingBalance: amount, source: opSource })
    : Operation.payment({ destination: keys[to].publicKey(), asset: asset ?? Asset.native(), amount, source: opSource })];
  for (const op of list) b.addOperation(op);
  if (memo) b.addMemo(memo);
  const tx = timeout === 0 ? b.setTimeout(0).build() : b.setTimeout(timeout).build();
  return TransactionBuilder.fromXDR(tx.toEnvelope().toXDR('base64'), passphrase);
}

const refuses = (code, tx, c = ctx()) => assert.throws(() => checkTransaction(tx, c), (e) => e instanceof Refused && e.code === code);

test('accepts a 1 XLM native payment between run-owned accounts', () => {
  const r = checkTransaction(decoded(), ctx());
  assert.equal(r.operation, 'payment');
  assert.equal(r.amountStroops, 10_000_000n);
  assert.equal(r.sourceRole, 'roundTripA');
});

test('accepts an account creation of an allowed amount', () => {
  assert.equal(checkTransaction(decoded({ create: true, amount: '2' }), ctx()).operation, 'create_account');
});

test('refuses the public network passphrase', () => refuses('network', decoded({ passphrase: Networks.PUBLIC }), ctx({ networkPassphrase: Networks.PUBLIC })));
test('refuses a passphrase that is not allowed for Testnet mode', () => refuses('network', decoded({ passphrase: STANDALONE_PASSPHRASE }), ctx({ mode: 'testnet', networkPassphrase: STANDALONE_PASSPHRASE, horizonUrl: 'https://horizon-testnet.stellar.org' })));
test('refuses an envelope decoded under another passphrase than the run uses', () => refuses('network', decoded({ passphrase: STANDALONE_PASSPHRASE })));
test('refuses sim mode against a non-loopback Horizon', () => refuses('network', decoded(), ctx({ horizonUrl: 'https://horizon-testnet.stellar.org' })));
test('refuses Testnet mode against any Horizon but Testnet', () => refuses('network', decoded(), ctx({ mode: 'testnet', horizonUrl: 'https://horizon.stellar.org' })));
test('refuses an unknown mode', () => assert.throws(() => checkNetwork({ mode: 'mainnet', networkPassphrase: Networks.TESTNET, horizonUrl: 'http://127.0.0.1:1' }), Refused));
test('refuses a fee-bump transaction', () => {
  const inner = new TransactionBuilder(new Account(keys.roundTripA.publicKey(), '100'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: keys.roundTripB.publicKey(), asset: Asset.native(), amount: '1' }))
    .setTimeout(60)
    .build();
  inner.sign(keys.roundTripA);
  const bump = TransactionBuilder.buildFeeBumpTransaction(keys.roundTripA, '200', inner, Networks.TESTNET);
  refuses('fee-bump', TransactionBuilder.fromXDR(bump.toEnvelope().toXDR('base64'), Networks.TESTNET));
});
test('refuses two operations', () => refuses('operation-count', decoded({ ops: [
  Operation.payment({ destination: keys.roundTripB.publicKey(), asset: Asset.native(), amount: '1' }),
  Operation.payment({ destination: keys.roundTripB.publicKey(), asset: Asset.native(), amount: '1' }),
] })));
test('refuses an operation that is not a payment or account creation', () => refuses('operation-type', decoded({ ops: [Operation.bumpSequence({ bumpTo: '200' })] })));
test('refuses an operation with its own source account', () => refuses('operation-source', decoded({ opSource: keys.roundTripB.publicKey(), to: 'roundTripA' })));
test('refuses a non-native asset', () => refuses('asset', decoded({ asset: new Asset('USDC', keys.outsider.publicKey()) })));
test('refuses a source outside the run wallet set', () => refuses('source', decoded({ from: 'outsider' })));
test('refuses to sign for the distribution account', () => refuses('source-role', decoded({ from: 'distribution' })));
test('refuses a destination outside the run wallet set', () => refuses('destination', decoded({ to: 'outsider' })));
test('refuses to pay guest B, whose account NovaGift must create', () => refuses('destination-role', decoded({ to: 'guestB', create: true })));
test('refuses to pay the webAuth key', () => refuses('destination-role', decoded({ to: 'webAuth' })));
test('refuses a payment to itself', () => refuses('destination', decoded({ to: 'roundTripA' })));
test('refuses an amount outside the allowed set', () => {
  refuses('amount', decoded({ amount: '5' }));
  refuses('amount', decoded({ amount: '1.0000001' }));
  assert.deepEqual(ALLOWED_AMOUNTS, [10_000_000n, 20_000_000n, 30_000_000n]);
});
test('refuses a fee above 10,000 stroops', () => refuses('fee', decoded({ fee: '10001' })));
test('accepts a fee of exactly 10,000 stroops', () => assert.equal(checkTransaction(decoded({ fee: '10000' }), ctx()).feeStroops, 10_000n));
test('refuses a transaction that never expires', () => refuses('time-bounds', decoded({ timeout: 0 })));
test('refuses a transaction valid for more than 300 seconds', () => refuses('time-bounds', decoded({ timeout: 400 })));
test('refuses a memo that is not text', () => refuses('memo', decoded({ memo: Memo.id('7') })));
test('refuses a payment that takes the run above 40 XLM', () => {
  refuses('over-commitment', decoded({ amount: '2' }), ctx({ committedStroops: MAX_RUN_TOTAL_STROOPS - 10_000_000n }));
  assert.equal(checkTransaction(decoded({ amount: '1' }), ctx({ committedStroops: MAX_RUN_TOTAL_STROOPS - 10_000_000n })).amountStroops, 10_000_000n);
});
