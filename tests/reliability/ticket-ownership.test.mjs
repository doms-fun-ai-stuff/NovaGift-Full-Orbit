// Gap row 3, ticket ownership, against the real rig processes and PostgreSQL.
// RIG_PORT_OFFSET=4000 node --test --test-concurrency=1 tests/reliability/ticket-ownership.test.mjs
// The pool is NOT full (3 spots, 3 XLM each, fully funded), so a capacity
// refusal cannot hide an ownership defect. B saves ticket 2 first. Then C
// (on B's ticket) and A (on ticket 1) start at the same instant: C must be
// refused because the ticket is B's, A must be paid. B later redeems from the
// emailed link and is paid once; nobody else can use B's link afterwards.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { API, addr, newHost, makeEvent, claim, saveSpot, race, call, waitForPayouts, fundingOf, identityHolds, balance, db, closeDb, startApi, freePort, waitForMessages, passTokenOf } from './lib.mjs';

const ROUNDS = Math.max(20, Number(process.env.RELIABILITY_ROUNDS ?? 20));
const XLM3 = 30_000_000n;
let host, api2;

before(async () => {
  host = await newHost({ from: addr(13, 0) });
  api2 = await startApi(await freePort(28100));
});
after(async () => {
  await api2?.stop();
  await closeDb();
});

test("C is refused on B's saved ticket while A is paid, with spots still free, " + ROUNDS + ' rounds', async () => {
  const rounds = [];
  const tally = { cOnBsTicket: {}, cSaveOnBsTicket: {}, aClaim: {}, cOwnTicket: {}, bRedeem: {}, cOnBsLink: {} };
  const count = (bucket, res) => {
    const k = res.status + (res.body.error ? ' ' + res.body.error : '');
    tally[bucket][k] = (tally[bucket][k] ?? 0) + 1;
  };
  for (let r = 1; r <= ROUNDS; r++) {
    const h = { ...host, from: addr(13, r) };
    const ev = await makeEvent(h, { pool: 3, tickets: 3, redemptionMode: 'DURING_EVENT_AND_AFTER' });
    const [a, b, c] = [Keypair.random(), Keypair.random(), Keypair.random()].map((k) => k.publicKey());
    const bEmail = 'owner-b-' + r + '-' + Date.now().toString(36) + '@reliability.test';
    const save = saveSpot(ev.projectId, bEmail, ev.codes[1], { from: addr(23, r, 2) });
    await save.ready;
    save.fire();
    assert.equal((await save.done).status, 200, 'round ' + r + ': B saves ticket 2');
    // C on B's ticket (second API process on even rounds) races A on ticket 1.
    const [rc, ra] = await race([claim(ev.codes[1], c, { api: r % 2 ? API : api2.url, from: addr(23, r, 3) }), claim(ev.codes[0], a, { from: addr(23, r, 1) })]);
    count('cOnBsTicket', rc);
    count('aClaim', ra);
    const cSave = await call('POST', API + '/api/qr/passes/issue', { body: { projectId: ev.projectId, email: 'thief-' + r + '@reliability.test', code: ev.codes[1] }, from: addr(23, r, 3) });
    count('cSaveOnBsTicket', cSave);
    const cOwn = await call('POST', API + '/api/qr/claim', { body: { code: ev.codes[2], wallet: c }, from: addr(23, r, 4) });
    count('cOwnTicket', cOwn);
    const [mail] = await waitForMessages(bEmail, 1);
    const token = passTokenOf(mail);
    const bRedeem = await call('POST', API + '/api/qr/passes/' + token + '/redeem', { body: { wallet: b }, from: addr(23, r, 2) });
    count('bRedeem', bRedeem);
    const cOnLink = await call('POST', api2.url + '/api/qr/passes/' + token + '/redeem', { body: { wallet: c }, from: addr(23, r, 5) });
    count('cOnBsLink', cOnLink);
    rounds.push({ r, ev, a, b, c, h });
  }
  const jobs = await waitForPayouts(rounds.map((x) => x.ev.projectId));
  let identity = 0;
  for (const { r, ev, a, b, c, h } of rounds) {
    const mine = jobs.filter((j) => j.payload.projectId === ev.projectId);
    assert.deepEqual(mine.map((j) => j.payload.recipient).sort(), [a, b, c].sort(), 'round ' + r + ': one payout each to A, B and C');
    assert.ok(mine.every((j) => j.payload.amountAtomic === String(XLM3) && j.confirmedAt));
    assert.deepEqual(await Promise.all([balance(a), balance(b), balance(c)]), [XLM3, XLM3, XLM3], 'round ' + r + ' balances');
    const f = await fundingOf(h, ev.projectId);
    assert.deepEqual([f.fundedAtomic, f.paidAtomic, f.reservedAtomic, f.availableAtomic], ['90000000', '90000000', '0', '0']);
    if (identityHolds(f)) identity++;
  }
  console.log('SUMMARY row3 rounds=' + ROUNDS + ' ' + JSON.stringify(tally) + ' payouts=' + jobs.length + ' confirmed=' + jobs.filter((j) => j.confirmedAt).length + ' identity=' + identity + '/' + ROUNDS);
  assert.deepEqual(tally.cOnBsTicket, { ['409 code_reserved']: ROUNDS });
  assert.deepEqual(tally.cSaveOnBsTicket, { ['409 code_reserved']: ROUNDS });
  assert.deepEqual(tally.aClaim, { 200: ROUNDS });
  assert.deepEqual(tally.cOwnTicket, { 200: ROUNDS });
  assert.deepEqual(tally.bRedeem, { 200: ROUNDS });
  assert.equal(Object.keys(tally.cOnBsLink).every((k) => /^400 (already_redeemed|token_used)$/.test(k)), true, JSON.stringify(tally.cOnBsLink));
  assert.equal(jobs.length, 3 * ROUNDS);
  assert.equal(identity, ROUNDS);
});
