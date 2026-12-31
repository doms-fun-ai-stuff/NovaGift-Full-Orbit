#!/usr/bin/env node
// Local only. Run with venue-local.cjs preloaded, a fresh RIG_PORT_OFFSET and a
// five-second submission delay. No writes to the database, timeline or clock.
// All transactions use the application's single outbox worker, apart from
// ordinary setup deposits and the simulator's account-opening grants.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { Keypair } from '@stellar/stellar-sdk';
import { rigFiles } from '../rig/lib/config.mjs';
import { distributionAccount, readChain } from '../rig/ledger-check.mjs';
import { fundedEvent, makeContext } from './claim-throughput.mjs';
import { audit, offset, read, runExclusive, save } from './venue-run.mjs';

const ctx = makeContext(offset);
const value = 30_000_000n;
const count = 30;
const total = value * BigInt(count);
const digest = (s) => createHash('sha256').update(s).digest('hex');
const report = { offset, mode: 'sim', delayMs: 5000, cases: [] };
let stage = 'launch';
function mark(step) {
  stage = step;
  console.log('FAILURES', offset, step);
  save('failures-progress.json', { ...report, stage });
}

async function until(check, timeout = 25000, interval = 100) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await sleep(interval);
  } while (Date.now() < deadline);
  throw new Error('deadline');
}

async function sim(path, fault) {
  const res = await fetch(ctx.sim + path, {
    ...(fault
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ fault, times: 1 }),
        }
      : {}),
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 404 && path.startsWith('/transactions/')) return null;
  assert.equal(res.status, 200);
  return res.json();
}
async function arm(fault) {
  const { faults } = await sim('/__sim/faults', fault);
  assert.equal(faults[fault], 1);
  assert.equal(Object.values(faults).filter(Boolean).length, 1);
}

const ticketPath = (g) => '/api/qr/' + encodeURIComponent(g.code);
const headers = (g) => (g.proof ? { 'X-Ticket-Proof': g.proof } : {});
const claimBody = (g, wallet) => JSON.stringify({ code: g.code, wallet });
const post = '/api/qr/claim';

async function ticket(g) {
  const res = await fetch(ctx.api + ticketPath(g), {
    headers: headers(g),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert(body.ticketProof && body.projectId === g.project.projectId);
  g.proof = body.ticketProof;
  return body;
}
async function open(g) {
  const body = await ticket(g);
  assert(body.active && body.status === 'ACTIVE' && body.usdcPayouts);
  const args = new URLSearchParams({ address: g.wallet, code: g.code });
  const options = await fetch(ctx.api + '/api/qr/payout-options?' + args, {
    headers: headers(g),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(options.status, 200);
  assert.equal((await options.json()).amountAtomic, String(value));
}
async function claim(g, wallet = g.wallet) {
  const res = await fetch(ctx.api + post, {
    method: 'POST',
    headers: { ...headers(g), 'content-type': 'application/json' },
    body: claimBody(g, wallet),
    signal: AbortSignal.timeout(20000),
  });
  const body = await res.json();
  if (res.status === 200) assert(body.success);
  else assert(res.status === 400 && body.error === 'code_already_used');
  return res.status;
}

// Close the actual client socket once its request has been flushed and before
// consuming any response. A ticket GET must recover the persisted destination.
async function disconnect(g, submit) {
  await new Promise((resolve, reject) => {
    const req = request(ctx.api + (submit ? post : ticketPath(g)), {
      agent: false,
      method: submit ? 'POST' : 'GET',
      headers: { ...headers(g), 'content-type': 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    let flushed = false;
    req.once('response', () => reject(new Error('reply received')));
    req.once('error', (error) => {
      if (!flushed || error.code !== 'ECONNRESET') reject(error);
    });
    req.once('close', () => (flushed ? resolve() : reject(new Error('request not sent'))));
    req.once('finish', () => {
      flushed = true;
      req.destroy();
    });
    req.end(submit ? claimBody(g, g.wallet) : undefined);
  });
}

const select = {
  id: true,
  txHash: true,
  submittedAt: true,
  confirmedAt: true,
  failedAt: true,
  attempts: true,
  processedAt: true,
  lockedAt: true,
  runAfter: true,
  lastError: true,
};
function job(db, g) {
  return db.outbox.findUnique({ where: { dedupeKey: 'qr_payout:' + g.ticketId }, select });
}
async function pending(db, g, fault) {
  const row = await until(async () => {
    const r = await job(db, g);
    if (!r?.submittedAt) return;
    if (fault && (await sim('/__sim/faults')).faults[fault]) return;
    return r;
  });
  assert(row.txHash && !row.confirmedAt && !row.failedAt);
  assert(!(await sim('/transactions/' + row.txHash)));
  const view = (await ticket(g)).payout;
  assert(
    view?.status === 'submitted' &&
      view.txHash === row.txHash &&
      !view.confirmedAt &&
      view.destination === g.wallet
  );
  return row;
}
async function settled(db, g, first) {
  const row = await until(
    async () => {
      const r = await job(db, g);
      assert(!r?.failedAt);
      return r?.processedAt && r;
    },
    45000,
    300
  );
  assert(row.confirmedAt && row.txHash && !row.lockedAt);
  if (first) assert(row.txHash === first.txHash && +row.submittedAt === +first.submittedAt);
  assert((await sim('/transactions/' + row.txHash))?.successful);
  return row;
}
async function restart(manager, name) {
  const pid = () => read(rigFiles('sim', offset).run).processes.find((p) => p.name === name).pid;
  const before = pid(),
    at = Date.now();
  await manager.restart(name);
  assert(manager.isAlive(name) && pid() !== before);
  return Date.now() - at;
}

async function faults(db, manager, guests) {
  for (const [i, fault] of [
    'hold',
    'rate-limit',
    'drop-before-apply',
    'apply-then-drop',
  ].entries()) {
    mark(fault);
    const g = guests[i];
    await arm(fault);
    assert.equal(await claim(g), 200);
    const first = await pending(db, g, fault);
    const evidence = { guest: g.id, fault, pendingBeforeApplication: true };
    if (fault === 'hold') evidence.apiRestartMs = await restart(manager, 'api');
    if (fault !== 'apply-then-drop') {
      // Refused and ambiguous submissions defer without consuming a retry.
      const wait = await until(async () => {
        const r = await job(db, g);
        return !r.lockedAt && !!r.lastError && !r.confirmedAt && r;
      });
      assert(wait.txHash === first.txHash && wait.attempts === 0);
      if (fault === 'drop-before-apply') {
        assert(/socket hang up|ECONNRESET/i.test(wait.lastError));
        evidence.connectionLost = true;
      } else {
        evidence.horizonStatus = Number(wait.lastError.match(/\b(429|504)\b/)?.[1]);
        assert.equal(evidence.horizonStatus, fault === 'hold' ? 504 : 429);
      }
      assert(!(await sim('/transactions/' + first.txHash)));
      evidence.deferredMs = wait.runAfter - first.submittedAt;
      assert(evidence.deferredMs >= (fault === 'rate-limit' ? 5000 : 10000));
      if (fault === 'hold') assert.equal((await ticket(g)).payout?.status, 'submitted');
    }
    const end = await settled(db, g, first);
    assert.equal(end.attempts, 0);
    report.cases.push({
      ...evidence,
      confirmedMs: end.confirmedAt - first.submittedAt,
      sameHash: true,
    });
  }
}

// The guest's account appears after signing. The original createAccount
// must be proven failed on the ledger before a replacement payment can land.
async function collision(db, g) {
  mark('account-opened-during-payment');
  assert.equal(await claim(g), 200);
  const first = await pending(db, g);
  await sim('/friendbot?addr=' + g.wallet);
  const failed = await until(() => sim('/transactions/' + first.txHash));
  assert.equal(failed.successful, false);
  const end = await settled(db, g);
  assert(end.txHash !== first.txHash && end.attempts === 1);
  const op = (await sim('/transactions/' + end.txHash + '/operations'))._embedded.records;
  assert(op.length === 1 && op[0].type === 'payment' && op[0].to === g.wallet);
  report.cases.push({
    guest: g.id,
    fault: 'account-opened-during-payment',
    failedFirst: true,
    rebuiltAsPayment: true,
    attempts: end.attempts,
  });
  return first.txHash;
}

async function lostResponses(db, g) {
  mark('disconnected-client');
  await disconnect(g, true);
  await until(() => job(db, g));
  await disconnect(g, false);
  g.proof = undefined;
  const readBack = await ticket(g);
  assert(readBack.status === 'USED' && readBack.payout?.destination === g.wallet);
  await settled(db, g);
  report.cases.push({
    guest: g.id,
    fault: 'disconnected-client',
    droppedRequests: ['claim', 'receipt'],
    claimPosts: 1,
    recoveredByGet: true,
  });
}
async function competition(db, g, different) {
  const fault = different ? 'competing-wallets' : 'same-wallet';
  mark(fault);
  const wallets = [
    g.wallet,
    ...Array.from({ length: 2 }, () => (different ? Keypair.random().publicKey() : g.wallet)),
  ];
  const results = await Promise.all(wallets.map((w) => claim(g, w)));
  assert.equal(results.filter((s) => s === 200).length, 1);
  g.wallet = wallets[results.indexOf(200)];
  const readBack = await ticket(g);
  assert(readBack.status === 'USED' && readBack.payout?.destination === g.wallet);
  await settled(db, g);
  report.cases.push({ guest: g.id, fault, accepted: 1, rejectedAsUsed: 2 });
}

// An actual worker restart after the simulator has received the POST and before
// applying it. The batch is larger than the worker's 20-job fetch. The already
// signed transaction must block other jobs until the orphaned lock expires.
async function backlog({ db, env, manager }, wave) {
  mark('worker-restart');
  const fault = 'apply-then-drop';
  await arm(fault);
  const accepted = await Promise.all(wave.map((g) => claim(g)));
  assert(accepted.every((s) => s === 200));
  const queued = { type: 'QR_PAYOUT', confirmedAt: null, failedAt: null };
  const first = await until(async () => {
    const r = await db.outbox.findFirst({
      where: { ...queued, submittedAt: { not: null } },
      select: { ...select, payload: true },
    });
    if (r && !(await sim('/__sim/faults')).faults[fault]) return r;
  });
  const g = wave.find((item) => item.ticketId === first.payload.claimId);
  const row = await pending(db, g, fault);
  assert.equal(await db.outbox.count({ where: queued }), wave.length);
  const restartMs = await restart(manager, 'worker');
  const applied = await until(() => sim('/transactions/' + row.txHash));
  assert(applied.successful && !(await job(db, g)).confirmedAt);
  const view = (await ticket(g)).payout;
  assert(view.status === 'submitted' && view.txHash === row.txHash && !view.confirmedAt);
  assert.equal(await db.outbox.count({ where: { ...queued, submittedAt: { not: null } } }), 1);
  const inFlight = await audit(env);
  assert(inFlight.ok && inFlight.balanced && inFlight.accountStroops.difference === '0');
  assert.equal(inFlight.accountStroops.inFlightOut, String(value));
  assert.equal(inFlight.checks.WARN, 1);
  assert.equal(inFlight.accountStroops.unrecordedIn, '0');
  assert.equal(inFlight.accountStroops.paid, String(total - BigInt(wave.length) * value));
  const entry = {
    fault: 'worker-restart',
    guest: g.id,
    pending: wave.length,
    restartMs,
    appliedBeforeConfirmation: true,
    inFlight,
  };
  report.cases.push(entry);
  mark('recovering-queue');
  let minPending = wave.length;
  await until(
    async () => {
      const active = await db.outbox.findMany({
        where: { type: 'QR_PAYOUT', processedAt: null },
        select,
      });
      assert(!active.some((x) => x.failedAt));
      assert(active.filter((x) => x.submittedAt && !x.confirmedAt).length <= 1);
      if (active.length < minPending) {
        minPending = active.length;
        save('failures-progress.json', { ...report, stage, remaining: minPending });
      }
      return !active.length;
    },
    250000,
    750
  );
  const end = await settled(db, g, row);
  entry.confirmedMs = end.confirmedAt - row.submittedAt;
  entry.lockAgeAtConfirmationMs = end.confirmedAt - row.lockedAt;
  assert(row.lockedAt && entry.lockAgeAtConfirmationMs >= 60000);
  entry.sameHash = true;
  // Let the worker tick again to catch stale locks or replays.
  await sleep(4500);
}

async function verify({ db, env }, projects, guests, failedHash) {
  mark('final-audit');
  const source = distributionAccount(env);
  const chain = await readChain(ctx.sim, source, env.NETWORK_PASSPHRASE);
  const sends = chain.transactions.filter((tx) => tx.source === source);
  const delivered = sends.filter((tx) => tx.successful);
  const failures = sends.filter((tx) => !tx.successful);
  assert.equal(failures.length, 1);
  assert.equal(sends.length, count + 1);
  assert(sends.every((tx) => tx.ops.length === 1 && tx.feeCharged === 100n));
  assert(
    failures[0].hash === failedHash &&
      failures[0].ops[0].type === 'createAccount' &&
      failures[0].ops[0].destination === guests[4].wallet
  );
  assert.equal(delivered.length, count);
  assert.equal(new Set(delivered.map((tx) => tx.hash)).size, count);
  assert.equal(new Set(guests.map((g) => g.wallet)).size, count);
  assert.equal(await db.outbox.count({ where: { type: 'QR_PAYOUT' } }), count);
  assert.equal(await db.qrCode.count({ where: { status: 'USED' } }), count);
  const organizers = new Map();
  for (const project of projects) {
    const payouts = await project.payouts();
    assert.equal(payouts.length, count / 2);
    organizers.set(project, payouts);
    const f = (await project.as('GET', '/api/qr/projects/' + project.projectId + '/funding')).json
      .funding;
    assert.equal(f.fundedAtomic, String(total / 2n));
    assert.equal(f.paidAtomic, f.fundedAtomic);
    for (const k of ['reservedAtomic', 'availableAtomic', 'excessAtomic', 'refundedAtomic'])
      assert.equal(f[k], '0');
  }
  const rows = [];
  for (const g of guests) {
    const [code, j, receipt] = await Promise.all([
      db.qrCode.findUnique({
        where: { id: g.ticketId },
        select: { claimTxHash: true, eventId: true, claimedAt: true },
      }),
      db.outbox.findUnique({
        where: { dedupeKey: 'qr_payout:' + g.ticketId },
        select: { ...select, payload: true, createdAt: true },
      }),
      ticket(g),
    ]);
    assert(code.claimedAt && code.eventId === g.project.eventId && code.claimTxHash === j.txHash);
    assert(
      j.processedAt &&
        j.confirmedAt &&
        !j.failedAt &&
        !j.lockedAt &&
        j.attempts === (g.id === 5 ? 1 : 0)
    );
    assert(
      j.payload.projectId === g.project.projectId &&
        j.payload.claimId === g.ticketId &&
        j.payload.recipient === g.wallet
    );
    assert(receipt.status === 'USED' && !receipt.active);
    for (const p of [
      receipt.payout,
      organizers.get(g.project).find((x) => x.codeId === g.ticketId),
    ]) {
      assert(
        p?.id === j.id && p.kind === 'QR' && p.destination === g.wallet && p.status === 'confirmed'
      );
      assert(p.txHash === j.txHash && Date.parse(p.confirmedAt) === +j.confirmedAt);
      assert(
        p.amountAtomic === String(value) &&
          p.deliveredAsset === 'XLM' &&
          p.deliveredAmountAtomic === String(value)
      );
    }
    const txs = delivered.filter((tx) => tx.ops.some((op) => op.destination === g.wallet));
    assert(txs.length === 1 && txs[0].ops.length === 1 && txs[0].hash === j.txHash);
    const [op] = txs[0].ops;
    assert(op.native && op.source === source && op.amount === value);
    rows.push({
      guest: g.id,
      project: projects.indexOf(g.project) + 1,
      hashDigest: digest(j.txHash),
      operation: op.type,
      amountStroops: String(op.amount),
      confirmedMs: j.confirmedAt - j.createdAt,
      attempts: j.attempts,
    });
  }
  const ledger = await audit(env);
  assert(
    ledger.ok &&
      ledger.balanced &&
      ledger.events === 2 &&
      !ledger.checks.WARN &&
      !ledger.checks.FAIL
  );
  const a = ledger.accountStroops;
  for (const k of ['difference', 'unrecordedIn', 'inFlightOut', 'refundsConfirmed'])
    assert.equal(a[k], '0');
  assert.equal(a.funded, String(total));
  assert.equal(a.paid, a.funded);
  assert.equal(a.fees, String((count + 1) * 100));
  assert.equal(a.balance, String(chain.balance));
  assert.equal(chain.balance, BigInt(a.floatIn) - BigInt(a.fees));
  assert(!Object.values((await sim('/__sim/faults')).faults).some(Boolean));
  save('failures.json', {
    ...report,
    finishedUtc: new Date().toISOString(),
    projects: projects.length,
    uniqueConfirmed: rows.length,
    usedTickets: guests.length,
    unmatchedCommitments: guests.length - rows.length,
    duplicatePayments:
      delivered.length - new Set(delivered.map((tx) => tx.ops[0].destination)).size,
    failedAttemptsOnLedger: failures.length,
    ledger,
    rows,
  });
  mark('passed');
  console.log(
    'FAILURES passed',
    offset,
    count,
    'paid',
    a.paid,
    'fees',
    a.fees,
    'difference',
    a.difference
  );
}

async function run(state) {
  const { db, manager, delay } = state;
  assert.equal(delay, 5000);
  report.startedUtc = new Date().toISOString();
  mark('projects');
  const projects = [];
  for (let i = 1; i <= 2; i++)
    projects.push(await fundedEvent(ctx, count / 2, 'Failure ' + i, '127.0.0.1'));
  const codes = await db.qrCode.findMany({ select: { id: true, code: true } });
  const guests = Array.from({ length: count }, (_, i) => {
    const project = projects[i % 2];
    const code = project.codes[Math.floor(i / 2)];
    return {
      id: i + 1,
      project,
      code,
      ticketId: codes.find((c) => c.code === code).id,
      wallet: Keypair.random().publicKey(),
    };
  });
  await Promise.all(guests.map(open));
  await faults(db, manager, guests);
  const failedHash = await collision(db, guests[4]);
  await lostResponses(db, guests[5]);
  await competition(db, guests[6], false);
  await competition(db, guests[7], true);
  await backlog(state, guests.slice(8));
  await verify(state, projects, guests, failedHash);
}

// The launcher announces its simulated distribution public key even in quiet
// mode. Keep that line out of terminal output and the redirected test log.
const log = console.log;
console.log = (...parts) =>
  log(
    ...parts.map((v) =>
      typeof v === 'string' ? v.replace(/\b[GS][A-Z2-7]{55}\b/g, '[redacted]') : v
    )
  );
try {
  assert.equal(process.env.SIM_SUBMISSION_DELAY_MS, '5000');
  await runExclusive(run);
} catch (error) {
  // Do not print assertion values, URLs, credentials or upstream bodies.
  const line = String(error.stack).match(/venue-failures\.mjs:\d+:\d+/)?.[0];
  console.error('FAILURES failed', offset, stage, error.name, line);
  process.exitCode = 1;
} finally {
  console.log = log;
}
