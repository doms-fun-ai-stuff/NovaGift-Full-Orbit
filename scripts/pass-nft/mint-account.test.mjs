// node --test scripts/pass-nft/mint-account.test.mjs
// The account of the app's mints: the count of attempts and the running sum of fees (mint-account.mjs). Files only, in
// a folder of this test's own under the system's temporary folder; nothing is started and no network is asked.
import assert from 'node:assert/strict';
import { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { MOST_ATTEMPTS, addToAccount, leftIn, planFor, readAccount, sayOf, settlesOf, stroopsOf } from './mint-account.mjs';

let folder;
let made = 0;
before(() => { folder = mkdtempSync(join(tmpdir(), 'mint-account-test-')); });
after(() => { rmSync(folder, { recursive: true, force: true }); });
const fresh = () => join(folder, `account-${(made += 1)}`);
/** An account file with these lines after its first, each given a time. */
const written = (first, ...later) => {
  const file = fresh();
  writeFileSync(file, [first, ...later.map((line) => `2026-12-28T17:00:00.000Z ${line}`), ''].join('\n'), { mode: 0o600 });
  return file;
};
const FIRST = 'mint-account 1 budget 100000000 setup 17200200';
const GIVEN = { budget: 100_000_000, setup: 17_200_200, settles: [], attempt: 1, maxFee: 55_000_000 };
const NOTHING = /Nothing is started/;
/** The lines of a file without their times. (The first has none.) */
const linesOf = (file) => {
  const lines = readFileSync(file, 'utf8').split('\n');
  assert.equal(lines.pop(), '', 'its last line has its end');
  return lines.map((line, index) => (index === 0 ? line : line.replace(/^\S+ /, '')));
};

test('amounts and settlements are read as they are written, and as nothing else', () => {
  assert.deepEqual(['0', '1', '55000000', '10000000000'].map(stroopsOf), [0, 1, 55_000_000, 10_000_000_000]);
  for (const text of ['', '01', '-1', '1.0', '1e3', ' 1', '1 ', '10000000001', '100000000000', undefined, 5, null]) {
    assert.equal(stroopsOf(text), undefined, JSON.stringify(text));
  }
  assert.deepEqual(settlesOf('none'), []);
  assert.deepEqual(settlesOf('1=41234567'), [{ attempt: 1, charged: 41_234_567 }]);
  assert.deepEqual(settlesOf('2=0,10=5'), [{ attempt: 2, charged: 0 }, { attempt: 10, charged: 5 }]);
  for (const text of ['', 'None', '0=1', '11=1', '1=', '=1', '1=01', '1=1,', ',1=1', '1=1,1=2', '1=1 ', '1 = 1', '1=1;2=2', '1=-1', undefined, 1]) {
    assert.equal(settlesOf(text), undefined, JSON.stringify(text));
  }
});

test('a first journey begins the account: its first line, then the attempt with its whole highest fee reserved', () => {
  const file = fresh();
  assert.equal(readAccount(file), null, 'nothing is under the name yet');
  const plan = planFor(null, GIVEN);
  assert.deepEqual(plan.lines, [FIRST, 'attempt 1 reserved 55000000']);
  assert.equal(leftIn(plan.account), 100_000_000 - 17_200_200 - 55_000_000);
  addToAccount(file, plan.lines, true);
  assert.deepEqual(linesOf(file), plan.lines);
  assert.match(readFileSync(file, 'utf8').split('\n')[1], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z attempt 1 reserved 55000000$/, 'with its time');
  assert.deepEqual(readAccount(file), plan.account, 'and it reads back as what was planned');
  // A second making of the same file is refused: the file is there.
  assert.throws(() => addToAccount(file, plan.lines, true), /cannot be made \(EEXIST\)/);
  assert.deepEqual(linesOf(file), plan.lines, 'and nothing was added to it');
});

test('an attempt that is not settled keeps its whole reservation, and a second mint does not fit beside it', () => {
  const file = written(FIRST, 'attempt 1 reserved 55000000');
  const account = readAccount(file);
  assert.equal(leftIn(account), 27_799_800);
  assert.throws(() => planFor(account, { ...GIVEN, attempt: 2 }), /The budget does not hold this mint: its highest fee is 55000000 stroops, and 27799800 are left.*Nothing is started/);
  // Settled with what it was charged, the rest of its reservation is free again, and the second fits.
  const plan = planFor(account, { ...GIVEN, attempt: 2, settles: [{ attempt: 1, charged: 27_799_800 }] });
  assert.deepEqual(plan.lines, ['attempt 1 charged 27799800', 'attempt 2 reserved 55000000']);
  assert.equal(leftIn(plan.account), 0, 'to the last stroop');
  assert.throws(() => planFor(account, { ...GIVEN, attempt: 2, settles: [{ attempt: 1, charged: 27_799_801 }] }), /The budget does not hold this mint.*54999999 are left/);
  addToAccount(file, plan.lines, false);
  assert.deepEqual(linesOf(file), [FIRST, 'attempt 1 reserved 55000000', ...plan.lines]);
  assert.deepEqual(readAccount(file), plan.account);
  assert.match(sayOf(plan.account), /^budget 100000000 stroops, the setup charged 17200200, 2 of at most 10 attempts \(1 settled with 27799800 charged, 1 not settled with 55000000 reserved\), 0 left$/);
});

test('with the budget of five, the setup at its highest and a mint of 5.5 at most, no mint fits', () => {
  assert.throws(() => planFor(null, { ...GIVEN, budget: 50_000_000 }), /its highest fee is 55000000 stroops, and 32799800 are left of the budget of 50000000/);
});

test('the run that only reads reserves nothing, and may settle', () => {
  const account = readAccount(written(FIRST, 'attempt 1 reserved 55000000'));
  assert.deepEqual(planFor(account, { ...GIVEN, attempt: 0, maxFee: undefined }).lines, []);
  assert.deepEqual(planFor(account, { ...GIVEN, attempt: 0, settles: [{ attempt: 1, charged: 0 }] }).lines, ['attempt 1 charged 0']);
  // On no account yet it begins one, so that the budget is fixed from the first line on.
  assert.deepEqual(planFor(null, { ...GIVEN, attempt: 0 }).lines, [FIRST]);
  const file = fresh();
  addToAccount(file, [], true);
  assert.equal(readAccount(file), null, 'and no lines make no file');
});

test('what does not fit the account is refused, and says why', () => {
  const account = readAccount(written(FIRST, 'attempt 1 reserved 20000000', 'attempt 1 charged 19000000', 'attempt 2 reserved 20000000'));
  assert.equal(leftIn(account), 100_000_000 - 17_200_200 - 19_000_000 - 20_000_000);
  const refused = [
    [{ budget: 100_000_001 }, /begun with another budget or another charge of the setup/],
    [{ setup: 17_200_199 }, /begun with another budget or another charge of the setup/],
    [{ attempt: 2 }, /--attempt is 2, and the account holds 2: the next journey is attempt 3/],
    [{ attempt: 4 }, /--attempt is 4, and the account holds 2: the next journey is attempt 3/],
    [{ attempt: 11 }, /--attempt is 0 for the run that only reads, or the number of this journey, 1 to 10/],
    [{ attempt: -1 }, /--attempt is 0/],
    [{ attempt: 1.5 }, /--attempt is 0/],
    [{ attempt: 3, settles: [{ attempt: 1, charged: 1 }] }, /--settle names attempt 1, which is settled already/],
    [{ attempt: 3, settles: [{ attempt: 3, charged: 1 }] }, /--settle names attempt 3, which the account does not hold/],
    [{ attempt: 3, settles: [{ attempt: 2, charged: 20_000_001 }] }, /--settle names a charge for attempt 2 that is above what it reserved/],
    [{ attempt: 3, settles: undefined }, /--settle is the word none, or pairs/],
    [{ attempt: 3, maxFee: 0 }, /The highest fee of a mint is a whole number of stroops above 0/],
    [{ attempt: 3, maxFee: 43_799_801 }, /The budget does not hold this mint/],
    [{ budget: 0 }, /the budget above 0/],
    [{ budget: 17_200_199 }, /The setup was charged more than the whole budget/],
  ];
  for (const [change, why] of refused) {
    assert.throws(() => planFor(account, { ...GIVEN, attempt: 3, maxFee: 1, ...change }), (error) => why.test(error.message) && NOTHING.test(error.message), JSON.stringify(change));
  }
  assert.deepEqual(planFor(account, { ...GIVEN, attempt: 3, maxFee: 43_799_800 }).lines, ['attempt 3 reserved 43799800'], 'what just fits is taken');
});

test(`no attempt after the ${MOST_ATTEMPTS}th, however much is left`, () => {
  const ten = Array.from({ length: MOST_ATTEMPTS }, (none, index) => [`attempt ${index + 1} reserved 5`, `attempt ${index + 1} charged 1`]).flat();
  const account = readAccount(written(FIRST, ...ten));
  assert.equal(account.attempts.length, MOST_ATTEMPTS);
  assert.throws(() => planFor(account, { ...GIVEN, attempt: 11, maxFee: 1 }), /--attempt is 0 for the run that only reads, or the number of this journey, 1 to 10/);
  assert.throws(() => planFor(account, { ...GIVEN, attempt: 10, maxFee: 1 }), /The account holds all 10 attempts that it can hold: no further journey on this setup\. Nothing is started/);
  assert.deepEqual(planFor(account, { ...GIVEN, attempt: 0 }).lines, [], 'the run that only reads is still possible');
});

test('a file that is not in the account\'s form is no account', () => {
  const wrong = [
    ['no first line', ['']],
    ['another version', ['mint-account 2 budget 100000000 setup 17200200']],
    ['a budget of nothing', ['mint-account 1 budget 0 setup 0']],
    ['a setup above the budget', ['mint-account 1 budget 5 setup 6']],
    ['an amount with a leading zero', ['mint-account 1 budget 0100 setup 1']],
    ['a first attempt numbered 2', [FIRST, 'attempt 2 reserved 5']],
    ['an attempt twice', [FIRST, 'attempt 1 reserved 5', 'attempt 1 reserved 5']],
    ['an attempt that reserves nothing', [FIRST, 'attempt 1 reserved 0']],
    ['a charge for an attempt that is not there', [FIRST, 'attempt 1 charged 5']],
    ['a charge above the reservation', [FIRST, 'attempt 1 reserved 5', 'attempt 1 charged 6']],
    ['an attempt settled twice', [FIRST, 'attempt 1 reserved 5', 'attempt 1 charged 1', 'attempt 1 charged 1']],
    ['another word', [FIRST, 'attempt 1 refunded 5']],
    ['more reserved than the budget holds', [FIRST, 'attempt 1 reserved 82799801']],
  ];
  for (const [what, [first, ...later]] of wrong) assert.throws(() => readAccount(written(first, ...later)), NOTHING, what);
  // A line without its time, a line that was not written whole, and an empty line in the middle.
  for (const [what, text] of [
    ['a line without its time', `${FIRST}\nattempt 1 reserved 5\n`],
    ['a last line without its end', `${FIRST}\n2026-12-28T17:00:00.000Z attempt 1 reserved 5`],
    ['an empty line', `${FIRST}\n\n2026-12-28T17:00:00.000Z attempt 1 reserved 5\n`],
    ['an empty file', ''],
  ]) {
    const file = fresh();
    writeFileSync(file, text, { mode: 0o600 });
    assert.throws(() => readAccount(file), NOTHING, what);
  }
});

test('the account is a plain file of this user\'s own with mode 600 and one name, or it is not read', () => {
  const good = written(FIRST);
  assert.deepEqual(readAccount(good), { budget: 100_000_000, setup: 17_200_200, attempts: [] });
  const link = fresh();
  symlinkSync(good, link);
  assert.throws(() => readAccount(link), /is a link, has a second name, or is no plain file/);
  const open = written(FIRST);
  chmodSync(open, 0o640);
  assert.throws(() => readAccount(open), /is a link, has a second name, or is no plain file/);
  const twice = written(FIRST);
  linkSync(twice, fresh());
  assert.throws(() => readAccount(twice), /is a link, has a second name, or is no plain file/);
  // And a link under the name is not written through.
  const target = written(FIRST);
  const through = fresh();
  symlinkSync(target, through);
  assert.throws(() => addToAccount(through, ['attempt 1 reserved 5'], false), /cannot be opened \(ELOOP\)/);
  assert.deepEqual(linesOf(target), [FIRST], 'what the link names is as it was');
  assert.throws(() => addToAccount(fresh(), ['attempt 1 reserved 5'], false), /cannot be opened \(ENOENT\)/, 'and an account that is said to be there is not made');
});
