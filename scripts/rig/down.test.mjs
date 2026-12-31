// rig:down as a person runs it, in a temporary copy of scripts/rig whose .rig is its own. tmux and docker are stand-ins, and
// nothing else is on the path, so no real one can be reached. The only process that may get a signal is one that the test
// itself started (what is proven of a pid, and when: lib/stop-recorded.test.mjs).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ROOT, rigNames } from './lib/config.mjs';
import { TEST_OFFSETS } from './lib/test-offsets.mjs';

const [OFFSET] = TEST_OFFSETS['down.test.mjs'];
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rig-down-')));
after(() => rmSync(dir, { recursive: true, force: true }));
const [root, bin, calls] = [join(dir, 'root'), join(dir, 'bin'), join(dir, 'calls')];
cpSync(join(ROOT, 'scripts/rig'), join(root, 'scripts/rig'), { recursive: true });
cpSync(join(ROOT, 'docker'), join(root, 'docker'), { recursive: true }); // the log's words come from there
for (const folder of [join(root, '.rig'), bin]) mkdirSync(folder, { mode: 0o700 });
const record = join(root, `.rig/run.sim-${OFFSET}.json`);
const session = rigNames('sim', OFFSET).tmuxSession;
const checkout = createHash('sha256').update(root).digest('hex');

// One session, or none, with the tags that a test gives it, beside a stranger's, in the words of tmux 3.4.
writeFileSync(join(bin, 'tmux'), `#!/bin/sh
echo "$*" >> "${calls}"
[ -z "$TMUX_FAILS" ] || { echo "$TMUX_FAILS" >&2; exit 1; }
[ -n "$SESSION" ] || { echo "no server running on /tmp/tmux-0/default" >&2; exit 1; }
case "$1" in
  has-session) [ "$3" = "=$SESSION" ] || { echo "can't find session: $3" >&2; exit 1; } ;;
  show-options)
    case "$5" in @novagift_checkout) tag="$CHECKOUT" ;; @novagift_run) tag="$RUN" ;; esac
    [ -n "$tag" ] || { echo "invalid option: $5" >&2; exit 1; }
    echo "$tag" ;;
  list-sessions) echo '$'"3 another-mark another-run a session of somebody else"; echo '$'"7 $CHECKOUT $RUN $SESSION" ;;
  kill-session) [ -z "$KILL_FAILS" ] || exit 1 ;;
esac
`);
// The database container as CONTAINER says, or, without it, a daemon that gives no answer.
writeFileSync(join(bin, 'docker'), `#!/bin/sh
echo "docker $*" >> "${calls}"
[ -n "$CONTAINER" ] || { echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock" >&2; exit 1; }
[ "$1" = stop ] || echo "$CONTAINER"
`);
for (const name of ['tmux', 'docker']) chmodSync(join(bin, name), 0o700);

const down = (...given) => downIn(root, ...given);
function downIn(checkout, env = {}, ...args) {
  rmSync(calls, { force: true });
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(checkout, 'scripts/rig/down.mjs'), '--mode', 'sim', ...args], {
    cwd: checkout, encoding: 'utf8', timeout: 60_000, env: { PATH: bin, HOME: dir, RIG_PORT_OFFSET: String(OFFSET), ...env },
  });
  const lines = (stdout + stderr).split('\n').filter(Boolean).map((line) => line.replace(/^\[rig\] /, ''));
  return { status, lines, kills: (existsSync(calls) ? readFileSync(calls, 'utf8') : '').split('\n').filter((line) => /^(kill-|docker stop)/.test(line)) };
}
const FREE = `All rig ports are free (${[24080, 24025, 24000, 24002, 24003, 25173].map((port) => port + OFFSET).join(', ')})`;
const LOOK = 'What is named above was left alone, because nothing proves that it is this copy\'s. If this copy still runs, stop it in its own terminal with Ctrl-C, then run this command again. If it has no terminal any more, look at the process with ps -fp <pid>, and stop it yourself if it is this copy\'s.';
const MOVE = `Once nothing of this copy runs any more, you may move .rig/run.sim-${OFFSET}.json away by hand: until then rig:reset takes the copy for running.`;

/** The copy's own way to start and to record: spawnChildren and writeRunState, for one harmless child of this test. */
async function started(t) {
  const [processes, runstate] = await Promise.all(['processes', 'runstate'].map((name) => import(pathToFileURL(join(root, `scripts/rig/lib/${name}.mjs`)).href)));
  const marker = 'a-child-of-the-test';
  const [entry] = processes.spawnChildren([{ name: 'mail', marker, port: 24025 + OFFSET, command: [process.execPath, '-e', 'setInterval(() => {}, 1000)', marker] }], process.env, { logDir: join(dir, 'logs'), quiet: true });
  t.after(() => entry.child.kill('SIGKILL'));
  return {
    entry,
    write: (change = {}, launcher = {}) => {
      const { name, pid, start, group, port } = entry;
      runstate.writeRunState('sim', { mode: 'sim', offset: OFFSET, root, manager: 'children', ...launcher, startedAt: 'a', processes: [{ name, pid, start, group, marker, port, ...change }] }, OFFSET);
      return JSON.parse(readFileSync(record, 'utf8'));
    },
  };
}
const lives = ({ child }) => child.exitCode === null && child.signalCode === null;

test('nothing recorded, and a recorded run that has ended: nothing to stop, and it says no more than that', () => {
  assert.deepEqual(down(), { status: 0, lines: ['sim: nothing recorded as running', FREE], kills: [] });
  writeFileSync(record, JSON.stringify({ mode: 'sim', offset: OFFSET, root, manager: 'children', processes: [{ name: 'mail', pid: 2 ** 22 + 1, start: '1@x', group: 2 ** 22 + 1, marker: 'x' }] }));
  assert.deepEqual(down(), { status: 0, lines: ['sim: nothing of the recorded run was still running', FREE], kills: [] });
  assert.equal(existsSync(record), false);
});

test('what a start records of its processes is enough to stop them; with another start, or none, the process is named and lives on', { timeout: 120_000 }, async (t) => {
  const { entry, write } = await started(t);
  const pid = entry.pid;
  const state = write({}, { launcherPid: process.pid });
  assert.match(state.launcherStart, /^\d+@[0-9a-f-]{36}$/, 'a launcher that records itself');
  assert.equal('launcherStart' in write({}, { launcherPid: pid }), false, 'and never another process');
  assert.deepEqual([state.processes[0].start, state.processes[0].group], [entry.start, pid]);
  assert.match(entry.start, /^\d+@[0-9a-f-]{36}$/);

  write({ start: entry.start.replace(/^\d+/, '7') });
  assert.deepEqual(down(), { status: 1, lines: [`sim: Not stopped: pid ${pid}, recorded as mail: that process has ended, and its number belongs to another program now.`, LOOK, FREE], kills: [] });
  assert.equal(existsSync(record), false, 'the recorded process is gone for certain, so the record is over');
  assert.equal(down().status, 0);

  write({ start: undefined });
  for (const again of [1, 2]) {
    assert.deepEqual(down(), { status: 1, lines: [`sim: Not stopped: pid ${pid}, recorded as mail: its record does not say when and where it started (an older version wrote it), so this may be another one.`, LOOK, MOVE, FREE], kills: [] }, String(again));
    assert.ok(existsSync(record), 'it may still be the recorded run');
  }
  assert.equal(lives(entry), true);

  write();
  const ended = new Promise((done) => entry.child.on('exit', (_code, signal) => done(signal)));
  assert.deepEqual(down(), { status: 0, lines: ['sim: stopped mail', FREE], kills: [] });
  assert.equal(await ended, 'SIGTERM');
  assert.equal(existsSync(record), false);
});

test('the tmux session is stopped when it is the recorded run of this checkout, and otherwise named and left', { timeout: 120_000 }, () => {
  const write = (more = {}) => writeFileSync(record, JSON.stringify({ mode: 'sim', offset: OFFSET, root, instance: 'run-1', manager: 'tmux', session, processes: [], ...more }));
  const ours = { SESSION: session, CHECKOUT: checkout, RUN: 'run-1' };
  const byHand = `It was not stopped. Look at it with tmux attach -t ${session}, and if it is this copy's, stop it with tmux kill-session -t ${session}.`;
  for (const [env, line] of [
    [{ ...ours, RUN: 'run-2' }, `The tmux session ${session} is not the run that this copy recorded. ${byHand}`],
    [{ ...ours, RUN: '' }, `The tmux session ${session} is not the run that this copy recorded. ${byHand}`],
    [{ ...ours, CHECKOUT: '' }, `The tmux session ${session} carries no checkout tag, so nothing shows whose it is. ${byHand}`],
    [{ TMUX_FAILS: 'error connecting to /tmp/tmux-0/default (Permission denied)' }, `tmux could not be asked about the session ${session} (error connecting to /tmp/tmux-0/default (Permission denied)). It was not stopped.`],
  ]) {
    write();
    assert.deepEqual(down(env), { status: 1, lines: [`sim: ${line}`, LOOK, MOVE, FREE], kills: [] }, line);
    assert.ok(existsSync(record), 'the record stays');
  }
  // Another checkout's session of the same name stops the command before anything, as ever.
  assert.deepEqual([down({ ...ours, CHECKOUT: 'f'.repeat(64) }).lines.length, existsSync(record)], [1, true]);

  assert.deepEqual(down(ours), { status: 0, lines: [`sim: stopped tmux session ${session}`, FREE], kills: ['kill-session -t $7'] }, 'by its id, not by its name');
  assert.equal(existsSync(record), false);
  // An order that fails without a word is no answer: the record stays, and a person looks.
  write();
  const silent = down({ ...ours, KILL_FAILS: '1' });
  assert.deepEqual([silent.status, silent.lines], [1, [`sim: tmux did not say that it stopped the session ${session} (it ended with 1 and said nothing). Look whether it is still there with tmux ls.`, LOOK, MOVE, FREE]]);
  assert.ok(existsSync(record));
  // Without a record, or by one from an older version, the mark in the session and the offset in its name prove it.
  for (const older of [null, { instance: undefined }]) {
    if (older) write(older);
    assert.deepEqual(down(ours).kills, ['kill-session -t $7']);
    assert.deepEqual(down({ ...ours, CHECKOUT: '' }).kills, []);
  }
});

test('where there is no /proc, a run whose processes are all gone is over and its file goes; one whose pid lives is named, with what a person can do', { timeout: 120_000 }, async (t) => {
  // The same command on a system without one: only the place it looks at is another.
  const without = join(dir, 'without-proc');
  cpSync(root, without, { recursive: true });
  for (const name of ['proc', 'stop-recorded']) {
    const file = join(without, `scripts/rig/lib/${name}.mjs`);
    const text = readFileSync(file, 'utf8');
    assert.ok(text.includes("= '/proc'"));
    writeFileSync(file, text.replaceAll("= '/proc'", "= '/no-proc-here'"));
  }
  const file = join(without, `.rig/run.sim-${OFFSET}.json`);
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  const write = () => writeFileSync(file, JSON.stringify({ mode: 'sim', offset: OFFSET, root: without, manager: 'children', launcherPid: child.pid, launcherStart: null, processes: [{ name: 'mail', pid: 2 ** 22 + 1, start: null, group: null, marker: 'x' }] }));
  write();
  assert.deepEqual(downIn(without), { status: 1, lines: [`sim: Not stopped: pid ${child.pid}, recorded as the launcher: this system has no /proc to read, so nothing can be proven of it.`, LOOK, MOVE, FREE], kills: [] });
  assert.ok(existsSync(file) && lives({ child }));
  const ended = new Promise((done) => child.on('exit', done));
  child.kill('SIGKILL');
  await ended;
  assert.deepEqual(downIn(without), { status: 0, lines: ['sim: nothing of the recorded run was still running', FREE], kills: [] });
  assert.equal(existsSync(file), false);
});

test('a run file that names another folder stays, and the line says which file, which folder, and what a person may do; behind a link it is not removed', () => {
  const before = join(dir, 'where-it-was');
  writeFileSync(record, JSON.stringify({ mode: 'sim', offset: OFFSET, root: before, manager: 'children', processes: [] }));
  const place = `.rig/run.sim-${OFFSET}.json`;
  assert.deepEqual(down(), { status: 1, kills: [], lines: [`sim: Nothing was stopped by the run file ${place}, which notes what a start began: it names another folder than this one: ${before}. The copy that wrote it was started there, or this folder was moved, renamed or copied since.`, LOOK, MOVE, FREE] });
  assert.ok(existsSync(record));

  const elsewhere = join(dir, 'elsewhere.json');
  writeFileSync(elsewhere, JSON.stringify({ mode: 'sim', offset: OFFSET, root, manager: 'children', processes: [] }));
  rmSync(record);
  symlinkSync(elsewhere, record);
  assert.deepEqual(down().lines, [`sim: The run file ${place} was not removed: it is not a plain file.`, LOOK, MOVE, FREE]);
  rmSync(record);
  // The whole of .rig is a link: what lies at its other end stays.
  renameSync(join(root, '.rig'), join(dir, 'rig-elsewhere'));
  symlinkSync(join(dir, 'rig-elsewhere'), join(root, '.rig'));
  writeFileSync(join(dir, 'rig-elsewhere', `run.sim-${OFFSET}.json`), readFileSync(elsewhere));
  assert.deepEqual([down().status, down().lines[0]], [1, `sim: The run file ${place} was not removed: it does not lie in this checkout.`]);
  assert.ok(existsSync(join(dir, 'rig-elsewhere', `run.sim-${OFFSET}.json`)));
  rmSync(join(root, '.rig'));
  renameSync(join(dir, 'rig-elsewhere'), join(root, '.rig'));
  rmSync(record);
});

test('--db stops the database container that carries this checkout\'s mark; without the mark, or without an answer, it is left, and the command ends with 1', () => {
  const { container } = rigNames('sim', OFFSET);
  const about = (owner) => ({ CONTAINER: `running|orbit|127.0.0.1:${29000 + OFFSET}|${owner}` });
  const ours = down(about(checkout), '--db');
  assert.deepEqual([ours.status, ours.kills.length], [0, 1]);
  assert.match(ours.kills[0], new RegExp(`^docker stop .*${container}$`));
  for (const [env, why] of [
    [about('<no value>'), new RegExp(`^The database container ${container} .* carries no checkout label .* stop it with docker stop ${container}\\.$`)],
    [{}, new RegExp(`^Docker could not be asked about the database container ${container} \\(Cannot connect to the Docker daemon at unix:///var/run/docker.sock\\)`)],
  ]) {
    const { status, lines, kills } = down(env, '--db');
    assert.deepEqual([status, kills], [1, []]);
    assert.ok(lines.some((line) => why.test(line)), lines.join('\n'));
  }
});
