import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../rig/lib/config.mjs';
import { adaptJourneyEvidence, amountTextToStroops, isJourneyEvidence } from './journey-evidence.mjs';

// The archived records of 24 December 2026: a later live run replaces the files in docs/evidence, but never these.
const committed = (name) => JSON.parse(readFileSync(join(ROOT, 'docs', 'evidence', 'archive', '2026-12-24', 'runs', name), 'utf8'));

test('reads amounts as the journeys print them', () => {
  assert.equal(amountTextToStroops('3 XLM'), 30_000_000n);
  assert.equal(amountTextToStroops('6.6422951 USDC'), 66_422_951n);
  assert.equal(amountTextToStroops('1e-7 XLM'), 1n);
  assert.throws(() => amountTextToStroops('3'), /not an amount/);
});

test('Volunteer Night: three deposits (partial, other event, wallet), two payouts, the USDC payout; three gifts', () => {
  const record = committed('rig-testnet.json');
  assert.ok(isJourneyEvidence(record));
  const run = adaptJourneyEvidence(record, 'rig-testnet.json');
  assert.deepEqual(run.transactions.map((t) => `${t.kind}:${t.operation}:${t.amountStroops}`), [
    'gift-funding:payment:20000000', 'gift-funding:payment:40000000', 'gift-funding:payment:40000000',
    'gift-payout:payment:30000000', 'gift-payout:create_account:30000000', 'gift-payout:path_payment_strict_send:30000000',
  ]);
  const usdc = run.transactions.at(-1);
  assert.equal(usdc.asset, 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
  // As the public ledger has them: destination_min 5.6842373 and amount 5.7416539 of that payment.
  assert.equal(usdc.destMinStroops, '56842373');
  assert.equal(usdc.deliveredStroops, '57416539');
  assert.equal(run.transactions[2].memo, 'NG-THH37GJ6YT', 'the deposit made for the other event keeps its own memo');
  assert.equal(run.gifts.length, 3);
  assert.equal(run.accounts.usdcGuest, usdc.destination);
  assert.deepEqual(run.usdcAssets, [usdc.asset]);
});

test('Standard gifts: deposit, two payouts (one creates the account), the refund to the host', () => {
  const run = adaptJourneyEvidence(committed('rig-testnet-standard.json'), 'rig-testnet-standard.json');
  assert.deepEqual(run.transactions.map((t) => t.kind), ['gift-funding', 'gift-payout', 'gift-payout', 'refund']);
  assert.equal(run.transactions[3].destination, run.accounts.host);
  assert.equal(run.gifts.length, 2);
});

test('front door: two gifts funded, one claimed by creating the account; the unclaimed one is not a payout', () => {
  const run = adaptJourneyEvidence(committed('rig-testnet-front-door.json'), 'rig-testnet-front-door.json');
  assert.deepEqual(run.transactions.map((t) => `${t.kind}:${t.amountStroops}`), ['gift-funding:50000000', 'gift-funding:30000000', 'gift-payout:50000000']);
  assert.equal(run.gifts.length, 1);
  assert.match(run.notRun, /expiry/);
});

test('refuses a file that is not journey evidence', () => {
  assert.throws(() => adaptJourneyEvidence({ kind: 'novagift-rehearsal-run', transactions: [] }), /not a judged-journey/);
});
