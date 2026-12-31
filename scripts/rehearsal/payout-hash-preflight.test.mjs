import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StrKey } from '@stellar/stellar-sdk';

const load = () => import('./payout-hash-preflight.mjs');
const recipient = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));
const job = (id, txHash, overrides = {}) => ({
  id, type: 'QR_PAYOUT', txHash, submittedAt: new Date(), confirmedAt: null, failedAt: null,
  payload: { amount: '3.0000000', amountAtomic: '30000000', recipient, extra: 'private' },
  lastError: 'private', txXdr: 'private', ...overrides,
});

test('reports every duplicate group from the partial index across terminal states with only safe fields', async () => {
  const { duplicatePayouts } = await load();
  const a = 'a'.repeat(64);
  const rows = [job('first', a, { confirmedAt: new Date() }), job('second', a, { failedAt: new Date() }),
    job('third', ''), job('fourth', '', { payload: { recipient: 'private', amount: 'private', amountAtomic: 'private' } }),
    job('only', 'b'.repeat(64)), job('ignored', a, { type: 'EMAIL_SEND' }), job('none', null), job('none2', null)];
  const before = structuredClone(rows);
  const groups = duplicatePayouts(rows);
  assert.deepEqual(rows, before);
  const amount = { amount: '3.0000000', amountAtomic: '30000000', recipient };
  assert.deepEqual(groups, [
    [{ id: 'first', state: 'confirmed', ...amount }, { id: 'second', state: 'failed', ...amount }],
    [{ id: 'third', state: 'submitted', ...amount },
      { id: 'fourth', state: 'submitted', amount: null, amountAtomic: null, recipient: null }],
  ]);
});

test('reads a consistent read-only snapshot and returns a failing exit code for collisions', async () => {
  const { runPreflight } = await load();
  let writable = false;
  const rows = [job('one', 'duplicate')];
  const connect = async (_database, run) => run({
    $transaction: async (read, opts) => {
      assert.equal(opts.isolationLevel, 'RepeatableRead');
      return read({
        $queryRaw: async sql => {
          assert.equal(sql.join(''), 'SHOW transaction_read_only');
          return [{ transaction_read_only: writable ? 'off' : 'on' }];
        },
        outbox: { findMany: async ({ select, where }) => {
          assert.equal(writable, false);
          assert.deepEqual(where, { type: 'QR_PAYOUT', txHash: { not: null } });
          assert.deepEqual(Object.keys(select).sort(), ['confirmedAt', 'failedAt', 'id', 'payload', 'submittedAt', 'txHash', 'type']);
          return rows;
        } },
      });
    },
  });
  assert.deepEqual(await runPreflight({}, connect), { exitCode: 0, groups: [] });
  rows.push(job('two', 'duplicate'));
  assert.equal((await runPreflight({}, connect)).exitCode, 1);
  writable = true;
  await assert.rejects(runPreflight({}, connect), /read-only-required/);
});
