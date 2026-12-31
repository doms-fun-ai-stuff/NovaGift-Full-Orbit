import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseShift, describeOffset, runClock } from './clock.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ng-clock-'));
const file = join(dir, 'clock.sim');
const cli = fileURLToPath(new URL('./clock.mjs', import.meta.url));
const env = { NOVAGIFT_CLOCK_FILE: file, NOVAGIFT_TEST_CLOCK: '1' };

test.after(() => rmSync(dir, { recursive: true, force: true }));

test('shifts parse with units and a sign', () => {
  assert.equal(parseShift('+61m'), 61 * 60_000);
  assert.equal(parseShift('+5d'), 5 * 86_400_000);
  assert.equal(parseShift('-2h'), -7_200_000);
  assert.equal(parseShift('+30s'), 30_000);
  for (const bad of ['61m', '+1.5h', '+1w', '', undefined, '+-1m']) assert.equal(parseShift(bad), null);
});

test('offsets are described in words', () => {
  assert.equal(describeOffset(0), 'none');
  assert.equal(describeOffset(86_400_000 + 3_600_000 + 61_000), '+1d 1h 1m 1s');
  assert.equal(describeOffset(-3_660_000), '-1h 1m');
});

test('shifts add up, show leaves the file alone and reset returns to real time', () => {
  assert.equal(runClock(['+61m'], env).code, 0);
  assert.equal(runClock(['+5d'], env).code, 0);
  assert.equal(readFileSync(file, 'utf8').trim(), String(61 * 60_000 + 5 * 86_400_000));
  const shown = runClock(['show'], env);
  assert.match(shown.lines[0], /^offset \+5d 1h 1m \(\d+ ms\); business time \d{4}-/);
  assert.equal(readFileSync(file, 'utf8').trim(), String(61 * 60_000 + 5 * 86_400_000));
  assert.equal(runClock(['reset'], env).code, 0);
  assert.equal(readFileSync(file, 'utf8').trim(), '0');
});

test('refuses production, a missing clock file setting and bad input', () => {
  writeFileSync(file, '42\n');
  assert.equal(runClock(['+1h'], { ...env, NODE_ENV: 'production' }).code, 1);
  assert.equal(readFileSync(file, 'utf8').trim(), '42');
  assert.equal(runClock(['+1h'], { NOVAGIFT_TEST_CLOCK: '1' }).code, 1);
  assert.equal(runClock(['soon'], env).code, 2);
  assert.equal(runClock(['+1h', '+2h'], env).code, 2);
});

test('warns when the app would ignore the offset', () => {
  const { lines } = runClock(['show'], { NOVAGIFT_CLOCK_FILE: file });
  assert.match(lines[1], /NOVAGIFT_TEST_CLOCK/);
});

test('the command line writes the file and exits non-zero on refusal', () => {
  writeFileSync(file, '0\n');
  const out = execFileSync(process.execPath, [cli, '+61m'], { env: { ...env, PATH: process.env.PATH }, encoding: 'utf8' });
  assert.match(out, /offset \+1h 1m/);
  assert.equal(readFileSync(file, 'utf8').trim(), String(61 * 60_000));
  assert.throws(() => execFileSync(process.execPath, [cli, '+1m'], { env: { ...env, NODE_ENV: 'production' }, stdio: 'pipe' }));
});
