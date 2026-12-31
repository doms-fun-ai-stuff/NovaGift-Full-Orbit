/**
 * The bell's alert that Aura Points unlocked a design: one for each wallet and design, for ever.
 *
 * It is derived when the bell is read, like the points themselves: confirming a payment stores nothing for it and
 * cannot fail because of it. A design whose threshold the wallet has reached and that has no alert yet gets one. The
 * alert's id is made from the wallet and the design, so the table's primary key admits a single one, whoever reads at
 * the same moment (another tab, another API process, a retry, a restart). It carries the time of the payment that
 * crossed the threshold, not of the first look, and names the design and its threshold only: no recipient, amount,
 * project or address.
 */
import { createHash } from 'node:crypto';
import { NotificationType } from '../db/prisma-exports.js';
import { prisma } from '../db/client.js';
import { SKIN_NAMES } from '../config/skins.js';
import type { SkinId } from '../shared/presentation.js';
import { AURA_POINTS_PER_GIFT, countAura, deliveredGiftTimes } from './aura.js';

/** A hash, not the wallet itself: the id is part of an address (POST /api/notifications/:id/read). */
const alertId = (wallet: string, skin: SkinId) => 'unlock-' + createHash('sha256').update(`${wallet}:${skin}`).digest('hex').slice(0, 40);

/**
 * Adds the alerts this wallet has earned and does not have yet. It counts afresh, so the alert is there at the first
 * look after the payment, before any thank-you for that gift, and the points read next agree with it.
 */
export async function syncUnlockAlerts(walletAddress: string): Promise<void> {
  const earned = (await countAura(walletAddress)).skins
    .filter((skin) => skin.unlocked && skin.minAuraPoints > 0)
    .map((skin) => ({ ...skin, alert: alertId(walletAddress, skin.id), gift: Math.ceil(skin.minAuraPoints / AURA_POINTS_PER_GIFT) }));
  if (earned.length === 0) return;
  const held = await prisma.notification.findMany({ where: { id: { in: earned.map((skin) => skin.alert) } }, select: { id: true } });
  const missing = earned.filter((skin) => !held.some(({ id }) => id === skin.alert));
  if (missing.length === 0) return;

  const times = await deliveredGiftTimes(prisma, walletAddress, Math.max(...missing.map((skin) => skin.gift)));
  await prisma.notification.createMany({
    data: missing.flatMap(({ id, minAuraPoints, alert, gift }) => {
      const crossedAt = times[gift - 1];
      if (!crossedAt) return []; // fewer than were counted a moment ago: nothing to announce
      return {
        id: alert,
        type: NotificationType.SYSTEM,
        title: `${SKIN_NAMES[id]} unlocked`,
        message: `You reached ${minAuraPoints} Aura Points. Use it on your next gift.`,
        walletAddress,
        actionUrl: `/skins?reward=${id}`,
        createdAt: crossedAt,
      };
    }),
    skipDuplicates: true, // someone else reading at the same moment made it first
  });
}
