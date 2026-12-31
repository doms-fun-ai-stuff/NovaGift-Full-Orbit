// node --test tests/rig/usdc/support/cleanup.test.mjs
// A run that could not prove its rig stopped and wiped does not pass, and does not say that it did. No rig is needed: the
// judgement is pure, and the three runners are read as text.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { judgeCleanup } from './cleanup.mjs';

const facts = (over = {}) => ({ claimed: true, down: 0, reset: 0, downWithDatabase: 0, ...over });
/** The words without the one phrase that denies it: what is left must not say "stopped". */
const claimsStopped = (words) => words.replaceAll('NOT proven stopped', '').includes('stopped');

test('everything ended with 0: the words and the old field are what they always were', () => {
  assert.deepEqual(judgeCleanup(facts()), { ok: true, rigAfter: 'wiped', words: 'stopped, wiped', record: { claimed: true, down: 0, reset: 0, downWithDatabase: 0, ok: true } });
});

test('the last stop ended with 1: the run fails and nothing says that the rig stopped, although it was wiped', () => {
  const judged = judgeCleanup(facts({ downWithDatabase: 1 }));
  assert.equal(judged.ok, false);
  assert.equal(judged.words, 'NOT proven stopped: the last stop ended with 1; wiped');
  assert.equal(claimsStopped(judged.words), false);
  assert.equal(judged.rigAfter, 'wiped', 'the old field speaks of the wipe alone, as before');
  assert.deepEqual(judged.record, { claimed: true, down: 0, reset: 0, downWithDatabase: 1, ok: false });
});

test('the reset ended with 1: the run fails, stopped or not', () => {
  const judged = judgeCleanup(facts({ reset: 1 }));
  assert.equal(judged.ok, false);
  assert.equal(judged.rigAfter, 'NOT wiped: rig:reset failed');
  assert.equal(judged.words, 'stopped, NOT wiped: rig:reset failed');
  const neither = judgeCleanup(facts({ down: 1, reset: 1, downWithDatabase: 1 }));
  assert.equal(neither.ok, false);
  assert.equal(neither.words, 'NOT proven stopped: the last stop ended with 1; NOT wiped: rig:reset failed; the first stop ended with 1');
});

test('the offset was refused: no step was run, and none is claimed', () => {
  const judged = judgeCleanup({ claimed: false, down: null, reset: null, downWithDatabase: null });
  assert.equal(judged.ok, false);
  assert.equal(judged.rigAfter, 'not wiped: the offset was refused');
  assert.equal(judged.words, 'NOT proven stopped, not wiped: the offset was refused');
  assert.deepEqual(judged.record, { claimed: false, down: null, reset: null, downWithDatabase: null, ok: false });
  assert.equal(judgeCleanup(facts({ claimed: undefined })).ok, false, 'an offset nobody proved is a refused one');
});

test('the first stop ended with 1 and the last with 0: the last one looked at everything again, so the run may pass, and the 1 is named', () => {
  const judged = judgeCleanup(facts({ down: 1 }));
  assert.equal(judged.ok, true);
  assert.equal(judged.rigAfter, 'wiped');
  assert.equal(judged.words, 'stopped, wiped; the first stop ended with 1');
  assert.equal(judged.record.down, 1);
});

test('an exit code that is missing or is no number is a failure, never a 0', () => {
  for (const none of [undefined, null, NaN, '0', false, '']) {
    const [stop, reset] = [judgeCleanup(facts({ downWithDatabase: none })), judgeCleanup(facts({ reset: none }))];
    assert.equal(stop.ok, false, `the last stop: ${String(none)}`);
    assert.equal(stop.words, 'NOT proven stopped: the last stop gave no exit code; wiped');
    assert.equal(stop.record.downWithDatabase, null);
    assert.equal(reset.ok, false, `the reset: ${String(none)}`);
    assert.equal(reset.rigAfter, 'NOT wiped: rig:reset failed');
    assert.equal(judgeCleanup(facts({ down: none })).words, 'stopped, wiped; the first stop gave no exit code');
  }
  assert.equal(judgeCleanup().ok, false);
});

// The three runners, read as text: none of them throws an exit code of its last stop away.
for (const [name, record] of [['../run.mjs', /'runs\.json'.*rigCleanup: cleanup\.record/], ['../cases/run.mjs', /'results\.json'.*rigCleanup: cleanup\.record/], ['../crowd/run.mjs', null]]) {
  test(`${name.slice(3)} keeps the three exit codes, says what is known, and ends with 1 when the rig is not proven stopped and wiped`, () => {
    const code = readFileSync(new URL(name, import.meta.url), 'utf8').split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    const end = code.slice(code.indexOf('const left = { claimed: await claim('));
    assert.match(end, /^const left = \{ claimed: await claim\([^)]*\), down: null, reset: null, downWithDatabase: null \};\nif \(left\.claimed\) \{\n/);
    assert.match(end, /left\.down = npm\(process\.env, 'rig:down', '--', '--mode', 'sim'\);\n\s*left\.reset = npm\(process\.env, 'rig:reset', '--', '--yes'\);\n\s*left\.downWithDatabase = npm\(process\.env, 'rig:down', '--', '--mode', 'sim', '--db'\);\n\}\nconst cleanup = judgeCleanup\(left\);/);
    assert.match(end, /console\.log\(.*rig at offset .*cleanup\.words/);
    if (record) assert.match(end, record);
    assert.match(end, /\nconst ok = .*&& cleanup\.ok.*;\nprocess\.exit\(ok \? 0 : 1\);/);
  });
}
