import './setup';
import { createHash, randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { PrismaClient } from '@prisma/client';
import { Keypair } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { shortCode } from '../lib/ids.js';
import { mintSession } from '../lib/jwt.js';
import { readPresentation } from '../shared/presentation.js';
import { raceBehindLock } from './helpers/db-race.js';

// Only on the throwaway, migrated database from scripts/rehearsal/db-suites.mjs. The tickets here are collected
// through the real routes and paid by the worker's own booking (confirmPayout); only Horizon and the mail are stood in for.
const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('../config/env.js', () => ({ env: { QR_BASE_URL: 'http://localhost', APP_BASE_URL: 'http://localhost' } }));
vi.mock('../lib/email.js', () => ({ sendEmail }));
vi.mock('../lib/funding.js', async (load) => ({
  ...await load<typeof import('../lib/funding.js')>(),
  horizonGet: async () => ({}), distributionAddress: () => null, networkPassphrase: () => 'local simulation',
}));

/** Makes the server's own work on a reply key throw, and nothing else that signs. */
const { keys } = vi.hoisted(() => ({ keys: { broken: false } }));
vi.mock('node:crypto', async (load) => {
  const real = await load<typeof import('node:crypto')>();
  const createHmac = (...args: Parameters<typeof real.createHmac>) => {
    const hmac = real.createHmac(...args);
    const update = hmac.update.bind(hmac) as (data: string) => typeof hmac;
    hmac.update = ((data: string) => {
      if (keys.broken && String(data).startsWith('novagift/event-reply/')) throw new Error('no key today');
      return update(data);
    }) as typeof hmac.update;
    return hmac;
  };
  return { ...real, createHmac, default: { ...real, createHmac } };
});

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
const HOUR = 3_600_000;
const amountAtomic = 30_000_000n;
const LONE_SURROGATE = String.fromCharCode(0xd800);
const hex = () => randomBytes(32).toString('hex');
const wallet = () => Keypair.random().publicKey();
const session = (address: string) => ({ Authorization: 'Bearer ' + mintSession(address) });
const KEY = /^[\w-]+\.[a-f0-9]{64}$/;
let prisma: PrismaClient;
let app: express.Express;

async function liveEvent(name = 'Volunteer Night', ownerWallet = wallet()) {
  const at = Date.now();
  const { id: projectId } = await prisma.project.create({
    data: { ownerWallet, name, kind: 'QR_EVENT', status: 'ACTIVE', assetCode: 'XLM', budget: '6' },
  });
  const { id: eventId } = await prisma.qrEvent.create({
    data: {
      projectId, eventType: 'POOL', poolSize: 2, generated: 2, amountAtomic, fundedAtomic: 2n * amountAtomic,
      startAt: new Date(at - HOUR), endAt: new Date(at + HOUR), graceMinutes: 1,
      redemptionMode: 'DURING_EVENT_AND_AFTER', redemptionEndsAt: new Date(at + 24 * HOUR),
    },
  });
  const first = await prisma.qrCode.create({ data: { eventId, code: shortCode() } });
  const second = await prisma.qrCode.create({ data: { eventId, code: shortCode() } });
  return { projectId, eventId, ownerWallet, tickets: [first, second].sort((a, b) => (a.id < b.id ? -1 : 1)) };
}
type Live = Awaited<ReturnType<typeof liveEvent>>;

const claim = (code: string, to = wallet()) => request(app).post('/api/qr/claim').send({ code, wallet: to });
const redeem = (token: string, to = wallet()) => request(app).post('/api/qr/passes/' + token + '/redeem').send({ wallet: to });

/** Saves the spot of a ticket and returns the link's own secret, read from the mail as the guest does. */
async function saveSpot(live: Live, code: string, email = 'guest@example.invalid') {
  sendEmail.mockClear();
  await request(app).post('/api/qr/passes/issue').send({ projectId: live.projectId, code, email }).expect(200);
  return /\/claim-pass\/([a-f0-9]{64})/.exec(JSON.stringify(sendEmail.mock.calls))![1];
}

const jobOf = (claimId: string) => prisma.outbox.findUniqueOrThrow({ where: { dedupeKey: 'qr_payout:' + claimId } });
/** Books the payment of a claim as the payout worker does once the ledger has it. */
async function pay(claimId: string) {
  const { confirmPayout } = await import('../lib/payout-reconcile.js');
  const txHash = hex();
  expect(await confirmPayout(prisma, await jobOf(claimId), txHash, { deliveredAsset: 'XLM', deliveredAmountAtomic: amountAtomic.toString() })).toBe(true);
  return txHash;
}

const send = (key: string | undefined, text: string = 'Thank you for having me!') =>
  request(app).post('/api/thanks/event').set('Authorization', 'EventReply ' + key).send({ text });
const bell = async (address: string, query = '') =>
  (await request(app).get('/api/notifications' + query).set(session(address)).expect(200)).body.data;
const open = (id: string, address: string) => request(app).post('/api/thanks/notifications/' + id + '/open').set(session(address)).send({});

/** A ticket that was scanned and paid, with the key its collection answered. */
async function paidTicket(live?: Live, n = 0) {
  const event = live ?? await liveEvent();
  const ticket = event.tickets[n];
  const { body } = await claim(ticket.code).expect(200);
  await pay(ticket.id);
  return { ...event, ticket, key: body.eventReplyKey as string };
}

/** Every row of money and of the tickets, compared whole and never printed. */
async function moneyRows(live: Live) {
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: live.projectId }, include: { claimPasses: true, qrEvent: { include: { codes: true, deposits: true } } },
  });
  return { project, jobs: await prisma.outbox.findMany({ orderBy: { id: 'asc' } }) };
}
async function stored(live: Live) {
  const replies = await prisma.eventThankYou.findMany({ where: { qrCodeId: { in: live.tickets.map((t) => t.id) } } });
  // Counted apart from the relation, so an alert without its reply would show.
  const alerts = await prisma.notification.findMany({ where: { walletAddress: live.ownerWallet, type: 'THANK_YOU' } });
  return { replies, alerts };
}
async function expectNothingStored(live: Live) {
  expect(await stored(live)).toEqual({ replies: [], alerts: [] });
}

describe.skipIf(!RUN_DB_TESTS)('a guest thanks the host of an event', () => {
  beforeAll(async () => {
    vi.stubEnv('JWT_SECRET', hex());
    ({ prisma } = await import('../db/client.js'));
    app = express().use(express.json())
      .use('/api/qr', (await import('../routes/qr.js')).default)
      .use('/api/thanks', (await import('../routes/thanks.js')).default)
      .use('/api/notifications', (await import('../routes/notifications.js')).default);
  });
  beforeEach(() => { sendEmail.mockReset().mockResolvedValue({ success: true }); });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma?.$disconnect();
  });

  describe('the key comes once, with the answer of the collection', () => {
    it('gives it to the browser that scanned, and to nobody who opens the used ticket', async () => {
      const live = await liveEvent();
      const [ticket] = live.tickets;
      const won = await claim(ticket.code).expect(200);
      expect(won.body.eventReplyKey).toMatch(KEY);
      expect(won.headers['cache-control']).toContain('no-store');
      const lost = await claim(ticket.code).expect(400);
      expect([lost.body.error, 'eventReplyKey' in lost.body]).toEqual(['code_already_used', false]);
      const mac = won.body.eventReplyKey.split('.')[1];
      const before = await request(app).get('/api/qr/' + ticket.code).expect(200);
      expect(before.text.includes(mac) || 'eventReplyKey' in before.body).toBe(false);
      await pay(ticket.id);
      const paid = await request(app).get('/api/qr/' + ticket.code).expect(200);
      await send(won.body.eventReplyKey).expect(200);
      const replied = await request(app).get('/api/qr/' + ticket.code).expect(200);
      expect(Object.keys(replied.body)).toEqual(Object.keys(paid.body));
      expect({ ...replied.body, ticketProof: '' }).toEqual({ ...paid.body, ticketProof: '' });
      expect(replied.text.includes(mac)).toBe(false);
    });

    // The key is optional; the gift is not. The collection is booked before the key is made.
    it('a key that cannot be made costs nobody the answer of a collection: the same success, and one payment', async () => {
      const live = await liveEvent();
      const [scanned, saved] = live.tickets;
      const pass = await saveSpot(live, saved.code);
      keys.broken = true;
      try {
        const scan = await claim(scanned.code).expect(200);
        const spot = await redeem(pass).expect(200);
        for (const { body } of [scan, spot]) {
          expect(body).toMatchObject({ success: true, amount: '3', assetCode: 'XLM' });
          expect('eventReplyKey' in body).toBe(false);
        }
      } finally {
        keys.broken = false;
      }
      const { id: passId } = await prisma.claimPass.findFirstOrThrow({ where: { projectId: live.projectId } });
      const jobs = (await prisma.outbox.findMany({ where: { type: 'QR_PAYOUT' } })).map(({ payload }) => payload as { projectId: string; claimId: string });
      expect(jobs.filter((job) => job.projectId === live.projectId).map((job) => job.claimId).sort()).toEqual([scanned.id, passId].sort());
    });

    it('gives it to the browser that collected a saved spot, and to no second opening of the link', async () => {
      const live = await liveEvent();
      const token = await saveSpot(live, live.tickets[0].code);
      const won = await redeem(token).expect(200);
      expect(won.body.eventReplyKey).toMatch(KEY);
      const lost = await redeem(token).expect(400);
      expect([lost.body.error, 'eventReplyKey' in lost.body]).toEqual(['already_redeemed', false]);
      const receipt = await request(app).get('/api/qr/passes/' + token).expect(200);
      expect(receipt.text.includes(won.body.eventReplyKey.split('.')[1]) || 'eventReplyKey' in receipt.body).toBe(false);
    });

    it('two browsers collect one ticket at once: one collects and has the key', async () => {
      const live = await liveEvent();
      const answers = await raceBehindLock('QrEvent', () => [claim(live.tickets[0].code), claim(live.tickets[0].code)]);
      expect(answers.map((r) => r.status).sort()).toEqual([200, 400]);
      expect(answers.filter((r) => 'eventReplyKey' in r.body).map((r) => r.status)).toEqual([200]);
    });

    it('a collection still succeeds, without a key, on a server that has no secret to make one', async () => {
      const live = await liveEvent();
      const secret = process.env.JWT_SECRET;
      vi.stubEnv('JWT_SECRET', '');
      try {
        const answer = await claim(live.tickets[0].code).expect(200);
        expect('eventReplyKey' in answer.body).toBe(false);
      } finally {
        vi.stubEnv('JWT_SECRET', secret!);
      }
    });
  });

  describe('no reply before there is a paid gift', () => {
    it('says so in plain words while the payment is on its way, and stores nothing', async () => {
      const live = await liveEvent();
      const key = (await claim(live.tickets[0].code).expect(200)).body.eventReplyKey;
      const job = await jobOf(live.tickets[0].id);
      const notYet = { error: 'payment_not_confirmed', message: 'The payment of this gift is not confirmed yet. You can send a thank-you as soon as it is.' };
      for (const state of [{}, { txHash: hex() }, { failedAt: new Date() }]) {
        await prisma.outbox.update({ where: { id: job.id }, data: state });
        const answer = await send(key).expect(409);
        expect(answer.body).toEqual(notYet);
      }
      await prisma.outbox.update({ where: { id: job.id }, data: { txHash: null } });
      const failed = await send(key).expect(409);
      expect(failed.body).toEqual({ error: 'payment_failed', message: 'The payment of this gift did not go through, so there is nothing to thank for yet.' });
      await expectNothingStored(live);
    });

    it('refuses a ticket that nobody collected: open, held by a saved spot, and after the host took the money back', async () => {
      const live = await liveEvent();
      const { eventReplyKey } = await import('../lib/event-reply-key.js');
      const [opened, held] = live.tickets;
      await saveSpot(live, held.code);
      const spot = await prisma.claimPass.findUniqueOrThrow({ where: { qrCodeId: held.id } });
      const refused = async () => {
        for (const claimId of [opened.id, held.id, spot.id]) {
          const answer = await send(eventReplyKey(claimId)).expect(409);
          expect(answer.body).toEqual({ error: 'not_collected', message: 'This gift was not collected, so there is nothing to thank for.' });
        }
      };
      await refused();
      await prisma.claimPass.update({ where: { id: spot.id }, data: { status: 'EXPIRED', qrCodeId: null } });
      await prisma.qrCode.update({ where: { id: held.id }, data: { status: 'ACTIVE' } });
      await prisma.project.update({ where: { id: live.projectId }, data: { status: 'ENDED' } });
      await prisma.qrEvent.update({ where: { id: live.eventId }, data: { refundedAtomic: 2n * amountAtomic } });
      await prisma.outbox.create({ data: {
        type: 'QR_PAYOUT', dedupeKey: 'refund:' + live.eventId + ':1', txHash: hex(), confirmedAt: new Date(), processedAt: new Date(),
        payload: { sponsorType: 'REFUND', claimId: live.eventId, projectId: live.projectId, eventId: live.eventId, recipient: live.ownerWallet, amount: '6', amountAtomic: '60000000', assetCode: 'XLM' },
      } });
      await refused();
      await expectNothingStored(live);
    });
  });

  describe('only the browser that collected', () => {
    it('refuses everything that can be passed on, a changed key and the key of another ticket', async () => {
      const live = await liveEvent();
      const { ticket, key } = await paidTicket(live);
      const other = (await claim(live.tickets[1].code).expect(200)).body.eventReplyKey as string;
      const job = await jobOf(ticket.id);
      const mac = key.split('.')[1];
      const payee = (job.payload as { recipient: string }).recipient;
      const wrong = [
        ticket.code, ticket.id, job.id, job.txHash!, payee, mac, ticket.id + '.' + hex(), ticket.id + '.' + other.split('.')[1],
        live.tickets[1].id + '.' + mac, ticket.id + '.' + mac.toUpperCase(), key + '0', '',
      ];
      const answers = await Promise.all([
        ...wrong.map((value) => send(value)),
        request(app).post('/api/thanks/event').send({ text: 'Thanks', eventReplyKey: key }),
        request(app).post('/api/thanks/event?eventReplyKey=' + mac).send({ text: 'Thanks' }),
        request(app).post('/api/thanks/event').set('Authorization', 'GiftReply ' + key).send({ text: 'Thanks' }),
        request(app).post('/api/thanks/event').set(session(payee)).send({ text: 'Thanks' }),
        // The personal route takes its own keys only, also for the payout of a ticket.
        request(app).post('/api/thanks/gifts/' + job.id).set('Authorization', 'GiftReply ' + mac).send({ text: 'Thanks' }),
        request(app).post('/api/thanks/gifts/' + job.id).set('Authorization', 'EventReply ' + key).send({ text: 'Thanks' }),
      ]);
      expect(answers.map((r) => [r.status, r.body])).toEqual(answers.map(() => [401, { error: 'invalid_credential' }]));
      await expectNothingStored(live);
      await send(key).expect(200);
    });

    it.each([
      ['the ticket is not used', async (l: Live) => { await prisma.qrCode.update({ where: { id: l.tickets[0].id }, data: { status: 'ACTIVE' } }); }],
      ['the ticket holds another receipt', async (l: Live) => { await prisma.qrCode.update({ where: { id: l.tickets[0].id }, data: { claimTxHash: hex() } }); }],
      ['the project has no host', async (l: Live) => { await prisma.project.update({ where: { id: l.projectId }, data: { ownerWallet: null } }); }],
      ['the project is not an event', async (l: Live) => { await prisma.project.update({ where: { id: l.projectId }, data: { kind: 'STANDARD' } }); }],
      ['the event pays another amount', async (l: Live) => { await prisma.qrEvent.update({ where: { id: l.eventId }, data: { amountAtomic: 1n } }); }],
      ['the payment is of another kind', async (l: Live) => changePayout(l, { sponsorType: 'REFUND' })],
      ['the payment is of another event', async (l: Live) => changePayout(l, { eventId: 'another' })],
      ['the payment is of another project', async (l: Live) => changePayout(l, { projectId: 'another' })],
      ['the payment is of another claim', async (l: Live) => changePayout(l, { claimId: l.tickets[1].id })],
      ['the payment was of another amount', async (l: Live) => changePayout(l, { amountAtomic: '1' })],
      ['the amounts of the payment differ', async (l: Live) => changePayout(l, { amount: '3.1' })],
      ['less was delivered', async (l: Live) => changePayout(l, { deliveredAmountAtomic: '1' })],
      ['the record of the payment was archived', async (l: Live) => { await prisma.outbox.delete({ where: { dedupeKey: 'qr_payout:' + l.tickets[0].id } }); }],
    ])('refuses when the records do not agree: %s', async (_name, change) => {
      const live = await paidTicket();
      await change(live);
      const answer = await send(live.key).expect(409);
      expect(answer.body).toEqual({ error: 'gift_unavailable', message: 'A thank-you cannot be sent for this gift.' });
      await expectNothingStored(live);
    });

    async function changePayout(live: Live, change: object) {
      const job = await jobOf(live.tickets[0].id);
      await prisma.outbox.update({ where: { id: job.id }, data: { payload: { ...(job.payload as object), ...change } } });
    }
  });

  describe('one reply and one alert for one paid ticket', () => {
    it('saves both for a scanned ticket, answers a repeat as already sent and touches no row of money', async () => {
      const live = await paidTicket();
      const before = await moneyRows(live);
      const sent = await send(live.key, '  Lovely evening 💙 ').expect(200);
      const { replies, alerts } = await stored(live);
      expect(sent.body).toEqual({ reply: { createdAt: replies[0].createdAt.toISOString() }, created: true });
      expect(sent.headers['cache-control']).toBe('private, no-store');
      expect(replies).toEqual([{
        qrCodeId: live.ticket.id, payoutId: (await jobOf(live.ticket.id)).id, notificationId: alerts[0].id,
        text: 'Lovely evening 💙', createdAt: replies[0].createdAt,
      }]);
      expect(alerts).toHaveLength(1);
      expect(JSON.stringify(alerts).includes('Lovely')).toBe(false);
      // The answer was lost and the guest presses again, with other words: the first stays.
      const again = await send(live.key, 'Something else').expect(200);
      expect(again.body).toEqual({ ...sent.body, created: false });
      expect(await stored(live)).toEqual({ replies, alerts });
      expect(isDeepStrictEqual(await moneyRows(live), before)).toBe(true);
    });

    it('takes one for a collected saved spot too, under its ticket', async () => {
      const live = await liveEvent();
      const token = await saveSpot(live, live.tickets[1].code);
      const key = (await redeem(token).expect(200)).body.eventReplyKey;
      const pass = await prisma.claimPass.findUniqueOrThrow({ where: { qrCodeId: live.tickets[1].id } });
      await pay(pass.id);
      await send(key).expect(200);
      expect((await send(key).expect(200)).body.created).toBe(false);
      const { replies, alerts } = await stored(live);
      expect([replies.map((r) => r.qrCodeId), alerts.length]).toEqual([[live.tickets[1].id], 1]);
      const { body } = await open(alerts[0].id, live.ownerWallet).expect(200);
      expect(body.event).toEqual({ name: 'Volunteer Night', ticketNumber: 2, emailedTo: null });
      expect(JSON.stringify(body).includes('guest@example.invalid')).toBe(false);
    });

    it('two sends at the same moment end in one reply and one alert, and both read when it was sent', async () => {
      const live = await paidTicket();
      const answers = await raceBehindLock('Notification', () => [send(live.key, 'One'), send(live.key, 'Two')]);
      expect(answers.map((r) => r.status)).toEqual([200, 200]);
      expect(answers.map((r) => r.body.created).sort()).toEqual([false, true]);
      expect(answers[0].body.reply).toEqual(answers[1].body.reply);
      const { replies, alerts } = await stored(live);
      expect([replies.length, alerts.length]).toEqual([1, 1]);
      expect(replies[0].text).toBe(answers[0].body.created ? 'One' : 'Two');
    });

    it.each(['EventThankYou', 'Notification'])('stores neither when %s cannot be written, says no private word, and the next try succeeds', async (table) => {
      const live = await paidTicket();
      const before = await moneyRows(live);
      const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await prisma.$executeRawUnsafe("CREATE FUNCTION refuse_row() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$");
      await prisma.$executeRawUnsafe('CREATE TRIGGER refuse_row BEFORE INSERT ON "' + table + '" FOR EACH ROW EXECUTE FUNCTION refuse_row()');
      try {
        const failed = await send(live.key, 'Private words').expect(500);
        expect(failed.body).toEqual({ error: 'thanks_unavailable' });
      } finally {
        await prisma.$executeRawUnsafe('DROP TRIGGER refuse_row ON "' + table + '"');
        await prisma.$executeRawUnsafe('DROP FUNCTION refuse_row()');
      }
      expect(JSON.stringify(said.mock.calls)).not.toMatch(/Private words|[a-f0-9]{64}/);
      said.mockRestore();
      await expectNothingStored(live);
      expect(isDeepStrictEqual(await moneyRows(live), before)).toBe(true);
      expect((await send(live.key).expect(200)).body.created).toBe(true);
    });

    it('takes 240 characters and refuses 241, an empty text and fields it does not know', async () => {
      const live = await paidTicket();
      for (const body of [{ text: '💙'.repeat(241) }, { text: ' ' }, { text: 'a\0b' }, { text: LONE_SURROGATE }, {}, { text: 'Hi', ticket: live.ticket.id }]) {
        const answer = await request(app).post('/api/thanks/event').set('Authorization', 'EventReply ' + live.key).send(body);
        expect([answer.status, answer.body]).toEqual([400, { error: 'invalid_note' }]);
      }
      await expectNothingStored(live);
      await send(live.key, '💙'.repeat(240)).expect(200);
      expect((await stored(live)).replies[0].text).toBe('💙'.repeat(240));
    });

    it('stays open after the event has ended', async () => {
      const live = await paidTicket();
      const over = new Date(Date.now() - 48 * HOUR);
      await prisma.qrEvent.update({ where: { id: live.eventId }, data: { startAt: over, endAt: over, redemptionEndsAt: over } });
      await prisma.project.update({ where: { id: live.projectId }, data: { status: 'ENDED' } });
      expect((await send(live.key).expect(200)).body.created).toBe(true);
    });
  });

  describe('what the host reads', () => {
    it('opens it under the right event and ticket, marks it read once, and shows it to nobody else', async () => {
      const host = wallet();
      const first = await liveEvent('Volunteer Night', host);
      const second = await liveEvent('Lantern walk', host);
      await prisma.qrCode.update({ where: { id: first.tickets[1].id }, data: { assignedContact: 'invited@example.invalid' } });
      const a = await paidTicket(first, 1);
      const b = await paidTicket(second, 0);
      await send(a.key, 'From the night').expect(200);
      await send(b.key, 'From the walk').expect(200);

      // The host also has the alert for the design these paid gifts unlocked, so the count goes by its change.
      const list = await bell(host, '?type=thank_you');
      const unread: number = list.totalUnread;
      expect(list.recentNotifications).toHaveLength(2);
      for (const row of list.recentNotifications) {
        expect(row).toEqual({ id: row.id, type: 'thank_you', title: 'Thank-you', message: 'You received a thank-you', timestamp: row.timestamp, read: false });
      }
      const alertOf = async (qrCodeId: string) => (await prisma.eventThankYou.findUniqueOrThrow({ where: { qrCodeId } })).notificationId;
      const night = await alertOf(a.ticket.id);
      const stranger = wallet();
      const guest = ((await jobOf(a.ticket.id)).payload as { recipient: string }).recipient;
      for (const address of [stranger, guest]) {
        expect((await open(night, address)).status).toBe(404);
        expect((await bell(address)).recentNotifications).toEqual([]);
      }
      await request(app).post('/api/thanks/notifications/' + night + '/open').set('Authorization', 'EventReply ' + a.key).send({}).expect(401);
      expect((await bell(host)).totalUnread).toBe(unread);

      const opened = await open(night, host).expect(200);
      expect(opened.body).toEqual({
        text: 'From the night', createdAt: expect.any(String), read: true,
        event: { name: 'Volunteer Night', ticketNumber: 2, emailedTo: 'invited@example.invalid' },
        gift: { projectId: first.projectId, amount: '3', assetCode: 'XLM', presentation: readPresentation(null) },
      });
      const { readAt } = await prisma.notification.findUniqueOrThrow({ where: { id: night } });
      expect((await open(night, host).expect(200)).body).toEqual(opened.body);
      expect((await prisma.notification.findUniqueOrThrow({ where: { id: night } })).readAt).toEqual(readAt);
      expect((await bell(host)).totalUnread).toBe(unread - 1);
      const walk = await open(await alertOf(b.ticket.id), host).expect(200);
      expect([walk.body.text, walk.body.event, walk.body.gift.projectId]).toEqual(['From the walk', { name: 'Lantern walk', ticketNumber: 1, emailedTo: null }, second.projectId]);
    });

    it('is still one, in the history, after another session and a repeated press', async () => {
      const live = await paidTicket();
      await send(live.key).expect(200);
      await send(live.key).expect(200);
      for (let round = 0; round < 2; round++) {
        const history = await bell(live.ownerWallet, '?type=thank_you&limit=50');
        expect(history.recentNotifications.map((n: { read: boolean }) => n.read)).toEqual([false]);
      }
      await request(app).post('/api/notifications/mark-all-read').set(session(live.ownerWallet)).send({}).expect(200);
      const history = await bell(live.ownerWallet, '?type=thank_you&limit=50');
      expect([history.totalUnread, history.recentNotifications.map((n: { read: boolean }) => n.read)]).toEqual([0, [true]]);
    });
  });

  // A crowd thanks within the same moment. The history reads ten at a time (src/api/thanks.api.ts asks for one more).
  it('lists 200 replies that arrived together, a page at a time: each once, in one order, and the bell counts them all', async () => {
    const live = await liveEvent();
    const createdAt = new Date();
    for (let n = 0; n < 200; n++) {
      const { id: qrCodeId } = await prisma.qrCode.create({ data: { eventId: live.eventId, code: shortCode() } });
      const { id: notificationId } = await prisma.notification.create({
        data: { type: 'THANK_YOU', title: 'Thank-you', message: 'You received a thank-you', walletAddress: live.ownerWallet, createdAt },
      });
      await prisma.eventThankYou.create({ data: { qrCodeId, payoutId: hex(), notificationId, text: 'Thank you', createdAt } });
    }
    const newest = await bell(live.ownerWallet);
    expect([newest.totalUnread, newest.recentNotifications.length]).toEqual([200, 20]);
    const seen: string[] = [];
    for (let offset = 0, more = true; more; offset += 10) {
      const rows = (await bell(live.ownerWallet, '?type=thank_you&limit=11&offset=' + offset)).recentNotifications.map((n: { id: string }) => n.id);
      seen.push(...rows.slice(0, 10));
      more = rows.length > 10;
    }
    expect(seen).toHaveLength(200);
    expect(new Set(seen).size).toBe(200);
    expect(seen.slice(0, 20)).toEqual(newest.recentNotifications.map((n: { id: string }) => n.id));
  });

  it('names a claim by a value nobody can work out from what is public', async () => {
    const { eventReplyKey } = await import('../lib/event-reply-key.js');
    const id = 'c'.repeat(25);
    const mac = eventReplyKey(id)!.split('.')[1];
    expect(mac).not.toBe(createHash('sha256').update(id).digest('hex'));
    const secret = process.env.JWT_SECRET!;
    vi.stubEnv('JWT_SECRET', hex());
    expect(eventReplyKey(id)!.split('.')[1]).not.toBe(mac);
    vi.stubEnv('JWT_SECRET', secret);
    expect(eventReplyKey(id)).toBe(id + '.' + mac);
  });
});
