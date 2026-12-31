// The page as it is, and then each of its numbers and each part of the record changed once: every change has to be found.
//   node --test docs/evidence/crowd-2026-12-30/check.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PAGE, RECORD, problemsOf, time } from './check.mjs';

const page = readFileSync(PAGE, 'utf8');
const record = () => JSON.parse(readFileSync(RECORD, 'utf8'));
const kept = record();

test('the page agrees with the record', () => assert.deepEqual(problemsOf(page, kept), []));

test('a change of any number on the page is found, and so is a row too few or too many', () => {
  // Not the targets of links and the commands: they name files, and scripts/release/check-links.mjs looks after those.
  const quiet = page.replace(/\]\([^)]*\)|```[^]*?```/g, (text) => ' '.repeat(text.length));
  let numbers = 0;
  for (const { index } of quiet.matchAll(/\d+/g)) {
    const changed = page.slice(0, index) + (page[index] === '7' ? '8' : '7') + page.slice(index + 1);
    assert.notEqual(problemsOf(changed, kept).length, 0, page.slice(Math.max(0, index - 40), index + 20));
    numbers += 1;
  }
  assert.ok(numbers > 100, `only ${numbers} numbers on the page`);
  for (const line of page.split('\n').filter((one) => one.startsWith('| ') && !one.startsWith('| ---'))) {
    assert.notEqual(problemsOf(page.replace(`${line}\n`, ''), kept).length, 0, line);
    assert.notEqual(problemsOf(page.replace(line, `${line}\n| Guests who left | 1 | 2 |`), kept).length, 0, line);
  }
});

test('a record that does not add up is found', () => {
  const change = (what) => {
    const other = record(), [before, after] = other.runs, at = (run, test) => run.eachGuest.find((row) => test(Object.fromEntries(run.columns.map((name, i) => [name, row[i]]))));
    const set = (run, row, name, value) => { row[run.columns.indexOf(name)] = value; };
    what({ before, after, set, paid: (run) => at(run, ({ outcome }) => outcome === 'paid'), refused: (run) => at(run, ({ outcome }) => outcome !== 'paid') });
    return problemsOf(page, other).filter((problem) => !problem.startsWith('the page should say'));
  };
  const trials = {
    'a guest twice': ({ after }) => { after.eachGuest[1][0] = 1; },
    'a guest missing': ({ after }) => { after.eachGuest.pop(); },
    'a guest neither paid nor refused': ({ after, set, refused }) => set(after, refused(after), 'outcome', 'left'),
    'a refusal for another reason': ({ before, set, refused }) => set(before, refused(before), 'outcome', 'refused (unknown)'),
    'one transaction for two guests': ({ after, set, paid }) => set(after, paid(after), 'transaction', after.eachGuest.findLast((row) => row.at(-1)).at(-1)),
    'a payment without a transaction': ({ after, set, paid }) => set(after, paid(after), 'transaction', null),
    'a refused guest with a payment': ({ after, set, refused }) => set(after, refused(after), 'paidMs', 1),
    'a gift of another event': ({ after, set, paid }) => set(after, paid(after), 'event', 2),
    'one stroop more to the guests': ({ after }) => { after.paidStroops = String(BigInt(after.paidStroops) + 1n); },
    'one stroop less for a host': ({ after }) => { after.refundsStroops[1] = String(BigInt(after.refundsStroops[1]) - 1n); },
    'money still held': ({ after }) => { after.stillHeldStroops = '1'; },
    'more paid in': ({ before }) => { before.fundedStroops = String(BigInt(before.fundedStroops) + 1n); },
    'a guest told to wait after the change': ({ after, set, paid }) => { set(after, paid(after), 'toldToWait', 1); set(after, paid(after), 'waitedMs', 9); },
    'a wait without a word': ({ before, set, paid }) => set(before, paid(before), 'waitedMs', 9),
    'another plan in the second run': ({ after, set, paid }) => set(after, paid(after), 'meantToPressMs', 3),
    'another limit in the second run': ({ after }) => { after.generalLimitPerMinute = 1000; },
    'a late yes': ({ after, set, paid }) => { set(after, paid(after), 'paidMs', 40_001); set(after, paid(after), 'reservedMs', 40_000); },
  };
  for (const [name, what] of Object.entries(trials)) assert.notEqual(change(what).length, 0, name);
  // The run that was ended by hand may hold money for saved spots, and nothing else may be loose in it.
  const larger = {
    'a saved spot too few': (run, cell) => cell(({ outcome }) => outcome === 'saved a spot', 'outcome', 'refused (pass_expired)'),
    'a saved spot with a payment': (run, cell) => cell(({ outcome }) => outcome === 'saved a spot', 'paidMs', 1),
    'one stroop less held': (run) => { run.stillHeldStroops = String(BigInt(run.stillHeldStroops) - 1n); },
    'a page that never showed an early payment': (run, cell) => cell(({ outcome }) => outcome === 'paid', 'shownMs', null),
    'a press without a time': (run, cell) => cell(({ outcome, shownMs }) => outcome === 'paid' && shownMs !== null, 'pressedMs', null),
    'a run that ended by itself': (run) => { run.endedByHand = false; },
    'a guest told to wait': (run, cell) => { cell(({ outcome }) => outcome === 'paid', 'toldToWait', 1); cell(({ outcome }) => outcome === 'paid', 'waitedMs', 9); },
  };
  for (const [name, what] of Object.entries(larger)) {
    const other = record(), run = other.runs[2], value = (row, column) => row[run.columns.indexOf(column)];
    what(run, (test, column, to) => { run.eachGuest.find((row) => test({ outcome: value(row, 'outcome'), shownMs: value(row, 'shownMs') }))[run.columns.indexOf(column)] = to; });
    assert.notEqual(problemsOf(page, other).filter((problem) => !problem.startsWith('the page should say')).length, 0, name);
  }
});

test('times are written as on the page', () => assert.deepEqual([14, 994, 9270, 59_940, 60_000, 296_345, 2_216_394].map(time), ['0.01 s', '0.99 s', '9.3 s', '59.9 s', '1 min 0 s', '4 min 56 s', '36 min 56 s']));
