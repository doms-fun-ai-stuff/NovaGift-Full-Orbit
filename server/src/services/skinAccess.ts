/**
 * Skin access for the personal-gift routes, on the same Aura Points rule as
 * Studio (lib/aura.ts and config/skins.ts are the only authority). Explicit
 * per-user grants and legacy envelope sends no longer unlock anything.
 */
import { loadAura } from '../lib/aura.js';

/** The wallet's Aura view plus the ids it has unlocked (GET /api/envelope/skins). */
export async function skinAccess(wallet: string) {
  const aura = await loadAura(wallet);
  return { ...aura, unlocked: aura.skins.filter((skin) => skin.unlocked).map((skin) => skin.id) };
}

