// Shared helpers for the real-process reliability checks (tests/reliability).
// They drive a running local rig started with a non-zero RIG_PORT_OFFSET
// (npm run rig:up -- --tmux), through its real API, payout worker, scheduler,
// simulated Horizon, mail inbox and PostgreSQL. Settings are read from the
// copy's .rig env file into memory only; no value from it is ever printed.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import dotenv from 'dotenv';
import { Keypair, TransactionBuilder, Horizon, Operation, Asset, Memo } from '@stellar/stellar-sdk';
import { PrismaClient } from '@prisma/client';
import { ROOT, rigPorts, rigFiles } from '../../scripts/rig/lib/config.mjs';

export { sleep };

/** The rig copy under test: RIG_PORT_OFFSET must name a shifted copy, never the main one. */
export const OFFSET = (() => {
  const raw = process.env.RIG_PORT_OFFSET ?? '';
  if (!/^\d+$/.test(raw) || Number(raw) === 0) {
    throw new Error('Set RIG_PORT_OFFSET to the shifted rig copy under test (offset 0 is not allowed here)');
  }
  return Number(raw);
})();

export const ports = rigPorts(OFFSET);
export const files = rigFiles('sim', OFFSET);
/** The copy's settings, in memory only. */
export const settings = dotenv.parse(readFileSync(files.env));
export const API = 'http://127.0.0.1:' + ports.api;
export const HORIZON = 'http://127.0.0.1:' + ports.sim;
export const MAIL = 'http://127.0.0.1:' + ports.mail;
export const PASSPHRASE = settings.NETWORK_PASSPHRASE;
if (!/^http:\/\/127\.0\.0\.1:/.test(settings.HORIZON_URL)) throw new Error('Not a simulated-ledger rig: refusing to run');

let prisma;
/** Prisma on the copy's own database (read-mostly: the checks count rows, they never call a job). */
export function db() {
  prisma ??= new PrismaClient({ datasourceUrl: settings.DATABASE_URL, log: ['error'] });
  return prisma;
}
export async function closeDb() {
  if (prisma) await prisma.$disconnect();
  prisma = undefined;
}

// ---------------------------------------------------------------- HTTP

/**
 * One request whose headers go out at once and whose body is held until fire():
 * firing several prepared requests in one tick gives a synchronized start.
 * from: a loopback source address, so each simulated person has their own
 * rate-limit bucket (the rig trusts no forwarding header).
 */
export function prepare(method, url, { body, token, headers = {}, from } = {}) {
  const u = new URL(url);
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  let resolveReady;
  let fire;
  const ready = new Promise((resolve) => (resolveReady = resolve));
  const done = new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        agent: false,
        ...(from ? { localAddress: from } : {}),
        headers: {
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
          ...(token ? { authorization: 'Bearer ' + token } : {}),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          let json = {};
          try {
            json = data ? JSON.parse(data) : {};
          } catch {
            json = { raw: data.slice(0, 200) };
          }
          resolve({ status: res.statusCode, body: json, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    req.on('socket', (socket) => {
      if (socket.connecting) socket.once('connect', resolveReady);
      else resolveReady();
    });
    req.flushHeaders();
    fire = () => (payload ? req.end(payload) : req.end());
  });
  return { ready, done, fire: () => fire() };
}

export async function call(method, url, opts) {
  const p = prepare(method, url, opts);
  await p.ready;
  p.fire();
  return p.done;
}

/** Fires every prepared request in the same tick, after all are connected. */
export async function race(prepared) {
  await Promise.all(prepared.map((p) => p.ready));
  for (const p of prepared) p.fire();
  return Promise.all(prepared.map((p) => p.done));
}

export function expectStatus(res, status, what) {
  if (res.status !== status) {
    throw new Error(what + ': expected HTTP ' + status + ', got ' + res.status + ' ' + (res.body?.error ?? ''));
  }
  return res.body;
}

// Source addresses: 127.<role>.<round>.<n>. Linux answers all of 127.0.0.0/8 on loopback.
export const addr = (role, round, n = 1) => '127.' + role + '.' + (round % 250) + '.' + n;

// ---------------------------------------------------------------- ledger

export async function friendbot(accountId) {
  const res = await fetch(HORIZON + '/friendbot?addr=' + accountId);
  if (!res.ok) throw new Error('simulated Friendbot answered HTTP ' + res.status);
}

/** Native balance in stroops, or null when the account does not exist. */
export async function balance(accountId) {
  const res = await fetch(HORIZON + '/accounts/' + accountId);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('simulated Horizon answered HTTP ' + res.status);
  const account = await res.json();
  const native = account.balances.find((b) => b.asset_type === 'native');
  return native ? toStroops(native.balance) : 0n;
}

export function toStroops(amount) {
  const [whole, fraction = ''] = String(amount).split('.');
  return BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, '0'));
}

export async function pay(from, destination, amountXlm, memo) {
  const server = new Horizon.Server(HORIZON, { allowHttp: true });
  const account = await server.loadAccount(from.publicKey());
  let builder = new TransactionBuilder(account, { fee: '100', networkPassphrase: PASSPHRASE })
    .addOperation(Operation.payment({ destination, asset: Asset.native(), amount: String(amountXlm) }))
    .setTimeout(60);
  if (memo !== undefined) builder = builder.addMemo(Memo.text(memo));
  const tx = builder.build();
  tx.sign(from);
  return (await server.submitTransaction(tx)).hash;
}

export async function simFault(fault, times) {
  const res = await fetch(HORIZON + '/__sim/faults', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(times ? { fault, times } : { fault }),
  });
  if (!res.ok) throw new Error('sim fault ' + fault + ' answered HTTP ' + res.status);
  return res.json();
}
export const simFaults = async () => (await fetch(HORIZON + '/__sim/faults')).json();

// ---------------------------------------------------------------- people

/** SEP-10 sign-in against one API process; returns the session token. */
export async function signIn(keypair, { api = API, from } = {}) {
  const challenge = expectStatus(await call('POST', api + '/auth/sep10/challenge', { body: { account: keypair.publicKey() }, from }), 200, 'challenge');
  const tx = TransactionBuilder.fromXDR(challenge.xdr, PASSPHRASE);
  tx.sign(keypair);
  const session = expectStatus(await call('POST', api + '/auth/sep10/verify', { body: { signedXDR: tx.toXDR() }, from }), 200, 'verify');
  return session.token;
}

/** A host with 10,000 simulated XLM and a session. */
export async function newHost({ from } = {}) {
  const keypair = Keypair.random();
  await friendbot(keypair.publicKey());
  return { keypair, token: await signIn(keypair, { from }), from };
}

const HOUR = 3_600_000;

/**
 * A POOL event made through the same calls the New Project wizard makes, then
 * funded with fundXlm by a memo payment from the host and activated when
 * activate is true. Returns ids, ticket codes and the deposit instructions.
 */
export async function makeEvent(host, { pool, amount = 3, tickets = pool, fundXlm = pool * amount, activate = true, startsInMs = -HOUR, endsInMs = 2 * HOUR, redemptionMode = 'AFTER_EVENT', graceMinutes = 0, redemptionDays = 5, timeZone, eventType = 'POOL', name = 'Reliability ' + Date.now().toString(36) } = {}) {
  const o = { token: host.token, from: host.from };
  const { project } = expectStatus(await call('POST', API + '/api/qr/projects', { ...o, body: { name, assetCode: 'XLM', budget: String(pool * amount) } }), 200, 'create project');
  const { event } = expectStatus(
    await call('POST', API + '/api/qr/events', {
      ...o,
      body: {
        projectId: project.id,
        ...(timeZone
          ? localWindow(new Date(Date.now() + startsInMs), new Date(Date.now() + endsInMs), timeZone)
          : { startAt: new Date(Date.now() + startsInMs).toISOString(), endAt: new Date(Date.now() + endsInMs).toISOString() }),
        eventType,
        poolSize: pool,
        amount: String(amount),
        graceMinutes,
        redemptionDays,
        redemptionMode,
      },
    }),
    200,
    'create event',
  );
  const { codes } = expectStatus(await call('POST', API + '/api/qr/events/' + event.id + '/codes', { ...o, body: { count: tickets } }), 200, 'generate tickets');
  const funding = await fundingOf(host, project.id);
  let depositHash = null;
  if (fundXlm > 0) {
    depositHash = await pay(host.keypair, funding.deposit.destination, fundXlm, funding.deposit.memo);
    await postDeposit(host, project.id, depositHash);
  }
  if (activate) expectStatus(await call('POST', API + '/api/qr/projects/' + project.id + '/activate', o), 200, 'activate');
  return { projectId: project.id, eventId: event.id, codes, memo: funding.deposit.memo, destination: funding.deposit.destination, depositHash, name };
}

/** The wizard's local-time form: date and minute in the event's own time zone. */
function localWindow(start, end, timeZone) {
  const parts = (d) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
    return [p.year + '-' + p.month + '-' + p.day, p.hour + ':' + p.minute];
  };
  const [startDateLocal, startTimeLocal] = parts(start);
  const [endDateLocal, endTimeLocal] = parts(end);
  return { startDateLocal, startTimeLocal, endDateLocal, endTimeLocal, timeZone };
}

/** Moves this rig copy's business time (npm run rig:clock), e.g. '+2h' or 'reset'. */
export async function moveClock(arg) {
  const { execFileSync } = await import('node:child_process');
  execFileSync(process.execPath, ['scripts/rig/rig-clock.mjs', arg], { cwd: ROOT, env: process.env, stdio: 'pipe' });
  await sleep(400); // the clock re-reads its file at most every 250 ms
}

export async function postDeposit(host, projectId, txHash, expect = 200) {
  for (let i = 0; ; i++) {
    const res = await call('POST', API + '/api/qr/projects/' + projectId + '/deposits', { token: host.token, from: host.from, body: { txHash } });
    if (res.status === 404 && i < 20) {
      await sleep(250);
      continue;
    }
    if (expect !== null && res.status !== expect) throw new Error('record deposit: expected ' + expect + ', got ' + res.status + ' ' + (res.body?.error ?? ''));
    return res;
  }
}

export async function fundingOf(host, projectId) {
  return expectStatus(await call('GET', API + '/api/qr/projects/' + projectId + '/funding', { token: host.token, from: host.from }), 200, 'funding').funding;
}

/** funded = paid + reserved + available + excess + refunded, in stroops. */
export function identityHolds(f) {
  return BigInt(f.paidAtomic) + BigInt(f.reservedAtomic) + BigInt(f.availableAtomic) + BigInt(f.excessAtomic) + BigInt(f.refundedAtomic) === BigInt(f.fundedAtomic);
}

export const claim = (code, wallet, { api = API, from } = {}) => prepare('POST', api + '/api/qr/claim', { body: { code, wallet }, from });
export const saveSpot = (projectId, email, code, { api = API, from } = {}) => prepare('POST', api + '/api/qr/passes/issue', { body: { projectId, email, code }, from });

// ---------------------------------------------------------------- jobs (read only)

/** The QR payouts of one project, as the outbox holds them. */
export function payoutsOf(projectId) {
  return db().outbox.findMany({ where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: projectId } }, orderBy: { createdAt: 'asc' } });
}

/** Waits until the real payout worker has confirmed every payout of these projects (no job function is called). */
export async function waitForPayouts(projectIds, { timeoutMs = 180_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const jobs = await db().outbox.findMany({ where: { type: 'QR_PAYOUT', OR: projectIds.map((id) => ({ payload: { path: ['projectId'], equals: id } })) } });
    const open = jobs.filter((j) => !j.confirmedAt);
    if (!open.length) return jobs;
    if (open.some((j) => j.failedAt)) throw new Error(open.filter((j) => j.failedAt).length + ' payouts failed: ' + open.find((j) => j.failedAt).lastError);
    if (Date.now() > deadline) throw new Error(open.length + ' payouts still unconfirmed after ' + timeoutMs / 1000 + ' s');
    await sleep(500);
  }
}

// ---------------------------------------------------------------- mail

export async function messagesTo(to, subject) {
  const q = new URLSearchParams({ to, ...(subject ? { subject } : {}) });
  const res = await fetch(MAIL + '/api/messages?' + q);
  if (!res.ok) throw new Error('mail inbox answered HTTP ' + res.status);
  return (await res.json()).messages;
}

/** The claim-pass token from a captured email (kept in memory, never printed). */
export function passTokenOf(message) {
  const link = (message.links ?? []).find((l) => /\/claim-pass\/[0-9a-f]{64}/.test(l));
  if (!link) throw new Error('no claim-pass link in the message');
  return link.match(/\/claim-pass\/([0-9a-f]{64})/)[1];
}

export async function waitForMessages(to, count, { subject, timeoutMs = 30_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const list = await messagesTo(to, subject);
    if (list.length >= count) return list;
    if (Date.now() > deadline) throw new Error('expected ' + count + ' messages, found ' + list.length);
    await sleep(500);
  }
}

// ---------------------------------------------------------------- a second API process

/**
 * Starts another API process on port, with the copy's own settings (same
 * database, same keys), the way the rig starts its API. It runs no payout
 * worker: the rig's single worker stays the only one.
 */
export async function startApi(port) {
  const logDir = join(ROOT, 'test-results', 'reliability');
  mkdirSync(logDir, { recursive: true });
  const log = createWriteStream(join(logDir, 'api-' + port + '.log'), { flags: 'a', mode: 0o600 });
  const child = spawn(process.execPath, ['scripts/rig/with-sim-usdc.mjs', process.execPath, '--import', 'tsx', 'server/src/server.ts'], {
    cwd: ROOT,
    env: { ...process.env, ...settings, PORT: String(port) },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  const url = 'http://127.0.0.1:' + port;
  const deadline = Date.now() + 90_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error('second API exited with ' + child.exitCode + ' (see test-results/reliability/api-' + port + '.log)');
    try {
      const res = await fetch(url + '/api/health');
      if (res.status === 200 || res.status === 503) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error('second API did not answer within 90 s');
    await sleep(300);
  }
  return {
    url,
    child,
    async stop() {
      if (child.exitCode !== null) return;
      const exited = new Promise((resolve) => child.once('exit', resolve));
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        /* gone */
      }
      const timer = setTimeout(() => {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* gone */
        }
      }, 8000);
      await exited;
      clearTimeout(timer);
    },
  };
}

/** A free TCP port above 28000 on loopback. */
export async function freePort(start = 28100) {
  const net = await import('node:net');
  for (let port = start; port < start + 500; port++) {
    const free = await new Promise((resolve) => {
      const srv = net.createServer().once('error', () => resolve(false)).once('listening', () => srv.close(() => resolve(true)));
      srv.listen(port, '0.0.0.0');
    });
    if (free) return port;
  }
  throw new Error('no free port');
}
