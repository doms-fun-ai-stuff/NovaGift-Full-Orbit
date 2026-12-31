// What npm run rehearsal:all runs, in which order and with which switches (all-journeys.mjs does the running), and how
// the outcome is told. Nothing here starts a process.
//
// A new spec under tests/rig or tests/rig/rehearsal has to be named in GROUPS: the command refuses to start while one is missing.
import { EVENT_LINE_NAMES } from '../../rig/lib/envfile.mjs';
import { JOURNEYS } from '../../rig/lib/journeys.mjs';

/** The two features that are off unless asked for at each start of the rig: gifts to a wallet, and usernames. */
export const SWITCHES = Object.freeze({
  'both on': { RIG_BOUND_GIFTS: '1', RIG_VERIFIED_NAMES: '1' },
  'both off': { RIG_BOUND_GIFTS: '', RIG_VERIFIED_NAMES: '' },
  'usernames off': { RIG_BOUND_GIFTS: '1', RIG_VERIFIED_NAMES: '' },
  // The event line (ticket events, the door, the pass wallet), for the group of its own journeys and for no other: on,
  // as the private simulation its specs insist on (RIG_LOOPBACK_ONLY=1). Nothing of the keepsake NFT pilot: no spec needs it.
  'event line': { RIG_BOUND_GIFTS: '', RIG_VERIFIED_NAMES: '', TICKET_EVENTS: '1', RIG_LOOPBACK_ONLY: '1' },
});

/**
 * A setting the launching shell may have left that would change what a spec does: the rig's and the rehearsal's own
 * names, and every name of the event line and the keepsake pilot. The command drops them before it starts anything, so
 * the event line is on where a group's switches say so and nowhere else.
 */
export const leftInShell = (name) => /^(RIG|REHEARSAL|BELL|BUSY_FUNDING|FIRST_EXCHANGE)_/.test(name) || EVENT_LINE_NAMES.test(name);

/** The event line's journeys, in the order Playwright gives their files, and the copy whose addresses they name. */
const TICKETS = Object.freeze(['ticket-guest-entry', 'ticket-guest', 'ticket-live-host', 'ticket-organizer', 'ticket-staff', 'ticket-pass-day', 'ticket-list-live']);
const TICKETS_OFFSET = 6370;

/**
 * One group is one start of the rig. It begins on a wiped copy, unless it continues the copy another group left.
 * A suite is a script that starts and stops the rig itself and ends with its own money check.
 * aura-unlock and thanks-restart stop and start the rig themselves, so each is the last of its group.
 * The switches are the ones the specs need. Specs that need none run with both on, because rehearsal:offline and
 * demo:verify run the same pages with both off.
 * A group with byHand is known, so that its spec files are in a group, and is left out of a run unless it is asked for
 * by name (--from with its name, or --only with specs of it); byHand says why. offset is the one copy it can run on.
 */
export const GROUPS = Object.freeze([
  { name: 'judged', switches: 'both off', specs: JOURNEYS.map(({ name }) => name) },
  // The busy evening is about a copy that has a history: its own header asks for no wipe in front of it.
  { name: 'busy', switches: 'both off', continues: 'judged', suite: 'scripts/rehearsal/busy-funding.mjs', specs: ['busy-funding'] },
  { name: 'wallet-gifts', switches: 'both on', specs: ['bound-gift'] },
  // The second half of the spec opens the two gifts that its first half left in the copy.
  { name: 'wallet-gifts-off', switches: 'both off', continues: 'wallet-gifts', specs: ['bound-gift'] },
  { name: 'usernames', switches: 'both on', specs: ['username-gift', 'account-switch', 'creation-limit', 'run-it-again', 'mail-layout', 'rail', 'profile', 'aura-unlock'] },
  // Usernames stay off on Testnet, so the spec that also runs there (rehearsal:testnet, step newfeatures) is run here with the same switches.
  { name: 'usernames-off', switches: 'usernames off', specs: ['username-gift', 'live-new-features', 'live-payment-guard'] },
  { name: 'aura-off', switches: 'both off', specs: ['aura-unlock'] },
  {
    name: 'people',
    switches: 'both on',
    specs: ['persona-smoke', 'persona-journey', 'design-status', 'controls', 'wallet-control', 'frame', 'entrance', 'delivery', 'camera-scan', 'open-and-track', 'standard-sample', 'guest-list', 'release-spot', 'status-in-flight', 'exchange-screenshots'],
  },
  { name: 'studio', switches: 'both on', specs: ['overview', 'studio-devices', 'studio-frozen-reader', 'studio-windows', 'venue-claim-limit'] },
  {
    name: 'thanks',
    switches: 'both on',
    specs: [
      'thanks-exchange', 'thanks-front-door', 'thanks-receipt', 'thanks-list', 'thanks-recipient-contract', 'thanks-recipient-people', 'thanks-seams',
      'thanks-sender-privacy', 'thanks-deadline', 'thanks-take-back', 'thanks-bell-latency', 'thanks-bell-requests', 'thanks-restart',
    ],
  },
  { name: 'event-thanks', switches: 'both off', specs: ['event-thanks'] },
  { name: 'first-exchange', switches: 'both off', suite: 'scripts/rehearsal/first-exchange.mjs', specs: ['first-exchange'] },
  { name: 'gift-recipient', switches: 'both off', suite: 'scripts/rehearsal/gift-recipient.mjs', specs: ['gift-recipient'] },
  // The event line's own journeys, last, so that no start after it finds its switches. Each of the first five files names
  // the addresses of the copy at offset 6370 and refuses any other, so the group cannot be part of a run on the copy a
  // person chose: it runs when it is asked for, on that copy, which is wiped like any other.
  {
    name: 'tickets',
    switches: 'event line',
    offset: TICKETS_OFFSET,
    byHand: `Its specs name the addresses of the copy at offset ${TICKETS_OFFSET} and run with the event line on. Ask for it on that copy, which is wiped: RIG_PORT_OFFSET=${TICKETS_OFFSET} npm run rehearsal:all -- --from tickets`,
    specs: TICKETS,
  },
]);

/** The two measurements run only when they are asked for. Five samples of the bell are enough to see that nothing is refused. */
export const SPEC_ENV = Object.freeze({
  'thanks-bell-latency': { BELL_LATENCY: 'all-journeys', BELL_LATENCY_SAMPLES: '5' },
  'thanks-bell-requests': { BELL_REQUESTS: 'all-journeys' },
});

const isJudged = (spec) => JOURNEYS.some(({ name }) => name === spec);

/** Where a spec lives, and the Playwright configuration that knows its folder. The ticket journeys lie beside the judged ones. */
export const specFile = (spec) =>
  isJudged(spec) || TICKETS.includes(spec)
    ? { file: `tests/rig/${spec}.spec.ts`, config: 'playwright.rig.config.ts' }
    : { file: `tests/rig/rehearsal/${spec}.spec.ts`, config: 'playwright.rehearsal.config.ts' };

/** Why the groups and the spec files on disk do not fit together: a line for each spec that is in no group, or no longer there. */
export function planProblems(files, groups = GROUPS) {
  const planned = new Set(groups.flatMap(({ specs }) => specs.map((spec) => specFile(spec).file)));
  return [
    ...files.filter((file) => !planned.has(file)).map((file) => `${file} is in no group`),
    ...[...planned].filter((file) => !files.includes(file)).map((file) => `${file} is in a group, but there is no such file`),
  ];
}

export const REFUSED_OFFSETS = Object.freeze({ 0: 'the demo copy', 2000: 'the copy that rehearsal:offline and the database suites use' });

/** Why a copy of the rig cannot be used, or null: this command wipes the copy again and again. */
export function offsetProblem(offset) {
  const whose = REFUSED_OFFSETS[offset];
  return whose ? `Offset ${offset} is ${whose}, and this command wipes the copy it runs on. Give it one of its own, for example RIG_PORT_OFFSET=3000 npm run rehearsal:all` : null;
}

/**
 * The groups of one run. only: names of specs. from: the group to begin with. A group that continues another one's
 * copy brings that group along. A group that runs by hand is in the plan only when it is asked for by name.
 * Returns { plan, added }: added names what came along without being asked for.
 */
export function choosePlan({ only = [], from = null } = {}, groups = GROUPS) {
  const known = [...new Set(groups.flatMap(({ specs }) => specs))];
  const unknown = only.filter((spec) => !known.includes(spec));
  if (unknown.length) throw new Error(`No such spec: ${unknown.join(', ')}. The specs are: ${known.join(', ')}`);
  const first = from === null ? 0 : groups.findIndex(({ name }) => name === from);
  if (first < 0) throw new Error(`No such group: ${from}. The groups are: ${groups.map(({ name }) => name).join(', ')}`);
  const asked = groups
    .slice(first)
    .filter((group) => !group.byHand || group.name === from || group.specs.some((spec) => only.includes(spec)))
    .map((group) => (only.length ? { ...group, specs: group.specs.filter((spec) => only.includes(spec)) } : group))
    .filter(({ specs }) => specs.length);
  const needed = asked.flatMap(({ continues }) => (continues && !asked.some(({ name }) => name === continues) ? [continues] : []));
  if (only.length && !asked.length) throw new Error(`None of ${only.join(', ')} is in the group ${from} or after it`);
  // From the whole list, so that every group keeps its place in the order.
  const plan = groups.flatMap((group) => asked.find(({ name }) => name === group.name) ?? (needed.includes(group.name) ? [group] : []));
  return { plan, added: needed };
}

/** The groups a run leaves out because they run by hand, each with its reason (byHand). */
export const leftOut = (plan, groups = GROUPS) => groups.filter(({ name, byHand }) => byHand && !plan.some((group) => group.name === name));

/** Why a plan cannot run on this copy, or null: a group whose specs name one copy's addresses runs on that copy only. */
export function copyProblem(plan, offset) {
  const bound = plan.find((group) => group.offset !== undefined && group.offset !== offset);
  return bound ? `The group ${bound.name} runs on the copy at offset ${bound.offset} only, and this is offset ${offset}. ${bound.byHand ?? ''}`.trim() : null;
}

/** Every test of a Playwright JSON report: its name, whether it passed, failed, was skipped, or failed as its test.fail declares, and why it was skipped. */
export function testsOf(report) {
  const found = [];
  const walk = (suite, above) => {
    const path = suite.title && !/\.spec\.ts$/.test(suite.title) ? [...above, suite.title] : above;
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const known = test.expectedStatus === 'failed' && test.status === 'expected';
        const outcome = known ? 'known defect' : test.status === 'expected' ? 'passed' : test.status === 'skipped' ? 'skipped' : 'failed';
        const why = (test.annotations ?? []).find(({ type }) => type === 'skip')?.description;
        found.push({ title: [...path, spec.title].join(' > '), outcome, ...(outcome === 'skipped' && why ? { why } : {}) });
      }
    }
    for (const child of suite.suites ?? []) walk(child, path);
  };
  for (const suite of report?.suites ?? []) walk(suite, []);
  return found;
}

/** Why one run of a spec proved nothing or failed, or null. Skipped tests are judged over the whole run (neverRan). */
export function runProblem({ tests, exitCode }) {
  const failed = tests.filter(({ outcome }) => outcome === 'failed');
  if (failed.length) return `${failed.length} ${failed.length === 1 ? 'test' : 'tests'} failed: ${failed.map(({ title }) => title).join('; ')}`;
  if (!tests.some(({ outcome }) => outcome === 'passed')) return 'no test ran';
  return exitCode === 0 ? null : `ended with exit code ${exitCode}`;
}

/**
 * Tests that every run of their spec skipped: Playwright calls such a run passed. Each switch state skips the tests of
 * the other one, so a test counts as never run only when all the groups with its spec were part of this run.
 */
export function neverRan(rows, groups = GROUPS) {
  const missing = [];
  for (const spec of new Set(rows.filter(({ tests }) => tests).map((row) => row.spec))) {
    const runs = rows.filter((row) => row.spec === spec && row.tests);
    const whole = groups.filter(({ specs }) => specs.includes(spec)).every(({ name }) => runs.some(({ group }) => group === name));
    if (!whole) continue;
    const ran = new Set(runs.flatMap(({ tests }) => tests.filter(({ outcome }) => outcome !== 'skipped').map(({ title }) => title)));
    const skipped = new Set(runs.flatMap(({ tests }) => tests.map(({ title }) => title)));
    for (const title of skipped) if (!ran.has(title)) missing.push({ spec, title });
  }
  return missing;
}

/** What one row of the table says. Only 'passed' is green. */
export function resultOf(row) {
  if (row.notRun) return 'not run';
  if (!row.problem) return 'passed';
  if (!row.again) return 'failed';
  return row.again.problem ? 'failed twice' : 'failed, then passed alone';
}

/** What a row skipped, in a sentence for each reason the spec gives, with the groups where the same tests ran. */
function skippedIn(row, rows) {
  const skipped = (row.tests ?? []).filter(({ outcome }) => outcome === 'skipped');
  return [...new Set(skipped.map(({ why }) => why))].map((why) => {
    const titles = skipped.filter((one) => one.why === why).map(({ title }) => title);
    const elsewhere = rows.filter((other) => other !== row && other.spec === row.spec && other.tests?.some(({ title, outcome }) => titles.includes(title) && outcome !== 'skipped'));
    const where = elsewhere.length ? `; run in ${elsewhere.map(({ group }) => group).join(', ')}` : '';
    return `${row.group}, ${row.spec}: ${titles.length} skipped: ${why ?? 'an earlier test of the file failed, or no reason is given'}${where}.`;
  });
}

export const allGreen = (rows, missing) => rows.length > 0 && missing.length === 0 && rows.every((row) => resultOf(row) === 'passed');

const count = (row, ...outcomes) => (row.tests ? String(row.tests.filter(({ outcome }) => outcomes.includes(outcome)).length) : '');

/** The table and what there is to say about it, as plain text without a link, a key or a line from a page. */
export function table(rows, { heading, missing = [] }) {
  const head = ['group', 'spec', 'switches', 'result', 'seconds', 'passed', 'skipped'];
  const lines = rows.map((row) => [row.group, row.spec, row.switches, resultOf(row), row.notRun ? '' : String(row.seconds), count(row, 'passed', 'known defect'), count(row, 'skipped')]);
  const widths = head.map((name, at) => Math.max(name.length, ...lines.map((line) => line[at].length)));
  const print = (line) => line.map((cell, at) => (at > 3 ? cell.padStart(widths[at]) : cell.padEnd(widths[at]))).join('  ').trimEnd();
  const notes = rows.flatMap((row) => {
    const known = Number(count(row, 'known defect'));
    return [
      ...(row.problem ? [`${row.group}, ${row.spec}: ${resultOf(row)}.`, `  First: ${row.problem}.${row.facts ? ` ${row.facts}` : ''}`] : []),
      ...(row.again ? [`  Alone on a wiped copy: ${row.again.problem ?? 'passed'}, ${row.again.seconds} s.`] : []),
      ...(row.log ? [`  Its output: ${row.log}`] : []),
      ...skippedIn(row, rows),
      ...(known ? [`${row.group}, ${row.spec}: ${known} of the passed ${known === 1 ? 'tests is a known defect' : 'tests are known defects'}, declared in the spec with test.fail.`] : []),
    ];
  });
  for (const { spec, title } of missing) notes.push(`${spec}: this test was skipped in every group: ${title}`);
  const tally = Object.entries(rows.reduce((sum, row) => ({ ...sum, [resultOf(row)]: (sum[resultOf(row)] ?? 0) + 1 }), {})).map(([result, n]) => `${n} ${result}`);
  return [
    ...heading, '',
    print(head), print(widths.map((width) => '-'.repeat(width))), ...lines.map(print), '',
    ...(notes.length ? [...notes, ''] : []),
    `${allGreen(rows, missing) ? 'ALL PASSED' : 'NOT ALL PASSED'}: ${tally.join(', ')}`,
  ].join('\n');
}

/** The rig does not start, or its copy cannot be wiped: nothing more can be learned, and the rest is not run. */
export class NoRig extends Error {}

/**
 * Runs the plan. rig does the work: wipe(), start(switches), freshen(), spec(name, group, again), suite(group, again),
 * money(group, again), stop(). Each group runs to its end; then every spec of it that failed runs once more, alone, on
 * a wiped copy. rows is filled as the results come, so that a run that is stopped can still show them.
 */
export async function runPlan(plan, rig, rows, groups = GROUPS) {
  const runGroup = async (group, specs, again) => {
    const done = [];
    const keep = (row) => {
      done.push(row);
      if (!again) rows.push(row);
    };
    if (!group.continues) await rig.wipe();
    if (group.suite) {
      keep(await rig.suite(group, again));
      return done;
    }
    await rig.start(group.switches);
    for (const [at, spec] of specs.entries()) {
      if (at > 0) await rig.freshen(group.switches);
      keep(await rig.spec(spec, group, again));
    }
    keep(await rig.money(group, again));
    await rig.stop();
    return done;
  };
  const runAgain = async (group, spec) => {
    const before = groups.find(({ name }) => name === group.continues);
    const runs = [...(before ? await runGroup(before, before.specs, true) : []), ...(await runGroup(group, [spec], true))];
    const failed = runs.find(({ problem }) => problem);
    const own = runs.find((run) => run.group === group.name && run.spec === spec);
    return { seconds: own.seconds, problem: failed ? (failed === own ? '' : `${failed.spec}: `) + failed.problem : null };
  };
  for (const group of plan) {
    const done = await runGroup(group, group.specs, false);
    for (const row of done) if (row.problem && group.specs.includes(row.spec)) row.again = await runAgain(group, row.spec);
  }
}

/** The rows a stopped run did not come to. */
export const notReached = (plan, rows) =>
  plan.flatMap((group) => group.specs.filter((spec) => !rows.some((row) => row.group === group.name && row.spec === spec)).map((spec) => ({ group: group.name, spec, switches: group.switches, notRun: true })));
