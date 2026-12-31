// npm run rehearsal:all without a rig: what it refuses before it starts anything, the order of its work, and what it calls
// passed. The rig is a list of what would have been done to it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../rig/lib/config.mjs';
import { GROUPS, NoRig, SWITCHES, allGreen, choosePlan, copyProblem, leftInShell, leftOut, neverRan, notReached, planProblems, resultOf, runPlan, runProblem, specFile, table, testsOf } from './lib/all-journeys-plan.mjs';

const RECORDER = pathToFileURL(join(ROOT, 'scripts/rehearsal/lib/recorded-run.mjs')).href;
/** One more file in the rehearsal folder, for this process only. */
const ONE_MORE_SPEC = 'data:text/javascript,' + encodeURIComponent(`
  import fs from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  const read = fs.readdirSync;
  fs.readdirSync = (path, ...more) => (String(path).endsWith('tests/rig/rehearsal') ? [...read(path, ...more), 'forgotten-journey.spec.ts'] : read(path, ...more));
  syncBuiltinESMExports();
`);

/** The command itself, with every program it would start written down instead. */
function command(args = [], { offset, preload = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'all-journeys-'));
  const record = join(dir, 'commands');
  try {
    const imports = [...preload, RECORDER].flatMap((module) => ['--import', module]);
    const env = { ...process.env, RIG_PORT_OFFSET: offset, REHEARSAL_RECORD: record };
    if (offset === undefined) delete env.RIG_PORT_OFFSET;
    const { status, stdout, stderr } = spawnSync(process.execPath, [...imports, 'scripts/rehearsal/all-journeys.mjs', ...args], { cwd: ROOT, encoding: 'utf8', env, timeout: 60_000 });
    return { status, output: stdout + stderr, done: existsSync(record) ? readFileSync(record, 'utf8') : '' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a spec that is in no group ends the command before it starts anything, with its name', () => {
  const { status, output, done } = command([], { offset: '19990', preload: [ONE_MORE_SPEC] });
  assert.equal(status, 2, output);
  assert.match(output, /Nothing was started: tests\/rig\/rehearsal\/forgotten-journey\.spec\.ts is in no group/);
  assert.equal(done, '', 'nothing was started, written or removed');
});

test('every spec file of the two folders is in a group, and every group names specs that exist', () => {
  const files = ['tests/rig', 'tests/rig/rehearsal'].flatMap((folder) => readdirSync(join(ROOT, folder)).filter((name) => name.endsWith('.spec.ts')).map((name) => `${folder}/${name}`));
  assert.deepEqual(planProblems(files), []);
  assert.deepEqual(planProblems(files.filter((file) => !file.endsWith('/controls.spec.ts'))), ['tests/rig/rehearsal/controls.spec.ts is in a group, but there is no such file']);
});

test('the demo copy, the copy of rehearsal:offline and a missing offset are refused', () => {
  for (const [offset, whose] of [['0', 'the demo copy'], [undefined, 'the demo copy'], ['2000', 'rehearsal:offline']]) {
    const { status, output, done } = command([], { offset });
    assert.equal(status, 2, output);
    assert.match(output, new RegExp(whose));
    assert.equal(done, '');
  }
});

test('an unknown spec, group or word is refused, with the names there are', () => {
  for (const [args, says] of [[['--only', 'no-such-spec'], /No such spec: no-such-spec\. The specs are: .*open-and-track/], [['--from', 'nowhere'], /No such group: nowhere\. The groups are: judged/], [['thanks'], /Unknown word: thanks/]]) {
    const { status, output, done } = command(args, { offset: '19990' });
    assert.equal(status, 2, output);
    assert.match(output, says);
    assert.equal(done, '');
  }
});

test('the groups: known switches, one start before the group whose copy is continued, and a spec that restarts the rig comes last', () => {
  for (const [at, group] of GROUPS.entries()) {
    assert.ok(SWITCHES[group.switches], group.name);
    if (group.continues) assert.equal(GROUPS[at - 1].name, group.continues, group.name);
    if (group.continues) assert.equal(GROUPS[at - 1].continues, undefined, group.name);
    for (const spec of group.suite ? [] : group.specs.slice(0, -1)) {
      assert.doesNotMatch(readFileSync(join(ROOT, specFile(spec).file), 'utf8'), /npm\('rig:(up|down)'/, `${spec} restarts the rig, so nothing may follow it in ${group.name}`);
    }
  }
});

test('the spec that also runs on Testnet has here the switches of its live step: gifts to a wallet on, usernames off', () => {
  const groups = GROUPS.filter(({ specs }) => specs.includes('live-new-features'));
  assert.deepEqual(groups.map(({ switches }) => SWITCHES[switches]), [{ RIG_BOUND_GIFTS: '1', RIG_VERIFIED_NAMES: '' }]);
});

test('--only and --from: the groups keep their order, and a group brings along the one whose copy it continues', () => {
  const names = (options) => choosePlan(options).plan.map(({ name, specs }) => `${name}: ${specs.join(' ')}`);
  assert.deepEqual(names({ only: ['username-gift'] }), ['usernames: username-gift', 'usernames-off: username-gift']);
  assert.deepEqual(names({ only: ['busy-funding', 'controls'] }), ['judged: volunteer-night standard-gifts front-door-gift', 'busy: busy-funding', 'people: controls']);
  assert.deepEqual(choosePlan({ only: ['busy-funding'] }).added, ['judged']);
  assert.deepEqual(choosePlan({ from: 'wallet-gifts-off' }).plan.map(({ name }) => name), GROUPS.slice(2).filter(({ byHand }) => !byHand).map(({ name }) => name));
  assert.deepEqual(choosePlan({ from: 'gift-recipient' }).plan.map(({ name }) => name), ['gift-recipient']);
  assert.equal(choosePlan().plan.length, GROUPS.filter(({ byHand }) => !byHand).length);
  assert.throws(() => choosePlan({ only: ['controls'], from: 'thanks' }), /None of controls is in the group thanks or after it/);
});

// ---------------------------------------------------------------- the event line's journeys

/** The groups without the event line's journeys: name, switches, number of specs. */
const BEFORE_TICKETS = [
  ['judged', 'both off', 3], ['busy', 'both off', 1], ['wallet-gifts', 'both on', 1], ['wallet-gifts-off', 'both off', 1], ['usernames', 'both on', 8],
  ['usernames-off', 'usernames off', 3], ['aura-off', 'both off', 1], ['people', 'both on', 15], ['studio', 'both on', 5], ['thanks', 'both on', 13],
  ['event-thanks', 'both off', 1], ['first-exchange', 'both off', 1], ['gift-recipient', 'both off', 1],
];
const TICKET_SPECS = ['ticket-guest-entry', 'ticket-guest', 'ticket-live-host', 'ticket-organizer', 'ticket-staff', 'ticket-pass-day', 'ticket-list-live'];

test('the ticket journeys are one group, the last, and the event line is on in it and in no other', () => {
  const tickets = GROUPS.at(-1);
  assert.equal(tickets.name, 'tickets');
  assert.deepEqual(tickets.specs.map((spec) => specFile(spec)), TICKET_SPECS.map((name) => ({ file: `tests/rig/${name}.spec.ts`, config: 'playwright.rig.config.ts' })));
  assert.deepEqual(SWITCHES[tickets.switches], { RIG_BOUND_GIFTS: '', RIG_VERIFIED_NAMES: '', TICKET_EVENTS: '1', RIG_LOOPBACK_ONLY: '1' }, 'the event line as its private simulation, and nothing of the NFT pilot');
  // Every group that was there before is as it was, and none of their switches names the event line.
  assert.deepEqual(GROUPS.slice(0, -1).map(({ name, switches, specs }) => [name, switches, specs.length]), BEFORE_TICKETS);
  for (const { name, switches } of GROUPS.slice(0, -1)) assert.deepEqual(Object.keys(SWITCHES[switches]), ['RIG_BOUND_GIFTS', 'RIG_VERIFIED_NAMES'], name);
  // What the launching shell holds of the event line is dropped before anything starts, as the rig's own names are.
  for (const name of ['TICKET_EVENTS', 'VITE_TICKET_EVENTS', 'PASS_NFT', 'VITE_PASS_NFT', 'PASS_NFT_LEDGER', 'TICKET_GUEST_VIEW_LIMIT', 'TICKET_ENTRY_KEY', 'RIG_LOOPBACK_ONLY', 'RIG_BOUND_GIFTS', 'REHEARSAL_LABEL', 'BELL_LATENCY']) {
    assert.equal(leftInShell(name), true, name);
  }
  for (const name of ['PATH', 'HOME', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE', 'DOCKER_HOST', 'TICKET', 'NODE_OPTIONS']) assert.equal(leftInShell(name), false, name);
});

test('the tickets group runs by hand: a run leaves it out and says why, and it is in the plan when it is asked for by name', () => {
  const names = (options) => choosePlan(options).plan.map(({ name, specs }) => `${name}: ${specs.join(' ')}`);
  assert.equal(choosePlan().plan.some(({ name }) => name === 'tickets'), false);
  assert.equal(choosePlan({ from: 'thanks' }).plan.some(({ name }) => name === 'tickets'), false, 'a group before it does not bring it along');
  assert.deepEqual(names({ from: 'tickets' }), ['tickets: ' + TICKET_SPECS.join(' ')]);
  assert.deepEqual(names({ only: ['ticket-staff', 'controls'] }), ['people: controls', 'tickets: ticket-staff']);
  assert.deepEqual(names({ only: ['ticket-guest'], from: 'thanks' }), ['tickets: ticket-guest']);
  // What is left out is told with its reason. What was asked for is not left out.
  assert.deepEqual(leftOut(choosePlan().plan).map(({ name, byHand }) => [name, /offset 6370/.test(byHand) && /--from tickets/.test(byHand)]), [['tickets', true]]);
  assert.deepEqual(leftOut(choosePlan({ from: 'tickets' }).plan), []);
  // A run without it is green by the rule there was: its specs are in no row, not even as "not run".
  assert.deepEqual(notReached(choosePlan().plan, []).filter(({ group }) => group === 'tickets'), []);
});

test('the tickets group runs on the copy at offset 6370 only: asked for on another copy, nothing is started', () => {
  const tickets = choosePlan({ from: 'tickets' }).plan;
  assert.equal(copyProblem(tickets, 6370), null);
  assert.match(copyProblem(tickets, 3000), /^The group tickets runs on the copy at offset 6370 only, and this is offset 3000\./);
  for (const offset of [3000, 6370, 19990]) assert.equal(copyProblem(choosePlan().plan, offset), null, 'every other group runs on any copy');
  const { status, output, done } = command(['--from', 'tickets'], { offset: '19990' });
  assert.equal(status, 2, output);
  assert.match(output, /Nothing was started: The group tickets runs on the copy at offset 6370 only, and this is offset 19990\..*RIG_PORT_OFFSET=6370 npm run rehearsal:all -- --from tickets/);
  assert.equal(done, '', 'nothing was started, written or removed');
});

// ---------------------------------------------------------------- the order of the work

const SMALL = [
  { name: 'first', switches: 'both on', specs: ['a', 'b', 'c'] },
  { name: 'after', switches: 'both off', continues: 'first', specs: ['a'] },
  { name: 'own', switches: 'both off', suite: 'own.mjs', specs: ['s'] },
];

/** Runs a plan on a rig that only writes down what it is asked. failing: 'group/spec' or 'group/spec again'. */
async function walk(groups, failing = [], broken = {}) {
  const did = [];
  const rows = [];
  const ran = (group, spec, again) => {
    const key = `${group.name}/${spec}${again ? ' again' : ''}`;
    did.push(key);
    return { group: group.name, spec, switches: group.switches, seconds: 1, tests: spec === 'money check' ? undefined : [], problem: failing.includes(key) ? 'one test failed' : null };
  };
  const rig = {
    wipe: async () => void did.push('wipe'),
    start: async (switches) => { did.push('start ' + switches); broken.start?.(did); },
    freshen: async () => void did.push('freshen'),
    stop: async () => void did.push('stop'),
    spec: async (spec, group, again) => ran(group, spec, again),
    suite: async (group, again) => ran(group, group.specs[0], again),
    money: async (group, again) => ran(group, 'money check', again),
  };
  const error = await runPlan(groups, rig, rows, SMALL).then(() => null, (reason) => reason);
  return { did, rows, results: rows.map((row) => `${row.group}/${row.spec}: ${resultOf(row)}`), error };
}

test('a group begins on a wiped copy, its limits are free before each further spec, and the money is checked at its end', async () => {
  const { did, results } = await walk(SMALL);
  assert.deepEqual(did, [
    'wipe', 'start both on', 'first/a', 'freshen', 'first/b', 'freshen', 'first/c', 'first/money check', 'stop',
    'start both off', 'after/a', 'after/money check', 'stop', // on the copy the first group left
    'wipe', 'own/s',
  ]);
  assert.deepEqual(new Set(results.map((line) => line.split(': ')[1])), new Set(['passed']));
});

test('it goes on after a failure, and a failed spec runs once more, alone, on a wiped copy: that is no pass', async () => {
  const { did, rows, results } = await walk([SMALL[0]], ['first/b']);
  assert.deepEqual(did.slice(did.indexOf('first/b')), ['first/b', 'freshen', 'first/c', 'first/money check', 'stop', 'wipe', 'start both on', 'first/b again', 'first/money check again', 'stop']);
  assert.deepEqual(results, ['first/a: passed', 'first/b: failed, then passed alone', 'first/c: passed', 'first/money check: passed']);
  assert.equal(allGreen(rows, []), false);
  const text = table(rows, { heading: ['Commit abc'] });
  assert.match(text, /first +b +both on +failed, then passed alone/);
  assert.match(text, /NOT ALL PASSED: 3 passed, 1 failed, then passed alone/);
});

test('a spec that fails again, or whose money does not balance when it is alone, failed twice', async () => {
  assert.deepEqual((await walk([SMALL[0]], ['first/b', 'first/b again'])).results[1], 'first/b: failed twice');
  const { rows } = await walk([SMALL[0]], ['first/b', 'first/money check again']);
  assert.equal(resultOf(rows[1]), 'failed twice');
  assert.equal(rows[1].again.problem, 'money check: one test failed');
});

test('a spec that continues a copy is run again on a copy made anew the same way', async () => {
  const { did, results } = await walk(SMALL.slice(0, 2), ['after/a']);
  assert.deepEqual(did.slice(did.indexOf('after/a')), [
    'after/a', 'after/money check', 'stop',
    'wipe', 'start both on', 'first/a again', 'freshen', 'first/b again', 'freshen', 'first/c again', 'first/money check again', 'stop',
    'start both off', 'after/a again', 'after/money check again', 'stop',
  ]);
  assert.equal(results.at(-2), 'after/a: failed, then passed alone');
});

test('money that does not balance after a group is a failure of the whole run', async () => {
  const { rows, results } = await walk([SMALL[0]], ['first/money check']);
  assert.equal(results.at(-1), 'first/money check: failed');
  assert.equal(allGreen(rows, []), false);
});

test('a rig that does not start ends the run, and what was not reached is in the table', async () => {
  const { rows, error } = await walk(SMALL, [], { start: (did) => { if (did.includes('stop')) throw new NoRig('no port'); } });
  assert.ok(error instanceof NoRig);
  const all = [...rows, ...notReached(SMALL, rows)];
  assert.deepEqual(all.slice(-2).map((row) => `${row.group}/${row.spec}: ${resultOf(row)}`), ['after/a: not run', 'own/s: not run']);
  assert.equal(allGreen(all, []), false);
});

// ---------------------------------------------------------------- what counts as passed

const report = (tests) => ({
  suites: [{ title: 'x.spec.ts', specs: [], suites: [{ title: 'a part', specs: tests.map(([title, status, expectedStatus = 'passed', annotations = []]) => ({ title, tests: [{ status, expectedStatus, annotations }] })) }] }],
});

test('a run passes when a test ran, none failed and Playwright says so too', () => {
  const problem = (tests, exitCode = 0) => runProblem({ tests: testsOf(report(tests)), exitCode });
  assert.equal(problem([['one', 'expected'], ['two', 'skipped']]), null);
  assert.equal(problem([['one', 'expected'], ['two', 'unexpected']], 1), '1 test failed: a part > two');
  assert.equal(problem([['one', 'expected'], ['two', 'flaky']]), '1 test failed: a part > two', 'a pass on a retry is none');
  assert.equal(problem([['one', 'skipped']]), 'no test ran');
  assert.equal(problem([['one', 'expected', 'failed']]), 'no test ran', 'a known defect alone proves nothing');
  assert.equal(problem([['one', 'expected']], 1), 'ended with exit code 1');
  assert.equal(runProblem({ tests: testsOf(null), exitCode: 1 }), 'no test ran', 'no report');
});

test('a test that every group skipped is named, and the run is not green', () => {
  const groups = [{ name: 'on', specs: ['x'] }, { name: 'off', specs: ['x'] }];
  const row = (group, tests) => ({ group, spec: 'x', switches: 'both on', seconds: 1, problem: null, tests: testsOf(report(tests)) });
  const on = row('on', [['with it', 'expected'], ['without it', 'skipped'], ['nobody', 'skipped']]);
  const off = row('off', [['with it', 'skipped'], ['without it', 'expected'], ['nobody', 'skipped']]);
  const missing = neverRan([on, off], groups);
  assert.deepEqual(missing, [{ spec: 'x', title: 'a part > nobody' }]);
  assert.equal(allGreen([on, off], missing), false);
  assert.match(table([on, off], { heading: [], missing }), /x: this test was skipped in every group: a part > nobody/);
  assert.deepEqual(neverRan([on], groups), [], 'with one of the two groups left out nothing is known');
});

test('a skipped test is in the table with the reason its spec gives, and with the group where it ran', () => {
  const skip = (why) => ['skipped', 'passed', [{ type: 'skip', description: why }]];
  const row = (group, tests) => ({ group, spec: 'x', switches: 'both on', seconds: 1, problem: null, tests: testsOf(report(tests)) });
  const text = table([row('on', [['with it', 'expected'], ['without it', ...skip('it is on')]]), row('off', [['with it', ...skip('it is off')], ['without it', 'expected']])], { heading: [] });
  assert.match(text, /^on, x: 1 skipped: it is on; run in off\.$/m);
  assert.match(text, /^off, x: 1 skipped: it is off; run in on\.$/m);
});
