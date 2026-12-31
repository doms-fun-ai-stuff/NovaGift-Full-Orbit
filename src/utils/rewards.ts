/**
 * Plain-language Aura Points labels and progress. The points and every
 * threshold come from the server (GET /api/aura); these helpers only phrase them.
 */

/** How far a host is from one skin's threshold. */
export type SkinProgress = {
  unlocked: boolean;
  pointsToGo: number;
  /** 0 to 100, for a progress bar. */
  percent: number;
};

export function skinProgress(minAuraPoints: number, auraPoints: number): SkinProgress {
  const points = Math.max(0, auraPoints);
  const pointsToGo = Math.max(0, minAuraPoints - points);
  const percent = minAuraPoints > 0 ? Math.min(100, Math.floor((points / minAuraPoints) * 100)) : 100;
  return { unlocked: pointsToGo === 0, pointsToGo, percent };
}

/**
 * "Free", "Unlocks at 50 AP: 30 to go" or "Unlocked at 50 AP". Without the
 * host's points (not signed in) only the threshold: "Unlocks at 50 AP".
 */
export function lockLabel(minAuraPoints: number, auraPoints?: number): string {
  if (minAuraPoints <= 0) return 'Free';
  const at = `${minAuraPoints} AP`;
  if (auraPoints === undefined) return `Unlocks at ${at}`;
  const { unlocked, pointsToGo } = skinProgress(minAuraPoints, auraPoints);
  return unlocked ? `Unlocked at ${at}` : `Unlocks at ${at}: ${pointsToGo} to go`;
}

/** "1 gift", "3 gifts": short enough for the header pill. */
export function giftCount(count: number): string {
  return count === 1 ? '1 gift' : `${count} gifts`;
}

export function giftsLabel(count: number): string {
  return `${giftCount(count)} delivered`;
}

/** "Next unlock: Cameo at 30 AP, 20 to go", or that nothing is left to unlock. */
export function nextUnlockLabel(
  next: { skinId: string; minAuraPoints: number; pointsToGo: number } | null,
  nameOf: (skinId: string) => string
): string {
  if (!next) return 'Every skin is unlocked';
  return `Next unlock: ${nameOf(next.skinId)} at ${next.minAuraPoints} AP, ${next.pointsToGo} to go`;
}

/** The one sentence on how points are earned; the rate is the server's when known. */
export function earnSentence(pointsPerGift?: number): string {
  const points = pointsPerGift ? `${pointsPerGift} Aura Points` : 'Aura Points';
  return `You earn ${points} for each gift that reaches someone else, confirmed on Stellar. Gifts to your own wallet do not count.`;
}

/** The server counts a gift once its payment is confirmed, and this page checks again every 30 seconds. The Guide says the same words. */
export const AURA_DELAY_NOTE = 'New points usually appear within a minute while this page is open.';

/** What to tell a host when the server refuses a skin they have not unlocked. */
export function skinLockedMessage(skinName: string, minAuraPoints: number, auraPoints: number): string {
  return `${skinName} unlocks at ${minAuraPoints} Aura Points and you have ${auraPoints}. Choose an unlocked design, or deliver more gifts to unlock it.`;
}
