// The harness's own ledger (network.mjs) answers the Horizon reads that the deposit reservation makes
// (server/src/lib/deposit-attempt.ts and deposit-history.ts): a transaction by hash, the newest ledger, an
// account's history backward and forward with cursor and limit, the root answer, the account, fee stats.
// The same script of payments and empty ledgers runs on it and on the rig's simulator
// (scripts/rig/sim-horizon.mjs), both are read through the server's own reader, and what the reservation
// relies on must come out the same: "complete history", "not found" and "a ledger closed after the limit".
// The harness's ledger also has what a check of the reservation needs and no real network offers: a clock the
// harness moves (so the 15-second pace of looks and a 120-second time limit pass without waiting), a count of
// every read the app makes, and a Horizon that lags behind the account it shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { wallets } from './fixture.mjs';
import { network } from './network.mjs';
import { IDLE_CLOSE_MS, startSimHorizon } from '../rig/sim-horizon.mjs';
import { HorizonUnavailableError } from '../../server/src/lib/funding.ts';
import { horizonReader, ledgerPoint, ledgerTransaction } from '../../server/src/lib/deposit-history.ts';

const FAKE = 'https://offline.invalid';
const MEMO = 'NG-QAFAKE2345';
const realFetch = globalThis.fetch;
process.env.NETWORK_PASSPHRASE = Networks.TESTNET;
process.env.HORIZON_URL = FAKE;

const keys = wallets();
const net = network(false, keys); // installs the harness's fetch and its checks on every submission
const fakeFetch = globalThis.fetch;

const dir = mkdtempSync(join(tmpdir(), 'ngqa-network-'));
const clock = { at: Math.floor(Date.now() / 1000) * 1000 };
let fire = () => {};
let sim;

/** Points the server's reader (HORIZON_URL and fetch) at the harness's ledger or at the rig's simulator. */
const systems = {
  fake: { use: () => Object.assign(globalThis, { fetch: fakeFetch }) && (process.env.HORIZON_URL = FAKE) },
  sim: { use: () => Object.assign(globalThis, { fetch: realFetch }) && (process.env.HORIZON_URL = sim.url) },
};

test.before(async () => {
  sim = await startSimHorizon({
    stateFile: join(dir, 'ledger.json'),
    idleCloseMs: IDLE_CLOSE_MS,
    now: () => clock.at,
    schedule: (fn) => {
      fire = fn;
      return () => {};
    },
  });
  await net.setup(); // the harness's wallets, funded on its ledger (the distribution account does not exist yet)
  for (const key of [keys.owner, keys.scanner]) assert.equal((await realFetch(sim.url + '/friendbot?addr=' + key.publicKey())).status, 200);
});

test.after(async () => {
  globalThis.fetch = realFetch;
  await sim?.close();
  rmSync(dir, { recursive: true, force: true });
});

const owner = keys.owner.publicKey();
const scanner = keys.scanner.publicKey();
const nobody = keys.pool.publicKey(); // a wallet of the harness that has no account yet
const ledgerToken = (sequence) => (BigInt(sequence) << 32n).toString();
const unixNow = () => Math.floor(Date.now() / 1000);

/** A signed payment from the account as the system under use shows it now. */
async function payment(from, to, amount, memo) {
  const account = await horizonReader.account(from.publicKey());
  const builder = new TransactionBuilder(new Account(from.publicKey(), account.sequence), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
    timebounds: { minTime: 0, maxTime: unixNow() + 600 },
  }).addOperation(Operation.payment({ destination: to, asset: Asset.native(), amount }));
  if (memo) builder.addMemo(Memo.text(memo));
  const tx = builder.build();
  tx.sign(from);
  return tx;
}

/** How each system is driven: a payment that lands, one that fails in its ledger, an empty ledger. */
const drivers = {
  fake: {
    async pay(from, to, amount, memo = null) {
      let hash;
      await net.transfer('unit', [[from.publicKey(), to, amount, 'payment', memo]], async () => {
        hash = (await net.server.submitTransaction(await payment(from, to, amount, memo))).hash;
        return hash;
      });
      return hash;
    },
    /** The first send fails on the ledger (fee charged, sequence used); the wallet then sends it again. */
    async failThenPay(from, to, amount) {
      const hashes = [];
      await net.transfer('unit', [[from.publicKey(), to, amount, 'payment', null]], async () => {
        net.fault('fail-on-ledger');
        const failed = await payment(from, to, amount);
        hashes.push(failed.hash().toString('hex'));
        await assert.rejects(net.server.submitTransaction(failed), (e) => e.response?.data?.extras?.result_codes?.transaction === 'tx_failed');
        hashes.push((await net.server.submitTransaction(await payment(from, to, amount))).hash);
        return hashes[1];
      });
      return hashes;
    },
    emptyLedger: (at) => (at === undefined ? net.closeLedger() : net.pinCloseTime(at)),
  },
  sim: {
    async submit(tx) {
      const res = await realFetch(sim.url + '/transactions', { method: 'POST', body: new URLSearchParams({ tx: tx.toXDR() }) });
      return { status: res.status, hash: tx.hash().toString('hex'), body: await res.json() };
    },
    async pay(from, to, amount, memo = null) {
      const sent = await this.submit(await payment(from, to, amount, memo));
      assert.equal(sent.status, 200);
      return sent.hash;
    },
    async failThenPay(from, to, amount) {
      const failed = await this.submit(await payment(from, to, '999999')); // more than the wallet holds: fails in its ledger
      assert.equal(failed.body.extras.result_codes.transaction, 'tx_failed');
      return [failed.hash, await this.pay(from, to, amount)];
    },
    emptyLedger(at) {
      clock.at = at === undefined ? clock.at + IDLE_CLOSE_MS : at * 1000;
      fire();
    },
  },
};

/** What the reservation reads, through the server's own reader, in terms that do not depend on ledger numbers. */
async function scriptAndFacts(name) {
  systems[name].use();
  const drive = drivers[name];
  const start = ledgerPoint(await horizonReader.newestLedger());
  const cursor0 = start.pagingToken;
  assert.equal(cursor0, ledgerToken(start.sequence), 'a ledger\'s own paging token is its number shifted left by 32 bits');

  const first = await drive.pay(keys.owner, scanner, '2', MEMO);
  drive.emptyLedger();
  const [failed, second] = await drive.failThenPay(keys.owner, scanner, '3');
  drive.emptyLedger();
  drive.emptyLedger();
  const incoming = await drive.pay(keys.scanner, owner, '1');
  const names = new Map([[first, 'first'], [failed, 'failed'], [second, 'second'], [incoming, 'incoming']]);

  const passphrase = Networks.TESTNET;
  /** One page as the server parses it: which transactions, in which ledger after the start, at which token. */
  const page = async (account, query) => {
    const listing = await horizonReader.accountTransactions(account, { limit: 200, ...query });
    if (typeof listing === 'string') return listing;
    return listing._embedded.records.map((row) => {
      const parsed = ledgerTransaction(row, passphrase);
      assert.equal(row.paging_token, ((BigInt(row.ledger) << 32n) | 4096n).toString(), 'a transaction\'s token: its ledger, then its place in it');
      assert.ok(Number.isFinite(Date.parse(row.created_at)));
      return { tx: names.get(parsed.innerHash) ?? 'before the script', ledger: row.ledger - start.sequence, token: row.paging_token, successful: row.successful };
    });
  };
  const sinceStart = (records) => records.filter((r) => r.ledger > 0).map((r) => r.tx);
  const forward = await page(owner, { order: 'asc', cursor: cursor0 });
  const twoForward = await page(owner, { order: 'asc', cursor: cursor0, limit: 2 });
  const afterTwo = await page(owner, { order: 'asc', cursor: twoForward.at(-1).token, limit: 2 });
  const newestTwo = await page(owner, { order: 'desc', limit: 2 });
  const olderThanThose = await page(owner, { order: 'desc', cursor: newestTwo.at(-1).token });
  const everything = await (await fetch(process.env.HORIZON_URL + '/accounts/' + owner + '/transactions?order=asc&limit=200&include_failed=true&cursor=' + cursor0)).json();
  const newest = ledgerPoint(await horizonReader.newestLedger());
  const root = await horizonReader.root();
  const lost = ledgerTransaction(await horizonReader.transaction(failed), passphrase);
  const account = await horizonReader.account(owner);
  const answered = await fetch(process.env.HORIZON_URL + '/accounts/' + owner);
  const native = account.balances.find((b) => b.asset_type === 'native');

  // A ledger that closes at a chosen time: the newest ledger says so, and the history gains nothing.
  const later = Math.floor(newest.closedAtMs / 1000) + 126;
  drive.emptyLedger(later);
  const pinned = ledgerPoint(await horizonReader.newestLedger());

  return {
    // Each payment closes its own ledger at once; empty ledgers lie between them.
    ledgers: forward.map((r) => [r.tx, r.ledger]),
    newestLedger: newest.sequence - start.sequence,
    newestToken: newest.pagingToken === ledgerToken(newest.sequence),
    // Complete history: read forward from a cursor to a page with fewer than limit records; the cursor record itself excluded.
    forward: sinceStart(forward),
    forwardSuccessfulOnly: forward.every((r) => r.successful),
    twoForward: sinceStart(twoForward),
    afterTwo: sinceStart(afterTwo),
    nothingAfterTheLast: await page(owner, { order: 'asc', cursor: forward.at(-1).token }),
    // A ledger's own token lies before the transaction in it: stored as a cursor, it loses nothing of that ledger.
    fromTheNewestLedger: sinceStart(await page(owner, { order: 'asc', cursor: newest.pagingToken })),
    fromTheLedgerAfter: await page(owner, { order: 'asc', cursor: ledgerToken(newest.sequence + 1) }),
    // Backward, newest first, as the first look reads.
    newestTwo: sinceStart(newestTwo),
    olderThanThose: sinceStart(olderThanThose),
    withFailed: everything._embedded.records.map((r) => [names.get(r.hash), r.successful]),
    theOtherSide: sinceStart(await page(scanner, { order: 'asc', cursor: cursor0 })),
    // The server holds the network's whole history.
    root: [root.history_latest_ledger - start.sequence, root.history_elder_ledger],
    // Not found: a hash the ledger never saw, the history and the account of a wallet that does not exist.
    unknownHash: await horizonReader.transaction('ab'.repeat(32)),
    noAccount: await horizonReader.account(nobody),
    noHistory: [await page(nobody, { order: 'desc' }), await page(nobody, { order: 'asc', cursor: cursor0 })],
    // Found: by hash, successful or failed in its ledger with the fee it was charged and its result.
    found: ledgerTransaction(await horizonReader.transaction(first), passphrase).record.successful,
    failed: [lost.record.successful, lost.feeCharged, typeof lost.resultXdr, lost.record.ledger - start.sequence],
    // The account as step 5 reads it, and the ledger its answer reflects.
    account: [typeof account.sequence, /^[1-9]\d*$/.test(account.sequence), account.subentry_count, account.num_sponsoring, account.num_sponsored, native.selling_liabilities],
    latestLedgerHeader: Number(answered.headers.get('latest-ledger')) - start.sequence,
    baseFee: (await horizonReader.feeStats()).last_ledger_base_fee,
    // A ledger closed after a time limit: the newest ledger's close time is the time it was closed at.
    pinned: [pinned.sequence - newest.sequence, pinned.closedAtMs === later * 1000],
    pinnedHistory: sinceStart(await page(owner, { order: 'asc', cursor: cursor0 })),
  };
}

test('the network has its own clock: it starts behind this machine\'s, ledgers close by it, and the harness lets time pass on it without waiting', async () => {
  systems.fake.use();
  const networkSeconds = () => Math.floor(net.now() / 1000);
  // A payment as the reservation builds it: its time limit is counted on the server's clock, which the harness
  // sets to the network's. That limit lies behind this machine's clock, and the network takes the payment all the same.
  const limit = networkSeconds() + 20;
  assert.ok(limit < unixNow(), 'the network\'s clock starts well behind this machine\'s');
  const build = async () => {
    const account = await horizonReader.account(owner);
    const tx = new TransactionBuilder(new Account(owner, account.sequence), { fee: '100', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime: limit } })
      .addOperation(Operation.payment({ destination: scanner, asset: Asset.native(), amount: '1' }))
      .build();
    tx.sign(keys.owner);
    return tx;
  };
  let hash;
  const before = networkSeconds();
  await net.transfer('clock', [[owner, scanner, '1', 'payment', null]], async () => {
    hash = (await net.server.submitTransaction(await build())).hash;
    return hash;
  });
  const landed = ledgerPoint(await horizonReader.newestLedger());
  const closedAt = landed.closedAtMs / 1000;
  assert.ok(closedAt >= before && closedAt <= networkSeconds(), 'its ledger closed at the network\'s time, not this machine\'s');

  // Fifteen seconds pass on the network at once.
  const [networkBefore, machineBefore] = [net.now(), Date.now()];
  await net.wait(15);
  const [passed, waited] = [net.now() - networkBefore, Date.now() - machineBefore];
  assert.ok(passed >= 15_000 && passed < 15_000 + waited + 50, 'the network\'s clock moved on 15 seconds (' + passed + ' ms)');
  assert.ok(waited < 1000, 'and nobody waited (' + waited + ' ms)');
  net.closeLedger();
  const next = ledgerPoint(await horizonReader.newestLedger());
  assert.ok(next.closedAtMs / 1000 >= closedAt + 15, 'the next ledger closes after that time');
  assert.equal(next.sequence, landed.sequence + 1);

  // Past the limit on the network's clock, a transaction with that limit is too late. The harness never sends
  // one by accident (its own guard on every submission), so this one is announced.
  await net.wait(6);
  assert.ok(networkSeconds() > limit);
  await net.transfer('clock-late', [[owner, scanner, '1', 'payment', null]], async () => {
    const late = await build();
    net.expectTooLate(late);
    await assert.rejects(net.server.submitTransaction(late), (e) => e.response?.data?.extras?.result_codes?.transaction === 'tx_too_late');
    return (await net.server.submitTransaction(await payment(keys.owner, scanner, '1'))).hash; // a payment inside its limit lands
  });
  // Time on the network never runs backwards, and never so far ahead of this machine that the worker's payouts,
  // stamped by this machine's clock, would come too late for it: the harness stops with the reason instead.
  await assert.rejects(async () => net.wait(-1), /forward/);
  const untouched = net.now();
  await assert.rejects(async () => net.wait(3600), /ahead of this machine/);
  assert.ok(net.now() - untouched < 1000, 'a refused wait moves nothing');
  net.closeLedger(); // the newest ledger holds no transaction, as the script of the next test finds it on both systems
  net.verify();
});

test('the harness\'s ledger answers the reservation\'s reads as the rig\'s simulator does', async () => {
  const fake = await scriptAndFacts('fake');
  const simulator = await scriptAndFacts('sim');
  assert.deepEqual(fake, simulator);
  // And both say what the reservation takes them to say.
  assert.deepEqual(fake, {
    ledgers: [['first', 1], ['second', 4], ['incoming', 7]],
    newestLedger: 7,
    newestToken: true,
    forward: ['first', 'second', 'incoming'],
    forwardSuccessfulOnly: true,
    twoForward: ['first', 'second'],
    afterTwo: ['incoming'],
    nothingAfterTheLast: [],
    fromTheNewestLedger: ['incoming'],
    fromTheLedgerAfter: [],
    newestTwo: ['incoming', 'second'],
    olderThanThose: ['first'],
    withFailed: [['first', true], ['failed', false], ['second', true], ['incoming', true]],
    theOtherSide: ['first', 'second', 'incoming'],
    root: [7, 1],
    unknownHash: null,
    noAccount: null,
    noHistory: ['not_found', 'not_found'],
    found: true,
    failed: [false, 100n, 'string', 3],
    account: ['string', true, 0, 0, 0, '0.0000000'],
    latestLedgerHeader: 7,
    baseFee: '100',
    pinned: [1, true],
    pinnedHistory: ['first', 'second', 'incoming'],
  });
  systems.fake.use();
  net.verify();
});

test('the harness closes ledgers itself: one at a time, at a chosen time, never backwards', async () => {
  systems.fake.use();
  const before = ledgerPoint(await horizonReader.newestLedger());
  net.closeLedger();
  const next = ledgerPoint(await horizonReader.newestLedger());
  assert.equal(next.sequence, before.sequence + 1);
  assert.ok(next.closedAtMs >= before.closedAtMs);
  const limit = Math.floor(next.closedAtMs / 1000) + 120;
  net.pinCloseTime(limit + 5);
  assert.equal(ledgerPoint(await horizonReader.newestLedger()).closedAtMs, (limit + 5) * 1000, 'exactly 5 seconds past a limit');
  net.pinCloseTime(limit + 6);
  assert.equal(ledgerPoint(await horizonReader.newestLedger()).closedAtMs, (limit + 6) * 1000, 'strictly more than 5 seconds past it');
  net.pinCloseTime(limit); // earlier than the last close: the ledger closes, at the last close time
  const last = ledgerPoint(await horizonReader.newestLedger());
  assert.deepEqual([last.sequence, last.closedAtMs], [next.sequence + 3, (limit + 6) * 1000]);
  assert.deepEqual(net.newestLedger(), { sequence: last.sequence, closedAt: limit + 6 });
  // The ledger by its number, as the payout worker asks for it, agrees with the newest one.
  const byNumber = await (await fetch(FAKE + '/ledgers/' + last.sequence)).json();
  assert.deepEqual([byNumber.sequence, Date.parse(byNumber.closed_at), byNumber.paging_token], [last.sequence, last.closedAtMs, last.pagingToken]);
});

test('a transaction the network holds is not found until its ledger closes', async () => {
  systems.fake.use();
  let held;
  await net.transfer('held', [[owner, scanner, '1', 'payment', null]], async () => {
    net.fault('hold');
    // Valid beyond the ledger times the test above closed at.
    held = await payment(keys.owner, scanner, '1');
    await assert.rejects(net.server.submitTransaction(held), (e) => e.response?.status === 504);
    const hash = held.hash().toString('hex');
    assert.equal(await horizonReader.transaction(hash), null);
    const cursor = ledgerPoint(await horizonReader.newestLedger()).pagingToken;
    net.closeLedger(); // the held transaction goes into this ledger
    assert.equal(ledgerTransaction(await horizonReader.transaction(hash), Networks.TESTNET).record.successful, true);
    const listing = await horizonReader.accountTransactions(owner, { order: 'asc', cursor, limit: 200 });
    assert.deepEqual(listing._embedded.records.map((r) => r.hash), [hash], 'and into the history after the ledger that was newest before');
    return hash;
  });
  net.verify();
});

test('only the reads the app makes are answered, and an unreachable Horizon proves nothing', async () => {
  systems.fake.use();
  for (const path of ['/ledgers?order=desc&limit=2', '/ledgers?order=desc', '/ledgers', '/?x=1', '/accounts/' + owner + '/transactions?order=up&limit=200',
    '/accounts/' + owner + '/transactions?order=asc&limit=201', '/accounts/' + owner + '/transactions?order=asc&limit=200&cursor=abc',
    '/accounts/' + owner + '/transactions?order=asc&limit=200&include_failed=maybe', '/accounts/' + Keypair.random().publicKey() + '/transactions?order=asc&limit=200',
    '/accounts/' + owner + '/payments']) {
    await assert.rejects(fetch(FAKE + path), /Unexpected request/, path);
  }
  // The oldest ledger is a read the app makes on a Horizon whose history is cut short (Testnet's): answered here too.
  const oldest = ledgerPoint(await horizonReader.oldestLedger());
  assert.ok(oldest.sequence < ledgerPoint(await horizonReader.newestLedger()).sequence);
  net.setOffline(true);
  try {
    for (const read of [() => horizonReader.newestLedger(), () => horizonReader.root(), () => horizonReader.transaction('ab'.repeat(32)),
      () => horizonReader.account(owner), () => horizonReader.accountTransactions(owner, { order: 'asc', cursor: '1', limit: 200 }), () => horizonReader.feeStats()]) {
      await assert.rejects(read(), HorizonUnavailableError);
    }
  } finally {
    net.setOffline(false);
  }
});

test('every Horizon read the app makes is noted, by what was read; the harness\'s own reads are not', async () => {
  systems.fake.use();
  const newest = ledgerPoint(await horizonReader.newestLedger());
  const mark = net.reads.length;
  const unknown = 'ab'.repeat(32);
  await horizonReader.transaction(unknown);
  await horizonReader.accountWithLedger(owner);
  await horizonReader.accountTransactions(owner, { order: 'asc', cursor: '1', limit: 200 });
  await horizonReader.accountTransactions(scanner, { order: 'desc', limit: 200, includeFailed: true });
  await horizonReader.newestLedger();
  await horizonReader.ledger(newest.sequence);
  await horizonReader.root();
  await horizonReader.feeStats();
  assert.deepEqual(net.reads.slice(mark), [
    'transaction ' + unknown, 'account ' + owner, 'history ' + owner, 'history ' + scanner, 'ledger-end', 'ledger ' + newest.sequence, 'root', 'fees',
  ]);
  // What the harness reads for its own checks is no read of the app's.
  await net.server.loadAccount(owner);
  await net.balance(owner);
  assert.equal(net.reads.length, mark + 8);
  // A read that got no answer was still asked for; a request the app must never make is refused and not noted.
  net.setOffline(true);
  try {
    await assert.rejects(horizonReader.account(owner), HorizonUnavailableError);
  } finally {
    net.setOffline(false);
  }
  await assert.rejects(fetch(FAKE + '/accounts/' + owner + '/payments'), /Unexpected request/);
  assert.deepEqual(net.reads.slice(mark + 8), ['account ' + owner]);
});

test('a Horizon that lags: the hash and the history do not show a payment that the account already shows as sent', async () => {
  systems.fake.use();
  const before = ledgerPoint(await horizonReader.newestLedger());
  const sequenceBefore = BigInt((await horizonReader.account(owner)).sequence);
  const hash = await drivers.fake.pay(keys.owner, scanner, '1', MEMO);
  const paidIn = ledgerPoint(await horizonReader.newestLedger()).sequence;
  const inHistory = async (query) => (await horizonReader.accountTransactions(owner, { limit: 200, ...query }))._embedded.records.some((r) => r.hash === hash);
  assert.ok((await horizonReader.transaction(hash)) !== null && (await inHistory({ order: 'desc', includeFailed: true })));

  net.lagFrom(paidIn); // this Horizon has not taken in that ledger, nor any after it
  net.closeLedger();
  net.pinCloseTime(Math.floor(before.closedAtMs / 1000) + 126); // however many ledgers close and whenever
  assert.equal(await horizonReader.transaction(hash), null, 'the hash is "not found"');
  assert.equal(await inHistory({ order: 'asc', cursor: before.pagingToken }), false, 'the history read forward ends before it');
  assert.equal(await inHistory({ order: 'desc', includeFailed: true }), false, 'the history read back does not list it');
  // The account, the ledgers and the root are answered from the present: the sequence number is used.
  const view = await horizonReader.accountWithLedger(owner);
  assert.equal(BigInt(view.body.sequence), sequenceBefore + 1n);
  assert.equal(view.latestLedger, paidIn + 2);
  assert.equal((await horizonReader.ledger(view.latestLedger)).sequence, paidIn + 2);
  assert.equal((await horizonReader.root()).history_latest_ledger, paidIn + 2);
  assert.equal(ledgerPoint(await horizonReader.newestLedger()).sequence, paidIn + 2);
  // What the harness itself knows of the ledger is not behind.
  assert.equal(await net.balance(scanner) > 0n, true);

  net.lagFrom(null); // it has caught up
  assert.equal(ledgerTransaction(await horizonReader.transaction(hash), Networks.TESTNET).record.ledger, paidIn);
  assert.equal(await inHistory({ order: 'asc', cursor: before.pagingToken }), true);
  net.verify();
});

// Last in this file: it trips the harness's guard on purpose, and a tripped guard fails every later verify().
test('a payout from the distribution account is held to this machine\'s clock as before: sent past its limit by it, the harness refuses the run', async () => {
  systems.fake.use();
  const distribution = keys.pool.publicKey();
  // Ahead on the network's clock, behind this machine's: the worker stamps its payouts by this machine's clock,
  // so a payout with such a limit is one the worker sent too late.
  const limit = Math.floor(net.now() / 1000) + 60;
  assert.ok(limit < unixNow());
  const payout = new TransactionBuilder(new Account(distribution, '1'), { fee: '100', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime: limit } })
    .addOperation(Operation.payment({ destination: scanner, asset: Asset.native(), amount: '1' }))
    .build();
  payout.sign(keys.pool);
  const sent = net.submissions.length;
  await assert.rejects(
    net.transfer('late-payout', [[distribution, scanner, '1', 'payment', null]], async () => (await net.server.submitTransaction(payout)).hash),
    assert.AssertionError,
  );
  assert.equal(net.submissions.length, sent, 'it never reached the ledger');
  assert.throws(() => net.verify(), assert.AssertionError);
});
