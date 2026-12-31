/**
 * Aura Points: the catalogue's one source of thresholds, the derivation query,
 * the thresholds and next unlock, the per-wallet cache, the lock check and
 * GET /api/aura.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';

const db = vi.hoisted(() => ({ $queryRaw: vi.fn() }));
vi.mock('../db/client.js', () => ({ prisma: db }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (req.headers.authorization !== 'Bearer host-token') return res.status(401).json({ error: 'missing_token' });
    req.auth = { wallet: 'GHOST' };
    next();
  },
}));

import { SKIN_IDS, SKIN_THRESHOLDS } from '../config/skins.js';
import { skinIds, type SkinId } from '../shared/presentation.js';
import { auraFromGifts, countDeliveredGifts, forgetAura, loadAura, lockedSkin } from '../lib/aura.js';
import auraRoutes from '../routes/aura.js';

const delivered = (n: number) => db.$queryRaw.mockResolvedValue([{ delivered: BigInt(n) }]);
const design = (skin: SkinId, inside?: SkinId) => ({
  version: 1 as const,
  assetVersion: 1 as const,
  skin,
  ...(inside ? { inside } : {}),
  reveal: 'instant' as const,
  celebration: 'none' as const,
});

beforeEach(() => {
  vi.clearAllMocks();
  forgetAura();
});
afterEach(() => vi.useRealTimers());

describe('skin catalogue', () => {
  it('has exactly one threshold per skin id the presentation schema accepts', () => {
    expect(Object.keys(SKIN_THRESHOLDS).sort()).toEqual([...skinIds].sort());
    expect(SKIN_IDS).toEqual(skinIds);
  });

  it('keeps the earlier order of difficulty: free stays free, n sends is n gifts, XLM volume is rarest', () => {
    // The unlock rules from before Aura Points, frozen here: the shared module no longer carries them.
    const formerRules: Partial<Record<SkinId, { minSends?: number; minXlmStroops?: number }>> = {
      holoBlue: { minSends: 1 },
      cameo: { minSends: 3 },
      emerald: { minSends: 5 },
      sunset: { minSends: 5 },
      starlight: { minSends: 7 },
      auroraUnique: { minSends: 10 },
      solarFlare: { minXlmStroops: 200 * 10_000_000 },
      lumenBeam: { minXlmStroops: 500 * 10_000_000 },
      obsidian: { minXlmStroops: 1000 * 10_000_000 },
    };
    const rule = (id: SkinId) => formerRules[id] ?? {};
    const sendTier = skinIds.filter((id) => rule(id).minSends);
    const volumeTier = skinIds.filter((id) => rule(id).minXlmStroops);
    for (const id of skinIds.filter((id) => !rule(id).minSends && !rule(id).minXlmStroops)) {
      expect(SKIN_THRESHOLDS[id]).toBe(0);
    }
    for (const id of sendTier) expect(SKIN_THRESHOLDS[id]).toBe(rule(id).minSends! * 10);
    const byVolume = [...volumeTier].sort((a, b) => rule(a).minXlmStroops! - rule(b).minXlmStroops!);
    const thresholds = byVolume.map((id) => SKIN_THRESHOLDS[id]);
    expect(thresholds).toEqual([...thresholds].sort((a, b) => a - b));
    expect(Math.min(...thresholds)).toBeGreaterThan(Math.max(...sendTier.map((id) => SKIN_THRESHOLDS[id])));
  });
});

describe('deriving Aura Points', () => {
  it('counts only confirmed gift payouts from projects the wallet owns', async () => {
    delivered(3);
    expect(await countDeliveredGifts(db as any, 'GHOST')).toBe(3);
    const [sql, ...values] = db.$queryRaw.mock.calls[0];
    const text = sql.join('?');
    expect(text).toContain('p."ownerWallet" = ?');
    expect(text).toContain('o."confirmedAt" IS NOT NULL');
    expect(text).toContain("o.\"type\" = 'QR_PAYOUT'");
    // A payout to the owner's own wallet earns nothing (finding 6).
    expect(text).toContain(`(o."payload"->>'recipient') IS DISTINCT FROM p."ownerWallet"`);
    expect(values).toEqual(['GHOST', ['QR_EVENT', 'CLAIM_PASS', 'GIFT']]); // never REFUND
  });

  it.each([
    [0, 0, 'holoBlue', 10, 10],
    [1, 10, 'cameo', 30, 20],
    [3, 30, 'emerald', 50, 20],
    [5, 50, 'starlight', 70, 20],
    [10, 100, 'solarFlare', 250, 150],
    [24, 240, 'solarFlare', 250, 10],
    [25, 250, 'lumenBeam', 500, 250],
    [49, 490, 'lumenBeam', 500, 10],
    [50, 500, 'obsidian', 1000, 500],
    [99, 990, 'obsidian', 1000, 10],
  ])('%i delivered gifts: %i AP, next %s at %i (%i to go)', (gifts, points, skinId, min, toGo) => {
    const aura = auraFromGifts('GHOST', gifts);
    expect([aura.auraPoints, aura.giftsDelivered, aura.pointsPerGift]).toEqual([points, gifts, 10]);
    expect(aura.nextUnlock).toEqual({ skinId, minAuraPoints: min, pointsToGo: toGo });
    for (const skin of aura.skins) expect(skin.unlocked).toBe(points >= skin.minAuraPoints);
  });

  it('has nothing left to unlock at 1000 AP', () => {
    const aura = auraFromGifts('GHOST', 100);
    expect(aura.nextUnlock).toBeNull();
    expect(aura.skins.every((skin) => skin.unlocked)).toBe(true);
  });

  it('caches per wallet for 15 seconds and forgets on confirmation', async () => {
    vi.useFakeTimers();
    delivered(1);
    await loadAura('GHOST');
    delivered(2);
    expect((await loadAura('GHOST')).giftsDelivered).toBe(1);
    expect((await loadAura('GOTHER')).giftsDelivered).toBe(2);
    vi.advanceTimersByTime(15_001);
    expect((await loadAura('GHOST')).giftsDelivered).toBe(2);
    delivered(4);
    forgetAura();
    expect((await loadAura('GHOST')).giftsDelivered).toBe(4);
  });
});

describe('lockedSkin', () => {
  it('lets free skins and no presentation through without reading anything', async () => {
    expect(await lockedSkin('GHOST', undefined)).toBeNull();
    expect(await lockedSkin(null, design('coral', 'silver'))).toBeNull();
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it('names the first locked skin, the inside finish included', async () => {
    delivered(1); // 10 AP
    expect(await lockedSkin('GHOST', design('holoBlue'))).toBeNull();
    expect(await lockedSkin('GHOST', design('holoBlue', 'cameo'))).toEqual({ skinId: 'cameo', minAuraPoints: 30, auraPoints: 10 });
    expect(await lockedSkin(null, design('holoBlue'))).toEqual({ skinId: 'holoBlue', minAuraPoints: 10, auraPoints: 0 });
  });

  it('counts again before it refuses, so a gift the worker has confirmed since the points were read opens its design', async () => {
    delivered(0);
    await loadAura('GHOST');
    delivered(1); // confirmed by another process: nothing here was told
    expect(await lockedSkin('GHOST', design('holoBlue'))).toBeNull();
    expect((await loadAura('GHOST')).auraPoints).toBe(10); // and the points say so from then on
    expect(db.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('refuses on one count made now, and counts nothing for a design the kept points allow', async () => {
    delivered(1);
    await loadAura('GHOST');
    expect(await lockedSkin('GHOST', design('holoBlue'))).toBeNull();
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    delivered(2);
    expect(await lockedSkin('GHOST', design('cameo'))).toEqual({ skinId: 'cameo', minAuraPoints: 30, auraPoints: 20 });
    expect(db.$queryRaw).toHaveBeenCalledTimes(2);
    forgetAura();
    expect(await lockedSkin('GHOST', design('cameo'))).toMatchObject({ auraPoints: 20 });
    expect(db.$queryRaw).toHaveBeenCalledTimes(3); // nothing kept: counted once, not twice
  });
});

describe('GET /api/aura', () => {
  const app = express().use('/api/aura', auraRoutes);

  it('needs a session', async () => {
    expect((await request(app).get('/api/aura')).status).toBe(401);
  });

  it('answers the contract shape for the signed-in wallet', async () => {
    delivered(1);
    const res = await request(app).get('/api/aura').set('Authorization', 'Bearer host-token');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(Object.keys(res.body).sort()).toEqual(['auraPoints', 'giftsDelivered', 'nextUnlock', 'pointsPerGift', 'skins', 'wallet']);
    expect(res.body).toMatchObject({ wallet: 'GHOST', auraPoints: 10, giftsDelivered: 1, pointsPerGift: 10 });
    expect(res.body.skins).toHaveLength(skinIds.length);
    expect(res.body.skins[0]).toEqual({ id: skinIds[0], minAuraPoints: 0, unlocked: true });
    expect(res.body.nextUnlock).toEqual({ skinId: 'cameo', minAuraPoints: 30, pointsToGo: 20 });
  });
});
