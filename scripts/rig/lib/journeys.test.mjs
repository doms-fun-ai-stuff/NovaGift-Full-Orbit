import test from 'node:test';
import assert from 'node:assert/strict';
import { JOURNEYS, journeyProblem } from './journeys.mjs';

test('a journey whose tests all ran and passed has no problem', () => {
  assert.equal(journeyProblem({ expected: 1, skipped: 0, unexpected: 0, flaky: 0 }), null);
});

test('a skipped journey is not a pass, although Playwright exits 0 for it', () => {
  // The stats Playwright wrote when a test.skip inside a step skipped a whole journey on Testnet.
  assert.match(journeyProblem({ expected: 0, skipped: 1, unexpected: 0, flaky: 0 }), /skipped/);
  assert.match(journeyProblem({ expected: 1, skipped: 1, unexpected: 0, flaky: 0 }), /skipped/);
});

test('a failed, flaky, empty or missing report is not a pass', () => {
  assert.match(journeyProblem({ expected: 0, skipped: 0, unexpected: 1, flaky: 0 }), /failed/);
  assert.match(journeyProblem({ expected: 1, skipped: 0, unexpected: 0, flaky: 1 }), /retry/);
  assert.match(journeyProblem({ expected: 0, skipped: 0, unexpected: 0, flaky: 0 }), /no test ran/);
  assert.match(journeyProblem(null), /missing/);
});

test('every journey names a spec under tests/rig', () => {
  assert.ok(JOURNEYS.length >= 3);
  for (const journey of JOURNEYS) assert.match(journey.spec, /^tests\/rig\/[a-z-]+\.spec\.ts$/);
});
