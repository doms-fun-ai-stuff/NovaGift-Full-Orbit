import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { walletScenario, build } from './test-fixture.mjs';
import { reverse } from './wallet-reverse.mjs';
import { caseResult } from './export-evidence.mjs';

const run = (s) => reverse(s.rig, s.host, build, s.sink);
const submissions = (s) => Object.keys(s.ledger.state.transactions).length;

test('SDK reverse is one simulated self-payment with one read and unchanged event, gift and deposit rows', async () => {
  const s = await walletScenario();
  s.db.SwapReceipt = [{ id: 'receipt', version: '3' }];
  s.db.EventDeposit = [{ id: 'deposit', version: '4' }];
  const before = structuredClone(s.db);
  const { row, estimatedXlm, acknowledged } = await run(s);
  assert.equal(acknowledged, true);
  assert.equal(estimatedXlm, '50.0000000');
  assert.equal(submissions(s), 1);
  const [item] = row.swapAttempts;
  assert.equal(item.maxIn, '50.2500000');
  assert.equal(item.spent, '50.0000000');
  assert.equal(item.assetOut, 'USDC@rig');
  assert.equal(item.received, '10.0000000');
  assert.equal(item.feeXlm, '0.0000100');
  assert.equal(item.from, 'host');
  assert.equal(item.to, 'host');
  assert.equal(item.memo, null);
  assert.deepEqual(
    [row.hostDeltaXlm, row.hostDeltaUsdc, row.distributionDeltaXlm],
    ['-50.0000100', '10.0000000', '0.0000000']
  );
  assert.deepEqual(row.trace, ['quote', 'swap', 'ready']);
  assert.equal(row.routeReads, 1);
  assert.equal(row.guestRouteReads, 0);
  assert.deepEqual(s.db, before);
  const { fixture, trace, result } = s.sink;
  assert.equal(fixture.eventId, null);
  assert.equal(row.deposits.length, 0);
  assert.equal(row.fundedXlm, '0.0000000');
  const saved = JSON.parse(
    JSON.stringify({ closing: result.closing, fingerprint: result.fingerprint })
  );
  const replay = caseResult(
    fixture,
    trace,
    await s.rig.sample(),
    { id: 'wallet-only', build, offset: s.rig.offset },
    undefined,
    saved
  );
  assert.deepEqual(replay.row, row);
  for (const field of ['secret', 'envelopeXdr', 'resultXdr', 'privateKey', 'txXdr'])
    assert.ok(!JSON.stringify(s.sink).includes(field));
});

test('reverse cap rounds up to the next stroop and uses the observed quote', async () => {
  const s = await walletScenario();
  await s.control('market', { strictReceiveRate: { xlm: '50.0000001', usdc: '10' } });
  const { row } = await run(s);
  assert.equal(row.swapAttempts[0].maxIn, '50.2500002');
  assert.equal(row.hostDeltaXlm, '-50.0000101');
});

test('same-size update, new receipt, removed event or inserted deposit prevents a success report', async () => {
  for (const mutation of [
    (db) => (db.QrEvent[0].version = '2'),
    (db) => (db.SwapReceipt = [{ id: 'receipt', version: '3' }]),
    (db) => db.QrEvent.pop(),
    (db) => (db.EventDeposit = [{ id: 'deposit', version: '5' }]),
  ]) {
    const s = await walletScenario();
    s.rig.request = async (path, init) => {
      const res = await s.request(path, init);
      if (init?.method === 'POST') mutation(s.db);
      return res;
    };
    await assert.rejects(run(s), /records changed/);
    assert.equal(s.sink.result, undefined);
  }
});

test('lost acknowledgement reconciles once, loss before inclusion never causes a second submission', async () => {
  for (const fault of ['apply-then-drop', 'drop-before-apply']) {
    const s = await walletScenario();
    await s.control('faults', { fault });
    if (fault === 'apply-then-drop') {
      const result = await run(s);
      assert.equal(result.acknowledged, false);
      assert.equal(submissions(s), 1);
    } else {
      await assert.rejects(run(s), /absent or pending/);
      assert.equal(submissions(s), 0);
    }
    assert.equal(s.ledger.state.pathRequests['strict-receive'], 1);
  }
});

test('frozen, absent or nearly full line and reserve or liabilities prevent signing', async () => {
  for (const state of ['frozen', 'absent', 'full', 'reserve', 'liabilities']) {
    const s = await walletScenario();
    const account = s.ledger.account(s.host.publicKey());
    const line = account.trustlines[s.key];
    if (state === 'frozen') line.frozen = true;
    if (state === 'absent') delete account.trustlines[s.key];
    if (state === 'full')
      line.buyingLiabilities = String(BigInt(line.limit) - BigInt(line.balance) - 99999999n);
    if (state === 'reserve') account.balance = '15000100';
    if (state === 'liabilities') account.sellingLiabilities = '500000000';
    await assert.rejects(run(s), /trustline|insufficient/);
    assert.equal(submissions(s), 0);
    assert.equal(s.ledger.state.pathRequests['strict-receive'], state === 'liabilities' ? 1 : 0);
  }
});

test('no route, misdirected price and replacement issuer never reach submission', async () => {
  for (const field of [
    'no-route',
    'destination_amount',
    'destination_asset_issuer',
    'path',
    'source_asset_code',
  ]) {
    const s = await walletScenario();
    if (field === 'no-route') await s.control('market', { depth: '0' });
    s.rig.request = async (path) => {
      const data = await (await s.request(path)).json();
      if (field !== 'no-route')
        data._embedded.records[0][field] =
          field === 'path'
            ? [{}]
            : field === 'destination_asset_issuer'
              ? Keypair.random().publicKey()
              : '1';
      return Response.json(data);
    };
    await assert.rejects(run(s), /route/);
    assert.equal(submissions(s), 0);
  }
});

test('adverse price movement cannot exceed the signed cap or create a ready milestone', async () => {
  const s = await walletScenario();
  s.rig.request = async (path, init) => {
    if (init?.method === 'POST')
      await s.control('market', { strictReceiveRate: { usdc: '10', xlm: '50.2500001' } });
    return s.request(path, init);
  };
  await assert.rejects(run(s), /included but failed/);
  assert.equal(submissions(s), 1);
  assert.equal(s.ledger.account(s.host.publicKey()).balance, '999999900');
  assert.deepEqual(
    s.sink.trace.map((m) => m.name),
    ['quote', 'swap']
  );
});

test('wrong simulator or alternate host name is refused before discovery', async () => {
  const s = await walletScenario();
  s.rig.base = 'http://localhost:9';
  await assert.rejects(run(s), /local simulation/);
  s.rig.base = s.base;
  s.ledger.state.networkPassphrase = 'different';
  await assert.rejects(run(s), /passphrase/);
  assert.equal(s.ledger.state.pathRequests['strict-receive'], 0);
});

test('an HTTP success naming the wrong transaction cannot masquerade as response loss', async () => {
  const s = await walletScenario();
  s.rig.request = async (path, init) => {
    const res = await s.request(path, init);
    return init?.method === 'POST' ? Response.json({ hash: 'different' }) : res;
  };
  await assert.rejects(run(s), /contradict/);
  assert.equal(submissions(s), 1);
});

test('an included reverse failure is exported with its fee even though the command fails', async () => {
  const s = await walletScenario();
  s.rig.request = async (path, init) => {
    if (init?.method === 'POST') await s.control('market', { depth: '0' });
    return s.request(path, init);
  };
  await assert.rejects(run(s), /included but failed/);
  assert.ok(s.sink.result);
  const [item] = s.sink.result.row.swapAttempts;
  assert.deepEqual(
    [item.result, item.feeXlm, item.received],
    ['too-few-offers', '0.0000100', '0.0000000']
  );
  assert.equal(s.sink.result.row.hostDeltaXlm, '-0.0000100');
  assert.equal(s.sink.result.row.hostDeltaUsdc, '0.0000000');
});