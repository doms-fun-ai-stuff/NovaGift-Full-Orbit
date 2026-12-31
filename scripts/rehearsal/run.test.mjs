// npm run rehearsal:offline (run.mjs) with its commands recorded instead of started: lib/recorded-run.mjs is loaded first
// and replaces spawn, writeFileSync and rmSync in the runner's process, so no rig, browser or reset runs here and no
// report is written. RIG_PORT_OFFSET names a copy that nobody has, with ports below the range the system gives to outgoing
// connections (32768 and up on Linux), one of which could hold a port of the copy for a moment. Never run it here without
// --only: the persona steps start their rig without spawn.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ROOT, rigPorts } from '../rig/lib/config.mjs';
import { refusedVariables } from './lib/live-checks.mjs';
import { COMMAND_LOCK, readSession } from './lib/live-session.mjs';

const RECORDER = pathToFileURL(join(ROOT, 'scripts/rehearsal/lib/recorded-run.mjs')).href;

/** This shell without what the live command refuses, so that these tests say the same on every computer. */
const plainShell = () => {
  const refused = refusedVariables(process.env);
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !refused.includes(name)));
};
const recorded = (record, env) => ({ ...plainShell(), RIG_BOUND_GIFTS: '', RIG_VERIFIED_NAMES: '', RIG_PORT_OFFSET: '970', ...env, REHEARSAL_RECORD: record });

/**
 * One recorded run: its exit code, the commands in the order they would have started, and each step's outcome. The two
 * feature switches are off unless env sets them. home: a folder that keeps the live session from one run to the next.
 */
function rehearse(args, { failing = '', env = {}, home } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rehearsal-run-'));
  const record = join(dir, 'commands');
  try {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', RECORDER, 'scripts/rehearsal/run.mjs', ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env: recorded(record, { ...env, REHEARSAL_RECORD_FAIL: failing, REHEARSAL_RECORD_HOME: home ?? dir }),
    });
    const lines = existsSync(record) ? readFileSync(record, 'utf8').split('\n').filter(Boolean) : [];
    return {
      status,
      output: stdout + stderr,
      said: stdout,
      commands: lines.filter((line) => !/^(write|remove) /.test(line)),
      files: lines.filter((line) => /^(write|remove) /.test(line)),
      steps: [...stdout.matchAll(/^\[rehearsal\] -- (.*): (passed|FAILED)/gm)].map(([, name, outcome]) => outcome + ' ' + name),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const RESET = 'npm run --silent rig:reset -- --yes';
const JOURNEYS = 'npm run --silent demo:verify';
const STOP_DATABASE = 'npm run --silent rig:down -- --db';

test('the judged journeys start on a wiped copy: the reset is a step of its own, right before them', () => {
  const run = rehearse(['--only', 'journeys']);
  assert.deepEqual(run.commands, [RESET, JOURNEYS, STOP_DATABASE], run.output);
  assert.deepEqual(run.steps, ['passed journeys: reset this copy', 'passed the three judged journeys (demo:verify)']);
  assert.equal(run.status, 0, run.output);
  assert.deepEqual(run.files, ['write test-results/rehearsal/offline-report.json']);
});

test('a copy that cannot be reset fails the run, and the journeys are not started on what it still holds', () => {
  const run = rehearse(['--only', 'journeys'], { failing: 'rig:reset' });
  assert.deepEqual(run.commands, [RESET, STOP_DATABASE], run.output);
  assert.deepEqual(run.steps, ['FAILED journeys: reset this copy', 'FAILED the three judged journeys (demo:verify)']);
  assert.match(run.output, /the three judged journeys \(demo:verify\): FAILED \(not run: this copy could not be reset\)/);
  assert.equal(run.status, 1);
});

test('demo:verify itself wipes nothing: a judge runs it on a fresh clone, and the reset belongs to the rehearsal alone', () => {
  for (const file of ['scripts/rig/verify.mjs', 'scripts/rig/lib/journeys.mjs']) {
    assert.doesNotMatch(readFileSync(join(ROOT, file), 'utf8'), /reset\.mjs|rig:reset|dropDatabase|removeLedgersFor/, file);
  }
});

// ---------------------------------------------------------------- the busy evening (busy-funding.mjs)

const RELIABILITY = /^node --test .*--test-concurrency=1 tests\/reliability\//;
const BUSY = 'node scripts/rehearsal/busy-funding.mjs';
const BUSY_STEP = 'busy funding account, this copy not reset: a new project, an earlier deposit, repeated projects';

test('the busy evening is a step of its own after the reliability stage, and nothing resets the copy between them', () => {
  const run = rehearse(['--only', 'reliability,busy']);
  const [reliability, busy] = [run.commands.findIndex((command) => RELIABILITY.test(command)), run.commands.indexOf(BUSY)];
  assert.ok(reliability >= 0 && busy > reliability, run.commands.join('\n'));
  assert.deepEqual(run.commands.map((command, at) => (command === RESET ? at : -1)).filter((at) => at >= 0), [0], 'the one reset is the reliability stage\'s own, before it starts');
  assert.equal(run.steps.at(-1), 'passed ' + BUSY_STEP);
  assert.equal(run.status, 0, run.output);
});

test('named alone, the busy evening runs on the copy as it is: no reset, and an older report cannot speak for it', () => {
  const run = rehearse(['--only', 'busy']);
  assert.deepEqual(run.commands, [BUSY, STOP_DATABASE], run.output);
  assert.deepEqual(run.files, ['remove test-results/rehearsal-browser-busy-funding.json', 'write test-results/rehearsal/offline-report.json']);
  assert.deepEqual(run.steps, ['passed ' + BUSY_STEP]);
});

test('a busy evening that fails, fails the rehearsal', () => {
  const run = rehearse(['--only', 'busy'], { failing: 'busy-funding.mjs' });
  assert.deepEqual(run.steps, ['FAILED ' + BUSY_STEP]);
  assert.equal(run.status, 1);
});

test('a whole rehearsal ends with the journeys on their clean copy, the personas, the reliability stage, then the busy evening', () => {
  const { status, output } = rehearse(['--only', 'no-such-step']);
  assert.equal(status, 2, output);
  assert.deepEqual(/Steps: (.*)$/m.exec(output)[1].split(', ').slice(-4), ['journeys', 'personas', 'reliability', 'busy']);
  // The busy evening leaves its history in the copy; the next rehearsal's journeys are not touched by it, because they wipe first.
  assert.deepEqual(rehearse(['--only', 'busy,journeys']).commands, [BUSY, RESET, JOURNEYS, STOP_DATABASE]);
});

// ---------------------------------------------------------------- the live run (--mode testnet), recorded: nothing is sent and no request is made

const LIVE = ['--mode', 'testnet', '--confirm-testnet'];
/** A date that no evidence has: the runner finds nothing of an earlier run. */
const NEW_DATE = '2099-01-01';
const RUNS = `docs/evidence/archive/${NEW_DATE}/runs`;
const live = (only, options = {}) => rehearse([...LIVE, '--date', NEW_DATE, '--only', only], { ...options, env: { REHEARSAL_RECORD_WALLETS: '1', REHEARSAL_RECORD_SNAPSHOT: '1', ...options.env } });
const ROUND_TRIP = `node scripts/rehearsal/round-trip.mjs --mode testnet --confirm-testnet --evidence ${RUNS}/round-trip-testnet.json`;
const ROTATE = 'npm run --silent wallets -- rotate-guest-b';
/** The one question before the judged journeys. */
const ROUTE = 'fetch horizon-testnet.stellar.org/paths/strict-send';
const ARCHIVE = `node scripts/rehearsal/archive-evidence.mjs --date ${NEW_DATE} --source runs=${RUNS}`;
const JUDGED_LIVE = 'npm run --silent demo:verify:testnet';
const MONEY = 'node scripts/rig/ledger-check.mjs --mode testnet --settings rig --rate 2 --json';
const notRun = (run) => [...run.output.matchAll(/^\[rehearsal\] -- (\S+): not run/gm)].map(([, name]) => name);

test('the live run refuses to start with usernames on, or with a value nobody can read: no command, no request', () => {
  for (const value of ['1', 'true']) {
    for (const only of [['--only', 'audit'], []]) {
      const run = rehearse([...LIVE, ...only], { env: { RIG_VERIFIED_NAMES: value } });
      assert.equal(run.status, 1, run.output);
      assert.match(run.output, /\[rehearsal\] Refused: RIG_VERIFIED_NAMES/);
      assert.deepEqual([run.commands, run.files, run.steps], [[], [], []], value);
    }
  }
  // The simulator keeps the switch: nothing there is public.
  assert.equal(rehearse(['--only', 'busy'], { env: { RIG_VERIFIED_NAMES: '1' } }).status, 0);
});

test('every live step in one command is more than 40 XLM: the sum is printed, and nothing is started', () => {
  const all = rehearse(LIVE);
  assert.equal(all.status, 1, all.output);
  assert.deepEqual([all.commands, all.files, all.steps], [[], [], []]);
  assert.match(all.output, /This command pays in 48 XLM of test money at most; the limit for one command is 40 XLM\./);
  assert.match(all.output, /Refused: 48 XLM is more than the 40 XLM one live command may pay in\. Nothing was sent\./);
  assert.ok(all.output.indexOf('This command pays in') < all.output.indexOf('Refused:'), 'the sum comes first');
  // Exactly 40 is allowed (lib/live-steps.test.mjs); with one step more it is not.
  const beyond = live('roundtrip,personas,newfeatures,journeys');
  assert.equal(beyond.status, 1);
  assert.match(beyond.output, /Refused: 42 XLM/);
  assert.deepEqual(beyond.commands, []);
});

test('a failed round trip ends everything that sends: no journey, and no fresh guest for one', () => {
  const run = live('roundtrip,journeys', { failing: 'round-trip.mjs' });
  assert.deepEqual(run.commands, [ROUND_TRIP, STOP_DATABASE], run.output);
  assert.deepEqual(run.steps, ['FAILED runner: round trip on Testnet (1 XLM A to B and back)']);
  assert.deepEqual(notRun(run), ['journeys']);
  assert.ok(run.output.indexOf('This command pays in 29 XLM') < run.output.indexOf('== runner'), 'the sum is said before the first step');
  assert.equal(run.status, 1);
});

test('a step that passes and leaves no evidence of what it paid stops the run too', () => {
  const run = live('roundtrip,journeys');
  assert.deepEqual(run.commands, [ROUND_TRIP, STOP_DATABASE], run.output);
  assert.match(run.output, /round-trip: what it paid in: FAILED \(round-trip left no evidence in round-trip-testnet\.json, so what it paid in is not known\)/);
  assert.deepEqual(notRun(run), ['journeys']);
});

test('after a failure the archive, which only reads, still runs', () => {
  const run = live('journeys,archive', { failing: 'demo:verify:testnet' });
  assert.deepEqual(run.commands, [ROUTE, ROTATE, JUDGED_LIVE, MONEY, ARCHIVE, STOP_DATABASE], run.output);
  assert.equal(run.steps.at(-1), 'passed archive this date with its Horizon records');
  assert.equal(run.status, 1);
});

test('gifts to a wallet are not on for the judged journeys, whatever the shell asked for', () => {
  const run = live('journeys', { env: { RIG_BOUND_GIFTS: '1' } });
  assert.deepEqual(run.commands, [ROUTE, ROTATE, JUDGED_LIVE, MONEY, STOP_DATABASE], run.output); // a switch that is on would stand in front
  assert.match(run.output, /RIG_BOUND_GIFTS from this shell is not used/);
  assert.equal(rehearse(['--only', 'busy'], { env: { RIG_BOUND_GIFTS: '1' } }).commands[0], 'RIG_BOUND_GIFTS=1 ' + BUSY, 'the recorder shows a switch that is on');
});

test('parts that are already recorded for a date are not sent again: their evidence would be replaced or added to', () => {
  // The run of 20 December 2026 is committed with its evidence.
  for (const only of ['roundtrip', 'personas', 'journeys']) {
    const run = rehearse([...LIVE, '--date', '2026-12-20', '--only', only], { env: { REHEARSAL_RECORD_WALLETS: '1', REHEARSAL_RECORD_SNAPSHOT: '1' } });
    assert.equal(run.status, 1);
    assert.deepEqual([run.commands, run.steps], [[], []], run.output);
    assert.match(run.output, /Refused: .*testnet.*\.json of an earlier run (is|are) there for this date/);
  }
});

// ---------------------------------------------------------------- one session, one start for each part, one folder

/** A folder that keeps the live session, for as long as the test runs. */
function withHome(work) {
  const home = mkdtempSync(join(tmpdir(), 'rehearsal-home-'));
  const done = () => rmSync(home, { recursive: true, force: true });
  try {
    const result = work(home, () => readSession(join(home, 'live-session.json')));
    return result instanceof Promise ? result.finally(done) : (done(), result);
  } catch (error) {
    done();
    throw error;
  }
}
const nothingStarted = (run, why) => {
  assert.equal(run.status, 1, run.output);
  assert.deepEqual([run.commands, run.steps], [[], []], run.output);
  assert.match(run.output, why);
};

test('a failed part is never started again in this folder, and neither is any other part that pays', () =>
  withHome((home, session) => {
    live('roundtrip', { home, failing: 'round-trip.mjs' });
    assert.equal(session().parts['round-trip'].result, 'failed');
    nothingStarted(live('roundtrip', { home }), /Refused: round-trip was started already \(failed\).*reading only.*a new clone with new wallets/);
    nothingStarted(live('journeys', { home }), /Refused: round-trip is failed in the session of this folder/);
    // What only reads still runs.
    assert.equal(live('archive', { home }).status, 0);
  }));

test('the mark is on the disk before the part starts, all three judged journeys before their one child', () =>
  withHome((home, session) => {
    const run = live('journeys', { home });
    assert.ok(run.commands.includes(JUDGED_LIVE), run.output);
    const { parts, date, portOffset, commit, faucet, accounts } = session();
    assert.deepEqual(Object.keys(parts), ['volunteer-night', 'standard-gifts', 'front-door-gift']);
    assert.deepEqual(Object.values(parts).map(({ plannedStroops }) => plannedStroops), ['100000000', '90000000', '80000000']);
    assert.deepEqual([date, portOffset, faucet.length, Object.keys(accounts).length], [NEW_DATE, 970, 6, 8]);
    assert.match(commit, /^[0-9a-f]{40}$/);
    assert.ok(!/"S[A-Z2-7]{55}"/.test(readFileSync(join(home, 'live-session.json'), 'utf8')), 'no secret is in it');
    nothingStarted(live('journeys', { home }), /Refused: volunteer-night was started already \(failed\), standard-gifts was/);
  }));

test('another date, another offset and other wallets are refused in a folder that has a session', () =>
  withHome((home) => {
    live('roundtrip', { home, failing: 'round-trip.mjs' });
    nothingStarted(rehearse([...LIVE, '--date', '2099-01-02', '--only', 'journeys'], { home, env: { REHEARSAL_RECORD_WALLETS: '1', REHEARSAL_RECORD_SNAPSHOT: '1' } }), /Refused: this folder holds the session of 2099-01-01, not of 2099-01-02/);
    nothingStarted(live('journeys', { home, env: { RIG_PORT_OFFSET: '960' } }), /Refused: the session of this folder runs on RIG_PORT_OFFSET=970, not on 960/);
    nothingStarted(live('journeys', { home, env: { REHEARSAL_RECORD_WALLETS: '2' } }), /Refused: the wallets of this folder are not the ones its session began with/);
  }));

test('a step that pays without the snapshot of its date is refused, not warned about', () => {
  nothingStarted(live('roundtrip', { env: { REHEARSAL_RECORD_SNAPSHOT: '' } }), /Refused: there is no snapshot of this date.*--only snapshot,roundtrip/);
  // With the step in the same command it is taken first; when it leaves none, nothing is sent.
  const run = live('snapshot,roundtrip', { env: { REHEARSAL_RECORD_SNAPSHOT: '' } });
  assert.ok(!run.commands.includes(ROUND_TRIP), run.output);
  assert.equal(run.status, 1);
});

test('a signal stops the running child, marks the part as interrupted, and the part never starts again', () =>
  withHome(async (home, session) => {
    for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
      const own = mkdtempSync(join(home, 'one-'));
      const record = join(own, 'commands');
      const args = ['--import', RECORDER, 'scripts/rehearsal/run.mjs', ...LIVE, '--date', NEW_DATE, '--only', 'roundtrip,journeys'];
      const child = spawn(process.execPath, args, { cwd: ROOT, stdio: 'ignore', env: recorded(record, { REHEARSAL_RECORD_WALLETS: '1', REHEARSAL_RECORD_SNAPSHOT: '1', REHEARSAL_RECORD_HANG: 'round-trip.mjs', REHEARSAL_RECORD_HOME: own }) });
      const ended = new Promise((done) => child.on('exit', done));
      const lines = () => (existsSync(record) ? readFileSync(record, 'utf8').split('\n').filter(Boolean) : []);
      for (let i = 0; i < 200 && !lines().includes(ROUND_TRIP); i += 1) await new Promise((done) => setTimeout(done, 50));
      assert.equal(readSession(join(own, 'live-session.json')).parts['round-trip'].result, 'running', 'marked while it runs');
      child.kill(signal);
      assert.equal(await ended, code);
      assert.deepEqual(lines().filter((line) => !/^(write|remove) /.test(line)), [ROUND_TRIP, 'signal SIGINT', STOP_DATABASE], 'the child is told to stop, and nothing else starts');
      assert.equal(readSession(join(own, 'live-session.json')).parts['round-trip'].result, 'interrupted');
      nothingStarted(live('roundtrip', { home: own }), /round-trip was started already \(interrupted\)/);
    }
    assert.equal(session(), null);
  }));

test('the live run refuses a shell, a folder and a port that could redirect it, and names only the variable', async () => {
  const shell = live('audit', { env: { RIG_WEB_URL: 'http://elsewhere.example', DATABASE_URL: 'postgresql://someone:a-password@elsewhere/db' } });
  nothingStarted(shell, /Refused: this shell carries DATABASE_URL, RIG_WEB_URL\./);
  assert.doesNotMatch(shell.output, /elsewhere|a-password/);
  nothingStarted(live('audit', { env: { REHEARSAL_RECORD_EXTRA_FILE: '.env.local' } }), /Refused: \.env\.local is in this folder/);
  nothingStarted(live('audit', { env: { REHEARSAL_RECORD_EXTRA_FILE: 'mail-relay.json' } }), /Refused: \.rig\/mail-relay\.json/);
  const server = createServer().listen(rigPorts(970).web, '127.0.0.1');
  await once(server, 'listening');
  try {
    nothingStarted(live('audit'), /Refused: web on \d+ in use at RIG_PORT_OFFSET=970/);
  } finally {
    server.close();
  }
});

test('a money check that ends with exit code 0 and leaves no report of its own fails the judged group', () => {
  const run = live('journeys');
  assert.match(run.output, /judged journeys: money-balance check, warnings included: FAILED \(the money check left no report \(exit 0\)\)/);
});

// ---------------------------------------------------------------- the ledger refuses or does not answer

/** The last lines of a run that the ledger ended, without the runner's own mark. */
const lastLines = (run, count = 2) => run.said.trimEnd().split('\n').slice(-count).map((line) => line.replace('[rehearsal] ', ''));
const AUDIT_LATER = `RIG_PORT_OFFSET=970 npm run rehearsal:testnet -- --confirm-testnet --date ${NEW_DATE} --only audit,archive`;

test('after a refusal by the ledger nothing more asks it, whoever met it: no money check, no audit, no archive', () => {
  for (const [only, options, reason, started] of [
    ['journeys,audit,archive', { failing: 'demo:verify:testnet', env: { REHEARSAL_RECORD_SAYS: 'FAIL horizon: Testnet Horizon unreachable: Horizon root answered HTTP 429' } }, /Horizon unreachable/, [ROUTE, ROTATE, JUDGED_LIVE]],
    ['journeys,audit,archive', { failing: 'demo:verify:testnet', env: { REHEARSAL_RECORD_REFUSED: '1' } }, /a test's read with HTTP 429/, [ROUTE, ROTATE, JUDGED_LIVE]],
    ['roundtrip,journeys,audit,archive', { failing: 'round-trip.mjs', env: { REHEARSAL_RECORD_SAYS: '[round-trip] FAIL Horizon answered HTTP 429 1 times in a row; stopping (unknown, not a failure)' } }, /Horizon answered HTTP 429/, [ROUND_TRIP]],
  ]) withHome((home, session) => {
    const run = live(only, { ...options, home });
    assert.deepEqual(run.commands, [...started, STOP_DATABASE], run.output);
    assert.deepEqual(notRun(run).slice(-2), ['audit', 'archive']);
    assert.equal(run.status, 1);
    assert.match(session().stopped.reason, reason);
    const [asked, end] = lastLines(run);
    assert.match(asked, reason);
    assert.ok(asked.includes(AUDIT_LATER), asked);
    assert.match(end, /^No fault of the application is shown by this\. Nothing was sent again\. This folder is used up: a new session needs a new folder/);
    // Later, by hand, what only reads runs again in this folder.
    assert.deepEqual(live('archive', { home }).commands, [ARCHIVE, STOP_DATABASE]);
  });
});

test('after another failure the audit and the archive run, and the last lines blame nobody else', () => {
  const run = live('journeys,archive', { failing: 'demo:verify:testnet', env: { REHEARSAL_RECORD_SAYS: 'Error: the ticket was not found' } });
  assert.ok(run.commands.includes(ARCHIVE), run.output);
  assert.doesNotMatch(run.output, /No fault of the application|used up/);
});

test('an audit that the ledger refuses ends what only reads, too', () => {
  const run = live('archive', { failing: 'archive-evidence.mjs', env: { REHEARSAL_RECORD_SAYS: 'Horizon answered HTTP 429 5 times in a row' } });
  assert.match(lastLines(run)[1], /No part was under way, so this folder is not used up\.$/);
});

test('without a route for the USDC gift, or without an answer, the judged journeys do not start: no mark, no fresh key, nothing sent', () => {
  for (const [answer, why, archived] of [['none', /no route from 3 XLM to the test USDC/, true], ['silent', /Horizon unreachable/, false], ['429', /HTTP 429/, false], ['503', /HTTP 503/, false]]) {
    withHome((home, session) => {
      const run = live('journeys,archive', { home, env: { REHEARSAL_RECORD_ROUTE: answer } });
      assert.deepEqual(run.commands, [ROUTE, ...(archived ? [ARCHIVE] : []), STOP_DATABASE], run.output); // asked once
      assert.match(run.steps[0], /^FAILED the public ledger has the route/);
      assert.match(run.output, why);
      assert.match(run.output, /The judged journeys are not started: nothing is marked and nothing was sent/);
      assert.equal(session(), null, 'the session has not begun');
      if (!archived) assert.match(lastLines(run)[1], /so this folder is not used up\.$/);
      // The same folder may start them when there is a route.
      assert.ok(live('journeys', { home }).commands.includes(JUDGED_LIVE));
    });
  }
});

test('a warning in the money check of the judged command itself fails the group, although a second check is clean', () =>
  withHome((home, session) => {
    const run = live('journeys', { home, env: { REHEARSAL_RECORD_WARNED: '1' } });
    assert.ok(run.steps.includes('FAILED judged journeys: the money check of the command itself, warnings included'), run.output);
    assert.match(run.output, /unrecorded warns/);
    assert.ok(run.steps.includes('passed judged journeys: money-balance check, warnings included'));
    assert.deepEqual(Object.values(session().parts).map(({ result }) => result), ['failed', 'failed', 'failed']);
  }));

// ---------------------------------------------------------------- one live command at a time

test('a second live command in the same folder touches nothing, and the lock of the first is removed by the first alone', () =>
  withHome(async (home, session) => {
    const record = join(home, 'commands');
    const lock = join(home, basename(COMMAND_LOCK));
    const args = ['--import', RECORDER, 'scripts/rehearsal/run.mjs', ...LIVE, '--date', NEW_DATE, '--only', 'roundtrip'];
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: 'ignore', env: recorded(record, { REHEARSAL_RECORD_WALLETS: '1', REHEARSAL_RECORD_SNAPSHOT: '1', REHEARSAL_RECORD_HANG: 'round-trip.mjs', REHEARSAL_RECORD_HOME: home }) });
    const ended = new Promise((done) => child.on('exit', done));
    const lines = () => (existsSync(record) ? readFileSync(record, 'utf8') : '');
    for (let i = 0; i < 200 && !lines().includes(ROUND_TRIP); i += 1) await new Promise((done) => setTimeout(done, 50));
    const held = readFileSync(lock, 'utf8');
    assert.equal(JSON.parse(held).pid, child.pid);
    // No command at all: neither a key nor a rig nor its database is touched, whatever was asked for.
    for (const only of ['journeys', 'archive', 'snapshot']) nothingStarted(live(only, { home }), new RegExp(`Refused: another live command \\(process ${child.pid}\\) runs in this folder`));
    assert.equal(readFileSync(lock, 'utf8'), held);
    assert.equal(session().parts['round-trip'].result, 'running');
    child.kill('SIGINT');
    assert.equal(await ended, 130);
    assert.equal(existsSync(lock), false, 'given back at the end');
    // A lock that nobody gave back is not taken over.
    writeFileSync(lock, JSON.stringify({ pid: child.pid, at: '' }));
    nothingStarted(live('archive', { home }), /Refused: an earlier live command \(process \d+\) ended without giving this folder back/);
    assert.equal(existsSync(lock), true);
    rmSync(lock);
    assert.equal(live('archive', { home }).status, 0);
  }));

test('the payouts still open are waited for before the money check, and a database that cannot be read leaves it to the check', () => {
  const run = live('journeys');
  assert.ok(run.output.indexOf('the open payouts could not be read') > run.output.indexOf('== judged journeys: money-balance check'), run.output);
  assert.ok(run.commands.includes(MONEY));
});
