import assert from 'node:assert/strict';
import test from 'node:test';
import { PEOPLE, STAGES, stepsOf } from './six-people-plan.mjs';

// The keys the observer looks for, each exactly once (its own list, record_keys in expected-xlm.json, 24 December).
const gift = (n, actions) => actions.split(' ').map((action) => 'G' + String(n).padStart(2, '0') + '.' + action);
const plain = 'create fund send collect reply';
const KEYS = [
  ...gift(1, 'create fund send open leave open_again collect reply'),
  ...gift(2, plain),
  ...gift(3, 'create decline fund send collect'),
  ...gift(4, plain),
  ...gift(5, 'create fund send collect pass_expiry reply'),
  ...gift(6, 'create fund send cancel refund'),
  ...[7, 8, 9, 10, 11, 12].flatMap((n) => gift(n, plain)),
  ...[13, 14].flatMap((n) => gift(n, 'create fund send collect')),
  ...PEOPLE.flatMap((name) => ['create', 'save', 'close', 'reopen'].map((action) => 'D-' + name + '.draft_' + action)),
  ...'create fund claim:Maya save_spot:Lee close refund:1 collect_spot:Lee'.split(' ').map((action) => 'EA.' + action),
  ...'run_again fund claim:Maya save_spot:Lee close refund:1 spot_expires:Lee refund:2'.split(' ').map((action) => 'EB.' + action),
];
const keysOf = (steps) => steps.flatMap((step) => step.keys);
const at = (steps, key) => steps.findIndex((step) => step.keys.includes(key));

test('every key the observer looks for is in the plan exactly once; anything else is an extra', () => {
  const planned = keysOf(stepsOf({ campaignA: 'xlm' }));
  assert.equal(KEYS.length, 111);
  assert.deepEqual(planned.filter((key) => !key.startsWith('extra:')).sort(), [...KEYS].sort());
  assert.equal(new Set(planned).size, planned.length);
});

test('paying campaign A by converting USDC adds one key, between its creation and its funding', () => {
  const steps = stepsOf({ campaignA: 'usdc' });
  assert.deepEqual(keysOf(steps).filter((key) => !key.startsWith('extra:')).sort(), [...KEYS, 'EA.convert'].sort());
  assert.ok(at(steps, 'EA.create') < at(steps, 'EA.convert') && at(steps, 'EA.convert') < at(steps, 'EA.fund'));
});

test('the stages come in order and every step names a person of the cast or the helper', () => {
  const steps = stepsOf({ campaignA: 'xlm' });
  const order = steps.map((step) => STAGES.indexOf(step.stage));
  assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n >= order[i - 1])));
  for (const step of steps) assert.ok([...PEOPLE, 'helper'].includes(step.person), step.keys[0]);
  for (const step of steps) assert.ok(step.expected.length > 10, step.keys[0] + ' says what is expected');
});

test('four people sign in one after another, the last two in the same second and one of them again, before anyone takes a username', () => {
  const steps = stepsOf({ campaignA: 'xlm' });
  const door = steps.filter(({ does }) => does === 'sign_in' || does === 'two_at_the_door' || does === 'sign_in_again');
  assert.deepEqual(door.map(({ does, people, person }) => [does, ...(people ?? [person])]), [['sign_in', 'Maya'], ['sign_in', 'Jules'], ['sign_in', 'Noor'], ['sign_in', 'Ari'], ['two_at_the_door', 'Sam', 'Lee'], ['sign_in_again', 'Lee']]);
  // One line of the record for each person and each press of theirs, and none that stands for two.
  assert.deepEqual(door.flatMap(({ keys }) => keys), ['Maya', 'Jules', 'Noor', 'Ari', 'Sam', 'Lee'].map((name) => 'extra:sign_in:' + name).concat('extra:sign_in_again'));
  assert.ok(at(steps, 'extra:sign_in_again') < at(steps, 'extra:verified_name:Maya'));
});

test('the clock moves past the fifth gift only when every other gift of stage 1 is collected or cancelled', () => {
  const steps = stepsOf({ campaignA: 'xlm' });
  const moved = at(steps, 'G05.pass_expiry');
  for (const key of ['G01.reply', 'G02.reply', 'G03.collect', 'G04.reply', 'G05.collect', 'G06.refund', 'G07.reply']) assert.ok(at(steps, key) < moved, key);
  assert.ok(at(steps, 'G05.reply') > moved);
});

test("campaign B's second refund waits for the saved spot to expire, and campaign A's spot is collected after the first refund", () => {
  const steps = stepsOf({ campaignA: 'xlm' });
  const inOrder = (...keys) => keys.every((key, i) => i === 0 || at(steps, keys[i - 1]) < at(steps, key));
  assert.ok(inOrder('EB.save_spot:Lee', 'EB.close', 'EB.refund:1', 'EB.spot_expires:Lee', 'EB.refund:2'));
  assert.ok(inOrder('EA.save_spot:Lee', 'EA.close', 'EA.refund:1', 'EA.collect_spot:Lee', 'EB.run_again'));
});

test('in browsers one press on the front page makes, pays and sends a gift; the same keys are there, and Noor does hers in Studio', () => {
  const byRequest = stepsOf({ campaignA: 'xlm' });
  const steps = stepsOf({ campaignA: 'xlm', by: 'browser' });
  assert.deepEqual(keysOf(steps).sort(), keysOf(byRequest).sort());
  const one = steps.filter(({ does }) => does === 'send_gift');
  assert.deepEqual(one.map(({ gift: { id } }) => id), ['G01', 'G02', 'G04', 'G05', 'G06', 'G07', 'G08', 'G09', 'G10', 'G11', 'G12']);
  for (const { keys, gift: { id } } of one) assert.deepEqual(keys, [id + '.create', id + '.fund', id + '.send']);
  assert.deepEqual(steps.filter(({ gift, does }) => gift?.id === 'G03' && does !== 'collect').map(({ does }) => does), ['create', 'decline', 'fund', 'send']);
  assert.equal(at(steps, 'G13.create') === at(steps, 'G13.send'), false);
  assert.deepEqual(byRequest.filter(({ does }) => does === 'send_gift'), []);
});

test("Maya's two gifts of stage 3 are one project: created, paid and sent in one act, collected by each on their own", () => {
  const steps = stepsOf({ campaignA: 'xlm' });
  for (const action of ['create', 'fund', 'send']) assert.equal(at(steps, 'G13.' + action), at(steps, 'G14.' + action));
  assert.notEqual(at(steps, 'G13.collect'), at(steps, 'G14.collect'));
});

test('in stage 2 Jules has sent all five gifts before anyone collects, and all are collected before anyone replies', () => {
  const steps = stepsOf({ campaignA: 'xlm' });
  const places = (action) => ['G08', 'G09', 'G10', 'G11', 'G12'].map((id) => at(steps, id + '.' + action));
  assert.ok(Math.max(...places('send')) < Math.min(...places('collect')));
  assert.ok(Math.max(...places('collect')) < Math.min(...places('reply')));
});

test('one stage alone keeps its set-up, and a stage that needs an earlier one is refused with the reason', () => {
  const alone = stepsOf({ campaignA: 'xlm', only: '3' });
  assert.deepEqual([...new Set(alone.map((step) => step.stage))], ['0', '3']);
  assert.deepEqual([...new Set(stepsOf({ campaignA: 'xlm', only: '4' }).map((step) => step.stage))], ['0', '4A', '4B']);
  assert.throws(() => stepsOf({ campaignA: 'xlm', only: '2' }), /needs stage 1/);
  assert.throws(() => stepsOf({ campaignA: 'xlm', only: '6' }), /needs every stage before it/);
  assert.throws(() => stepsOf({ campaignA: 'xlm', only: '7' }), /There is no stage 7/);
});
