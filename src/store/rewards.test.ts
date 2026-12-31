import { afterEach, describe, expect, it } from 'vitest';
import { GUEST_A, HOST } from '@/test/apiMocks';
import { makeAura } from '@/test/auraFixture';
import { rememberCelebrated, uncelebratedUnlocks } from './rewards';

afterEach(() => localStorage.clear());

describe('celebrated unlocks', () => {
  it('lists unlocked skins beyond the free ones until they are celebrated, per wallet', () => {
    const { skins } = makeAura(3);
    expect(uncelebratedUnlocks(HOST, skins)).toEqual(['holoBlue', 'cameo']);
    rememberCelebrated(HOST, ['holoBlue', 'cameo']);
    expect(uncelebratedUnlocks(HOST, skins)).toEqual([]);
    expect(uncelebratedUnlocks(GUEST_A, skins)).toEqual(['holoBlue', 'cameo']);
    expect(uncelebratedUnlocks(HOST, makeAura(5).skins)).toEqual(['emerald', 'sunset']);
  });

  it('survives corrupt storage', () => {
    localStorage.setItem(`nova.aura.celebrated.${HOST}`, '{not json');
    expect(uncelebratedUnlocks(HOST, makeAura(1).skins)).toEqual(['holoBlue']);
  });
});
