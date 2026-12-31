import './setup';
import { createHash, randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { PrismaClient } from '@prisma/client';
import { Keypair } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mintSession } from '../lib/jwt.js';
import { raceBehindLock } from './helpers/db-race.js';

// Only on the throwaway, migrated database from scripts/rehearsal/db-suites.mjs.
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
const hex = () => randomBytes(32).toString('hex');
const amount = '3.125';
const amountAtomic = 31_250_000n;
const presentation = {
  version: 1, assetVersion: 2, wrap: 'card', skin: 'signature', reveal: 'unfold', celebration: 'confetti',
};
let prisma: PrismaClient;
let app: express.Express;
/** A bell row that is no thank-you: what it is, what it says, and whether it was read. */
const rowOf = (n: { type: string; title: string; read: boolean }) => [n.type, n.title, n.read];

async function paidGift() {
  const ownerWallet = Keypair.random().publicKey();
  const walletAddress = Keypair.random().publicKey();
  const raw = hex();
  const key = hex();
  const txHash = hex();
  const email = 'guest@example.invalid';
  const issuedAt = new Date(Date.now() - 60_000);
  const expiresAt = new Date(Date.now() + 3_600_000);
  const { id: projectId } = await prisma.project.create({
    data: { name: 'Private gift', kind: 'STANDARD', ownerWallet, status: 'ACTIVE', assetCode: 'XLM', budget: amount, issueAt: issuedAt },
  });
  const { id: eventId } = await prisma.qrEvent.create({
    data: {
      projectId, eventType: 'DIRECT', poolSize: 1, startAt: issuedAt, endAt: issuedAt, redemptionEndsAt: expiresAt,
      metadata: { senderName: 'Dana', presentation }, redeemed: 1, amountAtomic,
      fundedAtomic: amountAtomic, spentAtomic: amountAtomic, paidAtomic: amountAtomic,
      deposits: { create: { amountAtomic, txHash: hex(), source: ownerWallet, ledger: 1 } },
    },
  });
  const { id: claimPassId } = await prisma.claimPass.create({
    data: {
      projectId, email, status: 'REDEEMED', issuedAt, expiresAt, redeemedAt: new Date(), walletAddress,
      reservedAmount: amount, tokenHash: createHash('sha256').update(raw).digest('hex'), claimTxHash: txHash,
      replyKeyHash: createHash('sha256').update(key).digest('hex'),
    },
  });
  const { id: recipientId } = await prisma.recipient.create({
    data: { projectId, name: 'Sam', email, amount, assetCode: 'XLM', channel: 'EMAIL', status: 'OPENED', claimPassId },
  });
  const { id: payoutId } = await prisma.outbox.create({
    data: {
      type: 'QR_PAYOUT', dedupeKey: 'qr_payout:' + claimPassId, txHash, confirmedAt: new Date(), processedAt: new Date(),
      payload: {
        sponsorType: 'GIFT', projectId, eventId, claimId: claimPassId, recipientId, recipient: walletAddress,
        amount, amountAtomic: amountAtomic.toString(), assetCode: 'XLM', requestedAsset: 'XLM',
      },
    },
  });
  const path = '/api/thanks/gifts/' + payoutId;
  const send = (text: string) => request(app).post(path).set('Authorization', 'GiftReply ' + key).send({ text });
  const recover = () => request(app).get(path).set('Authorization', 'GiftReply ' + key);
  return { projectId, claimPassId, payoutId, ownerWallet, walletAddress, send, recover,
    emailRead: () => request(app).get(path).set('Authorization', 'ClaimPass ' + raw) };
}

type Gift = Awaited<ReturnType<typeof paidGift>>;

/** Compare all scalar columns, including times, amounts, payloads and hashes, without printing private rows. */
async function paidRows({ projectId, payoutId }: Gift) {
  const { recipients, claimPasses, qrEvent, ...project } = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    include: { recipients: true, claimPasses: { include: { tokens: true } }, qrEvent: { include: { deposits: true } } },
  });
  const payout = await prisma.outbox.findUniqueOrThrow({ where: { id: payoutId } });
  return { project, recipients, claimPasses, qrEvent, payout, jobCount: await prisma.outbox.count() };
}

async function expectUnchanged(gift: Gift, before: Awaited<ReturnType<typeof paidRows>>) {
  const after = await paidRows(gift);
  for (const key of Object.keys(before) as (keyof typeof before)[]) {
    expect(isDeepStrictEqual(after[key], before[key]), key + ' changed').toBe(true);
  }
}

async function repliesAndNotices({ claimPassId, ownerWallet }: Gift) {
  const replies = await prisma.giftThankYou.findMany({ where: { claimPassId } });
  // Count independently of the relation so a leaked parent from the losing insert is visible.
  const notices = await prisma.notification.findMany({ where: { walletAddress: ownerWallet } });
  return { replies, notices };
}

describe.skipIf(!RUN_DB_TESTS)('private thank-you writes on PostgreSQL', () => {
  beforeAll(async () => {
    vi.stubEnv('JWT_SECRET', hex());
    ({ prisma } = await import('../db/client.js'));
    const thanks = (await import('../routes/thanks.js')).default;
    app = express().use(express.json()).use('/api/thanks', thanks);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma?.$disconnect();
  });

  it('two Sends reach the insert, identify the writer and leave only its notification', async () => {
    const gift = await paidGift();
    const before = await paidRows(gift);
    const texts = ['Thank you!', 'Made my day'];
    const [a, b] = await raceBehindLock('Notification', () => [gift.send(texts[0]), gift.send(texts[1])]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const { replies, notices } = await repliesAndNotices(gift);
    expect(replies).toHaveLength(1);
    expect(notices).toHaveLength(1);
    const [{ text, createdAt, notificationId }] = replies;
    expect(texts).toContain(text);
    expect(notices[0]).toMatchObject({
      id: notificationId, type: 'THANK_YOU', title: 'Thank-you', message: 'You received a thank-you',
      read: false, metadata: null, amountUsd: null, asset: null, actionUrl: null,
    });
    const status = { senderName: 'Dana', reply: { createdAt: createdAt.toISOString() } };
    expect(a.body).toEqual({ ...status, created: text === texts[0] });
    expect(b.body).toEqual({ ...status, created: text === texts[1] });
    await gift.emailRead().expect(401);
    expect((await gift.recover()).body).toEqual(status);
    await expectUnchanged(gift, before);

    const open = (wallet: string) => request(app).post('/api/thanks/notifications/' + notificationId + '/open')
      .set('Authorization', 'Bearer ' + mintSession(wallet)).send({});
    const refused = await open(gift.walletAddress);
    expect([refused.status, refused.body]).toEqual([404, { error: 'not_found' }]);
    expect((await repliesAndNotices(gift)).notices[0].read).toBe(false);
    const detail = await open(gift.ownerWallet);
    expect(detail.status).toBe(200);
    expect(detail.body).toEqual({
      text, recipientLabel: 'Sam', createdAt: createdAt.toISOString(), read: true,
      gift: { projectId: gift.projectId, amount, assetCode: 'XLM', presentation },
    });
    await expectUnchanged(gift, before);
  }, 15_000);

  it('a rejected child insert rolls back the notification and allows the identical Send to succeed later', async () => {
    const gift = await paidGift();
    const before = await paidRows(gift);
    // Reject valid input only at the database, after Prisma has inserted the parent notification.
    await prisma.$executeRaw`ALTER TABLE "GiftThankYou" ADD CONSTRAINT "test_reject_reply"
      CHECK ("text" <> 'Rollback test') NOT VALID`;
    try {
      const failed = await gift.send('Rollback test');
      expect([failed.status, failed.body]).toEqual([500, { error: 'thanks_unavailable' }]);
      expect(await repliesAndNotices(gift)).toEqual({ replies: [], notices: [] });
      expect((await gift.recover()).body).toEqual({ senderName: 'Dana', reply: null });
      await expectUnchanged(gift, before);
    } finally {
      await prisma.$executeRaw`ALTER TABLE "GiftThankYou" DROP CONSTRAINT "test_reject_reply"`;
    }
    const retry = await gift.send('Rollback test');
    expect(retry.status).toBe(200);
    expect(retry.body.created).toBe(true);
    expect(retry.body.reply).toEqual({ createdAt: expect.any(String) });
    const { replies, notices } = await repliesAndNotices(gift);
    expect(replies).toHaveLength(1);
    expect(notices).toHaveLength(1);
    expect(replies[0].text).toBe('Rollback test');
    expect(replies[0].notificationId).toBe(notices[0].id);
    await expectUnchanged(gift, before);
  });

  it.each(['pass', 'project'])(
    'T2 leaves no dead unread bell item after a maintenance deletion of the %s',
    async (target) => {
      const gift = await paidGift();
      expect((await gift.send('Thanks')).status).toBe(200);
      const { notices } = await repliesAndNotices(gift);
      const id = notices[0].id;
      // The notice is the parent. RESTRICT is tested in the direction it applies.
      await expect(prisma.notification.delete({ where: { id } })).rejects.toMatchObject({ code: 'P2003' });
      if (target === 'pass') {
        await prisma.claimPass.delete({ where: { id: gift.claimPassId } });
      } else {
        // Disposable fixture only. A paid project cannot be deleted by the Studio route.
        const event = await prisma.qrEvent.findUniqueOrThrow({ where: { projectId: gift.projectId } });
        await prisma.eventDeposit.deleteMany({ where: { eventId: event.id } });
        await prisma.qrEvent.delete({ where: { id: event.id } });
        await prisma.project.delete({ where: { id: gift.projectId } });
      }
      const remaining = await repliesAndNotices(gift);
      const opened = await request(app).post('/api/thanks/notifications/' + id + '/open')
        .set('Authorization', 'Bearer ' + mintSession(gift.ownerWallet)).send({});
      expect([remaining.replies.length, opened.status, (await gift.recover()).status]).toEqual([0, 404, 401]);
      // The parent remains intact. Both list and count must ignore it without a cleanup job.
      expect(remaining.notices.map(n => [n.id, n.read])).toEqual([[id, false]]);
      const bell = express().use('/api/notifications', (await import('../routes/notifications.js')).default);
      for (const suffix of ['', '?type=thank_you']) {
        const result = await request(bell).get('/api/notifications' + suffix)
          .set('Authorization', 'Bearer ' + mintSession(gift.ownerWallet)).expect(200);
        const unlocks = target === 'pass' ? [['system', 'Holo Blue unlocked', false]] : [];
        expect(result.body.data.recentNotifications.map(rowOf)).toEqual(suffix === '?type=thank_you' ? [] : unlocks);
        expect(result.body.data.totalUnread).toBe(unlocks.length);
      }
      expect(await prisma.notification.count({ where: { id, read: false } })).toBe(1);
    },
  );

  it('pages through tied thank-yous across boundaries six and twenty-one', async () => {
    const gift = await paidGift();
    const notifications = (await import('../routes/notifications.js')).default;
    const bell = express().use('/api/notifications', notifications);
    const createdAt = new Date();
    const ids = Array.from({ length: 21 }, (_, i) => gift.payoutId + String(i + 1).padStart(2, '0'));
    const foreignId = gift.payoutId + 'other';
    await prisma.notification.createMany({ data: [
      ...ids.map(id => ({ id, createdAt, walletAddress: gift.ownerWallet, type: 'THANK_YOU' as const, title: 'Note', message: 'Note' })),
      { walletAddress: gift.ownerWallet, type: 'SYSTEM', title: 'Update', message: 'Update' },
      { id: foreignId, walletAddress: gift.walletAddress, type: 'THANK_YOU', title: 'Other', message: 'Other' },
    ] });
    // These are live replies. Unlinked summary rows should never fill a page.
    const linked = [...ids, foreignId];
    await prisma.claimPass.createMany({ data: linked.map((id, i) => ({
      id, projectId: gift.projectId, email: 'page' + i + '@example.invalid', status: 'REDEEMED' as const,
      tokenHash: hex(), reservedAmount: amount, expiresAt: new Date(Date.now() + 60_000),
    })) });
    await prisma.giftThankYou.createMany({ data: linked.map(id => ({
      claimPassId: id, notificationId: id, text: 'Thanks',
    })) });
    const seen: string[] = [];
    for (let offset = 0; offset <= 20; offset += 5) {
      const response = await request(bell).get('/api/notifications').query({ type: 'thank_you', limit: 5, offset })
        .set('Authorization', 'Bearer ' + mintSession(gift.ownerWallet)).expect(200);
      expect(response.body.data.totalUnread).toBe(23);
      seen.push(...response.body.data.recentNotifications.map((item: {id: string}) => item.id));
    }
    expect(seen).toEqual(ids.reverse());
    // The other two of the 23, and every thank-you, are unread: the whole list says which.
    const { recentNotifications } = (await request(bell).get('/api/notifications').query({ limit: 50 })
      .set('Authorization', 'Bearer ' + mintSession(gift.ownerWallet)).expect(200)).body.data;
    const isThanks = (n: { type: string }) => n.type === 'thank_you';
    expect(recentNotifications.filter(isThanks).map((n: { id: string; read: boolean }) => [n.id, n.read])).toEqual(ids.map(id => [id, false]));
    expect(recentNotifications.filter((n: { type: string }) => !isThanks(n)).map(rowOf).sort()).toEqual([['system', 'Holo Blue unlocked', false], ['system', 'Update', false]]);
  });

  it('recovers an older thank-you on page five after mark-all, only for its owner', async () => {
    const gift = await paidGift();
    await gift.send('Thanks').expect(200);
    const { notices: [notice] } = await repliesAndNotices(gift);
    await prisma.notification.createMany({
      data: Array.from({ length: 20 }, (_, i) => ({
        walletAddress: gift.ownerWallet, type: 'SYSTEM' as const, title: 'Update', message: 'Update',
        createdAt: new Date(notice.createdAt.getTime() + 1_000 * (i + 1)),
      })),
    });
    const notifications = (await import('../routes/notifications.js')).default;
    const bell = express().use(express.json()).use('/api/notifications', notifications);
    const auth = (wallet: string) => ({ Authorization: 'Bearer ' + mintSession(wallet) });
    const page = (wallet: string, offset: number) => request(bell).get('/api/notifications')
      .query({ offset, limit: 5 }).set(auth(wallet));
    const first = await page(gift.ownerWallet, 0).expect(200);
    expect(first.body.data.totalUnread).toBe(22);
    expect(first.body.data.recentNotifications.map((n: { type: string }) => n.type)).toEqual(Array(5).fill('system'));
    const marked = await request(bell).post('/api/notifications/mark-all-read').set(auth(gift.ownerWallet)).send({});
    expect(marked.body.data.updatedCount).toBe(22);
    const last = await page(gift.ownerWallet, 20).expect(200);
    expect(last.body.data.totalUnread).toBe(0);
    const [item, ...older] = last.body.data.recentNotifications;
    expect([item.id === notice.id, item.type, item.read]).toEqual([true, 'thank_you', true]);
    expect(older.map(rowOf), 'and the design that the paid gift unlocked, before the reply').toEqual([['system', 'Holo Blue unlocked', true]]);
    expect((await page(gift.walletAddress, 0)).body.data.totalUnread).toBe(0);
    const open = (wallet: string) => request(app).post('/api/thanks/notifications/' + notice.id + '/open').set(auth(wallet)).send({});
    await open(gift.walletAddress).expect(404);
    await open(gift.ownerWallet).expect(200);
  });
});
