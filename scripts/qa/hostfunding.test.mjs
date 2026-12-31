// Host funding from USDC on the harness's own ledger (network.mjs, fixture.mjs; the scenario is "--only hostusdc" in
// studio.mjs): the refusal of a live run, the guard's intent for approval 1, the simulated ledger's new operations
// (an account's own trustline, the strict-receive conversion and its price list), and the sealed simulation, in
// which the process holds Horizon Testnet's real address and can reach nothing but this machine.
//
// Every read below goes through the server's own code (its reader, its Testnet market object, its decoder of a
// conversion's ledger record), so what the simulated ledger answers is held against what the server requires of it.
// Nothing here asks a real network anything. Wherever an address is needed for a request that must be refused, it is
// one that resolves nowhere (.invalid), and it is used only after the closure it tests has been looked at.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { connect, createServer, Socket } from 'node:net';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  guard,
  onlyScenario,
  wallets,
  hostFundingSettings,
  horizon,
  CIRCLE_TESTNET_USDC,
  LIVE_HOST_FUNDING_REFUSED,
  LiveHostFundingRefused,
  socketFolder,
  socketUrl,
  refuseLiveHostFunding,
  liveHostFundingAllowed,
} from './fixture.mjs';
import {
  network,
  checkIntent,
  checkConversionCeiling,
  fundedRoles,
  conversionPriceQuestionExpected,
  livePriceQuestion,
  changedQuoteTerms,
  signableIn,
  QUOTE_TERMS,
  stroops,
} from './network.mjs';
import { horizonReader, ledgerTransaction } from '../../server/src/lib/deposit-history.ts';
import { ConversionError, TestnetHorizon, buildConversion, decodeConversion, readAccount } from '../../server/src/lib/studio-conversion-ledger.ts';

const WORDS = 'live host funding from USDC waits for its own review and approval: this scenario runs on the simulated ledger only';
const NOWHERE = 'https://offline.invalid';
process.env.NETWORK_PASSPHRASE = Networks.TESTNET;
process.env.HORIZON_URL = NOWHERE;
process.env.USDC_ISSUER = CIRCLE_TESTNET_USDC;

const keys = wallets();
const announced = [];
// Sealed, with Circle's Testnet issuer as the simulated USDC's (its public address; this ledger has no key of it).
// If any closure were not in place this line would throw, and the address below would never be set.
// It is the host funding scenario's own run, with a ceiling of 14 USDC on a conversion (the simulated book asks 13.2 for 6 XLM).
const CEILING = 140000000n;
const net = network(false, keys, { sealed: true, simIssuer: CIRCLE_TESTNET_USDC, hostFundingRun: true, conversionCeiling: CEILING, beforeForward: (entry) => announced.push(entry) });
const owner = keys.owner.publicKey();
const pool = keys.pool.publicKey();
const scanner = keys.scanner.publicKey();
const DUE = 60000000n; // 6 XLM
const MAX = 132660000n; // 13.2 USDC at the book's 2.2, plus 0.5 per cent, rounded up

test.after(() => {
  // The harness's fetch stays in place (nothing may reach a network from this process, also afterwards); the address
  // goes back to one that resolves nowhere.
  process.env.HORIZON_URL = NOWHERE;
});

/** The reader's and the market's requests go out through fetch: asked only while every closure is in place. */
const closed = () => assert.equal(net.outbound().closed, true);
const refusedSoFar = () => net.outbound().refused.length;
const terms = (tx, max = MAX) => ({
  txHash: tx.hash().toString('hex'),
  ownerWallet: owner,
  issuer: CIRCLE_TESTNET_USDC,
  destAtomic: DUE,
  sendMaxAtomic: max,
  networkFeeAtomic: 100n,
  network: Networks.TESTNET,
});
/** The conversion as the server builds it (buildConversion), on the account as the ledger shows it now, signed by the organizer. */
async function conversion(max = MAX) {
  closed();
  const account = await horizonReader.account(owner);
  const tx = buildConversion(
    {
      ownerWallet: owner,
      issuer: CIRCLE_TESTNET_USDC,
      destAtomic: DUE,
      sendMaxAtomic: max,
      networkFeeAtomic: 100n,
      network: Networks.TESTNET,
      sequence: BigInt(account.sequence) + 1n,
      validUntil: new Date((Math.floor(net.now() / 1000) + 60) * 1000),
    },
    pool,
  );
  tx.sign(keys.owner);
  return tx;
}

test('a live run of host funding from USDC is refused at the arguments, at the settings and at the network object, with the words', () => {
  assert.equal(LIVE_HOST_FUNDING_REFUSED, WORDS);
  for (const args of [
    ['--testnet', '--only', 'hostusdc'],
    ['--only', 'hostusdc', '--testnet'],
  ]) {
    // Either check, whichever is asked first, and whatever the environment says.
    assert.throws(() => guard(args, {}), { name: 'LiveHostFundingRefused', message: WORDS });
    assert.throws(() => guard(args, { NODE_ENV: 'production' }), { name: 'LiveHostFundingRefused', message: WORDS });
    assert.throws(() => onlyScenario(args), (e) => e instanceof LiveHostFundingRefused && e.message === WORDS);
  }
  // On the simulated ledger the scenario exists; no other argument is let in beside it.
  assert.equal(guard(['--only', 'hostusdc'], {}), false);
  assert.equal(onlyScenario(['--only', 'hostusdc']), 'hostusdc');
  assert.throws(() => guard(['--only', 'hostusdc', '--mainnet'], {}));
  // The other scenarios are what they were.
  assert.equal(guard(['--testnet', '--only', 'usdc'], {}), true);
  assert.equal(onlyScenario(['--testnet', '--only', 'usdc']), 'usdc');
  assert.throws(() => onlyScenario(['--testnet', '--only', 'reservation']), /simulated ledger only/);
  assert.throws(() => onlyScenario(['--only', 'everything']));
  // Its settings are refused for a live run, and are only the two switches otherwise (never an address).
  assert.throws(() => hostFundingSettings(true), { message: WORDS });
  assert.deepEqual(hostFundingSettings(false), { STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_FUNDING_TESTNET: 'true' });
  // And a network object for it is never made on Testnet: refused at its first line, before anything is replaced or asked.
  assert.throws(() => network(true, keys, { sealed: true }), { message: WORDS });
  assert.throws(() => network(true, keys, { simIssuer: CIRCLE_TESTNET_USDC }), { message: WORDS });
});

test('the refusal as a person meets it: the words on the screen, exit code 1, and no record written or written over', { skip: process.env.QA_SKIP_SPAWN === '1' }, () => {
  // The harness itself is started with the refused arguments. Were the refusal ever missing, this child could still
  // start nothing: its environment says "production" (the next line of the same check refuses that), and names a
  // database address that is not loopback (refused before Docker or any key exists).
  const records = ['studio-simulation', 'studio-testnet', 'studio-simulation-hostusdc', 'studio-testnet-hostusdc'].map((name) => 'test-results/' + name + '.json');
  const state = () =>
    records.map((file) => {
      try {
        const s = statSync(file);
        return [file, s.size, s.mtimeMs];
      } catch {
        return [file, null, null];
      }
    });
  for (const args of [
    ['--testnet', '--only', 'hostusdc'],
    ['--only', 'hostusdc', '--testnet'],
  ]) {
    const before = state();
    const child = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/qa/studio.mjs', ...args], {
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', NODE_ENV: 'production', NOVAGIFT_QA_DATABASE_URL: 'postgres://refused.invalid/none' },
      encoding: 'utf8',
      timeout: 120000,
    });
    assert.equal(child.status, 1);
    assert.deepEqual(child.stdout.trim().split('\n'), ['REFUSED ' + WORDS, 'HARNESS-RESULT FAIL checks=0']);
    assert.deepEqual(state(), before);
  }
});

test('the sealed simulation holds Horizon Testnet\'s address, answers its root as Testnet, and lets nothing else out', async () => {
  const out = net.outbound();
  assert.deepEqual([out.sealed, out.closed, out.horizonUrl, out.refused], [true, true, horizon, []]);
  assert.equal(process.env.HORIZON_URL, 'https://horizon-testnet.stellar.org');
  assert.equal(process.env.USDC_ISSUER, CIRCLE_TESTNET_USDC);
  for (const name of ['accounts', 'transactions', 'feeStats', 'root', 'friendbot', 'strictReceivePaths', 'submitAsyncTransaction', 'checkMemoRequired', 'fetchTimebounds']) {
    assert.ok(out.sealedSdkMethods.includes(name), name);
  }
  for (const name of ['loadAccount', 'fetchBaseFee', 'submitTransaction']) assert.ok(!out.sealedSdkMethods.includes(name), name);
  await net.setup();

  // The server's own Testnet market object accepts this address and this issuer and no other, and its live check
  // (Horizon's root answer must name Testnet's passphrase) is answered by the simulated ledger.
  assert.throws(() => new TestnetHorizon(NOWHERE, CIRCLE_TESTNET_USDC), ConversionError);
  assert.throws(() => new TestnetHorizon(horizon, Keypair.random().publicKey()), ConversionError);
  closed();
  const market = new TestnetHorizon(horizon, CIRCLE_TESTNET_USDC);
  const readsBefore = net.reads.length;
  await market.assertLive();
  assert.deepEqual(net.reads.slice(readsBefore), ['root']);
  assert.equal(refusedSoFar(), 0);

  // fetch: another address, a Horizon path the app never asks for, and anything but a read are refused and noted.
  closed();
  await assert.rejects(fetch('https://sealed.invalid/anything?with=a-query'), /Unexpected request/);
  await assert.rejects(fetch(horizon + '/offers'), /Unexpected request/);
  await assert.rejects(fetch(horizon + '/transactions', { method: 'POST', body: 'tx=none' }), /Unexpected request/);
  await assert.rejects(fetch(horizon + '/paths/strict-receive?source_assets=native&destination_amount=6.0000000&destination_asset_type=native'), /Unexpected request/);
  // The SDK's Horizon client: every method but the three the harness answers itself is a refusal, on any client.
  assert.throws(() => net.server.feeStats(), /Unexpected request/);
  assert.throws(() => net.server.accounts(), /Unexpected request/);
  assert.throws(() => net.server.friendbot(owner), /Unexpected request/);
  const fresh = new net.server.constructor('https://sealed.invalid');
  assert.throws(() => fresh.submitAsyncTransaction({}), /Unexpected request/);
  // The SDK's transport, also on a client made after the seal, also when it is used directly.
  await assert.rejects(fresh.httpClient.get('https://sealed.invalid/accounts/nobody?cursor=1'));
  await assert.rejects(net.server.httpClient.post('https://sealed.invalid/transactions', 'tx=none'));
  // A socket to anything but this machine, however it is asked for, before any name is looked up.
  assert.throws(() => new Socket().connect(443, 'sealed.invalid'), /Unexpected request/);
  assert.throws(() => new Socket().connect({ host: 'sealed.invalid', port: 443 }), /Unexpected request/);
  assert.throws(() => connect({ host: 'sealed.invalid', port: 8443 }), /Unexpected request/);
  // This machine is itself only by NUMBER: its name is refused like any other name. And a socket FILE is refused
  // unless it is the run's own database's (this network was given none, so every file is refused).
  assert.throws(() => connect({ host: 'localhost', port: 1 }), /Unexpected request/);
  assert.throws(() => connect({ path: '/nowhere/of/this/run/x.sock' }), /Unexpected request/);
  const deliberate = [
    { via: 'fetch', method: 'GET', to: 'https://sealed.invalid/anything' },
    { via: 'fetch', method: 'GET', to: horizon + '/offers' },
    { via: 'fetch', method: 'POST', to: horizon + '/transactions' },
    { via: 'fetch', method: 'GET', to: horizon + '/paths/strict-receive' },
    { via: 'the SDK (Horizon.Server.feeStats)', method: 'GET', to: horizon + '/' },
    { via: 'the SDK (Horizon.Server.accounts)', method: 'GET', to: horizon + '/' },
    { via: 'the SDK (Horizon.Server.friendbot)', method: 'GET', to: horizon + '/' },
    { via: 'the SDK (Horizon.Server.submitAsyncTransaction)', method: 'GET', to: 'https://sealed.invalid/' },
    { via: 'the SDK transport (axios)', method: 'GET', to: 'https://sealed.invalid/accounts/nobody' },
    { via: 'the SDK transport (axios)', method: 'POST', to: 'https://sealed.invalid/transactions' },
    { via: 'a socket', method: 'CONNECT', to: 'sealed.invalid:443' },
    { via: 'a socket', method: 'CONNECT', to: 'sealed.invalid:443' },
    { via: 'a socket', method: 'CONNECT', to: 'sealed.invalid:8443' },
    { via: 'a socket', method: 'CONNECT', to: 'localhost:1' },
    { via: 'a socket', method: 'CONNECT', to: "a socket file that is not this run's database" },
  ];
  assert.deepEqual(net.outbound().refused, deliberate);
  // This machine itself stays reachable (the routes under test and PostgreSQL are on loopback).
  const local = createServer((socket) => socket.end());
  await new Promise((resolve) => local.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: local.address().port }, () => socket.end());
    socket.on('close', resolve);
    socket.on('error', reject);
  });
  await new Promise((resolve) => local.close(resolve));
  assert.equal(net.outbound().refused.length, 15);
  assert.equal(net.outbound().closed, true);
  // With these fifteen on its list the final verification FAILS, as it must for any run that met a refusal.
  assert.throws(() => net.verify(), /refused on its way out/);
  // They were caused here on purpose. They are set aside only when named exactly; a list that is not exactly
  // what was noted (one missing, or one changed) takes nothing away.
  assert.throws(() => net.acknowledgeRefused(deliberate.slice(1)));
  assert.throws(() => net.acknowledgeRefused(deliberate.map((r, i) => (i === 0 ? { ...r, to: 'https://sealed.invalid/other' } : r))));
  assert.equal(net.outbound().refused.length, 15);
  net.acknowledgeRefused(deliberate);
  assert.deepEqual([net.outbound().refused, net.outbound().acknowledged, net.outbound().closed], [[], 15, true]);
  net.verify(); // nothing else was refused, nothing announced is outstanding
});

test('the guard takes approval 1 as a self-payment with an exact amount, a maximum, the pinned issuer and an empty path, and nothing else', () => {
  const usdc = new Asset('USDC', CIRCLE_TESTNET_USDC);
  const build = ({ destination = owner, sendAsset = usdc, destAsset = Asset.native(), sendMax = '13.266', destAmount = '6', path = [], memo = null, network: passphrase = Networks.TESTNET, extra = false, opSource = owner } = {}) => {
    const op = Operation.pathPaymentStrictReceive({ source: opSource, destination, sendAsset, sendMax, destAsset, destAmount, path });
    const b = new TransactionBuilder(new Account(owner, '10'), { fee: '100', networkPassphrase: passphrase }).addOperation(op);
    if (extra) b.addOperation(op);
    if (memo) b.addMemo(Memo.text(memo));
    return b.setTimeout(60).build();
  };
  const intent = [owner, owner, '6', 'pathPaymentStrictReceive', null, null, MAX.toString()];
  checkIntent(build(), ...intent);
  checkIntent(build({ opSource: undefined }), ...intent); // the operation may leave its source to the transaction
  // Each of these is another transaction than the one the organizer was shown.
  for (const [what, other] of [
    ['another destination', { destination: scanner }],
    ['a higher maximum', { sendMax: '13.2660001' }],
    ['a lower maximum', { sendMax: '13.2659999' }],
    ['another amount of XLM', { destAmount: '6.0000001' }],
    ['another issuer', { sendAsset: new Asset('USDC', Keypair.random().publicKey()) }],
    ['another asset of the pinned issuer', { sendAsset: new Asset('USDX', CIRCLE_TESTNET_USDC) }],
    ['XLM for XLM', { sendAsset: Asset.native() }],
    ['USDC for USDC', { destAsset: usdc }],
    ['a route through another asset', { path: [new Asset('EURC', Keypair.random().publicKey())] }],
    ['a memo', { memo: 'NG-QAFAKE2345' }],
    ['another network', { network: Networks.PUBLIC }],
    ['a second operation', { extra: true }],
    ['another source for the operation', { opSource: scanner }],
  ]) {
    assert.throws(() => checkIntent(build(other), ...intent), what);
  }
  // The intent itself must name the same account twice, a maximum, no memo and no minimum of the other kind.
  assert.throws(() => checkIntent(build({ destination: scanner }), owner, scanner, '6', 'pathPaymentStrictReceive', null, null, MAX.toString()));
  assert.throws(() => checkIntent(build(), owner, owner, '6', 'pathPaymentStrictReceive', null, null));
  assert.throws(() => checkIntent(build(), owner, owner, '6', 'pathPaymentStrictReceive', null, null, '0'));
  assert.throws(() => checkIntent(build(), owner, owner, '6', 'pathPaymentStrictReceive', null, '1', MAX.toString()));
  assert.throws(() => checkIntent(build({ memo: 'NG-QAFAKE2345' }), owner, owner, '6', 'pathPaymentStrictReceive', 'NG-QAFAKE2345', null, MAX.toString()));
  // It is not a payment, and a payment is not it.
  assert.throws(() => checkIntent(build(), owner, owner, '6', 'payment'));
  assert.throws(() => checkIntent(build(), owner, owner, '6', 'pathPaymentStrictSend', null, MAX.toString()));
  const payment = new TransactionBuilder(new Account(owner, '10'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: owner, asset: Asset.native(), amount: '6' }))
    .setTimeout(60)
    .build();
  assert.throws(() => checkIntent(payment, ...intent));
  checkIntent(payment, owner, owner, '6', 'payment'); // (the guard's reading of a payment is what it was)
});

test('the organizer\'s trustline is a transaction of their own: checked, announced before it is applied, and on the ledger', async () => {
  closed();
  const refusedBefore = refusedSoFar();
  const market = new TestnetHorizon(horizon, CIRCLE_TESTNET_USDC);
  // Before it: the account answer is readable by the server's conversion and has no line for this USDC.
  const bare = readAccount(await horizonReader.account(owner), owner);
  assert.throws(() => market.checkConversion(bare, { minimum: 1n }, 0n), (e) => e instanceof ConversionError && e.code === 'no_trustline');
  const forwarded = net.forwarded();
  const sequence = await net.sequenceOf(owner);
  const xlmBefore = await net.balance(owner);
  const hash = await net.ownTrustline(keys.owner);
  assert.match(hash, /^[0-9a-f]{64}$/);
  // Written down before it left: its count, kind, hash, source, WHO CARRIES IT, and the digest of its signed bytes.
  assert.deepEqual({ ...announced.at(-1), envelopeSha256: 'looked at below' }, { n: forwarded + 1, kind: 'changeTrust', hash, source: owner, to: null, carrier: 'this process', envelopeSha256: 'looked at below' });
  assert.match(announced.at(-1).envelopeSha256, /^[0-9a-f]{64}$/);
  assert.equal(net.forwarded(), forwarded + 1);
  assert.deepEqual(net.submissions.at(-1), { hash, to: null, fault: null });
  assert.equal((await net.sequenceOf(owner)) - sequence, 1n);
  assert.equal(xlmBefore - (await net.balance(owner)), 100n); // its fee and nothing else
  assert.deepEqual(await net.feeOf(hash), { ledger: (await net.sentBy(owner)).at(-1).ledger, successful: true, feeChargedStroops: '100', feeBidStroops: '100', envelopeSha256: announced.at(-1).envelopeSha256 }); // the bid, and the signed bytes as one figure, are read from the envelope the ledger keeps: the figure is the one written down before it left
  // The account answer now carries the line with every field the server's conversion reads (readAccount), empty and authorized.
  const account = readAccount(await horizonReader.account(owner), owner);
  const line = account.balances.find((b) => b.asset_code === 'USDC');
  assert.deepEqual(
    [line.asset_type, line.asset_issuer, line.balance, line.selling_liabilities, line.is_authorized],
    ['credit_alphanum4', CIRCLE_TESTNET_USDC, '0.0000000', '0.0000000', true],
  );
  // Authorized, and holding nothing yet: the server says so, and names no amount.
  assert.throws(() => market.checkConversion(account, { minimum: 1n }, 0n), (e) => e instanceof ConversionError && e.code === 'insufficient_usdc');
  assert.equal(refusedSoFar(), refusedBefore); // nothing was refused on the way
});

test('the setup purchase and the price list: XLM into USDC to oneself, then what exactly 6 XLM costs, by the direct route or not at all', async () => {
  const refusedBefore = refusedSoFar();
  const bought = await net.exchange('unit-buys-usdc', [owner, owner, '10', 'pathPaymentStrictSend', null, '217800000'], async () => {
    const tx = new TransactionBuilder(await net.server.loadAccount(owner), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(
        Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destination: owner, destAsset: new Asset('USDC', CIRCLE_TESTNET_USDC), destMin: '21.78', path: [] }),
      )
      .setTimeout(120)
      .build();
    tx.sign(keys.owner);
    return (await net.server.submitTransaction(tx)).hash;
  });
  assert.deepEqual([bought.usdcBoughtAtomic, bought.xlmSpentAtomic, bought.feeChargedStroops, bought.failedFirst], [220000000n, 100000000n, '100', []]);
  assert.equal(await net.usdcBalance(owner), 220000000n);
  assert.equal(announced.at(-1).kind, 'pathPaymentStrictSend');

  closed();
  const market = new TestnetHorizon(horizon, CIRCLE_TESTNET_USDC);
  const readsBefore = net.reads.length;
  assert.equal(await market.quote(DUE), 132000000n); // 6 XLM at 2.2 USDC each, through the server's own reading of the answer
  assert.deepEqual(net.reads.slice(readsBefore), ['paths-receive']);
  assert.equal(market.checkConversion(readAccount(await horizonReader.account(owner), owner), MAX, 200n), await net.sequenceOf(owner));
  // The cost is rounded up to a whole stroop, as a strict receive is: one stroop of XLM costs 2.2 stroops of USDC, so 3.
  assert.equal(await market.quote(1n), 3n);
  assert.equal(await market.quote(5n), 11n); // and nothing is added where the price is a whole number of stroops
  // A book too thin for the amount offers no route: the server's reading of the empty answer is no_route.
  // It asks for the pool of the two before it says so, and this ledger has none.
  net.setMarket({ xlmDepth: DUE - 1n });
  const readsOfNoRoute = net.reads.length;
  await assert.rejects(market.quote(DUE), (e) => e instanceof ConversionError && e.code === 'no_route');
  assert.deepEqual(net.reads.slice(readsOfNoRoute), ['paths-receive', 'pool']);
  net.setMarket({ xlmDepth: stroops('1000000') });
  assert.equal(await market.quote(DUE), 132000000n);
  assert.equal(refusedSoFar(), refusedBefore);
});

test('the conversion on the ledger: above its maximum it fails, costs its fee and spends nothing; inside it, exactly the XLM arrives and the server\'s decoder reads both', async () => {
  const refusedBefore = refusedSoFar();
  const intent = [owner, owner, '6', 'pathPaymentStrictReceive', null, null, MAX.toString()];
  const before = { xlm: await net.balance(owner), usdc: await net.usdcBalance(owner) };
  const forwarded = net.forwarded();
  let failed;
  const done = await net.exchange('unit-conversion', intent, async () => {
    // The price moved past the maximum between the quote and the ledger: 6 XLM would cost 18 USDC.
    net.setMarket({ rate: '3' });
    failed = await conversion();
    await assert.rejects(net.server.submitTransaction(failed, { skipMemoRequiredCheck: true }), (e) => {
      const codes = e.response?.data?.extras?.result_codes;
      return e.response?.status === 400 && codes?.transaction === 'tx_failed' && codes?.operations?.[0] === 'op_over_source_max';
    });
    assert.deepEqual([(await net.balance(owner)) - before.xlm, (await net.usdcBalance(owner)) - before.usdc], [-100n, 0n]);
    // Inside the allowance: a new transaction with the same terms (the failed one used its sequence number).
    net.setMarket({ rate: '2.2044' });
    const good = await conversion();
    assert.notEqual(good.hash().toString('hex'), failed.hash().toString('hex'));
    return (await net.server.submitTransaction(good, { skipMemoRequiredCheck: true })).hash;
  });
  assert.equal(net.forwarded() - forwarded, 2); // both were handed to the ledger, and both were announced first
  assert.deepEqual(announced.slice(-2).map((e) => [e.kind, e.source, e.to]), [
    ['pathPaymentStrictReceive', owner, owner],
    ['pathPaymentStrictReceive', owner, owner],
  ]);
  const failedHash = failed.hash().toString('hex');
  assert.deepEqual(done.failedFirst.map((t) => [t.hash, t.successful, t.feeChargedStroops]), [[failedHash, false, '100']]);
  assert.deepEqual([done.usdcSpentAtomic, done.xlmReceivedAtomic, done.feeChargedStroops], [132264000n, DUE, '100']);
  assert.deepEqual(
    [done.onLedger.source, done.onLedger.destination, done.onLedger.sendAsset, done.onLedger.sendMaxAtomic, done.onLedger.destAsset, done.onLedger.destAtomic, done.onLedger.pathLength],
    [owner, owner, 'USDC:' + CIRCLE_TESTNET_USDC, MAX.toString(), 'XLM', DUE.toString(), 0],
  );
  assert.deepEqual([done.onLedger.receivedBy, done.onLedger.receivedAsset, done.onLedger.receivedAtomic, done.onLedger.spentAtomic], [owner, 'XLM', DUE.toString(), '132264000']);
  // The organizer's wallet, from before the failed attempt: USDC down by what was spent, XLM up by 6 less the two fees.
  assert.deepEqual([(await net.balance(owner)) - before.xlm, before.usdc - (await net.usdcBalance(owner))], [DUE - 200n, 132264000n]);
  assert.equal(await net.usdcCredits(owner), 1); // the purchase; a conversion is not a credit of USDC

  // The server's own reading of both records, as its confirm reads them: the record by hash, and for the one that
  // succeeded its one operation.
  closed();
  const good = ledgerTransaction(await horizonReader.transaction(done.hash), Networks.TESTNET);
  const operations = await horizonReader.transactionOperations(done.hash);
  const goodTx = TransactionBuilder.fromXDR(good.record.envelope_xdr, Networks.TESTNET);
  assert.deepEqual(decodeConversion(good, operations, terms(goodTx)), { state: 'CONVERTED', ledger: done.ledger, feeChargedAtomic: 100n, actualSourceAtomic: 132264000n });
  const bad = ledgerTransaction(await horizonReader.transaction(failedHash), Networks.TESTNET);
  assert.equal(bad.record.successful, false);
  assert.deepEqual(decodeConversion(bad, null, terms(failed)), { state: 'FAILED', ledger: bad.record.ledger, feeChargedAtomic: 100n, failureCode: 'op_over_source_max' });
  // Held against other terms than its own, the same record is not that conversion.
  assert.throws(() => decodeConversion(good, operations, { ...terms(goodTx), sendMaxAtomic: MAX + 1n }));
  assert.throws(() => decodeConversion(good, operations, { ...terms(goodTx), destAtomic: DUE + 1n }));
  // Both are in the organizer's history, where the reservation's look reads them; neither is a payment to anyone.
  const history = await horizonReader.accountTransactions(owner, { order: 'asc', limit: 200, includeFailed: true });
  assert.deepEqual(history._embedded.records.slice(-2).map((r) => [r.hash, r.successful]), [[failedHash, false], [done.hash, true]]);
  assert.equal(await net.balance(pool), 0n);
  net.verify();
  assert.equal(refusedSoFar(), refusedBefore);
});

test('after a halt no trustline is forwarded either: it is stopped at the same gate as every submission', async () => {
  const forwarded = net.forwarded();
  net.halt('the run was interrupted');
  await assert.rejects(net.ownTrustline(keys.scanner), /nothing more is forwarded: the run was interrupted/);
  assert.equal(net.forwarded(), forwarded);
  assert.equal(await net.usdcBalance(scanner), 0n);
  assert.deepEqual((await net.sentBy(scanner)).length, 0);
  assert.throws(() => net.verify()); // the refusal is on the guard's record
});

test('a conversion the guard was not told to expect, or told differently, never reaches the ledger', async () => {
  // (The network object is halted by now. That changes nothing here: the guard's own check comes before that gate.)
  const forwarded = net.forwarded();
  const usdcBefore = await net.usdcBalance(owner);
  // Nothing is expected: the organizer's own conversion is refused like any unannounced transaction.
  await assert.rejects(net.server.submitTransaction(await conversion()), /unexpected transaction/);
  // Expected with a lower maximum than the transaction carries: refused, and the exchange fails with it.
  await assert.rejects(
    net.exchange('unit-wrong-maximum', [owner, owner, '6', 'pathPaymentStrictReceive', null, null, (MAX - 1n).toString()], async () => (await net.server.submitTransaction(await conversion())).hash),
    /unexpected transaction/,
  );
  // Announced exactly as it is built, but with a maximum above the ceiling this run set for a conversion: the guard
  // holds that ceiling itself and refuses it, whatever was announced and matched. (The intent of the refusal above
  // is still announced: it is forgotten first, which is possible only because the guard has already refused.)
  net.abandonAnnounced();
  const above = CEILING + 1n;
  await assert.rejects(
    net.exchange('unit-above-the-ceiling', [owner, owner, '6', 'pathPaymentStrictReceive', null, null, above.toString()], async () => (await net.server.submitTransaction(await conversion(above))).hash),
    /above the ceiling of this run/,
  );
  assert.equal(net.forwarded(), forwarded);
  assert.equal(await net.usdcBalance(owner), usdcBefore);
  assert.throws(() => net.verify()); // the refusals are on the guard's record: a run that met them fails
});

test("the guard's own ceiling on a conversion, and the direct route of an account's exchange with itself", async () => {
  const usdc = new Asset('USDC', CIRCLE_TESTNET_USDC);
  const signed = (operation) => {
    const tx = new TransactionBuilder(new Account(owner, '7'), { fee: '100', networkPassphrase: Networks.TESTNET }).addOperation(operation).setTimeout(60).build();
    tx.sign(keys.owner);
    return TransactionBuilder.fromXDR(tx.toXDR(), Networks.TESTNET);
  };
  const receive = (sendMax) => signed(Operation.pathPaymentStrictReceive({ sendAsset: usdc, sendMax, destination: owner, destAsset: Asset.native(), destAmount: '6', path: [] }));
  // At the ceiling and under it: passes. One stroop above: refused. A run that set no ceiling: no conversion passes at all.
  checkConversionCeiling(receive('12'), 120000000n);
  checkConversionCeiling(receive('9.6480000'), 120000000n);
  assert.throws(() => checkConversionCeiling(receive('12.0000001'), 120000000n), /above the ceiling of this run/);
  assert.throws(() => checkConversionCeiling(receive('9.6480000'), null), /set no ceiling/);
  assert.throws(() => checkConversionCeiling(receive('9.6480000'), 0n));
  assert.throws(() => checkConversionCeiling(receive('9.6480000'), '120000000')); // a ceiling is a number of stroops, not a text
  // It judges conversions only: any other transaction given to it is refused.
  const send = (path, destination = owner) => signed(Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destination, destAsset: usdc, destMin: '15.84', path }));
  assert.throws(() => checkConversionCeiling(send([]), 120000000n));
  // The setup purchase is an account's exchange with itself: by the direct route, or the guard refuses it.
  checkIntent(send([]), owner, owner, '10', 'pathPaymentStrictSend', null, '158400000');
  assert.throws(() => checkIntent(send([new Asset('XYZ', CIRCLE_TESTNET_USDC)]), owner, owner, '10', 'pathPaymentStrictSend', null, '158400000'));
  // (A payout to ANOTHER account is the worker's gift of the gift trial: its route is the server's own and is not judged here.)
  checkIntent(send([new Asset('XYZ', CIRCLE_TESTNET_USDC)], scanner), owner, scanner, '10', 'pathPaymentStrictSend', null, '158400000');
});

test('a live run of host funding asks Friendbot for its three accounts only, and the price question of approval 1 is expected only where it belongs', () => {
  assert.deepEqual(fundedRoles(true, true), ['owner', 'operator', 'scanner']); // the live host funding run: three
  assert.deepEqual(fundedRoles(true, false), ['owner', 'operator', 'scanner', 'usdcGuest']); // the gift trial: its four, as it ran
  assert.deepEqual(fundedRoles(false, true), ['owner', 'operator', 'scanner', 'usdcGuest', 'fickleGuest']); // simulated: as before
  assert.deepEqual(fundedRoles(false, false), ['owner', 'operator', 'scanner', 'usdcGuest', 'fickleGuest']);
  const expected = (live, hostFundingRun, keyed, sealed, pinnedIssuer) => conversionPriceQuestionExpected({ live, hostFundingRun, keyed, sealed, pinnedIssuer });
  // On Testnet: only the host funding run that holds the key. Not that run without the key; not the gift trial with it.
  assert.equal(expected(true, true, true, false, false), true);
  assert.equal(expected(true, true, false, false, false), false);
  assert.equal(expected(true, false, true, false, false), false);
  assert.equal(expected(true, false, false, false, false), false);
  assert.equal(expected(true, false, false, true, true), false); // what is true of a simulated ledger opens nothing live
  // Simulated: only a ledger made for host funding (sealed, or with a pinned issuer); the key opens nothing there.
  assert.equal(expected(false, false, false, true, false), true);
  assert.equal(expected(false, false, false, false, true), true);
  assert.equal(expected(false, true, true, false, false), false);
  assert.equal(expected(false, false, false, false, false), false);
  // And on Testnet the question itself: a read, for exactly the run's amount (6 XLM), or it is not let through.
  assert.equal(livePriceQuestion('GET', '6.0000000', 60000000n), true);
  assert.equal(livePriceQuestion(undefined, '6', 60000000n), true); // no method named is a read; 6 and 6.0000000 are one amount
  assert.equal(livePriceQuestion('get', '6.0', 60000000n), true);
  for (const [method, amount, due] of [
    ['POST', '6.0000000', 60000000n],
    ['HEAD', '6.0000000', 60000000n],
    ['GET', '0', 60000000n],
    ['GET', '0.0000000', 60000000n],
    ['GET', '6.0000001', 60000000n],
    ['GET', '5.9999999', 60000000n],
    ['GET', '60000000', 60000000n],
    ['GET', '-6', 60000000n],
    ['GET', '6e0', 60000000n],
    ['GET', '', 60000000n],
    ['GET', null, 60000000n],
    ['GET', '6.0000000', null], // a run that named no amount may ask no price
    ['GET', '6.0000000', 0n],
    ['GET', '6.0000000', 60000000], // the amount is a number of stroops as a bigint, nothing looser
  ])
    assert.equal(livePriceQuestion(method, amount, due), false, String(method) + ' ' + String(amount) + ' ' + String(due));
});

test('a database supplied as a socket folder: its address is that folder and nothing else', () => {
  const folder = '/tmp/ngqa-db-example/s';
  const good = 'postgresql://postgres@localhost/novagift_qa?host=' + encodeURIComponent(folder);
  const u = socketUrl(good, folder);
  assert.deepEqual([u.hostname, u.port, u.pathname, u.searchParams.get('host')], ['localhost', '', '/novagift_qa', folder]);
  for (const bad of [
    'postgresql://postgres@localhost:5432/novagift_qa?host=' + encodeURIComponent(folder), // a port: a network address
    'postgresql://postgres:secret@localhost/novagift_qa?host=' + encodeURIComponent(folder), // a password is not part of it
    'postgresql://postgres@127.0.0.1/novagift_qa?host=' + encodeURIComponent(folder), // a number where only the word may stand
    'postgresql://postgres@db.invalid/novagift_qa?host=' + encodeURIComponent(folder), // another host
    'postgresql://postgres@localhost/another?host=' + encodeURIComponent(folder), // another database
    'postgresql://postgres@localhost/novagift_qa?host=' + encodeURIComponent(folder + '/other'), // another folder
    'postgresql://postgres@localhost/novagift_qa?host=' + encodeURIComponent(folder) + '&sslmode=disable', // a second parameter
    'postgresql://postgres@localhost/novagift_qa?host=' + encodeURIComponent(folder) + '&host=' + encodeURIComponent(folder), // the parameter twice
    'postgresql://postgres@localhost/novagift_qa', // no folder at all
    'postgresql://postgres@localhost/novagift_qa?host=' + encodeURIComponent(folder) + '#x', // a fragment
    'http://postgres@localhost/novagift_qa?host=' + encodeURIComponent(folder), // not a database address
  ])
    assert.throws(() => socketUrl(bad, folder), /socket folder required/, bad.replace(/:\/\/[^@]*@/, '://'));
  // The folder itself is checked on the disk before anything is asked of it: one that is not there is refused.
  assert.throws(() => socketFolder('/nowhere/of/this/run/s'));
  assert.throws(() => socketFolder('relative/s'), /plain absolute path/);
  assert.throws(() => socketFolder('/tmp/with space/s'), /plain absolute path/);
  assert.throws(() => socketFolder('/tmp/a/../s'), /plain absolute path/);
  // And never for a live run: the socket folder with --testnet is refused at the arguments.
  assert.throws(() => guard(['--testnet', '--only', 'usdc'], { NOVAGIFT_QA_DB_SOCKET_FOLDER: folder }), /simulated runs only/);
  assert.throws(() => guard(['--testnet'], { NOVAGIFT_QA_DB_SOCKET_FOLDER: folder }), /simulated runs only/);
  assert.equal(guard(['--only', 'usdc'], { NOVAGIFT_QA_DB_SOCKET_FOLDER: folder }), false);
});

test('a live run of host funding starts only with the key of an approved procedure, and with exactly its word', () => {
  const key = { NOVAGIFT_QA_LIVE_HOST_FUNDING: 'one-approved-testnet-run' };
  const args = ['--testnet', '--only', 'hostusdc'];
  // Without the key, with another word, or with the word under another name: refused as before, at every door.
  for (const env of [{}, { NOVAGIFT_QA_LIVE_HOST_FUNDING: 'yes' }, { NOVAGIFT_QA_LIVE_HOST_FUNDING: '' }, { NOVAGIFT_QA_LIVE_HOST_FUNDING: 'ONE-APPROVED-TESTNET-RUN' }, { LIVE_HOST_FUNDING: 'one-approved-testnet-run' }]) {
    assert.throws(() => refuseLiveHostFunding(args, env), LiveHostFundingRefused);
    assert.throws(() => guard(args, env), LiveHostFundingRefused);
    assert.throws(() => onlyScenario(args, env), LiveHostFundingRefused);
    assert.throws(() => hostFundingSettings(true, env), LiveHostFundingRefused);
    assert.equal(liveHostFundingAllowed(env), false);
  }
  // With it: the arguments pass (a live run, the host funding scenario) and the settings are the two switches, no address.
  refuseLiveHostFunding(args, key);
  assert.equal(guard(args, key), true);
  assert.equal(onlyScenario(args, key), 'hostusdc');
  assert.deepEqual(hostFundingSettings(true, key), { STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_FUNDING_TESTNET: 'true' });
  assert.equal(liveHostFundingAllowed(key), true);
  // The key opens nothing else: it does not make a simulated run live, and the socket-folder database still refuses a live run.
  assert.equal(guard(['--only', 'hostusdc'], key), false);
  assert.throws(() => guard(args, { ...key, NOVAGIFT_QA_DB_SOCKET_FOLDER: '/tmp/x/s' }), /simulated runs only/);
  // And this process itself does not hold it.
  assert.equal(liveHostFundingAllowed(), false);
});

test("a quote's own key, asked again: the original terms, nothing to sign, and only what became of it may move", () => {
  const first = {
    attempt: {
      id: 'c1',
      state: 'QUOTED',
      simulated: true,
      sourceAsset: { type: 'credit_alphanum4', code: 'USDC', issuer: 'GISSUER' },
      destAtomic: '60000000',
      estimatedSourceAtomic: '132000000',
      sendMaxAtomic: '132660000',
      toleranceBps: 50,
      networkFeeAtomic: '100',
      depositNetworkFeeAtomic: '100',
      quotedAt: '2026-12-28T16:00:00.000Z',
      expiresAt: '2026-12-28T16:00:30.000Z',
      txHash: null,
      actualSourceAtomic: null,
    },
    funding: { shortfallAtomic: '60000000' },
    serverTime: '2026-12-28T16:00:00.100Z',
  };
  const copy = () => JSON.parse(JSON.stringify(first));
  // The same answer again: nothing changed, nothing to sign.
  assert.deepEqual(changedQuoteTerms(first.attempt, copy().attempt), []);
  assert.deepEqual(signableIn(first, copy()), []);
  // What became of the quote may move: a state, a hash, what was charged, the server's time. No term changed by it.
  const settled = copy();
  Object.assign(settled.attempt, { state: 'CONVERTED', txHash: 'ab'.repeat(32), actualSourceAtomic: '132000000' });
  settled.serverTime = '2026-12-28T16:00:20.000Z';
  assert.deepEqual(changedQuoteTerms(first.attempt, settled.attempt), []);
  assert.deepEqual(signableIn(first, settled), []);
  // Every single term, changed alone, is named. (This is what the check of the attempt's id alone let through.)
  const other = {
    id: 'c2',
    simulated: false,
    sourceAsset: { type: 'credit_alphanum4', code: 'USDC', issuer: 'GOTHER' },
    destAtomic: '60000001',
    estimatedSourceAtomic: '132000001',
    sendMaxAtomic: '140000000',
    toleranceBps: 500,
    networkFeeAtomic: '10000',
    depositNetworkFeeAtomic: '10000',
    quotedAt: '2026-12-28T16:00:01.000Z',
    expiresAt: '2026-12-28T16:05:00.000Z',
  };
  assert.deepEqual(Object.keys(other), [...QUOTE_TERMS]);
  for (const name of QUOTE_TERMS) {
    const changed = copy();
    changed.attempt[name] = other[name];
    assert.deepEqual(changedQuoteTerms(first.attempt, changed.attempt), [name]);
    const missing = copy();
    delete missing.attempt[name];
    assert.deepEqual(changedQuoteTerms(first.attempt, missing.attempt), [name]);
  }
  // A term of another type is a change ('50' is not 50), and no attempt at all is one.
  const loose = copy();
  loose.attempt.toleranceBps = '50';
  assert.deepEqual(changedQuoteTerms(first.attempt, loose.attempt), ['toleranceBps']);
  for (const nothing of [undefined, null, 'c1', []]) assert.deepEqual(changedQuoteTerms(first.attempt, nothing), ['attempt']);
  // Anything that could be signed, at the top or in the attempt, is named; so is any field the first answer had not.
  for (const [where, name] of [
    ['', 'xdr'],
    ['', 'horizonUrl'],
    ['', 'networkPassphrase'],
    ['', 'envelope'],
    ['', 'transaction'],
    ['', 'anythingNew'],
    ['attempt.', 'xdr'],
    ['attempt.', 'envelope'],
    ['attempt.', 'anythingNew'],
  ]) {
    const more = copy();
    (where ? more.attempt : more)[name] = 'AAAA';
    assert.deepEqual(signableIn(first, more), [where + name]);
  }
  // A field that could be signed is named also where the first answer carried it too.
  const both = copy();
  both.xdr = 'AAAA';
  assert.deepEqual(signableIn(both, both), ['xdr']);
  for (const nothing of [undefined, null, 'x', []]) assert.deepEqual(signableIn(first, nothing), ['not an answer']);
});
