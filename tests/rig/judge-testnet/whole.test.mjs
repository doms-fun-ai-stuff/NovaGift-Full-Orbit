// node --test tests/rig/judge-testnet/whole.test.mjs   (npm run test:usdc:support)
// The one command of the journey on Stellar Testnet, with parts that are only stood in for: their order, what follows when one of
// them does not succeed, a word to stop at every moment, and the exit code of each. The parts themselves are tested and rehearsed
// where they are.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RIG_DIR } from '../../../scripts/rig/lib/config.mjs';
import { payoutJobs } from './halt.mjs';
import { EXITS, RUNS, noteOf, refusal, wholeRun } from './whole.mjs';

const NAMES = ['start', 'look', 'play', 'check'];
/** The parts as a list of what was called. change: another part of the same name. */
function parts(change = {}) {
  const [did, said] = [[], []];
  const part = (name) => async () => { did.push(name); return change[name] ? change[name](did) : name === 'end' ? true : 0; };
  // What is only asked at the end is no part, and is not in the list.
  const asked = Object.fromEntries(['jobs', 'warned'].map((name) => [name, async () => (change[name] ? change[name]() : 0)]));
  return { did, said, given: { ...Object.fromEntries([...NAMES, 'end', 'pause'].map((name) => [name, part(name)])), ...asked, print: (line) => said.push(line), graceMs: 30, stopWith: 'RIG_PORT_OFFSET=8600 npm run rig:down -- --mode testnet' } };
}
const last = (said) => said.at(-1);

test('every part once, in this order, and the end last: exit 0', async () => {
  const { did, said, given } = parts();
  assert.deepEqual(await wholeRun(given), { code: 0, why: null, over: true, starting: false, begun: NAMES });
  assert.deepEqual(did, [...NAMES, 'end']);
  assert.equal(last(said), '[whole] RESULT 0: the journey passed, no line of the money check failed (0 WARN), and the copy is stopped');
  // A WARN is no failure and wants an eye: it is counted in the line that people read.
  const some = parts({ warned: () => 2 });
  assert.equal((await wholeRun(some.given)).code, 0);
  assert.match(last(some.said), /no line of the money check failed \(2 WARN\)/);
  const blind = parts({ warned: () => { throw new Error('no such file'); } });
  assert.equal((await wholeRun(blind.given)).code, 0);
  assert.match(last(blind.said), /its WARN lines could not be counted/);
  assert.deepEqual(EXITS, { passed: 0, failed: 1, refused: 2, nothingSent: 3 });
});

test('the first part that does not succeed is the last one: 3 before the journey, 1 from its beginning on; the copy is stopped all the same', async () => {
  for (const [n, name] of NAMES.entries()) {
    for (const [how, why] of [[() => 7, new RegExp(`^"${name}" did not succeed \\(exit 7\\)$`)], [() => { throw new Error('a port is in use'); }, /^a port is in use$/], [() => null, /did not succeed/], [() => { throw new SyntaxError('Unexpected token S in JSON: ..."secret":"SABC'); }, /^a file of the copy in \.rig cannot be read$/]]) {
      const { did, said, given } = parts({ [name]: how });
      const { code, why: reason, over, begun } = await wholeRun(given);
      assert.deepEqual([code, over, begun], [n < 2 ? EXITS.nothingSent : EXITS.failed, true, NAMES.slice(0, n + 1)], name);
      assert.match(reason, why);
      assert.deepEqual(did, [...NAMES.slice(0, n + 1), 'end'], name);
      assert.match(last(said), n < 2 ? /^\[whole\] RESULT 3: ended before the journey, so nothing was signed and nothing was sent: / : /^\[whole\] RESULT 1: NOT a success, and something may have been sent: /);
    }
  }
});

test('whatever is thrown, the copy is stopped and it is no success: with a message that is no text, with nothing at all', async () => {
  for (const thrown of [{ message: null }, null, undefined, { message: '' }, 'a word', 0]) {
    for (const [n, name] of NAMES.entries()) {
      const { did, said, given } = parts({ [name]: () => { throw thrown; } });
      const { code, why, begun } = await wholeRun(given);
      assert.deepEqual([code, why, begun], [n < 2 ? EXITS.nothingSent : EXITS.failed, 'it ended without saying why', NAMES.slice(0, n + 1)]);
      assert.deepEqual(did, [...NAMES.slice(0, n + 1), 'end']);
      assert.match(last(said), /: it ended without saying why$/);
    }
    // The end itself can end so too, at once or later: then the copy is not known to be stopped.
    for (const end of [() => { throw thrown; }, () => undefined]) assert.equal((await wholeRun(parts({ end }).given)).code, EXITS.failed);
    const { given } = parts();
    assert.equal((await wholeRun({ ...given, end: () => { throw thrown; } })).code, EXITS.failed);
  }
});

test('a STOP of the look is asked once more after a pause, and no third time; one that could not run is not', async () => {
  const answers = (...codes) => ({ look: () => codes.shift() });
  const good = parts(answers(1, 0));
  assert.equal((await wholeRun(good.given)).code, EXITS.passed);
  assert.deepEqual(good.did, ['start', 'look', 'pause', 'look', 'play', 'check', 'end']);
  for (const second of [1, 2]) {
    const bad = parts(answers(1, second, 0));
    assert.equal((await wholeRun(bad.given)).code, EXITS.nothingSent);
    assert.deepEqual(bad.did, ['start', 'look', 'pause', 'look', 'end']);
  }
  // When the count of step 0 will refuse it, nobody waits for it.
  const counted = parts(answers(1, 0));
  assert.equal((await wholeRun({ ...counted.given, noMoreLooks: async () => 'its turn is over' })).code, EXITS.nothingSent);
  assert.deepEqual(counted.did, ['start', 'look', 'end']);
  assert.match(counted.said.join('\n'), /there is no second one: its turn is over/);
  const unable = parts(answers(2, 0));
  assert.equal((await wholeRun(unable.given)).code, EXITS.nothingSent);
  assert.deepEqual(unable.did, ['start', 'look', 'end']);
});

test('a copy that is not known to be stopped is a failure, whatever went well before', async () => {
  for (const change of [{}, { look: () => 2 }]) {
    for (const end of [() => false, () => { throw new Error('no such file'); }]) {
      const { said, given } = parts({ ...change, end });
      const { code, over } = await wholeRun(given);
      assert.deepEqual([code, over], [EXITS.failed, false]);
      assert.match(said.join('\n'), /ITS WORKER MAY STILL PAY\. Run now, in this folder: RIG_PORT_OFFSET=8600 npm run rig:down -- --mode testnet$/m);
      assert.match(last(said), /^\[whole\] RESULT 1: NOT a success, and something may have been sent: /);
    }
  }
});

test('nothing was sent only when the database holds no payment job at all: the worker is up from the start', async () => {
  for (const [jobs, why] of [[() => 1, /its database holds 1 payment job\(s\), and its worker was up/], [() => null, /did not say whether it holds payment jobs/], [() => { throw new Error('postgresql://user:password@127.0.0.1'); }, /did not say/]]) {
    const { said, given } = parts({ look: () => 2, jobs });
    assert.equal((await wholeRun(given)).code, EXITS.failed);
    assert.match(last(said), /^\[whole\] RESULT 1: NOT a success, and something may have been sent: "look" did not succeed \(exit 2\); /);
    assert.match(last(said), why);
    assert.doesNotMatch(said.join('\n'), /password/);
  }
  // Nor may the question itself end the command before its last line: one that throws at once, and one that is never answered.
  for (const jobs of [() => { throw new Error('/home/somebody/.rig/testnet.env does not exist yet'); }, () => new Promise(() => {})]) {
    const { said, given } = parts({ start: () => { throw new Error('Docker is not running'); } });
    assert.equal((await wholeRun({ ...given, jobs, answerMs: 20 })).code, EXITS.failed);
    assert.equal(last(said), '[whole] RESULT 1: NOT a success, and something may have been sent: Docker is not running; its database did not say whether it holds payment jobs');
  }
  // The real question, in a copy that has no settings file yet: a promise that is rejected, and nothing thrown at once.
  const asked = payoutJobs('testnet', { settings: () => { throw new Error('does not exist yet'); } });
  await assert.rejects(asked, /does not exist yet/);
});

test('told to stop: what runs is waited for, nothing further begins, and the copy is stopped', async () => {
  for (const [n, name] of NAMES.entries()) {
    if (name === 'start') continue; // below
    let tell;
    const told = new Promise((done) => { tell = done; });
    const { did, given } = parts({ [name]: async (list) => { tell('SIGTERM'); await new Promise((done) => setTimeout(done, 10)); list.push(`${name} is over`); return name === 'look' ? 1 : 0; } });
    const { code, why, over } = await wholeRun({ ...given, told });
    assert.deepEqual([code, over], [name === 'look' ? EXITS.nothingSent : EXITS.failed, true]);
    assert.match(why, new RegExp(`told to stop \\(SIGTERM\\), during "${name}"`));
    assert.deepEqual(did, [...NAMES.slice(0, n + 1), `${name} is over`, 'end']);
  }
  // In the pause between two looks: the pause is not waited for, and there is no second look.
  let tell;
  const told = new Promise((done) => { tell = done; });
  const paused = parts({ look: () => 1, pause: () => { tell('SIGINT'); return new Promise(() => {}); } });
  assert.equal((await wholeRun({ ...paused.given, told })).code, EXITS.nothingSent);
  assert.deepEqual(paused.did, ['start', 'look', 'pause', 'end']);
  const { did, given } = parts();
  assert.equal((await wholeRun({ ...given, told: Promise.resolve('SIGINT') })).code, EXITS.nothingSent);
  assert.ok(!did.includes('play') && did.at(-1) === 'end', 'before it began: nothing that spends');
});

test('told to stop while the copy is starting: it is not waited for, and stopped once more when the start is over', async () => {
  const during = () => {
    let tell;
    const told = new Promise((done) => { tell = done; });
    return { told, tell };
  };
  const one = during();
  const slow = parts({ start: async (list) => { one.tell('SIGINT'); await new Promise((done) => setTimeout(done, 15)); list.push('the start brought a process up'); return 0; } });
  assert.equal((await wholeRun({ ...slow.given, told: one.told })).code, EXITS.nothingSent);
  assert.deepEqual(slow.did, ['start', 'end', 'the start brought a process up', 'end']);
  // One that is not over after the grace can still bring the copy up behind the last stop: a failure, and said.
  const two = during();
  const never = parts({ start: () => { two.tell('SIGINT'); return new Promise(() => {}); } });
  const { code, starting } = await wholeRun({ ...never.given, told: two.told });
  assert.deepEqual([code, starting], [EXITS.failed, true]);
  assert.deepEqual(never.did, ['start', 'end', 'end']);
  assert.match(never.said.join('\n'), /THE START IS STILL NOT OVER[^]*Run now, in this folder: RIG_PORT_OFFSET=8600 /);
  assert.match(last(never.said), /RESULT 1: .*its start is not over/);
});

test('the command starts nothing without its settings, on whichever ledger, and says which exit it is', () => {
  const file = fileURLToPath(new URL('./whole.mjs', import.meta.url));
  const before = Object.fromEntries(['testnet', 'sim'].map((mode) => [mode, existsSync(noteOf(mode))]));
  const { RIG_JUDGE_TESTNET: _asked, RIG_CAPTURE_DIR: _folder, RIG_JUDGE_MOST_DISTRIBUTION_XLM: _most, RIG_PUBLIC_ORIGIN: _origin, ...env } = process.env;
  for (const [args, more, why] of [
    [[], {}, /RIG_JUDGE_TESTNET=1/],
    [[], { RIG_JUDGE_TESTNET: '1' }, /RIG_CAPTURE_DIR has to name a new folder/],
    [[], { RIG_JUDGE_TESTNET: '1', RIG_CAPTURE_DIR: '/tmp/ng-whole-never-made' }, /RIG_JUDGE_MOST_DISTRIBUTION_XLM has to say the most XLM/],
    [['--simulation'], { RIG_JUDGE_TESTNET: '1' }, /--simulation plays on the local simulation only/],
    // A letter wrong in --simulation must not play on Testnet. One of the three settings is left out on purpose: if this refusal
    // were ever broken, the next one would still keep this test from starting a run that spends.
    [['--simulatoin'], { RIG_JUDGE_TESTNET: '1', RIG_CAPTURE_DIR: '/tmp/ng-whole-never-made' }, /it knows --simulation and no other argument \(--simulatoin\)/],
    [['--simulation', '--simulation'], {}, /no other argument/],
    [['--simulation'], { RIG_PUBLIC_ORIGIN: 'http://192.168.1.20:25173' }, /would open the copy to other machines/],
  ]) {
    const { status, stderr, stdout } = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', env: { ...env, RIG_PORT_OFFSET: '2991', ...more } });
    assert.equal(status, EXITS.refused);
    assert.match(stderr, why);
    assert.match(stderr, /^\[whole\] RESULT 2: not started: [^]*Nothing was started and nothing was sent\.\n$/);
    assert.equal(stdout, '');
  }
  for (const mode of ['testnet', 'sim']) assert.equal(existsSync(noteOf(mode)), before[mode], 'and leaves no note');
  assert.deepEqual(['testnet', 'sim'].map((mode) => relative(RIG_DIR, noteOf(mode))), ['judge-whole-testnet.json', 'judge-whole-sim.json']);
});

test('the two ledgers differ in their commands alone, and neither wipes, mails or takes a real wallet', () => {
  assert.deepEqual(RUNS.testnet, {
    look: [['tests/rig/judge-testnet/step0.mjs'], { RIG_JUDGE_TESTNET_STEP0: '1' }],
    play: [['tests/rig/judge-testnet/run.mjs'], {}],
    // --settings rig: this copy's own database and account, whatever the shell names.
    check: [['scripts/rig/ledger-check.mjs', '--mode', 'testnet', '--settings', 'rig', '--json'], {}],
    pauseMs: 90_000,
  });
  assert.deepEqual(Object.keys(RUNS.sim), Object.keys(RUNS.testnet));
  assert.doesNotMatch(JSON.stringify(RUNS.sim), /testnet/);
  const code = readFileSync(new URL('./whole.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /realMail|realWallet|rig:reset|--db/);
  assert.equal(code.match(/startRig\(/g).length, 1);
});

test('a second start in the same folder and a copy that runs already are refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-whole-'));
  try {
    const given = { args: ['--simulation'], mode: 'sim', offset: 2991, env: {}, note: join(dir, 'note.json'), free: async () => true };
    assert.equal(await refusal(given), null);
    assert.match(await refusal({ ...given, free: async () => false }), /something runs at the ports of this copy already \(sim, mail, api, worker, sched, web\)\. It is not touched/);
    writeFileSync(given.note, '{}');
    assert.match(await refusal(given), /says that it was started from this folder before, and it plays once/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a signal to the whole group does not end the program that is stopping the copy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-whole-group-'));
  try {
    const script = join(dir, 'down.mjs');
    writeFileSync(script, "console.log('stopping'); setTimeout(() => { console.log('the copy is down'); process.exit(0); }, 600);");
    const halt = new URL('./halt.mjs', import.meta.url).href;
    // The command, in a group of its own as a runner starts it. It hears the signals itself, as whole.mjs does.
    const command = spawn(process.execPath, ['--input-type=module', '-e', `import { stopCopy } from '${halt}'; process.on('SIGINT', () => {}); console.log('stopped: ' + (await stopCopy('sim', 2991, { script: '${script}' })));`], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
    let said = '';
    const ended = new Promise((done) => command.once('close', done));
    await new Promise((done) => command.stdout.on('data', (data) => { said += data; if (said.includes('stopping')) done(); }));
    for (let n = 0; n < 3; n += 1) process.kill(-command.pid, 'SIGINT');
    assert.equal(await ended, 0);
    assert.match(said, /stopping\nthe copy is down\nstopped: true/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
