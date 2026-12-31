/**
 * The points after the API has shown a sender that a gift is paid. The worker confirms payments in a process of its
 * own, so nothing there can clear this process's cached points: being asked for the payouts is how it finds out.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';

const db = vi.hoisted(() => ({ $queryRaw: vi.fn(), project: { findUnique: vi.fn() }, outbox: { findMany: vi.fn() } }));
vi.mock('../db/client.js', () => ({ prisma: db }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.auth = { wallet: req.headers.authorization };
    next();
  },
}));

import { forgetAura } from '../lib/aura.js';
import auraRoutes from '../routes/aura.js';
import outboxRoutes from '../routes/outbox.js';

const app = express().use('/api/aura', auraRoutes).use('/api/outbox', outboxRoutes);
const as = (wallet: string) => ({
  points: async () => (await request(app).get('/api/aura').set('Authorization', wallet).expect(200)).body.auraPoints as number,
  payouts: async () => (await request(app).get('/api/outbox/projects/p1/payouts').set('Authorization', wallet)).body.payouts?.map((p: { status: string }) => p.status),
});
const jules = as('GHOST');
/** What the worker has written: the gifts it confirmed, and the one payout of the project. */
const delivered = (n: number) => db.$queryRaw.mockResolvedValue([{ delivered: BigInt(n) }]);
const payout = (confirmedAt: Date | null) => db.outbox.findMany.mockResolvedValue([
  { id: 'o1', txXdr: null, txHash: 'ab', confirmedAt, failedAt: null, payload: { sponsorType: 'GIFT', projectId: 'p1', claimId: 'c1', recipient: 'GMAYA', amount: '1', assetCode: 'XLM' } },
]);
const counts = () => db.$queryRaw.mock.calls.length;

beforeEach(() => {
  vi.clearAllMocks();
  forgetAura();
  db.project.findUnique.mockResolvedValue({ ownerWallet: 'GHOST' });
});
afterEach(() => vi.useRealTimers());

it('counts the gift at the next read after its confirmed payout was shown, though the points were read a moment before', async () => {
  delivered(0);
  payout(null);
  expect([await jules.points(), await jules.payouts()]).toEqual([0, ['submitted']]);
  delivered(1); // the worker confirms it
  expect(await jules.points()).toBe(0); // read again too soon: the cached view, and nothing has said otherwise yet
  payout(new Date());
  expect(await jules.payouts()).toEqual(['confirmed']);
  expect(await jules.points()).toBe(10);
});

it('looking at payouts that are waiting, or were confirmed long ago, costs no new count', async () => {
  delivered(1);
  payout(new Date(Date.now() - 60 * 60_000));
  await jules.points();
  for (let i = 0; i < 5; i += 1) await jules.payouts();
  payout(null);
  await jules.payouts();
  await jules.points();
  expect(counts()).toBe(1);
});

it("nobody makes the server count another wallet's points again", async () => {
  delivered(0);
  payout(new Date());
  await jules.points();
  expect(await as('GOTHER').payouts()).toBeUndefined(); // refused: not their project
  await jules.points();
  expect(counts()).toBe(1);
});
