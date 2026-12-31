// node --import tsx --test tests/rig/usdc/support/money.test.mjs
// The journeys' own bookkeeping (watch.ts, money.ts) against the repository's simulated ledger, with no browser:
// what a page would have seen on the wire is played to the watch. A journey is worth nothing if its count stays
// "one payment" when there were two, so most of these cases are money going wrong, and each must show.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Account, Asset, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

const dir = mkdtempSync(join(tmpdir(), 'ng-usdc-money-'));
process.env.USDC_EVIDENCE = dir; // the watch paces its reads through a file there
const { startSimHorizon } = await import('../../../../scripts/rig/sim-horizon.mjs');
const { latestLedger, plantHost } = await import('./fixture.ts');
const { watchWire } = await import('./watch.ts');
const { convertedOnly, facts, fundedFromUsdc, fundedInXlm, nothing } = await import('./money.ts');

let sim;
let rig;
let server;
before(async () => {
  sim = await startSimHorizon({ stateFile: join(dir, 'ledger.json') });
  rig = { mode: 'sim', web: 'http://127.0.0.1:9', horizon: sim.url, mailSink: 'http://127.0.0.1:9', networkPassphrase: Networks.TESTNET, clockFile: null, reminderIntervalMs: 5000 };
  server = new Horizon.Server(sim.url, { allowHttp: true });
});
after(async () => {
  await sim?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A page as the watch sees one: what it would have sent and been answered is played by hand. */
async function page() {
  const emitter = Object.assign(new EventEmitter(), { exposeFunction: async (_name, tell) => (emitter.tell = tell), addInitScript: async () => {} });
  const wire = await watchWire(emitter, rig);
  const answer = (path, status, body) => {
    const request = { method: () => 'POST', url: () => rig.web + path, postData: () => '{}' };
    emitter.emit('request', request);
    emitter.emit('response', { request: () => request, status: () => status, url: request.url, json: body });
  };
  return {
    wire,
    /** The server hands this page a transaction. */
    isHanded: (tx) => {
      const conversion = tx.operations[0].type !== 'payment';
      answer(conversion ? '/api/qr/projects/p/funding/conversions/c1/prepare' : '/api/qr/projects/p/deposits/prepare', 200, async () => ({ xdr: tx.toXDR() }));
    },
    answer,
    asks: (kind) => emitter.tell(kind),
    /** The page hands a signed transaction to the ledger. */
    sends: async (tx) => {
      const body = new URLSearchParams({ tx: tx.toXDR() }).toString();
      emitter.emit('request', { method: () => 'POST', url: () => rig.horizon + '/transactions', postData: () => body });
      await server.submitTransaction(tx, { skipMemoRequiredCheck: true }).catch(() => {});
    },
  };
}

/** An event of 6 XLM, its organizer, and as many windows as asked. `counted`: what the API would say it recorded. */
async function scene(windowCount = 1) {
  const who = await plantHost(rig);
  const distribution = Keypair.random().publicKey();
  assert.equal((await fetch(rig.horizon + '/friendbot?addr=' + distribution)).status, 200);
  const windows = await Promise.all(Array.from({ length: windowCount }, page));
  const counted = { fundedAtomic: '0', excessAtomic: '0', deposits: [] };
  const c = {
    rig, who, projectId: 'p', dueXlm: 6, gifts: 2, windows, handedBefore: {},
    api: { funding: async () => counted },
    books: { distribution, memo: 'NG-TEST', eventId: 'e', opening: { ledger: await latestLedger(rig), host: { xlm: 1_000_000_000n, usdc: 2_500_000_000n }, distribution: { xlm: 100_000_000_000n } } },
  };
  /** The sequence number as the server read it: two transactions built on one reading carry the same number. */
  const read = async () => (await server.loadAccount(who.host.publicKey())).sequenceNumber();
  const build = (sequence, operation, memo) => {
    const builder = new TransactionBuilder(new Account(who.host.publicKey(), sequence), { fee: '100', networkPassphrase: rig.networkPassphrase }).addOperation(operation).setTimeout(120);
    if (memo) builder.addMemo(Memo.text(memo));
    return builder.build();
  };
  const payment = async (sequence) => build(sequence ?? (await read()), Operation.payment({ destination: distribution, asset: Asset.native(), amount: '6' }), 'NG-TEST');
  const conversion = async () =>
    build(await read(), Operation.pathPaymentStrictReceive({ sendAsset: new Asset('USDC', who.issuer), sendMax: '1.206', destination: who.host.publicKey(), destAsset: Asset.native(), destAmount: '6', path: [] }));
  const signed = (tx) => {
    const copy = TransactionBuilder.fromXDR(tx.toXDR(), rig.networkPassphrase);
    copy.sign(who.host);
    return copy;
  };
  const record = (...hashes) => Object.assign(counted, { fundedAtomic: String(60_000_000n * BigInt(hashes.length)), excessAtomic: String(60_000_000n * BigInt(hashes.length - 1)), deposits: hashes.map((txHash) => ({ txHash })) });
  return { c, windows, read, payment, conversion, signed, record };
}
const next = (sequence) => String(BigInt(sequence) + 1n);

test('one payment, released twice to the same window (the question after the wallet\'s answer): the books of a funded event', async () => {
  const { c, windows: [w], payment, signed, record } = await scene();
  assert.deepEqual(await facts(c), nothing());
  const tx = await payment();
  w.isHanded(tx);
  w.asks('payment');
  w.isHanded(tx);
  await w.sends(signed(tx));
  record(tx.hash().toString('hex'));
  assert.deepEqual(await facts(c), fundedInXlm(c));
});

test('a conversion, then a payment: the books after each', async () => {
  const { c, windows: [w], payment, conversion, signed, record } = await scene();
  assert.equal((await fetch(rig.horizon + '/__sim/path-requests', { method: 'POST', body: JSON.stringify({ reset: true }) })).status, 200);
  await fetch(rig.horizon + '/paths/strict-receive?destination_asset_type=native&destination_amount=6&source_assets=USDC%3A' + c.who.issuer);
  const first = await conversion();
  w.isHanded(first);
  w.asks('conversion');
  await w.sends(signed(first));
  assert.deepEqual(await facts(c), convertedOnly(c));
  const second = await payment();
  w.isHanded(second);
  w.asks('payment');
  await w.sends(signed(second));
  record(second.hash().toString('hex'));
  assert.deepEqual(await facts(c), fundedFromUsdc(c));
});

test('the organizer\'s price requests and the guests\' are told apart', async () => {
  const { c } = await scene();
  assert.equal((await fetch(rig.horizon + '/__sim/path-requests', { method: 'POST', body: JSON.stringify({ reset: true }) })).status, 200);
  await fetch(rig.horizon + '/paths/strict-send?source_asset_type=native&source_amount=2&destination_assets=USDC%3A' + c.who.issuer);
  assert.deepEqual(await facts(c), nothing({ guestPriceRequests: 1 }));
  assert.notDeepEqual(await facts(c), nothing(), 'a case that expects no guest to ask for a price sees one');
});

test('12 XLM for a 6 XLM event: two payments released to two windows show in every count', async () => {
  const { c, windows: [a, b], read, payment, signed, record } = await scene(2);
  const sequence = await read();
  const [one, two] = [await payment(sequence), await payment(next(sequence))];
  a.isHanded(one);
  b.isHanded(two);
  a.asks('payment');
  b.asks('payment');
  await a.sends(signed(one));
  await b.sends(signed(two));
  record(one.hash().toString('hex'), two.hash().toString('hex'));
  const now = await facts(c);
  assert.deepEqual(
    [now.released.payments, now.signableTogether, now.asked.payments, now.handedOver.payments, now.onLedger.payments, now.event.gained, now.event.excess],
    [2, 1, 2, 2, 2, '12.0000000', '6.0000000'],
  );
});

test('two signable at once show even when only one ever lands, and when nothing was signed at all', async () => {
  const { c, windows: [a, b], read, payment, conversion, signed, record } = await scene(2);
  const sequence = await read();
  const paid = await payment(sequence);
  a.isHanded(paid);
  b.isHanded(await conversion());
  assert.equal((await facts(c)).signableTogether, 1);
  await a.sends(signed(paid));
  record(paid.hash().toString('hex'));
  const now = await facts(c);
  assert.deepEqual([now.signableTogether, now.onLedger.payments, now.event.gained], [1, 1, '6.0000000'], 'the money is right, and the rule was still broken');
});

test('one transaction handed to two windows and sent by both: once in a ledger, and still seen as released twice and handed over twice', async () => {
  const { c, windows: [a, b], payment, signed, record } = await scene(2);
  const tx = await payment();
  for (const w of [a, b]) {
    w.isHanded(tx);
    await w.sends(signed(tx));
  }
  record(tx.hash().toString('hex'));
  const now = await facts(c);
  assert.deepEqual([now.releasedTwice, now.released.payments, now.handedOver.payments, now.onLedger.payments], [1, 1, 2, 1]);
});

test('a transaction the server never released to that page, and an answer that cannot be read, are counted, not dropped', async () => {
  const { c, windows: [a, b], payment, signed } = await scene(2);
  const tx = await payment();
  a.isHanded(tx);
  await b.sends(signed(tx)); // b was handed nothing
  assert.equal((await facts(c)).handedOver.other, 1);
  a.answer('/api/qr/projects/p/deposits/prepare', 200, () => Promise.reject(new Error('the page has gone')));
  a.answer('/api/qr/projects/p/deposits/prepare', 200, async () => ({ xdr: 'not a transaction' }));
  a.answer('/api/qr/projects/p/deposits/prepare', 409, async () => ({ error: 'funding_in_progress' }));
  assert.equal((await facts(c)).released.unreadable, 2, 'the two 200 answers; a refusal releases nothing');
  assert.deepEqual(a.wire.requests.map((r) => r.path + ' ' + r.status).slice(-1), ['/api/qr/projects/<id>/deposits/prepare 409']);
});

test('a payment the ledger credits but the server counted twice, or not at all, shows', async () => {
  const { c, windows: [w], payment, signed, record } = await scene();
  const tx = await payment();
  w.isHanded(tx);
  w.asks('payment');
  await w.sends(signed(tx));
  assert.notDeepEqual(await facts(c), fundedInXlm(c), 'landed, counted nowhere');
  const hash = tx.hash().toString('hex');
  record(hash, hash);
  const now = await facts(c);
  assert.deepEqual([now.event.gained, now.event.funded, now.event.deposits], ['6.0000000', '12.0000000', 2]);
  assert.notDeepEqual(now, fundedInXlm(c));
});
