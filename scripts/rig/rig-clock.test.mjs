import assert from 'node:assert/strict';
import { test } from 'node:test';
import { derivedSettings } from './lib/envfile.mjs';
import { clockEnv } from './rig-clock.mjs';

test('rig:clock moves the clock file the launcher gave that copy of the rig', () => {
  for (const offset of [0, 1000]) {
    const launcher = derivedSettings('sim', offset, { RIG_DB_PASSWORD: 'x' });
    assert.equal(clockEnv(offset).NOVAGIFT_CLOCK_FILE, launcher.NOVAGIFT_CLOCK_FILE, `offset ${offset}`);
  }
  assert.equal(clockEnv(0).NOVAGIFT_CLOCK_FILE, '.rig/clock.sim');
  assert.equal(clockEnv(1000).NOVAGIFT_CLOCK_FILE, '.rig/clock.sim-1000');
  assert.equal(clockEnv(0).NOVAGIFT_TEST_CLOCK, '1');
});
