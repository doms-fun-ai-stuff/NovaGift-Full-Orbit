// The payment check on its own, with transactions that are built and signed here and never sent. The keys are made up on
// the spot. tests/rig/rehearsal/live-payment-guard.spec.ts shows the same check in front of a real page.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Account, Asset, Keypair, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { ROOT, TESTNET_HORIZON, TESTNET_PASSPHRASE } from '../../rig/lib/config.mjs';
import { finishParts, openSession, readSession, startParts } from './live-session.mjs';
import { CIRCLE_TESTNET_USDC_ISSUER, PaymentRefused, allowFaucet, allowPayment, allowanceLeft, envelopeIn } from './payment-guard.mjs';

const [host, distribution, guestA, webAuth, stranger] = Array.from({ length: 5 }, () => Keypair.random());
const PUBLIC_NETWORK = 'Public Global Stellar Network ; September 2015';
const URL_OK = TESTNET_HORIZON + '/transactions';
const PART = 'volunteer-night';

/** Two memos as the application makes them. */
const [THIS_EVENT, OTHER_EVENT] = ['NG-ABCDEFGH23', 'NG-JKLMNPQR45'];

let sequence = 1;
/** Everything as in a planned payment, but for what the test changes. maxTime: seconds since 1970, 0 for no limit. */
function envelope(operations, { source = host, signer = source, passphrase = TESTNET_PASSPHRASE, memo = Memo.text(THIS_EVENT), fee = '100', maxTime = Math.floor(Date.now() / 1000) + 120 } = {}) {
  const builder = new TransactionBuilder(new Account(source.publicKey(), String((sequence += 1))), { fee, networkPassphrase: passphrase, timebounds: { minTime: 0, maxTime } });
  for (const operation of [operations].flat()) builder.addOperation(operation);
  if (memo) builder.addMemo(typeof memo === 'string' ? Memo.text(memo) : memo);
  const tx = builder.build();
  tx.sign(signer);
  return tx.toXDR();
}
const pay = (amount, { to = distribution, asset = Asset.native(), source } = {}) => Operation.payment({ destination: to.publicKey(), asset, amount, ...(source ? { source } : {}) });

/** A session in which volunteer-night runs and may pay 10 XLM. */
function guarded(work) {
  const dir = mkdtempSync(join(tmpdir(), 'payment-guard-'));
  const session = join(dir, 'live-session.json');
  const accounts = { host: host.publicKey(), distribution: distribution.publicKey(), guestA: guestA.publicKey(), webAuth: webAuth.publicKey() };
  openSession(session, { date: '2099-01-01', commit: null, offset: 2000, accounts, faucet: [accounts.host] });
  startParts(session, [{ part: PART, xlm: 10 }]);
  const send = (xdr, over = {}) => allowPayment({ session, part: PART, url: URL_OK, envelope: xdr, ...over });
  try {
    return work({ session, send, left: () => allowanceLeft(session, PART) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const refused = (send, why) => assert.throws(send, (error) => error instanceof PaymentRefused && why.test(error.message));

test('one XLM payment from a wallet of the session to the distribution account passes, also for the other event of the part', () =>
  guarded(({ send, left }) => {
    const memos = [THIS_EVENT, OTHER_EVENT];
    // Volunteer Night's own three: a part of what is due, the planned wrong deposit, the rest.
    assert.equal(send(envelope(pay('2')), { memos }).stroops, 20_000_000n);
    assert.equal(send(envelope(pay('4'), { memo: OTHER_EVENT }), { memos }).stroops, 40_000_000n);
    assert.equal(send(envelope(pay('4')), { memos: null }).stroops, 40_000_000n);
    assert.equal(left(), 0n);
  }));

test('a second payment for the same purpose is refused while money is left: other bytes, but the same wallet, memo and amount', () =>
  guarded(({ session, send, left }) => {
    const first = envelope(pay('1'));
    send(first);
    refused(() => send(envelope(pay('1'))), /1 XLM from this wallet with this memo was let through before .* second payment for the same purpose/);
    refused(() => send(envelope(pay('1'), { fee: '200' })), /second payment for the same purpose/);
    assert.equal(left(), 90_000_000n, 'and nothing is taken for it');
    // One step beside it, in each of the three, is another purpose.
    send(envelope(pay('1.0000001')));
    send(envelope(pay('1'), { memo: OTHER_EVENT }));
    send(envelope(pay('1'), { source: guestA }));
    assert.equal(send(first).again, true, 'the same bytes stay the same payment');
    // Another part of the session does not make it another purpose.
    finishParts(session, [PART], 'passed');
    startParts(session, [{ part: 'standard-gifts', xlm: 9 }]);
    refused(() => send(envelope(pay('1')), { part: 'standard-gifts' }), /second payment for the same purpose/);
  }));

test('the fee: 10,000 stroops pass and are written beside the payment, 10,001 do not, for the trustline neither', () =>
  guarded(({ session, send, left }) => {
    send(envelope(pay('1'), { fee: '10000' }));
    refused(() => send(envelope(pay('2'), { fee: '10001' })), /fee of 10001 stroops is more than 10000/);
    assert.equal(left(), 90_000_000n, 'the fee is not taken off the allowance');
    const wallet = Keypair.random();
    allowFaucet({ session, part: PART, account: wallet.publicKey() });
    const line = (fee) => envelope(Operation.changeTrust({ asset: new Asset('USDC', CIRCLE_TESTNET_USDC_ISSUER) }), { source: wallet, memo: null, fee });
    refused(() => send(line('10001'), { trustline: true }), /fee of 10001 stroops/);
    send(line('10000'), { trustline: true });
    const { payments, otherOperations } = readSession(session).parts[PART];
    assert.deepEqual([payments.map(({ feeStroops }) => feeStroops), otherOperations.map(({ feeStroops }) => feeStroops)], [['10000'], ['10000']]);
  }));

test('the time limit: up to 300 seconds ahead, never past, never missing, for the trustline neither', () =>
  guarded(({ session, send }) => {
    const second = 1_800_000_000;
    const now = second * 1000;
    const wallet = Keypair.random();
    allowFaucet({ session, part: PART, account: wallet.publicKey() });
    const line = (maxTime) => envelope(Operation.changeTrust({ asset: new Asset('USDC', CIRCLE_TESTNET_USDC_ISSUER) }), { source: wallet, memo: null, maxTime });
    for (const [maxTime, why] of [[second + 301, /more than 300 seconds ahead/], [second, /time limit is past/], [second - 1, /time limit is past/], [0, /no upper time limit/]]) {
      refused(() => send(envelope(pay('1'), { maxTime }), { now }), why);
      refused(() => send(line(maxTime), { now, trustline: true }), why);
    }
    send(envelope(pay('1'), { maxTime: second + 300 }), { now });
    send(envelope(pay('2'), { maxTime: second + 1 }), { now });
    send(line(second + 300), { now, trustline: true });
  }));

test('the memo: a text in the form the application makes, of a project that this part made', () =>
  guarded(({ send, left }) => {
    for (const memo of [null, 'guard', THIS_EVENT + '4', THIS_EVENT.slice(0, -1), THIS_EVENT.toLowerCase(), 'NG-ABCDEFGH20', 'NG-ABCDEFGH2I', Memo.id('12345'), Memo.hash('ab'.repeat(32))]) {
      refused(() => send(envelope(pay('1'), { memo })), /no text memo in the form of a deposit/);
    }
    refused(() => send(envelope(pay('1')), { memos: [OTHER_EVENT] }), /belongs to no project that this part made/);
    refused(() => send(envelope(pay('1')), { memos: [] }), /belongs to no project that this part made/);
    assert.equal(left(), 100_000_000n);
    send(envelope(pay('1')), { memos: [OTHER_EVENT, THIS_EVENT] });
    // The form is the application's own: the letters and the length are read from its code.
    const source = readFileSync(join(ROOT, 'server/src/lib/funding.ts'), 'utf8');
    const [, letters] = /MEMO_ALPHABET = '([^']+)'/.exec(source);
    assert.equal(/MEMO_LENGTH = (\d+);/.exec(source)[1], '10');
    for (const letter of letters) send(envelope(pay('0.0000001'), { memo: 'NG-' + letter.repeat(10) }));
  }));

test('one stroop beyond the allowance is refused, the last one is not, and the same bytes pass again without being taken twice', () =>
  guarded(({ send, left }) => {
    const first = envelope(pay('9.9999999'));
    assert.equal(send(first).again, false);
    assert.equal(send(first).again, true);
    assert.equal(left(), 1n);
    refused(() => send(envelope(pay('0.0000002'))), /2 stroops is more than the 1 stroops/);
    assert.equal(left(), 1n, 'a refused payment takes nothing');
    send(envelope(pay('0.0000001')));
    refused(() => send(envelope(pay('0.0000001'), { memo: OTHER_EVENT })), /1 stroops is more than the 0 stroops/);
  }));

test('every other rule refuses on its own, and nothing is taken from the allowance', () =>
  guarded(({ session, send, left }) => {
    const usdc = new Asset('USDC', CIRCLE_TESTNET_USDC_ISSUER);
    const cases = [
      [envelope(pay('1')), { url: 'https://horizon.stellar.org/transactions' }, /goes to horizon\.stellar\.org, not to horizon-testnet/],
      [envelope(pay('1')), { url: 'http://horizon-testnet.stellar.org/transactions' }, /not to horizon-testnet/],
      [envelope(pay('1')), { url: TESTNET_HORIZON + '/transactions_async' }, /another address of the ledger/],
      [envelope(pay('1'), { passphrase: PUBLIC_NETWORK }), {}, /not signed for Testnet/],
      [envelope(pay('1')), { passphrase: PUBLIC_NETWORK }, /the network is not Testnet/],
      [envelope([pay('1'), pay('1')]), {}, /2 operations, not one/],
      [envelope(Operation.createAccount({ destination: distribution.publicKey(), startingBalance: '2' })), {}, /a createAccount, not a payment/],
      [envelope(Operation.accountMerge({ destination: distribution.publicKey() })), {}, /accountMerge, not a payment/],
      [envelope(pay('1', { asset: usdc })), {}, /pays USDC, not XLM/],
      [envelope(pay('1'), { source: stranger }), {}, /no wallet of this session/],
      [envelope(pay('1', { to: guestA }), { source: distribution }), {}, /no wallet of this session that may pay/],
      [envelope(pay('1'), { source: webAuth }), {}, /no wallet of this session that may pay/],
      [envelope(pay('1', { source: guestA.publicKey() })), {}, /a source of its own/],
      [envelope(pay('1', { to: guestA })), {}, /not go to the distribution account/],
      [envelope(pay('1'), { signer: stranger }), {}, /not signed for Testnet by its source/],
      [envelope(Operation.changeTrust({ asset: usdc })), {}, /a changeTrust, not a payment/],
      ['not a transaction', {}, /no transaction/],
      [null, {}, /no transaction/],
      [envelope(pay('1')), { part: 'standard-gifts' }, /standard-gifts is not started/],
    ];
    for (const [xdr, over, why] of cases) refused(() => send(xdr, over), why);
    const inner = TransactionBuilder.fromXDR(envelope(pay('1')), TESTNET_PASSPHRASE);
    const bump = TransactionBuilder.buildFeeBumpTransaction(host, '200', inner, TESTNET_PASSPHRASE);
    bump.sign(host);
    refused(() => send(bump.toXDR()), /fee bump/);
    assert.equal(left(), 100_000_000n);
    finishParts(session, [PART], 'interrupted');
    refused(() => send(envelope(pay('1'))), /volunteer-night is interrupted in the live session/);
  }));

test('the trustline of the one USDC guest is let through by name only, and pays nothing', () =>
  guarded(({ session, send, left }) => {
    const wallet = Keypair.random();
    const line = (issuer = CIRCLE_TESTNET_USDC_ISSUER, source = wallet) => envelope(Operation.changeTrust({ asset: new Asset('USDC', issuer) }), { source, memo: null });
    refused(() => send(line(), { trustline: true }), /changeTrust/); // the faucet has not been asked for this account
    assert.equal(allowFaucet({ session, part: PART, account: wallet.publicKey() }), 2);
    assert.equal(send(line(), { trustline: true }).stroops, 0n);
    refused(() => send(line()), /changeTrust/);
    refused(() => send(line(stranger.publicKey()), { trustline: true }), /not for the USDC of this run/);
    refused(() => send(line(undefined, host), { trustline: true }), /not the USDC guest's own/);
    refused(() => allowFaucet({ session, part: PART, account: stranger.publicKey() }), /has its one USDC guest already/);
    assert.equal(left(), 100_000_000n);
    assert.deepEqual(readSession(session).parts[PART].otherOperations.map(({ type }) => type), ['change_trust']);
  }));

test('the envelope is read from the form a wallet posts', () => {
  const xdr = envelope(pay('1'));
  assert.equal(envelopeIn('tx=' + encodeURIComponent(xdr)), xdr);
  assert.equal(envelopeIn(null), null);
});

test('nothing on the live path goes round the check: contexts are opened by the guarded helpers, and only the guard submits', () => {
  const read = (file) => readFileSync(join(ROOT, 'tests/rig', file), 'utf8');
  const specs = ['volunteer-night', 'standard-gifts', 'front-door-gift', 'rehearsal/persona-journey', 'rehearsal/design-status', 'rehearsal/open-and-track', 'rehearsal/live-new-features'].map((name) => name + '.spec.ts');
  const helpers = ['api', 'cast', 'ledger', 'usdc', 'mail', 'qr', 'wizard', 'creations', 'rehearsal-kit', 'rehearsal-evidence', 'evidence', 'claim-links', 'screenshots', 'studio-reads'].map((name) => `support/${name}.ts`);
  for (const file of [...specs, ...helpers, 'rehearsal/thanks-kit.ts']) {
    assert.doesNotMatch(read(file), /submitTransaction\(|submitAsyncTransaction\(|\/transactions['"`],/, file + ' submits nothing itself');
    assert.doesNotMatch(read(file), /\/api\/(stellar|envelope-mvp)\/submit/, file + ' hands nothing to our own relays');
    if (file !== 'rehearsal/thanks-kit.ts') assert.doesNotMatch(read(file), /newContext\(/, file + ' opens no context of its own'); // the one there is guarded: see below
    // A page's own route runs before the context's: one that continues would leave the guard out.
    for (const [, target] of read(file).matchAll(/\.route\((['"`][^'"`]*['"`]|\w+)/g)) assert.doesNotMatch(target, /transactions|friendbot/, file);
  }
  // Every context that a helper opens, on the live path or not, is guarded before its first page and has no service worker,
  // whose requests no route would see.
  const support = readdirSync(join(ROOT, 'tests/rig/support')).filter((name) => name.endsWith('.ts')).map((name) => 'support/' + name);
  const opened = {};
  for (const file of [...support, 'rehearsal/thanks-kit.ts']) {
    const contexts = [...read(file).matchAll(/newContext\(.*\n(.*)\n/g)];
    if (!contexts.length) continue;
    opened[file] = contexts.length;
    for (const [line, next] of contexts) {
      assert.match(line, /serviceWorkers: 'block' \}\);/, file);
      assert.match(next, /^ {2}await guardLedger\(context, rig/, file);
    }
  }
  assert.deepEqual(opened, { 'support/bound-gift.ts': 1, 'support/browser.ts': 2, 'support/username-gift.ts': 2, 'rehearsal/thanks-kit.ts': 1 });
});

test('every route of our own server that hands signed bytes on is refused in the browser, by name', () => {
  const routes = readdirSync(join(ROOT, 'server/src/routes'), { recursive: true }).map(String).filter((name) => name.endsWith('.ts') && !name.includes('__tests__'));
  const relays = routes.filter((name) => /\b(sendTransaction|submitTransaction|submitAsyncTransaction|submitTx)\(/.test(readFileSync(join(ROOT, 'server/src/routes', name), 'utf8'))).sort();
  assert.deepEqual(relays, ['envelope-mvp.ts', 'stellar.ts'], 'a new one has to be named in OWN_RELAYS (tests/rig/support/ledger-guard.ts)');
  const guard = readFileSync(join(ROOT, 'tests/rig/support/ledger-guard.ts'), 'utf8');
  assert.equal(guard.match(/\\\/api\\\/\(stellar\|envelope-mvp\)\\\/submit/g).length, 2, 'in the pattern that is watched and in the one that is refused');
});
