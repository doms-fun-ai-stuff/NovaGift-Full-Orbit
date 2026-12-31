import './setup';
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { Keypair } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mintSession } from '../lib/jwt.js';
import { raceBehindLock } from './helpers/db-race.js';

/**
 * The bell's alert for an unlocked design, on PostgreSQL: one for each wallet and design, for ever, whoever reads the
 * bell or the points at the same moment. Only on the throwaway database of scripts/rehearsal/db-suites.mjs.
 */
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
const hex = () => randomBytes(32).toString('hex');
const DAY = 24 * 60 * 60_000;
const someone = () => Keypair.random().publicKey();

type Item = { id: string; type: string; title: string; message: string; timestamp: number; read: boolean; actionUrl?: string };
/** One API process: its own connections, its own cached points. */
type Api = { prisma: PrismaClient; app: express.Express };
const started: PrismaClient[] = [];
async function apiProcess(): Promise<Api> {
  vi.resetModules();
  const { prisma } = await import('../db/client.js');
  const app = express().use(express.json())
    .use('/api/notifications', (await import('../routes/notifications.js')).default)
    .use('/api/aura', (await import('../routes/aura.js')).default);
  started.push(prisma);
  return { prisma, app };
}
const as = (wallet: string) => ({ Authorization: 'Bearer ' + mintSession(wallet) });
const readBell = (api: Api, wallet: string) => request(api.app).get('/api/notifications').set(as(wallet));
const readPoints = (api: Api, wallet: string) => request(api.app).get('/api/aura').set(as(wallet));
const bellOf = async (api: Api, wallet: string) => (await readBell(api, wallet).expect(200)).body.data as { totalUnread: number; recentNotifications: Item[] };

describe.skipIf(!RUN_DB_TESTS)('the alert for an unlocked design on PostgreSQL', () => {
  let a: Api;
  let b: Api;
  const rows = (walletAddress: string) => a.prisma.notification.findMany({ where: { walletAddress }, orderBy: [{ createdAt: 'asc' }, { title: 'asc' }] });

  beforeAll(async () => {
    vi.stubEnv('JWT_SECRET', hex());
    a = await apiProcess();
    b = await apiProcess();
    expect(a.prisma === b.prisma, 'two processes, not one').toBe(false);
  });
  afterEach(() => vi.useRealTimers());
  afterAll(async () => {
    vi.unstubAllEnvs();
    await Promise.all(started.map((client) => client.$disconnect()));
  });

  const projectOf = async (ownerWallet: string) => (await a.prisma.project.create({ data: { name: 'Private gift', kind: 'STANDARD', ownerWallet, assetCode: 'XLM', budget: '3' } })).id;
  /** A payout of one of the wallet's projects; confirmed at `at` unless it is null. */
  const payout = (projectId: string, at: Date | null, over: { sponsorType?: string; recipient?: string } = {}) =>
    a.prisma.outbox.create({
      data: { type: 'QR_PAYOUT', confirmedAt: at, processedAt: at, payload: { sponsorType: 'GIFT', projectId, claimId: hex(), recipient: someone(), amount: '3', assetCode: 'XLM', ...over } },
    });
  /** A sender with one delivered gift for each of these times. */
  async function senderWith(...times: Date[]) {
    const wallet = someone();
    const projectId = await projectOf(wallet);
    for (const at of times) await payout(projectId, at);
    return { wallet, projectId };
  }
  const ago = (ms: number) => new Date(Date.now() - ms);

  it('two processes that both found no alert insert one', async () => {
    const { wallet } = await senderWith(ago(60_000));
    // Both have looked, found nothing and wait to insert behind the lock; then both go on.
    const answers = await raceBehindLock('Notification', () => [readBell(a, wallet), readBell(b, wallet)]);
    expect(answers.map((r) => r.status)).toEqual([200, 200]);
    expect((await rows(wallet)).map((n) => n.title)).toEqual(['Holo Blue unlocked']);
    for (const api of [a, b]) expect((await bellOf(api, wallet)).totalUnread).toBe(1);
  });

  it('forty reads of the bell and the points at once, on two processes: one alert for each design', async () => {
    const { wallet } = await senderWith(ago(3_000), ago(2_000), ago(1_000));
    const answers = await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 4 === 3 ? readPoints : readBell)(i % 2 ? a : b, wallet)));
    expect(answers.every((r) => r.status === 200)).toBe(true);
    expect((await rows(wallet)).map((n) => n.title)).toEqual(['Holo Blue unlocked', 'Cameo unlocked']);
  });

  it('says the design and its threshold, opens that design, and holds nothing else', async () => {
    const paidAt = ago(5 * 60_000);
    const { wallet, projectId } = await senderWith(paidAt);
    const [item] = (await bellOf(a, wallet)).recentNotifications;
    expect(item).toEqual({
      id: item.id, type: 'system', title: 'Holo Blue unlocked', message: 'You reached 10 Aura Points. Use it on your next gift.',
      timestamp: paidAt.getTime(), read: false, actionUrl: '/skins?reward=holoBlue',
    });
    const [row] = await rows(wallet);
    expect([row.envelopeId, row.amountUsd, row.asset, row.metadata]).toEqual([null, null, null, null]);
    expect(row.id).not.toContain(wallet.slice(0, 8));
    expect(JSON.stringify({ ...row, walletAddress: '' })).not.toContain(projectId);
  });

  it('carries the time of the payment that crossed the threshold: a newer thank-you stays above an older unlock', async () => {
    const times = [5, 4, 3, 2, 1].map((days) => ago(days * DAY));
    const { wallet } = await senderWith(...times);
    await a.prisma.notification.create({ data: { type: 'SYSTEM', title: 'Newer', message: 'Newer', walletAddress: wallet, createdAt: ago(60_000) } });
    // The fifth payment reaches 50 points, the threshold of two designs: one alert for each.
    expect((await bellOf(a, wallet)).recentNotifications.map((n) => [n.title, n.timestamp]).slice(1).sort()).toEqual([
      ['Cameo unlocked', times[2].getTime()], ['Emerald unlocked', times[4].getTime()],
      ['Holo Blue unlocked', times[0].getTime()], ['Sunset unlocked', times[4].getTime()],
    ]);
    expect((await bellOf(a, wallet)).recentNotifications[0].title).toBe('Newer');
  });

  it('follows the rule of the points: nothing for a payment on its way, a refund, a gift to oneself or someone else\'s', async () => {
    const wallet = someone();
    const other = await senderWith(ago(1_000));
    const projectId = await projectOf(wallet);
    await payout(projectId, null);
    await payout(projectId, ago(1_000), { sponsorType: 'REFUND' });
    await payout(projectId, ago(1_000), { recipient: wallet });
    expect(await bellOf(a, wallet)).toMatchObject({ totalUnread: 0, recentNotifications: [] });
    const { countDeliveredGifts, deliveredGiftTimes } = await import('../lib/aura.js');
    expect([await countDeliveredGifts(a.prisma, wallet), await deliveredGiftTimes(a.prisma, wallet, 50)]).toEqual([0, []]);

    const [theirs] = (await bellOf(a, other.wallet)).recentNotifications;
    expect(theirs.title).toBe('Holo Blue unlocked');
    expect((await bellOf(a, wallet)).recentNotifications).toEqual([]);
    await request(a.app).post('/api/notifications/' + theirs.id + '/read').set(as(wallet)).expect(404);

    // One that counts, among those that do not: its time is the alert's.
    const paidAt = ago(500);
    await payout(projectId, paidAt, { sponsorType: 'QR_EVENT' });
    expect(await countDeliveredGifts(a.prisma, wallet)).toBe(1);
    expect(await deliveredGiftTimes(a.prisma, wallet, 50)).toEqual([paidAt]);
  });

  it('a payout confirmed twice, a restart, a further gift that crosses nothing and the next day add none; read stays read', async () => {
    const wallet = someone();
    const project = await a.prisma.project.create({ data: { name: 'Private gift', kind: 'STANDARD', ownerWallet: wallet, assetCode: 'XLM', budget: '3' } });
    const at = ago(60_000);
    const event = await a.prisma.qrEvent.create({
      data: { projectId: project.id, eventType: 'DIRECT', poolSize: 1, startAt: at, endAt: at, redemptionEndsAt: new Date(Date.now() + DAY), redeemed: 1, amountAtomic: 30_000_000n, fundedAtomic: 30_000_000n, spentAtomic: 30_000_000n },
    });
    const pass = await a.prisma.claimPass.create({
      data: { projectId: project.id, email: 'guest@example.invalid', status: 'REDEEMED', expiresAt: new Date(Date.now() + DAY), redeemedAt: at, walletAddress: someone(), reservedAmount: '3', tokenHash: hex() },
    });
    const job = await a.prisma.outbox.create({
      data: { type: 'QR_PAYOUT', payload: { sponsorType: 'GIFT', projectId: project.id, eventId: event.id, claimId: pass.id, recipient: someone(), amount: '3', amountAtomic: '30000000', assetCode: 'XLM' } },
    });
    const { confirmPayout } = await import('../lib/payout-reconcile.js');
    const txHash = hex();
    expect((await Promise.all([a, b].map((api) => confirmPayout(api.prisma, job, txHash)))).sort()).toEqual([false, true]);
    expect(await confirmPayout(a.prisma, job, txHash)).toBe(false);

    const [first] = (await bellOf(a, wallet)).recentNotifications;
    const { confirmedAt } = await a.prisma.outbox.findUniqueOrThrow({ where: { id: job.id } });
    expect([first.title, first.timestamp]).toEqual(['Holo Blue unlocked', confirmedAt!.getTime()]);
    await request(a.app).post('/api/notifications/' + first.id + '/read').set(as(wallet)).expect(200);

    const restarted = await apiProcess();
    await payout(project.id, new Date());
    expect((await readPoints(restarted, wallet).expect(200)).body.auraPoints).toBe(20);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + DAY });
    for (const api of [restarted, a, b]) {
      expect(await bellOf(api, wallet)).toMatchObject({ totalUnread: 0, recentNotifications: [{ id: first.id, title: 'Holo Blue unlocked', read: true }] });
    }
    expect(await rows(wallet)).toHaveLength(1);
  });
});
