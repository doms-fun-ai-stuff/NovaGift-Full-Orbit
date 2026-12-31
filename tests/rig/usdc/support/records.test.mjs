// node --import tsx --test tests/rig/usdc/support/records.test.mjs
// The raw records of a case: every column is taken or named as left out, and nothing private is written.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { LEFT_OUT, TAKEN, accountsIn, transactionsIn, withoutSecrets } from './records.mjs';

const schema = readFileSync(new URL('../../../../prisma/schema.prisma', import.meta.url), 'utf8');
const models = new Set([...schema.matchAll(/^model (\w+) \{/gm)].map((m) => m[1]));
/** The columns of a table: its fields that are no relation to another table. */
const columns = (table) =>
  [...new RegExp(`^model ${table} \\{\\n([^]*?)^\\}`, 'm').exec(schema)[1].matchAll(/^ {2}(\w+) +(\w+)(?:\[\]|\?)?/gm)].filter(([, , type]) => !models.has(type)).map(([, name]) => name);

test('every column of the tables is either taken or named as left out', () => {
  assert.deepEqual(Object.keys(LEFT_OUT), Object.keys(TAKEN));
  for (const table of Object.keys(TAKEN)) assert.deepEqual([...TAKEN[table], ...Object.keys(LEFT_OUT[table])].sort(), columns(table).sort(), table);
});

test('no bytes, key, ticket code, address of a person or words are taken', () => {
  for (const column of ['QrCode.code', 'QrCode.assignedContact', 'ClaimPass.email', 'ClaimPass.tokenHash', 'ClaimPass.replyKeyHash', 'EventDepositAttempt.unsignedXdr', 'EventDepositAttempt.keyHash', 'Outbox.txXdr', 'EventThankYou.text', 'Notification.message']) {
    const [table, name] = column.split('.');
    assert.ok(!TAKEN[table].includes(name) && LEFT_OUT[table][name], column);
  }
  for (const secret of ['S' + 'A'.repeat(55), 'A'.repeat(90), 'somebody@example.test', 'http://127.0.0.1/claim'])
    assert.throws(() => withoutSecrets(JSON.stringify({ secret })), /something private/);
  assert.equal(withoutSecrets('"' + 'ab'.repeat(32) + '"'), '"' + 'ab'.repeat(32) + '"');
});

test('the ledger is taken as its file has it, oldest first, without bytes and signatures', () => {
  const tx = (ledger) => ({ hash: 'h' + ledger, ledger, createdAt: '2026-12-24T17:00:00Z', successful: true, envelopeXdr: 'AAAA', resultXdr: 'BBBB', signatures: ['CCCC'], feeCharged: '100', operations: [{ type: 'payment', amount: '3.0000000' }] });
  const state = { transactions: { h9: tx(9), h4: tx(4) }, submissions: { h9: 2 }, usdc: { issuer: 'GI' }, accounts: { GA: { balance: '1000000001', sequence: '7', trustlines: { 'USDC:GI': { balance: '5' } } }, GB: { balance: '0', sequence: '1' } } };
  const { envelopeXdr: _e, resultXdr: _r, signatures: _s, createdAt, ...rest } = tx(4);
  assert.deepEqual(transactionsIn(state), [{ closedAt: createdAt, ...rest, submitted: 0 }, { closedAt: createdAt, ...rest, hash: 'h9', ledger: 9, submitted: 2 }]);
  assert.deepEqual(accountsIn(state), { GA: { xlm: '100.0000001', usdc: '0.0000005', sequence: '7' }, GB: { xlm: '0.0000000', usdc: null, sequence: '1' } });
});
