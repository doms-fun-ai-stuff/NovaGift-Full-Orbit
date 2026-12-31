// Funds safety after a crash, against the real rig processes on a shifted copy.
// RIG_PORT_OFFSET=4000 node --test --test-concurrency=1 tests/reliability/crash-recovery.test.mjs
//
// Scenario (owner's highest-priority funds check): the ledger applies a payout,
// but NovaGift is killed (SIGKILL) before it records the success. After a real
// restart it must find the ORIGINAL transaction, record it with that hash,
// show the guest a paid receipt with that hash, and never pay a second time.
//
// How the window is made, with no change to product code or the simulator:
// - The payout worker under test is started by this file (the rig's own worker
//   is stopped first and restarted in its tmux window at the end, so there is
//   only ever one worker). Its HORIZON_URL points at a small pass-through proxy
//   to the simulated Horizon. For a stalled submit the proxy lets the simulator
//   apply the transaction, then withholds the answer: the worker is killed
//   while it waits ("before the submit response").
// - "After the response, before the database write": this file holds a row lock
//   on the payout's outbox row, then hands the worker its answer; the worker's
//   success write blocks on the lock (seen in pg_stat_activity), and the worker
//   is killed there. The lock is then released without any change.
// - The rig's API is killed and restarted through its tmux window.
// The test never calls a job or reconcile function: recovery is the restarted
// worker's own doing. A killed worker's job lock is released by the next worker
// after LOCK_TIMEOUT_MS (60 s), so each recovery takes about a minute.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { ROOT, rigNames } from '../../scripts/rig/lib/config.mjs';
import { API, HORIZON, OFFSET, ports, settings, addr, newHost, signIn, makeEvent, call, pay, postDeposit, fundingOf, identityHolds, balance, db, closeDb, payoutsOf, waitForPayouts, waitForMessages, passTokenOf, freePort, sleep } from './lib.mjs';

const CYCLES = Math.max(10, Number(process.env.RELIABILITY_CRASH_CYCLES ?? 10));
const XLM3 = 30_000_000n;
const SESSION = rigNames('sim', OFFSET).tmuxSession;
const results = [];
let host, proxy, worker;

// ---------------------------------------------------------------- processes

function pidOnPort(port) {
  const out = spawnSync('ss', ['-ltnpH', 'sport', '=', ':' + port], { encoding: 'utf8' }).stdout ?? '';
  const m = out.match(/pid=(\d+)/);
  return m ? Number(m[1]) : null;
}

async function until(what, check, timeoutMs = 60_000, everyMs = 200) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + what);
    await sleep(everyMs);
  }
}

const healthy = (url) => fetch(url).then((r) => r.status === 200, () => false);
const portFree = (port) => () => pidOnPort(port) === null;

/** SIGKILLs the rig process listening on port (its tmux window then shows it dead). */
async function killRigProcess(port, signal = 'SIGKILL') {
  const pid = pidOnPort(port);
  assert.ok(pid, 'a process listens on ' + port);
  process.kill(pid, signal);
  await until('port ' + port + ' to close', portFree(port), 15_000);
}

/** Restarts a rig process in its own tmux window, with the rig's own command and settings. */
async function respawnRigProcess(name, healthUrl) {
  const r = spawnSync('tmux', ['respawn-pane', '-k', '-t', '=' + SESSION + ':' + name], { encoding: 'utf8' });
  assert.equal(r.status, 0, 'tmux respawn-pane ' + name + ': ' + (r.stderr ?? '').trim());
  await until(name + ' health', () => healthy(healthUrl), 90_000, 300);
}

/** The worker under test: the rig's worker command and settings, with HORIZON_URL through the proxy. */
async function startWorker() {
  const logDir = join(ROOT, 'test-results', 'reliability');
  mkdirSync(logDir, { recursive: true });
  const log = createWriteStream(join(logDir, 'crash-worker.log'), { flags: 'a', mode: 0o600 });
  const child = spawn(process.execPath, ['scripts/rig/with-sim-usdc.mjs', process.execPath, '--import', 'tsx', 'server/src/jobs/outbox.ts'], {
    cwd: ROOT,
    env: { ...process.env, ...settings, HORIZON_URL: proxy.url },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  await until('worker health', async () => {
    if (child.exitCode !== null) throw new Error('worker exited with ' + child.exitCode + ' (test-results/reliability/crash-worker.log)');
    return healthy('http://127.0.0.1:' + ports.worker + '/health');
  }, 90_000, 300);
  return {
    async kill() {
      if (child.exitCode !== null || child.signalCode !== null) return; // already gone (a kill leaves only signalCode set)
      const exited = new Promise((resolve) => child.once('exit', resolve));
      process.kill(-child.pid, 'SIGKILL'); // the whole group: wrapper and worker, no chance to clean up
      await exited;
      await until('worker port to close', portFree(ports.worker), 15_000);
    },
  };
}

// ---------------------------------------------------------------- the proxy

function horizonProxy() {
  let stallNext = false;
  let swallowNext = false;
  let notify = null;
  let notifySwallowed = null;
  let held = null;
  const state = { submits: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const submit = req.method === 'POST' && req.url.startsWith('/transactions');
      if (submit) state.submits++;
      if (submit && swallowNext) {
        // Never forwarded: the simulator does not see this submission at all.
        swallowNext = false;
        held = { res };
        notifySwallowed?.(true);
        return;
      }
      const up = http.request(
        { host: '127.0.0.1', port: ports.sim, path: req.url, method: req.method, headers: { ...req.headers, host: '127.0.0.1:' + ports.sim } },
        (upRes) => {
          const out = [];
          upRes.on('data', (c) => out.push(c));
          upRes.on('end', () => {
            const payload = Buffer.concat(out);
            if (submit && stallNext) {
              stallNext = false;
              held = { res, status: upRes.statusCode, headers: upRes.headers, payload };
              let hash = null;
              try {
                hash = JSON.parse(payload.toString()).hash ?? null;
              } catch {
                /* not JSON */
              }
              notify?.({ status: upRes.statusCode, hash });
              return; // applied on the ledger; the answer is withheld
            }
            res.writeHead(upRes.statusCode, upRes.headers);
            res.end(payload);
          });
        },
      );
      up.on('error', () => res.destroy());
      up.end(Buffer.concat(chunks));
    });
  });
  return {
    state,
    url: null,
    async listen() {
      const port = await freePort(28600);
      await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
      this.url = 'http://127.0.0.1:' + port;
    },
    /** Resolves with the applied submission's status and hash once the simulator has answered it. */
    stall() {
      stallNext = true;
      return new Promise((resolve) => (notify = resolve));
    },
    /** Resolves once the next submission has arrived and been kept from the simulator. */
    swallow() {
      swallowNext = true;
      return new Promise((resolve) => (notifySwallowed = resolve));
    },
    release() {
      if (held?.payload && !held.res.destroyed) {
        held.res.writeHead(held.status, held.headers);
        held.res.end(held.payload);
      }
      held = null;
    },
    drop() {
      held?.res.destroy();
      held = null;
    },
    /** Forgets any stall or swallow a failed cycle armed but never used, and drops a held answer. */
    reset() {
      stallNext = false;
      swallowNext = false;
      notify = null;
      notifySwallowed = null;
      this.drop();
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// ---------------------------------------------------------------- database locks (the test's own connection)

const LOCKABLE = new Set(['Outbox', 'QrEvent']);
/** Holds FOR UPDATE on one row until release(); changes nothing. */
function holdRow(table, id) {
  assert.ok(LOCKABLE.has(table));
  let release;
  const released = new Promise((resolve) => (release = resolve));
  let ready;
  const isReady = new Promise((resolve) => (ready = resolve));
  const done = db().$transaction(
    async (tx) => {
      await tx.$queryRawUnsafe('SELECT "id" FROM "' + table + '" WHERE "id" = $1 FOR UPDATE', id);
      ready();
      await released;
    },
    { timeout: 180_000, maxWait: 10_000 },
  );
  return { ready: isReady, release: async () => (release(), done) };
}
const lockWaiters = async () => Number((await db().$queryRawUnsafe("SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()"))[0].n);

// ---------------------------------------------------------------- ledger reads

async function ledgerTx(hash) {
  const tx = await (await fetch(HORIZON + '/transactions/' + hash)).json();
  const ops = (await (await fetch(HORIZON + '/transactions/' + hash + '/operations')).json())._embedded.records;
  return { successful: tx.successful, source: tx.source_account, fee: BigInt(tx.fee_charged), ops };
}
async function txsOf(account) {
  const res = await fetch(HORIZON + '/accounts/' + account + '/transactions?limit=200');
  if (res.status === 404) return [];
  return (await res.json())._embedded.records.map((r) => r.hash);
}
const opAmount = (op) => op.amount ?? op.starting_balance;
const stroops = (s) => {
  const [w, f = ''] = String(s).split('.');
  return BigInt(w) * 10_000_000n + BigInt(f.padEnd(7, '0'));
};

// ---------------------------------------------------------------- setup

before(async () => {
  const tmux = spawnSync('tmux', ['has-session', '-t', '=' + SESSION]);
  if (tmux.status !== 0) throw new Error('Start the rig copy with: RIG_PORT_OFFSET=' + OFFSET + ' npm run rig:up -- --tmux (this file restarts its windows)');
  proxy = horizonProxy();
  await proxy.listen();
  await killRigProcess(ports.worker, 'SIGTERM'); // the rig's own worker steps aside: one worker at a time
  worker = await startWorker();
  host = await newHost({ from: addr(17, 0) });
  signedInAt = Date.now();
});

after(async () => {
  await worker?.kill();
  proxy?.drop();
  await proxy?.close();
  if (pidOnPort(ports.api) === null) await respawnRigProcess('api', API + '/api/health');
  await respawnRigProcess('worker', 'http://127.0.0.1:' + ports.worker + '/health');
  console.log('SUMMARY crash table ' + JSON.stringify(results));
  await closeDb();
});

/**
 * Kills at the chosen point while the ledger holds the applied payout and the
 * database does not know it; returns what the in-between state showed.
 */
async function crashAround(stalled, jobId, point) {
  const { status, hash } = await Promise.race([stalled, sleep(30_000).then(() => ({ status: 'never' }))]);
  assert.equal(status, 200, 'the simulator applied the payout (answer withheld)');
  let lock = null;
  try {
    if (point === 'after-response') {
      lock = holdRow('Outbox', jobId);
      await lock.ready;
      proxy.release(); // the worker now has its success answer...
      await until('the worker to block on its success write', async () => (await lockWaiters()) > 0, 15_000); // ...and cannot record it
    }
    if (point === 'api-and-worker') await killRigProcess(ports.api);
    await worker.kill();
    proxy.drop();
  } finally {
    await lock?.release(); // also when a step above failed, so the next test does not wait on this row
  }
  return hash;
}

/**
 * Sessions expire (JWT_EXPIRES_IN) and this file runs for over 15 minutes: the
 * host signs in again, the way the web app does, before any session expires.
 */
let signedInAt = 0;
async function freshSession() {
  if (Date.now() - signedInAt < 5 * 60_000) return;
  host.token = await signIn(host.keypair, { from: addr(17, 200 + (Math.floor(Date.now() / 60_000) % 50)) });
  signedInAt = Date.now();
}

/** One full payout cycle for a QR ticket. */
async function ticketCycle(n, point) {
  await freshSession();
  const h = { ...host, from: addr(17, n) };
  const ev = await makeEvent(h, { pool: 1 });
  const guest = Keypair.random().publicKey();
  const distBefore = await balance(ev.destination);
  const stalled = proxy.stall();
  const claimed = await call('POST', API + '/api/qr/claim', { body: { code: ev.codes[0], wallet: guest }, from: addr(27, n, 1) });
  assert.equal(claimed.status, 200);
  const [job] = await payoutsOf(ev.projectId);
  const H = await crashAround(stalled, job.id, point);

  // In between: the ledger has H; the database has H stored but unconfirmed; nothing says failed or available.
  const onLedger = await ledgerTx(H);
  assert.equal(onLedger.successful, true);
  assert.deepEqual(onLedger.ops.map((o) => [o.type, o.account ?? o.to, stroops(opAmount(o))]), [['create_account', guest, XLM3]]);
  const mid = await db().outbox.findUniqueOrThrow({ where: { id: job.id } });
  assert.deepEqual([mid.txHash, mid.confirmedAt, mid.failedAt], [H, null, null], 'stored hash, not confirmed, not failed');
  if (point === 'api-and-worker') {
    assert.equal(await healthy(API + '/api/health'), false, 'the API is down');
    await respawnRigProcess('api', API + '/api/health');
  }
  const midTicket = (await call('GET', API + '/api/qr/' + ev.codes[0])).body;
  const midFunding = await fundingOf(h, ev.projectId);
  assert.equal(midTicket.status, 'USED', 'the ticket is not offered again');
  assert.ok(midTicket.payout && midTicket.payout.status !== 'failed' && midTicket.payout.status !== 'confirmed', 'the receipt says pending, not failed or paid: ' + midTicket.payout?.status);
  assert.deepEqual([midFunding.paidAtomic, midFunding.reservedAtomic, midFunding.availableAtomic], ['0', '30000000', '0']);
  assert.ok(identityHolds(midFunding));

  // Restart: the new worker finds the original transaction by itself.
  const restartedAt = Date.now();
  worker = await startWorker();
  const [done] = await waitForPayouts([ev.projectId], { timeoutMs: 150_000 });
  const recoverSeconds = Math.round((Date.now() - restartedAt) / 1000);
  const receipt = (await call('GET', API + '/api/qr/' + ev.codes[0])).body.payout;
  const funding = await fundingOf(h, ev.projectId);
  const guestTxs = await txsOf(guest);
  const distAfter = await balance(ev.destination);
  assert.equal(done.txHash, H, 'the database records the original hash');
  assert.deepEqual([receipt.status, receipt.txHash], ['confirmed', H], 'the receipt shows paid with the original hash');
  assert.deepEqual(guestTxs, [H], 'exactly one transaction ever reached the guest');
  assert.equal(await balance(guest), XLM3);
  assert.deepEqual([funding.paidAtomic, funding.reservedAtomic, funding.availableAtomic], ['30000000', '0', '0']);
  assert.ok(identityHolds(funding));
  assert.equal(distBefore - distAfter, XLM3 + onLedger.fee, 'the distribution account paid 3 XLM and one fee, once');

  // Retries change nothing: the same ticket again, and another hard restart.
  const again = await call('POST', API + '/api/qr/claim', { body: { code: ev.codes[0], wallet: Keypair.random().publicKey() }, from: addr(27, n, 2) });
  assert.deepEqual([again.status, again.body.error], [400, 'code_already_used']);
  const submits = proxy.state.submits;
  await worker.kill();
  worker = await startWorker();
  await sleep(6_000); // three worker ticks
  assert.equal(proxy.state.submits, submits, 'no submission after the repeated restart');
  assert.deepEqual([await txsOf(guest), await balance(guest), await balance(ev.destination), (await payoutsOf(ev.projectId)).length], [[H], XLM3, distAfter, 1]);
  results.push({ cycle: n, kind: 'ticket', point, ledgerHash: H.slice(0, 12), dbHash: done.txHash.slice(0, 12), receiptHash: receipt.txHash.slice(0, 12), guestTxs: guestTxs.length, midReceipt: midTicket.payout.status, recoverSeconds });
}

test('A. a QR payout applied on the ledger but not recorded before a SIGKILL is recovered with its original hash and paid once, ' + CYCLES + ' cycles', async () => {
  const points = ['before-response', 'after-response', 'api-and-worker'];
  for (let n = 1; n <= CYCLES; n++) await ticketCycle(n, points[(n - 1) % points.length]);
  const mine = results.filter((r) => r.kind === 'ticket');
  console.log('SUMMARY crash-A cycles=' + mine.length + ' points=' + JSON.stringify(Object.fromEntries(points.map((p) => [p, mine.filter((r) => r.point === p).length]))) +
    ' sameHashLedgerDbReceipt=' + mine.filter((r) => r.ledgerHash === r.dbHash && r.dbHash === r.receiptHash).length + ' oneTxPerGuest=' + mine.filter((r) => r.guestTxs === 1).length +
    ' recoverSeconds=' + JSON.stringify(mine.map((r) => r.recoverSeconds)));
  assert.equal(mine.length, CYCLES);
});

const POINTS = ['before-response', 'after-response', 'api-and-worker'];

/** With the API killed too: prove it is down, then restart it before anything reads through it. */
async function apiBackIfKilled(point) {
  if (point !== 'api-and-worker') return;
  assert.equal(await healthy(API + '/api/health'), false, 'the API is down');
  await respawnRigProcess('api', API + '/api/health');
}

/**
 * Each kill point is its own test, so one point's failure cannot hide the others. A failed point may leave a held
 * answer, a stopped API or no worker behind: this puts them back first (it changes nothing when all is well).
 */
async function restoreBaseline() {
  proxy.reset();
  if (!(await healthy(API + '/api/health'))) await respawnRigProcess('api', API + '/api/health');
  if (!(await healthy('http://127.0.0.1:' + ports.worker + '/health'))) worker = await startWorker();
  // Payouts run one at a time: a payout a failed point left unrecorded is recovered by the worker's own doing (after
  // LOCK_TIMEOUT_MS) before anything else is sent. Wait for it, so this point's stalled submission is its own.
  await until('payouts left by an earlier point to settle', async () => (await db().outbox.count({ where: { type: 'QR_PAYOUT', confirmedAt: null, failedAt: null } })) === 0, 180_000, 1000);
}

/** A second hard restart of the worker sends nothing. */
async function restartSendsNothing() {
  const submits = proxy.state.submits;
  await worker.kill();
  worker = await startWorker();
  await sleep(6_000); // three worker ticks
  assert.equal(proxy.state.submits, submits, 'no submission after the repeated restart');
}

/** One Save My Spot redemption cycle: the pass payout is applied on the ledger, then the kill. */
async function passCycle(n, point) {
  await freshSession();
  const h = { ...host, from: addr(17, 120 + n) };
  const ev = await makeEvent(h, { pool: 1, redemptionMode: 'DURING_EVENT_AND_AFTER' });
  const email = 'crash-pass-' + n + '-' + Date.now().toString(36) + '@reliability.test';
  assert.equal((await call('POST', API + '/api/qr/passes/issue', { body: { projectId: ev.projectId, email, code: ev.codes[0] }, from: addr(27, 120 + n, 1) })).status, 200);
  const token = passTokenOf((await waitForMessages(email, 1))[0]);
  const guest = Keypair.random().publicKey();
  const distBefore = await balance(ev.destination);
  const stalled = proxy.stall();
  assert.equal((await call('POST', API + '/api/qr/passes/' + token + '/redeem', { body: { wallet: guest }, from: addr(27, 120 + n, 2) })).status, 200);
  const [job] = await payoutsOf(ev.projectId);
  assert.equal(job.payload.sponsorType, 'CLAIM_PASS');
  const H = await crashAround(stalled, job.id, point);
  const onLedger = await ledgerTx(H);
  assert.equal(onLedger.successful, true);
  const mid = await db().outbox.findUniqueOrThrow({ where: { id: job.id } });
  assert.deepEqual([mid.txHash, mid.confirmedAt, mid.failedAt], [H, null, null], 'stored hash, not confirmed, not failed');
  await apiBackIfKilled(point);
  const midReceipt = (await call('GET', API + '/api/qr/passes/' + token)).body;
  const midFunding = await fundingOf(h, ev.projectId);
  assert.equal(midReceipt.status, 'REDEEMED');
  assert.ok(midReceipt.payout && !['failed', 'confirmed'].includes(midReceipt.payout.status), 'pending: ' + midReceipt.payout?.status);
  assert.deepEqual([midFunding.paidAtomic, midFunding.reservedAtomic, midFunding.availableAtomic], ['0', '30000000', '0']);
  const restartedAt = Date.now();
  worker = await startWorker();
  const [done] = await waitForPayouts([ev.projectId], { timeoutMs: 150_000 });
  const recoverSeconds = Math.round((Date.now() - restartedAt) / 1000);
  const receipt = (await call('GET', API + '/api/qr/passes/' + token)).body.payout;
  const f = await fundingOf(h, ev.projectId);
  const guestTxs = await txsOf(guest);
  assert.equal(done.txHash, H);
  assert.deepEqual([receipt.status, receipt.txHash], ['confirmed', H]);
  assert.deepEqual(guestTxs, [H]);
  assert.equal(await balance(guest), XLM3);
  assert.equal(distBefore - (await balance(ev.destination)), XLM3 + onLedger.fee, 'the distribution account paid 3 XLM and one fee, once');
  assert.ok(identityHolds(f) && f.paidAtomic === '30000000' && f.reservedAtomic === '0');
  const again = await call('POST', API + '/api/qr/passes/' + token + '/redeem', { body: { wallet: Keypair.random().publicKey() }, from: addr(27, 120 + n, 3) });
  assert.deepEqual([again.status, again.body.error], [400, 'already_redeemed']);
  await restartSendsNothing();
  assert.deepEqual([await txsOf(guest), (await payoutsOf(ev.projectId)).length], [[H], 1]);
  results.push({ cycle: 'B1-' + n, kind: 'pass', point, ledgerHash: H.slice(0, 12), dbHash: done.txHash.slice(0, 12), receiptHash: receipt.txHash.slice(0, 12), guestTxs: guestTxs.length, midReceipt: midReceipt.payout.status, repeatRedeem: again.status + ' ' + again.body.error, recoverSeconds });
}

/** One refund cycle: the host's unspent 6 XLM is applied on the ledger, then the kill. */
async function refundCycle(n, point) {
  await freshSession();
  const h = { ...host, from: addr(17, 130 + n) };
  const ev = await makeEvent(h, { pool: 2 });
  assert.equal((await call('POST', API + '/api/qr/projects/' + ev.projectId + '/end', { token: host.token, from: h.from })).status, 200);
  const hostBefore = await balance(host.keypair.publicKey());
  const stalled = proxy.stall();
  const refund = await call('POST', API + '/api/qr/projects/' + ev.projectId + '/refund', { token: host.token, from: h.from });
  assert.equal(refund.status, 200, 'refund requested: ' + (refund.body.error ?? ''));
  const [job] = await payoutsOf(ev.projectId);
  assert.equal(job.payload.sponsorType, 'REFUND');
  const H = await crashAround(stalled, job.id, point);
  const onLedger = await ledgerTx(H);
  assert.equal(onLedger.successful, true);
  assert.deepEqual(onLedger.ops.map((o) => [o.type, o.to, stroops(o.amount)]), [['payment', host.keypair.publicKey(), 60_000_000n]]);
  const midRow = await db().outbox.findUniqueOrThrow({ where: { id: job.id } });
  assert.deepEqual([midRow.txHash, midRow.confirmedAt, midRow.failedAt], [H, null, null], 'stored hash, not confirmed, not failed');
  await apiBackIfKilled(point);
  const payoutsView = async () => (await call('GET', API + '/api/outbox/projects/' + ev.projectId + '/payouts', { token: host.token, from: h.from })).body.payouts;
  const mid = (await payoutsView())[0];
  const midFunding = await fundingOf(h, ev.projectId);
  assert.ok(!['failed', 'confirmed'].includes(mid.status), 'pending: ' + mid.status);
  assert.deepEqual([midFunding.refundedAtomic, midFunding.availableAtomic], ['60000000', '0'], 'the refunded money is not offered again');
  const restartedAt = Date.now();
  worker = await startWorker();
  const [done] = await waitForPayouts([ev.projectId], { timeoutMs: 150_000 });
  const recoverSeconds = Math.round((Date.now() - restartedAt) / 1000);
  const view = (await payoutsView())[0];
  const again = await call('POST', API + '/api/qr/projects/' + ev.projectId + '/refund', { token: host.token, from: h.from });
  await restartSendsNothing();
  const f = await fundingOf(h, ev.projectId);
  assert.equal(done.txHash, H);
  assert.deepEqual([view.kind, view.status, view.txHash], ['REFUND', 'confirmed', H]);
  assert.equal(await balance(host.keypair.publicKey()) - hostBefore, 60_000_000n, 'the host got 6 XLM back exactly once');
  assert.deepEqual([again.status, again.body.error], [409, 'nothing_to_refund']);
  assert.equal((await payoutsOf(ev.projectId)).length, 1, 'a second refund request queues nothing');
  assert.ok(identityHolds(f) && f.refundedAtomic === '60000000');
  results.push({ cycle: 'B2-' + n, kind: 'refund', point, ledgerHash: H.slice(0, 12), dbHash: done.txHash.slice(0, 12), receiptHash: view.txHash.slice(0, 12), midReceipt: mid.status, repeatRefund: again.status + ' ' + (again.body.error ?? ''), recoverSeconds });
}

const summarize = (kind) => {
  const mine = results.filter((r) => r.kind === kind);
  return 'cycles=' + mine.length + ' points=' + JSON.stringify(mine.map((r) => r.point)) + ' sameHashLedgerDbReceipt=' + mine.filter((r) => r.ledgerHash === r.dbHash && r.dbHash === r.receiptHash).length +
    ' hashes=' + JSON.stringify(mine.map((r) => r.ledgerHash)) + ' recoverSeconds=' + JSON.stringify(mine.map((r) => r.recoverSeconds));
};

for (const [i, point] of POINTS.entries()) {
  test('B1. a Save My Spot redemption payout is recovered once, killed at ' + point + ' (same worker path as tickets)', async () => {
    await restoreBaseline();
    await passCycle(i + 1, point);
  });
}
test('B1. every kill point was recovered', () => {
  console.log('SUMMARY crash-B1 ' + summarize('pass'));
  assert.deepEqual(results.filter((r) => r.kind === 'pass').map((r) => r.point), POINTS, 'one recovered Save My Spot payout per kill point');
});

for (const [i, point] of POINTS.entries()) {
  test('B2. a refund of unspent funds is recovered once, killed at ' + point + ' (same worker path)', async () => {
    await restoreBaseline();
    await refundCycle(i + 1, point);
  });
}
test('B2. every kill point was recovered', () => {
  console.log('SUMMARY crash-B2 ' + summarize('refund'));
  assert.deepEqual(results.filter((r) => r.kind === 'refund').map((r) => r.point), POINTS, 'one recovered refund per kill point');
});

test('C. a deposit applied on the ledger while the API is killed mid-record is recognized once, by the retried record call and by the scan', async () => {
  // C1: the API dies inside the record call (blocked on the event row this file holds).
  await freshSession();
  const h1 = { ...host, from: addr(17, 102) };
  const e1 = await makeEvent(h1, { pool: 2, fundXlm: 0, activate: false });
  const d1 = await pay(host.keypair, e1.destination, 6, e1.memo);
  const lock = holdRow('QrEvent', e1.eventId);
  await lock.ready;
  const inFlight = call('POST', API + '/api/qr/projects/' + e1.projectId + '/deposits', { token: host.token, from: h1.from, body: { txHash: d1 } }).catch((e) => ({ status: 'connection lost: ' + e.code }));
  await until('the record call to block on the event row', async () => (await lockWaiters()) > 0, 15_000);
  await killRigProcess(ports.api);
  await lock.release();
  const lost = await inFlight;
  const midDeposits = await db().eventDeposit.count({ where: { eventId: e1.eventId } });
  await respawnRigProcess('api', API + '/api/health');
  const retry1 = await postDeposit(h1, e1.projectId, d1, null);
  const retry2 = await postDeposit(h1, e1.projectId, d1, null);
  const scan1 = await call('POST', API + '/api/qr/projects/' + e1.projectId + '/deposits/scan', { token: host.token, from: h1.from });
  const f1 = await fundingOf(h1, e1.projectId);
  const act1 = await call('POST', API + '/api/qr/projects/' + e1.projectId + '/activate', { token: host.token, from: h1.from });

  // C2: the API is down when the browser would post the hash; after the restart only the scan finds it.
  await freshSession();
  const h2 = { ...host, from: addr(17, 103) };
  const e2 = await makeEvent(h2, { pool: 2, fundXlm: 0, activate: false });
  await killRigProcess(ports.api);
  const d2 = await pay(host.keypair, e2.destination, 6, e2.memo);
  await respawnRigProcess('api', API + '/api/health');
  const scan2 = await call('POST', API + '/api/qr/projects/' + e2.projectId + '/deposits/scan', { token: host.token, from: h2.from });
  const record2 = await postDeposit(h2, e2.projectId, d2, null);
  const f2 = await fundingOf(h2, e2.projectId);
  const act2 = await call('POST', API + '/api/qr/projects/' + e2.projectId + '/activate', { token: host.token, from: h2.from });
  const rows2 = await db().eventDeposit.count({ where: { eventId: e2.eventId } });

  const summary = {
    C1: { lostCall: lost.status, depositsWhileDown: midDeposits, retry1: retry1.status + ' alreadyRecorded=' + retry1.body.alreadyRecorded, retry2: retry2.status + ' alreadyRecorded=' + retry2.body.alreadyRecorded, scan: scan1.status + ' recorded=' + (scan1.body.recorded?.length ?? scan1.body.recorded), funded: f1.fundedAtomic, due: f1.deposit?.amountDueAtomic, activate: act1.status, rows: await db().eventDeposit.count({ where: { eventId: e1.eventId } }), hash: d1.slice(0, 12) },
    C2: { scan: scan2.status + ' recorded=' + (scan2.body.recorded?.length ?? scan2.body.recorded), record: record2.status + ' alreadyRecorded=' + record2.body.alreadyRecorded, funded: f2.fundedAtomic, due: f2.deposit?.amountDueAtomic, activate: act2.status, rows: rows2, hash: d2.slice(0, 12) },
  };
  console.log('SUMMARY crash-C ' + JSON.stringify(summary));
  assert.equal(midDeposits, 0, 'nothing was recorded by the killed API');
  assert.deepEqual([retry1.status, retry1.body.alreadyRecorded, retry2.status, retry2.body.alreadyRecorded], [200, false, 200, true]);
  assert.equal(scan1.status, 200);
  assert.deepEqual([f1.fundedAtomic, f1.shortfallAtomic, act1.status, summary.C1.rows], ['60000000', '0', 200, 1]);
  assert.equal(scan2.status, 200);
  assert.deepEqual([record2.status, record2.body.alreadyRecorded], [200, true], 'the scan recorded it; the late record call finds it');
  assert.deepEqual([f2.fundedAtomic, f2.shortfallAtomic, act2.status, rows2], ['60000000', '0', 200, 1]);
});

// ---------------------------------------------------------------- D and E

/** D: the worker dies after storing the signed payout but before the simulator receives it. */
async function unsentCycle(n) {
  await freshSession();
  const h = { ...host, from: addr(17, 140 + n) };
  const ev = await makeEvent(h, { pool: 1 });
  const guest = Keypair.random().publicKey();
  const distBefore = await balance(ev.destination);
  const swallowed = proxy.swallow();
  const claimed = await call('POST', API + '/api/qr/claim', { body: { code: ev.codes[0], wallet: guest }, from: addr(27, 140 + n, 1) });
  assert.equal(claimed.status, 200);
  const [job] = await payoutsOf(ev.projectId);
  assert.ok(await Promise.race([swallowed, sleep(30_000).then(() => false)]), 'the worker sent its payout (kept from the simulator)');
  await worker.kill();
  proxy.drop();

  // While it is down: the bytes are stored, the ledger has nothing, nothing says paid or available.
  const mid = await db().outbox.findUniqueOrThrow({ where: { id: job.id } });
  const stored = mid.txHash;
  assert.ok(stored && mid.txXdr && !mid.confirmedAt && !mid.failedAt, 'signed bytes stored, not confirmed, not failed');
  assert.equal((await fetch(HORIZON + '/transactions/' + stored)).status, 404, 'the ledger never saw the payout');
  assert.deepEqual([await txsOf(guest), await balance(guest)], [[], null], 'nothing reached the guest');
  const midTicket = (await call('GET', API + '/api/qr/' + ev.codes[0])).body;
  const midFunding = await fundingOf(h, ev.projectId);
  assert.equal(midTicket.status, 'USED', 'the ticket is not offered again');
  assert.ok(midTicket.payout && !['failed', 'confirmed'].includes(midTicket.payout.status), 'not shown as paid or failed: ' + midTicket.payout?.status);
  assert.deepEqual([midFunding.paidAtomic, midFunding.reservedAtomic, midFunding.availableAtomic], ['0', '30000000', '0']);

  const restartedAt = Date.now();
  worker = await startWorker();
  const [done] = await waitForPayouts([ev.projectId], { timeoutMs: 150_000 });
  const recoverSeconds = Math.round((Date.now() - restartedAt) / 1000);
  const guestTxs = await txsOf(guest);
  const receipt = (await call('GET', API + '/api/qr/' + ev.codes[0])).body.payout;
  const onLedger = await ledgerTx(guestTxs[0]);
  const f = await fundingOf(h, ev.projectId);
  assert.equal(guestTxs.length, 1, 'the guest was paid exactly once');
  assert.deepEqual(onLedger.ops.map((o) => [o.type, o.account ?? o.to, stroops(opAmount(o))]), [['create_account', guest, XLM3]], 'exactly 3 XLM');
  assert.equal(guestTxs[0], stored, 'the stored bytes were sent, not new ones');
  assert.deepEqual([done.txHash, receipt.status, receipt.txHash], [guestTxs[0], 'confirmed', guestTxs[0]], 'database and receipt carry the ledger hash');
  assert.equal(await balance(guest), XLM3);
  assert.deepEqual([f.paidAtomic, f.reservedAtomic, f.availableAtomic], ['30000000', '0', '0']);
  assert.ok(identityHolds(f));
  assert.equal(distBefore - (await balance(ev.destination)), XLM3 + onLedger.fee, 'the distribution account paid 3 XLM and one fee, once');
  await restartSendsNothing();
  assert.deepEqual([await txsOf(guest), (await payoutsOf(ev.projectId)).length], [guestTxs, 1]);
  results.push({ cycle: 'D-' + n, kind: 'unsent', point: 'before-ledger', storedHash: stored.slice(0, 12), ledgerHash: guestTxs[0].slice(0, 12), dbHash: done.txHash.slice(0, 12), receiptHash: receipt.txHash.slice(0, 12), guestTxs: guestTxs.length, midReceipt: midTicket.payout.status, recoverSeconds });
}

/**
 * A pass-through proxy in front of the API for one guest. For a withheld claim it
 * lets the API commit and answer, keeps that answer from the guest, and reports
 * the API's status; the API is then killed and the guest's connection cut.
 */
function apiFront() {
  let withholdNext = false;
  let notify = null;
  let held = null;
  const front = {
    url: null,
    from: undefined,
    server: http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const up = http.request(
          { host: '127.0.0.1', port: ports.api, path: req.url, method: req.method, headers: req.headers, ...(front.from ? { localAddress: front.from } : {}) },
          (upRes) => {
            const out = [];
            upRes.on('data', (c) => out.push(c));
            upRes.on('end', () => {
              if (withholdNext && req.method === 'POST' && req.url === '/api/qr/claim') {
                withholdNext = false;
                held = res;
                notify?.({ status: upRes.statusCode });
                return;
              }
              res.writeHead(upRes.statusCode, upRes.headers);
              res.end(Buffer.concat(out));
            });
          },
        );
        up.on('error', () => res.destroy());
        up.end(Buffer.concat(chunks));
      });
    }),
    async listen() {
      const port = await freePort(28700);
      await new Promise((resolve) => front.server.listen(port, '127.0.0.1', resolve));
      front.url = 'http://127.0.0.1:' + port;
    },
    withhold() {
      withholdNext = true;
      return new Promise((resolve) => (notify = resolve));
    },
    cutGuest() {
      held?.destroy();
      held = null;
    },
    close: () => new Promise((resolve) => front.server.close(resolve)),
  };
  return front;
}

/** E: the API is killed after committing a claim and before the guest gets its answer. */
async function answerLostCycle(n, front) {
  await freshSession();
  const h = { ...host, from: addr(17, 150 + n) };
  const ev = await makeEvent(h, { pool: 1 });
  const guest = Keypair.random().publicKey();
  const distBefore = await balance(ev.destination);
  const stalled = proxy.stall(); // the payout lands but its answer waits, so "processing" can be seen
  front.from = addr(27, 150 + n, 1);
  const withheld = front.withhold();
  const attempt = call('POST', front.url + '/api/qr/claim', { body: { code: ev.codes[0], wallet: guest } }).then(
    (r) => ({ status: r.status }),
    (e) => ({ status: 'network error ' + (e.code ?? e.message) }),
  );
  const answered = await Promise.race([withheld, sleep(30_000).then(() => ({ status: 'never' }))]);
  assert.equal(answered.status, 200, 'the API committed and answered (the answer is withheld from the guest)');
  const committed = [(await db().qrCode.findUniqueOrThrow({ where: { code: ev.codes[0] } })).status, (await payoutsOf(ev.projectId)).length];
  assert.deepEqual(committed, ['USED', 1], 'the claim rows are committed');
  await killRigProcess(ports.api);
  front.cutGuest();
  const guestSaw = await attempt;
  assert.match(String(guestSaw.status), /^network error/, 'the guest sees a network error');
  await respawnRigProcess('api', API + '/api/health');

  // The guest retries the same claim and reloads the ticket.
  const retry = await call('POST', API + '/api/qr/claim', { body: { code: ev.codes[0], wallet: guest }, from: addr(27, 150 + n, 2) });
  assert.deepEqual([retry.status, retry.body.error], [400, 'code_already_used'], 'the retry is not a second claim');
  const { status: applied, hash: H } = await Promise.race([stalled, sleep(30_000).then(() => ({ status: 'never' }))]);
  assert.equal(applied, 200, 'the worker payout was applied by the simulator');
  const processing = (await call('GET', API + '/api/qr/' + ev.codes[0])).body;
  assert.equal(processing.status, 'USED');
  assert.ok(processing.payout && !['failed', 'confirmed'].includes(processing.payout.status), 'processing: ' + processing.payout?.status);
  proxy.release();
  const [done] = await waitForPayouts([ev.projectId], { timeoutMs: 120_000 });
  const paid = (await call('GET', API + '/api/qr/' + ev.codes[0])).body.payout;
  const guestTxs = await txsOf(guest);
  const onLedger = await ledgerTx(H);
  const f = await fundingOf(h, ev.projectId);
  assert.deepEqual(guestTxs, [H], 'exactly one payment reached the guest');
  assert.deepEqual(onLedger.ops.map((o) => [o.type, o.account ?? o.to, stroops(opAmount(o))]), [['create_account', guest, XLM3]]);
  assert.deepEqual([done.txHash, paid.status, paid.txHash], [H, 'confirmed', H], 'the ticket view shows paid with the ledger hash');
  assert.equal(await balance(guest), XLM3);
  assert.equal((await payoutsOf(ev.projectId)).length, 1);
  assert.ok(identityHolds(f) && f.paidAtomic === '30000000' && f.reservedAtomic === '0' && f.availableAtomic === '0');
  assert.equal(distBefore - (await balance(ev.destination)), XLM3 + onLedger.fee);
  results.push({ cycle: 'E-' + n, kind: 'answer-lost', point: 'api-killed-after-commit', guestSaw: guestSaw.status, retry: retry.status + ' ' + retry.body.error, midReceipt: processing.payout.status, ledgerHash: H.slice(0, 12), dbHash: done.txHash.slice(0, 12), receiptHash: paid.txHash.slice(0, 12), guestTxs: guestTxs.length });
}

test('D. a payout signed and stored but killed before the ledger saw it is sent once after restart, nothing lost, 3 cycles', async () => {
  for (let n = 1; n <= 3; n++) await unsentCycle(n);
  const mine = results.filter((r) => r.kind === 'unsent');
  console.log('SUMMARY crash-D ' + summarize('unsent') + ' storedEqualsLedger=' + mine.filter((r) => r.storedHash === r.ledgerHash).length);
  assert.equal(mine.length, 3);
});

test('E. a claim committed when the API is killed before answering is not claimed twice and is paid once, 3 cycles', async () => {
  const front = apiFront();
  await front.listen();
  try {
    for (let n = 1; n <= 3; n++) await answerLostCycle(n, front);
  } finally {
    front.cutGuest();
    await front.close();
  }
  const mine = results.filter((r) => r.kind === 'answer-lost');
  console.log('SUMMARY crash-E cycles=' + mine.length + ' ' + JSON.stringify(mine.map((r) => ({ guestSaw: r.guestSaw, retry: r.retry, mid: r.midReceipt, hash: r.ledgerHash, sameHash: r.ledgerHash === r.dbHash && r.dbHash === r.receiptHash }))));
  assert.equal(mine.length, 3);
});
