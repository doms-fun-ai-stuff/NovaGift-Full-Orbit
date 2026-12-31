import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { assertPublishable, committedStroops, createRunEvidence, lockRun, updateRunEvidence } from './run-evidence.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ng-evidence-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

test('refuses to write a value that looks like a secret key, or a secret-named field', () => {
  assert.throws(() => assertPublishable({ note: Keypair.random().secret() }), /secret key/);
  assert.throws(() => assertPublishable({ signedXdr: 'AAAA' }), /must not be published/);
  assert.throws(() => assertPublishable({ link: 'http://127.0.0.1:1/claim/abc' }), /must not be published/);
  assert.doesNotThrow(() => assertPublishable({ hash: 'a'.repeat(64), source: Keypair.random().publicKey() }));
});

test('an update that would add a secret is refused and leaves the file as it was', () => {
  const path = join(dir, 'run.json');
  createRunEvidence(path, { runId: 'x' });
  assert.throws(() => updateRunEvidence(path, (r) => { r.oops = Keypair.random().secret(); }), /secret key/);
  assert.equal(updateRunEvidence(path, (r) => r.oops), undefined);
  assert.throws(() => createRunEvidence(path, {}), /already exists/);
});

test('committed stroops count everything not proven unspent, and only the runner\'s own entries', () => {
  const t = (status, amount, extra = {}) => ({ kind: 'transfer', signedByRunner: true, status, amountStroops: String(amount), ...extra });
  const record = { transactions: [t('confirmed', 10), t('signed', 20), t('unknown', 40), t('conflict', 80), t('not-applied', 1000), t('rejected', 2000), t('failed', 4000), t('confirmed', 8000, { kind: 'gift-payout', signedByRunner: false })] };
  assert.equal(committedStroops(record), 150n);
});

test('one lock per run', () => {
  const path = join(dir, 'locked.json');
  const lock = lockRun(path);
  assert.throws(() => lockRun(path), /another runner/);
  lock.release();
  lockRun(path).release();
});
