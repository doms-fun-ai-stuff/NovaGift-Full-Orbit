// node --import tsx --test tests/rig/usdc/crowd/crowd.test.mjs
// The figures of a crowd run are worth nothing if they look right when the money went wrong. So most cases here are a
// run in which something happened that must show: paid twice, queued and never paid, paid to somebody else, a failed
// transaction, a limit met.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { busiestSecond, figuresOf, fixed7, fromCsv, minutesOf, mostInAMinute, paymentsBy, problemsOf, quantiles, ticketsOf, toCsv, toStroops } from './figures.mjs';
import { limitsInForce } from './limits.mjs';
import { requestsInLog, transactionsIn } from './records.mjs';

const T0 = Date.parse('2026-12-24T15:00:00.000Z');
const at = (seconds) => new Date(T0 + seconds * 1000).toISOString();
const sender = (requests, submit = 0) => ({ requests, peakSecond: Math.min(requests, 7), byKind: { account: requests - submit, submit } });
const answered = { ticket: 't001', pageSaysUsed: true, sameWallet: '400 code_already_used', otherWallet: '400 code_already_used', refused: true, moneyMoved: false };

/** Three guests, plain XLM: everything in order. A case changes what it is about. */
function inOrder() {
  const guests = [1, 2, 3].map((n) => ({ ticket: 't00' + n, ticket_id: 'id' + n, wallet: 'w00' + n, address: 'GUEST' + n, wallet_existed: 'no', opened_at: at(n), ready_at: at(n + 1), asked_at: at(10), presses: '1', request_sent_at: at(10.1), request_answered_at: at(10.5), answer: '200', told_to_wait: '', answer_on_screen_at: at(10 + n), confirmed_on_screen_at: at(20 + n), problem: '' }));
  const pay = (n, ledger = 20 + n) => ({ ledger, closedAt: at(12 + n), hash: 'pay' + n, successful: true, source: 'DIST', feeStroops: '100', operations: [{ type: 'create_account', result: 'op_success', from: 'DIST', to: 'GUEST' + n, xlm: '3.0000000', usdc: null }] });
  return {
    run: { run: 'xlm-together', commit: 'c', guests: 3, finished: true, giftXlm: '3.0000000', openingLedger: 10, accounts: { host: 'HOST', distribution: 'DIST' }, generalLimitPolicy: '1000;w=60', fundingSeconds: 2, cores: 24, priceRequests: { host: 0, guests: 0 }, usedTicketsAgain: [answered, answered, answered], missingPaymentLook: { says: 'No unrecorded payment for this event was found.', server: { status: 200, recorded: 0 } }, ledgerCounter: { crowd: { bySender: { api: sender(3), worker: sender(12, 3), scheduler: sender(0), browser: sender(0), other: sender(0) }, total: { requests: 15, peakSecond: 7 } } } },
    guests,
    database: {
      tickets: [1, 2, 3].map((n) => ({ id: 'id' + n, status: 'USED', claimedAt: at(10.4) })),
      payouts: [1, 2, 3].map((n) => ({ ticketId: 'id' + n, to: 'GUEST' + n, xlm: '3.0000000', attempts: 0, rebuilds: 0, submittedAt: at(12 + n), confirmedAt: at(12.5 + n), failedAt: null, txHash: 'pay' + n })),
      event: {},
    },
    transactions: [
      { ledger: 5, closedAt: at(-60), hash: 'before', successful: true, source: 'DIST', feeStroops: '100', operations: [{ type: 'payment', from: 'DIST', to: 'GUEST1', xlm: '3.0000000' }] },
      { ledger: 11, closedAt: at(-5), hash: 'deposit', successful: true, source: 'HOST', feeStroops: '100', operations: [{ type: 'payment', from: 'HOST', to: 'DIST', xlm: '9.0000000' }] },
      pay(1), pay(2), pay(3),
    ],
    submissions: { pay1: 1, pay2: 1, pay3: 1 },
    balances: [
      { account: 'host', xlm_before: '109.0000100', xlm_after: '100.0000000', usdc_before: '250.0000000', usdc_after: '250.0000000' },
      { account: 'distribution', xlm_before: '1000.0000000', xlm_after: '999.9999700', usdc_before: '', usdc_after: '' },
      { account: 'market', xlm_before: '5.0000000', xlm_after: '5.0000000', usdc_before: '1.0000000', usdc_after: '1.0000000' },
      ...[1, 2, 3].map((n) => ({ account: 'w00' + n, xlm_before: '', xlm_after: '3.0000000', usdc_before: '', usdc_after: '' })),
    ],
    appRequests: [{ arrived_at: at(1), from: 'guest', status: '200' }, { arrived_at: at(10.1), from: 'guest', status: '200' }, { arrived_at: at(10.2), from: 'guest', status: '200' }, { arrived_at: at(200), from: 'runner', status: '200' }],
    ledgerSamples: [],
    guestRequests: [{ ticket: 't001', kind: 'claim', status: '200', limit: '', sent_at: at(10.1) }],
    machine: [{ load_1_minute: '3.10', time_wait: '10', memory_free_gb: '80.0' }, { load_1_minute: '9.50', time_wait: '900', memory_free_gb: '60.5' }],
  };
}
const judged = (records) => {
  const figures = figuresOf(records);
  return { figures, problems: problemsOf(figures) };
};

test('a run in order: every figure from its own source, and nothing to complain about', () => {
  const { figures: f, problems } = judged(inOrder());
  assert.deepEqual(problems, []);
  assert.deepEqual([f.guests.paymentsSettledOnLedger, f.guests.paymentsOnLedger, f.money.principal, f.money.paidToGuests], [3, 3, '9.0000000', '9.0000000']);
  assert.deepEqual([f.money.host.change, f.money.host.fees, f.money.payingAccount.change, f.money.payingAccount.fees, f.money.unaccounted], ['-9.0000100', '0.0000100', '-0.0000300', '0.0000300', '0.0000000']);
  assert.deepEqual(f.seconds.pressUntilAnswerOnScreen, { of: 3, median: 2, p95: 3, slowest: 3 });
  assert.deepEqual(f.backlog, { largest: 3, leftAtTheEnd: 0, clearedAfterLastAcceptance: 5.1 });
  assert.deepEqual([f.requests.ledger.fromTheApp, f.requests.app.whileTheCrowdWasThere.all, f.requests.app.whileTheCrowdWasThere.busiestSecond], [15, 3, 2], 'the runner\'s own request came after the crowd');
  assert.deepEqual([f.machine.loadAtStart, f.machine.highestLoad], [3.1, 9.5]);
  assert.equal(ticketsOf(inOrder())[0].outcome, 'settled');
});

test('a queued payment is not a delivered one, whatever the guest was told and the database says', () => {
  const records = inOrder();
  records.transactions.pop();
  const { figures: f, problems } = judged(records);
  assert.deepEqual([f.guests.claimsAccepted, f.guests.paymentsSettledOnLedger, f.guests.acceptedButNotPaid], [3, 2, 1]);
  assert.equal(f.comparedWithTheDatabase.payoutsConfirmed, 3);
  assert.ok(problems.some((p) => p.startsWith('the database names the same transactions as the ledger: false')));
  assert.equal(ticketsOf(records)[2].outcome, 'accepted, not paid');
});

test('a transaction that failed on the ledger pays nobody, and its fee is counted', () => {
  const records = inOrder();
  records.transactions.at(-1).successful = false;
  const { figures: f } = judged(records);
  assert.deepEqual([f.guests.paymentsSettledOnLedger, f.money.payingAccount.failed, f.money.payingAccount.fees], [2, 1, '0.0000300']);
});

test('a guest paid twice shows, although every guest is paid', () => {
  const records = inOrder();
  records.transactions.push({ ...records.transactions.at(-1), ledger: 30, hash: 'pay3again' });
  const { figures: f, problems } = judged(records);
  assert.deepEqual([f.guests.paymentsSettledOnLedger, f.guests.paidTwice, f.guests.paymentsOnLedger], [3, 1, 4]);
  assert.ok(problems.includes('guests paid twice: 1, should be 0'));
});

test('a payment to an address that is no guest\'s, and one of another amount', () => {
  const records = inOrder();
  records.transactions.at(-1).operations[0].to = 'STRANGER';
  records.transactions.at(-2).operations[0].xlm = '2.9999999';
  const { figures: f, problems } = judged(records);
  assert.deepEqual([f.guests.paidToAWrongWallet, f.guests.paidAWrongAmount, f.guests.paymentsSettledOnLedger], [1, 1, 2]);
  assert.ok(problems.length >= 3);
});

test('money that no transaction explains', () => {
  const records = inOrder();
  records.balances[0].xlm_after = '99.9999999';
  assert.deepEqual(judged(records).problems, ['XLM that no transaction and no fee explains: -0.0000001, should be 0.0000000']);
});

test('a limit that was met is a figure: who was told to wait, and by which limit', () => {
  const records = inOrder();
  Object.assign(records.guests[1], { told_to_wait: '429 claim_rate_limited Too many claim attempts on this network.', presses: '2' });
  records.guestRequests.push({ ticket: 't002', kind: 'claim', status: '429', limit: '', message: 'Too many claim attempts on this network.', sent_at: at(10.2) });
  records.appRequests[2].status = '429';
  const { figures: f, problems } = judged(records);
  assert.deepEqual([f.guests.deferred, f.guests.pressedAgain, f.guests.refused, f.requests.app.refusedByALimit, f.guests.confirmedMoreThan30SecondsAfterAcceptance], [1, 1, 0, 1, 0]);
  assert.deepEqual(f.requests.app.limitsMet, { 'Too many claim attempts on this network.': 1 });
  assert.deepEqual(problems, []);
});

test('a guest who was refused for good is refused, and one who never pressed did not ask', () => {
  const records = inOrder();
  records.transactions.splice(-2);
  records.database.tickets[1].claimedAt = records.database.tickets[2].claimedAt = null;
  records.database.payouts.splice(-2);
  records.guests[1].answer = '400 event_inactive';
  Object.assign(records.guests[2], { answer: '', presses: '0', asked_at: '' });
  assert.deepEqual(ticketsOf(records).map((t) => t.outcome), ['settled', 'refused', 'did not ask']);
  assert.equal(judged(records).figures.guests.refused, 1);
});

test('funded from USDC: one conversion and one price request by the host are asked for, and none by a guest', () => {
  const records = inOrder();
  records.run.run = 'usdc-together';
  records.transactions.splice(1, 0, { ledger: 11, closedAt: at(-9), hash: 'conversion', successful: true, source: 'HOST', feeStroops: '100', operations: [{ type: 'path_payment_strict_receive', from: 'HOST', to: 'HOST', xlm: '9.0000000', usdcSpent: '1.8000000' }] });
  Object.assign(records.balances[0], { xlm_after: '108.9999900', usdc_after: '248.2000000' });
  records.balances[2].xlm_after = '-4.0000000';
  records.run.priceRequests = { host: 1, guests: 1 };
  const { figures: f, problems } = judged(records);
  assert.deepEqual([f.usdc.conversions, f.usdc.usdcSpent, f.money.hostUsdc.change, f.money.unaccounted], [1, '1.8000000', '-1.8000000', '0.0000000']);
  assert.deepEqual(problems, ['price requests for guests: 1, should be 0']);
});

test('the look for a missing payment: what the page says is written down and not judged; no answer is a problem', () => {
  const records = inOrder();
  records.run.missingPaymentLook = { says: 'No unrecorded payment for this event was found. Only recent payments could be checked.', saysOnlyRecentPayments: true, server: { status: 200, recorded: 0, readBackToTheStart: false } };
  const { figures: f, problems } = judged(records);
  assert.equal(f.missingPaymentLook.saysOnlyRecentPayments, true);
  assert.deepEqual(problems, []);
  records.run.missingPaymentLook = { problem: 'Timeout' };
  assert.equal(judged(records).problems.length, 2);
});

test('requests by minute: running totals become counts, also across the moment the counter is set to zero', () => {
  const sample = (time, api, worker) => ({ at: at(time), api, worker, scheduler: 0, browser: 0, other: 0, total: api + worker, worker_submit: worker });
  const rows = minutesOf([{ arrived_at: at(1), from: 'guest', status: '200' }, { arrived_at: at(1.5), from: 'guest', status: '429' }, { arrived_at: at(61), from: 'runner', status: '200' }], [sample(1, 5, 0), sample(30, 9, 2), sample(59, 1, 0), sample(61, 4, 6)]);
  assert.deepEqual(rows.map((r) => [r.minute, r.app_from_guests, r.app_from_the_runner, r.app_refused_429, r.app_busiest_second, r.ledger_from_api, r.ledger_from_worker]), [['2026-12-24T15:00Z', 2, 0, 1, 2, 10, 2], ['2026-12-24T15:01Z', 0, 1, 0, 1, 3, 6]]);
});

test('ranks, seconds, minutes, amounts and tables', () => {
  assert.deepEqual(quantiles(Array.from({ length: 200 }, (_, i) => (i + 1) * 1000)), { of: 200, median: 100, p95: 190, slowest: 200 });
  assert.deepEqual(quantiles([]), { of: 0, median: null, p95: null, slowest: null });
  assert.equal(busiestSecond([1000, 1999, 2000]), 2);
  assert.equal(mostInAMinute([0, 30_000, 59_999, 60_000]), 3);
  assert.deepEqual([fixed7(-100n), toStroops('-0.0000100'), toStroops('3')], ['-0.0000100', -100n, 30_000_000n]);
  const rows = [{ a: 'x, "y"', b: 'two\nlines' }, { a: '', b: '3' }];
  assert.deepEqual(fromCsv(toCsv(['a', 'b'], rows)), rows);
});

test('the server\'s log: who asked, when it arrived and which limit; no address, path or header is kept', () => {
  const line = (agent, extra = {}) => JSON.stringify({ time: T0 + 1000, responseTime: 250, req: { method: 'GET', url: '[REDACTED]', headers: { 'user-agent': agent }, remoteAddress: '127.0.0.1' }, res: { statusCode: 200, headers: { 'ratelimit-policy': '4000;w=60' } }, ...extra });
  const text = [line('Mozilla/5.0 (Linux; Android 11; Pixel 5) Chrome'), line('Mozilla/5.0 (X11) Chrome'), line('node'), 'not json "responseTime"', line('node', { time: T0 - 5000 })].join('\n');
  const rows = requestsInLog(text, T0);
  assert.deepEqual(rows.map((r) => r.from), ['guest', 'browser', 'runner']);
  assert.deepEqual(rows[0], { arrived_at: at(0.75), from: 'guest', method: 'GET', status: 200, milliseconds: 250, limit: '4000;w=60' });
});

test('the ledger\'s transactions are kept without their signed form, and a new account counts as paid', () => {
  const [tx] = transactionsIn({ transactions: { h: { ledger: 4, createdAt: at(0), hash: 'h', successful: true, sourceAccount: 'DIST', sourceAccountSequence: '7', feeCharged: '100', envelopeXdr: 'AAAA', resultXdr: 'BBBB', signatures: ['CCCC'], memo_type: 'none', operations: [{ type: 'create_account', code: 'op_success', source: 'DIST', funder: 'DIST', account: 'GUEST1', starting_balance: '3.0000000' }] } } });
  assert.doesNotMatch(JSON.stringify(tx), /AAAA|BBBB|CCCC/);
  assert.deepEqual(paymentsBy('DIST', [tx], 3).map((p) => [p.to, p.xlm]), [['GUEST1', '3.0000000']]);
});

test('the limits a run writes down are the ones in the source', () => {
  assert.ok(limitsInForce().length > 10);
  assert.throws(() => limitsInForce(() => 'const BATCH_SIZE = 200;'), /no longer set/);
});
