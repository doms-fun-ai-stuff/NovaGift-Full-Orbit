// End to end: a throwaway PostgreSQL container (never pulled; skipped when the
// image or Docker is missing) plus the simulated Horizon, one tiny funded event
// with one payout made of real simulated transactions, then the ledger check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { Asset, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { POSTGRES_IMAGE } from './lib/config.mjs';
import { migrateDeploy, withPrisma } from './lib/db.mjs';
import { startSimHorizon } from './sim-horizon.mjs';
import { renderReport, runLedgerCheck, withSessionOptions } from './ledger-check.mjs';

const XLM = 10_000_000n;
const MEMO = 'NG-LEDGER0001';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe', timeout: 120_000 }).trim();

function dockerSkipReason() {
  try {
    docker('image', 'inspect', POSTGRES_IMAGE);
    return null;
  } catch {
    return 'Docker or the ' + POSTGRES_IMAGE + ' image is not available (this test never pulls)';
  }
}

/** A disposable PostgreSQL on a random loopback port. Resolves { url, stop }. */
async function startPostgres() {
  const password = randomBytes(16).toString('hex');
  const name = 'ng-ledger-check-' + randomBytes(4).toString('hex');
  docker('run', '--rm', '-d', '--pull', 'never', '--name', name, '-p', '127.0.0.1::5432',
    '-e', 'POSTGRES_PASSWORD=' + password, '-e', 'POSTGRES_DB=ledger_check', POSTGRES_IMAGE);
  // -v: the image's data volume is anonymous; without -v every run would leave one behind.
  const stop = () => docker('rm', '-f', '-v', name);
  try {
    const port = docker('port', name, '5432/tcp').split('\n')[0].split(':').pop();
    for (let i = 0; ; i += 1) {
      try {
        docker('exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'ledger_check');
        break;
      } catch (error) {
        if (i > 60) throw error;
        await pause(500);
      }
    }
    return { url: 'postgresql://postgres:' + password + '@127.0.0.1:' + port + '/ledger_check?schema=public', stop };
  } catch (error) {
    stop();
    throw error;
  }
}

async function submit(server, signer, operation, memo) {
  const builder = new TransactionBuilder(await server.loadAccount(signer.publicKey()), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(operation)
    .setTimeout(60);
  if (memo) builder.addMemo(Memo.text(memo));
  const tx = builder.build();
  tx.sign(signer);
  return server.submitTransaction(tx);
}

/**
 * The command line with its settings from the process environment, as inside the Docker stack.
 * (Spawned without blocking: the simulated Horizon answering it runs in this process.)
 */
function commandLine(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./ledger-check.mjs', import.meta.url)), '--settings', 'env'], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'development', NETWORK_PASSPHRASE: Networks.TESTNET, ...env },
      timeout: 120_000,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('the ledger check passes on a balanced rig and fails once an amount is tampered with', { skip: dockerSkipReason() ?? false, timeout: 240_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-ledger-check-'));
  const sim = await startSimHorizon({ stateFile: join(dir, 'sim-ledger.json') });
  t.after(() => sim.close());
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = await startPostgres();
  t.after(db.stop);
  migrateDeploy({ DATABASE_URL: db.url, DIRECT_URL: db.url });

  const server = new Horizon.Server(sim.url, { allowHttp: true });
  const [distribution, host, guest, usdcGuest] = [Keypair.random(), Keypair.random(), Keypair.random(), Keypair.random()];
  for (const key of [distribution, host, guest, usdcGuest]) assert.equal((await fetch(sim.url + '/friendbot?addr=' + key.publicKey())).status, 200);
  const deposit = await submit(server, host, Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '6' }), MEMO);
  const payout = await submit(server, distribution, Operation.payment({ destination: guest.publicKey(), asset: Asset.native(), amount: '3' }));
  // The second guest takes the gift as USDC: a trustline, then a strict-send path payment of the gift's 3 XLM.
  const { usdc } = await (await fetch(sim.url + '/__sim/assets')).json();
  const USDC = new Asset(usdc.code, usdc.issuer);
  await submit(server, usdcGuest, Operation.changeTrust({ asset: USDC }));
  const usdcPayout = await submit(server, distribution, Operation.pathPaymentStrictSend({
    sendAsset: Asset.native(), sendAmount: '3', destination: usdcGuest.publicKey(), destAsset: USDC, destMin: '0.7425', path: [],
  }));

  await withPrisma(db.url, async (prisma) => {
    const project = await prisma.project.create({
      data: { kind: 'QR_EVENT', name: 'Volunteer Night', assetCode: 'XLM', budget: '6', status: 'ACTIVE', ownerWallet: host.publicKey() },
    });
    const event = await prisma.qrEvent.create({
      data: {
        projectId: project.id, startAt: new Date(), endAt: new Date(Date.now() + 3_600_000), eventType: 'POOL', poolSize: 2,
        amountAtomic: 3n * XLM, fundedAtomic: 6n * XLM, paidAtomic: 6n * XLM, spentAtomic: 6n * XLM, redeemed: 2, depositMemo: MEMO,
      },
    });
    await prisma.eventDeposit.create({
      data: { eventId: event.id, txHash: deposit.hash, source: host.publicKey(), amountAtomic: 6n * XLM, ledger: deposit.ledger },
    });
    // The two consumed claims the two payouts pay for: a scanned ticket, and a Save My Spot pass holding the other ticket.
    await prisma.qrCode.create({ data: { id: 'code-1', eventId: event.id, code: 'T' + randomBytes(6).toString('hex'), status: 'USED', claimedAt: new Date() } });
    await prisma.qrCode.create({ data: { id: 'code-2', eventId: event.id, code: 'T' + randomBytes(6).toString('hex'), status: 'USED', claimedAt: new Date() } });
    await prisma.claimPass.create({
      data: {
        id: 'pass-1', projectId: project.id, email: 'guest-2@example.test', tokenHash: randomBytes(16).toString('hex'), status: 'REDEEMED',
        reservedAmount: '3', expiresAt: new Date(Date.now() + 3_600_000), redeemedAt: new Date(), qrCodeId: 'code-2',
      },
    });
    await prisma.outbox.create({
      data: {
        type: 'QR_PAYOUT',
        payload: { recipient: guest.publicKey(), amount: '3', amountAtomic: String(3n * XLM), assetCode: 'XLM', claimId: 'code-1', projectId: project.id, eventId: event.id, sponsorType: 'QR_EVENT' },
        dedupeKey: 'qr_payout:code-1', txHash: payout.hash, confirmedAt: new Date(), processedAt: new Date(),
      },
    });
    await prisma.outbox.create({
      data: {
        type: 'QR_PAYOUT',
        payload: {
          recipient: usdcGuest.publicKey(), amount: '3', amountAtomic: String(3n * XLM), assetCode: 'XLM', claimId: 'pass-1', projectId: project.id,
          eventId: event.id, sponsorType: 'CLAIM_PASS', requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '7500000',
        },
        dedupeKey: 'qr_payout:pass-1', txHash: usdcPayout.hash, confirmedAt: new Date(), processedAt: new Date(),
      },
    });
  });

  let requests = 0;
  const counting = (url, init) => {
    requests += 1;
    return fetch(url, init);
  };
  const check = () =>
    runLedgerCheck({ databaseUrl: db.url, horizonUrl: sim.url, distribution: distribution.publicKey(), networkPassphrase: Networks.TESTNET, at: new Date(), fetchImpl: counting });

  const balanced = await check();
  assert.deepEqual(balanced.checks.filter((c) => c.status !== 'PASS'), []);
  assert.equal(balanced.ok, true);
  assert.equal(balanced.account.difference, 0n);
  assert.equal(requests, 3, 'the account read before the database and again after its one page of history');
  const text = renderReport(balanced).join('\n');
  assert.match(text, /Volunteer Night \(QR event, POOL\)/);
  assert.match(text, /available\s+0 XLM/);
  assert.match(text, /delivered as USDC\s+1 of 2 gift\(s\) \(0\.75 USDC\)/);
  assert.equal(balanced.events[0].sheet.usdcGifts, 1);
  assert.match(text, /identity\s+holds/);
  assert.match(text, /difference\s+0 XLM/);

  const cli = await commandLine({ DATABASE_URL: db.url, HORIZON_URL: sim.url, DISTRIBUTION_ACCOUNT: distribution.publicKey() });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /sim mode, settings from the process environment/);
  assert.match(cli.stdout, / 0 warn, 0 fail/);
  // A clean run names no payment credited to no project, and says so in its last line.
  assert.doesNotMatch(cli.stdout, /^WARN/m);
  assert.equal(cli.stdout.trimEnd().split('\n').at(-1), 'credited to no project: 0');
  assert.deepEqual(balanced.account.unmatched, []);

  // Read-only, as the live session's database is read: the check passes, and a write in such a session is refused.
  const readOnly = '-c default_transaction_read_only=on';
  const ro = await runLedgerCheck({ databaseUrl: db.url, horizonUrl: sim.url, distribution: distribution.publicKey(), networkPassphrase: Networks.TESTNET, at: new Date(), pgoptions: readOnly });
  assert.equal(ro.ok, true);
  await assert.rejects(withPrisma(withSessionOptions(db.url, readOnly), (prisma) => prisma.$executeRawUnsafe('CREATE TABLE not_allowed (x int)')), /read-only transaction/);
  assert.deepEqual(balanced.checks.filter((c) => c.id === 'payout-job').map((c) => c.status), ['PASS']);
  assert.match(balanced.checks.find((c) => c.id === 'payout-job').detail, /1 used ticket, 1 redeemed pass; each with exactly one payout job \(2 confirmed/);
  assert.deepEqual(balanced.checks.filter((c) => c.id === 'spending').map((c) => c.status), ['PASS']);

  await withPrisma(db.url, (prisma) => prisma.eventDeposit.updateMany({ data: { amountAtomic: 5n * XLM } }));
  const tampered = await check();
  assert.equal(tampered.ok, false);
  const failed = tampered.checks.filter((c) => c.status === 'FAIL').map((c) => c.id + ': ' + c.detail);
  assert.ok(failed.some((line) => /^deposit: .*moved 6 XLM, recorded as 5 XLM/.test(line)), failed.join('\n'));
  assert.ok(failed.some((line) => /^funded: /.test(line)), failed.join('\n'));
  await withPrisma(db.url, (prisma) => prisma.eventDeposit.updateMany({ data: { amountAtomic: 6n * XLM } }));
  assert.equal((await check()).ok, true, 'restored');

  // A wrong depositor: the deposit is recorded from someone other than the project owner.
  const stranger = Keypair.random().publicKey();
  await withPrisma(db.url, (prisma) => prisma.eventDeposit.updateMany({ data: { source: stranger } }));
  const wrongDepositor = (await check()).checks.filter((c) => c.status === 'FAIL').map((c) => c.id + ': ' + c.detail);
  assert.deepEqual(wrongDepositor.map((line) => line.split(':')[0]), ['deposit'], wrongDepositor.join('\n'));
  assert.match(wrongDepositor[0], /not from the project owner/);
  await withPrisma(db.url, (prisma) => prisma.eventDeposit.updateMany({ data: { source: host.publicKey() } }));

  // A missing payout job: the scanned ticket's job disappears while the ticket stays used and its spending recorded.
  await withPrisma(db.url, (prisma) => prisma.outbox.deleteMany({ where: { dedupeKey: 'qr_payout:code-1' } }));
  const missing = (await check()).checks.filter((c) => c.status === 'FAIL').map((c) => c.id + ': ' + c.detail);
  assert.ok(missing.some((line) => /^spending: .*recorded spending is 6 XLM, but its 1 payout job\(s\) total 3 XLM/.test(line)), missing.join('\n'));
  assert.ok(missing.some((line) => /^payout-job: .*used ticket code-1 was consumed, but no payout job exists for it/.test(line)), missing.join('\n'));
});

test('the command names every payment credited to no project, with the operator\'s float as one total and the balance to the last stroop', { skip: dockerSkipReason() ?? false, timeout: 240_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-ledger-check-'));
  const sim = await startSimHorizon({ stateFile: join(dir, 'sim-ledger.json') });
  t.after(() => sim.close());
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = await startPostgres();
  t.after(db.stop);
  migrateDeploy({ DATABASE_URL: db.url, DIRECT_URL: db.url });

  const server = new Horizon.Server(sim.url, { allowHttp: true });
  // The simulated Friendbot creates the distribution account, as the rig's launcher has it do: its 10000 XLM are float.
  const [distribution, host, stranger, operator] = [Keypair.random(), Keypair.random(), Keypair.random(), Keypair.random()];
  for (const key of [distribution, host, stranger, operator]) assert.equal((await fetch(sim.url + '/friendbot?addr=' + key.publicKey())).status, 200);
  const toDistribution = (amount) => Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount });
  const deposit = await submit(server, host, toDistribution('6'), MEMO); // recorded below: the event's money
  const wrongSender = await submit(server, stranger, toDistribution('4'), MEMO); // the project's memo, from someone who is not its owner
  const noMemo = await submit(server, host, toDistribution('5')); // no memo, from the organizer
  const topUp = await submit(server, operator, toDistribution('7')); // no memo, from the operator's account

  await withPrisma(db.url, async (prisma) => {
    const project = await prisma.project.create({
      data: { kind: 'QR_EVENT', name: 'Volunteer Night', assetCode: 'XLM', budget: '6', status: 'ACTIVE', ownerWallet: host.publicKey() },
    });
    const event = await prisma.qrEvent.create({
      data: {
        projectId: project.id, startAt: new Date(), endAt: new Date(Date.now() + 3_600_000), eventType: 'POOL', poolSize: 2,
        amountAtomic: 3n * XLM, fundedAtomic: 6n * XLM, paidAtomic: 0n, spentAtomic: 0n, redeemed: 0, depositMemo: MEMO,
      },
    });
    await prisma.eventDeposit.create({
      data: { eventId: event.id, txHash: deposit.hash, source: host.publicKey(), amountAtomic: 6n * XLM, ledger: deposit.ledger },
    });
  });

  const settings = { DATABASE_URL: db.url, HORIZON_URL: sim.url, DISTRIBUTION_ACCOUNT: distribution.publicKey() };
  const judged = await commandLine({ ...settings, LEDGER_CHECK_OPERATORS: operator.publicKey() });
  assert.equal(judged.status, 0, judged.stdout + judged.stderr);
  const lines = judged.stdout.trimEnd().split('\n');
  // Two named rows: sender, amount and the whole hash each. Warnings, so the exit code stays 0.
  const named = lines.filter((l) => /^WARN/.test(l));
  assert.equal(named.length, 2, judged.stdout);
  assert.match(named[0], /^WARN\s+unrecorded\s+credited to no project: 4 XLM from /);
  for (const part of [stranger.publicKey(), wrongSender.hash, 'under the memo of Volunteer Night (' + MEMO + ')', 'not by the project owner ' + host.publicKey()]) assert.ok(named[0].includes(part), named[0]);
  assert.match(named[1], /^WARN\s+unrecorded\s+credited to no project: 5 XLM from /);
  for (const part of [host.publicKey(), noMemo.hash, 'with no memo']) assert.ok(named[1].includes(part), named[1]);
  assert.ok(!judged.stdout.includes(topUp.hash), 'the operator\'s payment is float, not a row');
  // One float total, the sum credited to no project apart from it, and the balance agreeing to the last stroop.
  assert.match(judged.stdout, /^ {2}operator float paid in\s+10007 XLM$/m);
  assert.match(judged.stdout, /^ {2}plus credited to no project\s+9 XLM \(2 payments, each named below\)$/m);
  assert.match(judged.stdout, /^PASS\s+balance\s+ledger balance 10022 XLM equals the expected 10022 XLM$/m);
  assert.match(judged.stdout, / 2 warn, 0 fail/);
  assert.equal(lines.at(-1), 'credited to no project: 2 payments, 9 XLM');
  // What the gift-exchange rehearsal asks of the check (its test M2): a WARN or FAIL line that carries the hash of the memo-less payment.
  assert.ok(lines.some((l) => /^\s*(WARN|FAIL)/.test(l) && l.includes(noMemo.hash.slice(0, 8))));

  // The same reading as the JSON report holds it.
  const report = await runLedgerCheck({ databaseUrl: db.url, horizonUrl: sim.url, distribution: distribution.publicKey(), networkPassphrase: Networks.TESTNET, at: new Date(), operators: [operator.publicKey()] });
  const eventId = report.events[0].id;
  assert.deepEqual(report.account.unmatched, [
    { kind: 'refused-deposit', hash: wrongSender.hash, source: stranger.publicKey(), amount: 4n * XLM, memo: MEMO, eventId, reason: 'was signed by ' + stranger.publicKey() + ', not by the project owner ' + host.publicKey() },
    { kind: 'stray', hash: noMemo.hash, source: host.publicKey(), amount: 5n * XLM, memo: null },
  ]);
  assert.deepEqual([report.account.floatIn, report.account.unrecordedIn, report.account.balance, report.account.difference], [10007n * XLM, 9n * XLM, 10022n * XLM, 0n]);
  assert.equal(report.account.floatSenders.length, 2, 'the account that created the distribution account, and the named operator');
  assert.ok(report.account.floatSenders.includes(operator.publicKey()));
  assert.equal(report.ok, true);

  // Without the operator setting nobody but the account's creator pays float: the top-up is named as well.
  const unnamed = await commandLine(settings);
  assert.equal(unnamed.status, 0, unnamed.stdout + unnamed.stderr);
  assert.match(unnamed.stdout, /^ {2}operator float paid in\s+10000 XLM$/m);
  assert.equal(unnamed.stdout.split('\n').filter((l) => /^WARN/.test(l)).length, 3);
  assert.ok(unnamed.stdout.includes(topUp.hash));
  assert.equal(unnamed.stdout.trimEnd().split('\n').at(-1), 'credited to no project: 3 payments, 16 XLM');
  assert.match(unnamed.stdout, /^PASS\s+balance\s+ledger balance 10022 XLM equals the expected 10022 XLM$/m);

  // A valid deposit that nobody recorded is named as one, with the project it is for.
  const uncounted = await submit(server, host, toDistribution('2'), MEMO);
  const later = await commandLine({ ...settings, LEDGER_CHECK_OPERATORS: operator.publicKey() });
  assert.equal(later.status, 0, later.stdout + later.stderr);
  const row = later.stdout.split('\n').find((l) => l.includes(uncounted.hash));
  assert.match(row, /^WARN\s+unrecorded\s+credited to no project: 2 XLM from /);
  assert.ok(row.includes('a deposit for Volunteer Night (' + MEMO + ') that the application would accept but has not counted yet'), row);
  assert.equal(later.stdout.trimEnd().split('\n').at(-1), 'credited to no project: 3 payments, 11 XLM');
});

