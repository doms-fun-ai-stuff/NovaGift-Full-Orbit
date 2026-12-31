import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../rig/lib/config.mjs';
import { xlm } from '../../rig/lib/horizon.mjs';
import {
  LIVE_STEPS, MAX_COMMAND_STROOPS, PAYS_IN, chosenSteps, limitProblem, paidInProblem, paidInStroops, planLines, plannedStroops, runUntilFailure, sends, stepPaysIn, switchesOff, usernamesProblem, withWalletGifts,
} from './live-steps.mjs';

test('the new features run between the open-and-track run and the judged journeys; --only keeps that order', () => {
  assert.deepEqual(LIVE_STEPS, ['snapshot', 'roundtrip', 'personas', 'opentrack', 'newfeatures', 'journeys', 'audit', 'archive']);
  assert.deepEqual(chosenSteps(), LIVE_STEPS);
  assert.deepEqual(chosenSteps('audit, newfeatures,snapshot,audit'), ['snapshot', 'newfeatures', 'audit']);
  assert.throws(() => chosenSteps('newfeatures,usernames'), /Unknown step: usernames\. Steps: snapshot, /);
});

test('every step that sends has its line, and the others pay nothing', () => {
  assert.deepEqual(LIVE_STEPS.filter(sends), ['roundtrip', 'personas', 'opentrack', 'newfeatures', 'journeys']);
  assert.deepEqual(LIVE_STEPS.filter(sends).map((step) => stepPaysIn(step) / xlm(1)), [2n, 10n, 6n, 3n, 27n]);
  for (const step of ['snapshot', 'audit', 'archive']) assert.equal(stepPaysIn(step), 0n, step);
});

test('exactly 40 XLM is allowed, and one step beyond it is refused', () => {
  assert.equal(MAX_COMMAND_STROOPS, xlm(40));
  const exactly = ['snapshot', 'personas', 'newfeatures', 'journeys', 'audit', 'archive'];
  assert.equal(plannedStroops(exactly), xlm(40));
  assert.equal(limitProblem(exactly), null);
  for (const [step, sum] of [['roundtrip', 42], ['opentrack', 46]]) assert.match(limitProblem([...exactly, step]), new RegExp(`^Refused: ${sum} XLM is more than the 40 XLM`), step);
  assert.match(limitProblem(LIVE_STEPS), /^Refused: 48 XLM .*Nothing was sent.*--only/);
});

test('the two commands the refusal suggests are within the limit and leave no step out', () => {
  const suggested = [...limitProblem(LIVE_STEPS).matchAll(/--only ([a-z]+(?:,[a-z]+)+)/g)].map(([, only]) => chosenSteps(only));
  assert.equal(suggested.length, 2);
  for (const steps of suggested) assert.equal(limitProblem(steps), null, steps.join(','));
  assert.deepEqual(suggested.flat().sort(), [...LIVE_STEPS].sort());
});

test('the plan names each paying step with its sum, then the total', () => {
  const lines = planLines(['snapshot', 'newfeatures', 'audit']);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^ {2}newfeatures +3 XLM {2}\(a gift to a wallet 1, an event 1, an emailed gift 1\)$/);
  assert.match(lines[1], /pays in 3 XLM of test money at most; the limit for one command is 40 XLM/);
});

// ---------------------------------------------------------------- the switches

test('usernames: on or unreadable is refused; off, empty and unset are not', () => {
  for (const env of [{}, { RIG_VERIFIED_NAMES: '' }, { RIG_VERIFIED_NAMES: '0' }, { RIG_BOUND_GIFTS: '1' }]) assert.equal(usernamesProblem(env), null);
  assert.match(usernamesProblem({ RIG_VERIFIED_NAMES: '1' }), /^Refused: RIG_VERIFIED_NAMES=1 is set in this shell/);
  for (const value of ['true', 'on', '2']) assert.match(usernamesProblem({ RIG_VERIFIED_NAMES: value }), /^Refused: RIG_VERIFIED_NAMES must be 1/, value);
});

test('gifts to a wallet are on for the one step and off again after it, also when it fails; usernames are never on', async () => {
  const env = { RIG_BOUND_GIFTS: '', RIG_VERIFIED_NAMES: '1' };
  const seen = await withWalletGifts(env, async () => ({ ...env }));
  assert.deepEqual(seen, { RIG_BOUND_GIFTS: '1', RIG_VERIFIED_NAMES: '' });
  assert.deepEqual(env, { RIG_BOUND_GIFTS: '', RIG_VERIFIED_NAMES: '' });
  await assert.rejects(withWalletGifts(env, async () => {
    throw new Error('the rig did not start');
  }), /the rig did not start/);
  assert.deepEqual(env, { RIG_BOUND_GIFTS: '', RIG_VERIFIED_NAMES: '' });
  const shell = { RIG_BOUND_GIFTS: '1', RIG_VERIFIED_NAMES: '0', PATH: '/bin' };
  switchesOff(shell);
  assert.deepEqual(shell, { RIG_BOUND_GIFTS: '', RIG_VERIFIED_NAMES: '', PATH: '/bin' });
});

// ---------------------------------------------------------------- what was really paid in

const entry = (kind, amount, status = 'confirmed') => ({ kind, status, amountStroops: xlm(amount).toString() });
const file = (...transactions) => ({ kind: 'novagift-rehearsal-run', transactions });
const [part] = PAYS_IN.newfeatures;

test('what a run paid in: its deposits and transfers, not what came back, was paid out or never reached the ledger', () => {
  const record = file(entry('gift-funding', 1), entry('gift-funding', 3), entry('gift-payout', 3), entry('refund', 3), entry('friendbot', 10_000), entry('gift-funding', 5, 'rejected'), entry('gift-funding', 5, 'failed'));
  assert.equal(paidInStroops(record, 'x.json'), xlm(4));
  // A transfer the runner signed and lost sight of may have been paid: it counts.
  assert.equal(paidInStroops(file(entry('transfer', 1), entry('return', 1, 'unknown')), 'x.json'), xlm(2));
  assert.equal(paidInStroops(null, 'x.json'), 0n);
  assert.throws(() => paidInStroops({}, 'x.json'), /x\.json holds no list of transactions/);
});

test('as planned or less goes on; one stroop more, or no evidence, stops the run', () => {
  assert.equal(paidInProblem(part, null, file(entry('gift-funding', 3))), null);
  assert.equal(paidInProblem(part, null, file(entry('gift-funding', 1))), null);
  const over = file(entry('gift-funding', 3), { kind: 'gift-funding', status: 'confirmed', amountStroops: '1' });
  assert.match(paidInProblem(part, null, over), /^live-new-features paid in 3\.0000001 XLM, more than the 3 XLM planned for it/);
  assert.match(paidInProblem(part, null, null), /left no evidence in new-features-testnet\.json/);
});

test('what an earlier run of the date wrote into the same file is not counted again', () => {
  const earlier = file(entry('gift-funding', 3));
  assert.equal(paidInProblem(part, earlier, file(entry('gift-funding', 3), entry('gift-funding', 3))), null);
  assert.match(paidInProblem(part, earlier, file(entry('gift-funding', 3), entry('gift-funding', 4))), /paid in 4 XLM, more than the 3 XLM/);
});

test('the lines for the older steps are what the run of 20 December 2026 really paid in', () => {
  const runs = join(ROOT, 'docs/evidence/archive/2026-12-20/runs');
  const planned = {};
  for (const step of ['roundtrip', 'personas', 'opentrack', 'journeys']) for (const one of PAYS_IN[step]) planned[one.file] = (planned[one.file] ?? 0n) + xlm(one.xlm);
  const paid = Object.fromEntries(Object.keys(planned).map((name) => {
    assert.ok(existsSync(join(runs, name)), name);
    return [name, paidInStroops(JSON.parse(readFileSync(join(runs, name), 'utf8')), name)];
  }));
  assert.deepEqual(paid, planned);
});

test('every line belongs to a spec or a script that exists', () => {
  const where = { roundtrip: 'scripts/rehearsal/%.mjs', journeys: 'tests/rig/%.spec.ts' };
  for (const [step, parts] of Object.entries(PAYS_IN)) {
    for (const { part: name } of parts) {
      const path = (where[step] ?? 'tests/rig/rehearsal/%.spec.ts').replace('%', name);
      assert.ok(existsSync(join(ROOT, path)), path);
    }
  }
});

// ---------------------------------------------------------------- the stop

/** Runs the steps with fakes; `breaks` names the ones that fail. */
async function run(steps, breaks, rule = {}) {
  const started = [];
  const skipped = [];
  let broken = false;
  await runUntilFailure(steps, async (name) => {
    started.push(name);
    if (breaks.includes(name)) broken = true;
  }, { failed: () => broken, skip: (name) => skipped.push(name), sending: sends, ...rule });
  return { started, skipped };
}

test('after the first failure nothing that sends is started; what only reads still runs', async () => {
  assert.deepEqual(await run(LIVE_STEPS, []), { started: [...LIVE_STEPS], skipped: [] });
  assert.deepEqual(await run(LIVE_STEPS, ['personas']), { started: ['snapshot', 'roundtrip', 'personas', 'audit', 'archive'], skipped: ['opentrack', 'newfeatures', 'journeys'] });
  assert.deepEqual(await run(LIVE_STEPS, ['newfeatures', 'audit']), { started: ['snapshot', 'roundtrip', 'personas', 'opentrack', 'newfeatures', 'audit', 'archive'], skipped: ['journeys'] });
});

test('inside a step too: the spec after a failed one is not started, and offline, where nothing counts as a stop, all are', async () => {
  const specs = PAYS_IN.personas.map(({ part: name }) => name);
  assert.deepEqual(await run(specs, ['persona-journey'], { sending: undefined }), { started: ['persona-journey'], skipped: ['design-status'] });
  assert.deepEqual(await run(specs, ['persona-journey'], { failed: () => false }), { started: specs, skipped: [] });
});
