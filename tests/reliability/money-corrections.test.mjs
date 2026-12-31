// Server-side corrections from the outside review, against the real rig processes
// on a shifted copy (API, payout worker, simulated Horizon, mail inbox, PostgreSQL):
//   claim 1   the distribution address is refused as a gift destination
//   claim 2   one ticket is emailed to one address
//   claim 3   a stale resend never brings a revoked or redeemed pass back
//   claim 4   Save My Spot refuses a ticket bound to a contact
//   claim 10  sign-in refuses the server's own account
//   claim 9b  Horizon unreachable right after a claim: the payout waits and pays once by itself
// Second review round:
//   item 2    an Assigned event's tickets are not emailed; a ticket bound to a missing or walletless contact fails closed
//   item 3    a ticket used between the invite's read and its write is not emailed
//   item 4    a link replaced by a resend while its redemption waits is refused
// RIG_PORT_OFFSET=4000 node --test --test-concurrency=1 tests/reliability/money-corrections.test.mjs
// Nothing secret is printed: ticket codes, pass tokens and settings stay in memory.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  API,
  HORIZON,
  PASSPHRASE,
  settings,
  addr,
  newHost,
  makeEvent,
  call,
  race,
  prepare,
  expectStatus,
  balance,
  friendbot,
  db,
  closeDb,
  payoutsOf,
  waitForPayouts,
  waitForMessages,
  messagesTo,
  passTokenOf,
  simFault,
  sleep,
} from './lib.mjs';

const XLM3 = 30_000_000n;
// Each test signs in its own host from its own address: event creation allows 10 a minute per address.
const hostFor = (n) => newHost({ from: addr(61, n) });

after(async () => {
  await simFault('clear').catch(() => {});
  await closeDb();
});

const hostCall = (host, method, path, body) => call(method, API + path, { token: host.token, from: host.from, ...(body ? { body } : {}) });
const ticketStatus = async (code) => expectStatus(await call('GET', API + '/api/qr/' + code, { from: addr(61, 1) }), 200, 'ticket view').status;

/** Saves a spot and returns the pass id and its link token (kept in memory only). */
async function saveSpot(ev, code, email, from) {
  expectStatus(await call('POST', API + '/api/qr/passes/issue', { body: { projectId: ev.projectId, email, code }, from }), 200, 'save my spot');
  const [mail] = await waitForMessages(email, 1);
  const pass = await db().claimPass.findFirst({ where: { projectId: ev.projectId, email } });
  return { passId: pass.id, token: passTokenOf(mail) };
}

/** Holds a row lock taken by `lock(tx)` for ms, the way a slow concurrent request would. */
function holdRow(lock, ms) {
  return db().$transaction(
    async (tx) => {
      await lock(tx);
      await sleep(ms);
    },
    { timeout: ms + 15_000, maxWait: 10_000 },
  );
}

/** Holds the pass row the way a slow concurrent request would, so the next two requests interleave behind it. */
function holdPassRow(passId, ms) {
  return db().$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ClaimPass" WHERE id = ${passId} FOR UPDATE`;
      await sleep(ms);
    },
    { timeout: ms + 15_000, maxWait: 10_000 },
  );
}

test('claim 1: the distribution address is refused as a destination, and the ticket and the pass stay usable', async () => {
  const host = await hostFor(1);
  const ev = await makeEvent(host, { pool: 2, redemptionMode: 'DURING_EVENT_AND_AFTER' });
  const distribution = ev.destination;

  const claimed = await call('POST', API + '/api/qr/claim', { body: { code: ev.codes[0], wallet: distribution }, from: addr(62, 0, 1) });
  assert.equal(claimed.status, 400);
  assert.equal(claimed.body.error, 'destination_is_distribution');
  assert.equal(await ticketStatus(ev.codes[0]), 'ACTIVE');

  const email = 'dist-' + Date.now().toString(36) + '@example.com';
  const { passId, token } = await saveSpot(ev, ev.codes[1], email, addr(62, 0, 2));
  const redeemed = await call('POST', API + '/api/qr/passes/' + token + '/redeem', { body: { wallet: distribution }, from: addr(62, 0, 3) });
  assert.equal(redeemed.status, 400);
  assert.equal(redeemed.body.error, 'destination_is_distribution');
  assert.equal((await db().claimPass.findUnique({ where: { id: passId } })).status, 'ISSUED');
  assert.equal(await ticketStatus(ev.codes[1]), 'RESERVED');
  assert.equal((await payoutsOf(ev.projectId)).length, 0, 'nothing was queued for payment');

  // The same ticket still pays a real guest.
  const guest = Keypair.random().publicKey();
  await friendbot(guest);
  expectStatus(await call('POST', API + '/api/qr/claim', { body: { code: ev.codes[0], wallet: guest }, from: addr(62, 0, 4) }), 200, 'claim with a guest wallet');
  const [job] = await waitForPayouts([ev.projectId]);
  assert.equal(job.payload.recipient, guest);
});

test('claim 2: a ticket emailed to one address is refused for a second one (409), and the same address again still works', async () => {
  const host = await hostFor(2);
  const ev = await makeEvent(host, { pool: 1 });
  const { id: codeId } = await db().qrCode.findFirst({ where: { eventId: ev.eventId }, select: { id: true } });
  const stamp = Date.now().toString(36);
  const a = 'invite-a-' + stamp + '@example.com';
  const b = 'invite-b-' + stamp + '@example.com';
  const invites = '/api/qr/events/' + ev.eventId + '/invites';

  expectStatus(await hostCall(host, 'POST', invites, { email: a, codeId }), 200, 'invite A');
  const second = await hostCall(host, 'POST', invites, { email: b, codeId });
  assert.equal(second.status, 409);
  assert.equal(second.body.error, 'ticket_already_invited');
  expectStatus(await hostCall(host, 'POST', invites, { email: a, codeId }), 200, 'invite A again');

  await waitForMessages(a, 1);
  await sleep(4000); // time for the worker to send anything else that was queued
  assert.equal((await messagesTo(a)).length, 1, 'one email to A, however often the host clicks send');
  assert.equal((await messagesTo(b)).length, 0, 'nothing to B');
  assert.equal((await db().qrCode.findUnique({ where: { id: codeId } })).assignedContact, a);
});

test('claim 2: two invites of one ticket to different addresses at the same instant: exactly one is sent, 3 rounds', async () => {
  const host = await hostFor(3);
  for (let round = 0; round < 3; round++) {
    const ev = await makeEvent(host, { pool: 1 });
    const { id: codeId } = await db().qrCode.findFirst({ where: { eventId: ev.eventId }, select: { id: true } });
    const stamp = Date.now().toString(36) + round;
    const emails = ['race-a-' + stamp + '@example.com', 'race-b-' + stamp + '@example.com'];
    const answers = await race(
      emails.map((email) => prepare('POST', API + '/api/qr/events/' + ev.eventId + '/invites', { token: host.token, from: host.from, body: { email, codeId } })),
    );
    assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409], 'round ' + round + ': ' + answers.map((r) => r.status + ' ' + (r.body.error ?? '')).join(', '));
    const winner = emails[answers.findIndex((r) => r.status === 200)];
    const loser = emails.find((e) => e !== winner);
    await waitForMessages(winner, 1);
    await sleep(2000);
    assert.equal((await messagesTo(loser)).length, 0, 'round ' + round + ': the refused address got nothing');
  }
});

test('claim 3: a stale resend racing a host revoke is refused, and the pass stays ended', async () => {
  const host = await hostFor(4);
  const ev = await makeEvent(host, { pool: 2, redemptionMode: 'DURING_EVENT_AND_AFTER' });
  const email = 'revoke-race-' + Date.now().toString(36) + '@example.com';
  const { passId } = await saveSpot(ev, ev.codes[0], email, addr(63, 0, 1));

  const lock = holdPassRow(passId, 3000);
  await sleep(600);
  const revoke = hostCall(host, 'POST', '/api/qr/projects/' + ev.projectId + '/claim-passes/' + passId + '/revoke');
  await sleep(500);
  const resend = hostCall(host, 'POST', '/api/qr/projects/' + ev.projectId + '/claim-passes/' + passId + '/resend');
  const [revoked, resent] = await Promise.all([revoke, resend]);
  await lock;

  assert.equal(revoked.status, 200, 'revoke');
  assert.equal(resent.status, 400, 'stale resend: ' + resent.status + ' ' + (resent.body.error ?? ''));
  assert.equal(resent.body.error, 'pass_expired');
  assert.equal((await db().claimPass.findUnique({ where: { id: passId } })).status, 'EXPIRED');
  assert.equal(await ticketStatus(ev.codes[0]), 'ACTIVE', 'the ticket was handed back');
  await sleep(3000);
  assert.equal((await messagesTo(email)).length, 1, 'no new link was emailed');
});

test('claim 3: a stale resend racing a redemption is refused, and the pass stays redeemed and paid once', async () => {
  const host = await hostFor(5);
  const ev = await makeEvent(host, { pool: 2, redemptionMode: 'DURING_EVENT_AND_AFTER' });
  const email = 'redeem-race-' + Date.now().toString(36) + '@example.com';
  const { passId, token } = await saveSpot(ev, ev.codes[0], email, addr(63, 1, 1));
  const guest = Keypair.random().publicKey();
  await friendbot(guest);

  const lock = holdPassRow(passId, 3000);
  await sleep(600);
  const redeem = call('POST', API + '/api/qr/passes/' + token + '/redeem', { body: { wallet: guest }, from: addr(63, 1, 2) });
  await sleep(800);
  const resend = hostCall(host, 'POST', '/api/qr/projects/' + ev.projectId + '/claim-passes/' + passId + '/resend');
  const [redeemed, resent] = await Promise.all([redeem, resend]);
  await lock;

  assert.equal(redeemed.status, 200, 'redeem');
  assert.equal(resent.status, 400, 'stale resend: ' + resent.status + ' ' + (resent.body.error ?? ''));
  assert.equal(resent.body.error, 'pass_redeemed');
  assert.equal((await db().claimPass.findUnique({ where: { id: passId } })).status, 'REDEEMED');
  const jobs = await waitForPayouts([ev.projectId]);
  assert.equal(jobs.length, 1, 'one payout');
  assert.equal((await messagesTo(email)).length, 1, 'no new link was emailed');
});

test('claim 4: Save My Spot refuses a ticket bound to a contact (409) and holds nothing; an unbound ticket of the same event still saves', async () => {
  const host = await hostFor(6);
  const intended = Keypair.random().publicKey();
  const contact = expectStatus(
    await hostCall(host, 'POST', '/api/contacts', { displayName: 'Intended guest', email: 'intended-' + Date.now().toString(36) + '@example.com', wallet: intended }),
    201,
    'create contact',
  );
  const ev = await makeEvent(host, { pool: 2, tickets: 1, eventType: 'ASSIGNED', redemptionMode: 'DURING_EVENT_AND_AFTER' });
  expectStatus(await hostCall(host, 'POST', '/api/qr/events/' + ev.eventId + '/codes', { assignedContactIds: [contact.id] }), 200, 'bound ticket');
  const bound = await db().qrCode.findFirst({ where: { eventId: ev.eventId, assignedContact: contact.id } });
  assert.ok(bound, 'the ticket is bound to the contact');

  const stranger = 'stranger-' + Date.now().toString(36) + '@example.com';
  const refused = await call('POST', API + '/api/qr/passes/issue', { body: { projectId: ev.projectId, email: stranger, code: bound.code }, from: addr(64, 0, 1) });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'code_bound_to_contact');
  assert.equal(await ticketStatus(bound.code), 'ACTIVE');
  assert.equal(await db().claimPass.count({ where: { projectId: ev.projectId } }), 0, 'no pass was created');

  // A count-only ticket of the same ASSIGNED event is bound to no one and still saves.
  const unbound = ev.codes[0];
  await saveSpot(ev, unbound, 'unbound-' + Date.now().toString(36) + '@example.com', addr(64, 0, 2));
  assert.equal(await ticketStatus(unbound), 'RESERVED');
});

test("claim 10: sign-in refuses the server's own account, at the challenge and at the verification", async () => {
  const probe = expectStatus(
    await call('POST', API + '/auth/sep10/challenge', { body: { account: Keypair.random().publicKey() }, from: addr(65, 0, 1) }),
    200,
    'challenge',
  );
  const server = probe.serverAccountId;
  const challenge = await call('POST', API + '/auth/sep10/challenge', { body: { account: server }, from: addr(65, 0, 2) });
  assert.equal(challenge.status, 400);
  assert.equal(challenge.body.error, 'server_account');

  // A challenge naming the server account, signed by the server alone (what the issue route used to hand out).
  const serverKey = Keypair.fromSecret(settings.WEB_AUTH_SERVER_SECRET);
  assert.equal(serverKey.publicKey(), server);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const forged = new TransactionBuilder(new Account(server, '0'), {
    fee: '100',
    networkPassphrase: PASSPHRASE,
    timebounds: { minTime: nowSeconds, maxTime: nowSeconds + 300 },
  })
    .addOperation(Operation.manageData({ name: settings.WEB_AUTH_HOME_DOMAIN + ' auth', value: 'reliability-nonce', source: server }))
    .build();
  forged.sign(serverKey);
  const verified = await call('POST', API + '/auth/sep10/verify', { body: { signedXDR: forged.toXDR() }, from: addr(65, 0, 3) });
  assert.equal(verified.status, 400);
  assert.equal(verified.body.error, 'server_account');
  assert.equal(verified.body.token, undefined, 'no session');
});

test("round 2, item 2a: an Assigned event's tickets are not emailed (409), so a count-only ticket cannot reach two addresses", async () => {
  const host = await hostFor(8);
  const ev = await makeEvent(host, { pool: 1, eventType: 'ASSIGNED' });
  const { id: codeId } = await db().qrCode.findFirst({ where: { eventId: ev.eventId }, select: { id: true } });
  const stamp = Date.now().toString(36);
  const invites = '/api/qr/events/' + ev.eventId + '/invites';
  for (const email of ['assigned-a-' + stamp + '@example.com', 'assigned-b-' + stamp + '@example.com']) {
    const res = await hostCall(host, 'POST', invites, { email, codeId });
    assert.equal(res.status, 409, email + ': ' + res.status + ' ' + (res.body.error ?? ''));
    assert.equal(res.body.error, 'assigned_event_no_invites');
  }
  await sleep(3000); // time for the worker to send anything that was queued
  assert.equal((await messagesTo('assigned-a-' + stamp + '@example.com')).length, 0);
  assert.equal((await messagesTo('assigned-b-' + stamp + '@example.com')).length, 0);
  assert.equal(await db().outbox.count({ where: { type: 'EMAIL_SEND', dedupeKey: { startsWith: 'qr_invite:' + codeId + ':' } } }), 0);
});

test('round 2, item 2b: a ticket bound to a contact that is missing or has no wallet refuses every claim (fails closed)', async () => {
  const host = await hostFor(9);
  const noWallet = expectStatus(
    await hostCall(host, 'POST', '/api/contacts', { displayName: 'No wallet yet', email: 'no-wallet-' + Date.now().toString(36) + '@example.com' }),
    201,
    'create contact without a wallet',
  );
  // The host deletes this one after the tickets were made: only a contact of the host's own list can be given a ticket.
  const { id: missing } = expectStatus(await hostCall(host, 'POST', '/api/contacts', { displayName: 'Deleted later', email: 'deleted-' + Date.now().toString(36) + '@example.com' }), 201, 'create a contact to delete');
  const ev = await makeEvent(host, { pool: 3, tickets: 1, eventType: 'ASSIGNED' });
  expectStatus(await hostCall(host, 'POST', '/api/qr/events/' + ev.eventId + '/codes', { assignedContactIds: [noWallet.id, missing] }), 200, 'bound tickets');
  await db().contact.delete({ where: { id: missing } });
  for (const [what, contactId] of [['a contact without a wallet', noWallet.id], ['a missing contact', missing]]) {
    const ticket = await db().qrCode.findFirst({ where: { eventId: ev.eventId, assignedContact: contactId } });
    assert.ok(ticket, 'a ticket is bound to ' + what);
    const stranger = Keypair.random().publicKey();
    await friendbot(stranger);
    const res = await call('POST', API + '/api/qr/claim', { body: { code: ticket.code, wallet: stranger }, from: addr(68, contactId === missing ? 1 : 0, 1) });
    assert.equal(res.status, 403, what + ': ' + res.status + ' ' + (res.body.error ?? ''));
    assert.equal(res.body.error, 'contact_wallet_missing');
    assert.equal(await ticketStatus(ticket.code), 'ACTIVE', what + ': the ticket was not used');
  }
  assert.equal((await payoutsOf(ev.projectId)).length, 0, 'nothing was queued for payment');
});

test("round 2, item 3: a ticket claimed between the invite's read and its write is not emailed (409 code_used)", async () => {
  const host = await hostFor(10);
  const ev = await makeEvent(host, { pool: 1 });
  const ticket = await db().qrCode.findFirst({ where: { eventId: ev.eventId } });
  const guest = Keypair.random().publicKey();
  await friendbot(guest);
  const email = 'invite-race-' + Date.now().toString(36) + '@example.com';

  // The claim's write waits on the held ticket row; the invite then reads the ticket as ACTIVE and queues behind it.
  const lock = holdRow((tx) => tx.$queryRaw`SELECT id FROM "QrCode" WHERE id = ${ticket.id} FOR UPDATE`, 3000);
  await sleep(600);
  const claim = call('POST', API + '/api/qr/claim', { body: { code: ticket.code, wallet: guest }, from: addr(69, 0, 1) });
  await sleep(1200);
  const invite = hostCall(host, 'POST', '/api/qr/events/' + ev.eventId + '/invites', { email, codeId: ticket.id });
  const [claimed, invited] = await Promise.all([claim, invite]);
  await lock;

  assert.equal(claimed.status, 200, 'claim: ' + claimed.status + ' ' + (claimed.body.error ?? ''));
  assert.equal(invited.status, 409, 'invite: ' + invited.status + ' ' + (invited.body.error ?? ''));
  assert.equal(invited.body.error, 'code_used');
  await sleep(3000);
  assert.equal((await messagesTo(email)).length, 0, 'no email for a used ticket');
  assert.equal(await ticketStatus(ticket.code), 'USED');
  await waitForPayouts([ev.projectId]);
});

test('round 2, item 4: a link replaced by a resend while its redemption waits is refused (404); the new link redeems once', async () => {
  const host = await hostFor(11);
  const ev = await makeEvent(host, { pool: 1, redemptionMode: 'DURING_EVENT_AND_AFTER' });
  const email = 'resend-race-' + Date.now().toString(36) + '@example.com';
  const { passId, token: oldToken } = await saveSpot(ev, ev.codes[0], email, addr(70, 0, 1));
  const guest = Keypair.random().publicKey();
  await friendbot(guest);

  // The redemption checks the old link, then waits at the event's spend gate; the resend commits meanwhile.
  const lock = holdRow((tx) => tx.$queryRaw`SELECT id FROM "QrEvent" WHERE id = ${ev.eventId} FOR UPDATE`, 3000);
  await sleep(600);
  const redeem = call('POST', API + '/api/qr/passes/' + oldToken + '/redeem', { body: { wallet: guest }, from: addr(70, 0, 2) });
  await sleep(1200);
  expectStatus(await hostCall(host, 'POST', '/api/qr/projects/' + ev.projectId + '/claim-passes/' + passId + '/resend'), 200, 'resend');
  const redeemed = await redeem;
  await lock;

  assert.equal(redeemed.status, 404, 'old link: ' + redeemed.status + ' ' + (redeemed.body.error ?? ''));
  assert.equal(redeemed.body.error, 'pass_not_found');
  assert.equal((await db().claimPass.findUnique({ where: { id: passId } })).status, 'ISSUED');
  assert.equal((await payoutsOf(ev.projectId)).length, 0, 'the old link queued nothing');

  const mails = await waitForMessages(email, 2);
  const newToken = mails.map(passTokenOf).find((t) => t !== oldToken);
  assert.ok(newToken, 'the resend emailed a new link');
  expectStatus(await call('POST', API + '/api/qr/passes/' + newToken + '/redeem', { body: { wallet: guest }, from: addr(70, 0, 4) }), 200, 'new link');
  const jobs = await waitForPayouts([ev.projectId]);
  assert.equal(jobs.length, 1, 'paid once');
});

test('claim 9b: Horizon unreachable for 60 s right after a claim: the payout waits without using attempts, then confirms by itself and pays once', async () => {
  const OUTAGE_MS = 60_000;
  const host = await hostFor(7);
  for (let round = 0; round < 3; round++) {
    const ev = await makeEvent(host, { pool: 1 });
    const guest = Keypair.random().publicKey();
    await friendbot(guest);
    const before = await balance(guest);
    const claimed = await call('POST', API + '/api/qr/claim', { body: { code: ev.codes[0], wallet: guest }, from: addr(66, round, 1) });
    await simFault('offline');
    const offlineAt = Date.now();
    let waited = false;
    let signedFirst = false;
    try {
      expectStatus(claimed, 200, 'claim');
      while (Date.now() - offlineAt < OUTAGE_MS) {
        const [job] = await payoutsOf(ev.projectId);
        if (job) {
          assert.equal(job.failedAt, null, 'the payout failed during the outage: ' + job.lastError);
          assert.equal(job.attempts, 0, 'an attempt was used during the outage: ' + job.lastError);
          if (job.txXdr) {
            signedFirst = true; // the worker signed before Horizon went away: not this scenario
            break;
          }
          if (job.lastError === 'horizon_unavailable') waited = true;
        }
        await sleep(1000);
      }
    } finally {
      await simFault('clear');
    }
    const [done] = await waitForPayouts([ev.projectId], { timeoutMs: 90_000 });
    if (signedFirst) continue;
    assert.ok(waited, 'the payout was seen waiting for Horizon');
    assert.equal(done.attempts, 0, 'no attempt was used');
    assert.ok(done.confirmedAt && done.txHash, 'confirmed with a hash');
    assert.equal((await balance(guest)) - before, XLM3, 'the guest received exactly 3 XLM');
    const listing = await (await fetch(HORIZON + '/accounts/' + guest + '/transactions?order=desc&limit=200&include_failed=true')).json();
    const fromDistribution = (listing._embedded?.records ?? []).filter((r) => r.source_account === ev.destination);
    assert.equal(fromDistribution.length, 1, 'exactly one ledger transaction from the distribution account');
    assert.equal(fromDistribution[0].hash, done.txHash);
    return;
  }
  assert.fail('in every round the worker signed before Horizon went offline, so the scenario never ran');
});
