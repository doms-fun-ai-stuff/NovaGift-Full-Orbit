/**
 * Aura Points: what a host earns for gifts that actually reach someone.
 *
 * Points are derived on read, never stored: a gift counts once its payout is
 * CONFIRMED on Stellar and it came from one of the wallet's Studio projects (a
 * QR ticket, a Save My Spot pass or a STANDARD project gift). Queued and failed
 * payouts count nothing, refunds count nothing, a payout to the project
 * owner's own wallet counts nothing (gifts to yourself would farm points), and
 * nothing counts at claim time. With no stored counter there is nothing to drift or edit. Reads are
 * cached per wallet for up to AURA_CACHE_MS; a confirmation in this process, or
 * showing the wallet one that another process made, clears the cache.
 */
import { prisma } from '../db/client.js';
import { SKIN_IDS, minAuraPoints } from '../config/skins.js';
import { selectedSkins, type Presentation, type SkinId } from '../shared/presentation.js';
import type { Db } from './funding.js';
import { onPayoutConfirmed } from './payout-reconcile.js';
import { TtlCache } from './ttl-cache.js';

export const AURA_POINTS_PER_GIFT = 10;
const AURA_CACHE_MS = 15_000;
// Payout kinds that are gifts. A REFUND returns the host's own money and earns nothing.
const EARNING_KINDS = ['QR_EVENT', 'CLAIM_PASS', 'GIFT'];

export interface Aura {
  wallet: string;
  auraPoints: number;
  giftsDelivered: number;
  pointsPerGift: number;
  skins: Array<{ id: SkinId; minAuraPoints: number; unlocked: boolean }>;
  nextUnlock: { skinId: SkinId; minAuraPoints: number; pointsToGo: number } | null;
}

/** Gift payouts confirmed on Stellar from projects this wallet owns, to anyone but the owner's own wallet. */
export async function countDeliveredGifts(db: Db, wallet: string): Promise<number> {
  const rows = await db.$queryRaw<Array<{ delivered: bigint }>>`
    SELECT COUNT(*)::bigint AS "delivered"
    FROM "Outbox" o
    JOIN "Project" p ON p."id" = o."payload"->>'projectId'
    WHERE p."ownerWallet" = ${wallet}
      AND o."type" = 'QR_PAYOUT'
      AND o."confirmedAt" IS NOT NULL
      AND o."payload"->>'sponsorType' = ANY(${EARNING_KINDS})
      AND (o."payload"->>'recipient') IS DISTINCT FROM p."ownerWallet"`;
  return Number(rows[0]?.delivered ?? 0n);
}

/** When each of those gifts was confirmed, the first `limit` of them, oldest first: the same rule as the count above. */
export async function deliveredGiftTimes(db: Db, wallet: string, limit: number): Promise<Date[]> {
  const rows = await db.$queryRaw<Array<{ confirmedAt: Date }>>`
    SELECT o."confirmedAt"
    FROM "Outbox" o
    JOIN "Project" p ON p."id" = o."payload"->>'projectId'
    WHERE p."ownerWallet" = ${wallet}
      AND o."type" = 'QR_PAYOUT'
      AND o."confirmedAt" IS NOT NULL
      AND o."payload"->>'sponsorType' = ANY(${EARNING_KINDS})
      AND (o."payload"->>'recipient') IS DISTINCT FROM p."ownerWallet"
    ORDER BY o."confirmedAt", o."id"
    LIMIT ${limit}`;
  return rows.map((row) => row.confirmedAt);
}

/** The Aura view for a number of delivered gifts (pure, so the thresholds can be tested exhaustively). */
export function auraFromGifts(wallet: string, giftsDelivered: number): Aura {
  const auraPoints = giftsDelivered * AURA_POINTS_PER_GIFT;
  const skins = SKIN_IDS.map((id) => ({ id, minAuraPoints: minAuraPoints(id), unlocked: auraPoints >= minAuraPoints(id) }));
  const next = skins
    .filter((skin) => !skin.unlocked)
    .reduce<(typeof skins)[number] | null>((best, skin) => (!best || skin.minAuraPoints < best.minAuraPoints ? skin : best), null);
  return {
    wallet,
    auraPoints,
    giftsDelivered,
    pointsPerGift: AURA_POINTS_PER_GIFT,
    skins,
    nextUnlock: next ? { skinId: next.id, minAuraPoints: next.minAuraPoints, pointsToGo: next.minAuraPoints - auraPoints } : null,
  };
}

const cache = new TtlCache<string, Aura>(AURA_CACHE_MS, 5_000);

/** Forgets every cached Aura view; runs whenever this process confirms a payout. */
export function forgetAura(): void {
  cache.clear();
}
onPayoutConfirmed(forgetAura);

/**
 * This wallet is being shown when its payouts were confirmed. The worker that confirms them is another process and
 * clears no cache here, so a view that may have been counted before the newest of them is forgotten, and the next read
 * of the points agrees with what the page says is paid. Older payouts are in every view still kept (twice its life, as
 * two machines' clocks may differ a little), so looking at them costs no new count.
 */
export function forgetAuraBefore(wallet: string, confirmed: Array<Date | null>): void {
  const since = Date.now() - 2 * AURA_CACHE_MS;
  if (confirmed.some((at) => at !== null && at.getTime() > since)) cache.delete(wallet);
}

/** The wallet's Aura view, counted now; it is also what the next AURA_CACHE_MS of loadAura answer. */
export async function countAura(wallet: string, db: Db = prisma): Promise<Aura> {
  const aura = auraFromGifts(wallet, await countDeliveredGifts(db, wallet));
  cache.set(wallet, aura);
  return aura;
}

/** The wallet's Aura view, at most AURA_CACHE_MS old. */
export async function loadAura(wallet: string, db: Db = prisma): Promise<Aura> {
  return cache.get(wallet) ?? countAura(wallet, db);
}

export interface SkinLock {
  skinId: SkinId;
  minAuraPoints: number;
  auraPoints: number;
}

/**
 * The first skin in a chosen presentation that the wallet has not unlocked, or
 * null when every chosen skin is free or unlocked. Free skins need no lookup; a
 * project without an owner wallet has no Aura Points. A kept view may let a skin
 * through but never refuses one: a payment may have been confirmed since, by the
 * worker, so what it calls locked is decided on a count made now.
 */
export async function lockedSkin(wallet: string | null, presentation?: Presentation): Promise<SkinLock | null> {
  if (!presentation) return null;
  const gated = selectedSkins(presentation).filter((id) => minAuraPoints(id) > 0);
  if (gated.length === 0) return null;
  const lockAt = (auraPoints: number): SkinLock | null => {
    const locked = gated.find((id) => auraPoints < minAuraPoints(id));
    return locked ? { skinId: locked, minAuraPoints: minAuraPoints(locked), auraPoints } : null;
  };
  if (!wallet) return lockAt(0);
  const kept = cache.get(wallet);
  if (kept && !lockAt(kept.auraPoints)) return null;
  return lockAt((await countAura(wallet)).auraPoints);
}

/** The 403 body for a locked skin. */
export function skinLockedBody(lock: SkinLock) {
  return {
    error: 'skin_locked' as const,
    message: `This skin unlocks at ${lock.minAuraPoints} Aura Points; the project owner has ${lock.auraPoints}.`,
    ...lock,
  };
}
