// A rehearsal copy is private: nothing the rig starts may listen where another machine can reach it. Three things are
// checked here without starting a rig: the check itself, the doctor and launcher that act on it, and the address the
// real API and payout worker ask for when they start.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { checkContext, runOfflineChecks } from './checks.mjs';
import { ROOT, rigPorts } from './config.mjs';
import { composeEnv } from './envfile.mjs';
import { assertLoopbackOnly } from './launcher.mjs';
import { exposureProblems, parseListeners, readListeners, rigListeners } from './listeners.mjs';
import { processTable } from './processes.mjs';
import { TEST_OFFSETS } from './test-offsets.mjs';

const [OFFSET] = TEST_OFFSETS['lib/listeners.test.mjs'];
const PORTS = { api: 28089, worker: 28091, web: 29262 };
const at = (address, port, group = null) => ({ address, port, group });

// The doctor's checks ask docker and tmux by their names. Here both names lead to stand-ins that note each question and
// answer it with a failure, as when neither is there: other rigs of this user may live in the real ones meanwhile.
const tools = mkdtempSync(join(tmpdir(), 'rig-listen-tools-'));
after(() => rmSync(tools, { recursive: true, force: true }));
const asked = join(tools, 'asked');
for (const name of ['docker', 'tmux']) {
  writeFileSync(join(tools, name), `#!/bin/sh\necho "${name} $*" >> "${asked}"\nexit 1\n`);
  chmodSync(join(tools, name), 0o700);
}

/** runOfflineChecks with the stand-ins' folder as the whole PATH, so that a missing stand-in leads to nothing and never to the real program. */
async function offlineChecks(ctx) {
  const { PATH } = process.env;
  process.env.PATH = tools;
  try {
    return await runOfflineChecks(ctx);
  } finally {
    process.env.PATH = PATH;
  }
}

test('the kernel table is read as written: listening rows only, IPv4 and IPv6 addresses', () => {
  const row = (local, state, inode) => `   0: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0 100 0 0 10 0`;
  assert.deepEqual(parseListeners(['  sl  local_address ...', row('0100007F:6DB9', '0A', 7), row('00000000:6DB9', '0A', 8), row('5EF41DAC:6DB9', '0A', 9), row('0100007F:6DB9', '01', 10), ''].join('\n')), [
    { address: '127.0.0.1', port: 28089, inode: '7' }, { address: '0.0.0.0', port: 28089, inode: '8' }, { address: '172.29.244.94', port: 28089, inode: '9' },
  ]);
  assert.deepEqual(parseListeners(['header', row('00000000000000000000000000000000:6DB9', '0A', 1), row('00000000000000000000000001000000:6DB9', '0A', 2)].join('\n')).map((l) => l.address), ['::', '::1']);
});

test('a listener of this process is found with its address and process group', { skip: process.platform !== 'linux' }, async () => {
  const server = createServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  try {
    const { port } = server.address();
    const group = Number(spawnSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).stdout);
    assert.deepEqual(readListeners().filter((l) => l.port === port), [{ address: '127.0.0.1', port, group }]);
  } finally {
    server.close();
  }
});

test('every address but 127.0.0.1 and ::1 is a problem, on any port a rig process opens; other programs are not ours', () => {
  const problems = (listeners, options) => exposureProblems(rigListeners(listeners, PORTS), options).map((p) => p.split(',')[0]);
  assert.deepEqual(problems([at('127.0.0.1', 28089, 1), at('::1', 28091, 2), at('127.0.0.1', 29262, 3), at('0.0.0.0', 9999, 4), at('::', 6333)]), []);
  for (const address of ['::', '0.0.0.0', '172.29.244.94', 'fe80::1']) assert.deepEqual(problems([at(address, 28089, 1)]), [`api listens on ${address} port 28089`]);
  // An extra port (a debugger, say) counts too: it belongs to the same process group.
  assert.deepEqual(problems([at('127.0.0.1', 28091, 2), at('0.0.0.0', 9229, 2)]), ['worker listens on 0.0.0.0 port 9229']);
  // A public origin opens the web app's own port and nothing else.
  const open = [at('0.0.0.0', 29262, 3), at('0.0.0.0', 24678, 3), at('::', 28089, 1)];
  assert.deepEqual(problems(open, { publicWeb: true }), ['web listens on 0.0.0.0 port 24678', 'api listens on :: port 28089']);
  assert.equal(problems(open).length, 3);
});

test('the doctor\'s checks in this file ask the stand-ins for docker and tmux, and neither of the real ones', async () => {
  rmSync(asked, { force: true });
  const before = process.env.PATH;
  await offlineChecks(checkContext('sim', OFFSET));
  const questions = readFileSync(asked, 'utf8').trim().split('\n').map((line) => line.split(' ').slice(0, 3).join(' '));
  assert.deepEqual([...new Set(questions)], ['docker info --format', 'docker container inspect', 'docker volume inspect', 'tmux has-session -t']);
  assert.equal(process.env.PATH, before, 'and what else runs here finds its programs again');
});

test('the doctor fails, and the launcher refuses, when a rig port is open to other machines', async () => {
  const ports = rigPorts(OFFSET);
  const rowsFor = async (listeners, env = {}) => {
    const ctx = checkContext('sim', OFFSET);
    ctx.env = { ...composeEnv('sim', OFFSET), ...env };
    ctx.readListeners = () => listeners;
    return (await offlineChecks(ctx)).filter((r) => r.id === 'listeners');
  };
  const good = [at('127.0.0.1', ports.api, 1), at('127.0.0.1', ports.worker, 2), at('127.0.0.1', ports.scheduler, 3)];
  const bad = [at('::', ports.api, 1), ...good.slice(1)];
  const phone = [...good, at('0.0.0.0', ports.web, 4)];
  const origin = 'http://192.168.1.20:25173';
  assert.deepEqual((await rowsFor(good)).map((r) => [r.status, r.detail]), [['PASS', `loopback only: api ${ports.api}, worker ${ports.worker}, sched ${ports.scheduler}`]]);
  assert.deepEqual((await rowsFor(bad)).map((r) => [r.status, r.detail.split(',')[0]]), [['FAIL', `api listens on :: port ${ports.api}`]]);
  assert.deepEqual((await rowsFor([])).map((r) => r.status), ['SKIP']);
  assert.deepEqual((await rowsFor(null)).map((r) => r.status), ['WARN']);
  assert.deepEqual((await rowsFor(phone)).map((r) => r.status), ['FAIL']);
  assert.deepEqual((await rowsFor(phone, { RIG_PUBLIC_ORIGIN: origin })).map((r) => r.status), ['PASS']);

  const rows = processTable('sim', ports);
  assert.doesNotThrow(() => assertLoopbackOnly(rows, null, good));
  assert.throws(() => assertLoopbackOnly(rows, null, bad), new RegExp(`^Error: api listens on :: port ${ports.api}`));
  assert.throws(() => assertLoopbackOnly(rows, null, phone), /web listens on 0\.0\.0\.0/);
  assert.doesNotThrow(() => assertLoopbackOnly(rows, origin, phone));
});

test('the keepsake\'s ledger, and in Testnet mode the relay to it, is looked at like every other process, in a copy that runs it', async () => {
  const port = 24090 + OFFSET;
  for (const [mode, name] of [['sim', 'nft-sim'], ['testnet', 'nft-relay']]) {
    const rowsFor = async (address, keepsake) => {
      const ctx = checkContext(mode, OFFSET, { keepsake });
      ctx.env = composeEnv(mode, OFFSET);
      ctx.readListeners = () => [at('127.0.0.1', rigPorts(OFFSET).api, 1), at(address, port, 2)];
      const rows = await offlineChecks(ctx);
      return [rows.find((r) => r.id === `port-${name}`)?.detail, ...rows.filter((r) => r.id === 'listeners').map((r) => `${r.status} ${r.detail.split(',')[0]}`)];
    };
    assert.deepEqual(await rowsFor('127.0.0.1', true), [`${port} free`, `PASS loopback only: api ${rigPorts(OFFSET).api}`], mode);
    assert.deepEqual(await rowsFor('0.0.0.0', true), [`${port} free`, `FAIL ${name} listens on 0.0.0.0 port ${port}`], mode);
    // A copy without it asks nothing about that port: another program there is not this rig's.
    assert.deepEqual(await rowsFor('0.0.0.0', false), [undefined, `PASS loopback only: api ${rigPorts(OFFSET).api}`], mode);
  }
});

/**
 * Loaded before the real server file: a database client that answers everything with an empty list, and a listen() that
 * reports the address it was asked for and ends the process, so this test needs no database and opens no port.
 */
const STAND_INS = `
import net from 'node:net';
import { createRequire } from 'node:module';
const answer = () => new Proxy(function () {}, { get: (_, name) => (name === 'then' ? undefined : answer()), apply: () => Promise.resolve([]) });
createRequire(${JSON.stringify(join(ROOT, 'server/src/server.ts'))})('@prisma/client').PrismaClient = function () { return answer(); };
net.Server.prototype.listen = function (first, second) {
  const { port, host } = typeof first === 'object' ? first : { port: first, host: typeof second === 'string' ? second : undefined };
  if (port === undefined) return this;
  process.stdout.write('LISTEN ' + JSON.stringify({ port: Number(port), host: host ?? null }) + '\\n', () => process.exit(0));
  return this;
};
`;

test('the API and the payout worker listen where LISTEN_HOST says: loopback in the rig, every interface when unset', { timeout: 240_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-listen-'));
  const standIns = join(dir, 'stand-ins.mjs');
  writeFileSync(standIns, STAND_INS);
  // These cases are about LISTEN_HOST alone. RIG_LOOPBACK_ONLY=1 asks a simulated copy's API and worker for loopback by
  // itself, and composeEnv copies it from the launching shell into the settings: neither reaches the processes started here.
  const { LISTEN_HOST: _shell, RIG_LOOPBACK_ONLY: _asked, ...shell } = process.env;
  const { LISTEN_HOST, RIG_LOOPBACK_ONLY: _copied, ...others } = composeEnv('sim', OFFSET);
  const start = (entry, setting) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx', '--import', standIns, entry], { cwd: ROOT, env: { ...shell, ...others, ...setting }, encoding: 'utf8', timeout: 60_000 });
    const asked = /^LISTEN (.*)$/m.exec(stdout);
    return { status, asked: asked && JSON.parse(asked[1]), output: stdout + stderr };
  };
  try {
    assert.equal(LISTEN_HOST, '127.0.0.1');
    assert.equal(composeEnv('testnet', OFFSET).LISTEN_HOST, '127.0.0.1');
    for (const [entry, port] of [['server/src/server.ts', rigPorts(OFFSET).api], ['server/src/jobs/outbox.ts', rigPorts(OFFSET).worker]]) {
      assert.deepEqual(start(entry, { LISTEN_HOST }).asked, { port, host: '127.0.0.1' }, entry);
      for (const setting of [{}, { LISTEN_HOST: '' }]) assert.deepEqual(start(entry, setting).asked, { port, host: null }, `${entry} ${JSON.stringify(setting)}`);
      const typo = start(entry, { LISTEN_HOST: '127.0.0' });
      assert.deepEqual([typo.asked, typo.status === 0], [null, false], `${entry} does not start with a mistyped address`);
      assert.match(typo.output, /LISTEN_HOST must be an IP address/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
