import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { clockProblem, putClockBack } from './six-people-clock.mjs';

const HOUR = 3_600_000;
const copy = (t, ms) => {
  const dir = mkdtempSync(join(tmpdir(), 'six-people-clock-'));
  t.after(() => { chmodSync(dir, 0o700); rmSync(dir, { recursive: true, force: true }); });
  const file = join(dir, 'clock.sim-5600');
  if (ms !== undefined) writeFileSync(file, ms + '\n');
  return { dir, file, clock: { NOVAGIFT_CLOCK_FILE: file, NOVAGIFT_TEST_CLOCK: '1' } };
};

test('a run does not start on a clock that is moved already: it says how far, and the command to put it back', (t) => {
  assert.equal(clockProblem(copy(t).clock, 5600), null); // never moved: there is no file
  assert.equal(clockProblem(copy(t, 0).clock, 5600), null);
  for (const [ms, far] of [[53 * HOUR, '+2d 5h'], [-2 * HOUR, '-2h']]) {
    const { clock, file } = copy(t, ms);
    const why = clockProblem(clock, 5600);
    assert.ok(why.includes(far) && why.includes('RIG_PORT_OFFSET=5600 npm run rig:clock -- reset'), why);
    assert.equal(why.includes('\n'), false);
    assert.equal(readFileSync(file, 'utf8').trim(), String(ms), 'it is the person who puts it back, not the run that finds it');
  }
});

test('the clock goes back to zero and the line says how far it was; nothing is said when it had not moved', (t) => {
  const { clock, file } = copy(t, 53 * HOUR);
  assert.match(putClockBack(clock, 5600), /\+2d 5h.*back to real time/);
  assert.equal(readFileSync(file, 'utf8').trim(), '0');
  assert.equal(putClockBack(clock, 5600), null);
  assert.equal(putClockBack(copy(t).clock, 5600), null);
});

test('a clock that cannot be put back is told in one line with the command, and does not throw', (t) => {
  const { clock, dir, file } = copy(t, 26 * HOUR);
  chmodSync(dir, 0o500);
  const line = putClockBack(clock, 5600);
  assert.ok(line.includes('NOT') && line.includes('+1d 2h') && line.includes('RIG_PORT_OFFSET=5600 npm run rig:clock -- reset'), line);
  assert.equal(line.includes('\n'), false);
  assert.equal(readFileSync(file, 'utf8').trim(), String(26 * HOUR));
});

/** A process that keeps the clock as the run does, moves it by 26 hours and then ends in one of its ways. */
function ending(t, how) {
  const { clock, file, dir } = copy(t, 0);
  const script = `
    import { clockGoesBackAtTheEnd } from ${JSON.stringify(new URL('./six-people-clock.mjs', import.meta.url).href)};
    import { runClock } from ${JSON.stringify(new URL('../../rig/clock.mjs', import.meta.url).href)};
    const clock = ${JSON.stringify(clock)};
    clockGoesBackAtTheEnd(clock, 5600, (line) => console.log(line));
    process.once('SIGINT', () => process.exit(130));
    runClock(['+26h'], clock);
    console.log('moved');
    ${how}
  `;
  mkdirSync(dir, { recursive: true });
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
    let said = '';
    let whileItRan = null;
    child.stdout.on('data', (chunk) => {
      said += chunk;
      if (whileItRan === null && said.includes('moved')) {
        whileItRan = readFileSync(file, 'utf8').trim();
        if (how.includes('Ctrl+C')) child.kill('SIGINT');
      }
    });
    child.on('close', (code) => done({ code, said, whileItRan, after: readFileSync(file, 'utf8').trim() }));
  });
}

test('it goes back however the run ends: at its end, after a failure, on Ctrl+C and when the program itself breaks', async (t) => {
  const ways = { 'at its end': ['setTimeout(() => process.exit(0), 200);', 0], 'after a failure': ['setTimeout(() => process.exit(1), 200);', 1], 'on Ctrl+C': ['setInterval(() => {}, 1000); // Ctrl+C', 130], 'when it breaks': ["setTimeout(() => { throw new Error('broken'); }, 200);", 1] };
  for (const [name, [how, code]] of Object.entries(ways)) {
    const end = await ending(t, how);
    assert.deepEqual([end.code, end.whileItRan, end.after], [code, String(26 * HOUR), '0'], name + ': ' + end.said);
    assert.equal(end.said.match(/back to real time/g)?.length, 1, name + ' says it once');
  }
});
