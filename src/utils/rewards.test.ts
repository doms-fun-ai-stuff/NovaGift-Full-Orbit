import { describe, expect, it } from 'vitest';
import {
  earnSentence,
  giftCount,
  giftsLabel,
  lockLabel,
  nextUnlockLabel,
  skinLockedMessage,
  skinProgress,
} from './rewards';

describe('Aura Points labels and progress', () => {
  it('measures progress toward a threshold without going past it', () => {
    expect(skinProgress(50, 20)).toEqual({ unlocked: false, pointsToGo: 30, percent: 40 });
    expect(skinProgress(50, 50)).toEqual({ unlocked: true, pointsToGo: 0, percent: 100 });
    expect(skinProgress(50, 80)).toEqual({ unlocked: true, pointsToGo: 0, percent: 100 });
    expect(skinProgress(30, 10).percent).toBe(33); // rounded down: never shows full before the unlock
    expect(skinProgress(0, 0)).toEqual({ unlocked: true, pointsToGo: 0, percent: 100 });
  });

  it('labels a skin by its threshold in Aura Points', () => {
    expect(lockLabel(0, 0)).toBe('Free');
    expect(lockLabel(0)).toBe('Free');
    expect(lockLabel(50, 20)).toBe('Unlocks at 50 AP: 30 to go');
    expect(lockLabel(10, 0)).toBe('Unlocks at 10 AP: 10 to go');
    expect(lockLabel(50, 50)).toBe('Unlocked at 50 AP');
    expect(lockLabel(50)).toBe('Unlocks at 50 AP'); // points unknown: signed out
  });

  it('names gifts delivered and the next unlock', () => {
    expect(giftCount(1)).toBe('1 gift');
    expect(giftCount(2)).toBe('2 gifts');
    expect(giftsLabel(0)).toBe('0 gifts delivered');
    expect(giftsLabel(1)).toBe('1 gift delivered');
    expect(giftsLabel(3)).toBe('3 gifts delivered');
    const names: Record<string, string> = { cameo: 'Cameo' };
    expect(nextUnlockLabel({ skinId: 'cameo', minAuraPoints: 30, pointsToGo: 20 }, (id) => names[id])).toBe(
      'Next unlock: Cameo at 30 AP, 20 to go'
    );
    expect(nextUnlockLabel(null, (id) => id)).toBe('Every skin is unlocked');
  });

  it('explains how points are earned, with the server rate when known', () => {
    // Funds review, finding 6: payouts to the host's own wallet earn nothing, and the sentence says so.
    expect(earnSentence(10)).toBe('You earn 10 Aura Points for each gift that reaches someone else, confirmed on Stellar. Gifts to your own wallet do not count.');
    expect(earnSentence()).toBe('You earn Aura Points for each gift that reaches someone else, confirmed on Stellar. Gifts to your own wallet do not count.');
  });

  it('names the points a refused skin needs', () => {
    expect(skinLockedMessage('Emerald', 50, 30)).toBe(
      'Emerald unlocks at 50 Aura Points and you have 30. Choose an unlocked design, or deliver more gifts to unlock it.'
    );
  });
});
