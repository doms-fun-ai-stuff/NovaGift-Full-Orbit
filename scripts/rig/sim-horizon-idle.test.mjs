// The simulated ledger closes while idle, as a real network does: an empty ledger every 5 seconds
// whenever the simulator runs as a server (RIG_SIM_IDLE_CLOSES=0 turns that off), and never while a
// test only imports it. The clock and the interval are injected, so no test here waits real seconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { IDLE_CLOSE_MS, idleCloseMsFromEnv, startSimHorizon } from './sim-horizon.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ng-sim-idle-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const seconds = (isoTime) => Date.parse(isoTime) / 1000;

/** An interval the test fires by hand. */
function handInterval() {
  const timers = [];
  return {
    timers,
    schedule(fn, ms) {
      const timer = { fn, ms, stopped: false };
      timers.push(timer);
      return () => { timer.stopped = true; };
    },
    fire() {
      for (const timer of timers) if (!timer.stopped) timer.fn();
    },
  };
}

/**
 * The simulator as the rig runs it: idle closes on, with a clock and an interval the test moves.
 * pass(n) lets n intervals go by: the clock moves on 5 seconds and the timer fires, n times.
 * A restart passes the clock of the run before it, so that time goes on from there.
 */
async function server(name, options = {}, clock = { at: Math.floor(Date.now() / 1000) * 1000 }) {
  const interval = handInterval();
  const stateFile = join(dir, name, 'ledger.json');
  mkdirSync(join(dir, name), { recursive: true });
  const sim = await startSimHorizon({ stateFile, idleCloseMs: IDLE_CLOSE_MS, now: () => clock.at, schedule: interval.schedule, ...options });
  const json = async (path) => (await fetch(sim.url + path)).json();
  return {
    sim,
    clock,
    interval,
    stateFile,
    json,
    pass(times = 1) {
      for (let i = 0; i < times; i += 1) {
        clock.at += IDLE_CLOSE_MS;
        interval.fire();
      }
    },
    latest: async () => (await json('/')).history_latest_ledger,
    newest: async () => (await json('/ledgers?order=desc&limit=1'))._embedded.records[0],
    async friendbot(keypair = Keypair.random()) {
      const res = await fetch(sim.url + '/friendbot?addr=' + keypair.publicKey());
      assert.equal(res.status, 200);
      return { keypair, record: await res.json() };
    },
    /** A signed payment; without maxTime it never expires, so the test's clock may run far ahead. */
    async payment(from, to, amount, maxTime = 0) {
      const account = await new Horizon.Server(sim.url, { allowHttp: true }).loadAccount(from.publicKey());
      const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime } })
        .addOperation(Operation.payment({ destination: to.publicKey(), asset: Asset.native(), amount }))
        .build();
      tx.sign(from);
      return tx;
    },
    submit: (tx) => fetch(sim.url + '/transactions', { method: 'POST', body: new URLSearchParams({ tx: tx.toXDR() }) }),
  };
}

test('imported as a library, the simulator never closes a ledger on its own', async () => {
  const interval = handInterval();
  const sim = await startSimHorizon({ stateFile: join(dir, 'library.json'), schedule: interval.schedule });
  try {
    assert.deepEqual(interval.timers, [], 'no interval is even asked for');
    assert.equal((await (await fetch(sim.url + '/health')).json()).idleCloseMs, 0);
    assert.equal((await (await fetch(sim.url + '/')).json()).history_latest_ledger, 1);
  } finally {
    await sim.close();
  }
});

test('running as a server, an empty ledger closes at every interval of 5 seconds', async () => {
  const rig = await server('interval');
  try {
    assert.deepEqual(rig.interval.timers.map((t) => t.ms), [5000], 'one interval, of 5 seconds');
    assert.equal((await rig.json('/health')).idleCloseMs, 5000);
    assert.equal(await rig.latest(), 1);
    for (const expected of [2, 3, 4]) {
      rig.pass();
      assert.equal(await rig.latest(), expected);
    }
    // The newest ledger, as the server asks for it: its number and when it closed.
    const newest = await rig.newest();
    assert.deepEqual(
      [newest.sequence, newest.closed_at, newest.successful_transaction_count, newest.failed_transaction_count, newest.operation_count],
      [4, iso(rig.clock.at), 0, 0, 0],
    );
    // Every other answer that names the newest ledger agrees.
    const root = await rig.json('/');
    assert.deepEqual([root.history_latest_ledger, root.core_latest_ledger, root.ingest_latest_ledger, root.history_latest_ledger_closed_at], [4, 4, 4, newest.closed_at]);
    const unknown = await fetch(rig.sim.url + '/accounts/' + Keypair.random().publicKey());
    assert.equal(unknown.headers.get('latest-ledger'), '4');
    assert.equal((await rig.json('/fee_stats')).last_ledger, '4');
    // An empty ledger is a ledger: it answers by its number. One that has not closed yet does not.
    const third = await fetch(rig.sim.url + '/ledgers/3');
    assert.equal(third.status, 200);
    const empty = await third.json();
    assert.deepEqual([empty.sequence, empty.operation_count], [3, 0]);
    assert.ok(seconds(empty.closed_at) <= seconds(newest.closed_at));
    assert.equal((await fetch(rig.sim.url + '/ledgers/5')).status, 404);
    // Stopped, it closes nothing more.
    await rig.sim.close();
    assert.deepEqual(rig.interval.timers.map((t) => t.stopped), [true]);
  } finally {
    await rig.sim.close();
  }
});

test('idle closes pause while the hold fault holds a transaction, and go on once it is in a ledger', async () => {
  const rig = await server('hold');
  try {
    const alice = (await rig.friendbot()).keypair;
    const bob = (await rig.friendbot()).keypair;
    rig.pass();
    assert.equal(await rig.latest(), 4);
    assert.equal((await fetch(rig.sim.url + '/__sim/faults', { method: 'POST', body: JSON.stringify({ fault: 'hold' }) })).status, 200);
    const heldTx = await rig.payment(alice, bob, '1');
    assert.equal((await rig.submit(heldTx)).status, 504);
    rig.pass(3);
    assert.equal(await rig.latest(), 4, 'no ledger closes while the transaction is held');
    const hash = heldTx.hash().toString('hex');
    assert.equal((await fetch(rig.sim.url + '/transactions/' + hash)).status, 404);
    // The next ledger closes with the next submission; the held transaction goes in first.
    const next = await rig.submit(await rig.payment(bob, alice, '1'));
    assert.equal(next.status, 200);
    assert.equal((await rig.json('/transactions/' + hash)).ledger, 5);
    assert.equal((await next.json()).ledger, 6);
    rig.pass();
    assert.equal(await rig.latest(), 7, 'idle closes go on');
  } finally {
    await rig.sim.close();
  }
});

test('close times never go backwards when the machine clock steps back', async () => {
  const rig = await server('clock-back');
  try {
    const alice = (await rig.friendbot()).keypair;
    rig.pass(2);
    const before = await rig.newest();
    assert.equal(before.closed_at, iso(rig.clock.at));

    rig.clock.at -= 3_600_000; // the clock steps back an hour
    rig.pass();
    const after = await rig.newest();
    assert.equal(after.sequence, before.sequence + 1, 'the ledger still closes');
    assert.equal(after.closed_at, before.closed_at, 'at the later of the clock and the previous close time');

    // A transaction closes its ledger no earlier either.
    const bob = await rig.friendbot();
    assert.equal(bob.record.created_at, before.closed_at);
    assert.equal(bob.record.ledger, after.sequence + 1);
    // A time limit that the clock has not reached, but a closed ledger has passed, is over: the ledger
    // the transaction would enter closes after it. This is what makes "a ledger closed after the limit" a proof.
    const limit = seconds(before.closed_at) - 60;
    assert.ok(limit > rig.clock.at / 1000);
    const late = await rig.submit(await rig.payment(alice, bob.keypair, '1', limit));
    assert.equal(late.status, 400);
    assert.equal((await late.json()).extras.result_codes.transaction, 'tx_too_late');

    // Once the clock has passed the last close again, close times follow the clock.
    rig.clock.at = Date.parse(before.closed_at) + 60_000 - IDLE_CLOSE_MS;
    rig.pass();
    assert.equal((await rig.newest()).closed_at, iso(Date.parse(before.closed_at) + 60_000));
    const all = (await rig.json('/ledgers?order=asc&limit=200'))._embedded.records;
    assert.equal(all.length, (await rig.latest()));
    assert.deepEqual(all.map((l) => l.sequence), all.map((_, i) => i + 1));
    for (let i = 1; i < all.length; i += 1) assert.ok(seconds(all[i].closed_at) >= seconds(all[i - 1].closed_at), 'ledger ' + all[i].sequence);
  } finally {
    await rig.sim.close();
  }
});

test('a transaction is judged against the close time of the ledger it enters: one reading of the clock for both', async () => {
  // A clock that has moved on a second each time it is read, as a real one has when two readings straddle a second.
  const clock = { at: Math.floor(Date.now() / 1000) * 1000, stepMs: 0 };
  const sim = await startSimHorizon({
    stateFile: join(dir, 'one-reading', 'ledger.json'),
    now: () => {
      const at = clock.at;
      clock.at += clock.stepMs;
      return at;
    },
  });
  try {
    const [alice, bob] = [Keypair.random(), Keypair.random()];
    for (const key of [alice, bob]) assert.equal((await fetch(sim.url + '/friendbot?addr=' + key.publicKey())).status, 200);
    const sdk = new Horizon.Server(sim.url, { allowHttp: true });
    const pay = async (maxTime) => {
      const tx = new TransactionBuilder(await sdk.loadAccount(alice.publicKey()), { fee: '100', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime } })
        .addOperation(Operation.payment({ destination: bob.publicKey(), asset: Asset.native(), amount: '1' }))
        .build();
      tx.sign(alice);
      return fetch(sim.url + '/transactions', { method: 'POST', body: new URLSearchParams({ tx: tx.toXDR() }) });
    };

    // The time limit is this very second: the submission arrives within it, and the clock moves on while it is handled.
    const limit = clock.at / 1000;
    const account = await sdk.loadAccount(alice.publicKey());
    const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime: limit } })
      .addOperation(Operation.payment({ destination: bob.publicKey(), asset: Asset.native(), amount: '1' }))
      .build();
    tx.sign(alice);
    clock.stepMs = 1000;
    const sent = await fetch(sim.url + '/transactions', { method: 'POST', body: new URLSearchParams({ tx: tx.toXDR() }) });
    clock.stepMs = 0;
    assert.equal(sent.status, 200, 'it arrived within its limit');
    const record = await sent.json();
    const ledger = await (await fetch(sim.url + '/ledgers/' + record.ledger)).json();
    assert.equal(ledger.closed_at, record.created_at);
    assert.ok(seconds(ledger.closed_at) <= limit, 'its ledger closed at ' + ledger.closed_at + ', after its limit ' + iso(limit * 1000) + ': a ledger closed after a limit must hold no transaction with that limit');
    assert.equal(seconds(ledger.closed_at), limit, 'the ledger closed at the time the transaction was judged by');

    // Once a ledger has closed after the limit, a transaction with that limit is refused.
    clock.at = (limit + 1) * 1000;
    const late = await pay(limit);
    assert.equal(late.status, 400);
    assert.equal((await late.json()).extras.result_codes.transaction, 'tx_too_late');
  } finally {
    await sim.close();
  }
});

test('a thousand idle closes leave the ledger file and the in-memory ledger list the same size', async () => {
  const rig = await server('thousand');
  try {
    await rig.friendbot(); // ledger 2: the file holds a transaction
    rig.pass(); // ledger 3: the first empty close
    const folder = join(dir, 'thousand');
    const before = {
      file: readFileSync(rig.stateFile),
      written: statSync(rig.stateFile).mtimeMs,
      list: rig.sim.ledger.state.ledgers.length,
      transactions: Object.keys(rig.sim.ledger.state.transactions).length,
      files: readdirSync(folder).sort(),
    };
    assert.equal(before.list, 2, 'ledger 1 and the one transaction: the empty ledger is in no list');

    rig.pass(1000);

    assert.equal(await rig.latest(), 1003);
    assert.ok(readFileSync(rig.stateFile).equals(before.file), 'not one byte of the ledger file changed');
    assert.equal(statSync(rig.stateFile).mtimeMs, before.written, 'the ledger file was not rewritten');
    assert.equal(rig.sim.ledger.state.ledgers.length, before.list);
    assert.equal(Object.keys(rig.sim.ledger.state.transactions).length, before.transactions);
    assert.deepEqual(readdirSync(folder).sort(), before.files, 'no file was added');
    assert.deepEqual(before.files, ['ledger.idle.json', 'ledger.json']);
    assert.ok(statSync(join(folder, 'ledger.idle.json')).size < 200, 'the idle file is a counter and a close time');
    assert.equal(statSync(join(folder, 'ledger.idle.json')).mode & 0o777, 0o600);

    // Every empty ledger still answers, with close times that never decrease as the number grows.
    const newest = await rig.newest();
    assert.deepEqual([newest.sequence, newest.closed_at, newest.operation_count], [1003, iso(rig.clock.at), 0]);
    assert.equal((await fetch(rig.sim.url + '/accounts/' + Keypair.random().publicKey())).headers.get('latest-ledger'), '1003');
    const sample = [];
    for (const sequence of [2, 3, 4, 250, 500, 501, 750, 1002, 1003]) {
      const res = await fetch(rig.sim.url + '/ledgers/' + sequence);
      assert.equal(res.status, 200, 'ledger ' + sequence);
      sample.push(await res.json());
    }
    assert.deepEqual(sample.map((l) => l.sequence), [2, 3, 4, 250, 500, 501, 750, 1002, 1003]);
    assert.deepEqual(sample.map((l) => l.operation_count), [1, 0, 0, 0, 0, 0, 0, 0, 0]);
    for (let i = 1; i < sample.length; i += 1) assert.ok(seconds(sample[i].closed_at) >= seconds(sample[i - 1].closed_at), 'ledger ' + sample[i].sequence);
    assert.equal(sample.at(-1).closed_at, newest.closed_at);
    assert.equal((await fetch(rig.sim.url + '/ledgers/1004')).status, 404);
    const page = (await rig.json('/ledgers?order=desc&limit=200'))._embedded.records;
    assert.deepEqual(page.map((l) => l.sequence), Array.from({ length: 200 }, (_, i) => 1003 - i));
    for (let i = 1; i < page.length; i += 1) assert.ok(seconds(page[i].closed_at) <= seconds(page[i - 1].closed_at));
  } finally {
    await rig.sim.close();
  }
});

test('a submitted transaction still closes its own ledger at once', async () => {
  const rig = await server('at-once');
  try {
    // No interval passes until the test says so: only the submission itself can close these ledgers.
    const alice = await rig.friendbot();
    assert.equal(alice.record.ledger, 2);
    assert.equal(await rig.latest(), 2);
    const bob = await rig.friendbot();
    assert.equal(bob.record.ledger, 3);
    const paid = await rig.submit(await rig.payment(alice.keypair, bob.keypair, '2'));
    assert.equal(paid.status, 200);
    const record = await paid.json();
    assert.equal(record.ledger, 4, 'in the very next ledger');
    assert.equal(await rig.latest(), 4, 'which is closed when the answer arrives');
    assert.equal((await fetch(rig.sim.url + '/transactions/' + record.hash)).status, 200);
    assert.equal((await rig.json('/ledgers/4')).operation_count, 1);

    // After empty ledgers too: the next number, at once.
    rig.pass(3);
    assert.equal(await rig.latest(), 7);
    const again = await (await rig.submit(await rig.payment(bob.keypair, alice.keypair, '1'))).json();
    assert.equal(again.ledger, 8);
    assert.equal(await rig.latest(), 8);
    assert.equal(again.created_at, iso(rig.clock.at));
    // The account created in a ledger after empty ones starts its sequence numbers there, as on the network.
    rig.pass();
    const carol = await rig.friendbot();
    assert.equal(carol.record.ledger, 10);
    assert.equal((await rig.json('/accounts/' + carol.keypair.publicKey())).sequence, (10n << 32n).toString());

    // /health keeps "ledger" for the newest ledger that holds a transaction: it moves with money, not with time.
    rig.pass(2);
    const health = await rig.json('/health');
    assert.deepEqual([health.ledger, health.latestLedger, health.transactions], [10, 12, 5]);
    assert.equal(health.lastTickAt, new Date(rig.clock.at).toISOString());
  } finally {
    await rig.sim.close();
  }
});

test('the newest empty ledger survives a restart: the ledger number never goes back', async () => {
  const first = await server('restart');
  await first.friendbot();
  first.pass(4);
  const newest = await first.newest();
  assert.equal(newest.sequence, 6);
  await first.sim.close();

  // Restarted without idle closes of its own: the count and the close time are still there.
  let again = await startSimHorizon({ stateFile: first.stateFile });
  try {
    const read = async (path) => (await fetch(again.url + path)).json();
    const restored = (await read('/ledgers?order=desc&limit=1'))._embedded.records[0];
    assert.deepEqual([restored.sequence, restored.closed_at], [newest.sequence, newest.closed_at]);
    assert.equal((await fetch(again.url + '/ledgers/4')).status, 200);
    const funded = await (await fetch(again.url + '/friendbot?addr=' + Keypair.random().publicKey())).json();
    assert.equal(funded.ledger, 7);
    await again.close();
    // The idle file now lies behind the ledger file; it is not taken for news.
    again = await startSimHorizon({ stateFile: first.stateFile });
    assert.equal((await read('/')).history_latest_ledger, 7);
    assert.equal((await fetch(again.url + '/ledgers/6')).status, 200);
  } finally {
    await again.close();
  }
});

test('losing the idle file never moves the ledger number back: a position stored before it still finds a later payment', async () => {
  const first = await server('idle-file-lost');
  const alice = (await first.friendbot()).keypair; // ledger 2
  const bob = (await first.friendbot()).keypair; // ledger 3: the last ledger the ledger file records
  first.pass(5);
  const before = await first.newest();
  assert.equal(before.sequence, 8);
  // A reader that found nothing new remembers the newest ledger as its position, as the server's reconciliation does.
  const position = (BigInt(before.sequence) << 32n).toString();
  await first.sim.close();
  rmSync(join(dir, 'idle-file-lost', 'ledger.idle.json')); // the small file is lost; the ledger file is kept

  const again = await server('idle-file-lost', {}, first.clock);
  try {
    const newest = await again.newest();
    assert.ok(newest.sequence >= before.sequence, 'the newest ledger fell back from ' + before.sequence + ' to ' + newest.sequence);
    assert.ok(seconds(newest.closed_at) >= seconds(before.closed_at), 'and its close time did not go back');
    for (const sequence of [4, 8, newest.sequence]) assert.equal((await fetch(again.sim.url + '/ledgers/' + sequence)).status, 200, 'ledger ' + sequence);
    const sent = await again.submit(await again.payment(alice, bob, '1'));
    assert.equal(sent.status, 200);
    const paid = await sent.json();
    assert.equal(paid.ledger, newest.sequence + 1);
    const later = await again.json('/accounts/' + alice.publicKey() + '/transactions?order=asc&limit=200&cursor=' + position);
    assert.deepEqual(later._embedded.records.map((r) => r.hash), [paid.hash], 'the payment lies after the stored position');
    // From here on the count is exact again: the idle file is back, and a restart with it changes nothing.
    again.pass(2);
    const counted = (await again.newest()).sequence;
    assert.equal(counted, paid.ledger + 2);
    await again.sim.close();
    const third = await server('idle-file-lost', {}, first.clock);
    try {
      assert.equal((await third.newest()).sequence, counted);
    } finally {
      await third.sim.close();
    }
  } finally {
    await again.sim.close();
  }
});

test('a restart right after a transaction, before any empty ledger closed, continues at that very ledger', async () => {
  const first = await server('quick-restart');
  await first.friendbot();
  assert.equal(await first.latest(), 2);
  await first.sim.close();
  const again = await server('quick-restart');
  try {
    assert.equal(await again.latest(), 2, 'nothing was skipped: the idle file was there and says no empty ledger closed');
    again.pass();
    assert.equal(await again.latest(), 3);
  } finally {
    await again.sim.close();
  }
});

test('an idle file left beside another ledger is ignored', async () => {
  const first = await server('orphan');
  first.pass(5);
  assert.equal(await first.latest(), 6);
  await first.sim.close();
  rmSync(first.stateFile); // the ledger is gone; its idle file is not
  const fresh = await startSimHorizon({ stateFile: first.stateFile });
  try {
    assert.equal((await (await fetch(fresh.url + '/')).json()).history_latest_ledger, 1, 'a new ledger starts at 1');
  } finally {
    await fresh.close();
  }
});

test('with the real timer, empty ledgers close on their own until the simulator stops', async () => {
  const sim = await startSimHorizon({ stateFile: join(dir, 'real-timer.json'), idleCloseMs: 20 });
  try {
    const deadline = Date.now() + 5_000;
    while (sim.ledger.latest.sequence < 4 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 10));
    assert.ok(sim.ledger.latest.sequence >= 4, 'three empty ledgers closed');
    assert.equal(sim.ledger.state.ledgers.length, 1);
  } finally {
    await sim.close();
  }
  const stoppedAt = sim.ledger.latest.sequence;
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(sim.ledger.latest.sequence, stoppedAt, 'nothing closes after the stop');
});

test('an idle interval that is not a whole number of milliseconds from 0 to 10 minutes is refused before startup', async () => {
  for (const idleCloseMs of [-1, 2.5, 600_001, '5000']) {
    await assert.rejects(() => startSimHorizon({ stateFile: join(dir, 'refused.json'), idleCloseMs }), /idle/i);
  }
});

test('RIG_SIM_IDLE_CLOSES: idle closes are on unless it is 0', () => {
  assert.equal(IDLE_CLOSE_MS, 5000);
  assert.equal(idleCloseMsFromEnv({}), 5000);
  assert.equal(idleCloseMsFromEnv({ RIG_SIM_IDLE_CLOSES: '' }), 5000);
  assert.equal(idleCloseMsFromEnv({ RIG_SIM_IDLE_CLOSES: '1' }), 5000);
  assert.equal(idleCloseMsFromEnv({ RIG_SIM_IDLE_CLOSES: '0' }), 0);
  for (const bad of ['false', 'off', '2', '5000']) assert.throws(() => idleCloseMsFromEnv({ RIG_SIM_IDLE_CLOSES: bad }), /RIG_SIM_IDLE_CLOSES/, bad);
});

/** The simulator started from its command line, as the rig starts it; resolves its /health answer, then stops it. */
async function healthOfCommandLine(name, idleSetting) {
  const { RIG_SIM_IDLE_CLOSES: _inherited, NODE_TEST_CONTEXT: _nested, ...env } = process.env;
  // Port 0: the simulator takes a free port itself and says which in its "listening on" line, so no other
  // process on a busy machine can take the port between a probe and the start.
  const child = spawn(process.execPath, [fileURLToPath(new URL('./sim-horizon.mjs', import.meta.url))], {
    env: { ...env, SIM_HORIZON_PORT: '0', SIM_LEDGER_FILE: join(dir, name, 'ledger.json'), ...(idleSetting === undefined ? {} : { RIG_SIM_IDLE_CLOSES: idleSetting }) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  let output = '';
  try {
    await new Promise((resolve, reject) => {
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => {
        output += chunk;
        if (/listening on http:\/\/127\.0\.0\.1:\d+ /.test(output)) resolve();
      });
      child.once('exit', (code) => reject(new Error('the simulator exited (' + code + '): ' + output)));
    });
    const url = output.match(/listening on (http:\/\/127\.0\.0\.1:\d+) /)[1];
    return { health: await (await fetch(url + '/health')).json(), output };
  } finally {
    child.kill('SIGTERM');
    await exited;
  }
}

test('started from the command line, idle closes are on; RIG_SIM_IDLE_CLOSES=0 turns them off', async () => {
  const on = await healthOfCommandLine('cli-on');
  assert.equal(on.health.idleCloseMs, 5000);
  const off = await healthOfCommandLine('cli-off', '0');
  assert.equal(off.health.idleCloseMs, 0);
  const explicit = await healthOfCommandLine('cli-one', '1');
  assert.equal(explicit.health.idleCloseMs, 5000);
  await assert.rejects(healthOfCommandLine('cli-bad', 'sometimes'), /RIG_SIM_IDLE_CLOSES/);
});
