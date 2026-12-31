/**
 * The browser's skin catalogue (names and artwork) must describe exactly the
 * skins the server knows (server/src/config/skins.ts), which is also what
 * GET /api/aura lists. A skin added on one side only fails here.
 */
import { describe, expect, it } from 'vitest';
import { SKIN_IDS, SKIN_NAMES, SKIN_THRESHOLDS } from '../../server/src/config/skins';
import { finishes } from '@/components/gift/finish';
import { PRESET_SKINS, isStarterSkin } from './skins';

describe('skin catalogue', () => {
  it('knows every skin the server knows, and no other', () => {
    const catalogue = PRESET_SKINS.map((skin) => skin.id);
    expect(new Set(catalogue).size).toBe(catalogue.length);
    expect([...catalogue].sort()).toEqual([...SKIN_IDS].sort());
    expect(Object.keys(SKIN_THRESHOLDS).sort()).toEqual([...SKIN_IDS].sort());
  });

  it('has a name and artwork for every server skin', () => {
    for (const id of SKIN_IDS) {
      expect(PRESET_SKINS.find((skin) => skin.id === id)?.name, id).toBeTruthy();
      expect(finishes[id]?.name, id).toBeTruthy();
    }
  });

  it('calls every skin what the server calls it (the alert that it is unlocked)', () => {
    expect(Object.fromEntries(PRESET_SKINS.map((skin) => [skin.id, skin.name]))).toEqual(SKIN_NAMES);
  });

  it('offers signed-out visitors exactly the free skins the server enforces', () => {
    const free = SKIN_IDS.filter((id) => SKIN_THRESHOLDS[id] === 0);
    expect(PRESET_SKINS.filter((skin) => isStarterSkin(skin.id)).map((skin) => skin.id).sort()).toEqual([...free].sort());
  });
});
