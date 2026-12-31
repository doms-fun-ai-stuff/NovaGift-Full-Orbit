import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

// POST /api/gift refuses a finish the sender has not unlocked with Aura Points,
// and says which skin, what it needs and what the sender has.
const db = vi.hoisted(() => ({
  wallet: { findFirst: vi.fn() },
  $queryRaw: vi.fn(), // delivered gifts behind the sender's Aura Points
}));
vi.mock('../db/client.js', () => ({ prisma: db }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, _res: unknown, next: () => void) => {
    req.auth = { wallet: 'GSENDER' };
    req.wallet = { publicKey: 'GSENDER' };
    next();
  },
}));
vi.mock('../middleware/rate-limit.js', () => ({ rateLimitGiftByMethod: (_req: unknown, _res: unknown, next: () => void) => next() }));
const gifts = vi.hoisted(() => ({ createGift: vi.fn() }));
vi.mock('../services/gift.js', () => ({ giftService: gifts, GiftMode: {}, AssetCode: {} }));

import giftRoutes from '../routes/gift.js';
import { forgetAura } from '../lib/aura.js';

const app = express().use(express.json()).use('/api/gift', giftRoutes);
const gift = (skin: string) => ({
  mode: 'SINGLE',
  recipients: ['guest@example.com'],
  amountAtomic: '10000000',
  assetCode: 'XLM',
  expiryTs: Math.floor(Date.now() / 1000) + 3600,
  presentation: { version: 1, assetVersion: 1, skin, reveal: 'instant', celebration: 'none' },
});

beforeEach(() => {
  vi.clearAllMocks();
  forgetAura();
  db.wallet.findFirst.mockResolvedValue({ id: 'wallet-1', publicKey: 'GSENDER' });
});

describe('POST /api/gift skin lock', () => {
  it('names the locked skin, its threshold and the sender\'s Aura Points', async () => {
    db.$queryRaw.mockResolvedValue([{ delivered: 2n }]); // 20 Aura Points
    const response = await request(app).post('/api/gift').send(gift('cameo'));
    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      error: 'This wallet has not unlocked this finish.',
      skinId: 'cameo',
      minAuraPoints: 30,
      auraPoints: 20,
    });
    expect(gifts.createGift).not.toHaveBeenCalled();
  });
});
