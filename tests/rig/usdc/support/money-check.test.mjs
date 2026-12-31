// node --test tests/rig/usdc/support/money-check.test.mjs
// The runner's reading of the money check's report (the USDC contract, section 8). The third review found a
// file named ledger-check.json that held the check's console text; the runner now keeps a report only when
// it is the JSON the check wrote for this very run, and counts anything else as a failed money check.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { declaredUnmatched, readMoneyReport, unmatchedProblem } from './money-check.mjs';

const since = Date.parse('2026-12-24T03:00:00.000Z');
const report = (over = {}) => ({
  generatedAt: '2026-12-24T03:00:05.000Z',
  mode: 'sim',
  result: 'PASS',
  failure: null,
  ok: true,
  account: { unmatched: [] },
  ...over,
});
const read = (value, exitCode = 0) => readMoneyReport(typeof value === 'string' ? value : JSON.stringify(value), { since, exitCode });

test('a PASS report of this run with exit 0 is a passed money check, and is kept as parsed JSON', () => {
  const judged = read(report());
  assert.deepEqual([judged.outcome, judged.problem], ['passed', null]);
  assert.deepEqual(judged.report.account.unmatched, []);
});

test('console text under a JSON name is no report: the money check failed, and nothing is kept', () => {
  const text = 'NovaGift ledger check: sim mode, settings from rig\n\nPASS  account  balances agree\ncredited to no project: 0\n';
  for (const body of [text, '', '[]', '"PASS"', 'null', JSON.stringify(report()) + '\nPASS', '{"result":"PASS"']) {
    const judged = read(body);
    assert.equal(judged.outcome, 'FAILED', JSON.stringify(body.slice(0, 20)));
    assert.equal(judged.report, null);
    assert.match(judged.problem, /not the JSON report|is not this run's/);
  }
});

test('a report of another run, another mode, or one that disagrees with the exit code is not this run\'s', () => {
  for (const [over, exitCode] of [
    [{ generatedAt: '2026-12-24T02:59:59.999Z' }, 0],
    [{ generatedAt: 'yesterday' }, 0],
    [{ mode: 'testnet' }, 0],
    [{ result: 'PASS' }, 1],
    [{ result: 'FAIL', ok: false }, 0],
    [{ result: 'UNSTABLE' }, 0],
    [{ result: 'maybe' }, 0],
    [{ account: undefined }, 0],
    [{ account: { unmatched: 'none' } }, 0],
  ]) {
    const judged = read(report(over), exitCode);
    assert.equal(judged.outcome, 'FAILED', JSON.stringify(over));
    assert.equal(judged.report, null);
  }
});

test('a FAIL report with exit 1, or an UNSTABLE one with exit 3, is this run\'s report of a money check that did not pass', () => {
  const failed = read(report({ result: 'FAIL', ok: false, failure: null }), 1);
  assert.deepEqual([failed.outcome, failed.problem], ['FAILED', null]);
  assert.equal(failed.report.result, 'FAIL');
  const unstable = read({ generatedAt: '2026-12-24T03:00:05.000Z', mode: 'sim', result: 'UNSTABLE', failure: 'the account kept moving' }, 3);
  assert.deepEqual([unstable.outcome, unstable.problem], ['FAILED', null]);
  assert.equal(unstable.report.result, 'UNSTABLE');
});

// Case V9 of the state table: account.unmatched is exactly what the case declared.
const hash = (digit) => digit.repeat(64);
const listing = (...unmatched) => report({ account: { unmatched } });
const stray = { kind: 'stray', hash: hash('a'), source: 'G', amount: '50000000', memo: null };
const uncounted = { kind: 'uncounted-deposit', hash: hash('b'), source: 'G', amount: '60000000', memo: 'NG-X', eventId: 'e' };

test('payments credited to no event: exactly the declared ones pass, by kind and hash, in any order', () => {
  assert.equal(unmatchedProblem(listing(), []), null);
  assert.equal(unmatchedProblem(listing(stray, uncounted), [{ kind: 'uncounted-deposit', hash: hash('b') }, { kind: 'stray', hash: hash('a') }]), null);
});

test('one nobody declared, one declared and not listed, another kind and a second listing of the same all fail', () => {
  assert.match(unmatchedProblem(listing(stray), []), /not declared: stray aaaaaaaaaaaa/);
  assert.match(unmatchedProblem(listing(), [{ kind: 'stray', hash: hash('a') }]), /declared and not listed: stray aaaaaaaaaaaa/);
  assert.match(unmatchedProblem(listing(uncounted), [{ kind: 'refused-deposit', hash: hash('b') }]), /not declared: uncounted-deposit/);
  assert.match(unmatchedProblem(listing(stray, stray), [{ kind: 'stray', hash: hash('a') }]), /2 listed, 1 declared/);
  assert.match(unmatchedProblem(report({ account: {} }), []), /lists no account\.unmatched/);
});

test('no file declares nothing; a file that is not such a list never reads as "nothing declared"', () => {
  assert.deepEqual(declaredUnmatched(''), []);
  assert.deepEqual(declaredUnmatched(JSON.stringify([{ kind: 'stray', hash: hash('a') }])), [{ kind: 'stray', hash: hash('a') }]);
  for (const text of ['{', '{}', 'null', '[1]', '[{"kind":"stray","hash":"short"}]']) {
    assert.equal(declaredUnmatched(text), null, text);
    assert.match(unmatchedProblem(listing(), declaredUnmatched(text)), /cannot be read/);
  }
});
