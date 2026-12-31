// The simulated ledger converts between XLM and its own USDC by a strict-receive path payment, as the
// Studio's USDC funding needs it: the price list (GET /paths/strict-receive), the operation with every
// result code Stellar has for it, the market, trustline and counter controls under /__sim, and the
// ledger's own clock. The idle closes are the base's (sim-horizon-idle.test.mjs): this file adds that a
// time limit is proven by them alone, and what POST /__sim/tick answers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Account, Asset, Horizon, Keypair, Networks, Operation, StrKey, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { conversionFixture } from './lib/conversion-fixture.mjs';
import { decodeTransaction, depositProblem } from './ledger-reconcile.mjs';
import { SIM_OPERATION_RESULTS, SIM_USDC_ISSUER, demoUsdcFromEnv, idleFileFor, operationResultXdr, startSimHorizon } from './sim-horizon.mjs';

/** An interval the test fires by hand, and the clock it moves. */
function handClock() {
  const clock = { at: Math.floor(Date.now() / 1000) * 1000, fire: () => {} };
  clock.options = {
    idleCloseMs: 5000,
    now: () => clock.at,
    schedule: (fn) => {
      clock.fire = fn;
      return () => {
        clock.fire = () => {};
      };
    },
  };
  /** n intervals go by: the clock moves on 5 seconds and the timer fires, n times. */
  clock.pass = (times = 1) => {
    for (let i = 0; i < times; i += 1) {
      clock.at += 5000;
      clock.fire();
    }
  };
  return clock;
}

test('the first startup snapshot has the same counters as the live simulator before any close', async () => {
  const f = conversionFixture();
  // startSimHorizon persists the ledger before the router serves its first request.
  const opening = structuredClone(f.ledger.state.pathRequests);
  assert.deepEqual(opening, (await f.control('path-requests')).counts);
});

test('a conversion\'s time limit is proven by empty ledgers alone: closeIdle, no transaction, nothing appended to the ledger', async () => {
  const clock = handClock();
  const f = conversionFixture(clock.options);
  const owner = f.host.publicKey();
  await f.request('/health');
  const limit = clock.at / 1000 + 120;
  const tx = new TransactionBuilder(new Account(owner, '41'), { networkPassphrase: Networks.TESTNET, fee: '100', timebounds: { minTime: 0, maxTime: limit } })
    .addOperation(Operation.pathPaymentStrictReceive({ destination: owner, sendAsset: f.asset, sendMax: '1.206', destAsset: Asset.native(), destAmount: '6', path: [] }))
    .build();
  tx.sign(f.host);
  const recorded = structuredClone(f.ledger.state.ledgers);
  /** What the reservation's proof reads: the account with the ledger its answer reflects, and when that ledger closed. */
  const view = async () => {
    const answer = await f.request('/accounts/' + owner);
    const latest = Number(answer.headers.get('Latest-Ledger'));
    const ledger = await (await f.request('/ledgers/' + latest)).json();
    return [(await answer.json()).sequence, latest, Date.parse(ledger.closed_at) / 1000 - limit, ledger.operation_count];
  };
  clock.pass(25);
  assert.deepEqual(await view(), ['41', 26, 5, 0], 'exactly 5 seconds past the limit: not yet proof');
  clock.pass();
  assert.deepEqual(await view(), ['41', 27, 10, 0], 'more than 5 seconds past it, the sequence number still unused: it can never land');
  // Nothing was submitted and nothing recorded: the ledger list is as it was, the hash unknown.
  assert.deepEqual(f.ledger.state.ledgers, recorded);
  assert.equal(Object.keys(f.ledger.state.transactions).length, 0);
  assert.equal((await f.request('/transactions/' + tx.hash().toString('hex'))).status, 404);
  assert.deepEqual((await f.control('submissions')).counts, {});
  // Sent after all, the network refuses it.
  const late = await f.request('/transactions', { method: 'POST', body: new URLSearchParams({ tx: tx.toXDR() }) });
  assert.equal(late.status, 400);
  assert.equal((await late.json()).extras.result_codes.transaction, 'tx_too_late');
  assert.equal(f.ledger.account(owner).sequence, '41');
  // The closes stop with the router.
  f.dispose();
  clock.pass(3);
  assert.equal(f.ledger.latest.sequence, 27);
});

test('POST /__sim/tick closes one empty ledger and appends nothing to the ledger file; its answer is pinned', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-sim-tick-'));
  const stateFile = join(dir, 'ledger.json');
  const sim = await startSimHorizon({ stateFile }); // as a library: no ledger closes on its own
  try {
    const json = async (path, init) => (await fetch(sim.url + path, init)).json();
    assert.equal((await fetch(sim.url + '/friendbot?addr=' + Keypair.random().publicKey())).status, 200); // ledger 2
    const before = readFileSync(stateFile);
    const tick = await json('/__sim/tick', { method: 'POST' });
    assert.deepEqual(Object.keys(tick).sort(), ['ledger', 'released', 'simulated']);
    assert.deepEqual(
      [tick.simulated, tick.released, tick.ledger.sequence, tick.ledger.operation_count, tick.ledger.successful_transaction_count, tick.ledger.failed_transaction_count, tick.ledger.paging_token],
      [true, false, 3, 0, 0, 0, (3n << 32n).toString()],
    );
    assert.deepEqual(tick.ledger, await json('/ledgers/3'), 'the ledger as GET /ledgers/3 gives it');
    assert.equal((await json('/__sim/tick', { method: 'POST', body: '{}' })).ledger.sequence, 4);
    assert.equal((await json('/__sim/tick', { method: 'POST' })).ledger.sequence, 5);
    assert.ok(readFileSync(stateFile).equals(before), 'three ticks left the ledger file byte for byte as it was');
    assert.equal(JSON.parse(readFileSync(idleFileFor(stateFile), 'utf8')).sequence, 5, 'the newest empty ledger is in the small file beside it');
    const health = await json('/health');
    assert.deepEqual([health.ledger, health.latestLedger, health.transactions], [2, 5, 1]);
    assert.equal((await json('/')).history_latest_ledger, 5);
    // A tick is no Horizon resource: it answers while the simulated Horizon is "offline" too.
    await fetch(sim.url + '/__sim/faults', { method: 'POST', body: JSON.stringify({ fault: 'offline' }) });
    assert.equal((await json('/__sim/tick', { method: 'POST' })).ledger.sequence, 6);
    assert.equal((await fetch(sim.url + '/__sim/tick')).status, 404, 'only POST ticks');
  } finally {
    await sim.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('POST /__sim/signers gives an account other signers and thresholds, which its answer lists and a restart keeps', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-sim-signers-'));
  const stateFile = join(dir, 'ledger.json');
  let sim = await startSimHorizon({ stateFile });
  try {
    const [wallet, other, friend] = [Keypair.random(), Keypair.random().publicKey(), Keypair.random().publicKey()];
    const account = wallet.publicKey();
    for (const id of [account, friend]) assert.equal((await fetch(sim.url + '/friendbot?addr=' + id)).status, 200);
    const read = async () => {
      const { signers, thresholds } = await (await fetch(sim.url + '/accounts/' + account)).json();
      return { signers, thresholds: Object.values(thresholds) };
    };
    const set = (body) => fetch(sim.url + '/__sim/signers', { method: 'POST', body: JSON.stringify({ account, ...body }) });
    const type = 'ed25519_public_key';
    const alone = { signers: [{ weight: 1, key: account, type }], thresholds: [0, 0, 0] };
    assert.deepEqual(await read(), alone);
    const signers = [{ key: account, weight: 0 }, { key: other, weight: 2 }];
    const answer = await set({ signers, thresholds: { med_threshold: 2 } });
    assert.equal(answer.status, 200);
    assert.equal((await answer.json()).simulated, true);
    const several = { signers: signers.map((signer) => ({ ...signer, type })), thresholds: [0, 2, 0] };
    assert.deepEqual(await read(), several);
    // A new start of the simulator leaves them as they are.
    await sim.close();
    sim = await startSimHorizon({ stateFile });
    assert.deepEqual(await read(), several);
    for (const wrong of [
      { account: Keypair.random().publicKey(), signers }, { signers: [{ key: 'G', weight: 1 }] }, { signers: [{ key: other, weight: 256 }] },
      { signers: 'none' }, { signers, thresholds: { med_threshold: -1 } }, { signers, thresholds: { medium: 1 } },
    ]) assert.equal((await set(wrong)).status, 400);
    assert.deepEqual(await read(), several);
    assert.equal((await set({})).status, 200);
    assert.deepEqual(await read(), alone);
  } finally {
    await sim.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('only the demo simulator grants authorized rig USDC, once per new friendbot account', async () => {
  for (const demoUsdc of [false, true]) {
    const f = conversionFixture({ demoUsdc });
    const wallet = Keypair.random().publicKey();
    const path = '/friendbot?addr=' + wallet;
    const grant = await f.request(path);
    assert.equal(grant.status, 200);
    const account = async () => (await f.request('/accounts/' + wallet)).json();
    const funded = await account();
    assert.equal(funded.balances.at(-1).balance, '10000.0000000');
    assert.equal(funded.subentry_count, demoUsdc ? 1 : 0);
    if (demoUsdc) {
      const line = funded.balances[0];
      assert.deepEqual(
        [line.asset_code, line.asset_issuer, line.is_authorized, line.balance],
        ['USDC', f.issuer, true, '250.0000000']
      );
      assert.equal((await grant.json()).simulated, true);
      assert.equal(line.last_modified_ledger, funded.last_modified_ledger);
      f.ledger.account(wallet).trustlines[f.key].balance = '5';
    }
    assert.equal((await f.request(path)).status, 400);
    if (demoUsdc) assert.equal((await account()).balances[0].balance, '0.0000005');
    assert.equal((await f.control('path-requests')).counts['strict-receive'], 0);
    assert.equal(f.ledger.marketDepth(), 100000000000n);
    f.dispose();
  }
});

test('no empty ledger closes ahead of a held submission; a tick releases it into its own ledger; a guest account gets no demo grant', async () => {
  const clock = handClock();
  const f = conversionFixture({ ...clock.options, demoUsdc: true });
  await f.control('faults', { fault: 'hold' });
  clock.pass();
  assert.equal(f.ledger.latest.sequence, 2);
  const guest = Keypair.random().publicKey();
  const tx = new TransactionBuilder(new Account(f.host.publicKey(), '41'), { networkPassphrase: Networks.TESTNET, fee: '100', timebounds: { minTime: 0, maxTime: clock.at / 1000 + 600 } })
    .addOperation(Operation.createAccount({ destination: guest, startingBalance: '3' }))
    .build();
  tx.sign(f.host);
  const response = await f.request('/transactions', { method: 'POST', body: new URLSearchParams({ tx: tx.toXDR() }) });
  assert.equal(response.status, 504);
  clock.pass(3);
  assert.equal(f.ledger.latest.sequence, 2, 'the next ledger is the held transaction\'s');
  const tick = await f.control('tick', {});
  assert.deepEqual([tick.simulated, tick.released, tick.ledger.sequence, tick.ledger.operation_count], [true, true, 3, 1]);
  const { subentry_count, balances } = await (await f.request('/accounts/' + guest)).json();
  assert.equal(subentry_count, 0);
  assert.equal(balances[0].balance, '3.0000000');
  clock.pass();
  assert.deepEqual([f.ledger.latest.sequence, f.ledger.latest.operations], [4, 0]);
  f.dispose();
});

function setup() {
  const f = conversionFixture();
  const { base, ledger, host, asset, maker, key, request } = f;
  const owner = host.publicKey();
  const source = () => ledger.account(owner);
  const line = () => source().trustlines[key];
  const sdk = new Horizon.Server(base, { allowHttp: true });
  const paths = async (from, to, amount) => {
    const url = sdk.strictReceivePaths([from], to, amount).url.toString();
    const reply = await request(url);
    assert.equal(reply.status, 200);
    return (await reply.json())._embedded.records;
  };
  const operation = (changes = {}) =>
    Operation.pathPaymentStrictReceive({
      destination: owner,
      source: owner,
      sendAsset: asset,
      sendMax: '1.206',
      destAsset: Asset.native(),
      destAmount: '6',
      path: [],
      ...changes,
    });
  const submit = (changes, extra) => {
    const b = new TransactionBuilder(new Account(owner, source().sequence), {
      networkPassphrase: Networks.TESTNET,
      fee: '100',
    });
    b.addOperation(operation(changes));
    if (extra) b.addOperation(extra);
    const tx = b.setTimeout(30).build();
    tx.sign(host);
    const record = ledger.submit(tx.toXDR()).record;
    assert.equal(ledger.submit(tx.toXDR()).record.hash, record.hash);
    return record;
  };
  const totals = () => [
    BigInt(source().balance) + BigInt(ledger.account(maker).balance),
    BigInt(line().balance) + ledger.marketDepth(),
  ];
  return { ...f, owner, source, line, paths, submit, totals };
}
const reverse = (asset) => ({
  sendAsset: Asset.native(),
  sendMax: '50',
  destAsset: asset,
  destAmount: '10',
});
function checkResult(record, name) {
  const result = xdr.TransactionResult.fromXDR(record.resultXdr, 'base64');
  assert.equal(result.feeCharged().toString(), '100');
  assert.equal(result.result().switch().name, name === 'Success' ? 'txSuccess' : 'txFailed');
  const op = result.result().results()[0].tr().pathPaymentStrictReceiveResult();
  assert.equal(op.switch().name, 'pathPaymentStrictReceive' + name);
  return op;
}

test('SDK strict-receive URLs, direct prices both ways, counters including bad requests, reset and idle tick', async () => {
  const { asset, issuer, paths, request, ledger, control } = setup();
  const native = Asset.native();
  const [q] = await paths(asset, native, '6.0000000');
  assert.deepEqual(q, {
    simulated: true,
    source_asset_type: 'credit_alphanum4',
    source_asset_code: 'USDC',
    source_asset_issuer: issuer,
    source_amount: '1.2000000',
    destination_asset_type: 'native',
    destination_amount: '6.0000000',
    path: [],
  });
  assert.equal((await paths(native, asset, '10'))[0].source_amount, '50.0000000');
  assert.equal((await paths(asset, native, '0.0000001'))[0].source_amount, '0.0000001');
  assert.deepEqual(await paths(new Asset('USDC', Keypair.random().publicKey()), native, '6'), []);
  await control('market', { depth: '0' });
  assert.deepEqual(await paths(asset, native, '6'), []);
  assert.deepEqual(await paths(native, asset, '10'), []);
  for (const value of ['-1', '1e2', '0', '1.00000000', '922337203685.4775808']) {
    assert.equal(
      (
        await request(
          '/paths/strict-receive?source_assets=native&destination_asset_type=native&destination_amount=' + value
        )
      ).status,
      400
    );
  }
  assert.equal((await request('/paths/strict-send')).status, 400);
  assert.deepEqual((await control('path-requests')).counts, {
    'strict-receive': 11,
    'strict-send': 1,
  });
  assert.deepEqual((await control('path-requests', { reset: true })).counts, {
    'strict-receive': 0,
    'strict-send': 0,
  });
  assert.equal(ledger.latest.sequence, 1);
  const tick = await control('tick', {});
  assert.deepEqual([tick.released, tick.ledger.sequence, tick.ledger.operation_count], [false, 2, 0]);
  assert.ok(Math.abs(Date.parse(tick.ledger.closed_at) - Date.now()) < 2000);
  assert.equal(ledger.state.ledgers.length, 1, 'an empty ledger is counted, not listed');
});

test('detours: five cheaper routes and not the direct one, the pool of the two at the market\'s rate, and the direct conversion goes through all the same', async () => {
  const { asset, issuer, paths, request, control, ledger } = setup();
  const native = Asset.native();
  const pools = async (reserves = 'native,USDC:' + issuer) => request('/liquidity_pools?' + new URLSearchParams({ reserves }));
  const recordsOf = async (response) => (await response.json())._embedded.records;
  const held = async () => recordsOf(await pools());
  assert.deepEqual(await held(), [], 'the simulator\'s market is a maker: without detours there is no pool');
  // A guest's gift goes the other way, by GET /paths/strict-send: detours leave it alone.
  const gift = async () => (await recordsOf(await request('/paths/strict-send?source_asset_type=native&source_amount=3&destination_assets=USDC:' + issuer))).map(({ destination_amount, path }) => [destination_amount, path]);
  const before = await gift();
  assert.deepEqual(before, [['0.6000000', []]]);
  assert.equal((await control('market', { detours: true })).market.detours, true);
  assert.deepEqual(await gift(), before);
  const listed = await paths(asset, native, '6');
  assert.deepEqual(listed.map(({ source_amount, path }) => [source_amount, path.length]), [['0.0960001', 1], ['0.0972001', 1], ['0.0984001', 1], ['0.0996001', 1], ['0.1008001', 1]]);
  assert.equal((await paths(native, asset, '10'))[0].source_amount, '50.0000000', 'the other way is as before');
  const [pool] = await held();
  assert.deepEqual([pool.type, pool.fee_bp, pool.reserves], ['constant_product', 30, [{ asset: 'native', amount: '1000000.0000000' }, { asset: 'USDC:' + issuer, amount: '200000.0000000' }]]);
  assert.equal(ledger.cost(asset, native, 60_000_000n), 12_000_000n, 'and the ledger converts at the market\'s rate, a little better than the pool');
  for (const query of ['', '?reserves=', '?reserves=native&limit=1']) assert.equal((await request('/liquidity_pools' + query)).status, 400);
  assert.deepEqual(await recordsOf(await pools('native,USDC:' + Keypair.random().publicKey())), []);
  await control('market', { depth: '0' });
  assert.deepEqual([await held(), await paths(asset, native, '6')], [[], []], 'no market, no route and no pool');
  await control('market', { depth: '1000', detours: false });
  assert.deepEqual([(await paths(asset, native, '6'))[0].path, await held()], [[], []]);
  assert.equal((await request('/__sim/market', { method: 'POST', body: '{"detours":"yes"}' })).status, 400);
});

test('one real signed operation to self debits actual input once, pays the maker, conserves principal and reverses exactly', async () => {
  const { submit, source, line, asset, totals, request, owner } = setup();
  const [xlm, usdc] = totals();
  const a = submit();
  assert.equal(a.successful, true);
  assert.equal(ledgerSignatureCount(a), 0);
  assert.equal(a.signatures.length, 0);
  assert.equal(checkResult(a, 'Success').success().last().amount().toString(), '60000000');
  assert.equal(source().balance, '1059999900');
  assert.equal(line().balance, '2488000000');
  const ops = await (await request('/transactions/' + a.hash + '/operations')).json();
  const [op] = ops._embedded.records;
  assert.deepEqual(
    [op.simulated, op.type, op.type_i, op.from, op.to, op.source_amount, op.source_max, op.amount, op.path],
    [true, 'path_payment_strict_receive', 2, owner, owner, '1.2000000', '1.2060000', '6.0000000', []]
  );
  const b = submit(reverse(asset));
  assert.equal(checkResult(b, 'Success').success().last().amount().toString(), '100000000');
  assert.equal(source().balance, '559999800');
  assert.equal(line().balance, '2588000000');
  assert.deepEqual(totals(), [xlm - 200n, usdc]);
  assert.equal(source().sequence, '43');
});

function ledgerSignatureCount(record) {
  return TransactionBuilder.fromXDR(record.envelopeXdr, Networks.TESTNET).signatures.length;
}

test('strict-send still fills the guest line at the original rate with the original result arm', async () => {
  const { ledger, host, owner, asset, line, source, request, control } = setup();
  const url =
    '/paths/strict-send?source_asset_type=native&source_amount=5&destination_assets=' +
    encodeURIComponent(asset.toString());
  const quote = await (await request(url)).json();
  assert.equal(quote._embedded.records[0].destination_amount, '1.0000000');
  const tx = new TransactionBuilder(new Account(owner, source().sequence), {
    networkPassphrase: Networks.TESTNET,
    fee: '100',
  })
    .addOperation(
      Operation.pathPaymentStrictSend({
        sendAsset: Asset.native(),
        sendAmount: '5',
        destination: owner,
        destAsset: asset,
        destMin: '1',
        path: [],
      })
    )
    .setTimeout(30)
    .build();
  tx.sign(host);
  const record = ledger.submit(tx.toXDR()).record;
  assert.equal(record.successful, true);
  assert.equal(source().balance, '949999900');
  assert.equal(line().balance, '2510000000');
  const op = xdr.TransactionResult.fromXDR(record.resultXdr, 'base64')
    .result()
    .results()[0]
    .tr()
    .pathPaymentStrictSendResult();
  assert.equal(op.switch().name, 'pathPaymentStrictSendSuccess');
  assert.equal(op.success().last().amount().toString(), '10000000');
  assert.deepEqual((await control('path-requests')).counts, {
    'strict-receive': 0,
    'strict-send': 1,
  });
});

test('a held swap is released on tick, lookup is delayed, and failed submissions carry a simulated receipt', async () => {
  const { request, host, owner, asset, source, control } = setup();
  const make = () => {
    const tx = new TransactionBuilder(new Account(owner, source().sequence), {
      networkPassphrase: Networks.TESTNET,
      fee: '100',
    })
      .addOperation(
        Operation.pathPaymentStrictReceive({
          sendAsset: asset,
          sendMax: '1.206',
          destination: owner,
          destAsset: Asset.native(),
          destAmount: '6',
          path: [],
        })
      )
      .setTimeout(30)
      .build();
    tx.sign(host);
    return {
      hash: tx.hash().toString('hex'),
      post: () => request('/transactions', { method: 'POST', body: new URLSearchParams({ tx: tx.toXDR() }) }),
    };
  };
  await control('faults', { fault: 'hold' });
  const first = make();
  assert.equal((await first.post()).status, 504);
  assert.equal((await request('/transactions/' + first.hash)).status, 404);
  const tick = await control('tick', {});
  assert.deepEqual([tick.released, tick.ledger.sequence, tick.ledger.operation_count], [true, 2, 1]);
  const accepted = await (await request('/transactions/' + first.hash)).json();
  assert.equal(accepted.simulated, true);
  assert.equal(accepted.successful, true);
  await control('market', { depth: '0' });
  const failed = await make().post();
  assert.equal(failed.status, 400);
  const body = await failed.json();
  assert.equal(body.simulated, true);
  assert.deepEqual(body.extras.result_codes.operations, ['op_too_few_offers']);
});

test('the simulator counts refused lookups and preserves the count through recovery', async () => {
  const { request, control, ledger } = setup();
  await control('faults', { fault: 'offline' });
  await assert.rejects(request('/paths/strict-receive'));
  assert.equal((await control('path-requests')).counts['strict-receive'], 1);
  const restored = JSON.parse(JSON.stringify(ledger.state));
  assert.equal(restored.pathRequests['strict-receive'], 1);
});

test('market moves to exactly the cap then one stroop above, with no rounding through floats', async () => {
  const { control, submit, paths, asset } = setup();
  await control('market', { usdcPerXlm: '0.201' });
  checkResult(submit(), 'Success');
  await control('market', { strictReceiveRate: { usdc: '1.2060001', xlm: '6' } });
  assert.equal((await paths(asset, Asset.native(), '6'))[0].source_amount, '1.2060001');
  checkResult(submit(), 'OverSendmax');
});

test('the independent money check rejects real simulated conversion records as event credit', async () => {
  const { submit, request, distribution, owner } = setup();
  const address = distribution.publicKey();
  for (const destination of [owner, address]) {
    const record = submit({ destination });
    const tx = decodeTransaction(await (await request('/transactions/' + record.hash)).json(), Networks.TESTNET);
    assert.equal(tx.successful, true);
    assert.match(
      depositProblem({ source: owner, amountAtomic: 60000000n }, { ownerWallet: owner }, tx, address),
      /pathPaymentStrictReceive/
    );
  }
});

for (const [code, name, change] of [
  ['over_source_max', 'OverSendmax', () => ({ sendMax: '1.1999999' })], // Horizon's name for it
  [
    'too_few_offers',
    'TooFewOffers',
    ({ ledger }) => {
      ledger.setMarket({ depth: '0' });
    },
  ],
  ['too_few_offers', 'TooFewOffers', ({ asset }) => ({ path: [asset] })],
  [
    'src_no_trust',
    'SrcNoTrust',
    ({ source }) => {
      source().trustlines = {};
    },
  ],
  [
    'src_not_authorized',
    'SrcNotAuthorized',
    async ({ control, owner, request }) => {
      await control('trustline', { account: owner, frozen: true });
      assert.equal((await (await request('/accounts/' + owner)).json()).balances[0].is_authorized, false);
    },
  ],
  [
    'underfunded',
    'Underfunded',
    ({ line }) => {
      line().sellingLiabilities = '2488000001';
    },
  ],
  ['underfunded', 'Underfunded', ({ asset }) => ({ ...reverse(asset), destAmount: '20', sendMax: '101' })],
  [
    'line_full',
    'LineFull',
    ({ asset, line }) => {
      line().limit = '2600000000';
      line().buyingLiabilities = '1';
      return reverse(asset);
    },
  ],
  [
    'not_authorized',
    'NotAuthorized',
    ({ asset, line }) => {
      line().frozen = true;
      return reverse(asset);
    },
  ],
  ['no_trust', 'NoTrust', ({ asset, distribution }) => ({ ...reverse(asset), destination: distribution.publicKey() })],
  ['no_destination', 'NoDestination', () => ({ destination: Keypair.random().publicKey() })],
])
  test('included failure charges only one fee and returns real XDR for ' + code, async () => {
    const f = setup();
    const changeSet = await change(f);
    const before = structuredClone(f.source().trustlines);
    const depth = f.ledger.marketDepth();
    const record = f.submit(changeSet);
    assert.equal(record.operations[0].code, 'op_' + code);
    checkResult(record, name);
    assert.equal(record.operations[0].source_amount, '0.0000000');
    assert.equal(f.source().balance, '999999900');
    assert.deepEqual(f.source().trustlines, before);
    assert.equal(f.source().sequence, '42');
    assert.equal(f.ledger.marketDepth(), depth);
  });

test('a later operation failure rolls the conversion and the maker back', () => {
  const f = setup();
  const record = f.submit(
    {},
    Operation.payment({
      destination: f.distribution.publicKey(),
      asset: Asset.native(),
      amount: '500',
    })
  );
  assert.equal(record.successful, false);
  assert.equal(record.operations[0].source_amount, '0.0000000');
  assert.equal(f.source().balance, '999999800');
  assert.equal(f.line().balance, '2500000000');
  assert.equal(f.ledger.marketDepth(), 100000000000n);
});

for (const field of ['destAmount', 'sendMax', 'amount']) {
  test('rejects decoded negative fractional ' + field + ' and zero, charging only the included fee', () => {
    for (const raw of ['-5000000', '0']) {
      const f = setup();
      const op =
        field === 'amount'
          ? Operation.payment({
              destination: f.distribution.publicKey(),
              amount: '1',
              asset: Asset.native(),
            })
          : Operation.pathPaymentStrictReceive({
              destination: f.owner,
              sendAsset: f.asset,
              sendMax: '2',
              destAsset: Asset.native(),
              destAmount: '1',
              path: [],
            });
      op.body().value()[field](xdr.Int64.fromString(raw));
      const tx = new TransactionBuilder(new Account(f.owner, '41'), {
        networkPassphrase: Networks.TESTNET,
        fee: '100',
      })
        .addOperation(op)
        .setTimeout(60)
        .build();
      tx.sign(f.host);
      const r = f.ledger.submit(tx.toXDR()).record;
      assert.equal(r.operations[0].code, 'op_malformed');
      assert.equal(f.source().balance, '999999900');
      assert.equal(f.line().balance, '2500000000');
    }
  });
}

test('a native payment reserves selling liabilities and the fee down to the last stroop', () => {
  for (const excess of [1n, 0n]) {
    const f = setup();
    f.source().sellingLiabilities = String(924999900n + excess);
    const tx = new TransactionBuilder(new Account(f.owner, '41'), {
      networkPassphrase: Networks.TESTNET,
      fee: '100',
    })
      .addOperation(
        Operation.payment({
          destination: f.distribution.publicKey(),
          amount: '6',
          asset: Asset.native(),
        })
      )
      .setTimeout(60)
      .build();
    tx.sign(f.host);
    assert.equal(f.ledger.submit(tx.toXDR()).record.operations[0].code, excess ? 'op_underfunded' : 'op_success');
  }
});

test('maker can receive into an empty line but must have authorization, headroom and spendable XLM', () => {
  const f = setup();
  const maker = f.ledger.account(f.maker);
  const stock = maker.trustlines[f.key];
  stock.balance = '0';
  assert.equal(f.ledger.cost(f.asset, Asset.native(), 60000000n), 12000000n);
  stock.balance = '20000000';
  stock.frozen = true;
  assert.equal(f.ledger.cost(f.asset, Asset.native(), 60000000n), null);
  stock.frozen = false;
  stock.buyingLiabilities = stock.limit;
  assert.equal(f.ledger.cost(f.asset, Asset.native(), 60000000n), null);
  stock.buyingLiabilities = '0';
  maker.sellingLiabilities = maker.balance;
  assert.equal(f.ledger.cost(f.asset, Asset.native(), 60000000n), null);
  stock.sellingLiabilities = stock.balance;
  assert.equal(f.ledger.cost(Asset.native(), f.asset, 1n), null);
});

test('submission counts include duplicate, held and rate-limited requests once each, never internal release', async () => {
  const f = setup();
  const tx = new TransactionBuilder(new Account(f.owner, '41'), {
    networkPassphrase: Networks.TESTNET,
    fee: '100',
  })
    .addOperation(
      Operation.payment({
        destination: f.distribution.publicKey(),
        amount: '6',
        asset: Asset.native(),
      })
    )
    .setTimeout(60)
    .build();
  tx.sign(f.host);
  const send = () => f.request('/transactions', { method: 'POST', body: new URLSearchParams({ tx: tx.toXDR() }) });
  await f.control('faults', { fault: 'rate-limit' });
  assert.equal((await send()).status, 429);
  await f.control('faults', { fault: 'hold' });
  assert.equal((await send()).status, 504);
  await f.control('tick', {});
  assert.equal((await send()).status, 200);
  assert.equal(Object.keys(f.ledger.state.transactions).length, 1);
  f.restart();
  assert.equal((await f.control('submissions')).counts[tx.hash().toString('hex')], 3);
});

// Exercise the ordinary guest operation with the same line flags and
// liabilities that are already enforced on strict receive.
function applyOne(f, operation) {
  const tx = new TransactionBuilder(new Account(f.owner, f.source().sequence), {
    networkPassphrase: Networks.TESTNET,
    fee: '100',
  })
    .addOperation(operation)
    .setTimeout(30)
    .build();
  tx.sign(f.host);
  return f.ledger.submit(tx.toXDR()).record;
}

for (const [condition, code, result] of [
  ['frozen', 'op_not_authorized', 'pathPaymentStrictSendNotAuthorized'],
  ['one stroop short', 'op_line_full', 'pathPaymentStrictSendLineFull'],
  ['exact headroom', 'op_success', 'pathPaymentStrictSendSuccess'],
]) {
  test('strict-send to an issued line with ' + condition, () => {
    const f = setup();
    const before = f.totals();
    f.line().limit = '2510000001';
    f.line().frozen = condition === 'frozen';
    f.line().buyingLiabilities = condition === 'one stroop short' ? '2' : '1';
    const record = applyOne(
      f,
      Operation.pathPaymentStrictSend({
        sendAsset: Asset.native(),
        sendAmount: '5',
        destination: f.owner,
        destAsset: f.asset,
        destMin: '1',
        path: [],
      })
    );
    assert.equal(record.operations[0].code, code);
    const op = xdr.TransactionResult.fromXDR(record.resultXdr, 'base64')
      .result()
      .results()[0]
      .tr()
      .pathPaymentStrictSendResult();
    assert.equal(op.switch().name, result);
    assert.equal(f.line().balance, record.successful ? '2510000000' : '2500000000');
    assert.equal(f.source().balance, record.successful ? '949999900' : '999999900');
    assert.deepEqual(f.totals(), [before[0] - 100n, before[1]]);
  });
}

for (const limit of ['0', '250']) {
  test('cannot reduce a trustline to ' + limit + ' while a purchase is outstanding', () => {
    const f = setup();
    if (limit === '0') f.line().balance = '0';
    f.line().buyingLiabilities = '1';
    const prior = { ...f.line() };
    const denied = applyOne(f, Operation.changeTrust({ asset: f.asset, limit }));
    assert.equal(denied.operations[0].code, 'op_invalid_limit');
    assert.deepEqual(f.line(), prior);
    f.line().buyingLiabilities = '0';
    assert.equal(applyOne(f, Operation.changeTrust({ asset: f.asset, limit })).successful, true);
    assert.equal(f.line()?.limit, limit === '0' ? undefined : '2500000000');
  });
}

test('creating a trustline reserves previously committed XLM as well as the fee', () => {
  const f = setup();
  delete f.source().trustlines[f.key];
  f.source().sellingLiabilities = '984999901';
  const op = () => Operation.changeTrust({ asset: f.asset, limit: '10' });
  assert.equal(applyOne(f, op()).operations[0].code, 'op_low_reserve');
  assert.equal(f.line(), undefined);
  f.source().sellingLiabilities = '984999800';
  assert.equal(applyOne(f, op()).successful, true);
  assert.equal(f.line().limit, '100000000');
});

// ---------------------------------------------------------------- what this build adds to the prototype's simulator

test('the result table names all 13 codes Stellar has for a strict-receive path payment, each by Horizon\'s name, and each encodes', () => {
  const table = SIM_OPERATION_RESULTS.path_payment_strict_receive[2];
  const sdk = xdr.PathPaymentStrictReceiveResultCode.values().map((value) => value.name);
  assert.equal(sdk.length, 13);
  assert.deepEqual(Object.values(table).sort(), [...sdk].sort());
  assert.deepEqual(Object.keys(table).sort(), [
    'op_cross_self', 'op_line_full', 'op_malformed', 'op_no_destination', 'op_no_issuer', 'op_no_trust', 'op_not_authorized', 'op_over_source_max',
    'op_src_no_trust', 'op_src_not_authorized', 'op_success', 'op_too_few_offers', 'op_underfunded',
  ]);
  const someone = Keypair.random().publicKey();
  for (const [code, name] of Object.entries(table)) {
    const op = { type: 'path_payment_strict_receive', code, to: someone, asset_type: 'native', amount: '6.0000000', source_asset_type: 'credit_alphanum4', source_asset_code: 'USDC', source_asset_issuer: SIM_USDC_ISSUER };
    const decoded = xdr.OperationResult.fromXDR(operationResultXdr(op).toXDR());
    assert.equal(decoded.tr().pathPaymentStrictReceiveResult().switch().name, name, code);
  }
  // The same for strict send, whose table gained "not authorized".
  assert.equal(SIM_OPERATION_RESULTS.path_payment_strict_send[2].op_not_authorized, 'pathPaymentStrictSendNotAuthorized');
});

test('the simulated USDC issuer is fixed: the same in every new ledger, and its ledger file holds no key for it', async () => {
  assert.ok(StrKey.isValidEd25519PublicKey(SIM_USDC_ISSUER));
  const dir = mkdtempSync(join(tmpdir(), 'ng-sim-issuer-'));
  try {
    const issuers = [];
    for (const name of ['first.json', 'second.json']) {
      const sim = await startSimHorizon({ stateFile: join(dir, name) });
      try {
        const assets = await (await fetch(sim.url + '/__sim/assets')).json();
        const health = await (await fetch(sim.url + '/health')).json();
        assert.equal(assets.simulated, true);
        assert.equal(assets.usdc.asset, 'USDC:' + assets.usdc.issuer);
        assert.equal(health.usdcIssuer, assets.usdc.issuer);
        issuers.push(assets.usdc.issuer);
      } finally {
        await sim.close();
      }
      // The one secret in a ledger file is its Friendbot's (sim-only). The issuer has no key in it: the engine moves its balances itself.
      const saved = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const secrets = JSON.stringify(saved).match(/S[A-Z2-7]{55}/g) ?? [];
      assert.deepEqual(secrets, [saved.friendbotSecret]);
      assert.deepEqual(Object.keys(saved.usdc).sort(), ['code', 'issuer', 'marketMaker', 'usdcPerXlm']);
    }
    assert.deepEqual(issuers, [SIM_USDC_ISSUER, SIM_USDC_ISSUER]);
    assert.ok(!existsSync(join(dir, 'third.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the walkthrough\'s USDC grant is switched on by the copy\'s own settings only, and says so in its health answer', async () => {
  const demo = { RIG_MODE: 'sim', STUDIO_USDC_FUNDING: 'true', SIM_DEMO_USDC: '1' };
  assert.equal(demoUsdcFromEnv(demo), true);
  for (const other of [{ RIG_MODE: 'testnet' }, { STUDIO_USDC_FUNDING: 'false' }, { SIM_DEMO_USDC: '0' }, { SIM_DEMO_USDC: 'true' }]) assert.equal(demoUsdcFromEnv({ ...demo, ...other }), false);
  assert.equal(demoUsdcFromEnv({}), false);
  const plain = conversionFixture();
  const granting = conversionFixture({ demoUsdc: true });
  assert.equal('simulatedFriendbotUsdc' in (await (await plain.request('/health')).json()), false);
  assert.equal((await (await granting.request('/health')).json()).simulatedFriendbotUsdc, '250');
});

test('POST /__sim/demo-usdc stops the walkthrough\'s grant for accounts made afterwards, and only in a copy that has it', async () => {
  const f = conversionFixture({ demoUsdc: true });
  /** A new wallet from Friendbot, and what it holds: [asset, amount] by line. */
  const made = async () => {
    const wallet = Keypair.random().publicKey();
    assert.equal((await f.request('/friendbot?addr=' + wallet)).status, 200);
    return async () => (await (await f.request('/accounts/' + wallet)).json()).balances.map((line) => [line.asset_code ?? line.asset_type, line.balance]);
  };
  const says = async () => (await (await f.request('/health')).json()).simulatedFriendbotUsdc;
  const [withGrant, bare] = [[['USDC', '250.0000000'], ['native', '10000.0000000']], [['native', '10000.0000000']]];
  const organizer = await made();
  assert.deepEqual(await organizer(), withGrant);
  assert.deepEqual(await f.control('demo-usdc', { on: false }), { simulated: true, on: false });
  assert.equal(await says(), undefined, 'the health answer names no grant while none is given');
  const guest = await made();
  assert.deepEqual(await guest(), bare, 'a wallet made afterwards has no USDC line, as on Testnet');
  assert.deepEqual(await organizer(), withGrant, 'a wallet from before keeps its own');
  assert.deepEqual(await f.control('demo-usdc', { on: true }), { simulated: true, on: true });
  assert.equal(await says(), '250');
  assert.deepEqual(await (await made())(), withGrant);
  assert.deepEqual(await guest(), bare, 'nothing is given afterwards to an account that exists');
  // Nothing but true or false is a setting, and only POST sets it.
  const post = (g, body) => g.request('/__sim/demo-usdc', { method: 'POST', body });
  for (const wrong of ['{}', '{"on":"false"}', '{"on":0}', '{"on":null}', 'null', 'off']) assert.equal((await post(f, wrong)).status, 400, wrong);
  assert.equal((await f.request('/__sim/demo-usdc')).status, 404);
  assert.equal(await says(), '250', 'a refused setting changes nothing');
  // The control can never switch a grant on where the copy's own settings give none.
  const plain = conversionFixture();
  for (const body of ['{"on":true}', '{"on":false}']) assert.equal((await post(plain, body)).status, 400);
  assert.equal('simulatedFriendbotUsdc' in (await (await plain.request('/health')).json()), false);
  // It is not kept: a simulator that starts again follows its copy's settings.
  await f.control('demo-usdc', { on: false });
  f.restart({ demoUsdc: true });
  assert.equal(await says(), '250');
  f.dispose();
});

test('a negative or zero amount is refused in every operation the simulator runs, with the network\'s own code, and moves nothing', () => {
  // Each raw value is written into the signed operation itself, past the SDK's own checks.
  const cases = [
    ['payment', (f) => Operation.payment({ destination: f.distribution.publicKey(), amount: '1', asset: Asset.native() }), 'amount'],
    ['createAccount', () => Operation.createAccount({ destination: Keypair.random().publicKey(), startingBalance: '2' }), 'startingBalance'],
    ['pathPaymentStrictSend', (f) => Operation.pathPaymentStrictSend({ destination: f.owner, sendAsset: Asset.native(), sendAmount: '5', destAsset: f.asset, destMin: '1', path: [] }), 'sendAmount'],
    ['pathPaymentStrictSend', (f) => Operation.pathPaymentStrictSend({ destination: f.owner, sendAsset: Asset.native(), sendAmount: '5', destAsset: f.asset, destMin: '1', path: [] }), 'destMin'],
    ['changeTrust', (f) => Operation.changeTrust({ asset: f.asset, limit: '300' }), 'limit'],
  ];
  for (const [type, build, field] of cases) {
    for (const raw of ['-5000000', '-1', ...(field === 'limit' ? [] : ['0'])]) {
      const f = setup();
      const op = build(f);
      op.body().value()[field](xdr.Int64.fromString(raw));
      const tx = new TransactionBuilder(new Account(f.owner, '41'), { networkPassphrase: Networks.TESTNET, fee: '100' }).addOperation(op).setTimeout(60).build();
      tx.sign(f.host);
      const record = f.ledger.submit(tx.toXDR()).record;
      // A starting balance of zero is not malformed on the network: it is below the reserve a new account needs.
      const expected = type === 'createAccount' && raw === '0' ? 'op_low_reserve' : 'op_malformed';
      assert.equal(record.operations[0].code, expected, type + ' ' + field + ' ' + raw);
      assert.equal(record.successful, false);
      assert.deepEqual([f.source().balance, f.line().balance, f.line().limit], ['999999900', '2500000000', '10000000000000'], 'only the fee left the account');
    }
  }
});
