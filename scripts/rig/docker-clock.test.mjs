import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDockerClockArgs } from './docker-clock.mjs';

test('docker:clock takes rig:clock arguments, plus --test anywhere', () => {
  assert.deepEqual(parseDockerClockArgs(['+2h']), { test: false, args: ['+2h'] });
  assert.deepEqual(parseDockerClockArgs(['--test', '+2h']), { test: true, args: ['+2h'] });
  assert.deepEqual(parseDockerClockArgs(['reset', '--test']), { test: true, args: ['reset'] });
});
