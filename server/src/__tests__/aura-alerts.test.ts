/**
 * The bell's alert for a design that Aura Points unlocked. That there is only ever one is the database's to keep:
 * aura-alerts.db.test.ts. Here: an alert that cannot be made never costs anyone their bell, and what is asked for.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';

vi.hoisted(() => {
  process.env.JWT_SECRET = 'aura-alerts-test-secret';
});
vi.mock('../db/client.js', async () => {
  const { createMemoryDb } = await import('./helpers/memory-db.js');
  return { prisma: createMemoryDb() };
});

import { prisma } from '../db/client.js';
import { forgetAura } from '../lib/aura.js';
import { mintSession } from '../lib/jwt.js';
import notificationRoutes from '../routes/notifications.js';
import auraRoutes from '../routes/aura.js';
import type { MemoryDb } from './helpers/memory-db.js';

const db = prisma as unknown as MemoryDb;
const app = express().use(express.json()).use('/api/notifications', notificationRoutes).use('/api/aura', auraRoutes);
const OWNER = Keypair.random().publicKey();
const get = (path: string) => request(app).get(path).set({ Authorization: 'Bearer ' + mintSession(OWNER) });

/** What the database would answer about this wallet's confirmed gifts. */
let gifts: Date[];
beforeEach(() => {
  db.reset();
  forgetAura();
  vi.restoreAllMocks();
  gifts = [];
  vi.spyOn(db, '$queryRaw').mockImplementation(async (sql) => (sql.join('?').includes('COUNT(*)') ? [{ delivered: BigInt(gifts.length) }] : gifts.map((confirmedAt) => ({ confirmedAt }))));
  db.notification.seed({ walletAddress: OWNER, type: 'SYSTEM', title: 'Yours', message: 'for the owner' });
});
const titles = async () => (await get('/api/notifications').expect(200)).body.data.recentNotifications.map((n: { title: string }) => n.title);

describe('the alert for an unlocked design', () => {
  it('appears when the points reach a threshold, and not before', async () => {
    expect(await titles()).toEqual(['Yours']);
    gifts = [new Date(Date.now() - 60_000)];
    forgetAura();
    expect(await titles()).toEqual(['Yours', 'Holo Blue unlocked']);
    expect(await titles()).toEqual(['Yours', 'Holo Blue unlocked']);
  });

  it('is there at the first look after the payment, though the points were counted a moment before; they agree with it', async () => {
    expect((await get('/api/aura').expect(200)).body.auraPoints).toBe(0);
    expect(await titles()).toEqual(['Yours']);
    gifts = [new Date(Date.now() - 1_000)]; // confirmed by the worker, another process
    expect(await titles()).toEqual(['Yours', 'Holo Blue unlocked']);
    expect((await get('/api/aura').expect(200)).body.auraPoints).toBe(10);
  });

  it.each([
    ['the points cannot be counted', () => vi.spyOn(db, '$queryRaw').mockRejectedValue(new Error('no answer'))],
    ['the alert cannot be stored', () => vi.spyOn(db.notification, 'createMany').mockRejectedValue(new Error('no answer'))],
  ])('when %s, the bell answers all the same and the log names nobody', async (_what, breaks) => {
    gifts = [new Date()];
    breaks();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bell = await get('/api/notifications').expect(200);
    expect(bell.body.data).toMatchObject({ totalUnread: 1, recentNotifications: [{ title: 'Yours' }] });
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain(OWNER.slice(0, 8));
  });

  it('is not made by a read of the points, which stays what it was', async () => {
    gifts = [new Date()];
    vi.spyOn(db.notification, 'createMany').mockRejectedValue(new Error('no answer'));
    expect((await get('/api/aura').expect(200)).body).toMatchObject({ auraPoints: 10, giftsDelivered: 1 });
    expect(db.notification.rows()).toHaveLength(1);
  });
});
