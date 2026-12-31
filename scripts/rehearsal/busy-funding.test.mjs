// The busy-evening wrapper (busy-funding.mjs): what it refuses before a rig starts, that neither it nor its spec ever
// resets the copy, how it reads a browser report, and that the spec keeps the owner's cases findable by name with the
// safety assertions above every declared defect. No command here gets as far as starting a rig.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../rig/lib/config.mjs';
import { REPORT, SPEC, cases, copyProblem, passed, tally } from './busy-funding.mjs';

const command = (env, ...args) => spawnSync(process.execPath, ['scripts/rehearsal/busy-funding.mjs', ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } });
const source = (file) => readFileSync(join(ROOT, file), 'utf8');
/** The spec's top-level tests: title and body. */
const specTests = () => source(SPEC).split(/^(?=test\(')/m).filter((block) => block.startsWith("test('")).map((body) => ({ title: /^test\('((?:[^'\\]|\\.)+)'/.exec(body)[1].replace(/\\'/g, "'"), body }));

test('the demo rig, another mode and any argument are refused before anything starts', () => {
  for (const [env, args, wanted] of [
    [{ RIG_PORT_OFFSET: '0' }, [], /RIG_PORT_OFFSET=0 is the demo rig/],
    [{ RIG_PORT_OFFSET: '' }, [], /RIG_PORT_OFFSET=0 is the demo rig/],
    [{ RIG_PORT_OFFSET: '19990', RIG_MODE: 'testnet' }, [], /simulated ledger only/],
    [{ RIG_PORT_OFFSET: '19990' }, ['--reset'], /takes no arguments/],
    [{ RIG_PORT_OFFSET: '19990' }, ['A'], /takes no arguments/],
  ]) {
    const { status, stdout, stderr } = command(env, ...args);
    assert.equal(status, 2, JSON.stringify([env, args]) + ': ' + stderr);
    assert.match(stderr, wanted);
    assert.equal(stdout, '', 'nothing was started');
  }
  const { status, stderr } = command({ RIG_PORT_OFFSET: 'none' });
  assert.equal(status, 1);
  assert.match(stderr, /RIG_PORT_OFFSET must be a whole number/);
  assert.deepEqual([copyProblem(5600), copyProblem(5600, 'sim')], [null, null]);
});

test('neither the wrapper nor the spec ever resets the copy or its clock', () => {
  for (const file of ['scripts/rehearsal/busy-funding.mjs', SPEC]) {
    const code = source(file).split('\n').filter((line) => !/^\s*(\/\/|\/?\*)/.test(line)).join('\n'); // the comments say that it never does
    assert.doesNotMatch(code, /rig:reset|reset\.mjs|dropDatabase|removeLedgersFor|resetClock|moveClock/, file);
  }
});

test('the three cases the owner listed can be found by name, the hidden deposit in its two variants', () => {
  const titles = specTests().map(({ title }) => title);
  const named = (words) => titles.filter((title) => title.includes(words));
  assert.equal(named('a new project after 250 payouts').length, 1, titles.join('\n'));
  assert.equal(named('repeated projects without a reset').length, 1, titles.join('\n'));
  const hidden = named('an earlier deposit hidden behind more than 250 later transactions');
  assert.deepEqual(hidden.map((title) => /of (the shared funding account|the organizer's own account)/.exec(title)?.[1]), ['the shared funding account', "the organizer's own account"], titles.join('\n'));
});

test('in every case the safety assertions stand above the declared defect, and each declaration is one block with its cause', () => {
  const tests = specTests();
  assert.ok(tests.length >= 5, tests.length + ' tests found');
  for (const { title, body } of tests) {
    assert.match(body, /SAFETY/, title + ' asserts the safety side');
    const declarations = [...body.matchAll(/^.*test\.fail\(.*$/gm)].map(([line]) => line);
    assert.ok(declarations.length <= 1, title + ' declares one defect at most');
    for (const line of declarations) {
      assert.match(line, /^  test\.fail\(true, '[A-Z]\d?: [^']{40,}'\);$/, title + ': one line, with the cause');
      assert.match(body, /\n\n  \/\/ DECLARED DEFECT [^\n]+\n  test\.fail\(true, [^\n]+\n\n/, title + ': a block of its own, easy to delete');
      assert.ok(body.indexOf('SAFETY first') < body.indexOf('test.fail('), title + ': safety first');
    }
  }
});

test('a browser report is read case by case: a declared failure, one that passed after all, a real failure, a skip', () => {
  const one = (title, expectedStatus, status, cause) => ({ title, tests: [{ expectedStatus, results: [{ status }], annotations: cause ? [{ type: 'fail', description: cause }] : [] }] });
  const report = {
    suites: [{
      specs: [one('A', 'failed', 'failed', 'A: the cause'), one('B2', 'passed', 'passed')],
      suites: [{ specs: [one('C', 'failed', 'passed', 'C: the cause'), one('S', 'passed', 'timedOut'), one('left out', 'skipped', 'skipped')] }],
    }],
  };
  const list = cases(report);
  assert.deepEqual(list, [
    { title: 'A', outcome: 'failed as declared', cause: 'A: the cause' },
    { title: 'B2', outcome: 'passed' },
    { title: 'C', outcome: 'PASSED, though declared to fail', cause: 'C: the cause' },
    { title: 'S', outcome: 'FAILED' },
    { title: 'left out', outcome: 'skipped' },
  ]);
  assert.deepEqual(tally(list), { 'failed as declared': 1, passed: 1, 'PASSED, though declared to fail': 1, FAILED: 1, skipped: 1 });
  assert.deepEqual([cases(null), cases({})], [[], []]);
});

test('a run passes only when the browser run ran and nothing failed', () => {
  const money = { name: 'ledger:check', browser: false, problem: null };
  const browser = { name: 'the busy evening in the browser', browser: true, problem: null };
  assert.equal(passed([browser, money]), true);
  assert.equal(passed([]), false);
  assert.equal(passed([money]), false);
  assert.equal(passed([{ ...browser, problem: '1 test(s) failed' }, money]), false);
  assert.equal(passed([browser, { ...money, problem: 'exit 1' }]), false);
});

test('the report it reads is the one the rehearsal reads for its list of known defects', () => {
  assert.equal(REPORT, 'test-results/rehearsal-browser-busy-funding.json');
  assert.match(source('scripts/rehearsal/run.mjs'), /'test-results\/rehearsal-browser-busy-funding\.json'/);
});
