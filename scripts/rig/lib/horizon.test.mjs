import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatXlm, friendbotFund, spendable, toStroops, xlm } from './horizon.mjs';

const reply = (status, body = {}) => ({ status, json: async () => body });
const noSleep = async () => {};

test('amounts convert to exact stroops and back', () => {
  assert.equal(toStroops('10000.0000000'), xlm(10000));
  assert.equal(toStroops('0.1'), 1_000_000n);
  assert.equal(formatXlm(61_000_000n), '6.1 XLM');
  assert.equal(formatXlm(xlm(3)), '3 XLM');
  assert.throws(() => toStroops('1e3'));
});

test('spendable subtracts the minimum balance and selling liabilities', () => {
  const account = { subentry_count: 1, balances: [{ asset_type: 'native', balance: '10.0000000', selling_liabilities: '1.0000000' }] };
  assert.equal(spendable(account, 5_000_000n), xlm(10) - 3n * 5_000_000n - xlm(1));
});

test('Friendbot retries server errors with growing delays, then succeeds', async () => {
  const answers = [reply(503), reply(502), reply(200, { hash: 'abc' })];
  const delays = [];
  const result = await friendbotFund('https://fb.test', 'GX', {
    fetchImpl: async () => answers.shift(), sleep: noSleep, onRetry: ({ delayMs }) => delays.push(delayMs), baseDelayMs: 100,
  });
  assert.deepEqual(result, { created: true, hash: 'abc' });
  assert.deepEqual(delays, [100, 200]);
});

test('an already funded account counts as done; other client errors fail at once', async () => {
  const already = await friendbotFund('https://fb.test', 'GX', { fetchImpl: async () => reply(400, { detail: 'account already funded' }), sleep: noSleep });
  assert.deepEqual(already, { created: false, hash: null });
  let calls = 0;
  await assert.rejects(friendbotFund('https://fb.test', 'GX', { fetchImpl: async () => (calls++, reply(400, { detail: 'invalid address' })), sleep: noSleep }), /refused/);
  assert.equal(calls, 1);
});

test('Friendbot gives up after the last attempt', async () => {
  const fetchImpl = async () => {
    throw new Error('ECONNRESET');
  };
  await assert.rejects(friendbotFund('https://fb.test', 'GX', { fetchImpl, sleep: noSleep, attempts: 3 }), /after 3 attempts \(last: ECONNRESET\)/);
});
