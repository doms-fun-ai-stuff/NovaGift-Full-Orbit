import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';

vi.hoisted(() => {
  process.env.JWT_SECRET = 'notifications-test-secret';
});

vi.mock('../db/client.js', async () => {
  const { createMemoryDb } = await import('./helpers/memory-db.js');
  return { prisma: createMemoryDb() };
});

import { prisma } from '../db/client.js';
import { mintSession } from '../lib/jwt.js';
import notificationRoutes, { olderNotificationRoutes } from '../routes/notifications.js';
import type { MemoryDb } from './helpers/memory-db.js';

const db = prisma as unknown as MemoryDb;
const app = express().use(express.json()).use('/api/notifications', notificationRoutes, olderNotificationRoutes);
const OWNER = Keypair.random().publicKey();
const OTHER = Keypair.random().publicKey();
const as = (wallet: string) => ({ Authorization: 'Bearer ' + mintSession(wallet) });

let ownersNote: string;
let othersNote: string;

beforeEach(() => {
  db.reset();
  ownersNote = db.notification.seed({ walletAddress: OWNER, type: 'SYSTEM', title: 'Yours', message: 'for the owner' }).id;
  othersNote = db.notification.seed({ walletAddress: OTHER, type: 'SYSTEM', title: 'Theirs', message: 'for someone else' }).id;
});

describe('notifications API', () => {
  it('refuses every route without a session', async () => {
    const responses = await Promise.all([
      request(app).get('/api/notifications'),
      request(app).get('/api/notifications/' + OWNER),
      request(app).post('/api/notifications/' + ownersNote + '/read').send({ walletAddress: OWNER }),
      request(app).post('/api/notifications/mark-all-read').send({ walletAddress: OWNER }),
    ]);
    expect(responses.map((r) => r.status)).toEqual([401, 401, 401, 401]);
    expect(db.notification.rows().every((n) => n.read === false)).toBe(true);
  });

  it("returns only the signed-in wallet's notifications", async () => {
    for (const path of ['/api/notifications', '/api/notifications/' + OWNER]) {
      const res = await request(app).get(path).set(as(OWNER));
      expect(res.status).toBe(200);
      expect(res.body.data.recentNotifications.map((n: { title: string }) => n.title)).toEqual(['Yours']);
      expect(res.body.data.totalUnread).toBe(1);
    }
  });

  it("refuses to read another wallet's notifications", async () => {
    const res = await request(app).get('/api/notifications/' + OTHER).set(as(OWNER));
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ ok: false, error: 'forbidden', message: 'You can only read your own notifications.' });
  });

  it("cannot mark another wallet's notifications read, whatever the body says", async () => {
    const one = await request(app).post('/api/notifications/' + othersNote + '/read').set(as(OWNER)).send({ walletAddress: OTHER });
    expect(one.status).toBe(404);
    const all = await request(app).post('/api/notifications/mark-all-read').set(as(OWNER)).send({ walletAddress: OTHER });
    expect(all.body.data.updatedCount).toBe(1);
    expect(db.notification.rows().find((n) => n.id === othersNote)?.read).toBe(false);
    expect(db.notification.rows().find((n) => n.id === ownersNote)?.read).toBe(true);
  });

  it('marks its own notification read', async () => {
    const res = await request(app).post('/api/notifications/' + ownersNote + '/read').set(as(OWNER));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: ownersNote, read: true });
  });

  it('answers 400 for a bad page', async () => {
    const res = await request(app).get('/api/notifications?limit=500').set(as(OWNER));
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: 'invalid_query', message: expect.any(String) });
  });
});

describe('revision 2 notification pages', () => {
  it.each([6, 21])('finds thank-you number %i among tied times and unrelated notices', async position => {
    const at = new Date(Date.now() - 1_000);
    for (let i = 1; i <= 21; i++) {
      db.notification.seed({ id: 'n' + String(i).padStart(2, '0'), walletAddress: OWNER, type: 'THANK_YOU', thankYou: { claimPassId: 'p' + i }, createdAt: at });
    }
    db.notification.seed({ id: 'foreign', walletAddress: OTHER, type: 'THANK_YOU', thankYou: { claimPassId: 'other' } });
    const page = (offset: number) => request(app).get('/api/notifications')
      .query({ type: 'thank_you', limit: 5, offset }).set(as(OWNER)).expect(200);
    const result = (await page(position - 1)).body.data;
    expect(result.totalUnread).toBe(22);
    expect(result.recentNotifications[0]).toMatchObject({
      type: 'thank_you', id: 'n' + String(22 - position).padStart(2, '0'),
    });
    expect((await page(21)).body.data.recentNotifications).toEqual([]);
    const mixed = await request(app).get('/api/notifications').set(as(OWNER)).expect(200);
    expect(mixed.body.data.recentNotifications.slice(0, 2).map((item: {id: string}) => item.id)).toEqual([ownersNote, 'n21']);
  });

  it('T2 excludes purged replies before paging and counting on both bell routes', async () => {
    const row = { walletAddress: OWNER, type: 'THANK_YOU' };
    db.notification.seed({ ...row, id: 'gone', thankYou: null, createdAt: new Date(Date.now() + 10_000) });
    db.notification.seed({ ...row, id: 'live', thankYou: { claimPassId: 'p' }, createdAt: new Date(Date.now() + 5_000) });
    db.notification.seed({ ...row, id: 'old', read: true, thankYou: null });
    for (const path of ['/api/notifications', '/api/notifications/' + OWNER]) {
      for (const filter of ['', '&type=thank_you']) {
        const page = await request(app).get(path + '?limit=1' + filter).set(as(OWNER)).expect(200);
        expect(page.body.data.recentNotifications.map((n: {id: string}) => n.id)).toEqual(['live']);
        expect(page.body.data.totalUnread).toBe(2);
        const next = await request(app).get(path + '?offset=1' + filter).set(as(OWNER)).expect(200);
        expect(next.body.data.recentNotifications.map((n: {id: string}) => n.id)).toEqual(filter ? [] : [ownersNote]);
      }
    }
    expect(db.notification.rows()).toHaveLength(5);
  });

  it('rejects a mistyped filter instead of silently showing unrelated notices', async () => {
    const response = await request(app).get('/api/notifications').query({ type: 'thank_yuo' }).set(as(OWNER));
    expect([response.status, response.body.error]).toEqual([400, 'invalid_query']);
  });
});

it.each(['single', 'all'])('R2 hidden replies stay unread on %s read, including repeats', async route => {
  const row = { walletAddress: OWNER, type: 'THANK_YOU' };
  db.notification.seed({ ...row, id: 'gone', thankYou: null });
  db.notification.seed({ ...row, id: 'live', thankYou: { claimPassId: 'p' } });
  const mark = () => request(app).post('/api/notifications/' + (route === 'all' ? 'mark-all-read' : 'gone/read')).set(as(OWNER));
  const first = await mark();
  const repeat = await mark();
  if (route === 'all') expect([first.body.data.updatedCount, repeat.body.data.updatedCount]).toEqual([2, 0]);
  else expect([first.status, repeat.status]).toEqual([404, 404]);
  expect(db.notification.rows().find(n => n.id === 'gone')?.read).toBe(false);
});
