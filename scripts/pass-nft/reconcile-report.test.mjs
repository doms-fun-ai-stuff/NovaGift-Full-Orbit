// node --test scripts/pass-nft/reconcile-report.test.mjs
// The rules of the run that only reads, tried on rows as the database gives them: the token number a BigInt, the
// ledger a number, the times dates. No database, no file and no network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OPEN_OUTCOMES, namedIn, numberOf, openIn, reportOf, wrongIn } from './reconcile-report.mjs';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const then = new Date('2026-12-28T18:00:00.000Z');
/** A request as it is after an ordinary success: saved, and still naming the issuing transaction as its current one. */
const saved = (more = {}) => ({
  tokenNumber: 1n, status: 'SAVED', failure: null, issuedTxHash: A, issuedLedger: 1234, issuedAt: then, savedAt: then, txHash: A, attempts: 1,
  tries: [{ number: 1, outcome: 'succeeded', txHash: A }],
  ...more,
});
const fresh = (more = {}) => ({
  tokenNumber: 2n, status: 'REQUESTED', failure: null, issuedTxHash: null, issuedLedger: null, issuedAt: null, savedAt: null, txHash: null, attempts: 0, tries: [],
  ...more,
});

test('a saved request is at an end with its one succeeded transaction, also while it still holds exactly that one', () => {
  assert.equal(openIn(saved()), null);
  assert.equal(openIn(saved({ txHash: null })), null, 'and when the server has cleared it');
  assert.equal(openIn(saved({ status: 'MOVED' })), null);
  assert.match(openIn(saved({ txHash: B })), /another transaction than the issuing one/);
  assert.match(openIn(saved({ issuedTxHash: B, txHash: B })), /not its one transaction that succeeded/, 'the issuing hash is no attempt of its own');
  assert.match(openIn(saved({ issuedTxHash: null })), /not its one transaction that succeeded/);
  assert.match(openIn(saved({ tries: [{ number: 1, outcome: 'failed', txHash: A }] })), /not its one transaction that succeeded/);
  assert.match(openIn(saved({ tries: [{ number: 1, outcome: 'succeeded', txHash: A }, { number: 2, outcome: 'succeeded', txHash: B }], attempts: 2 })), /not its one transaction that succeeded/, 'two that succeeded');
  for (const missing of [{ issuedLedger: null }, { issuedAt: null }, { savedAt: null }]) assert.match(openIn(saved(missing)), /does not record the ledger and the times/, JSON.stringify(missing));
});

test('an attempt without a recorded end keeps a request open, whatever its status says', () => {
  for (const outcome of OPEN_OUTCOMES) {
    for (const status of ['SUBMITTED', 'SAVED', 'FAILED', 'REQUESTED']) {
      assert.match(openIn(saved({ status, tries: [{ number: 1, outcome, txHash: A }] })), /1 of its transactions has no recorded end/, `${status}, ${outcome}`);
    }
  }
  assert.match(openIn(saved({ tries: [{ number: 1, outcome: 'reserved', txHash: A }, { number: 2, outcome: 'sent', txHash: B }] })), /2 of its transactions have no recorded end/);
});

test('a token that landed while the request is not saved is never an end: FAILED with a succeeded attempt too', () => {
  for (const status of ['FAILED', 'REQUESTED', 'SUBMITTED', 'BLOCKED', 'SUSPENDED']) {
    assert.match(openIn(saved({ status })), new RegExp(`a token landed, and the request is ${status}, not saved`), status);
  }
  const failedOne = { number: 1, outcome: 'failed', txHash: A };
  assert.match(openIn(fresh({ status: 'FAILED', issuedAt: then, tries: [failedOne], attempts: 1 })), /a token landed/, 'it records an issue');
  assert.match(openIn(fresh({ status: 'FAILED', issuedTxHash: A, tries: [failedOne], attempts: 1 })), /a token landed/);
});

test('failed, never begun, and what is not an end', () => {
  const dead = [{ number: 1, outcome: 'failed', txHash: A }];
  assert.equal(openIn(fresh({ status: 'FAILED', failure: 'one_attempt', tries: dead, attempts: 1 })), null);
  assert.equal(openIn(fresh({ status: 'FAILED', tries: [], attempts: 0 })), null);
  assert.match(openIn(fresh({ status: 'FAILED', txHash: A, tries: dead, attempts: 1 })), /still holds a transaction/);
  assert.equal(openIn(fresh()), null, 'requested, and nothing was ever reserved');
  assert.match(openIn(fresh({ tries: dead, attempts: 1 })), /it is REQUESTED: not at an end/, 'back at the start after an attempt');
  assert.match(openIn(fresh({ txHash: A })), /still holds a transaction/);
  assert.match(openIn(fresh({ status: 'SUBMITTED', tries: dead, attempts: 1 })), /it is SUBMITTED: not at an end/);
  for (const status of ['BLOCKED', 'SUSPENDED']) assert.match(openIn(fresh({ status, tries: dead, attempts: 1 })), new RegExp(`it is ${status}: a person looks at it`));
});

test('the transaction that a run was to find has to be among the attempts, with its end recorded', () => {
  assert.deepEqual(wrongIn([saved()], 'none'), []);
  assert.deepEqual(wrongIn([saved()], A), []);
  assert.equal(namedIn([saved()], A).attempt.number, 1);
  assert.deepEqual(wrongIn([saved()], B), [`the transaction ${B} that this run was to find is not among the attempts in this database`]);
  assert.deepEqual(wrongIn([], A), [`the transaction ${A} that this run was to find is not among the attempts in this database`]);
  const open = saved({ status: 'SUBMITTED', issuedTxHash: null, issuedLedger: null, issuedAt: null, savedAt: null, tries: [{ number: 1, outcome: 'sent', txHash: A }] });
  assert.deepEqual(wrongIn([open], A), ['number 1: 1 of its transactions has no recorded end', `the transaction ${A} has no recorded end`]);
  assert.deepEqual(wrongIn([saved(), fresh({ tries: [{ number: 1, outcome: 'failed', txHash: B }], attempts: 1 })], 'none'), ['number 2: it is REQUESTED: not at an end']);
});

test('what is written down is JSON, although the database gives the token number as a BigInt', () => {
  assert.throws(() => JSON.stringify({ tokenNumber: 1n }), TypeError, 'a BigInt as it is cannot be written');
  const report = reportOf({ rows: [saved(), fresh()], expected: A, seconds: 7, at: then });
  const read = JSON.parse(JSON.stringify(report));
  assert.deepEqual(read, {
    at: '2026-12-28T18:00:00.000Z',
    ledger: 'Stellar Testnet, as the relay outside reached it',
    expected: A,
    verdict: 'PASS',
    wrong: [],
    seconds: 7,
    requests: [
      { tokenNumber: 1, status: 'SAVED', failure: null, issuedTxHash: A, issuedLedger: 1234, currentTxHash: A, attempts: 1, tries: [{ number: 1, outcome: 'succeeded', txHash: A }] },
      { tokenNumber: 2, status: 'REQUESTED', failure: null, issuedTxHash: null, issuedLedger: null, currentTxHash: null, attempts: 0, tries: [] },
    ],
  });
  assert.equal(typeof read.requests[0].tokenNumber, 'number');
  const failing = JSON.parse(JSON.stringify(reportOf({ rows: [saved({ txHash: B })], expected: 'none', seconds: 150, at: then })));
  assert.equal(failing.verdict, 'FAIL');
  assert.deepEqual(failing.wrong, ['number 1: it holds another transaction than the issuing one as its current one']);
});

test('a token number is a whole number from 1 in 32 bits, as a BigInt or as a number, and nothing else', () => {
  assert.equal(numberOf(1n), 1);
  assert.equal(numberOf(4294967295n), 4294967295);
  assert.equal(numberOf(7), 7);
  for (const other of [0n, -1n, 4294967296n, 2n ** 64n, 1.5, NaN, '1', null, undefined, {}]) {
    assert.throws(() => numberOf(other), /A token number is not a whole number from 1/, String(other));
  }
  assert.throws(() => reportOf({ rows: [saved({ tokenNumber: 0n })], expected: 'none', seconds: 1, at: then }), /A token number is not a whole number from 1/);
});
