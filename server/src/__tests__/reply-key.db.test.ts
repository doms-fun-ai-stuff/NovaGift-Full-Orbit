import './setup';
import { createHash, randomBytes } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { Keypair } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mintSession } from '../lib/jwt.js';
import { raceBehindLock, waitForBlocked } from './helpers/db-race.js';

vi.mock('../config/env.js', () => ({ env: { QR_BASE_URL: 'http://localhost:5173' } })); // the reminder email builds its link from this
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../lib/funding.js', async (load) => ({
  ...await load<typeof import('../lib/funding.js')>(),
  loadFunding: async () => null, horizonGet: async () => ({}), distributionAddress: () => null, networkPassphrase: () => 'local simulation',
}));

let prisma: PrismaClient;
const app = express().use(express.json());
const hex = () => randomBytes(32).toString('hex');
const digest = (s: string) => createHash('sha256').update(s).digest('hex');

async function personalGift(firstReminder = false) {
  const ownerWallet = Keypair.random().publicKey();
  const original = hex(), reminder = hex(), wallet = Keypair.random().publicKey();
  const expiresAt = new Date(Date.now() + 3600000), startAt = new Date(Date.now() - (firstReminder ? 172800000 : 60000));
  const { id: projectId } = await prisma.project.create({
    data: {
      name: 'Personal', ownerWallet, kind: 'STANDARD', status: 'ACTIVE',
      budget: '3', assetCode: 'XLM',
      qrEvent: { create: {
        eventType: 'DIRECT', poolSize: 1, startAt, endAt: startAt, redemptionEndsAt: expiresAt,
        amountAtomic: 30_000_000n, fundedAtomic: 30_000_000n, graceMinutes: 0,
      } },
    },
  });
  const email = 'guest@example.invalid';
  const { id } = await prisma.claimPass.create({
    data: {
      projectId, email, reservedAmount: '3', expiresAt, tokenHash: digest(original),
      tokens: firstReminder ? undefined : { create: { purpose: 'REMINDER', tokenHash: digest(reminder), expiresAt } },
    },
  });
  await prisma.recipient.create({
    data: { projectId, email, claimPassId: id, name: 'Guest', amount: '3', assetCode: 'XLM', channel: 'EMAIL', status: 'ISSUED' },
  });
  const redeem = (token: string) => request(app).post('/api/qr/passes/' + token + '/redeem').send({ wallet });
  const state = () => prisma.claimPass.findUniqueOrThrow({
    where: { id }, select: { replyKeyHash: true, status: true, tokens: { select: { usedAt: true } },
      recipient: { select: { status: true } }, project: { select: { qrEvent: { select: { redeemed: true, spentAtomic: true } } } } },
  });
  return { id, ownerWallet, projectId, original, reminder, redeem, state, dedupeKey: 'qr_payout:' + id };
}

describe.skipIf(process.env.RUN_DB_TESTS !== 'true')('one reply key per personal redemption on PostgreSQL', () => {
  beforeAll(async () => {
    vi.stubEnv('JWT_SECRET', hex());
    ({ prisma } = await import('../db/client.js'));
    app.use('/api/qr', (await import('../routes/qr.js')).default);
    app.use('/api/thanks', (await import('../routes/thanks.js')).default);
    app.use('/api/notifications', (await import('../routes/notifications.js')).default);
    app.use('/api/outbox', (await import('../routes/outbox.js')).default);
  });
  afterAll(async () => { vi.unstubAllEnvs(); await prisma?.$disconnect(); });

  it('R2 first last-day reminder creation overlaps personal gift redemption', async () => {
    const f = await personalGift(true);
    const appTransaction = prisma.$transaction;
    const { PrismaClient } = await import('@prisma/client');
    const scheduler = new PrismaClient();
    let redemption: Promise<request.Response> | undefined;
    // The app already imported its client. Only the newly imported reminder job
    // uses this second connection. Never spy on Prisma's computed delegate properties.
    const reminderClient = {
      claimPass: {
        findMany: (args: Prisma.ClaimPassFindManyArgs) => scheduler.claimPass.findMany({
          ...args, where: { AND: [{ id: f.id }, args.where ?? {}] },
        }),
      },
      $transaction: (run: (tx: Prisma.TransactionClient) => Promise<boolean>) => scheduler.$transaction(async tx => {
        const token = tx.claimPassToken;
        const create = async (args: Prisma.ClaimPassTokenCreateArgs) => {
          const inserted = await token.create(args);
          redemption = Promise.resolve(f.redeem(f.original).timeout({ deadline: 10000 }));
          // Old order blocks on the pass, new order blocks on the event. Releasing
          // this barrier lets the reminder stamp its event and exposes any cycle.
          await waitForBlocked(tx, 1);
          return inserted;
        };
        return run(new Proxy(tx, {
          get: (client, name) => name === 'claimPassToken' ? { create } : Reflect.get(client, name),
        }));
      }, { timeout: 10000 }),
    };
    vi.doMock('../db/client.js', () => ({ prisma: reminderClient }));
    try {
      const { runClaimPassReminders } = await import('../jobs/claimpass-reminders.js');
      expect((await runClaimPassReminders()).lastDay).toBe(1);
      const result = await redemption;
      expect(result?.status).toBe(200);
      const pass = await f.state();
      expect(pass.replyKeyHash === digest(result!.body.replyKey)).toBe(true);
      expect([pass.status, pass.tokens.length, pass.project.qrEvent?.redeemed]).toEqual(['REDEEMED', 1, 1]);
      expect(await prisma.outbox.count({ where: { dedupeKey: { in: [
        f.dedupeKey, 'claimpass_reminder:last_day:' + f.id,
      ] } } })).toBe(2);
    } finally {
      vi.doUnmock('../db/client.js');
      await Promise.allSettled([redemption, scheduler.$disconnect()]);
    }
    expect(prisma.$transaction).toBe(appTransaction);
    expect(typeof prisma.claimPass.findMany).toBe('function');
  }, 15000);

  it('issues only the winning key across overlapping original and reminder collections', async () => {
    const f = await personalGift();
    const results = await raceBehindLock('QrEvent', () => [f.redeem(f.original), f.redeem(f.reminder)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 400]);
    expect(results.filter(r => 'replyKey' in r.body).length).toBe(1);
    const key = results.find(r => r.status === 200)!.body.replyKey;
    const pass = await f.state();
    expect(pass.replyKeyHash === digest(key)).toBe(true);
    expect(pass.tokens[0].usedAt !== null).toBe(results[1].status === 200);
    const job = await prisma.outbox.findUniqueOrThrow({ where: { dedupeKey: f.dedupeKey } });
    expect(JSON.stringify(job.payload).includes(key)).toBe(false);
    const { confirmPayout } = await import('../lib/payout-reconcile.js');
    expect(await confirmPayout(prisma, job, hex())).toBe(true);
    const path = '/api/thanks/gifts/' + job.id;
    await request(app).get(path).set('Authorization', 'GiftReply ' + key).expect(200);
    const text = 'Wonderful surprise';
    const created = await request(app).post(path).set('Authorization', 'GiftReply ' + key).send({ text }).expect(200);
    expect(created.body).toEqual({ created: true, senderName: null, reply: { createdAt: expect.any(String) } });
    const session = { Authorization: 'Bearer ' + mintSession(f.ownerWallet) };
    const project = await request(app).get('/api/qr/projects/' + f.projectId).set(session).expect(200);
    const payouts = await request(app).get('/api/outbox/projects/' + f.projectId + '/payouts').set(session).expect(200);
    const list = await request(app).get('/api/notifications').set(session).expect(200);
    const [item] = list.body.data.recentNotifications;
    const detail = await request(app).post('/api/thanks/notifications/' + item.id + '/open').set(session).send({}).expect(200);
    expect(detail.body.text).toBe(text);
    for (const response of [created, project, payouts, list, detail]) {
      expect(response.text.includes(key) || response.text.includes(digest(key))).toBe(false);
      if (response !== detail) expect(response.text.includes(text)).toBe(false);
    }
    for (const token of [f.original, f.reminder]) {
      const receipt = await request(app).get('/api/qr/passes/' + token).expect(200);
      expect(receipt.text.includes(key) || receipt.text.includes(digest(key)) || receipt.text.includes(text)).toBe(false);
      await request(app).get(path).set('Authorization', 'ClaimPass ' + token).expect(401);
      await request(app).post(path).set('Authorization', 'GiftReply ' + token).send({ text: 'Thanks' }).expect(401);
    }
  }, 15000);

  it('rolls the digest back with the pass and reminder if the outbox insert fails', async () => {
    const f = await personalGift();
    const blocker = await prisma.outbox.create({ data: { type: 'TEST', payload: {}, dedupeKey: f.dedupeKey } });
    await f.redeem(f.reminder).expect(500);
    expect(await f.state()).toEqual({
      replyKeyHash: null, tokens: [{ usedAt: null }], status: 'ISSUED', recipient: { status: 'ISSUED' },
      project: { qrEvent: { redeemed: 0, spentAtomic: 0n } },
    });
    await prisma.outbox.delete({ where: { id: blocker.id } });
    const result = await f.redeem(f.reminder).expect(200);
    expect((await f.state()).replyKeyHash === digest(result.body.replyKey)).toBe(true);
    const retry = await f.redeem(f.original).expect(400);
    expect('replyKey' in retry.body).toBe(false);
  });
});
