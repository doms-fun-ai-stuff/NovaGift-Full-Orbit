// rig:down signals a recorded pid only while the live process is provably the recorded one. Every process here is a folder in
// a made-up /proc, and every signal is only written down, but for the last test, which stops a process that it started itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { groupMembers, pidExists, readProcess } from './proc.mjs';
import { stopRecorded } from './stop-recorded.mjs';

const BOOT = '1b0c5e2e-0000-4000-8000-000000000001';
const at = (ticks, boot = BOOT) => `${ticks}@${boot}`;
const LAUNCHER = 900;
const NODE = '/usr/bin/node';

/** A machine: this checkout, another one, and a /proc that says what the test puts there. */
function machine(t, { boot = BOOT } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rig-stop-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [proc, root, other] = ['proc', 'checkout', 'checkout-of-another'].map((name) => join(dir, name));
  for (const folder of [join(root, 'scripts/rig'), join(root, 'below/scripts/rig'), join(other, 'scripts/rig'), join(proc, 'sys/kernel/random')]) mkdirSync(folder, { recursive: true });
  for (const checkout of [root, other]) writeFileSync(join(checkout, 'scripts/rig/up.mjs'), '');
  if (boot) writeFileSync(join(proc, 'sys/kernel/random/boot_id'), boot + '\n');
  const signals = [];
  const end = (pid) => rmSync(join(proc, String(pid)), { recursive: true, force: true });
  /** The kernel's own forms. The name holds a bracket and a space, as a program may call itself. */
  function run(pid, { ticks = 1000, group = pid, folder = root, words = [NODE, 'server/src/server.ts'], state = 'S' } = {}) {
    end(pid);
    mkdirSync(join(proc, String(pid)));
    writeFileSync(join(proc, String(pid), 'stat'), `${pid} (a) node (b)) ${state} 1 ${group} ${group} 0 -1 4194304 ${'0 '.repeat(12)}${ticks} 3350528 432\n`);
    writeFileSync(join(proc, String(pid), 'cmdline'), words.map((word) => word + '\0').join(''));
    symlinkSync(folder, join(proc, String(pid), 'cwd'));
  }
  /** What the test's processes do when they are told something: nothing, unless a test says more. */
  let then = () => {};
  const machineOf = {
    dir, proc, root, other, signals, run, end,
    told: (what) => { then = what; },
    stop: (state, more = {}) =>
      stopRecorded(state, 'sim', 7, { root, proc, launcherMs: 60, graceMs: 60, lastMs: 40, endingMs: 60, stepMs: 5, exists: () => assert.fail('only a system without /proc is asked for a pid alone'), kill: (target, signal) => { signals.push([target, signal]); then(target, signal); }, ...more }),
  };
  return machineOf;
}

const row = (name, pid, more = {}) => ({ name, pid, start: at(1000), group: pid, marker: 'server/src/server.ts', port: 24007, ...more });
const record = ({ root }, processes, more = {}) => ({ mode: 'sim', offset: 7, root, manager: 'children', launcherPid: LAUNCHER, launcherStart: at(500), startedAt: 'a', processes, ...more });
const launch = ({ run }, more = {}) => run(LAUNCHER, { ticks: 500, words: [NODE, 'scripts/rig/up.mjs', '--mode', 'sim'], ...more });
const nothing = { stopped: [], unproven: [], over: true };

test('the recorded launcher is told to stop, and once it has stopped its children nothing else gets a signal', async (t) => {
  const here = machine(t);
  launch(here);
  for (const pid of [901, 902]) here.run(pid);
  here.told(() => [LAUNCHER, 901, 902].forEach(here.end));
  assert.deepEqual(await here.stop(record(here, [row('api', 901), row('worker', 902)])), { stopped: ['api', 'worker'], unproven: [], over: true });
  assert.deepEqual(here.signals, [[LAUNCHER, 'SIGTERM']]);
});

test('without its launcher, each recorded process is told by its group, with the helpers it started; one that does not end is ended', async (t) => {
  const here = machine(t);
  for (const pid of [901, 902]) here.run(pid);
  here.run(911, { ticks: 1200, group: 901, words: ['/elsewhere/node_modules/esbuild/bin/esbuild', '--service'] });
  here.told((target, signal) => {
    if (target === -901) [901, 911].forEach(here.end);
    if (target === -902 && signal === 'SIGKILL') here.end(902);
  });
  assert.deepEqual(await here.stop(record(here, [row('api', 901), row('worker', 902), row('sched', 903)])), { stopped: ['api', 'worker'], unproven: [], over: true });
  assert.deepEqual(here.signals.sort(), [[-901, 'SIGTERM'], [-902, 'SIGTERM'], [-902, 'SIGKILL']].sort());
});

test('a pid that was given out again is not signalled, whatever runs there now, and is named; the record has nothing more to say', async (t) => {
  // The same command line in the same checkout: only its start tells it from the recorded one.
  for (const make of [(here) => here.run(901, { ticks: 1001 }), (here) => here.run(901, { ticks: 7, folder: here.other, words: ['vim', 'server/src/server.ts'] })]) {
    const here = machine(t);
    make(here);
    launch(here, { ticks: 501 });
    const { stopped, unproven, over } = await here.stop(record(here, [row('api', 901)]));
    assert.deepEqual([stopped, over, here.signals], [[], true, []]);
    assert.deepEqual(unproven, [
      'Not stopped: pid 900, recorded as the launcher: that process has ended, and its number belongs to another program now.',
      'Not stopped: pid 901, recorded as api: that process has ended, and its number belongs to another program now.',
    ]);
  }
});

test('a pid that is given out again between the first signal and the last gets no second one', async (t) => {
  const here = machine(t);
  here.run(901);
  here.told(() => here.run(901, { ticks: 2000 }));
  assert.deepEqual(await here.stop(record(here, [row('api', 901)])), { stopped: ['api'], unproven: [], over: true });
  assert.deepEqual(here.signals, [[-901, 'SIGTERM']]);
});

test('after a restart of the machine nothing of the record can run: the same pid and the same ticks are another process, and nobody has to look', async (t) => {
  const here = machine(t);
  launch(here);
  here.run(901);
  const before = '1b0c5e2e-0000-4000-8000-000000000000';
  assert.deepEqual(await here.stop(record(here, [row('api', 901, { start: at(1000, before) })], { launcherStart: at(500, before) })), nothing);
  assert.deepEqual(here.signals, []);
});

test('a process that does not run in this checkout is left alone and named: another checkout\'s, one below this folder, and one whose folder cannot be read', async (t) => {
  for (const folder of [(here) => here.other, (here) => join(here.root, 'below'), (here) => here.root + ' (deleted)']) {
    const here = machine(t);
    here.run(901, { folder: folder(here) });
    launch(here, { folder: here.other });
    assert.deepEqual(await here.stop(record(here, [row('api', 901)])), {
      stopped: [], over: false,
      unproven: ['Not stopped: pid 900, recorded as the launcher: it does not run in this checkout.', 'Not stopped: pid 901, recorded as api: it does not run in this checkout.'],
    });
    assert.deepEqual(here.signals, []);
  }
});

test('a launcher that was started from another folder is known by its script, and another checkout\'s script of the same name is not', async (t) => {
  const here = machine(t);
  launch(here, { folder: here.dir, words: [NODE, 'checkout/scripts/rig/up.mjs'] });
  here.told(() => here.end(LAUNCHER));
  assert.deepEqual(await here.stop(record(here, [])), nothing);
  assert.deepEqual(here.signals, [[LAUNCHER, 'SIGTERM']]);
  launch(here, { folder: here.dir, words: [NODE, 'checkout-of-another/scripts/rig/up.mjs'] });
  assert.match((await here.stop(record(here, []))).unproven.join(), /does not run in this checkout/);
});

test('a launcher that is not one of the rig\'s own commands gets no signal, and what it started is stopped by the groups', async (t) => {
  // tests/rig/judge-testnet/whole.mjs is such a one: it starts its copy itself, and does not hold scripts/rig/ in its command line.
  const here = machine(t);
  launch(here, { words: [NODE, 'tests/rig/judge-testnet/whole.mjs'] });
  for (const pid of [901, 902]) here.run(pid);
  here.told((target) => here.end(-target));
  assert.deepEqual(await here.stop(record(here, [row('api', 901), row('worker', 902)])), { stopped: ['api', 'worker'], unproven: [], over: true });
  assert.deepEqual(here.signals.sort(), [[-901, 'SIGTERM'], [-902, 'SIGTERM']].sort());
});

test('a launcher that does not end in its time is named and the record stays, though what it had started is stopped', async (t) => {
  const here = machine(t);
  launch(here);
  here.run(901);
  here.told((target) => { if (target === -901) here.end(901); });
  assert.deepEqual(await here.stop(record(here, [row('api', 901)])), { stopped: ['api'], unproven: ['Not stopped: pid 900, recorded as the launcher: it was told to stop and has not ended.'], over: false });
  assert.deepEqual(here.signals, [[LAUNCHER, 'SIGTERM'], [-901, 'SIGTERM']], 'and no second signal');
  // One that needs its processes gone before it can end is no such case.
  launch(here);
  here.run(901);
  here.told((target) => { if (target === -901) [901, LAUNCHER].forEach(here.end); });
  assert.deepEqual(await here.stop(record(here, [row('api', 901)])), { stopped: ['api'], unproven: [], over: true });
});

test('a process that is just ending, whose command line reads as empty already, is waited for a moment: gone by then, it is gone', async (t) => {
  const here = machine(t);
  const ending = (pid, more = {}) => here.run(pid, { words: [], folder: here.root + ' (gone)', ...more });
  ending(901);
  setTimeout(() => here.end(901), 15);
  assert.deepEqual(await here.stop(record(here, [row('api', 901)])), { stopped: ['api'], unproven: [], over: true });
  assert.deepEqual(here.signals, []);
  // The same of a helper in the group, which would otherwise pass for a stranger, and of the launcher.
  here.run(901);
  ending(911, { group: 901 });
  ending(LAUNCHER, { ticks: 500 });
  setTimeout(() => [911, LAUNCHER].forEach(here.end), 15);
  here.told(() => here.end(901));
  assert.deepEqual(await here.stop(record(here, [row('api', 901)])), { stopped: ['api'], unproven: [], over: true });
  assert.deepEqual(here.signals, [[-901, 'SIGTERM']]);
  // One that stays like that is not proven.
  here.run(901, { words: [] });
  assert.deepEqual(await here.stop(record(here, [row('api', 901)])), { stopped: [], unproven: ['Not stopped: pid 901, recorded as api: its command line is not the recorded one.'], over: false });
  assert.equal(here.signals.length, 1);
});

test('another command line, another group, or a stranger in the group: no signal to any of it', async (t) => {
  const cases = [
    [(here) => here.run(901, { words: [NODE, 'server/src/jobs/outbox.ts'] }), {}, 'its command line is not the recorded one'],
    [(here) => here.run(901), { marker: '' }, 'its command line is not the recorded one'],
    [(here) => here.run(901, { group: 850 }), {}, 'it is not in the group that was recorded'],
    [(here) => here.run(901, { group: 850 }), { group: 850 }, 'it is not in the group that was recorded'],
    [(here) => { here.run(901); here.run(911, { group: 901, folder: here.other }); }, {}, 'its group also holds pid 911, which does not run in this checkout'],
  ];
  for (const [make, recorded, why] of cases) {
    const here = machine(t);
    make(here);
    assert.deepEqual(await here.stop(record(here, [row('api', 901, recorded)])), { stopped: [], unproven: [`Not stopped: pid 901, recorded as api: ${why}.`], over: false });
    assert.deepEqual(here.signals, []);
  }
});

test('a stranger who joins the group after the first signal keeps the last one away', async (t) => {
  const here = machine(t);
  here.run(901);
  here.told(() => here.run(911, { group: 901, folder: here.other }));
  const { unproven, over } = await here.stop(record(here, [row('api', 901)]));
  assert.deepEqual([here.signals, over, unproven.length], [[[-901, 'SIGTERM']], false, 1]);
});

test('by a record from an older version, which says no start or no checkout, nothing is stopped; it is over only when none of its pids is there any more', async (t) => {
  for (const older of [({ launcherStart: _start, ...state }) => ({ ...state, processes: state.processes.map(({ start: _s, group: _g, ...rest }) => rest) }), ({ root: _root, ...state }) => state]) {
    const here = machine(t);
    launch(here);
    here.run(901);
    here.run(902, { words: ['vim', 'notes'] }); // another program by its command line, which proves as little as the pid
    const { stopped, unproven, over } = await here.stop(older(record(here, [row('api', 901), row('worker', 902), row('sched', 903)])));
    assert.deepEqual([stopped, over, here.signals], [[], false, []]);
    const why = 'its record does not say when and where it started (an older version wrote it), so this may be another one';
    assert.deepEqual(unproven, [['the launcher', 900], ['api', 901], ['worker', 902]].map(([name, pid]) => `Not stopped: pid ${pid}, recorded as ${name}: ${why}.`));
    // Once they have ended, by Ctrl-C in their terminal, that record is over; as long as one pid is there it is not.
    [LAUNCHER, 901].forEach(here.end);
    assert.equal((await here.stop(older(record(here, [row('api', 901), row('worker', 902)])))).over, false);
    here.end(902);
    assert.deepEqual(await here.stop(older(record(here, [row('api', 901), row('worker', 902)]))), nothing);
  }
});

test('a run file that names another checkout, offset, mode or session is not this copy\'s: nothing is stopped by it, and it stays', async (t) => {
  for (const [name, value] of [['root', (here) => here.other], ['offset', () => 8], ['mode', () => 'testnet'], ['session', () => 'ng-orbit-sim-8']]) {
    const here = machine(t);
    launch(here);
    here.run(901);
    const { stopped, unproven, over } = await here.stop(record(here, [row('api', 901)], { [name]: value(here) }));
    assert.deepEqual([stopped, over, here.signals, unproven.length], [[], false, [], 1], name);
    const names = name === 'root' ? `another folder than this one: ${here.other}. The copy that wrote it was started there, or this folder was moved, renamed or copied since` : `another ${name} (${value(here)})`;
    assert.equal(unproven[0], `Nothing was stopped by the run file .rig/run.sim-7.json, which notes what a start began: it names ${names}.`);
  }
});

test('one that has ended and waits for its parent is no live process; without a /proc nothing is proven of a live pid, and one that nobody has is gone', async (t) => {
  const here = machine(t);
  here.run(901, { state: 'Z' });
  assert.deepEqual(await here.stop(record(here, [row('api', 901)])), nothing);
  const blind = machine(t, { boot: null });
  blind.run(901);
  const old = record(blind, [row('api', 901, { start: null }), row('worker', 902, { start: null })], { launcherStart: null });
  const { unproven, over } = await blind.stop(old, { exists: (pid) => pid === 901 });
  assert.deepEqual([blind.signals, over], [[], false]);
  assert.deepEqual(unproven, ['Not stopped: pid 901, recorded as api: this system has no /proc to read, so nothing can be proven of it.']);
  assert.deepEqual(await blind.stop(old, { exists: () => false }), nothing, 'after a crash none of them is there any more');
  // A run in tmux records no pid at all.
  assert.deepEqual(await blind.stop({ mode: 'sim', offset: 7, root: blind.root, manager: 'tmux', session: 'ng-orbit-sim-7', processes: [] }), nothing);
});

test('helpers whose own process has ended are named and not signalled; a refused signal and a process that will not end are said', async (t) => {
  const here = machine(t);
  here.run(911, { group: 901 });
  const left = await here.stop(record(here, [row('api', 901)]));
  assert.deepEqual([left.unproven, left.over, here.signals], [['Not stopped: pid 911, recorded as a part of api: the process that started it has ended, so nothing proves whose it is.'], false, []]);
  const refusing = machine(t);
  refusing.run(901);
  const refused = await refusing.stop(record(refusing, [row('api', 901)]), { kill: () => { throw Object.assign(new Error('no'), { code: 'EPERM' }); } });
  assert.deepEqual([refused.unproven, refused.over], [['Not stopped: pid 901, recorded as api: the system refused the signal (EPERM).'], false]);
  const stubborn = await refusing.stop(record(refusing, [row('api', 901)]));
  assert.deepEqual([refusing.signals.map(([, signal]) => signal), stubborn.stopped, stubborn.over], [['SIGTERM', 'SIGKILL'], [], false]);
  assert.match(stubborn.unproven[0], /it was told to stop and has not ended/);
});

test('with the kernel itself: a process that this test started is read, found again by its start, and stopped by its record alone', { skip: process.platform === 'linux' ? false : 'the rig runs on Linux' }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rig-stop-real-')));
  const script = 'setInterval(() => {}, 1000)';
  const child = spawn(process.execPath, ['-e', script, 'recorded-by-this-test'], { cwd: root, detached: true, stdio: 'ignore' });
  const over = new Promise((done) => child.on('exit', (_code, signal) => done(signal)));
  t.after(() => {
    child.kill('SIGKILL'); // the child this test started, and nothing once it has ended
    rmSync(root, { recursive: true, force: true });
  });
  const { start, group, folder, words } = readProcess(child.pid);
  assert.deepEqual([group, folder, words.at(-1)], [child.pid, root, 'recorded-by-this-test']);
  await pause(30);
  assert.equal(readProcess(child.pid).start, start, 'the same for its whole life');
  assert.deepEqual(groupMembers(group).map(({ pid }) => pid), [child.pid]);
  const state = { mode: 'sim', offset: 7, root, manager: 'children', processes: [{ name: 'api', pid: child.pid, group, marker: 'recorded-by-this-test' }] };
  const withStart = (value) => ({ ...state, processes: state.processes.map((one) => ({ ...one, start: value })) });
  assert.deepEqual((await stopRecorded(withStart(start.replace(/^\d+/, '7')), 'sim', 7, { root })).stopped, []);
  assert.ok(readProcess(child.pid), 'by another start it is not the recorded one');
  assert.deepEqual(await stopRecorded(withStart(start), 'sim', 7, { root }), { stopped: ['api'], unproven: [], over: true });
  assert.equal(await over, 'SIGTERM');
  assert.equal(readProcess(child.pid), null);
  assert.deepEqual([pidExists(process.pid), pidExists(child.pid)], [true, false]);
});
