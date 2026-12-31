// What the server's deposit reservation reads from Horizon, pinned on the simulator as it uses it:
// an account's history read forward from a cursor until a page holds fewer than limit records, a
// cursor made from a ledger number, the newest ledger, the root answer's history range, a hash the
// ledger never saw, and the ledger an account answer reflects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { IDLE_CLOSE_MS, startSimHorizon } from './sim-horizon.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ng-sim-history-'));
const clock = { at: Math.floor(Date.now() / 1000) * 1000 };
let fire = () => {};
let sim;

const owner = Keypair.random();
const distribution = Keypair.random();
const stranger = Keypair.random();

test.before(async () => {
  // Idle closes on, with a clock and an interval this file moves by hand (see emptyLedgers).
  sim = await startSimHorizon({
    stateFile: join(dir, 'ledger.json'),
    idleCloseMs: IDLE_CLOSE_MS,
    now: () => clock.at,
    schedule: (fn) => {
      fire = fn;
      return () => {};
    },
  });
  for (const key of [owner, distribution, stranger]) assert.equal((await fetch(sim.url + '/friendbot?addr=' + key.publicKey())).status, 200);
});

test.after(async () => {
  await sim?.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = (path) => fetch(sim.url + path);
const json = async (path) => (await get(path)).json();
const records = async (path) => (await json(path))._embedded.records;
const history = (account, query) => records('/accounts/' + account.publicKey() + '/transactions?' + query);
const newestLedger = async () => (await records('/ledgers?order=desc&limit=1'))[0];
const ledgerToken = (sequence) => (BigInt(sequence) << 32n).toString();

/** n intervals pass with nothing submitted: n empty ledgers close, 5 seconds apart. */
function emptyLedgers(n) {
  for (let i = 0; i < n; i += 1) {
    clock.at += IDLE_CLOSE_MS;
    fire();
  }
}

/** Submits one payment (to an account that does not exist when it should fail); resolves the HTTP answer's body. */
async function pay(from, to, amount) {
  const account = await json('/accounts/' + from.publicKey());
  const tx = new TransactionBuilder({ accountId: () => from.publicKey(), sequenceNumber: () => account.sequence, incrementSequenceNumber: () => {} }, {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
    timebounds: { minTime: 0, maxTime: 0 },
  })
    .addOperation(Operation.payment({ destination: to.publicKey(), asset: Asset.native(), amount }))
    .build();
  tx.sign(from);
  const res = await fetch(sim.url + '/transactions', { method: 'POST', body: new URLSearchParams({ tx: tx.toXDR() }) });
  return { status: res.status, hash: tx.hash().toString('hex'), body: await res.json() };
}

test('an account history is read forward from a cursor, page after page, until a page holds fewer than limit records', async () => {
  const paid = [];
  for (const amount of ['1', '2', '3']) paid.push(await pay(owner, distribution, amount));
  const failed = await pay(owner, Keypair.random(), '9'); // no such destination: in a ledger, fee charged, not successful
  assert.equal(failed.status, 400);
  for (const amount of ['4', '5']) paid.push(await pay(owner, distribution, amount));
  assert.deepEqual(paid.map((p) => p.status), [200, 200, 200, 200, 200]);

  // Everything, oldest first: the account's creation, then its five payments. Successful only unless failed ones are asked for.
  const all = await history(owner, 'order=asc&limit=200');
  assert.deepEqual(all.map((r) => r.hash).slice(1), paid.map((p) => p.hash));
  assert.ok(all.every((r) => r.successful));
  assert.equal((await history(owner, 'order=asc&limit=200&include_failed=true')).length, all.length + 1);
  assert.deepEqual(all.map((r) => r.ledger), [...all.map((r) => r.ledger)].sort((a, b) => a - b));
  for (const record of all) {
    assert.match(record.paging_token, /^\d+$/);
    assert.equal(typeof record.envelope_xdr, 'string');
    assert.equal(record.created_at, (await json('/ledgers/' + record.ledger)).closed_at);
  }

  // Forward from the first record's token, two at a time: 2, 2, then 1. Fewer than limit: the present is reached.
  const pages = [];
  let cursor = all[0].paging_token;
  for (;;) {
    const page = await history(owner, 'order=asc&limit=2&cursor=' + cursor);
    pages.push(page);
    if (page.length < 2) break;
    cursor = page.at(-1).paging_token;
  }
  assert.deepEqual(pages.map((page) => page.length), [2, 2, 1]);
  assert.deepEqual(pages.flat().map((r) => r.hash), paid.map((p) => p.hash), 'every later record once, in order, and not the cursor record itself');

  // The last record's token is the new cursor: nothing lies after it until something new lands, and then only that.
  const stored = pages.at(-1).at(-1).paging_token;
  assert.deepEqual(await history(owner, 'order=asc&limit=200&cursor=' + stored), []);
  emptyLedgers(3);
  assert.deepEqual(await history(owner, 'order=asc&limit=200&cursor=' + stored), [], 'empty ledgers add nothing to a history');
  const late = await pay(owner, distribution, '6');
  assert.deepEqual((await history(owner, 'order=asc&limit=200&cursor=' + stored)).map((r) => r.hash), [late.hash]);
  // A payment into an account is in that account's history too, and one between two others is not.
  assert.ok((await history(distribution, 'order=asc&limit=200')).some((r) => r.hash === late.hash));
  assert.ok(!(await history(stranger, 'order=asc&limit=200')).some((r) => r.hash === late.hash));
  // Newest first, the same records backwards; a page is at most limit, and a full page may have more behind it.
  assert.deepEqual((await history(owner, 'order=desc&limit=200')).map((r) => r.hash), [...all.map((r) => r.hash), late.hash].reverse());
  assert.equal((await history(owner, 'order=desc&limit=3')).length, 3);
});

test('a cursor equal to a ledger number shifted left by 32 bits reads from that ledger on', async () => {
  const all = await history(owner, 'order=asc&limit=200');
  const [first, second, third] = all.slice(-3);
  assert.ok(first.ledger < second.ledger && second.ledger < third.ledger);
  const from = (ledger) => history(owner, 'order=asc&limit=200&cursor=' + ledgerToken(ledger));
  // A ledger's own token lies before every transaction in it and after every transaction of earlier ledgers.
  assert.deepEqual((await from(second.ledger)).map((r) => r.hash), [second.hash, third.hash]);
  assert.deepEqual((await from(second.ledger + 1)).map((r) => r.hash), [third.hash]);
  assert.ok(BigInt(first.paging_token) < BigInt(ledgerToken(second.ledger)) && BigInt(ledgerToken(second.ledger)) < BigInt(second.paging_token));
  assert.deepEqual((await history(owner, 'order=desc&limit=200&cursor=' + ledgerToken(second.ledger))).map((r) => r.hash), all.slice(0, -2).map((r) => r.hash).reverse());

  // The first look that finds nothing new: remember the newest ledger, as its token. It is the ledger's own paging token.
  emptyLedgers(2);
  const newest = await newestLedger();
  assert.equal(newest.sequence, third.ledger + 2);
  assert.equal(newest.paging_token, ledgerToken(newest.sequence));
  assert.deepEqual(await from(newest.sequence), []);
  // Whatever lands later is after it, however many empty ledgers lie between.
  emptyLedgers(4);
  const later = await pay(owner, distribution, '7');
  assert.equal(later.body.ledger, newest.sequence + 5);
  assert.deepEqual((await from(newest.sequence)).map((r) => r.hash), [later.hash]);
});

test('GET /ledgers?order=desc&limit=1 answers the newest ledger with the time it closed', async () => {
  const paid = await pay(owner, distribution, '1');
  let newest = await newestLedger();
  assert.deepEqual([newest.sequence, newest.closed_at, newest.operation_count], [paid.body.ledger, paid.body.created_at, 1]);
  emptyLedgers(1);
  newest = await newestLedger();
  assert.deepEqual([newest.sequence, newest.operation_count], [paid.body.ledger + 1, 0]);
  // Whole seconds in UTC, exactly as the server's reader requires it.
  assert.match(newest.closed_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.equal(Date.parse(newest.closed_at), clock.at);
  assert.equal((await records('/ledgers?order=desc&limit=1')).length, 1);
  assert.deepEqual(await json('/ledgers/' + newest.sequence), newest);
});

test('the root answer names the newest and the oldest ledger its history holds', async () => {
  const before = await json('/');
  const newest = await newestLedger();
  assert.deepEqual([before.history_latest_ledger, before.history_latest_ledger_closed_at, before.history_elder_ledger], [newest.sequence, newest.closed_at, 1]);
  emptyLedgers(1);
  assert.equal((await json('/')).history_latest_ledger, newest.sequence + 1);
  const paid = await pay(owner, distribution, '1');
  const after = await json('/');
  assert.deepEqual([after.history_latest_ledger, after.history_elder_ledger], [paid.body.ledger, 1]);
  assert.equal(paid.body.ledger, newest.sequence + 2);
  // The whole history is there: the oldest ledger answers, and the first account's creation is still listed.
  assert.equal((await get('/ledgers/1')).status, 200);
  assert.equal((await history(owner, 'order=asc&limit=1'))[0].ledger, 2);
});

test('GET /transactions/:hash answers 404 for a hash the ledger never saw', async () => {
  const unknown = await get('/transactions/' + 'ab'.repeat(32));
  assert.equal(unknown.status, 404);
  const problem = await unknown.json();
  assert.deepEqual([problem.status, problem.type], [404, 'https://stellar.org/horizon-errors/not_found']);
  // A transaction that was refused before it entered a ledger was never seen either.
  const account = await json('/accounts/' + owner.publicKey());
  const expired = new TransactionBuilder({ accountId: () => owner.publicKey(), sequenceNumber: () => account.sequence, incrementSequenceNumber: () => {} }, {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
    timebounds: { minTime: 0, maxTime: Math.floor(clock.at / 1000) - 1 },
  })
    .addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '1' }))
    .build();
  expired.sign(owner);
  const refused = await fetch(sim.url + '/transactions', { method: 'POST', body: new URLSearchParams({ tx: expired.toXDR() }) });
  assert.equal((await refused.json()).extras.result_codes.transaction, 'tx_too_late');
  assert.equal((await get('/transactions/' + expired.hash().toString('hex'))).status, 404);
  // One that is in a ledger answers with its result, successful or not.
  const paid = await pay(owner, distribution, '1');
  const found = await json('/transactions/' + paid.hash);
  assert.deepEqual([found.hash, found.successful, found.ledger], [paid.hash, true, paid.body.ledger]);
  const failed = await pay(owner, Keypair.random(), '1');
  const record = await json('/transactions/' + failed.hash);
  assert.deepEqual([record.successful, record.fee_charged], [false, '100']);
  assert.equal(typeof record.result_xdr, 'string');
});

test('an account answer carries Latest-Ledger, the ledger it reflects, whether the account exists or not', async () => {
  const latest = (await json('/')).history_latest_ledger;
  const found = await get('/accounts/' + owner.publicKey());
  assert.deepEqual([found.status, found.headers.get('latest-ledger')], [200, String(latest)]);
  const missing = await get('/accounts/' + Keypair.random().publicKey());
  assert.deepEqual([missing.status, missing.headers.get('latest-ledger')], [404, String(latest)]);
  emptyLedgers(2);
  assert.equal((await get('/accounts/' + owner.publicKey())).headers.get('latest-ledger'), String(latest + 2));
  // The ledger it names answers by number at once, with the time it closed.
  assert.equal((await json('/ledgers/' + (latest + 2))).closed_at, (await newestLedger()).closed_at);
});

test('an account that does not exist has no history to page: 404', async () => {
  const nobody = Keypair.random();
  assert.equal((await get('/accounts/' + nobody.publicKey() + '/transactions?order=asc&limit=200')).status, 404);
  assert.equal((await get('/accounts/' + nobody.publicKey() + '/transactions?order=desc&limit=200')).status, 404);
});
