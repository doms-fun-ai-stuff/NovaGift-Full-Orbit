// first-exchange.mjs once reported success for a part name it did not know: no browser journey ran, the money check
// passed, and the exit code was 0. The commands here end before a rig starts: RIG_PORT_OFFSET is not a number, which
// stops the runner right after it has read its part names.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../rig/lib/config.mjs';
import { PARTS, bellSummary, hasPayouts, passed, planRuns } from './first-exchange.mjs';

const command = (...args) => spawnSync(process.execPath, ['scripts/rehearsal/first-exchange.mjs', ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, RIG_PORT_OFFSET: 'none' } });

test('a name that is not a part is refused with the list of parts, alone or beside a good one', () => {
  for (const args of [['X'], ['r'], ['R1'], ['E7'], ['C D'], ['R', 'X'], [''], ['--help']]) {
    const { status, stderr } = command(...args);
    assert.equal(status, 2, `${JSON.stringify(args)}: ${stderr}`);
    assert.match(stderr, /Unknown part: ".*"\. Parts: A, B, C, D, E, F, M1, M2, M3, M4, P, R, W /);
  }
  assert.throws(() => planRuns(['R', 'X', 'Y']), /Unknown part: "X", "Y"\./);
});

test('every part, and no part at all, gets past the names', () => {
  for (const args of [[], ['R'], PARTS]) {
    const { status, stderr } = command(...args);
    assert.equal(status, 1);
    assert.match(stderr, /RIG_PORT_OFFSET must be a whole number/);
  }
});

test('every test of the spec belongs to exactly one run, and every part has a test', () => {
  const spec = readFileSync(join(ROOT, 'tests/rig/rehearsal/first-exchange.spec.ts'), 'utf8');
  const titles = [...spec.matchAll(/^\s*test\('([^']+)/gm)].map(([, title]) => title);
  assert.ok(titles.length >= 45, `${titles.length} titles found`);
  const matching = (runs, title) => runs.filter(({ grep }) => new RegExp(grep).test(title)).length;
  for (const title of titles) assert.equal(matching(planRuns([]), title), 1, title);
  for (const part of PARTS) {
    const runs = planRuns([part]);
    assert.ok(runs.length > 0, part);
    for (const { grep, label } of runs) assert.ok(titles.some((title) => new RegExp(grep).test(title)), `${part}, run ${label}`);
    for (const title of titles.filter((one) => matching(runs, one))) assert.ok(title.startsWith(part), `${part} also runs ${title}`);
  }
});

test('the parts that need the rig to themselves run after the others, in order', () => {
  const labels = (asked, alone) => planRuns(asked).filter((run) => run.alone === alone).map(({ label }) => label);
  assert.deepEqual([labels([], false), labels([], true)], [['B', 'E', 'E7', 'R'], ['P', 'A', 'CFM2D']]);
  assert.deepEqual([labels(['D', 'C', 'W'], false), labels(['D', 'C', 'W'], true)], [['R'], ['CD']]);
});

test('a run passes only when a browser journey ran and nothing failed', () => {
  const money = { name: 'ledger:check', browser: false, problem: null };
  const journey = { name: 'R', browser: true, problem: null };
  assert.equal(passed([journey, money]), true);
  assert.equal(passed([]), false);
  assert.equal(passed([money]), false);
  assert.equal(passed([{ ...journey, problem: 'no test ran' }, money]), false);
  assert.equal(passed([journey, { ...money, problem: 'exit 3' }]), false);
});

test('the bell summary takes every online tab, and nothing else, into its median and slowest', () => {
  assert.equal(bellSummary([{ onlineToBellMs: 9000 }]), null);
  assert.deepEqual(bellSummary([{ savedToOpenBellMs: 1000, savedToSecondTabMs: 6000 }, { savedToOpenBellMs: 3000 }, { onlineToBellMs: 1 }]), { samples: 3, medianMs: 3000, slowestMs: 6000, within5s: 2 });
  assert.equal(bellSummary([{ savedToOpenBellMs: 1000 }, { savedToOpenBellMs: 2000 }]).medianMs, 1500);
});

test('the beneficiary audit is left out only when no part pays a gift', () => {
  assert.deepEqual([[], ['A'], ['M2', 'R'], ['M2'], ['D', 'M2'], ['P']].map(hasPayouts), [true, true, true, false, false, false]);
});
