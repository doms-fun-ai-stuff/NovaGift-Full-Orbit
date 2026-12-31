/**
 * Skin unlock thresholds, in Aura Points: the one source of truth for the
 * server's lock checks and for GET /api/aura.
 *
 * Skin ids come from the shared presentation module (the enum the presentation
 * schema validates), and the `satisfies` clause makes the compiler demand
 * exactly one threshold per id. A host earns AURA_POINTS_PER_GIFT for every gift
 * delivered on Stellar (lib/aura.ts); a skin is unlocked at or above its
 * threshold, and 0 means free.
 *
 * Converted from the earlier rules, keeping their order of difficulty: free
 * skins stay free, "n sends" became n delivered gifts (n x 10 AP), and the XLM
 * volume skins became the rarest tier (25, 50 and 100 delivered gifts).
 */
import { skinIds, type SkinId } from '../shared/presentation.js';

export const SKIN_THRESHOLDS = {
  // Free starters
  silver: 0,
  amethyst: 0,
  vaporwave: 0,
  coral: 0,
  iceglass: 0,
  pixelMint: 0,
  signature: 0,
  heirloom: 0,
  // Delivered-gift milestones (formerly 1, 3, 5, 5, 7 and 10 sends)
  holoBlue: 10,
  cameo: 30,
  emerald: 50,
  sunset: 50,
  starlight: 70,
  auroraUnique: 100,
  // Rarest tier (formerly 200, 500 and 1000 XLM sent)
  solarFlare: 250,
  lumenBeam: 500,
  obsidian: 1000,
} as const satisfies Record<SkinId, number>;

/**
 * What people call each skin, for what the server says about one (the alert that it is unlocked). The browser's
 * catalogue (src/store/skins.ts) carries the same names with the artwork; its test keeps the two equal.
 */
export const SKIN_NAMES = {
  silver: 'Silver',
  amethyst: 'Amethyst',
  vaporwave: 'Vaporwave',
  coral: 'Coral',
  iceglass: 'Iceglass',
  pixelMint: 'Pixel Mint',
  signature: 'Signature',
  heirloom: 'Heirloom',
  holoBlue: 'Holo Blue',
  cameo: 'Cameo',
  emerald: 'Emerald',
  sunset: 'Sunset',
  starlight: 'Starlight',
  auroraUnique: 'Aurora',
  solarFlare: 'Solar Flare',
  lumenBeam: 'Lumen Beam',
  obsidian: 'Obsidian Gold',
} as const satisfies Record<SkinId, string>;

/** Every skin the app knows, in catalogue order. */
export const SKIN_IDS: readonly SkinId[] = skinIds;

export function minAuraPoints(id: SkinId): number {
  return SKIN_THRESHOLDS[id];
}

export function isFreeSkin(id: SkinId): boolean {
  return SKIN_THRESHOLDS[id] === 0;
}
