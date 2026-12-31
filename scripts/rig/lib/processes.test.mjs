import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { KEEPSAKE_LEDGER_KIND, rigPorts } from './config.mjs';
import { childDebugProblem, processTable, spawnChildren, stopGroup } from './processes.mjs';

const web = (origin) => processTable('sim', rigPorts(0), origin).find((row) => row.name === 'web');

test('the web app listens on loopback unless a public origin is set', () => {
  assert.deepEqual(web(null).command.slice(-5), ['--host', '127.0.0.1', '--port', '25173', '--strictPort']);  assert.deepEqual(web('http://192.168.1.20:25173').command.slice(-5), ['--host', '0.0.0.0', '--port', '25173', '--strictPort']);
  assert.match(web('http://192.168.1.20:25173').marker, /--host 0\.0\.0\.0 --port 25173 /);
});

test('no key may be handed on while Node prints what a started program is given: since it began, or by NODE_DEBUG as Node reads it', () => {
  const problem = {
    code: 'keys_debug_output',
    sentence: "Node's own debugging output about started programs is on (NODE_DEBUG). It prints everything that a started program is given, " +
      'keys included, so no key is handed on while it is on. Nothing was started. ' +
      'Unset NODE_DEBUG and start again (for a start inside tmux also there: tmux set-environment -gu NODE_DEBUG).',
  };
  for (const NODE_DEBUG of ['child_process', 'CHILD_PROCESS', 'http,child_process', 'child*', '*process', '*']) {
    assert.deepEqual(childDebugProblem({ NODE_DEBUG }, false), problem, NODE_DEBUG);
  }
  for (const NODE_DEBUG of [undefined, '', 'http', 'child', 'child.process', 'http,net', 'child_process_other', '(', '[a']) {
    assert.equal(childDebugProblem({ NODE_DEBUG }, false), null, String(NODE_DEBUG));
  }
  assert.deepEqual(childDebugProblem({}, true), problem, 'on since this process began, whatever its environment says now');
});

test('testnet mode runs no simulated Horizon', () => {
  assert.deepEqual(processTable('testnet', rigPorts(0)).map((row) => row.name), ['mail', 'api', 'worker', 'sched', 'web']);
  assert.equal(processTable('sim', rigPorts(0))[0].name, 'sim');
});

test('sim server processes start once the sim publishes its USDC issuer; Testnet ones start directly', () => {
  const servers = (mode) => processTable(mode, rigPorts(0)).filter((r) => ['api', 'worker', 'sched'].includes(r.name));
  assert.equal(servers('sim').length, 3);
  for (const row of servers('sim')) {
    assert.equal(row.command[1], 'scripts/rig/with-sim-usdc.mjs', row.name);
    // rig:down still recognises the recorded pid by its marker.
    assert.ok(row.command.join(' ').includes(row.marker), row.name);
  }
  for (const row of servers('testnet')) assert.ok(!row.command.includes('scripts/rig/with-sim-usdc.mjs'), row.name);
});

test('without a port for the keepsake\'s stand-in ledger the rig runs what it always ran, in both modes', () => {
  const names = (mode, ports) => processTable(mode, ports).map((row) => row.name);
  const usual = ['sim', 'mail', 'api', 'worker', 'sched', 'web'];
  assert.deepEqual(names('sim', rigPorts(0)), usual);
  assert.deepEqual(names('testnet', rigPorts(0)), usual.slice(1));
  // Anything but a whole port number is no port, a number written as text included.
  for (const nftSim of [undefined, null, false, 0, -1, 24090.5, 65536, NaN, '', '24090']) {
    assert.deepEqual(names('sim', { ...rigPorts(0), nftSim }), usual, String(nftSim));
    assert.deepEqual(names('testnet', { ...rigPorts(0), nftSim }), usual.slice(1), String(nftSim));
  }
});

test('with a port for it, a simulated rig runs the keepsake\'s stand-in ledger, before the API, and changes nothing else', () => {
  const ports = { ...rigPorts(0), nftSim: 24090 };
  const rows = processTable('sim', ports);
  assert.deepEqual(rows.map((row) => row.name), ['sim', 'mail', 'nft-sim', 'api', 'worker', 'sched', 'web']);
  const row = rows.find(({ name }) => name === 'nft-sim');
  assert.equal(row.marker, 'scripts/pass-nft/sim-ledger.mjs');
  assert.deepEqual(row.command, [process.execPath, 'scripts/pass-nft/sim-ledger.mjs']);
  assert.equal(row.port, 24090);
  // The identity of a role is made anew for every table, so the other rows are compared by what they start and where.
  const started = (table) => table.map(({ name, marker, command, port }) => ({ name, marker, command, port }));
  assert.deepEqual(started(rows.filter(({ name }) => name !== 'nft-sim')), started(processTable('sim', rigPorts(0))));
});

test('with the same port, a Testnet rig runs the relay to the real ledger instead of the stand-in, before the API, and changes nothing else', () => {
  const rows = processTable('testnet', { ...rigPorts(0), nftSim: 24090 });
  assert.deepEqual(rows.map((row) => row.name), ['mail', 'nft-relay', 'api', 'worker', 'sched', 'web']);
  const row = rows.find(({ name }) => name === 'nft-relay');
  assert.deepEqual([row.marker, row.command, row.port], ['scripts/pass-nft/judge-relay.mjs', [process.execPath, 'scripts/pass-nft/judge-relay.mjs'], 24090]);
  // A stand-in that answers on that port is not the relay.
  assert.equal(row.identity.matches({ status: 200, json: { ok: true, simulated: true, kind: KEEPSAKE_LEDGER_KIND } }), false);
  const started = (table) => table.map(({ name, marker, command, port }) => ({ name, marker, command, port }));
  assert.deepEqual(started(rows.filter(({ name }) => name !== 'nft-relay')), started(processTable('testnet', rigPorts(0))));
});

test('the stand-in ledger is known by its own health answer and by no other', () => {
  const { path, matches } = processTable('sim', { ...rigPorts(0), nftSim: 24090 }).find((row) => row.name === 'nft-sim').identity;
  assert.equal(path, '/health');
  // What scripts/pass-nft/sim-ledger.mjs answers: the first three in every answer, the last two in this one.
  const every = { simulated: true, latestLedger: 7, latestLedgerCloseTime: 1_800_000_000 };
  const answer = { ...every, ok: true, kind: KEEPSAKE_LEDGER_KIND };
  assert.equal(matches({ status: 200, json: answer }), true);
  // Another program that is well and simulated: it names no kind, or another one.
  assert.equal(matches({ status: 200, json: { ...every, ok: true } }), false);
  for (const kind of ['another-stand-in', KEEPSAKE_LEDGER_KIND + '-2', '', null, true]) assert.equal(matches({ status: 200, json: { ...answer, kind } }), false, String(kind));
  // The right kind alone is not enough: it must be well, and simulated.
  assert.equal(matches({ status: 200, json: { ...answer, ok: false } }), false);
  assert.equal(matches({ status: 200, json: { ...answer, simulated: false } }), false);
  // The simulated Horizon, a refusal of the stand-in, and something that is not JSON.
  assert.equal(matches({ status: 200, json: { ok: true, role: 'sim-horizon' } }), false);
  assert.equal(matches({ status: 404, json: { ...every, error: 'not_found' } }), false);
  assert.equal(matches({ status: 200, json: null }), false);
});

test('a row with a list is started with the names on it and nothing else, also of what is its own; a row without one gets everything, and of all rows only the relay to the real ledger has a list', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-row-env-'));
  try {
    // Each process says which names it finds in its environment, and stays a moment so that its line is read before it ends.
    const command = [process.execPath, '-e', "console.log(Object.keys(process.env).sort().join(' ')); setTimeout(() => {}, 100)"];
    const rows = [
      { name: 'listed', command, takes: ['PATH', 'ITS_OWN', 'NOT_THERE'], extraEnv: { ITS_OWN: 'a', NOT_LISTED: 'b' } },
      { name: 'other', command, extraEnv: { ITS_OWN: 'a' } },
    ];
    const started = spawnChildren(rows, { PATH: '/usr/bin', OF_THE_COPY: 'c' }, { logDir: dir, quiet: true });
    const found = await Promise.all(started.map(({ child }) => new Promise((done) => {
      let said = '';
      child.stdout.on('data', (chunk) => { said += chunk; });
      child.on('close', () => done(said.trim().split(' ')));
    })));
    assert.deepEqual(found, [['ITS_OWN', 'PATH'], ['ITS_OWN', 'OF_THE_COPY', 'PATH']]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const listed = (mode) => processTable(mode, { ...rigPorts(0), nftSim: 24090 }).filter(({ takes }) => takes).map(({ name }) => name);
  assert.deepEqual([listed('sim'), listed('testnet')], [[], ['nft-relay']]);
});

test('what a child of a process still says when that process has ended goes to its log', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-late-'));
  // The process starts a child that shares its output, and ends. The child says what this test tells it, and ends with the
  // line (a socket in the folder) that it holds to this test.
  const child = `const line = require('node:net').connect(process.argv[1]); line.pipe(process.stdout); line.on('close', () => process.exit()).on('error', () => process.exit());`;
  const leader = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}, process.argv[1]], { stdio: 'inherit' }).on('spawn', () => process.exit());`;
  const lines = [];
  const server = createServer((socket) => lines.push(socket));
  try {
    await once(server.listen(join(dir, 'line')), 'listening');
    const joined = once(server, 'connection');
    let hasEnded;
    const ended = new Promise((done) => { hasEnded = done; });
    const [entry] = spawnChildren([{ name: 'leader', command: [process.execPath, '-e', leader, join(dir, 'line')] }], { PATH: '' }, {
      logDir: dir,
      quiet: true,
      onExit: ({ child: { stdout } }) => {
        stdout.emit('data', 'said at that moment\n'); // as a line that is read together with the news of the end
        hasEnded();
      },
    });
    const [[line]] = await Promise.all([joined, ended]);
    const closed = once(entry.child, 'close');
    line.end('said after the end\n');
    await closed;
    const log = join(dir, 'leader.log');
    for (let i = 0; i < 200 && !(existsSync(log) && readFileSync(log, 'utf8').includes('after')); i += 1) await pause(20); // it is written in its own time
    assert.equal(readFileSync(log, 'utf8'), 'said at that moment\nsaid after the end\n');
  } finally {
    for (const line of lines) line.destroy();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a group is told to stop, and ended if it does not; once another process has its pid, it gets no signal', async () => {
  /** A process whose start is read from the list, one look after another; the last one stays. Null: it has ended. */
  const stop = async (...starts) => {
    const sent = [];
    const read = () => {
      const start = starts.length > 1 ? starts.shift() : starts[0];
      return start === null ? null : { start };
    };
    const kill = (target, signal) => {
      if (signal === 0) return; // the question whether anything has this pid: something always has
      sent.push([target, signal]);
    };
    await stopGroup(4242, 0, { read, kill });
    return sent;
  };
  assert.deepEqual(await stop('1@boot'), [[-4242, 'SIGTERM'], [-4242, 'SIGKILL']]);
  assert.deepEqual(await stop('1@boot', '1@boot', '2@boot'), [[-4242, 'SIGTERM']], 'given out again before the last signal');
  assert.deepEqual(await stop('1@boot', '2@boot'), [], 'given out again before the first');
  assert.deepEqual(await stop(null), [[-4242, 'SIGTERM'], [-4242, 'SIGKILL']], 'where no start can be read it is as it was');
});

test('the group of a child that has ended already is told to stop once, as its helpers can still be there, and nothing more', async () => {
  const sent = [];
  const kill = (target, signal) => sent.push([target, signal]);
  await stopGroup(4242, 0, { read: () => null, kill, exited: () => true });
  assert.deepEqual(sent, [[-4242, 'SIGTERM']]);
});

test('once Node reports the exit during the wait, even the question whether the pid is live stops', async () => {
  const sent = [];
  let exited = false;
  const kill = (target, signal) => {
    if (signal !== 0 || exited) sent.push([target, signal]);
  };
  const stopping = stopGroup(4242, 50, { read: () => null, kill, exited: () => exited });
  exited = true;
  await stopping;
  assert.deepEqual(sent, [[-4242, 'SIGTERM']]);
});

test('a child that does not end gets SIGTERM once and SIGKILL after the wait', async () => {
  const sent = [];
  const kill = (target, signal) => {
    if (signal !== 0) sent.push({ target, signal, at: performance.now() });
  };
  await stopGroup(4242, 250, { read: () => null, kill, exited: () => false });
  assert.deepEqual(sent.map(({ target, signal }) => [target, signal]), [[-4242, 'SIGTERM'], [-4242, 'SIGKILL']]);
  assert.ok(sent[1].at - sent[0].at >= 249, 'the whole wait lies between them'); // longer than one pause of the loop, 100 ms
});
