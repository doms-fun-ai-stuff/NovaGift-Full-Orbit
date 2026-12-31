import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EMPTY_SNAPSHOT, describe, finished, milestones, signInWatcher } from './copilot.mjs';

const HASH = 'a'.repeat(64);
const event = { id: 'e1', endAt: '2026-12-19T19:00:00.000Z', poolSize: 2, amountAtomic: '30000000', memo: 'NG-ABCDEFGHIJ', fundedAtomic: '0' };
const base = {
  project: { id: 'p1', name: 'Volunteer Night', owner: 'GHOST', status: 'DRAFT', budget: '6' },
  event,
  deposits: [],
  tickets: [{ code: 'AAA', status: 'ACTIVE' }, { code: 'BBB', status: 'ACTIVE' }],
  passes: [],
  payouts: [],
};
const step = (snapshot, change) => ({ ...snapshot, ...change });
const kinds = (prev, next) => milestones(prev, next).map((m) => m.kind);

test('each real step is reported once, in order', () => {
  const funded = step(base, { event: { ...event, fundedAtomic: '60000000' }, deposits: [{ txHash: HASH, amountAtomic: '60000000', ledger: 7, source: 'GHOST' }] });
  const active = step(funded, { project: { ...base.project, status: 'ACTIVE' } });
  const claimed = step(active, { payouts: [{ id: 'j1', kind: 'ticket', destination: 'GA', amountAtomic: '30000000', status: 'queued', txHash: null }] });
  const paid = step(claimed, { payouts: [{ ...claimed.payouts[0], status: 'confirmed', txHash: HASH }] });
  const saved = step(paid, { passes: [{ id: 'c1', status: 'ISSUED', ticket: 'BBB', reminders: 0, wallet: null }] });
  const reminded = step(saved, { passes: [{ ...saved.passes[0], reminders: 1 }] });
  const redeemed = step(reminded, {
    passes: [{ ...saved.passes[0], reminders: 1, status: 'REDEEMED', wallet: 'GB' }],
    payouts: [...paid.payouts, { id: 'j2', kind: 'pass', destination: 'GB', amountAtomic: '30000000', status: 'confirmed', txHash: HASH }],
  });

  assert.deepEqual(kinds(EMPTY_SNAPSHOT, base), ['event-created']);
  assert.deepEqual(kinds(base, funded), ['deposit']);
  assert.deepEqual(kinds(funded, active), ['activated']);
  assert.deepEqual(kinds(active, claimed), ['claimed']);
  assert.deepEqual(kinds(claimed, paid), ['paid']);
  assert.deepEqual(kinds(paid, saved), ['spot-saved']);
  assert.deepEqual(kinds(saved, reminded), ['reminder']);
  assert.deepEqual(kinds(reminded, redeemed), ['claimed', 'paid', 'redeemed']);
  assert.deepEqual(kinds(redeemed, redeemed), []);
  assert.equal(finished(paid), false);
  assert.equal(finished(redeemed), true);
});

test('a newer event starts the story again', () => {
  const other = step(base, { project: { ...base.project, id: 'p2' } });
  assert.deepEqual(kinds(base, other), ['event-created']);
});

test('lines carry the evidence: amount, memo, hash and explorer link', () => {
  const funded = step(base, { event: { ...event, fundedAtomic: '60000000' }, deposits: [{ txHash: HASH, amountAtomic: '60000000', ledger: 7, source: 'GHOST' }] });
  const [deposit] = milestones(base, funded);
  const line = describe(deposit, { origin: 'http://127.0.0.1:25173' });
  for (const part of ['6 XLM', 'NG-ABCDEFGHIJ', HASH, `https://stellar.expert/explorer/testnet/tx/${HASH}`, 'Activate event']) assert.ok(line.includes(part), part);
  const [activated] = milestones(funded, step(funded, { project: { ...base.project, status: 'ACTIVE' } }));
  assert.match(describe(activated, { origin: 'http://127.0.0.1:25173' }), /Ticket 2: http:\/\/127\.0\.0\.1:25173\/qr-claim\?code=BBB/);
});

test('sign-ins are read from the web log as they are appended', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-copilot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, 'web.log');
  writeFileSync(log, '[rig] signed in GOLD' + 'A'.repeat(52) + '\n');
  const read = signInWatcher(log);
  assert.deepEqual(read(), []);
  const account = 'G' + 'B'.repeat(55);
  appendFileSync(log, `vite noise\n[rig] signed in ${account}\n`);
  assert.deepEqual(read(), [account]);
  assert.deepEqual(read(), []);
});
