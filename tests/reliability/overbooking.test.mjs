// Gap row 1, overbooking, against the real rig processes and PostgreSQL.
// RIG_PORT_OFFSET=4000 node --test --test-concurrency=1 tests/reliability/overbooking.test.mjs
// Each round makes its own funded event (2 spots x 3 XLM, 3 printed tickets),
// leaves one 3 XLM payout pending, then starts two guests at the same instant
// for the last 3 XLM. Exactly one may win; the worker must pay exactly the
// winners, once each, and funded = paid + reserved + available + excess + refunded.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { API, HORIZON, addr, newHost, makeEvent as createEvent, claim, saveSpot, race, call, simFault, simFaults, sleep, payoutsOf, waitForPayouts, fundingOf as readFunding, identityHolds, balance, db, closeDb, startApi, freePort } from './lib.mjs';

const ROUNDS = Math.max(20, Number(process.env.RELIABILITY_ROUNDS ?? 20));
const XLM3 = 30_000_000n;
const LOSING = new Set(['pool_exhausted', 'budget_exhausted']);
let host, api2;

// One organizer creates and audits 80 events in this file. Its authenticated
// read limit spans all fixture IPs. Pace only the host's sequential setup and
// audits. Leave room for the immediate post-race funding check. No guest
// operation, concurrent request pair, HTTP failure or payment is retried.
const hostReads = [];
async function withReadBudget(read, slots) {
  for (;;) {
    const now = Date.now();
    while (hostReads.length && hostReads[0] <= now - 60_000) hostReads.shift();
    if (hostReads.length + slots <= 95) break;
    const delay = hostReads[0] + 60_050 - now;
    console.log('Pacing the next organizer fixture read for ' + delay + ' ms');
    await sleep(delay);
  }
  try {
    return await read();
  } finally {
    hostReads.push(Date.now());
  }
}

// makeEvent itself performs one funding GET. Reserve space for the next GET
// before starting a race, even when funding is audited immediately afterwards.
const makeEvent = (...args) => withReadBudget(() => createEvent(...args), 2);
const fundingOf = (...args) => withReadBudget(() => readFunding(...args), 1);

before(async () => {
  host = await newHost({ from: addr(10, 0) });
  api2 = await startApi(await freePort(28100));
});
after(async () => {
  await api2?.stop();
  await closeDb();
});

/** Waits until the held payout submission has been taken by the worker, so the next deposit is not the one held. */
async function holdConsumed() {
  for (let i = 0; i < 600; i++) {
    if ((await simFaults()).faults.hold === 0) return;
    await sleep(100);
  }
  throw new Error('the worker never submitted the pending payout');
}

test('two guests racing for the last 3 XLM while one payout is pending: exactly one wins, ' + ROUNDS + ' rounds', async () => {
  const rounds = [];
  for (let r = 1; r <= ROUNDS; r++) {
    const h = { ...host, from: addr(10, r) };
    const ev = await makeEvent(h, { pool: 2, tickets: 3 });
    const [a, b, c] = [Keypair.random(), Keypair.random(), Keypair.random()].map((k) => k.publicKey());
    await simFault('hold', 1); // A's payout will be submitted and held: pending, outcome unknown
    const first = await claim(ev.codes[0], a, { from: addr(20, r, 1) });
    first.fire();
    assert.equal((await first.done).status, 200, 'round ' + r + ': guest A claims the first spot');
    const pendingAtRace = (await payoutsOf(ev.projectId)).every((j) => !j.confirmedAt);
    // Odd rounds race on one API process, even rounds across both.
    const cApi = r % 2 ? API : api2.url;
    const [rb, rc] = await race([claim(ev.codes[1], b, { from: addr(20, r, 2) }), claim(ev.codes[2], c, { api: cApi, from: addr(20, r, 3) })]);
    // Let the held payout settle before the next round's deposit, which would otherwise be the one held.
    await holdConsumed();
    await waitForPayouts([ev.projectId]);
    rounds.push({ r, ev, a, b, c, rb, rc, pendingAtRace, split: !(r % 2) });
  }
  const winners = rounds.map(({ rb, rc }) => [rb, rc].filter((x) => x.status === 200).length);
  const reasons = {};
  for (const { rb, rc } of rounds) for (const x of [rb, rc]) if (x.status !== 200) reasons[x.status + ' ' + x.body.error] = (reasons[x.status + ' ' + x.body.error] ?? 0) + 1;
  const jobs = await waitForPayouts(rounds.map((x) => x.ev.projectId));
  let identity = 0;
  let balancesOk = 0;
  for (const { r, ev, a, b, c, rb, rc } of rounds) {
    const winner = rb.status === 200 ? b : c;
    const loser = rb.status === 200 ? c : b;
    const lost = rb.status === 200 ? rc : rb;
    // Either check may refuse the loser first: the slot counter (pool_exhausted) or the funded budget (budget_exhausted);
    // both happen on correct code, depending on timing. So this round does not prove the spend gate by itself: the
    // ASSIGNED test at the end of this file does, where the budget is the only cap and the refusal must be 400 budget_exhausted.
    assert.ok(lost.status === 400 && LOSING.has(lost.body.error), 'round ' + r + ': the loser is refused with one of the two no-gift-left codes, got ' + lost.status + ' ' + lost.body.error);
    const mine = jobs.filter((j) => j.payload.projectId === ev.projectId);
    assert.deepEqual(mine.map((j) => j.payload.recipient).sort(), [a, winner].sort(), 'round ' + r + ': payouts go to A and the winner only');
    assert.ok(mine.every((j) => j.payload.amountAtomic === String(XLM3) && j.confirmedAt && j.txHash), 'round ' + r + ': each payout is 3 XLM, confirmed, with a hash');
    const f = await fundingOf({ ...host, from: addr(10, r) }, ev.projectId);
    assert.deepEqual([f.fundedAtomic, f.paidAtomic, f.reservedAtomic, f.availableAtomic, f.excessAtomic, f.refundedAtomic], ['60000000', '60000000', '0', '0', '0', '0'], 'round ' + r + ' funding');
    if (identityHolds(f)) identity++;
    const [ba, bw, bl] = await Promise.all([balance(a), balance(winner), balance(loser)]);
    assert.deepEqual([ba, bw, bl], [XLM3, XLM3, null], 'round ' + r + ': A and the winner hold exactly 3 XLM; the loser has no account');
    balancesOk++;
    const event = await db().qrEvent.findUniqueOrThrow({ where: { id: ev.eventId } });
    assert.equal(event.redeemed, 2, 'round ' + r + ' redeemed');
  }
  console.log('SUMMARY row1 claim-vs-claim rounds=' + ROUNDS + ' splitAcrossApis=' + rounds.filter((x) => x.split).length +
    ' pendingAtRace=' + rounds.filter((x) => x.pendingAtRace).length + ' exactlyOneWinner=' + winners.filter((w) => w === 1).length +
    ' losers=' + JSON.stringify(reasons) + ' payouts=' + jobs.length + ' confirmed=' + jobs.filter((j) => j.confirmedAt).length +
    ' identity=' + identity + '/' + ROUNDS + ' balancesExact=' + balancesOk + '/' + ROUNDS);
  assert.equal(rounds.filter((x) => x.pendingAtRace).length, ROUNDS, "A's payout was pending at every race");
  assert.deepEqual(winners, Array(ROUNDS).fill(1), 'exactly one winner in every round');
  assert.equal(jobs.length, 2 * ROUNDS);
});

test('Save My Spot racing a direct claim for the last 3 XLM: exactly one wins, ' + ROUNDS + ' rounds', async () => {
  const rounds = [];
  for (let r = 1; r <= ROUNDS; r++) {
    const h = { ...host, from: addr(11, r) };
    const ev = await makeEvent(h, { pool: 2, tickets: 3 });
    const [a, c] = [Keypair.random(), Keypair.random()].map((k) => k.publicKey());
    const first = await claim(ev.codes[0], a, { from: addr(21, r, 1) });
    first.fire();
    assert.equal((await first.done).status, 200, 'round ' + r + ': guest A claims the first spot');
    const pendingAtRace = (await payoutsOf(ev.projectId)).every((j) => !j.confirmedAt);
    const email = 'saver-' + r + '-' + Date.now().toString(36) + '@reliability.test';
    // Alternate which API process each side reaches.
    const [saveApi, claimApi] = r % 2 ? [API, api2.url] : [api2.url, API];
    const [rs, rc] = await race([saveSpot(ev.projectId, email, ev.codes[1], { api: saveApi, from: addr(21, r, 2) }), claim(ev.codes[2], c, { api: claimApi, from: addr(21, r, 3) })]);
    rounds.push({ r, ev, a, c, rs, rc, pendingAtRace, h });
  }
  const winners = rounds.map(({ rs, rc }) => [rs, rc].filter((x) => x.status === 200).length);
  const reasons = {};
  for (const { rs, rc } of rounds) for (const x of [rs, rc]) if (x.status !== 200) reasons[x.status + ' ' + x.body.error] = (reasons[x.status + ' ' + x.body.error] ?? 0) + 1;
  const jobs = await waitForPayouts(rounds.map((x) => x.ev.projectId));
  let identity = 0;
  let saveWins = 0;
  for (const { r, ev, a, c, rs, rc, h } of rounds) {
    for (const x of [rs, rc]) if (x.status !== 200) assert.ok(x.status === 400 && LOSING.has(x.body.error), 'round ' + r + ': the loser is refused with HTTP 400 and one of the two no-gift-left codes, got ' + x.status + ' ' + x.body.error);
    const passes = await db().claimPass.count({ where: { projectId: ev.projectId, status: 'ISSUED' } });
    const mine = jobs.filter((j) => j.payload.projectId === ev.projectId);
    const f = await fundingOf(h, ev.projectId);
    if (rs.status === 200) {
      saveWins++;
      assert.equal(passes, 1);
      assert.deepEqual(mine.map((j) => j.payload.recipient), [a]);
      assert.deepEqual([f.paidAtomic, f.reservedAtomic, f.availableAtomic], ['30000000', '30000000', '0'], 'round ' + r);
      assert.equal(await balance(c), null);
    } else {
      assert.equal(passes, 0);
      assert.deepEqual(mine.map((j) => j.payload.recipient).sort(), [a, c].sort());
      assert.deepEqual([f.paidAtomic, f.reservedAtomic, f.availableAtomic], ['60000000', '0', '0'], 'round ' + r);
      assert.equal(await balance(c), XLM3);
    }
    assert.equal(await balance(a), XLM3);
    assert.equal(f.fundedAtomic, '60000000');
    if (identityHolds(f)) identity++;
  }
  console.log('SUMMARY row1 save-vs-claim rounds=' + ROUNDS + ' pendingAtRace=' + rounds.filter((x) => x.pendingAtRace).length +
    ' exactlyOneWinner=' + winners.filter((w) => w === 1).length + ' saveWon=' + saveWins + ' claimWon=' + (ROUNDS - saveWins) +
    ' losers=' + JSON.stringify(reasons) + ' payouts=' + jobs.length + ' confirmed=' + jobs.filter((j) => j.confirmedAt).length + ' identity=' + identity + '/' + ROUNDS);
  assert.deepEqual(winners, Array(ROUNDS).fill(1), 'exactly one winner in every round');
  assert.equal(identity, ROUNDS);
});

test('two Save My Spot requests for the last 3 XLM on different tickets: exactly one pass, ' + ROUNDS + ' rounds', async () => {
  let one = 0;
  const reasons = {};
  const projects = [];
  for (let r = 1; r <= ROUNDS; r++) {
    const h = { ...host, from: addr(12, r) };
    const ev = await makeEvent(h, { pool: 2, tickets: 3 });
    projects.push(ev.projectId);
    const first = await claim(ev.codes[0], Keypair.random().publicKey(), { from: addr(22, r, 1) });
    first.fire();
    assert.equal((await first.done).status, 200);
    const tag = r + '-' + Date.now().toString(36);
    const res = await race([
      saveSpot(ev.projectId, 'left-' + tag + '@reliability.test', ev.codes[1], { from: addr(22, r, 2) }),
      saveSpot(ev.projectId, 'right-' + tag + '@reliability.test', ev.codes[2], { api: api2.url, from: addr(22, r, 3) }),
    ]);
    for (const x of res) if (x.status !== 200) reasons[x.status + ' ' + x.body.error] = (reasons[x.status + ' ' + x.body.error] ?? 0) + 1;
    const passes = await db().claimPass.count({ where: { projectId: ev.projectId, status: 'ISSUED' } });
    const f = await fundingOf(h, ev.projectId);
    assert.equal(res.filter((x) => x.status === 200).length, 1, 'round ' + r + ' winners');
    for (const x of res) if (x.status !== 200) assert.ok(x.status === 400 && LOSING.has(x.body.error), 'round ' + r + ': the losing saved spot is refused with HTTP 400 and one of the two no-gift-left codes, got ' + x.status + ' ' + x.body.error);
    assert.equal(passes, 1, 'round ' + r + ' passes');
    assert.ok(identityHolds(f) && f.availableAtomic === '0' && f.reservedAtomic === '60000000', 'round ' + r + ' funding');
    one++;
  }
  const firstClaims = await waitForPayouts(projects);
  console.log('SUMMARY row1 save-vs-save rounds=' + ROUNDS + ' exactlyOnePass=' + one + ' losers=' + JSON.stringify(reasons) + ' firstClaimPayouts=' + firstClaims.length + ' confirmed=' + firstClaims.filter((j) => j.confirmedAt).length);
  assert.equal(firstClaims.length, ROUNDS);
});

// An ASSIGNED event has no pool-size check in the claim path, so the funded
// budget (the spend gate: lockEventForSpend + holdCapacity) is the ONLY cap.
// One funded spot of 3 XLM, three printed tickets, three guests at once.
test('ASSIGNED event, where the spend gate is the only cap: three synchronized claims on one funded 3 XLM spot pay once, ' + ROUNDS + ' rounds', async () => {
  const tally = {};
  let exact = 0;
  // The distribution balance is compared per round, so no other payout may be in flight.
  for (let i = 0; (await db().outbox.count({ where: { type: 'QR_PAYOUT', confirmedAt: null, failedAt: null } })) > 0; i++) {
    if (i > 240) throw new Error('payouts from earlier tests are still in flight');
    await sleep(500);
  }
  for (let r = 1; r <= ROUNDS; r++) {
    const h = { ...host, from: addr(19, r) };
    const ev = await makeEvent(h, { pool: 1, tickets: 3, eventType: 'ASSIGNED' });
    const wallets = [Keypair.random(), Keypair.random(), Keypair.random()].map((k) => k.publicKey());
    const distBefore = await balance(ev.destination);
    // Even rounds send the middle guest through the second API process.
    const res = await race(wallets.map((w, i) => claim(ev.codes[i], w, { api: i === 1 && r % 2 === 0 ? api2.url : API, from: addr(29, r, i + 1) })));
    for (const x of res) tally[x.status + (x.body.error ? ' ' + x.body.error : '')] = (tally[x.status + (x.body.error ? ' ' + x.body.error : '')] ?? 0) + 1;
    const won = res.flatMap((x, i) => (x.status === 200 ? [i] : []));
    assert.equal(won.length, 1, 'round ' + r + ': exactly one claim succeeds');
    for (const x of res) if (x.status !== 200) assert.deepEqual([x.status, x.body.error], [400, 'budget_exhausted'], 'round ' + r + ' refusal');
    await waitForPayouts([ev.projectId], { timeoutMs: 60_000 });
    const jobs = await payoutsOf(ev.projectId);
    assert.equal(jobs.length, 1, 'round ' + r + ': exactly one payout row');
    assert.deepEqual([jobs[0].payload.recipient, jobs[0].payload.amountAtomic], [wallets[won[0]], String(XLM3)]);
    const fee = BigInt((await (await fetch(HORIZON + '/transactions/' + jobs[0].txHash)).json()).fee_charged);
    const balances = await Promise.all(wallets.map(balance));
    assert.deepEqual(balances, wallets.map((_, i) => (i === won[0] ? XLM3 : null)), 'round ' + r + ': only the winner holds 3 XLM');
    assert.equal(distBefore - (await balance(ev.destination)), XLM3 + fee, 'round ' + r + ': the distribution account paid 3 XLM and one fee');
    const f = await fundingOf(h, ev.projectId);
    assert.deepEqual([f.fundedAtomic, f.paidAtomic, f.reservedAtomic, f.availableAtomic, f.excessAtomic, f.refundedAtomic], ['30000000', '30000000', '0', '0', '0', '0'], 'round ' + r + ' funding');
    assert.ok(identityHolds(f));
    const event = await db().qrEvent.findUniqueOrThrow({ where: { id: ev.eventId } });
    assert.deepEqual([event.eventType, event.redeemed, String(event.spentAtomic)], ['ASSIGNED', 1, String(XLM3)]);
    exact++;
  }
  console.log('SUMMARY row1 assigned-gate-only rounds=' + ROUNDS + ' outcomes=' + JSON.stringify(tally) + ' exactRounds=' + exact + '/' + ROUNDS);
  assert.deepEqual(tally, { 200: ROUNDS, ['400 budget_exhausted']: 2 * ROUNDS });
});
