// node --import tsx --test tests/rig/usdc/support/seen.test.mjs
// What the recorder of the wire keeps of a request, and what of it goes into the evidence.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { test } from 'node:test';

process.env.USDC_EVIDENCE ??= tmpdir();
const { evidenceOf, Seen } = await import('./seen.ts');
const { watchWire } = await import('./watch.ts');

test("a request about another project is no request of this case, and no id reaches the evidence", async () => {
  const page = Object.assign(new EventEmitter(), { exposeFunction: async () => {}, addInitScript: async () => {} });
  const wire = await watchWire(page, { horizon: 'http://127.0.0.1:9' });
  for (const path of ['/api/qr/projects/ours', '/api/qr/projects/theirs/funding', '/api/me'])
    page.emit('request', { method: () => 'GET', url: () => `http://127.0.0.1:8${path}` });
  const written = wire.requests.map((request) => evidenceOf({ ...request, status: 403, error: 'forbidden' }, 'ours'));
  assert.deepEqual(written, [
    { method: 'GET', path: '/api/qr/projects/<id>', status: 403, error: 'forbidden' },
    { method: 'GET', path: '/api/qr/projects/<other>/funding', status: 403, error: 'forbidden' },
    { method: 'GET', path: '/api/me', status: 403, error: 'forbidden' },
  ]);
});

test("a deposit and a refund are held to this copy's ledger, and its name goes into no field of the evidence", async () => {
  const hash = 'ab'.repeat(32);
  const shows = (text) => ({ getByTestId: () => ({ waitFor: async () => {}, innerText: async () => text, getAttribute: async () => 'confirmed' }) });
  const deposit = (named) => shows(`Deposit of 6 XLM verified on ${named}. Transaction ${hash}`);
  const refund = (named) => shows(`Refund of 3 XLM: confirmed on ${named}. Transaction ${hash}`).getByTestId();
  for (const [mode, own, other] of [['sim', 'the local simulation', 'Stellar'], ['testnet', 'Stellar', 'the local simulation']]) {
    const seen = new Seen({ windows: [], record: {}, rig: { mode } });
    await assert.rejects(seen.deposit(deposit(other)), /the verified deposit is said to be on/, mode);
    assert.equal(await seen.deposit(deposit(own)), true);
    // The exporter takes a receipt with exactly these fields (scripts/optc/browser.mjs).
    assert.deepEqual(seen.receipts, [{ page: 'host', of: 'deposit', tx: hash, amountXlm: '6', spentUsdc: null, feeXlm: null, to: null }]);
    await assert.rejects(seen.readRefund(refund(other)), /the refund is said to be on/, mode);
    assert.deepEqual(await seen.readRefund(refund(own)), { status: 'confirmed', amountXlm: '3' });
  }
});
