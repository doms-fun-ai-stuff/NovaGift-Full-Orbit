import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TURNS_A_WINDOW, UNSEEN_MS, WINDOW_MS, counted, readTurns, stands, takeCreationTurns } from './creation-turns.mjs';

const SERVER_LIMIT = 10;
const SERVER_WINDOW_MS = 60_000;

/**
 * The processes of a rehearsal and the server, on one clock, in milliseconds. Each request wants a turn at `wantAt`,
 * asks again every second until it has one, reaches the server `toArrival` later and is seen answered `toAnswer` after
 * that. The server counts arrivals as express-rate-limit does: a 60 s window opens with the first arrival after the
 * last window closed, and the eleventh arrival of a window is refused.
 * `countFrom`: 'answer' is the rule of creation-turns.mjs; 'turn' is the rule it replaces (a turn counted from the
 * moment it was taken).
 */
function run(requests, countFrom) {
  const events = requests.map((request, n) => ({ at: request.wantAt, kind: 'ask', n }));
  let written = '';
  let [opened, inWindow, fullest, refused] = [-Infinity, 0, 0, 0];
  while (events.length) {
    events.sort((a, b) => a.at - b.at);
    const { at, kind, n } = events.shift();
    const request = requests[n];
    if (kind === 'ask') {
      const given = counted(readTurns(written), at).length < TURNS_A_WINDOW;
      if (given) written += 'taken ' + n + ' ' + at + '\n' + (countFrom === 'turn' ? 'answered ' + n + ' ' + at + '\n' : '');
      events.push(given ? { at: at + request.toArrival, kind: 'arrive', n } : { at: at + 1000, kind: 'ask', n });
    } else if (kind === 'arrive') {
      if (at >= opened + SERVER_WINDOW_MS) [opened, inWindow] = [at, 0];
      inWindow += 1;
      fullest = Math.max(fullest, inWindow);
      if (inWindow > SERVER_LIMIT) refused += 1;
      events.push({ at: at + request.toAnswer, kind: 'answer', n });
    } else written += 'answered ' + n + ' ' + at + '\n';
  }
  return { fullest, refused };
}

/** Two bursts of nine, as the first exchange starts: every sender wants a turn at once, and again when the first are done. */
const twoBursts = (firstLateMs) => [
  ...Array.from({ length: 9 }, () => ({ wantAt: 0, toArrival: firstLateMs, toAnswer: 20 })),
  ...Array.from({ length: 9 }, () => ({ wantAt: 5_000, toArrival: 0, toAnswer: 20 })),
];

/** A turns file of its own and a clock that only moves when somebody waits. */
async function withFile(body) {
  const dir = mkdtempSync(join(tmpdir(), 'creation-turns-'));
  const clock = { at: 1_000_000 };
  try {
    await body(join(dir, 'turns'), clock, { now: () => clock.at, sleep: async (ms) => void (clock.at += ms) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a turn counts for 61 s from the moment its request was answered, not from the moment it was taken', () => {
  const turns = readTurns('taken a 0\nanswered a 8000\n');
  assert.equal(counted(turns, 8_000 + WINDOW_MS - 1).length, 1);
  assert.equal(counted(turns, 8_000 + WINDOW_MS).length, 0);
});

test('a turn whose request is still on its way counts, however long ago it was taken; one never seen answered gives its place back after 150 s and one window', () => {
  const turns = readTurns('taken a 0\n');
  assert.equal(counted(turns, UNSEEN_MS + WINDOW_MS - 1).length, 1);
  assert.equal(counted(turns, UNSEEN_MS + WINDOW_MS).length, 0);
});

test('the first note that a request was answered stands; a returned turn is gone; a note for no turn and a line cut short say nothing', () => {
  assert.deepEqual(readTurns('taken a 0\ntaken b 1\nanswered a 500\nanswered a 9000\nanswered nobody 700\nreturned b 2\ntaken c 3\ntaken d'), [
    { id: 'a', takenAt: 0, answeredAt: 500 },
    { id: 'c', takenAt: 3 },
  ]);
});

test('when two processes write in the same moment, the order of the lines decides who has the last place', () => {
  const eight = Array.from({ length: 8 }, (_, n) => 'taken t' + n + ' 0\n').join('');
  const both = readTurns(eight + 'taken first 10\ntaken second 10\n');
  assert.equal(stands(both, 'first', 20), true);
  assert.equal(stands(both, 'second', 20), false);
});

test('the rule this replaces: a first burst that reaches the server 3 s late has eight of the next nine refused', () => {
  assert.deepEqual(run(twoBursts(0), 'turn'), { fullest: 9, refused: 0 }, 'on a quiet machine it held');
  assert.deepEqual(run(twoBursts(3_000), 'turn'), { fullest: 18, refused: 8 });
});

test('the same late first burst, with turns counted from the answer: nothing is refused and no window holds more than nine', () => {
  assert.deepEqual(run(twoBursts(0), 'answer'), { fullest: 9, refused: 0 });
  assert.deepEqual(run(twoBursts(3_000), 'answer'), { fullest: 9, refused: 0 });
  assert.deepEqual(run(twoBursts(45_000), 'answer'), { fullest: 9, refused: 0 });
});

test('whatever a slow machine does to each request (up to 40 s to arrive, 20 s to be seen answered), no window of the server holds more than nine', () => {
  // A small generator with a fixed start, so a failure can be run again.
  let drawn = 20261224;
  const random = () => ((drawn = (drawn * 1103515245 + 12345) % 2147483648) / 2147483648);
  let worstOld = 0;
  for (let schedule = 0; schedule < 50; schedule += 1) {
    const requests = Array.from({ length: 45 }, () => ({
      wantAt: Math.floor(random() * 240_000),
      toArrival: Math.floor(random() ** 3 * 40_000),
      toAnswer: Math.floor(random() ** 3 * 20_000),
    }));
    const { fullest, refused } = run(requests, 'answer');
    assert.equal(refused, 0, 'schedule ' + schedule);
    assert.ok(fullest <= TURNS_A_WINDOW, 'schedule ' + schedule + ' put ' + fullest + ' in one window');
    worstOld = Math.max(worstOld, run(requests, 'turn').fullest);
  }
  assert.ok(worstOld > SERVER_LIMIT, 'the same schedules do break the rule this replaces (fullest window ' + worstOld + ')');
});

test('nine turns cost no waiting; the tenth waits until 61 s after the first answers', () =>
  withFile(async (file, clock, virtual) => {
    const answered = [];
    for (let n = 0; n < TURNS_A_WINDOW; n += 1) answered.push(await takeCreationTurns(file, 1, virtual));
    assert.equal(clock.at, 1_000_000);
    clock.at += 4_000; // the nine requests are answered four seconds after their turns were taken
    for (const note of answered) note();
    clock.at += 5_000;
    answered[0](); // a second note changes nothing
    assert.ok(readTurns(readFileSync(file, 'utf8')).every((turn) => turn.takenAt === 1_000_000 && turn.answeredAt === 1_004_000));
    await takeCreationTurns(file, 1, virtual);
    assert.equal(clock.at, 1_004_000 + WINDOW_MS);
  }));

test('an event takes its two turns together or not at all, so nobody waits for a second turn while holding a first', () =>
  withFile(async (file, clock, virtual) => {
    for (let n = 0; n < TURNS_A_WINDOW - 1; n += 1) (await takeCreationTurns(file, 1, virtual))();
    const event = takeCreationTurns(file, 2, virtual);
    assert.equal(readTurns(readFileSync(file, 'utf8')).length, TURNS_A_WINDOW - 1, 'one place is left: neither of the two is taken');
    await event;
    assert.equal(clock.at, 1_000_000 + WINDOW_MS);
    await assert.rejects(takeCreationTurns(file, TURNS_A_WINDOW + 1, virtual), /10 turns were asked for at once/);
  }));

test('turns from before the clock was set back hold nobody up; a clock set back by some seconds still counts them', () =>
  withFile(async (file, clock) => {
    const taken = (name, at) => appendFileSync(file, Array.from({ length: 9 }, (_, n) => 'taken ' + name + n + ' ' + at + '\nanswered ' + name + n + ' ' + at + '\n').join(''));
    const sleep = async (ms) => {
      clock.at += ms;
      assert.ok(clock.at < 1_000_000 + 10 * WINDOW_MS, 'still waiting for a turn after ten windows');
    };
    const virtual = { now: () => clock.at, sleep };
    taken('weeksAhead', clock.at + 23 * 86_400_000);
    await takeCreationTurns(file, 1, virtual);
    assert.equal(clock.at, 1_000_000);
    taken('secondsAhead', clock.at + 5_000);
    await takeCreationTurns(file, 1, virtual);
    assert.equal(clock.at, 1_005_000 + WINDOW_MS);
  }));

test('nine turns left behind by a process that was stopped hold the next one up for 150 s and one window, and no longer', () =>
  withFile(async (file, clock, virtual) => {
    appendFileSync(file, Array.from({ length: 9 }, (_, n) => 'taken gone' + n + ' ' + clock.at + '\n').join(''));
    await takeCreationTurns(file, 1, virtual);
    assert.equal(clock.at, 1_000_000 + UNSEEN_MS + WINDOW_MS);
  }));

test('six processes that ask for thirty turns in the same moment are given nine', () =>
  withFile(async (file) => {
    const asks = `import { takeCreationTurns } from ${JSON.stringify(new URL('./creation-turns.mjs', import.meta.url).href)};
      for (let n = 0; n < 5; n += 1) takeCreationTurns(${JSON.stringify(file)}).then(() => process.stdout.write('given '));
      setTimeout(() => process.exit(0), 4000);`;
    const given = await Promise.all(Array.from({ length: 6 }, () => new Promise((done) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', asks], { stdio: ['ignore', 'pipe', 'inherit'] });
      let said = '';
      child.stdout.on('data', (chunk) => (said += chunk));
      child.on('close', () => done(said.split(' ').length - 1));
    })));
    assert.equal(given.reduce((sum, n) => sum + n, 0), TURNS_A_WINDOW);
  }));
