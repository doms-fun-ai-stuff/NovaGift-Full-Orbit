import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ROOT, keepsakePorts, rigPorts } from './lib/config.mjs';
import { processTable } from './lib/processes.mjs';
import { TEST_OFFSETS } from './lib/test-offsets.mjs';
import { startSimHorizon } from './sim-horizon.mjs';

const run = promisify(execFile);
const header = 'x-novagift-sender';
const preload = './scripts/rig/sim-sender.mjs?sender=api';
const client = `
  import http, { get, request } from 'node:http';
  const url = new URL(process.env.DESTINATION);
  const done = res => res.resume();
  await fetch(new Request(url, { headers: { 'x-keep': 'yes' } }));
  await fetch(url, { headers: [['x-keep', 'yes']] });
  http.get(url, { headers: { 'x-keep': 'yes' } }, done);
  request({ hostname: url.hostname, port: url.port, headers: { 'x-keep': 'yes' } }, done).end();
  get(url.href, done);
`;

async function receiver(t) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.headers);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { seen, url: 'http://127.0.0.1:' + server.address().port };
}

test('preload marks global fetch, Request and Node http only at the sim origin in sim mode', async t => {
  const sim = await receiver(t);
  const elsewhere = await receiver(t);
  const send = (destination, horizon = sim.url, mode = 'sim') =>
    run(process.execPath, ['--import', preload, '--input-type=module', '-e', client], {
      cwd: ROOT, env: { DESTINATION: destination, RIG_MODE: mode, HORIZON_URL: horizon },
    });
  await send(sim.url);
  assert.equal(sim.seen.length, 5);
  assert.ok(sim.seen.every(h => h[header] === 'api'));
  assert.equal(sim.seen.filter(h => h['x-keep'] === 'yes').length, 4);
  await send(elsewhere.url);
  await send(elsewhere.url, elsewhere.url, 'testnet');
  await send(elsewhere.url, 'invalid');
  await send(elsewhere.url, 'http://example.invalid');
  assert.equal(elsewhere.seen.length, 20);
  assert.ok(elsewhere.seen.every(h => !(header in h)));
});

// The simulator's port is drawn from those more than 100 from every port that another test file holds beside this one, and
// from the ports that the system gives out by itself (32768 and up on Linux).
const held = Object.values(TEST_OFFSETS).flatMap(([first, last = first]) =>
  Array.from({ length: last - first + 1 }, (_, i) => Object.values(keepsakePorts(first + i, true))).flat());
const offsets = Array.from({ length: 32667 - rigPorts(0).sim }, (_, i) => i + 1)
  .filter(offset => held.every(port => Math.abs(port - rigPorts(offset).sim) > 100));

async function start(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ng-count-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (let i = 0; i < 10; i++) {
    const offset = offsets[Math.floor(Math.random() * offsets.length)];
    try {
      const sim = await startSimHorizon({ port: rigPorts(offset).sim, stateFile: join(dir, 'ledger.json') });
      let stopped;
      const close = () => stopped ??= sim.close();
      t.after(close);
      return { dir, offset, url: sim.url, close };
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  throw Error('no free simulator port');
}

test('two real sim launch commands mark their own reads and controls do not count', async t => {
  const { url, offset } = await start(t);
  const rows = processTable('sim', rigPorts(offset));
  for (const row of processTable('testnet', rigPorts(offset))) assert.doesNotMatch(row.command.join(' '), /sim-sender/);
  assert.match(rows.find(row => row.name === 'sched').command.join(' '), /sender=scheduler/);
  await Promise.all(['api', 'worker'].map(name => {
    const command = rows.find(row => row.name === name).command.slice(0, -1);
    return run(command[0], [...command.slice(1), '--input-type=module', '-e', client], {
      cwd: ROOT, env: { RIG_MODE: 'sim', HORIZON_URL: url, SIM_ASSETS_URL: url + '/__sim/assets', DESTINATION: url },
    });
  }));
  await fetch(url + '/friendbot');
  await fetch(url + '/accounts/missing', { headers: { Origin: url } });
  const endpoint = url + '/__sim/requests';
  const read = async () => (await fetch(endpoint)).json();
  const result = await read();
  assert.equal(result.total.requests, 11);
  assert.equal(result.bySender.api.byKind.root, 5);
  assert.equal(result.bySender.worker.byKind.root, 5);
  assert.equal(result.bySender.browser.byKind.account, 1);
  assert.equal((await fetch(endpoint, { method: 'POST', body: '{"reset":false}' })).status, 400);
  assert.deepEqual(await read(), result);
  assert.equal((await fetch(endpoint, { method: 'POST', body: '{"reset":true}' })).status, 200);
  assert.equal((await read()).total.requests, 0);
});

test('offset report shows both allowances, writes JSON, resets and fails only when unreachable', async t => {
  const { url, offset, dir, close } = await start(t);
  const report = (...args) => run(process.execPath, [join(ROOT, 'scripts/rehearsal/read-count.mjs'), ...args], {
    cwd: dir, env: { RIG_PORT_OFFSET: String(offset) },
  });
  await fetch(url + '/fee_stats');
  const { stdout } = await report('--json');
  for (const text of ['3,600', '1,500', 'Docker', 'scheduler', 'total']) assert.ok(stdout.includes(text), text);
  const json = JSON.parse(await readFile(join(dir, 'test-results/read-count.json'), 'utf8'));
  assert.equal(json.total.byKind.fee, 1);
  await report('--reset');
  assert.equal((await (await fetch(url + '/__sim/requests')).json()).total.requests, 0);
  await close();
  await assert.rejects(report(), { code: 1 });
});

test('the report shows even a one-request overage and still exits successfully', async () => {
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', `
    import { requestCounter } from './scripts/rig/lib/sim-requests.mjs';
    const counter = requestCounter(() => 0);
    for (let i = 0; i < 3601; i++) counter.record('GET', [], {});
    globalThis.fetch = async () => Response.json(counter.snapshot());
    await import('./scripts/rehearsal/read-count.mjs');
  `], { cwd: ROOT });
  assert.match(stdout, /^total\s+3,601\s+.*100\.03%\s+240\.07%$/m);
});
