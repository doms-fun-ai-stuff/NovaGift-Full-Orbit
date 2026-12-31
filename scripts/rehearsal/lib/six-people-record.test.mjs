import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { StepFailed, countsBetween, createRecord, plainWords, rollingPeak } from './six-people-record.mjs';

const WALLET = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const folder = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'six-people-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const lines = (dir, name) => readFileSync(join(dir, name), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const record = (dir, more = {}) => createRecord(dir, { by: 'request', commit: 'abc1234', rigTime: () => new Date('2026-12-24T12:00:00Z'), ...more });
const step = (key, more = {}) => ({ keys: [key], stage: '1', person: 'Jules', expected: 'one gift is made', ...more });

test('a line has exactly the fields of the form, once for each key', async (t) => {
  const dir = folder(t);
  const run = record(dir);
  await run.act(step('G01.fund'), async (note) => { note.asked_wallet = 1; note.said = 'Funded'; });
  const [line] = lines(dir, 'run-record.jsonl');
  assert.deepEqual(Object.keys(line), ['key', 'person', 'by', 'started', 'ended', 'rig_time', 'outcome', 'presses', 'asked_wallet', 'said']);
  assert.deepEqual([line.key, line.person, line.by, line.outcome, line.presses, line.asked_wallet, line.said, line.rig_time], ['G01.fund', 'Jules', 'request', 'done', 1, 1, 'Funded', '2026-12-24T12:00:00.000Z']);
  await assert.rejects(run.act(step('G01.fund'), async () => {}), /G01.fund is already in the record/);
  assert.equal(lines(dir, 'run-record.jsonl').length, 1);
});

test('one act with two keys writes both lines with the same times', async (t) => {
  const dir = folder(t);
  await record(dir).act({ ...step('G13.fund'), keys: ['G13.fund', 'G14.fund'] }, async (note) => { note.asked_wallet = 1; });
  const [one, two] = lines(dir, 'run-record.jsonl');
  assert.deepEqual([one.key, two.key], ['G13.fund', 'G14.fund']);
  assert.deepEqual({ ...one, key: '' }, { ...two, key: '' });
});

test('one press that makes, pays and sends a gift asks the wallet once: the payment carries it, and it is never hidden', async (t) => {
  const dir = folder(t);
  const run = record(dir, { by: 'browser' });
  await run.act({ ...step('G01.create'), keys: ['G01.create', 'G01.fund', 'G01.send'] }, async (note) => { note.asked_wallet = 1; });
  await run.act({ ...step('G03.create'), keys: ['G03.create', 'G03.send'] }, async (note) => { note.asked_wallet = 2; });
  assert.deepEqual(lines(dir, 'run-record.jsonl').map(({ key, by, asked_wallet: asked }) => [key, by, asked]), [
    ['G01.create', 'browser', 0], ['G01.fund', 'browser', 1], ['G01.send', 'browser', 0],
    ['G03.create', 'browser', 2], ['G03.send', 'browser', 2], // nothing was to be paid here, so it is said on every line
  ]);
});

test('an act of two people has a line for each, with their own presses; an act whose person only shows on the day names that person', async (t) => {
  const dir = folder(t);
  const run = record(dir);
  const act = await run.act({ ...step('extra:sign_in:Sam'), keys: ['extra:sign_in:Sam', 'extra:sign_in:Lee'], people: ['Sam', 'Lee'] }, async (note) => { note.presses = 3; note.pressed = { Sam: 1, Lee: 2 }; });
  await run.act(step('extra:sign_in_again', { person: 'Lee' }), async (note) => { note.person = 'Sam'; });
  assert.deepEqual(lines(dir, 'run-record.jsonl').map(({ key, person, presses }) => [key, person, presses]), [
    ['extra:sign_in:Sam', 'Sam', 1], ['extra:sign_in:Lee', 'Lee', 2], // pressed more than once: it is said
    ['extra:sign_in_again', 'Sam', 1],
  ]);
  assert.equal(act.person, 'Sam and Lee');
  await run.act({ ...step('extra:a'), keys: ['extra:a', 'extra:b'], people: ['Sam', 'Lee'] }, async (note) => { note.pressed = { Sam: 1 }; });
  assert.equal(lines(dir, 'run-record.jsonl').at(-1).presses, 0); // nobody saw Lee press, so no press is claimed
});

test('a failure is written down and stays, and it stops the run', async (t) => {
  const dir = folder(t);
  const run = record(dir);
  await assert.rejects(run.act(step('G01.send'), async () => { throw new Error('The send answered 409 for ' + WALLET); }), StepFailed);
  const [line] = lines(dir, 'run-record.jsonl');
  assert.equal(line.outcome, 'failed');
  assert.equal(JSON.stringify(line).includes(WALLET), false);
  assert.match(run.table('1')[0].observed, /The send answered 409 for \[address\]/);
});

test('words for the record carry no address, link, code, key, email or amount, and none of the words kept out', () => {
  const said = plainWords('Sent 3 XLM (0.5 USDC) to ' + WALLET + ' or GBBD...FLA5, maya@inbox.test, at http://127.0.0.1:1/gift/0123456789abcdef0123456789abcdef with AB12CD34: Dear Maya, thanks', ['AB12CD34', 'Dear Maya, thanks']);
  assert.equal(said, 'Sent [amount] ([amount]) to [address] or [address], [email], at [link] with [left out]: [left out]');
  assert.equal(plainWords('Your gift was cancelled.'), 'Your gift was cancelled.');
  assert.equal(plainWords(null), null);
});

test('a mark waits until nothing is on its way, and the run waits for the observer', async (t) => {
  const dir = folder(t);
  const run = record(dir);
  let open = 2;
  await run.mark('1', { payoutsOpen: async () => open--, ledger: async () => 77, pollMs: 1 });
  assert.deepEqual(Object.keys(lines(dir, 'marks.jsonl')[0]), ['stage', 'ledger', 'at', 'rig_time', 'commit']);
  assert.equal(lines(dir, 'marks.jsonl')[0].rig_time, '2026-12-24T12:00:00.000Z'); // the rig's clock, not the workstation's
  assert.deepEqual([open, lines(dir, 'marks.jsonl')[0].ledger], [-1, 77]);
  await assert.rejects(run.observed('1', { limitMs: 5, pollMs: 1 }), /no answer from the observer for stage 1/);
  mkdirSync(join(dir, 'observer'), { recursive: true });
  writeFileSync(join(dir, 'observer', '1.ok'), '');
  await run.observed('1', { limitMs: 5, pollMs: 1 });
});

test("the observer's refusal ends the wait at once, names the stage and wins over an ok", async (t) => {
  const dir = folder(t);
  const run = record(dir);
  writeFileSync(join(dir, 'observer', '4A.refused'), '3 differences\n');
  const began = Date.now();
  await assert.rejects(run.observed('4A', { limitMs: 60_000 }), /^Error: The observer refused stage 4A/);
  writeFileSync(join(dir, 'observer', '4A.ok'), 'ok\n');
  await assert.rejects(run.observed('4A', { limitMs: 60_000 }), /refused stage 4A/);
  assert.ok(Date.now() - began < 5000);
});

test('a mark that waits too long says what it waited for, and is not written', async (t) => {
  const dir = folder(t);
  await assert.rejects(record(dir).mark('2', { payoutsOpen: async () => 3, ledger: async () => 1, pollMs: 1, limitMs: 5 }), /3 payouts are still queued or in flight/);
  assert.throws(() => lines(dir, 'marks.jsonl'));
});

test('the cast is private and holds addresses, test inboxes and ids only', (t) => {
  const dir = folder(t);
  const run = record(dir);
  const maya = { wallet: WALLET, email: 'maya+run@inbox.test' };
  run.cast({ people: { Maya: maya }, helper: { wallet: WALLET }, distribution: WALLET });
  run.project('P01', 'cm123');
  assert.equal(statSync(join(dir, 'cast.json')).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'cast.json'), 'utf8')), { people: { Maya: maya }, helper: { wallet: WALLET }, distribution: WALLET, projects: { P01: { id: 'cm123' } } });
  assert.throws(() => run.cast({ people: { Maya: { ...maya, wallet: 'S' + WALLET.slice(1) } } }), /not a public address/);
  for (const email of [undefined, 'maya@example.com']) assert.throws(() => run.cast({ people: { Maya: { ...maya, email } } }), /not a test inbox/);
});

test('the busiest minute is the most requests in any sixty seconds, not in a clock minute', () => {
  const samples = [[0, 0], [30, 10], [59, 40], [61, 90], [120, 95], [200, 96]].map(([s, total]) => ({ at: s * 1000, total }));
  assert.equal(rollingPeak(samples, 60_000), 80); // from second 30 (10 so far) to second 61 (90)
  assert.equal(rollingPeak(samples, 3_600_000), 96);
  assert.equal(rollingPeak([], 60_000), 0);
});

test('requests of one stage are the difference of two readings, for each sender', () => {
  const read = (api, worker) => ({ bySender: { api: { requests: api }, worker: { requests: worker } }, total: { requests: api + worker } });
  assert.deepEqual(countsBetween(read(5, 1), read(12, 4)), { api: 7, worker: 3, total: 10 });
});
