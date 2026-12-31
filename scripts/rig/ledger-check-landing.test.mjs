// C4b: the money check must not report a false failure while a payment lands
// between its reads, must still catch a real imbalance, and must say plainly
// when it cannot get a stable reading. A throwaway PostgreSQL container (never
// pulled; skipped when Docker or the image is missing) plus the in-process
// simulated Horizon. The "landing" is done the way the payout worker does it:
// the job's transaction hash is stored first, then the payment is submitted.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { Asset, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { POSTGRES_IMAGE } from './lib/config.mjs';
import { migrateDeploy, withPrisma } from './lib/db.mjs';
import { startSimHorizon } from './sim-horizon.mjs';
import { fileURLToPath } from 'node:url';
import * as ledgerCheck from './ledger-check.mjs';

const { runLedgerCheck } = ledgerCheck;

const XLM = 10_000_000n;
const MEMO = 'NG-LANDING001';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe', timeout: 120_000 }).trim();

function dockerSkipReason() {
  try {
    docker('image', 'inspect', POSTGRES_IMAGE);
    return null;
  } catch {
    return 'Docker or the ' + POSTGRES_IMAGE + ' image is not available (this test never pulls)';
  }
}

async function startPostgres() {
  const password = randomBytes(16).toString('hex');
  const name = 'ng-ledger-landing-' + randomBytes(4).toString('hex');
  docker('run', '--rm', '-d', '--pull', 'never', '--name', name, '-p', '127.0.0.1::5432',
    '-e', 'POSTGRES_PASSWORD=' + password, '-e', 'POSTGRES_DB=ledger_landing', POSTGRES_IMAGE);
  const stop = () => docker('rm', '-f', '-v', name);
  try {
    const port = docker('port', name, '5432/tcp').split('\n')[0].split(':').pop();
    for (let i = 0; ; i += 1) {
      try {
        docker('exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'ledger_landing');
        break;
      } catch (error) {
        if (i > 60) throw error;
        await pause(500);
      }
    }
    return { url: 'postgresql://postgres:' + password + '@127.0.0.1:' + port + '/ledger_landing?schema=public', stop };
  } catch (error) {
    stop();
    throw error;
  }
}

/** Builds and signs one payment (not submitted). */
async function signed(server, signer, destination, amount, memo) {
  const builder = new TransactionBuilder(await server.loadAccount(signer.publicKey()), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination, asset: Asset.native(), amount }))
    .setTimeout(60);
  if (memo) builder.addMemo(Memo.text(memo));
  const tx = builder.build();
  tx.sign(signer);
  return tx;
}

const skip = dockerSkipReason() ?? false;
const ctx = {};
const failures = (report) => report.checks.filter((c) => c.status === 'FAIL').map((c) => c.id + ': ' + c.detail);
const settle = (promise) => promise.then((report) => ({ report }), (error) => ({ error }));

before(async () => {
  if (skip) return;
  ctx.dir = mkdtempSync(join(tmpdir(), 'ng-ledger-landing-'));
  ctx.sim = await startSimHorizon({ stateFile: join(ctx.dir, 'sim-ledger.json') });
  ctx.db = await startPostgres();
  migrateDeploy({ DATABASE_URL: ctx.db.url, DIRECT_URL: ctx.db.url });
  const server = new Horizon.Server(ctx.sim.url, { allowHttp: true });
  const [distribution, host, guest1, guest2] = [Keypair.random(), Keypair.random(), Keypair.random(), Keypair.random()];
  for (const key of [distribution, host, guest1, guest2]) assert.equal((await fetch(ctx.sim.url + '/friendbot?addr=' + key.publicKey())).status, 200);
  const deposit = await server.submitTransaction(await signed(server, host, distribution.publicKey(), '9', MEMO));
  const paid = await server.submitTransaction(await signed(server, distribution, guest1.publicKey(), '3'));
  // Volunteer Night: 9 XLM funded, two tickets used (6 XLM committed); the first payout confirmed, the second still queued.
  await withPrisma(ctx.db.url, async (prisma) => {
    const project = await prisma.project.create({ data: { kind: 'QR_EVENT', name: 'Volunteer Night', assetCode: 'XLM', budget: '9', status: 'ACTIVE', ownerWallet: host.publicKey() } });
    const event = await prisma.qrEvent.create({
      data: {
        projectId: project.id, startAt: new Date(), endAt: new Date(Date.now() + 3_600_000), eventType: 'POOL', poolSize: 3,
        amountAtomic: 3n * XLM, fundedAtomic: 9n * XLM, paidAtomic: 3n * XLM, spentAtomic: 6n * XLM, redeemed: 2, depositMemo: MEMO,
      },
    });
    await prisma.eventDeposit.create({ data: { eventId: event.id, txHash: deposit.hash, source: host.publicKey(), amountAtomic: 9n * XLM, ledger: deposit.ledger } });
    for (const id of ['code-1', 'code-2']) await prisma.qrCode.create({ data: { id, eventId: event.id, code: 'T' + randomBytes(6).toString('hex'), status: 'USED', claimedAt: new Date() } });
    const payload = (recipient, claimId) => ({ recipient: recipient.publicKey(), amount: '3', amountAtomic: String(3n * XLM), assetCode: 'XLM', claimId, projectId: project.id, eventId: event.id, sponsorType: 'QR_EVENT' });
    await prisma.outbox.create({ data: { type: 'QR_PAYOUT', payload: payload(guest1, 'code-1'), dedupeKey: 'qr_payout:code-1', txHash: paid.hash, confirmedAt: new Date(), processedAt: new Date() } });
    await prisma.outbox.create({ data: { type: 'QR_PAYOUT', payload: payload(guest2, 'code-2'), dedupeKey: 'qr_payout:code-2' } });
  });
  Object.assign(ctx, { server, distribution, host, guest2 });
  ctx.base = { databaseUrl: ctx.db.url, horizonUrl: ctx.sim.url, distribution: distribution.publicKey(), networkPassphrase: Networks.TESTNET, at: new Date(), retryPauseMs: 0 };
});

after(async () => {
  if (ctx.sim) await ctx.sim.close();
  if (ctx.db) ctx.db.stop();
  if (ctx.dir) rmSync(ctx.dir, { recursive: true, force: true });
});

test('a payout landing while the check reads the history is no money failure: it reads again', { skip, timeout: 120_000 }, async () => {
  const { server, distribution, guest2, db } = ctx;
  let landed = false;
  // The worker's order: the job's transaction hash is stored first, then the payment is submitted.
  const landing = async (url, init) => {
    if (!landed && /\/accounts\/G[A-Z2-7]{55}\/transactions/.test(url)) {
      landed = true;
      const tx = await signed(server, distribution, guest2.publicKey(), '3');
      const hash = tx.hash().toString('hex');
      await withPrisma(db.url, (prisma) => prisma.outbox.updateMany({ where: { dedupeKey: 'qr_payout:code-2' }, data: { txHash: hash, submittedAt: new Date() } }));
      await server.submitTransaction(tx);
    }
    return fetch(url, init);
  };
  const during = await settle(runLedgerCheck({ ...ctx.base, fetchImpl: landing }));
  assert.equal(landed, true);
  assert.ok(during.report, 'the check stopped: ' + during.error?.message);
  assert.deepEqual(failures(during.report), [], 'a payment landing between the reads was reported as a money failure');
  assert.equal(during.report.ok, true);
  assert.ok(during.report.checks.some((c) => c.id === 'in-flight' && c.status === 'WARN'), 'the landed payout shows as in flight, not yet confirmed');
});

test('K1: a payout signed and landed just before the account is first read is explained by the database read that follows', { skip, timeout: 120_000 }, async () => {
  const { server, distribution, db } = ctx;
  const guest3 = Keypair.random();
  assert.equal((await fetch(ctx.sim.url + '/friendbot?addr=' + guest3.publicKey())).status, 200);
  // A third used ticket with its payout job still queued.
  await withPrisma(db.url, async (prisma) => {
    const event = await prisma.qrEvent.findFirst();
    await prisma.qrCode.create({ data: { id: 'code-3', eventId: event.id, code: 'T' + randomBytes(6).toString('hex'), status: 'USED', claimedAt: new Date() } });
    await prisma.qrEvent.update({ where: { id: event.id }, data: { spentAtomic: { increment: 3n * XLM }, redeemed: { increment: 1 } } });
    await prisma.outbox.create({ data: { type: 'QR_PAYOUT', payload: { recipient: guest3.publicKey(), amount: '3', amountAtomic: String(3n * XLM), assetCode: 'XLM', claimId: 'code-3', projectId: event.projectId, eventId: event.id, sponsorType: 'QR_EVENT' }, dedupeKey: 'qr_payout:code-3' } });
  });
  // At the very first Horizon read (the account), the worker stores the hash and the payment lands.
  let landed = false;
  const early = async (url, init) => {
    if (!landed && /\/accounts\/G[A-Z2-7]{55}(\?|$)/.test(url)) {
      landed = true;
      const tx = await signed(server, distribution, guest3.publicKey(), '3');
      await withPrisma(db.url, (prisma) => prisma.outbox.updateMany({ where: { dedupeKey: 'qr_payout:code-3' }, data: { txHash: tx.hash().toString('hex'), submittedAt: new Date() } }));
      await server.submitTransaction(tx);
    }
    return fetch(url, init);
  };
  const result = await settle(runLedgerCheck({ ...ctx.base, fetchImpl: early }));
  assert.equal(landed, true);
  assert.ok(result.report, 'the check stopped: ' + result.error?.message);
  assert.deepEqual(failures(result.report), [], 'the database was read before the account: the landed payout looked unexplained');
  assert.equal(result.report.readings, 1, 'the account did not move during the reading, so one reading is enough');
});

test('a real imbalance still fails on a quiet account', { skip, timeout: 120_000 }, async () => {
  const { db } = ctx;
  await withPrisma(db.url, (prisma) => prisma.eventDeposit.updateMany({ data: { amountAtomic: 8n * XLM } }));
  try {
    const tampered = await settle(runLedgerCheck({ ...ctx.base }));
    assert.ok(tampered.report, 'a quiet account must give a result: ' + tampered.error?.message);
    assert.equal(tampered.report.ok, false);
    assert.ok(failures(tampered.report).some((line) => /^deposit: .*moved 9 XLM, recorded as 8 XLM/.test(line)), failures(tampered.report).join('\n'));
  } finally {
    await withPrisma(db.url, (prisma) => prisma.eventDeposit.updateMany({ data: { amountAtomic: 9n * XLM } }));
  }
});

test('money that keeps arriving during every reading gives no money result, and says so', { skip, timeout: 120_000 }, async () => {
  const { server, distribution, host } = ctx;
  let moves = 0;
  const restless = async (url, init) => {
    if (/\/accounts\/G[A-Z2-7]{55}\/transactions/.test(url)) {
      moves += 1;
      await server.submitTransaction(await signed(server, host, distribution.publicKey(), '1'));
    }
    return fetch(url, init);
  };
  const moving = await settle(runLedgerCheck({ ...ctx.base, fetchImpl: restless }));
  assert.ok(moving.error, 'the check gave a result while the account moved during every reading: ' + (moving.report ? failures(moving.report).join('; ') || 'PASS' : ''));
  assert.match(moving.error.message, /could not get a stable reading/);
  assert.ok(moves >= 2, 'it read again before giving up');
});

test('K5: the command line exits 3 and prints UNSTABLE when it cannot get a stable reading', { skip, timeout: 120_000 }, async () => {
  const { server, distribution, host, db } = ctx;
  // A Horizon in front of the simulated one: money arrives before every history read.
  const proxy = createServer(async (req, res) => {
    if (/\/accounts\/G[A-Z2-7]{55}\/transactions/.test(req.url)) await server.submitTransaction(await signed(server, host, distribution.publicKey(), '1'));
    const answer = await fetch(ctx.sim.url + req.url);
    res.writeHead(answer.status, { 'content-type': 'application/json' });
    res.end(await answer.text());
  });
  await new Promise((done) => proxy.listen(0, '127.0.0.1', done));
  try {
    const cli = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [fileURLToPath(new URL('./ledger-check.mjs', import.meta.url)), '--settings', 'env'], {
        env: {
          PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'development',
          DATABASE_URL: db.url, HORIZON_URL: 'http://127.0.0.1:' + proxy.address().port, NETWORK_PASSPHRASE: Networks.TESTNET, DISTRIBUTION_ACCOUNT: distribution.publicKey(),
        },
        timeout: 100_000,
      });
      let output = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, output }));
    });
    assert.match(cli.output, /^UNSTABLE  ledger-check +could not get a stable reading/m, cli.output);
    assert.doesNotMatch(cli.output, /^FAIL /m, 'an unstable reading is not a money failure');
    assert.equal(cli.status, 3, 'an unstable reading must exit 3, neither 0 (pass) nor 1 (money failure)');
  } finally {
    await new Promise((done) => proxy.close(done));
  }
});

test('K6: the JSON report says UNSTABLE when the check could not get a stable reading', () => {
  assert.equal(typeof ledgerCheck.jsonBody, 'function', 'the JSON report is built only inside writeJson, where no test can see its result');
  const body = ledgerCheck.jsonBody('sim', null, 'could not get a stable reading: ...', true);
  assert.equal(body.result, 'UNSTABLE', 'an unstable reading must not be written as PASS or FAIL');
  assert.equal(ledgerCheck.jsonBody('sim', { ok: true, checks: [] }, null, false).result, 'PASS');
  assert.equal(ledgerCheck.jsonBody('sim', { ok: false, checks: [] }, null, false).result, 'FAIL');
  assert.equal(ledgerCheck.jsonBody('sim', null, 'database not read: ...', false).result, 'FAIL');
});
