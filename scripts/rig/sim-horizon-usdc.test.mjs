// USDC in the simulated Horizon: trustlines, the fixed-rate market, strict-send
// quotes and path payments, through the real Stellar SDK.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Asset, Horizon, Keypair, Networks, Operation, StrKey, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { startSimHorizon, toStroops } from './sim-horizon.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ng-sim-usdc-'));
const stateFile = join(dir, 'sim-ledger.json');
let sim;
let server;
let USDC;

const distribution = Keypair.random();
const guest = Keypair.random(); // will hold a USDC trustline
const plainGuest = Keypair.random(); // never trusts USDC

async function start() {
  sim = await startSimHorizon({ stateFile });
  server = new Horizon.Server(sim.url, { allowHttp: true });
  const { usdc } = await getJson('/__sim/assets');
  USDC = new Asset(usdc.code, usdc.issuer);
}

test.before(async () => {
  await start();
  for (const key of [distribution, guest, plainGuest]) assert.equal((await fetch(sim.url + '/friendbot?addr=' + key.publicKey())).status, 200);
});

test.after(async () => {
  await sim?.close();
  rmSync(dir, { recursive: true, force: true });
});

const getJson = async (path) => (await fetch(sim.url + path)).json();
const postJson = (path, body) => fetch(sim.url + path, { method: 'POST', body: JSON.stringify(body) });

async function submit(source, ...operations) {
  const builder = new TransactionBuilder(await server.loadAccount(source.publicKey()), { fee: '100', networkPassphrase: Networks.TESTNET });
  for (const operation of operations) builder.addOperation(operation);
  const tx = builder.setTimeout(30).build();
  tx.sign(source);
  try {
    return { tx, result: await server.submitTransaction(tx) };
  } catch (error) {
    return { tx, error, codes: error.response?.data?.extras?.result_codes };
  }
}

const pathPay = (destination, sendAmount, destMin, destAsset = USDC) =>
  Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount, destination: destination.publicKey(), destAsset, destMin, path: [] });
const trust = (limit) => Operation.changeTrust({ asset: USDC, ...(limit === undefined ? {} : { limit }) });

async function account(key) {
  return server.loadAccount(key.publicKey());
}
const xlmOf = (acct) => toStroops(acct.balances.find((b) => b.asset_type === 'native').balance);
const usdcOf = (acct) => {
  const line = acct.balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === USDC.getIssuer());
  return line ? toStroops(line.balance) : null;
};
const quote = async (amount, assets = [USDC]) => (await server.strictSendPaths(Asset.native(), amount, assets).call()).records;

test('publishes its own USDC issuer and a default market of 1 XLM = 0.25 USDC', async () => {
  const { usdc, market } = await getJson('/__sim/assets');
  assert.equal(usdc.code, 'USDC');
  assert.ok(StrKey.isValidEd25519PublicKey(usdc.issuer));
  assert.equal(usdc.asset, 'USDC:' + usdc.issuer);
  assert.equal(market.usdcPerXlm, '0.2500000');
  assert.equal(market.depth, '1000000.0000000');
  assert.equal((await getJson('/health')).usdcIssuer, usdc.issuer);
  assert.equal((await fetch(sim.url + '/accounts/' + usdc.issuer)).status, 200);
});

test('a change-trust adds a USDC trustline, listed the way Horizon lists one, at the cost of a reserve', async () => {
  const { result } = await submit(guest, trust());
  assert.equal(result.successful, true);
  const acct = await account(guest);
  assert.equal(acct.subentry_count, 1);
  assert.deepEqual(acct.balances[0], {
    balance: '0.0000000',
    limit: '922337203685.4775807',
    buying_liabilities: '0.0000000',
    selling_liabilities: '0.0000000',
    last_modified_ledger: acct.balances[0].last_modified_ledger,
    is_authorized: true,
    is_authorized_to_maintain_liabilities: true,
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    asset_issuer: USDC.getIssuer(),
  });
  assert.equal(acct.balances.at(-1).asset_type, 'native', 'the native balance comes last');

  // 2 XLM, one trustline: 1.5 XLM must stay, so 0.5 XLM more cannot leave.
  const tight = Keypair.random();
  await submit(distribution, Operation.createAccount({ destination: tight.publicKey(), startingBalance: '2' }));
  assert.equal((await submit(tight, trust())).result.successful, true);
  assert.deepEqual((await submit(tight, Operation.payment({ destination: guest.publicKey(), asset: Asset.native(), amount: '0.5' }))).codes.operations, ['op_underfunded']);

  // 1.00001 XLM pays the fee but cannot cover a second reserve.
  const poor = Keypair.random();
  await submit(distribution, Operation.createAccount({ destination: poor.publicKey(), startingBalance: '1.00001' }));
  assert.deepEqual((await submit(poor, trust())).codes, { transaction: 'tx_failed', operations: ['op_low_reserve'] });
});

test('quotes a strict-send path, path-pays USDC, and the operation record carries the delivered amount', async () => {
  const [path] = await quote('3');
  assert.deepEqual(path, {
    source_asset_type: 'native',
    source_amount: '3.0000000',
    destination_asset_type: 'credit_alphanum4',
    destination_asset_code: 'USDC',
    destination_asset_issuer: USDC.getIssuer(),
    destination_amount: '0.7500000',
    path: [],
  });
  const before = { xlm: xlmOf(await account(distribution)), depth: (await getJson('/__sim/market')).market.depth };

  const { tx, result } = await submit(distribution, pathPay(guest, '3', '0.7425'));
  assert.equal(result.successful, true);
  assert.equal(usdcOf(await account(guest)), toStroops('0.75'));
  assert.equal(xlmOf(await account(distribution)), before.xlm - toStroops('3') - 100n);
  assert.equal((await getJson('/__sim/market')).market.depth, '999999.2500000');
  assert.notEqual(before.depth, '999999.2500000');

  const ops = await server.operations().forTransaction(tx.hash().toString('hex')).call();
  // The SDK turns _links entries into functions on the record; compare the data fields only.
  const generated = new Set(['_links', 'id', 'paging_token', 'created_at', 'transaction_hash']);
  const record = Object.fromEntries(Object.entries(ops.records[0]).filter(([key, value]) => typeof value !== 'function' && !generated.has(key)));
  assert.equal(ops.records[0].transaction_hash, tx.hash().toString('hex'));
  assert.deepEqual(record, {
    transaction_successful: true,
    source_account: distribution.publicKey(),
    type: 'path_payment_strict_send',
    type_i: 13,
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    asset_issuer: USDC.getIssuer(),
    from: distribution.publicKey(),
    to: guest.publicKey(),
    amount: '0.7500000',
    path: [],
    source_amount: '3.0000000',
    destination_min: '0.7425000',
    source_asset_type: 'native',
  });

  // The transaction result names the delivered amount too.
  const stored = await (await fetch(sim.url + '/transactions/' + tx.hash().toString('hex'))).json();
  const opResult = xdr.TransactionResult.fromXDR(stored.result_xdr, 'base64').result().results()[0].tr().value();
  assert.equal(opResult.switch().name, 'pathPaymentStrictSendSuccess');
  assert.equal(opResult.success().last().amount().toString(), '7500000');
});

test('paths for a destination account follow its trustlines', async () => {
  const forGuest = (await server.strictSendPaths(Asset.native(), '2', guest.publicKey()).call()).records;
  assert.deepEqual(forGuest.map((r) => r.destination_asset_type + ':' + r.destination_amount), ['native:2.0000000', 'credit_alphanum4:0.5000000']);
  const forPlain = (await server.strictSendPaths(Asset.native(), '2', plainGuest.publicKey()).call()).records;
  assert.deepEqual(forPlain.map((r) => r.destination_asset_type), ['native']);
});

test('failed path payments carry the real codes, charge the fee and consume the sequence number', async () => {
  const cases = [
    ['no trustline', pathPay(plainGuest, '3', '0.7'), 'op_no_trust'],
    ['missing destination', pathPay(Keypair.random(), '3', '0.7'), 'op_no_destination'],
    ['under the minimum', pathPay(guest, '3', '0.7500001'), 'op_under_dest_min'],
    ['an asset with no market', pathPay(guest, '3', '0.1', new Asset('EURC', Keypair.random().publicKey())), 'op_too_few_offers'],
    ['more XLM than the account can spend', pathPay(guest, '20000', '1'), 'op_underfunded'],
  ];
  for (const [label, operation, code] of cases) {
    const before = await account(distribution);
    const { tx, codes } = await submit(distribution, operation);
    assert.deepEqual(codes, { transaction: 'tx_failed', operations: [code] }, label);
    const after = await account(distribution);
    assert.equal(xlmOf(after), xlmOf(before) - 100n, label + ': fee charged');
    assert.equal(BigInt(after.sequence), BigInt(before.sequence) + 1n, label + ': sequence consumed');
    const stored = await (await fetch(sim.url + '/transactions/' + tx.hash().toString('hex'))).json();
    assert.equal(stored.successful, false);
    const ops = await (await fetch(sim.url + '/transactions/' + tx.hash().toString('hex') + '/operations')).json();
    assert.equal(ops._embedded.records[0].amount, '0.0000000', label + ': nothing delivered');
  }
});

test('too few offers when the market is shallower than the payment, and the quote disappears', async () => {
  assert.equal((await postJson('/__sim/market', { depth: '0.5' })).status, 200);
  try {
    assert.deepEqual(await quote('3'), []);
    assert.deepEqual((await submit(distribution, pathPay(guest, '3', '0.5'))).codes.operations, ['op_too_few_offers']);
    assert.equal((await quote('1'))[0].destination_amount, '0.2500000', 'a smaller amount still fits');
  } finally {
    await postJson('/__sim/market', { depth: '1000000' });
  }
});

test('the market moving between quote and submit breaks the promised minimum', async () => {
  const promised = (toStroops((await quote('3'))[0].destination_amount) * 99n) / 100n; // 1% slippage
  assert.equal((await postJson('/__sim/market', { usdcPerXlm: '0.2' })).status, 200);
  try {
    const destMin = (Number(promised) / 1e7).toFixed(7);
    assert.deepEqual((await submit(distribution, pathPay(guest, '3', destMin))).codes.operations, ['op_under_dest_min']);
    assert.equal((await quote('3'))[0].destination_amount, '0.6000000');
  } finally {
    await postJson('/__sim/market', { usdcPerXlm: '0.25' });
  }
});

test('a trustline that still holds USDC cannot be removed; an empty one can', async () => {
  assert.deepEqual((await submit(guest, trust('0'))).codes.operations, ['op_invalid_limit']);
  assert.equal(usdcOf(await account(guest)), toStroops('0.75'));

  assert.equal((await submit(plainGuest, trust())).result.successful, true);
  assert.equal((await account(plainGuest)).subentry_count, 1);
  assert.equal((await submit(plainGuest, trust('0'))).result.successful, true);
  const after = await account(plainGuest);
  assert.equal(after.subentry_count, 0);
  assert.equal(usdcOf(after), null);
  assert.deepEqual((await submit(plainGuest, trust('0'))).codes.operations, ['op_invalid_limit'], 'no line left to remove');
});

test('a full trustline refuses more USDC with op_line_full', async () => {
  assert.equal((await submit(guest, trust('0.75'))).result.successful, true);
  try {
    assert.deepEqual((await submit(distribution, pathPay(guest, '1', '0.1'))).codes.operations, ['op_line_full']);
  } finally {
    await submit(guest, trust());
  }
});

test('a held path payment is applied at the next ledger, like any other transaction', async () => {
  assert.equal((await postJson('/__sim/faults', { fault: 'hold' })).status, 200);
  const { tx, error } = await submit(distribution, pathPay(guest, '1', '0.24'));
  assert.equal(error.response.status, 504);
  assert.equal((await fetch(sim.url + '/transactions/' + tx.hash().toString('hex'))).status, 404);
  await fetch(sim.url + '/friendbot?addr=' + Keypair.random().publicKey()); // closes the next ledger
  assert.equal((await (await fetch(sim.url + '/transactions/' + tx.hash().toString('hex'))).json()).successful, true);
  assert.equal(usdcOf(await account(guest)), toStroops('1'));
});

test('refuses bad market settings and bad path queries', async () => {
  assert.equal((await postJson('/__sim/market', { usdcPerXlm: '0' })).status, 400);
  assert.equal((await postJson('/__sim/market', { depth: '-1' })).status, 400);
  assert.equal((await fetch(sim.url + '/paths/strict-send?source_asset_type=native&destination_assets=native')).status, 400);
  assert.equal((await fetch(sim.url + '/paths/strict-send?source_asset_type=native&source_amount=1')).status, 400);
  const both = '/paths/strict-send?source_asset_type=native&source_amount=1&destination_assets=native&destination_account=' + guest.publicKey();
  assert.equal((await fetch(sim.url + both)).status, 400);
});

/** A transaction result as the SDK decodes it, with the first operation's arm name. */
function decodeResult(resultXdr) {
  const result = xdr.TransactionResult.fromXDR(resultXdr, 'base64');
  const outcome = result.result();
  const hasOps = ['txSuccess', 'txFailed'].includes(outcome.switch().name);
  return { result, outcome: outcome.switch().name, op: hasOps ? outcome.results()[0].tr().value() : null };
}

/** The result XDR from the transaction record and from the source account's history: Horizon serves both. */
async function storedResults(tx) {
  const hash = tx.hash().toString('hex');
  const record = await getJson('/transactions/' + hash);
  const history = await getJson('/accounts/' + distribution.publicKey() + '/transactions?order=desc&limit=200&include_failed=true');
  const listed = history._embedded.records.find((r) => r.hash === hash);
  assert.equal(listed.result_xdr, record.result_xdr, 'history and record carry the same result');
  return record;
}

test('successful payments carry result_xdr: a payment, and a path payment naming what it delivered', async () => {
  const { tx: paid } = await submit(distribution, Operation.payment({ destination: guest.publicKey(), asset: Asset.native(), amount: '2' }));
  const payment = decodeResult((await storedResults(paid)).result_xdr);
  assert.equal(payment.outcome, 'txSuccess');
  assert.equal(payment.op.switch().name, 'paymentSuccess');
  assert.equal(payment.result.feeCharged().toString(), '100');

  const { tx } = await submit(distribution, pathPay(guest, '1', '0.24'));
  const path = decodeResult((await storedResults(tx)).result_xdr);
  assert.equal(path.op.switch().name, 'pathPaymentStrictSendSuccess');
  const last = path.op.success().last();
  assert.equal(last.amount().toString(), '2500000');
  assert.equal(Asset.fromOperation(last.asset()).getIssuer(), USDC.getIssuer());
  assert.equal(StrKey.encodeEd25519PublicKey(last.destination().ed25519()), guest.publicKey());
});

test('failed path payments carry the same result in the POST error, the record and the history', async () => {
  const cases = [
    [pathPay(guest, '3', '0.7500001'), 'op_under_dest_min', 'pathPaymentStrictSendUnderDestmin'],
    [pathPay(guest, '3', '0.1', new Asset('EURC', Keypair.random().publicKey())), 'op_too_few_offers', 'pathPaymentStrictSendTooFewOffers'],
    [pathPay(plainGuest, '3', '0.7'), 'op_no_trust', 'pathPaymentStrictSendNoTrust'],
    [pathPay(Keypair.random(), '3', '0.7'), 'op_no_destination', 'pathPaymentStrictSendNoDestination'],
  ];
  for (const [operation, code, arm] of cases) {
    const { tx, error } = await submit(distribution, operation);
    const extras = error.response.data.extras;
    assert.deepEqual(extras.result_codes, { transaction: 'tx_failed', operations: [code] }, code);
    const posted = decodeResult(extras.result_xdr);
    assert.equal(posted.outcome, 'txFailed', code);
    assert.equal(posted.op.switch().name, arm, code);
    assert.equal(posted.result.feeCharged().toString(), '100', code);
    const record = await storedResults(tx);
    assert.equal(record.successful, false, code);
    assert.equal(record.result_xdr, extras.result_xdr, code + ': the record says the same');
  }
});

test('a transaction refused before the ledger (tx_bad_seq) carries its result in the POST error only', async () => {
  const stale = await account(distribution);
  const used = await submit(distribution, Operation.payment({ destination: guest.publicKey(), asset: Asset.native(), amount: '1' }));
  assert.equal(used.result?.successful, true, 'the sequence number is used by a payment first: ' + JSON.stringify(used.codes));
  // A different payment on the used sequence number (an identical one would be the same transaction, which Horizon re-answers).
  const replay = new TransactionBuilder(stale, { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: guest.publicKey(), asset: Asset.native(), amount: '2' }))
    .setTimeout(30)
    .build();
  replay.sign(distribution);
  const error = await server.submitTransaction(replay).then(() => null, (e) => e);
  assert.ok(error, 'expected tx_bad_seq');
  const extras = error.response.data.extras;
  assert.deepEqual(extras.result_codes, { transaction: 'tx_bad_seq' });
  assert.equal(decodeResult(extras.result_xdr).outcome, 'txBadSeq');
  assert.equal((await fetch(sim.url + '/transactions/' + replay.hash().toString('hex'))).status, 404, 'never in a ledger');
});

test('the issuer, the market and every trustline survive a restart', async () => {
  const issuer = USDC.getIssuer();
  await postJson('/__sim/market', { usdcPerXlm: '0.3' });
  await sim.close();
  await start();
  assert.equal(USDC.getIssuer(), issuer);
  assert.equal((await getJson('/__sim/market')).market.usdcPerXlm, '0.3000000');
  assert.equal(usdcOf(await account(guest)), toStroops('1.25'));
});

test('a ledger saved before USDC existed gains the issuer and market on load, keeping every account', async () => {
  await sim.close();
  const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
  const { issuer, marketMaker } = saved.usdc;
  delete saved.accounts[issuer];
  delete saved.accounts[marketMaker];
  delete saved.usdc;
  for (const account of Object.values(saved.accounts)) delete account.trustlines;
  writeFileSync(stateFile, JSON.stringify(saved));
  await start();
  assert.equal(USDC.getIssuer(), issuer, 'the issuer is the simulator\'s fixed one: the same again (sim-horizon-receive.test.mjs)');
  assert.equal((await getJson('/__sim/market')).market.usdcPerXlm, '0.2500000');
  assert.ok(xlmOf(await account(distribution)) > 0n, 'existing accounts are kept');
  assert.equal((await account(guest)).subentry_count, 0);
});
