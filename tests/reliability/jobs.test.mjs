// Gap row 5, mail and jobs, against the real rig processes (payout worker,
// reminder scheduler, mail inbox) and PostgreSQL. The test never calls a job
// function: it only uses HTTP, reads the database, moves the copy's business
// clock (npm run rig:clock) and waits for the running processes to act.
// RIG_PORT_OFFSET=4000 node --test --test-concurrency=1 tests/reliability/jobs.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { Keypair } from '@stellar/stellar-sdk';
import { API, ports, settings, addr, newHost, makeEvent, call, waitForPayouts, payoutsOf, fundingOf, identityHolds, balance, friendbot, db, closeDb, messagesTo, waitForMessages, passTokenOf, moveClock, sleep } from './lib.mjs';

const XLM3 = 30_000_000n;
const INTERVAL = Number(settings.REMINDER_INTERVAL_MS);
let host;
const tag = Date.now().toString(36);
const mail = (who) => who + '-' + tag + '@reliability.test';

before(async () => {
  await moveClock('reset');
  host = await newHost({ from: addr(16, 0) });
});
after(async () => {
  await moveClock('reset');
  await closeDb();
});

test('the payout worker and reminder scheduler report ready on this Linux machine and keep ticking', async () => {
  const worker = await (await fetch('http://127.0.0.1:' + ports.worker + '/health')).json();
  const sched = await fetch('http://127.0.0.1:' + ports.scheduler + '/health');
  const schedBody = await sched.json();
  const tickAge = Date.now() - Date.parse(worker.lastTickAt);
  console.log('SUMMARY row5 readiness platform=' + os.platform() + ' ' + os.release() + ' worker=' + JSON.stringify({ ok: worker.ok, role: worker.role, tickAgeMs: tickAge }) + ' scheduler=' + sched.status + ' ok=' + schedBody.ok + ' intervalMs=' + INTERVAL);
  assert.equal(os.platform(), 'linux');
  assert.deepEqual([worker.ok, worker.role], [true, 'outbox-worker']);
  assert.ok(tickAge < 10_000, 'the worker ticked within the last 10 s');
  assert.deepEqual([sched.status, schedBody.ok], [200, true]);
});

test('a claim is paid by the running worker by itself, once', async () => {
  const ev = await makeEvent({ ...host, from: addr(16, 1) }, { pool: 1 });
  const guest = Keypair.random().publicKey();
  const started = Date.now();
  const res = await call('POST', API + '/api/qr/claim', { body: { code: ev.codes[0], wallet: guest }, from: addr(26, 1, 1) });
  assert.equal(res.status, 200);
  const jobs = await waitForPayouts([ev.projectId], { timeoutMs: 30_000 });
  console.log('SUMMARY row5 auto-pickup payouts=' + jobs.length + ' confirmed=' + jobs.filter((j) => j.confirmedAt).length + ' seconds=' + ((Date.now() - started) / 1000).toFixed(1));
  assert.equal(jobs.length, 1);
  assert.equal(await balance(guest), XLM3);
});

test('reminders, early and expired claims, time zone and released holds, all by the running scheduler and worker', async () => {
  const h = (n) => ({ ...host, from: addr(16, 10 + n) });
  // E1: a 5-day redemption window in New York time. E2: reminders switched off.
  // E3: a 1-day window (only a last-day email is due). E4: a 1-day window left to expire.
  const e1 = await makeEvent(h(1), { pool: 2, endsInMs: 30 * 60_000, timeZone: 'America/New_York' });
  const e2 = await makeEvent(h(2), { pool: 2, endsInMs: 30 * 60_000 });
  const e3 = await makeEvent(h(3), { pool: 2, endsInMs: 30 * 60_000, redemptionDays: 1 });
  const e4 = await makeEvent(h(4), { pool: 2, endsInMs: 30 * 60_000, redemptionDays: 1 });
  const off = await call('PATCH', API + '/api/qr/events/' + e2.eventId, { token: host.token, from: addr(16, 12), body: { remindersEnabled: false } });
  assert.equal(off.status, 200, 'reminders switched off for E2');
  const who = { b: mail('b'), d: mail('d'), f: mail('f'), g: mail('g') };
  const save = (ev, email, n) => call('POST', API + '/api/qr/passes/issue', { body: { projectId: ev.projectId, email, code: ev.codes[0] }, from: addr(26, 2, n) });
  for (const [ev, email, n] of [[e1, who.b, 1], [e2, who.d, 2], [e3, who.f, 3], [e4, who.g, 4]]) assert.equal((await save(ev, email, n)).status, 200);

  // The saved-spot email states its times in the event's own zone.
  const [saved] = await waitForMessages(who.b, 1);
  const full = await (await fetch('http://127.0.0.1:' + ports.mail + '/api/messages/' + saved.id)).json();
  const zoneShown = full.text.includes('America/New York') && /\bEST\b/.test(full.text);
  const early = await call('POST', API + '/api/qr/passes/' + passTokenOf(saved) + '/redeem', { body: { wallet: Keypair.random().publicKey() }, from: addr(26, 3, 1) });

  // The events end; the scheduler is due within one interval.
  await moveClock('+2h');
  await waitForMessages(who.b, 2, { timeoutMs: 6 * INTERVAL });
  await waitForMessages(who.f, 2, { timeoutMs: 6 * INTERVAL });
  await sleep(4 * INTERVAL); // four more runs: nothing may be sent twice
  const counts = async (email) => {
    const all = await messagesTo(email);
    return { total: all.length, open: all.filter((m) => m.subject.startsWith('Redemption Now Open')).length, lastDay: all.filter((m) => m.subject.startsWith('Last Day to Redeem')).length };
  };
  const seen = { b: await counts(who.b), d: await counts(who.d), f: await counts(who.f), g: await counts(who.g) };

  // B collects through the reminder; the original link is then spent too.
  const reminder = (await messagesTo(who.b, 'Redemption Now Open'))[0];
  const bWallet = Keypair.random().publicKey();
  const redeemed = await call('POST', API + '/api/qr/passes/' + passTokenOf(reminder) + '/redeem', { body: { wallet: bWallet }, from: addr(26, 3, 2) });
  const again = await call('POST', API + '/api/qr/passes/' + passTokenOf(saved) + '/redeem', { body: { wallet: bWallet }, from: addr(26, 3, 3) });
  const paid = await waitForPayouts([e1.projectId], { timeoutMs: 30_000 });

  // Past E4's one-day window: G's pass has expired; its hold goes back to the event.
  await moveClock('+2d');
  const gMail = (await messagesTo(who.g))[0];
  const expired = await call('POST', API + '/api/qr/passes/' + passTokenOf(gMail) + '/redeem', { body: { wallet: Keypair.random().publicKey() }, from: addr(26, 3, 4) });
  const f4 = await fundingOf(h(4), e4.projectId);
  const g4 = await db().claimPass.findFirstOrThrow({ where: { projectId: e4.projectId } });
  const e4Payouts = (await payoutsOf(e4.projectId)).length;

  console.log('SUMMARY row5 reminders intervalMs=' + INTERVAL + ' mails=' + JSON.stringify(seen) + ' zoneShown=' + zoneShown + ' earlyRedeem=' + early.status + ' ' + early.body.error +
    ' reminderRedeem=' + redeemed.status + ' originalLinkAfter=' + again.status + ' ' + again.body.error + ' e1Payouts=' + paid.length + ' confirmed=' + paid.filter((j) => j.confirmedAt).length + ' bBalance=' + (await balance(bWallet)) +
    ' expiredRedeem=' + expired.status + ' ' + expired.body.error + ' e4=' + JSON.stringify({ reserved: f4.reservedAtomic, available: f4.availableAtomic, passStatus: g4.status, payouts: e4Payouts, identity: identityHolds(f4) }));

  assert.equal(zoneShown, true, 'the saved-spot email shows New York time');
  assert.deepEqual([early.status, early.body.error], [400, 'window_closed']);
  assert.deepEqual(seen.b, { total: 2, open: 1, lastDay: 0 }, 'B: the saved-spot email and one open reminder');
  assert.deepEqual(seen.d, { total: 1, open: 0, lastDay: 0 }, 'D: reminders off, only the saved-spot email');
  assert.deepEqual(seen.f, { total: 2, open: 0, lastDay: 1 }, 'F: a one-day window gets one last-day email, never an open one');
  assert.deepEqual(seen.g, { total: 2, open: 0, lastDay: 1 });
  assert.equal(redeemed.status, 200);
  assert.deepEqual([again.status, again.body.error], [400, 'already_redeemed']);
  assert.equal(paid.length, 1);
  assert.equal(await balance(bWallet), XLM3);
  assert.deepEqual([expired.status, expired.body.error], [400, 'pass_expired']);
  assert.deepEqual([f4.reservedAtomic, f4.availableAtomic], ['0', '60000000'], 'the expired hold is available again');
  assert.equal(e4Payouts, 0);
  assert.ok(identityHolds(f4));
});

// Save My Spot when the provider refuses the email (round 4, C1; this replaces the old R5-1 pin). The guest is
// told the spot was not saved, and nothing stays held: the pass is gone, the ticket is ACTIVE, nothing is
// reserved and the funding identity holds. The same address can try again, and a good address then saves
// the spot, collects it and is paid once by the running worker.
test('a refused saved-spot email answers 502 email_not_sent and holds nothing; the same address can retry; a good address then saves, redeems and is paid once', async () => {
  await moveClock('reset'); // the reminder test above moved business time days ahead
  const owner = { ...host, from: addr(16, 30) };
  const ev = await makeEvent(owner, { pool: 2, redemptionMode: 'DURING_EVENT_AND_AFTER' });
  const issue = (email, n) => call('POST', API + '/api/qr/passes/issue', { body: { projectId: ev.projectId, email, code: ev.codes[0] }, from: addr(26, 4, n) });
  const holding = async () => {
    const ticket = await db().qrCode.findUniqueOrThrow({ where: { code: ev.codes[0] } });
    const passes = await db().claimPass.count({ where: { projectId: ev.projectId } });
    return { ticket: ticket.status, passes, funding: await fundingOf(owner, ev.projectId) };
  };

  const refused = await issue('reject@reliability.test', 1);
  const after = await holding();
  console.log('SUMMARY row5 C1 refused status=' + refused.status + ' ' + (refused.body.error ?? '') + ' ticket=' + after.ticket + ' passes=' + after.passes + ' reserved=' + after.funding.reservedAtomic);
  assert.deepEqual([refused.status, refused.body.error], [502, 'email_not_sent'], 'a refused email is answered as not sent');
  assert.match(refused.body.message, /not saved/);
  assert.deepEqual([after.ticket, after.passes, after.funding.reservedAtomic, after.funding.availableAtomic], ['ACTIVE', 0, '0', '60000000']);
  assert.ok(identityHolds(after.funding));

  const again = await issue('reject@reliability.test', 2);
  assert.deepEqual([again.status, again.body.error], [502, 'email_not_sent'], 'the same address can try again (not "already sent")');

  const good = mail('spot-retry');
  const saved = await issue(good, 3);
  assert.equal(saved.status, 200, 'a good address saves the spot: ' + (saved.body.error ?? ''));
  const [message] = await waitForMessages(good, 1);
  const guest = Keypair.random();
  await friendbot(guest.publicKey());
  const redeemed = await call('POST', API + '/api/qr/passes/' + passTokenOf(message) + '/redeem', { body: { wallet: guest.publicKey() }, from: addr(26, 4, 4) });
  assert.equal(redeemed.status, 200, 'redeem: ' + (redeemed.body.error ?? ''));
  const jobs = await waitForPayouts([ev.projectId]);
  assert.equal(jobs.length, 1, 'paid once');
  const end = await holding();
  assert.deepEqual([end.ticket, end.funding.paidAtomic, end.funding.reservedAtomic], ['USED', String(XLM3), '0']);
  assert.ok(identityHolds(end.funding));
});
