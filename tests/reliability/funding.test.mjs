// Gap row 2, funding, against the real rig processes and PostgreSQL.
// RIG_PORT_OFFSET=4000 node --test --test-concurrency=1 tests/reliability/funding.test.mjs
// The rig's distribution account holds thousands of simulated XLM (Friendbot,
// plus every other event's deposits), so a balance check alone would "verify"
// anything. Draft, zero, partial, reused, wrong-event, stranger and memo-less
// funding must create no obligation: no activation, no claim, no saved spot,
// no payout row, nothing reserved.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { API, addr, newHost, makeEvent, call, pay, postDeposit, fundingOf, identityHolds, balance, db, closeDb, friendbot } from './lib.mjs';

after(closeDb);

test('draft, zero, partial, reused, wrong-event, stranger and memo-less funding create no obligations', async () => {
  const host = await newHost({ from: addr(14, 1) });
  const o = { token: host.token, from: host.from };
  const x = await makeEvent(host, { pool: 2, fundXlm: 0, activate: false, name: 'Funding X' });
  const y = await makeEvent({ ...host, from: addr(14, 2) }, { pool: 2, fundXlm: 0, activate: false, name: 'Funding Y' });
  const guest = Keypair.random().publicKey();
  const seen = {};
  const note = (what, res) => (seen[what] = res.status + (res.body.error ? ' ' + res.body.error : ''));

  const distribution = await balance(x.destination);
  assert.ok(distribution > 1000n * 10_000_000n, 'the distribution account holds far more than the event needs');

  // Draft and zero funding.
  note('draft claim', await call('POST', API + '/api/qr/claim', { body: { code: x.codes[0], wallet: guest }, from: addr(24, 1, 1) }));
  note('draft save', await call('POST', API + '/api/qr/passes/issue', { body: { projectId: x.projectId, email: 'draft@reliability.test', code: x.codes[0] }, from: addr(24, 1, 2) }));
  note('zero activate', await call('POST', API + '/api/qr/projects/' + x.projectId + '/activate', o));

  // Partial: 3 of 6 XLM with the right memo from the owner.
  const partial = await pay(host.keypair, x.destination, 3, x.memo);
  note('partial deposit', await postDeposit(host, x.projectId, partial, null));
  note('partial activate', await call('POST', API + '/api/qr/projects/' + x.projectId + '/activate', o));
  note('partial claim', await call('POST', API + '/api/qr/claim', { body: { code: x.codes[0], wallet: guest }, from: addr(24, 1, 3) }));

  // Reused: the same hash again on X changes nothing; on Y it is refused.
  note('reused same event', await postDeposit(host, x.projectId, partial, null));
  note('reused other event', await postDeposit({ ...host, from: addr(14, 2) }, y.projectId, partial, null));

  // Wrong event: 6 XLM carrying Y's memo, posted to X.
  const forY = await pay(host.keypair, y.destination, 6, y.memo);
  note('wrong-event deposit', await postDeposit(host, x.projectId, forY, null));

  // A stranger pays X's memo; the owner pays with no memo.
  const stranger = Keypair.random();
  await friendbot(stranger.publicKey());
  note('stranger deposit', await postDeposit(host, x.projectId, await pay(stranger, x.destination, 6, x.memo), null));
  note('memo-less deposit', await postDeposit(host, x.projectId, await pay(host.keypair, x.destination, 6), null));

  // The ledger scan finds the same: only the 3 XLM deposit belongs to X.
  note('scan', await call('POST', API + '/api/qr/projects/' + x.projectId + '/deposits/scan', o));
  note('activate after all', await call('POST', API + '/api/qr/projects/' + x.projectId + '/activate', o));

  const fx = await fundingOf(host, x.projectId);
  const outbox = await db().outbox.count({ where: { OR: [x, y].map((e) => ({ payload: { path: ['projectId'], equals: e.projectId } })) } });
  const passes = await db().claimPass.count({ where: { projectId: { in: [x.projectId, y.projectId] } } });
  const xDeposits = await db().eventDeposit.count({ where: { eventId: x.eventId } });
  const status = (await db().project.findUniqueOrThrow({ where: { id: x.projectId } })).status;
  console.log('SUMMARY row2 ' + JSON.stringify(seen) + ' X=' + JSON.stringify({ funded: fx.fundedAtomic, reserved: fx.reservedAtomic, available: fx.availableAtomic, shortfall: fx.shortfallAtomic, status, deposits: xDeposits }) + ' outboxRows=' + outbox + ' passes=' + passes + ' identity=' + identityHolds(fx));

  assert.equal(seen['draft claim'], '400 project_inactive');
  assert.equal(seen['draft save'], '400 project_inactive');
  assert.equal(seen['zero activate'], '409 funding_required');
  assert.equal(seen['partial deposit'], '200');
  assert.equal(seen['partial activate'], '409 funding_required');
  assert.equal(seen['partial claim'], '400 project_inactive');
  assert.equal(seen['reused same event'], '200');
  assert.equal(seen['reused other event'], '409 deposit_already_used');
  assert.equal(seen['wrong-event deposit'], '422 deposit_memo_mismatch');
  assert.equal(seen['stranger deposit'], '422 deposit_wrong_source');
  assert.equal(seen['memo-less deposit'], '422 deposit_memo_mismatch');
  assert.equal(seen['scan'], '200');
  assert.equal(seen['activate after all'], '409 funding_required');
  assert.deepEqual([fx.fundedAtomic, fx.paidAtomic, fx.reservedAtomic, fx.shortfallAtomic, status, xDeposits], ['30000000', '0', '0', '30000000', 'DRAFT', 1]);
  assert.equal(outbox, 0, 'no payout or email row for either event');
  assert.equal(passes, 0, 'no saved spot for either event');
  assert.ok(identityHolds(fx));
});
